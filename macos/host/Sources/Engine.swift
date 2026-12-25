import Foundation

struct EngineRequestError: LocalizedError {
    let message: String
    let code: String?

    var errorDescription: String? { message }
}

/// Runs runtime/engine.mjs over stdio and exchanges newline-delimited JSON RPC messages with it.
final class Engine {
    private let process: Process
    private let stdinHandle: FileHandle
    private let writeLock = NSLock()
    private let stateLock = NSLock()
    private var waiting: [String: (Result<Any?, EngineRequestError>) -> Void] = [:]
    private var lastId: Int = 0
    private var hasExited = false
    private let answerHost: (String, [String: Any]) throws -> Any?

    var onEvent: ((String, Any?) -> Void)?
    var onExited: (() -> Void)?

    var processIdentifier: Int32 {
        process.processIdentifier
    }

    init(
        appFolder: URL,
        dataFolder: URL,
        systemFolder: URL,
        answerHost: @escaping (String, [String: Any]) throws -> Any?
    ) throws {
        self.answerHost = answerHost
        let logsDir = systemFolder.appendingPathComponent("logs", isDirectory: true)
        try? FileManager.default.createDirectory(at: logsDir, withIntermediateDirectories: true)

        let nodePath = appFolder.appendingPathComponent("node/node").path
        let engineScript = appFolder.appendingPathComponent("runtime/engine.mjs").path

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        proc.arguments = [engineScript, "--data", dataFolder.path]
        proc.currentDirectoryURL = appFolder

        let stdinPipe = Pipe()
        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        proc.standardInput = stdinPipe
        proc.standardOutput = stdoutPipe
        proc.standardError = stderrPipe

        self.process = proc
        self.stdinHandle = stdinPipe.fileHandleForWriting

        proc.terminationHandler = { [weak self] _ in
            guard let self else { return }
            self.stateLock.lock()
            self.hasExited = true
            let pending = self.waiting
            self.waiting.removeAll()
            self.stateLock.unlock()
            for (_, callback) in pending {
                callback(.failure(EngineRequestError(message: "Immich has closed.", code: nil)))
            }
            self.onExited?()
        }

        try proc.run()

        let stdoutHandle = stdoutPipe.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.readMessages(from: stdoutHandle)
        }

        let stderrHandle = stderrPipe.fileHandleForReading
        let engineLog = logsDir.appendingPathComponent("engine.log")
        DispatchQueue.global(qos: .utility).async {
            Self.saveErrors(from: stderrHandle, to: engineLog)
        }
    }

    func call(_ method: String, params: [String: Any] = [:], completion: ((Result<Any?, EngineRequestError>) -> Void)? = nil) {
        stateLock.lock()
        if hasExited {
            stateLock.unlock()
            completion?(.failure(EngineRequestError(message: "Immich has closed.", code: nil)))
            return
        }
        lastId += 1
        let id = "app-\(lastId)"
        if let completion {
            waiting[id] = completion
        }
        stateLock.unlock()

        Log.trace("engine is asked \(method) as \(id)")
        send(["id": id, "method": method, "params": params])
    }

    func waitForExit(timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if process.isRunning {
            process.terminate()
        }
    }

    private func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        var payload = data
        payload.append(0x0A) // '\n'
        writeLock.lock()
        defer { writeLock.unlock() }
        do {
            try stdinHandle.write(contentsOf: payload)
        } catch {
            // Engine already closed
        }
    }

    private func readMessages(from handle: FileHandle) {
        var buffer = Data()
        while true {
            let chunk = handle.availableData
            if chunk.isEmpty {
                break
            }
            buffer.append(chunk)
            while let newlineIndex = buffer.firstIndex(of: 0x0A) {
                let lineData = buffer.subdata(in: 0..<newlineIndex)
                buffer.removeSubrange(0...newlineIndex)
                guard !lineData.isEmpty,
                      let message = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else {
                    continue
                }
                handleMessage(message)
            }
        }
    }

    private func handleMessage(_ message: [String: Any]) {
        if let eventName = message["event"] as? String {
            Log.trace("engine emits \(eventName)")
            onEvent?(eventName, message["data"])
            return
        }

        let id = message["id"].map { "\($0)" } ?? ""
        if let method = message["method"] as? String {
            var reply: [String: Any] = ["id": message["id"] ?? id]
            do {
                let params = message["params"] as? [String: Any] ?? [:]
                let result = try answerHost(method, params)
                reply["result"] = result ?? NSNull()
            } catch {
                reply["error"] = error.localizedDescription
            }
            send(reply)
            return
        }

        stateLock.lock()
        let callback = waiting.removeValue(forKey: id)
        stateLock.unlock()
        guard let callback else { return }

        if let reason = message["error"] as? String {
            callback(.failure(EngineRequestError(message: reason, code: message["code"] as? String)))
        } else {
            let result = message["result"]
            callback(.success(result is NSNull ? nil : result))
        }
    }

    private static func saveErrors(from handle: FileHandle, to file: URL) {
        let formatter = ISO8601DateFormatter()
        var buffer = Data()
        while true {
            let chunk = handle.availableData
            if chunk.isEmpty { break }
            buffer.append(chunk)
            while let nl = buffer.firstIndex(of: 0x0A) {
                let lineData = buffer.subdata(in: 0..<nl)
                buffer.removeSubrange(0...nl)
                let text = String(data: lineData, encoding: .utf8) ?? ""
                let out = "\(formatter.string(from: Date())) \(text)\n"
                if let outData = out.data(using: .utf8) {
                    if FileManager.default.fileExists(atPath: file.path),
                       let fh = try? FileHandle(forWritingTo: file) {
                        fh.seekToEndOfFile()
                        fh.write(outData)
                        try? fh.close()
                    } else {
                        try? outData.write(to: file, options: .atomic)
                    }
                }
            }
        }
    }
}
