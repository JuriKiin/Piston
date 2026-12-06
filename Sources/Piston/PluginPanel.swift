import AppKit
import WebKit

/// A plugin's own window: an HTML page from the plugin's folder, shown in a web view (`contributes.panels` in
/// piston-plugin.json, opened with `piston.ui.openPanel(id)`). It is how a plugin gets a real UI, like the built-in
/// Music Editor. The page is sandboxed the same way as the plugin's script:
///  - it is served from the plugin's folder only (the `piston-plugin:` scheme; nothing outside that folder resolves),
///  - every http(s)/ws(s) load is blocked unless its host is declared under `permissions.network`,
///  - it can't navigate away, and
///  - it reaches the project only through `window.piston` (read inside the project, write only into declared folders).
struct PluginPanelSpec: Equatable {
    var id: String
    var title: String
    var page: String
    var width: Double
    var height: Double

    init?(_ json: [String: Any], pluginName: String) {
        guard let id = json["id"] as? String, let page = json["page"] as? String else { return nil }
        self.id = id
        self.page = page
        title = json["title"] as? String ?? pluginName
        width = min(max((json["width"] as? NSNumber)?.doubleValue ?? 960, 320), 2400)
        height = min(max((json["height"] as? NSNumber)?.doubleValue ?? 640, 240), 1600)
    }
}

/// Serves a plugin panel's files from its folder. Paths can't climb out of the folder (symlinks included).
final class PluginFileScheme: NSObject, WKURLSchemeHandler {
    static let scheme = "piston-plugin"
    let root: URL
    let csp: String

    init(root: URL, allowedHosts: [String]) {
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
        let remote = allowedHosts.map { "https://\($0)" }.joined(separator: " ")
        let me = "\(Self.scheme):"
        csp = "default-src \(me) data: blob:; script-src \(me) 'unsafe-inline'; style-src \(me) 'unsafe-inline' data:; "
            + "img-src \(me) data: blob: \(remote); media-src \(me) data: blob: \(remote); font-src \(me) data: \(remote); connect-src \(me) data: blob: \(remote)"
    }

    static func mimeType(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html"
        case "js", "mjs": return "text/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "wav": return "audio/wav"
        case "mp3": return "audio/mpeg"
        case "ogg": return "audio/ogg"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        default: return "application/octet-stream"
        }
    }

    /// The file a request maps to, or nil when it is outside the plugin folder or missing.
    func file(for url: URL) -> URL? {
        let rel = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path
        guard !rel.isEmpty else { return nil }
        let file = root.appendingPathComponent(rel).standardizedFileURL.resolvingSymlinksInPath()
        var isDir: ObjCBool = false
        guard file.path.hasPrefix(root.path + "/"), FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        return file
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else { urlSchemeTask.didFailWithError(URLError(.badURL)); return }
        guard let file = file(for: url), let data = try? Data(contentsOf: file) else {
            let response = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(Data("Not found".utf8))
            urlSchemeTask.didFinish()
            return
        }
        let headers = ["Content-Type": Self.mimeType(file.pathExtension), "Content-Length": String(data.count),
                       "Content-Security-Policy": csp, "Cache-Control": "no-store",
                       "Access-Control-Allow-Origin": "*"]   // module scripts are fetched in CORS mode
        urlSchemeTask.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

/// Lets the menu bar keep ⌘W (close), ⌘Q, ⌘M, ⌘H and ⌘` while the page gets every other ⌘ shortcut (⌘S, ⌘Z, copy and paste).
final class PluginPanelWebView: WKWebView {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.contains(.command), let key = event.charactersIgnoringModifiers?.lowercased(), ["w", "q", "m", "h", "`", ","].contains(key) { return false }
        return super.performKeyEquivalent(with: event)
    }
}

@MainActor
final class PluginPanel: NSObject, WKScriptMessageHandler, WKNavigationDelegate, NSWindowDelegate {
    let pluginID: String
    let spec: PluginPanelSpec
    let window: NSWindow
    let webView: WKWebView
    private(set) var loaded = false
    var onClose: (() -> Void)?
    private unowned let host: PluginHost
    private let pluginName: String
    private let pageURL: URL
    private let allowedHosts: [String]

