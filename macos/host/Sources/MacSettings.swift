import AppKit
import Foundation

/// What the user chose about running in the background.
final class Preferences {
    private let file: URL
    private(set) var keepInTray: Bool = false

    init(dataFolder: URL) {
        self.file = dataFolder.appendingPathComponent("window.json")
        if let data = try? Data(contentsOf: file),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let keep = json["keepInTray"] as? Bool {
            self.keepInTray = keep
        }
    }

    func setKeepInTray(_ value: Bool) {
        keepInTray = value
        if let data = try? JSONSerialization.data(withJSONObject: ["keepInTray": value]) {
            try? data.write(to: file, options: .atomic)
        }
    }
}

/// Manages the LaunchAgent plist under ~/Library/LaunchAgents so Immich can start at macOS login.
enum StartupEntry {
    private static let label = "app.immich.macos"

    private static var plistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents", isDirectory: true)
            .appendingPathComponent("\(label).plist")
    }

    static func isEnabled() -> Bool {
        FileManager.default.fileExists(atPath: plistURL.path)
    }

    static func set(enabled: Bool, executablePath: String) {
        let url = plistURL
        if !enabled {
            try? FileManager.default.removeItem(at: url)
            return
        }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let plist: [String: Any] = [
            "Label": label,
            "ProgramArguments": [executablePath, "--background"],
            "RunAtLoad": true,
            "ProcessType": "Interactive",
        ]
        if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
            try? data.write(to: url, options: .atomic)
        }
    }
}

/// Checks macOS Application Firewall status for the bundled Node.js server binary.
enum PhoneAccess {
    private static let firewallTool = "/usr/libexec/ApplicationFirewall/socketfilterfw"

    static func describe(serverProgram: String) -> [String: Any] {
        guard FileManager.default.isExecutableFile(atPath: firewallTool) else {
            return ["isAllowed": true, "isPublicNetwork": false]
        }
        let globalState = runOutput(firewallTool, ["--getglobalstate"]) ?? ""
        // If firewall is disabled, incoming LAN connections are allowed.
        if globalState.localizedCaseInsensitiveContains("disabled") || globalState.contains("State = 0") {
            return ["isAllowed": true, "isPublicNetwork": false]
        }
        let blockAll = runOutput(firewallTool, ["--getblockall"]) ?? ""
        if blockAll.localizedCaseInsensitiveContains("ENABLED") {
            return ["isAllowed": false, "isPublicNetwork": true]
        }
        let apps = runOutput(firewallTool, ["--listapps"]) ?? ""
        let lines = apps.components(separatedBy: .newlines)
        var allowed = false
        for (idx, line) in lines.enumerated() where line.contains(serverProgram) {
            let next = idx + 1 < lines.count ? lines[idx + 1] : ""
            if next.localizedCaseInsensitiveContains("Block") {
                return ["isAllowed": false, "isPublicNetwork": false]
            }
            if next.localizedCaseInsensitiveContains("Allow") {
                allowed = true
            }
        }
        return ["isAllowed": allowed, "isPublicNetwork": false]
    }

    static func allow(serverProgram: String) -> Bool {
        let escaped = serverProgram.replacingOccurrences(of: "'", with: "'\\''")
        let cmd = "\(firewallTool) --add '\(escaped)' && \(firewallTool) --unblockapp '\(escaped)'"
        let script = "do shell script \"\(cmd.replacingOccurrences(of: "\"", with: "\\\""))\" with administrator privileges"
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", script]
        do {
            try proc.run()
            proc.waitUntilExit()
            return proc.terminationStatus == 0
        } catch {
            return false
        }
    }

    private static func runOutput(_ path: String, _ args: [String]) -> String? {
        let proc = Process()
        let pipe = Pipe()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            proc.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return String(data: data, encoding: .utf8)
        } catch {
            return nil
        }
    }
}

/// Resolves the active Immich system folder from ~/Library/Application Support/Immich/location.json.
enum DataFolder {
    static func find(dataFolder: URL) -> URL {
        let pointer = dataFolder.appendingPathComponent("location.json")
        if let data = try? Data(contentsOf: pointer),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let folder = json["folder"] as? String {
            let system = URL(fileURLWithPath: folder).appendingPathComponent("system", isDirectory: true)
            if FileManager.default.fileExists(atPath: system.path) {
                return system
            }
        }
        return dataFolder
    }
}
