// A detached WKWebView with no NSWindow. The Rust fixture supplies the real
// proxy, its content rules, and a second reserved loopback port over stdin.
import AppKit
import Network
import WebKit

struct Fixture: Decodable {
    let url: URL
    let port: UInt16
    let password: String
    let rules: String
    let store: URL
}

final class Check: NSObject, WKNavigationDelegate {
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        fputs("The fixture document loaded.\n", stderr)
        view.callAsyncJavaScript("""
            const allowed = await fetch('/asset').then(r => r.text());
            let refused = false;
            try { await fetch(document.body.dataset.other, { mode: 'no-cors' }); }
            catch { refused = true; }
            const socketRefused = await new Promise(resolve => {
                const ws = new WebSocket(document.body.dataset.other.replace('http:', 'ws:'));
                ws.onopen = () => { ws.close(); resolve(false); };
                ws.onerror = () => resolve(true);
            });
            const sibling = new URL(document.body.dataset.other);
            sibling.hostname = location.hostname;
            let siblingRefused = false;
            try { await fetch(sibling, { mode: 'no-cors' }); }
            catch { siblingRefused = true; }
            const ownSocket = await new Promise(resolve => {
                const ws = new WebSocket(location.origin.replace('http:', 'ws:') + '/socket');
                ws.onmessage = event => { ws.close(); resolve(event.data); };
                ws.onerror = () => resolve(false);
            });
            return ownSocket === 'ok' && siblingRefused && socketRefused && allowed === 'fixture asset' && refused;
            """, arguments: [:], in: nil, in: .page) { result in
            if case .success(let value) = result, value as? Bool == true { exit(0) }
            exit(2)
        }
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fputs("The detached WebKit preview failed to load (\((error as NSError).code)).\n", stderr)
        exit(3)
    }
}

let fixture = try JSONDecoder().decode(Fixture.self, from: FileHandle.standardInput.readDataToEndOfFile())
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.finishLaunching()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let hosts = NSSelectorFromString("_setAllowedNetworkHosts:")
guard config.responds(to: hosts) else { exit(6) }
_ = config.perform(hosts, with: NSSet(object: fixture.url.host!))
var proxy = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: fixture.port)!))
proxy.applyCredential(username: "preview", password: fixture.password)
config.websiteDataStore.proxyConfigurations = [proxy]
let check = Check()
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 720, height: 480), configuration: config)
view.navigationDelegate = check
WKContentRuleListStore(url: fixture.store)!.compileContentRuleList(forIdentifier: "preview", encodedContentRuleList: fixture.rules) { list, _ in
    guard let list else { exit(4) }
    defer { try? FileManager.default.removeItem(at: fixture.store) }
    view.configuration.userContentController.add(list)
    fputs("The WebKit content rules compiled.\n", stderr)
    view.load(URLRequest(url: fixture.url))
}
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { exit(5) }
RunLoop.main.run()
