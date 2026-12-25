import AppKit
import UniformTypeIdentifiers
import WebKit

/// Serves local files from macos/ui/ over the custom `immich://app/...` scheme inside WKWebView.
final class UIAssetsSchemeHandler: NSObject, WKURLSchemeHandler {
    private let uiFolder: URL

    init(uiFolder: URL) {
        self.uiFolder = uiFolder.standardizedFileURL
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorBadURL))
            return
        }
        var relative = url.path
        if relative.hasPrefix("/") {
            relative.removeFirst()
        }
        if relative.isEmpty {
            relative = "index.html"
        }

        let target = uiFolder.appendingPathComponent(relative).standardizedFileURL
        guard target.path.hasPrefix(uiFolder.path + "/") || target.path == uiFolder.path,
              let data = try? Data(contentsOf: target) else {
            let response = HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didFinish()
            return
        }

        let mime = Self.mimeType(for: target.pathExtension.lowercased())
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime,
                "Content-Length": "\(data.count)",
                "Cache-Control": "no-store",
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "ttf": return "font/ttf"
        case "png": return "image/png"
        case "json": return "application/json; charset=utf-8"
        default:
            return UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}

/// The native macOS window hosting the Immich settings and setup UI inside WKWebView.
final class MainWindow: NSObject, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private static let scheme = "immich"
    private static let originPrefix = "immich://app/"

    let window: NSWindow
    private let webView: WKWebView
    private var mayClose = false

    private(set) var isPageReady = false
    var onRequest: (([String: Any]) -> Void)?
    var onCloseAsked: (() -> Void)?

    init(uiFolder: URL) {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(UIAssetsSchemeHandler(uiFolder: uiFolder), forURLScheme: Self.scheme)
        config.preferences.setValue(false, forKey: "developerExtrasEnabled")

        let contentRect = NSRect(x: 0, y: 0, width: 1040, height: 760)
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        let window = NSWindow(contentRect: contentRect, styleMask: style, backing: .buffered, defer: false)
        window.title = "Immich"
        window.minSize = NSSize(width: 820, height: 620)
        window.center()
        window.isReleasedWhenClosed = false

        let webView = WKWebView(frame: contentRect, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")

        self.window = window
        self.webView = webView
        super.init()

        config.userContentController.add(self, name: "immich")
        webView.navigationDelegate = self
        window.delegate = self
        window.contentView = webView

        if let url = URL(string: "\(Self.originPrefix)index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    func show() {
        NSApp.activate(ignoringOtherApps: true)
        if window.isMiniaturized {
            window.deminiaturize(nil)
        }
        window.makeKeyAndOrderFront(nil)
    }

    func send(_ message: [String: Any]) {
        guard isPageReady,
              let data = try? JSONSerialization.data(withJSONObject: message),
              let json = String(data: data, encoding: .utf8) else {
            return
        }
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript("window.__immichReceive && window.__immichReceive(\(json));", completionHandler: nil)
        }
    }

    func closeNow() {
        mayClose = true
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "immich")
        window.delegate = nil
        window.close()
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let url = message.frameInfo.request.url?.absoluteString,
              url.hasPrefix(Self.originPrefix),
              let body = message.body as? [String: Any] else {
            return
        }
        isPageReady = true
        onRequest?(body)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url?.absoluteString, url.hasPrefix(Self.originPrefix) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    // MARK: - NSWindowDelegate

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if mayClose {
            return true
        }
        onCloseAsked?()
        return false
    }
}
