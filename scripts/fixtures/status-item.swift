// “Terminals first”. Inspect and operate only the disposable host named by its PID and executable.
import AppKit
import ApplicationServices

let args = CommandLine.arguments
guard args.count >= 4, let pid = Int32(args[1]),
      NSRunningApplication(processIdentifier: pid)?.executableURL?.standardizedFileURL.path ==
        URL(fileURLWithPath: args[2]).standardizedFileURL.path else { exit(2) }
if args[3] == "display" {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let locked = session?["CGSSessionScreenIsLocked"] as? Bool ?? false
    print(locked ? "locked" : CGDisplayIsAsleep(CGMainDisplayID()) != 0 ? "asleep" : "awake")
    exit(0)
}
if args[3] == "peer" {
    let peer = NSApplication.shared
    peer.setActivationPolicy(.regular)
    let window = NSWindow(contentRect: NSRect(x: 80, y: 100, width: 320, height: 120),
                          styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "Align52 foreground fixture"
    window.makeKeyAndOrderFront(nil)
    peer.activate(ignoringOtherApps: true)
    withExtendedLifetime(window) { peer.run() }
    exit(0)
}
if args[3] == "host-front" {
    exit(NSRunningApplication(processIdentifier: pid)?.isActive == true ? 0 : 9)
}
if ["peer-front", "talk-down", "talk-up"].contains(args[3]) {
    // A release may reach the fixture host now showing the New session sheet.
    guard args.count == 5, let otherPID = Int32(args[4]),
          let other = NSRunningApplication(processIdentifier: otherPID),
          other.isActive || (args[3] == "talk-up" && NSRunningApplication(processIdentifier: pid)?.isActive == true),
          other.executableURL?.standardizedFileURL == URL(fileURLWithPath: args[0]).standardizedFileURL else { exit(9) }
    if args[3] != "peer-front" {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: args[3] == "talk-down") else { exit(10) }
        event.flags = [.maskAlternate, .maskControl, .maskShift]
        event.post(tap: .cghidEventTap)
    }
    exit(0)
}
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}
func children(_ element: AXUIElement) -> [AXUIElement] {
    attribute(element, "AXChildren") as? [AXUIElement] ?? []
}
func words(_ element: AXUIElement) -> String {
    ["AXTitle","AXDescription","AXHelp"].compactMap { attribute(element,$0) as? String }.joined(separator:" ")
}
let app = AXUIElementCreateApplication(pid)
guard let extra = attribute(app,"AXExtrasMenuBar") else {
    FileHandle.standardError.write(Data("Fixture status item unavailable through Accessibility\n".utf8))
    exit(3)
}
let items = children(extra as! AXUIElement)
guard let item = items.first(where:{ words($0).contains("Align52") }) else { exit(4) }
print(words(item))
if args[3] == "choose" || args[3] == "first" {
    guard args.count == 5 else { exit(5) }
    // AppKit can track the menu synchronously until an item is chosen.
    DispatchQueue.global().async { _ = AXUIElementPerformAction(item,kAXPressAction as CFString) }
    for _ in 0..<40 {
        let entries = children(item).flatMap(children)
        if args[3] == "first", let first = entries.first {
            print(words(first))
            guard words(first).contains(args[4]) else { exit(8) }
            if let menu = children(item).first { _ = AXUIElementPerformAction(menu,kAXCancelAction as CFString) }
            exit(0)
        }
        for entry in entries where words(entry).contains(args[4]) {
            print(words(entry))
            exit(AXUIElementPerformAction(entry,kAXPressAction as CFString) == .success ? 0 : 6)
        }
        Thread.sleep(forTimeInterval:0.05)
    }
    exit(7)
}
