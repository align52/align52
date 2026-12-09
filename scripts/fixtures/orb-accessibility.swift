// Read only the windows of the disposable host. The orb is an AppKit dialog,
// outside the web page. A missing window tree or missing focus invalidates a sample.
import AppKit
import ApplicationServices
import Carbon

let args = CommandLine.arguments
guard (3...4).contains(args.count), let pid = Int32(args[1]),
      let running = NSRunningApplication(processIdentifier: pid),
      running.executableURL?.resolvingSymlinksInPath().path ==
        URL(fileURLWithPath: args[2]).resolvingSymlinksInPath().path else { exit(2) }

if args.last == "accent" {
    // Ask the active layout for a dead key followed by a letter. No input source changes.
    let layout = TISCopyCurrentKeyboardLayoutInputSource().takeRetainedValue()
    guard let raw = TISGetInputSourceProperty(layout, kTISPropertyUnicodeKeyLayoutData) else { exit(5) }
    let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue()
    let keyboard = UnsafeRawPointer(CFDataGetBytePtr(data)!).assumingMemoryBound(to: UCKeyboardLayout.self)
    func translate(_ key: UInt16, _ modifiers: UInt32, _ state: inout UInt32) -> String {
        var units = [UniChar](repeating: 0, count: 16), length = 0
        let result = UCKeyTranslate(keyboard, key, UInt16(kUCKeyActionDown), modifiers,
            UInt32(LMGetKbdType()), 0, &state, units.count, &length, &units)
        return result == noErr ? String(utf16CodeUnits: units, count: length) : ""
    }
    for flags: UInt32 in [0, UInt32(optionKey >> 8), UInt32(shiftKey >> 8)] {
        for key: UInt16 in 0..<51 {
            var state: UInt32 = 0
            _ = translate(key, flags, &state)
            guard state & 0xffff != 0 else { continue }
            for letter: UInt16 in [14, 0, 31, 32, 34] {
                var end = state
                let text = translate(letter, 0, &end)
                if end & 0xffff == 0 && text.count == 1 && text.unicodeScalars.contains(where: { !$0.isASCII }) {
                    print(key, flags, letter, text)
                    exit(0)
                }
            }
        }
    }
    exit(1)
}

if args.last == "emoji" {
    // The character picker is presented by a system input service. Read only
    // the window numbers belonging to those services, never another app's contents.
    let ids = ["com.apple.CharacterPaletteIM", "com.apple.EmojiFunctionRowItem-Container"]
    let pids = Set(ids.flatMap { NSRunningApplication.runningApplications(withBundleIdentifier: $0) }.map(\.processIdentifier))
    let visible = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let picker = visible.filter { pids.contains($0[kCGWindowOwnerPID as String] as? Int32 ?? -1) }
    let numbers = picker.compactMap { $0[kCGWindowNumber as String] as? Int }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: numbers))
    exit(0)
}

func value(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(item, name as CFString, &result)
    switch error {
    case .success: return result
    case .noValue, .attributeUnsupported: return nil
    case .invalidUIElement: exit(8) // The page redrew during this walk. Read the new tree.
    default: fputs("Cannot read \(name): AX error \(error.rawValue)\n", stderr); exit(3)
    }
}

let app = AXUIElementCreateApplication(pid)
let windows = value(app, "AXWindows") as? [AXUIElement] ?? []
let focused = value(app, "AXFocusedUIElement")

var found = Set<String>(), dialogs = [String]()
var visited = Set<AXUIElement>()
func visit(_ item: AXUIElement) {
    guard visited.insert(item).inserted else { return }
    let role = value(item, "AXRole") as? String ?? ""
    let subrole = value(item, "AXSubrole") as? String ?? ""
    let words = ["AXTitle", "AXDescription", "AXIdentifier", "AXHelp", "AXValue", "AXRoleDescription"].compactMap { value(item, $0) as? String }
    let compact = words.joined(separator: " ").lowercased().filter { $0.isLetter }
    if (role == "AXWindow" && subrole == "AXDialog") || compact.contains("siriwaveformorb") || compact.contains("writingtoolsaffordance") ||
       ((role == "AXWindow" || subrole.contains("Dialog")) && compact.contains("writingtools")) {
        found.insert(([role, subrole] + words).joined(separator: " "))
    }
    if role == "AXWindow" || subrole.contains("Dialog") { dialogs.append(([role, subrole] + words).joined(separator: " ")) }
    for child in value(item, "AXChildren") as? [AXUIElement] ?? [] { visit(child) }
}
for window in windows { visit(window) }
// An attached AXDialog can be a direct application child outside AXWindows.
for child in value(app, "AXChildren") as? [AXUIElement] ?? [] {
    if value(child, "AXRole") as? String != "AXMenuBar" { visit(child) }
}
let sample: [String: Any] = [
    "active": running.isActive, "role": focused.flatMap { value($0 as! AXUIElement, "AXRole") as? String } ?? "",
    "elements": visited.count, "matches": found.sorted(), "windows": dialogs
]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: sample))
