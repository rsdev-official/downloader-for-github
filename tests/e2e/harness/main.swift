// A headless-ish Safari stand-in: loads the built extension with WebKit's own
// WKWebExtension runtime (the engine Safari uses), drives real pages, records
// downloads. Speaks JSON lines on stdin/stdout; tests/e2e/browser.mjs is the client.
import AppKit
import WebKit

final class Tab: NSObject, WKWebExtensionTab {
    let webView: WKWebView
    unowned let owner: Window
    init(_ webView: WKWebView, _ owner: Window) { self.webView = webView; self.owner = owner }
    func window(for context: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { owner }
    func webView(for context: WKWebExtensionContext) -> WKWebView? { webView }
    func isSelected(for context: WKWebExtensionContext) -> Bool { true }
    func url(for context: WKWebExtensionContext) -> URL? { webView.url }
    func title(for context: WKWebExtensionContext) -> String? { webView.title }
}

final class Window: NSObject, WKWebExtensionWindow {
    var tab: Tab!
    func tabs(for context: WKWebExtensionContext) -> [any WKWebExtensionTab] { [tab] }
    func activeTab(for context: WKWebExtensionContext) -> (any WKWebExtensionTab)? { tab }
    func windowType(for context: WKWebExtensionContext) -> WKWebExtension.WindowType { .normal }
}

struct Failure: Error, CustomStringConvertible { let description: String; init(_ d: String) { description = d } }

@MainActor
final class Harness: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKWebExtensionControllerDelegate {
    var web: WKWebView!
    var window: NSWindow!
    var popupWindow: NSWindow?
    let extWindow = Window()
    var context: WKWebExtensionContext?
    var controller: WKWebExtensionController?
    var downloads: [[String: Any]] = []
    var active: [ObjectIdentifier: [String: Any]] = [:]
    var downloadDir = URL(fileURLWithPath: NSTemporaryDirectory())
    var loadWaiter: CheckedContinuation<Void, Error>?
    var warnings: [String] = []

