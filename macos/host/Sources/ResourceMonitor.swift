import Foundation

/// Measures total CPU and RSS memory used by the Immich engine process tree every two seconds.
final class ResourceMonitor {
    private let rootPid: Int32
    private let totalMemory: Double
    private let cpuCount: Double
    private let onMeasured: ([String: Any]) -> Void
    private var timer: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "app.immich.macos.monitor", qos: .utility)

    init(rootPid: Int32, totalMemory: UInt64, onMeasured: @escaping ([String: Any]) -> Void) {
        self.rootPid = rootPid
        self.totalMemory = Double(max(totalMemory, 1))
        self.cpuCount = Double(max(ProcessInfo.processInfo.processorCount, 1))
        self.onMeasured = onMeasured
        start()
    }

    private func start() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 2.0, repeating: 2.0)
        timer.setEventHandler { [weak self] in
            self?.sample()
        }
        timer.resume()
        self.timer = timer
    }

    private func sample() {
        let proc = Process()
        let pipe = Pipe()
        proc.executableURL = URL(fileURLWithPath: "/bin/ps")
        proc.arguments = ["-eo", "pid=,ppid=,%cpu=,rss="]
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            proc.waitUntilExit()
            guard let text = String(data: data, encoding: .utf8) else { return }

            var childrenByParent: [Int32: [Int32]] = [:]
            var statsByPid: [Int32: (cpu: Double, rssKb: UInt64)] = [:]

            for line in text.split(separator: "\n") {
                let fields = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
                guard fields.count >= 4,
                      let pid = Int32(fields[0]),
                      let ppid = Int32(fields[1]),
                      let cpu = Double(fields[2]),
                      let rssKb = UInt64(fields[3]) else {
                    continue
                }
                childrenByParent[ppid, default: []].append(pid)
                statsByPid[pid] = (cpu, rssKb)
            }

            var visited = Set<Int32>()
            var stack = [rootPid]
            var totalCpu = 0.0
            var totalRssBytes: UInt64 = 0

            while let pid = stack.popLast() {
                guard visited.insert(pid).inserted else { continue }
                if let stat = statsByPid[pid] {
                    totalCpu += stat.cpu
                    totalRssBytes += stat.rssKb * 1024
                }
                if let kids = childrenByParent[pid] {
                    stack.append(contentsOf: kids)
                }
            }

            let cpuPercent = roundPercent(totalCpu / cpuCount)
            let memoryPercent = roundPercent((Double(totalRssBytes) / totalMemory) * 100.0)
            onMeasured([
                "cpuPercent": cpuPercent,
                "memoryPercent": memoryPercent,
                "memoryBytes": Int64(totalRssBytes),
                "graphicsPercent": 0.0,
            ])
        } catch {
            // Best-effort monitoring
        }
    }

    private func roundPercent(_ value: Double) -> Double {
        let clamped = max(0.0, min(100.0, value))
        return (clamped * 10.0).rounded() / 10.0
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }
}
