import AppKit
import Foundation

final class AppDelegate: NSObject, NSApplicationDelegate {
    private static let showNotification = Notification.Name("app.immich.macos.showWindow")

    private let appFolder: URL
    private let dataFolder: URL
    private let systemFolder: URL
    private let serverProgram: String
    private let startsInBackground: Bool
    private let preferences: Preferences

    private var lockFd: Int32 = -1
    private var statusItem: NSStatusItem?
    private var engine: Engine?
    private var monitor: ResourceMonitor?
    private var mainWindow: MainWindow?
    private var cachedHardware: [String: Any]?
    private var phase = "stopped"
    private var isQuitting = false

    override init() {
        let args = CommandLine.arguments
        self.startsInBackground = args.contains("--background")

        if let envData = ProcessInfo.processInfo.environment["IMMICH_APP_DATA"], !envData.isEmpty {
            self.dataFolder = URL(fileURLWithPath: envData, isDirectory: true)
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
            self.dataFolder = appSupport.appendingPathComponent("Immich", isDirectory: true)
        }

        if let envApp = ProcessInfo.processInfo.environment["IMMICH_APP_RESOURCES"], !envApp.isEmpty {
            self.appFolder = URL(fileURLWithPath: envApp, isDirectory: true)
        } else if let resourceURL = Bundle.main.resourceURL {
            self.appFolder = resourceURL.appendingPathComponent("app", isDirectory: true)
        } else {
            self.appFolder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        }

        try? FileManager.default.createDirectory(at: dataFolder, withIntermediateDirectories: true)
        self.systemFolder = DataFolder.find(dataFolder: dataFolder)
        self.serverProgram = appFolder.appendingPathComponent("node/node").path
        self.preferences = Preferences(dataFolder: dataFolder)
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !acquireSingleInstanceLock() {
            DistributedNotificationCenter.default().postNotificationName(Self.showNotification, object: nil, userInfo: nil, deliverImmediately: true)
            NSApp.terminate(nil)
            return
        }

        Log.open(systemFolder: systemFolder)
        setupMenuBar()
        updateActivationPolicy()

        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleShowRequest),
            name: Self.showNotification,
            object: nil
        )

        do {
            let eng = try Engine(
                appFolder: appFolder,
                dataFolder: dataFolder,
                systemFolder: systemFolder,
                answerHost: { [weak self] method, params in
                    try self?.answerEngine(method: method, params: params)
                }
            )
            eng.onEvent = { [weak self] name, data in
                DispatchQueue.main.async {
                    self?.onEngineEvent(name: name, data: data)
                }
            }
            eng.onExited = { [weak self] in
                DispatchQueue.main.async {
                    self?.onEngineExited()
                }
            }
            self.engine = eng
            self.monitor = ResourceMonitor(rootPid: eng.processIdentifier, totalMemory: Hardware.totalMemoryBytes()) { [weak self] usage in
                self?.engine?.call("reportUsage", params: usage)
            }
        } catch {
            Log.write(error)
            showAlert(title: "Immich could not start", message: error.localizedDescription)
            NSApp.terminate(nil)
            return
        }

        launchEngine()

        if !startsInBackground || !preferences.keepInTray {
            showWindow()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if isQuitting {
            return .terminateNow
        }
        isQuitting = true
        mainWindow?.send(["event": "quitting", "data": [:]])
        if let engine {
            engine.call("quit")
            engine.waitForExit(timeout: 20)
        }
        monitor?.stop()
        closeWindow()
        releaseSingleInstanceLock()
        return .terminateNow
    }

    // MARK: - Single Instance

    private func acquireSingleInstanceLock() -> Bool {
        let lockPath = dataFolder.appendingPathComponent("app.lock").path
        let fd = open(lockPath, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { return true }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 {
            close(fd)
            return false
        }
        lockFd = fd
        return true
    }

    private func releaseSingleInstanceLock() {
        if lockFd >= 0 {
            flock(lockFd, LOCK_UN)
            close(lockFd)
            lockFd = -1
        }
    }

    @objc private func handleShowRequest() {
        DispatchQueue.main.async { [weak self] in
            self?.showWindow()
        }
    }

    // MARK: - Menu Bar & Window

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            if let symbol = NSImage(systemSymbolName: "photo.on.rectangle.angled", accessibilityDescription: "Immich") {
                symbol.isTemplate = true
                button.image = symbol
            } else {
                button.title = "Immich"
            }
            button.toolTip = "Immich"
        }

        let menu = NSMenu()
        let openItem = NSMenuItem(title: "Open Immich", action: #selector(menuOpenImmich), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)

        let settingsItem = NSMenuItem(title: "Settings", action: #selector(menuShowWindow), keyEquivalent: ",")
        settingsItem.target = self
        menu.addItem(settingsItem)

        menu.addItem(NSMenuItem.separator())

        let quitItem = NSMenuItem(title: "Quit Immich", action: #selector(menuQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        item.menu = menu
        item.isVisible = preferences.keepInTray
        self.statusItem = item
    }

    private func updateActivationPolicy() {
        let policy: NSApplication.ActivationPolicy = (mainWindow != nil || !preferences.keepInTray) ? .regular : .accessory
        NSApp.setActivationPolicy(policy)
    }

    private func showWindow() {
        guard !isQuitting else { return }
        if mainWindow == nil {
            let uiFolder = appFolder.appendingPathComponent("ui", isDirectory: true)
            let win = MainWindow(uiFolder: uiFolder)
            win.onRequest = { [weak self] message in
                self?.answerPage(message)
            }
            win.onCloseAsked = { [weak self] in
                self?.onCloseAsked()
            }
            self.mainWindow = win
            updateActivationPolicy()
        }
        mainWindow?.show()
    }

    private func closeWindow() {
        if !isQuitting {
            engine?.call("signOut")
        }
        mainWindow?.closeNow()
        mainWindow = nil
        updateActivationPolicy()
    }

    private func onCloseAsked() {
        if preferences.keepInTray {
            closeWindow()
        } else if let win = mainWindow, win.isPageReady, !isQuitting {
            win.send(["event": "closeAsked", "data": [:]])
        } else {
            quitApp()
        }
    }

    @objc private func menuOpenImmich() {
        openImmich()
    }

    @objc private func menuShowWindow() {
        showWindow()
    }

    @objc private func menuQuit() {
        quitApp()
    }

    private func quitApp() {
        guard !isQuitting else { return }
        isQuitting = true
        mainWindow?.send(["event": "quitting", "data": [:]])
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            self.engine?.call("quit")
            self.engine?.waitForExit(timeout: 180)
            DispatchQueue.main.async {
                self.monitor?.stop()
                self.closeWindow()
                self.releaseSingleInstanceLock()
                NSApp.terminate(nil)
            }
        }
    }

    // MARK: - Engine Launch & Events

    private func launchEngine() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let hardware = self.getHardware(again: false)
            self.engine?.call("launch", params: ["hardware": hardware]) { result in
                if case .failure(let error) = result {
                    Log.write(error)
                }
            }
        }
    }

    private func getHardware(again: Bool) -> [String: Any] {
        if again || cachedHardware == nil {
            cachedHardware = Hardware.describe()
        }
        return cachedHardware!
    }

    private func onEngineEvent(name: String, data: Any?) {
        if name == "state", let state = data as? [String: Any] {
            phase = state["phase"] as? String ?? "stopped"
            let tooltip: String
            switch phase {
            case "ready": tooltip = "Immich is running"
            case "starting": tooltip = "Immich is starting"
            case "stopping": tooltip = "Immich is closing"
            case "failed": tooltip = "Immich has a problem"
            case "vaultLocked": tooltip = "Immich's vault is locked"
            default: tooltip = "Immich"
            }
            statusItem?.button?.toolTip = tooltip
        }
        mainWindow?.send(["event": name, "data": data ?? [:]])
    }

    private func onEngineExited() {
        if !isQuitting {
            mainWindow?.send([
                "event": "state",
                "data": [
                    "phase": "failed",
                    "detail": "Part of Immich has closed. Quit Immich and open it again.",
                ],
            ])
        }
    }

    private func answerEngine(method: String, params: [String: Any]) throws -> Any? {
        switch method {
        case "protect":
            let text = params["text"] as? String ?? ""
            return try AccountEncryption.protect(text)
        case "unprotect":
            let text = params["text"] as? String ?? ""
            return try AccountEncryption.unprotect(text)
        case "applyLimits":
            let cpuPercent = (params["cpuPercent"] as? NSNumber)?.intValue ?? 50
            let memoryMb = (params["memoryMb"] as? NSNumber)?.int64Value ?? 4096
            let graphicsPercent = (params["graphicsPercent"] as? NSNumber)?.intValue ?? 80
            // Lower scheduling priority gently when CPU share is capped below 80%.
            if let pid = engine?.processIdentifier {
                let niceValue: Int32 = cpuPercent <= 40 ? 10 : (cpuPercent < 80 ? 5 : 0)
                setpriority(PRIO_PGRP, id_t(getpgid(pid)), niceValue)
            }
            Log.trace("limits: processor \(cpuPercent)%, memory \(memoryMb) MB, graphics \(graphicsPercent)%")
            return nil
        default:
            throw EngineRequestError(message: "Unknown request: \(method)", code: nil)
        }
    }

    // MARK: - Page RPC Bridge

    private func answerPage(_ message: [String: Any]) {
        let id = message["id"] ?? 0
        let method = message["method"] as? String ?? ""
        let params = message["params"] as? [String: Any] ?? [:]

        let reply: (Result<Any?, EngineRequestError>) -> Void = { [weak self] outcome in
            DispatchQueue.main.async {
                switch outcome {
                case .success(let value):
                    self?.mainWindow?.send(["id": id, "result": value ?? NSNull()])
                case .failure(let error):
                    var payload: [String: Any] = ["id": id, "error": error.message]
                    if let code = error.code {
                        payload["code"] = code
                    }
                    self?.mainWindow?.send(payload)
                }
            }
        }

        switch method {
        case "getHardware":
            let again = params["again"] as? Bool ?? false
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                reply(.success(self.getHardware(again: again)))
            }

        case "pickFolder":
            requireAccessThen(reply) { [weak self] in
                DispatchQueue.main.async {
                    let panel = NSOpenPanel()
                    panel.title = params["title"] as? String ?? "Choose a folder"
                    panel.canChooseFiles = false
                    panel.canChooseDirectories = true
                    panel.allowsMultipleSelection = false
                    panel.canCreateDirectories = true
                    if let start = params["start"] as? String, !start.isEmpty,
                       FileManager.default.fileExists(atPath: start) {
                        panel.directoryURL = URL(fileURLWithPath: start, isDirectory: true)
                    }
                    if let window = self?.mainWindow?.window {
                        panel.beginSheetModal(for: window) { response in
                            reply(.success(response == .OK ? panel.url?.path : nil))
                        }
                    } else {
                        let response = panel.runModal()
                        reply(.success(response == .OK ? panel.url?.path : nil))
                    }
                }
            }

        case "openImmich":
            openImmich()
            reply(.success(nil))

        case "openFolder":
            requireAccessThen(reply) {
                let path = params["path"] as? String ?? ""
                if FileManager.default.fileExists(atPath: path) {
                    NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true))
                }
                reply(.success(nil))
            }

        case "openNetworkSettings":
            if let url = URL(string: "x-apple.systempreferences:com.apple.Network-Settings.extension") {
                NSWorkspace.shared.open(url)
            }
            reply(.success(nil))

        case "getBackground":
            reply(.success([
                "keepInTray": preferences.keepInTray,
                "startWithWindows": StartupEntry.isEnabled(),
            ]))

        case "setBackground":
            requireAccessThen(reply) { [weak self] in
                DispatchQueue.main.async {
                    guard let self else { return }
                    let keep = params["keepInTray"] as? Bool ?? false
                    let startAtLogin = params["startWithWindows"] as? Bool ?? false
                    self.preferences.setKeepInTray(keep)
                    if let execPath = Bundle.main.executablePath {
                        StartupEntry.set(enabled: startAtLogin, executablePath: execPath)
                    }
                    self.statusItem?.isVisible = keep
                    self.updateActivationPolicy()
                    reply(.success(nil))
                }
            }

        case "getPhoneAccess":
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                reply(.success(PhoneAccess.describe(serverProgram: self.serverProgram)))
            }

        case "allowPhones":
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                reply(.success(PhoneAccess.allow(serverProgram: self.serverProgram)))
            }

        case "installVaultDriver":
            // macOS uses built-in hdiutil APFS encryption; no driver install needed.
            reply(.success(["isInstalled": true, "needsRestart": false]))

        case "saveText":
            DispatchQueue.main.async { [weak self] in
                let panel = NSSavePanel()
                panel.nameFieldStringValue = params["name"] as? String ?? "Immich recovery key.txt"
                let text = params["text"] as? String ?? ""
                let finish: (NSApplication.ModalResponse) -> Void = { response in
                    guard response == .OK, let url = panel.url else {
                        reply(.success(false))
                        return
                    }
                    do {
                        try text.write(to: url, atomically: true, encoding: .utf8)
                        reply(.success(true))
                    } catch {
                        reply(.failure(EngineRequestError(message: error.localizedDescription, code: nil)))
                    }
                }
                if let window = self?.mainWindow?.window {
                    panel.beginSheetModal(for: window, completionHandler: finish)
                } else {
                    finish(panel.runModal())
                }
            }

        case "closeWindow":
            closeWindow()
            reply(.success(nil))

        case "quit":
            reply(.success(nil))
            quitApp()

        default:
            engine?.call(method, params: params, completion: reply)
        }
    }

    private func requireAccessThen(_ reply: @escaping (Result<Any?, EngineRequestError>) -> Void, action: @escaping () -> Void) {
        engine?.call("requireAccess") { result in
            switch result {
            case .success:
                action()
            case .failure(let error):
                reply(.failure(error))
            }
        }
    }

    private func openImmich() {
        guard phase == "ready" else {
            showWindow()
            return
        }
        engine?.call("load") { result in
            if case .success(let value) = result,
               let dict = value as? [String: Any],
               let urlString = dict["url"] as? String,
               let url = URL(string: urlString),
               url.scheme == "http" {
                DispatchQueue.main.async {
                    NSWorkspace.shared.open(url)
                }
            }
        }
    }

    private func showAlert(title: String, message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .critical
        alert.runModal()
    }
}