    init(host: PluginHost, plugin: PluginInfo, spec: PluginPanelSpec) {
        self.host = host
        self.pluginID = plugin.id
        self.pluginName = plugin.name
        self.spec = spec
        self.allowedHosts = plugin.network
        let page = spec.page.split(separator: "/").map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String($0) }.joined(separator: "/")
        pageURL = URL(string: "\(PluginFileScheme.scheme)://panel/\(page)")!

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PluginFileScheme(root: plugin.directory, allowedHosts: plugin.network), forURLScheme: PluginFileScheme.scheme)
        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = controller
        webView = PluginPanelWebView(frame: NSRect(x: 0, y: 0, width: spec.width, height: spec.height), configuration: config)
        webView.isInspectable = true   // Safari ▸ Develop ▸ Piston, for debugging the panel
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: spec.width, height: spec.height),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        controller.add(PanelWeakHandler(self), name: "pistonPanel")
        webView.navigationDelegate = self
        window.title = spec.title
        window.contentView = webView
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 480, height: 320)
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("PistonPluginPanel.\(plugin.id).\(spec.id)")
        Task { await self.load() }
    }

    /// Network rules first (so not even the first page load can reach an undeclared host), then the page.
    private func load() async {
        // Content-blocker regexes have no alternation (`a|b`): one rule per scheme.
        var rules: [[String: Any]] = ["^https?://", "^wss?://", "^ftp://"].map { ["trigger": ["url-filter": $0], "action": ["type": "block"]] }
        for h in allowedHosts {
            let escaped = NSRegularExpression.escapedPattern(for: h)
            for scheme in ["https", "wss"] {
                rules.append(["trigger": ["url-filter": "^\(scheme)://\(escaped)[:/]"], "action": ["type": "ignore-previous-rules"]])
            }
        }
        do {
            let json = String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
            let id = "piston-panel-" + PixelDoc.hash(Array(json.utf8))
            guard let list = try await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: id, encodedContentRuleList: json) else {
                throw NSError(domain: "Piston", code: 20, userInfo: [NSLocalizedDescriptionKey: "network rules didn't compile"])
            }
            webView.configuration.userContentController.add(list)
            webView.load(URLRequest(url: pageURL))
        } catch {
            host.panelLog("error", "panel \(spec.id) not opened: \(error.localizedDescription)", plugin: pluginName)
        }
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func close() { window.close() }

    // MARK: Page ⟷ Piston

    /// Tells the page the open project changed (it listens with `addEventListener('piston:project', …)`).
    func sendProject(_ info: [String: Any]) {
        guard loaded else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('piston:project', { detail: \(jsonString(of: info)) }))")
    }

    nonisolated func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { self.receive(message.body) }   // WebKit delivers on the main thread
    }

    private func receive(_ body: Any) {
        guard let dict = body as? [String: Any], let op = dict["op"] as? String else { return }
        let id = (dict["id"] as? NSNumber)?.intValue
        func reply(_ ok: Bool, _ value: Any) {
            guard let id else { return }
            let wrapped = (try? JSONSerialization.data(withJSONObject: [value])).map { String(decoding: $0, as: UTF8.self) } ?? "[null]"
            webView.evaluateJavaScript("window.__pistonPanelReply(\(id), \(ok), (\(wrapped))[0])")
        }
        switch op {
        case "close":
            close()
        case "confirm":
            let alert = NSAlert()
            alert.messageText = dict["text"] as? String ?? ""
            alert.addButton(withTitle: dict["ok"] as? String ?? "OK")
            alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: window) { response in reply(response == .alertFirstButtonReturn, response == .alertFirstButtonReturn) }
        case "game":
            Task { @MainActor in
                do { reply(true, try await host.panelGameRequest(pluginID: pluginID, args: dict) ?? NSNull()) }
                catch { reply(false, error.localizedDescription) }
            }
        default:
            do { reply(true, try host.panelRequest(pluginID: pluginID, pluginName: pluginName, op: op, args: dict) ?? NSNull()) }
            catch { reply(false, error.localizedDescription) }
        }
    }

    // MARK: Navigation: the panel's own page only

    nonisolated func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allow = MainActor.assumeIsolated { () -> Bool in
            let scheme = navigationAction.request.url?.scheme
            return scheme == PluginFileScheme.scheme || scheme == "about"
        }
        decisionHandler(allow ? .allow : .cancel)
    }

    nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task { @MainActor in
            self.loaded = true
            self.sendProject(self.host.panelProjectInfo)
        }
    }

    // MARK: Window

    nonisolated func windowWillClose(_ notification: Notification) {
        Task { @MainActor in
            self.webView.configuration.userContentController.removeScriptMessageHandler(forName: "pistonPanel")
            self.webView.loadHTMLString("", baseURL: nil)   // stops any audio the page was playing
            self.onClose?()
        }
    }

    /// Injected before the page's own scripts: `window.piston`, and console output forwarded to Piston's Console.
    static let bridge = """
    (() => {
      const post = (msg) => window.webkit.messageHandlers.pistonPanel.postMessage(msg);
      let seq = 0; const waiting = new Map();
      const call = (op, args) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); post(Object.assign({ id, op }, args || {})); });
      window.__pistonPanelReply = (id, ok, value) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); if (ok) w.resolve(value); else w.reject(new Error(value)); };
      const text = (args) => Array.from(args).map((v) => typeof v === 'string' ? v : v instanceof Error ? (v.stack || v.message) : (() => { try { return JSON.stringify(v); } catch (e) { return String(v); } })()).join(' ');
      for (const level of ['log', 'warn', 'error']) { const orig = console[level].bind(console); console[level] = (...a) => { orig(...a); post({ op: 'log', level, text: text(a) }); }; }
      addEventListener('error', (e) => post({ op: 'log', level: 'error', text: e.message + ' (' + String(e.filename || '').split('/').pop() + ':' + e.lineno + ')' }));
      addEventListener('unhandledrejection', (e) => post({ op: 'log', level: 'error', text: 'Unhandled promise rejection: ' + ((e.reason && e.reason.message) || e.reason) }));
      window.piston = Object.freeze({
        platform: 'editor-panel',
        notify: (t) => post({ op: 'notify', text: String(t) }),
        close: () => post({ op: 'close' }),
        ui: Object.freeze({ confirm: (t, ok) => call('confirm', { text: String(t), ok: String(ok || 'OK') }) }),
        // The running game (Game view). Needs "game": ["profile"] under permissions. Resolves { notRunning: true } when nothing is playing.
        game: Object.freeze({ profile: (action, args) => call('game', Object.assign({}, args || {}, { action: String(action) })) }),
        project: Object.freeze({
          info: () => call('info'),
          list: (dir) => call('list', { path: String(dir || '') }),
          exists: (path) => call('exists', { path: String(path) }),
          readText: (path) => call('readText', { path: String(path) }),
          writeText: (path, t) => call('writeText', { path: String(path), text: String(t) }),
          writeBase64: (path, data) => call('writeBase64', { path: String(path), data: String(data) }),
        }),
      });
    })();
    """
}

/// WKUserContentController retains its handlers strongly; this breaks the cycle.
private final class PanelWeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}
