import Foundation

enum Log {
    private static let lock = NSLock()
    private static var logFile: URL?
    private static let traceEnabled = ProcessInfo.processInfo.environment["IMMICH_TRACE"] == "1"

    static func open(systemFolder: URL) {
        let logsDir = systemFolder.appendingPathComponent("logs", isDirectory: true)
        try? FileManager.default.createDirectory(at: logsDir, withIntermediateDirectories: true)
        lock.lock()
        logFile = logsDir.appendingPathComponent("app.log")
        lock.unlock()
    }

    static func write(_ message: String) {
        lock.lock()
        defer { lock.unlock() }
        guard let file = logFile else { return }
        let stamp = ISO8601DateFormatter().string(from: Date())
        let line = "\(stamp) \(message)\n"
        guard let data = line.data(using: .utf8) else { return }
        if FileManager.default.fileExists(atPath: file.path),
           let handle = try? FileHandle(forWritingTo: file) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: file, options: .atomic)
        }
    }

    static func write(_ error: Error) {
        write("ERROR: \(error.localizedDescription) (\(error))")
    }

    static func trace(_ message: String) {
        if traceEnabled {
            write("TRACE: \(message)")
        }
    }
}
