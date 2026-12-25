import Foundation
import IOKit.ps
import Metal

/// Describes this Mac for the hardware check. The rules themselves live in runtime/machine.mjs.
enum Hardware {
    static func totalMemoryBytes() -> UInt64 {
        ProcessInfo.processInfo.physicalMemory
    }

    static func describe() -> [String: Any] {
        [
            "macos": describeMacOS(),
            "processor": describeProcessor(),
            "memory": describeMemory(),
            "drives": describeDrives(),
            "graphics": describeGraphics(),
            "hasBattery": hasBattery(),
            "userFolder": FileManager.default.homeDirectoryForCurrentUser.path,
        ]
    }

    private static func describeMacOS() -> [String: Any] {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        let version = "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"
        #if arch(arm64)
        let isArm = true
        #else
        let isArm = false
        #endif
        return [
            "name": "macOS",
            "version": version,
            "major": os.majorVersion,
            "isArm": isArm,
        ]
    }

    private static func describeProcessor() -> [String: Any] {
        let rawName = sysctlString("machdep.cpu.brand_string") ?? "Apple Silicon"
        let name = rawName
            .replacingOccurrences(of: "(R)", with: "")
            .replacingOccurrences(of: "(TM)", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let cores = sysctlInt("hw.physicalcpu") ?? ProcessInfo.processInfo.processorCount
        let threads = sysctlInt("hw.logicalcpu") ?? ProcessInfo.processInfo.processorCount
        return [
            "name": name.isEmpty ? "Apple Processor" : name,
            "cores": cores,
            "threads": threads,
        ]
    }

    private static func describeMemory() -> [String: Any] {
        let mb = Int64(totalMemoryBytes() / (1024 * 1024))
        return [
            "installedMb": mb,
            "usableMb": mb,
        ]
    }

    private static func describeDrives() -> [[String: Any]] {
        let keys: [URLResourceKey] = [
            .volumeNameKey,
            .volumeTotalCapacityKey,
            .volumeAvailableCapacityForImportantUsageKey,
            .volumeAvailableCapacityKey,
            .volumeIsRemovableKey,
            .volumeIsLocalKey,
            .volumeIsReadOnlyKey,
            .volumeLocalizedFormatDescriptionKey,
        ]
        guard let urls = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: keys, options: [.skipHiddenVolumes]) else {
            return []
        }

        var drives: [[String: Any]] = []
        for url in urls {
            guard let values = try? url.resourceValues(forKeys: Set(keys)),
                  values.volumeIsLocal == true,
                  values.volumeIsReadOnly != true,
                  let total = values.volumeTotalCapacity,
                  total > 0 else {
                continue
            }
            let freeImportant = values.volumeAvailableCapacityForImportantUsage ?? 0
            let freeFallback = Int64(values.volumeAvailableCapacity ?? 0)
            let freeBytes = freeImportant > 0 ? freeImportant : freeFallback
            let root = url.path
            let isSystem = root == "/"
            drives.append([
                "root": root,
                "label": values.volumeName ?? (isSystem ? "Macintosh HD" : url.lastPathComponent),
                "format": values.volumeLocalizedFormatDescription ?? "APFS",
                "isRemovable": values.volumeIsRemovable ?? false,
                "totalBytes": Int64(total),
                "freeBytes": freeBytes,
                "isSolidState": isSystem ? true : NSNull(),
                "isSystem": isSystem,
            ])
        }
        return drives
    }

    private static func describeGraphics() -> [[String: Any]] {
        let devices = MTLCopyAllDevices()
        return devices.enumerated().map { index, device in
            let memoryMb = Int64(device.recommendedMaxWorkingSetSize / (1024 * 1024))
            return [
                "id": "metal-\(device.registryID)",
                "index": index,
                "name": device.name,
                "vendorId": 0x106B, // Apple
                "memoryMb": memoryMb,
                "isDedicated": !device.isLowPower,
            ]
        }
    }

    private static func hasBattery() -> Bool {
        guard let snapshot = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let list = IOPSCopyPowerSourcesList(snapshot)?.takeRetainedValue() as? [CFTypeRef] else {
            return false
        }
        return !list.isEmpty
    }

    private static func sysctlString(_ name: String) -> String? {
        var size: Int = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
        return String(cString: buffer)
    }

    private static func sysctlInt(_ name: String) -> Int? {
        var value: Int32 = 0
        var size = MemoryLayout<Int32>.size
        guard sysctlbyname(name, &value, &size, nil, 0) == 0 else { return nil }
        return Int(value)
    }
}