    func handle(_ m: [String: Any]) async throws -> Any {
        let s = { (k: String) in m[k] as? String }
        switch s("cmd") {
        case "start": return try await start(m)
        case "goto":
            guard let u = s("url").flatMap(URL.init(string:)) else { throw Failure("bad url") }
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                loadWaiter = c
                web.load(URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData))
            }
            return web.url?.absoluteString ?? ""
        case "html":
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                loadWaiter = c
                web.loadSimulatedRequest(URLRequest(url: URL(string: s("url")!)!), responseHTML: s("html")!)
            }
            return true
        case "eval":
            let target = s("target") == "popup" ? popupView : web
            guard let target else { throw Failure("no popup") }
            return try await target.callAsyncJavaScript(s("js")!, arguments: m["args"] as? [String: Any] ?? [:], in: nil, contentWorld: .page) ?? NSNull()
        case "size":
            window.setContentSize(NSSize(width: m["width"] as! Double, height: m["height"] as! Double)); return true
        case "zoom":
            web.pageZoom = m["value"] as! Double; return true
        case "appearance":
            NSApp.appearance = NSAppearance(named: s("value") == "dark" ? .darkAqua : .aqua); return true
        case "mouse":
            try mouse(s("type")!, m["x"] as! Double, m["y"] as! Double, shift: m["shift"] as? Bool ?? false); return true
        case "key":
            key(s("chars")!, UInt16(m["code"] as! Int), shift: m["shift"] as? Bool ?? false); return true
        case "shot":
            let target = s("target") == "popup" ? popupView : web
            guard let target else { throw Failure("no popup") }
            let image = try await target.takeSnapshot(configuration: nil)
            guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) else { throw Failure("snapshot") }
            try png.write(to: URL(fileURLWithPath: s("path")!)); return [Int(rep.pixelsWide), Int(rep.pixelsHigh)]
        case "downloads": return downloads
        case "clearDownloads": downloads = []; return true
        case "warnings": return warnings + (context?.errors.map { "\($0)" } ?? [])
        case "cookies":
            for c in m["cookies"] as! [[String: Any]] {
                var p: [HTTPCookiePropertyKey: Any] = [.name: c["name"]!, .value: c["value"]!, .domain: c["domain"]!, .path: c["path"] ?? "/"]
                if c["secure"] as? Bool ?? true { p[.secure] = "TRUE" }
                if let cookie = HTTPCookie(properties: p) { await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) }
            }
            return true
        case "popup":
            guard let context, let action = context.action(for: extWindow.tab) else { throw Failure("no action") }
            action.closePopup()
            popupView = nil
            context.performAction(for: extWindow.tab)
            for _ in 0..<100 where popupView == nil || popupView!.isLoading { try await Task.sleep(for: .milliseconds(50)) }
            return popupView != nil
        case "grant":
            let status: WKWebExtensionContext.PermissionStatus = (m["allowed"] as? Bool ?? true) ? .grantedExplicitly : .deniedExplicitly
            for p in context!.webExtension.allRequestedMatchPatterns { context!.setPermissionStatus(status, for: p) }
            return true
        case "update":
            // Safari makes a new context under the same identifier; reloading the old one loses its messages.
            try controller!.unload(context!)
            context = try await makeContext(extensionDir!)
            try controller!.load(context!)
            return true
        case "manifest":
            guard let e = context?.webExtension else { return NSNull() }
            return ["permissions": e.requestedPermissions.map(\.rawValue).sorted(), "hosts": e.allRequestedMatchPatterns.map(\.string).sorted(),
                    "errors": e.errors.map { "\($0)" }, "background": e.hasBackgroundContent, "version": e.version ?? "", "name": e.displayName ?? ""]
        case "quit": NSApp.terminate(nil); return true
        default: throw Failure("unknown cmd")
        }
    }

    var popupView: WKWebView?

    var extensionDir: String?

    func makeContext(_ dir: String) async throws -> WKWebExtensionContext {
        let ext = try await WKWebExtension(resourceBaseURL: URL(fileURLWithPath: dir, isDirectory: true))
        let ctx = WKWebExtensionContext(for: ext)
        // Safari keeps both across updates.
        ctx.uniqueIdentifier = "ghd-e2e"
        ctx.baseURL = URL(string: "webkit-extension://9f688ce8-e7b3-483e-b721-d14be5034a99/")!
        ctx.isInspectable = true
        ctx.hasAccessToPrivateData = true // a throwaway session counts as Private Browsing
        for p in ext.requestedPermissions { ctx.setPermissionStatus(.grantedExplicitly, for: p) }
        for p in ext.allRequestedMatchPatterns { ctx.setPermissionStatus(.grantedExplicitly, for: p) }
        return ctx
    }

    func start(_ m: [String: Any]) async throws -> Any {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.applicationNameForUserAgent = "Version/27.2 Safari/605.1.15"
        config.preferences.isElementFullscreenEnabled = false
        if let dir = m["extension"] as? String {
            extensionDir = dir
            let ctx = try await makeContext(dir)
            let cc = WKWebExtensionController(configuration: .nonPersistent())
            cc.delegate = self
            config.webExtensionController = cc
            controller = cc; context = ctx
        }
        if let dir = m["downloads"] as? String { downloadDir = URL(fileURLWithPath: dir, isDirectory: true) }
        let size = NSRect(x: 0, y: 0, width: m["width"] as? Double ?? 1280, height: m["height"] as? Double ?? 860)
        web = WKWebView(frame: size, configuration: config)
        web.navigationDelegate = self; web.uiDelegate = self
        // Kept off every display: tests must not flash windows at whoever is using the Mac.
        window = OffscreenWindow(contentRect: size, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = web
        window.acceptsMouseMovedEvents = true
        // An off-screen window counts as occluded and WebKit stops painting it.
        if web.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) { web.setValue(false, forKey: "windowOcclusionDetectionEnabled") }
        window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
        window.orderFrontRegardless()
        window.makeFirstResponder(web)
        extWindow.tab = Tab(web, extWindow)
        if let controller, let context {
            controller.didOpenWindow(extWindow); controller.didOpenTab(extWindow.tab); controller.didFocusWindow(extWindow)
            try controller.load(context)
            controller.didActivateTab(extWindow.tab, previousActiveTab: nil)
        }
        return true
    }

    func mouse(_ type: String, _ x: Double, _ y: Double, shift: Bool) throws {
        let p = NSPoint(x: x, y: web.bounds.height - y)
        let flags: NSEvent.ModifierFlags = shift ? .shift : []
        func send(_ t: NSEvent.EventType, _ clicks: Int) {
            guard let e = NSEvent.mouseEvent(with: t, location: p, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: t == .leftMouseDown ? 1 : 0) else { return }
            switch t {
            case .leftMouseDown: web.mouseDown(with: e)
            case .leftMouseUp: web.mouseUp(with: e)
            default:
                // WebKit ignores real moves over a window that is not on a display.
                let simulate = NSSelectorFromString("_simulateMouseMove:")
                if web.responds(to: simulate) { web.perform(simulate, with: e) } else { web.mouseMoved(with: e) }
            }
        }
        send(.mouseMoved, 0)
        if type == "click" { send(.leftMouseDown, 1); send(.leftMouseUp, 1) }
    }

    func key(_ chars: String, _ code: UInt16, shift: Bool) {
        for t in [NSEvent.EventType.keyDown, .keyUp] {
            if let e = NSEvent.keyEvent(with: t, location: .zero, modifierFlags: shift ? .shift : [], timestamp: ProcessInfo.processInfo.systemUptime,
                                        windowNumber: window.windowNumber, context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false, keyCode: code) {
                t == .keyDown ? web.keyDown(with: e) : web.keyUp(with: e)
            }
        }
    }

    // MARK: navigation
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { loadWaiter?.resume(); loadWaiter = nil }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { loadWaiter?.resume(throwing: e); loadWaiter = nil }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { loadWaiter?.resume(throwing: e); loadWaiter = nil }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { warnings.append("web content process terminated") }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, preferences p: WKWebpagePreferences) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
        (a.shouldPerformDownload ? .download : .allow, p)
    }
    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        let disposition = (r.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        return !r.canShowMIMEType || disposition.hasPrefix("attachment") ? .download : .allow
    }
    func webView(_ w: WKWebView, navigationAction a: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, navigationResponse r: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async { warnings.append("alert: \(m)") }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async -> Bool { warnings.append("confirm: \(m)"); return true }

    // MARK: downloads
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String) async -> URL? {
        let url = downloadDir.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        let file = url.appendingPathComponent(name)
        active[ObjectIdentifier(d)] = ["name": name, "path": file.path, "url": d.originalRequest?.url?.absoluteString ?? ""]
        return file
    }
    func downloadDidFinish(_ d: WKDownload) {
        var e = active.removeValue(forKey: ObjectIdentifier(d)) ?? [:]; e["ok"] = true; downloads.append(e)
    }
    func download(_ d: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        var e = active.removeValue(forKey: ObjectIdentifier(d)) ?? [:]; e["ok"] = false; e["error"] = "\(error)"; downloads.append(e)
    }

    // MARK: extension controller
    func webExtensionController(_ c: WKWebExtensionController, openWindowsFor ctx: WKWebExtensionContext) -> [any WKWebExtensionWindow] { [extWindow] }
    func webExtensionController(_ c: WKWebExtensionController, focusedWindowFor ctx: WKWebExtensionContext) -> (any WKWebExtensionWindow)? { extWindow }
    func webExtensionController(_ c: WKWebExtensionController, presentActionPopup action: WKWebExtension.Action, for ctx: WKWebExtensionContext) async throws {
        guard let view = action.popupWebView else { return }
        popupView = view
        // Safari's popup is always in view; this window is not, and WebKit slows the timers of what it thinks is hidden.
        for key in ["hiddenPageDOMTimerThrottlingEnabled", "hiddenPageDOMTimerThrottlingAutoIncreases", "pageVisibilityBasedProcessSuppressionEnabled"]
        where view.configuration.preferences.responds(to: NSSelectorFromString("_set" + key.prefix(1).uppercased() + key.dropFirst() + ":")) {
            view.configuration.preferences.setValue(false, forKey: key)
        }
        let w = OffscreenWindow(contentRect: NSRect(x: 0, y: 0, width: 260, height: 160), styleMask: [.borderless], backing: .buffered, defer: false)
        w.contentView = view
        if view.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) { view.setValue(false, forKey: "windowOcclusionDetectionEnabled") }
        w.setFrameOrigin(NSPoint(x: -20000, y: -20000)); w.orderFrontRegardless()
        popupWindow = w
    }
}

/// AppKit drags windows back on screen; this one stays where it is put, and
/// claims key status so focus rings and :focus-visible behave as in Safari.
final class OffscreenWindow: NSWindow {
    override func constrainFrameRect(_ r: NSRect, to s: NSScreen?) -> NSRect { r }
    override var canBecomeKey: Bool { true }
    override var isKeyWindow: Bool { true }
    override var isMainWindow: Bool { true }
}

setvbuf(stdout, nil, _IOLBF, 0)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let harness = MainActor.assumeIsolated { Harness() }

func reply(_ o: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed])) ?? Data(#"{"error":"unserialisable result"}"#.utf8)
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

Thread.detachNewThread {
    while let line = readLine() {
        guard let m = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
        nonisolated(unsafe) let message = m
        let id = m["id"] ?? 0
        nonisolated(unsafe) let rid = id
        Task { @MainActor in
            do { reply(["id": rid, "result": try await harness.handle(message)]) }
            catch { reply(["id": rid, "error": "\((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)"]) }
        }
    }
    DispatchQueue.main.async { NSApp.terminate(nil) }
}
app.run()
