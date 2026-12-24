//! AppKit support for workspace windows, the folder picker and pasteboard.
use block2::RcBlock;
use objc2::{msg_send, rc::Retained, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSEvent, NSModalResponseOK, NSOpenPanel, NSWindow};
use objc2_foundation::NSPoint;
use std::{path::PathBuf, ptr::NonNull};

/// “The workspace”. Keep Align52’s printed shortcuts on every keyboard layout.
pub fn keep_shortcut_labels() {
    let Some(bar) = NSApplication::sharedApplication(mtm()).mainMenu() else { return };
    for heading in bar.itemArray().iter() {
        let Some(menu) = heading.submenu() else { continue };
        for item in menu.itemArray().iter() {
            if align52_proto::keys::APP_KEYS
                .iter()
                .any(|command| command.menu && command.name == item.title().to_string())
            {
                item.setAllowsAutomaticKeyEquivalentLocalization(false);
                item.setAllowsAutomaticKeyEquivalentMirroring(false);
            }
        }
    }
}

pub fn mtm() -> MainThreadMarker {
    MainThreadMarker::new().expect("main thread")
}

pub fn ns_window_number(ptr: usize) -> isize {
    unsafe { &*(ptr as *const NSWindow) }.windowNumber()
}
/// Puts a window in front of every app's, without making this app the active one or the window key.
pub fn order_front(ptr: usize) {
    unsafe { &*(ptr as *const NSWindow) }.orderFrontRegardless()
}
/// Puts a window behind every other of its level, where a passive run's window opens.
pub fn order_back(ptr: usize) {
    unsafe { &*(ptr as *const NSWindow) }.orderBack(None)
}
/// Whether this app is active.
pub fn app_active() -> bool {
    objc2_app_kit::NSRunningApplication::currentApplication().isActive()
}

/// Whether the Mac is in Low Power Mode.
/// How far below the window's top edge the window's own buttons are placed so that their middle is the middle of the
/// page's top row (38 points, so 19). Measured on macOS 27 in the running app: at 18 their middle was at 16 and at 24
/// at 22, so the middle is this value less 2. Earlier systems, where the buttons are smaller, keep the value they had;
/// nobody measured them again.
pub fn window_buttons_top() -> f64 {
    if objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion().majorVersion >= 26 {
        21.0
    } else {
        18.0
    }
}

pub fn low_power() -> bool {
    objc2_foundation::NSProcessInfo::processInfo().isLowPowerModeEnabled()
}

/// Calls `changed` on the main thread whenever Low Power Mode begins or ends; nothing runs between.
pub fn watch_power(changed: impl Fn() + 'static) {
    let block = RcBlock::new(move |_: NonNull<objc2_foundation::NSNotification>| changed());
    let center = objc2_foundation::NSNotificationCenter::defaultCenter();
    let name = objc2_foundation::NSString::from_str("NSProcessInfoPowerStateDidChangeNotification");
    let queue = objc2_foundation::NSOperationQueue::mainQueue();
    // The observer lives as long as the app.
    std::mem::forget(unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(&name), None, Some(&queue), &block)
    });
}

/// Calls `changed` on the main thread with each of the system's own notices `names` (from the app's notification
/// centre, or with `workspace` the workspace's); nothing runs between. The observers live as long as the app.
fn observe(
    names: &[&str],
    object: Option<&objc2::runtime::AnyObject>,
    workspace: bool,
    changed: impl Fn(&str) + 'static,
) {
    let changed = std::rc::Rc::new(changed);
    let center = match workspace {
        true => objc2_app_kit::NSWorkspace::sharedWorkspace().notificationCenter(),
        false => objc2_foundation::NSNotificationCenter::defaultCenter(),
    };
    let queue = objc2_foundation::NSOperationQueue::mainQueue();
    for name in names {
        let (told, said) = (changed.clone(), name.to_string());
        let block = RcBlock::new(move |_: NonNull<objc2_foundation::NSNotification>| told(&said));
        let name = objc2_foundation::NSString::from_str(name);
        // SAFETY: the block takes the notification as AppKit hands it, on the main queue.
        std::mem::forget(unsafe {
            center.addObserverForName_object_queue_usingBlock(Some(&name), object, Some(&queue), &block)
        });
    }
}

// A window owns one registration on the main thread. Releasing its token
// alone would leave the notification centre holding the block.
struct SeenObserver(Retained<objc2::runtime::ProtocolObject<dyn objc2::runtime::NSObjectProtocol>>);

impl Drop for SeenObserver {
    fn drop(&mut self) {
        // SAFETY: this centre supplied the token and still owns the registration.
        unsafe { objc2_foundation::NSNotificationCenter::defaultCenter().removeObserver(self.0.as_ref()) }
    }
}

thread_local! {
    static SEEN: std::cell::RefCell<std::collections::HashMap<String, SeenObserver>> = Default::default();
}

pub fn unwatch_seen(label: &str) {
    SEEN.with_borrow_mut(|seen| seen.remove(label));
}

#[test]
fn closing_the_window_unregisters_its_visibility_callback() {
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};
    let center = NSNotificationCenter::defaultCenter();
    let name = NSString::from_str("Align52VisibilityFixture");
    let count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = count.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    });
    let token = unsafe { center.addObserverForName_object_queue_usingBlock(Some(&name), None, None, &block) };
    SEEN.with_borrow_mut(|seen| seen.insert("fixture".into(), SeenObserver(token)));
    unsafe { center.postNotificationName_object(&name, None) };
    unwatch_seen("fixture");
    unsafe { center.postNotificationName_object(&name, None) };
    assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed), 1);
}

/// Calls `changed` with whether the window `ptr` can be seen at all, whenever AppKit says that changed: none of it is
/// on screen while it is minimised, hidden with the app, on another Space, or wholly covered. The app can stay the
/// active one, and the window the key one, through a switch to an empty Space. The observer lives as long as the window.
pub fn watch_seen(label: &str, ptr: usize, changed: impl Fn(bool) + 'static) {
    let block = RcBlock::new(move |notice: NonNull<objc2_foundation::NSNotification>| {
        // SAFETY: AppKit hands the notice on the main queue; its object is the window it is about, alive while it says so.
        let window = unsafe { notice.as_ref() }.object().and_then(|o| o.downcast::<NSWindow>().ok());
        changed(window.is_none_or(|w| w.occlusionState().contains(objc2_app_kit::NSWindowOcclusionState::Visible)));
    });
    let center = objc2_foundation::NSNotificationCenter::defaultCenter();
    let name = objc2_foundation::NSString::from_str("NSWindowDidChangeOcclusionStateNotification");
    let queue = objc2_foundation::NSOperationQueue::mainQueue();
    let object: &objc2::runtime::AnyObject = unsafe { &*(ptr as *const NSWindow) }.as_ref();
    // SAFETY: the block takes the notification as AppKit hands it, on the main queue.
    let token =
        unsafe { center.addObserverForName_object_queue_usingBlock(Some(&name), Some(object), Some(&queue), &block) };
    SEEN.with_borrow_mut(|seen| seen.insert(label.to_owned(), SeenObserver(token)));
}

/// Calls `changed` when this app becomes the active one (true) or stops being it (false), as the system says it: a
/// non-activating panel taking the keyboard is neither.
pub fn watch_active(changed: impl Fn(bool) + 'static) {
    let names = ["NSApplicationDidBecomeActiveNotification", "NSApplicationDidResignActiveNotification"];
    observe(&names, None, false, move |name| changed(name == names[0]));
}

/// The clipboard's text, or with `text`, the clipboard set to it (the workspace's Copy and Paste
/// buttons; ⌘C and ⌘V go through the Edit menu).
pub fn clipboard(text: Option<&str>, private: bool) -> Option<String> {
    // A passive run (the checks) uses a pasteboard of its own, never the person's.
    let board = if private {
        objc2_app_kit::NSPasteboard::pasteboardWithName(&objc2_foundation::NSString::from_str("com.align52.app.checks"))
    } else {
        objc2_app_kit::NSPasteboard::generalPasteboard()
    };
    // SAFETY: a constant AppKit exports.
    let kind = unsafe { objc2_app_kit::NSPasteboardTypeString };
    match text {
        Some(text) => {
            board.clearContents();
            board.setString_forType(&objc2_foundation::NSString::from_str(text), kind);
            None
        }
        None => board.stringForType(kind).map(|s| s.to_string()),
    }
}

/// A picture of a page as its web view draws it now, written to `path` as PNG at the display's own scale, then
/// `done`. The app pictures its own view, so a check's captures need no screen recording permission.
pub fn snapshot(webview: *mut std::ffi::c_void, path: PathBuf, done: impl Fn(bool) + 'static) {
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    let written = RcBlock::new(move |image: *mut NSImage, _error: *mut AnyObject| {
        // SAFETY: WebKit hands the block an NSImage or nil.
        let png = unsafe { image.as_ref() }.and_then(|image| {
            let tiff = image.TIFFRepresentation()?;
            let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
            // SAFETY: PNG takes no properties.
            unsafe {
                rep.representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &objc2_foundation::NSDictionary::new(),
                )
            }
        });
        done(png.is_some_and(|png| std::fs::write(&path, png.to_vec()).is_ok()));
    });
    // SAFETY: `webview` is the window's WKWebView; a nil configuration pictures all of it.
    let _: () = unsafe {
        msg_send![webview as *mut AnyObject, takeSnapshotWithConfiguration: std::ptr::null::<AnyObject>(), completionHandler: &*written]
    };
}

/// “The workspace”. WebKit copies the configuration at creation. Give the workspace
/// and each workspace window their own configuration before wry makes the view.
pub fn writing_configuration() -> Retained<objc2_web_kit::WKWebViewConfiguration> {
    use objc2::{runtime::NSObjectProtocol, sel};
    use objc2_app_kit::NSWritingToolsBehavior;
    // SAFETY: Both window builders run on the AppKit thread. macOS 15 added
    // this setter, which takes an NSWritingToolsBehavior (an NSInteger).
    unsafe {
        let config = objc2_web_kit::WKWebViewConfiguration::new(mtm());
        if config.respondsToSelector(sel!(setWritingToolsBehavior:)) {
            let _: () = msg_send![&*config, setWritingToolsBehavior: NSWritingToolsBehavior::None];
        }
        // On ProMotion displays WebKit otherwise schedules even a visible workspace near 60 Hz.
        // Look up the feature on this WebKit version and change only this view's preferences.
        use objc2::runtime::{AnyClass, AnyObject};
        use objc2_foundation::{NSArray, NSString};
        let preferences: Retained<AnyObject> = msg_send![&*config, preferences];
        let class: &AnyClass = msg_send![&*preferences, class];
        let has_features: bool = msg_send![class, respondsToSelector: sel!(_features)];
        let can_set: bool = msg_send![&*preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if has_features && can_set {
            let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
            for feature in features.iter() {
                let key: Retained<NSString> = msg_send![&*feature, key];
                if key.to_string() == "PreferPageRenderingUpdatesNear60FPSEnabled" {
                    let _: () = msg_send![&*preferences, _setEnabled: false, forFeature: &*feature];
                    break;
                }
            }
        }
        config
    }
}

/// macOS 27 also asks the text client whether to show the Siri button. Override
/// only that question on wry's WKWebView subclass. AppKit still handles marked
/// text, spelling and the character picker through their ordinary selectors.
pub fn suppress_writing_button(view: *mut std::ffi::c_void) {
    use objc2::{
        ffi,
        runtime::{AnyClass, AnyObject, Bool, Imp, Sel},
        sel,
    };
    extern "C-unwind" fn disabled(_: &AnyObject, _: Sel) -> Bool {
        Bool::NO
    }

    let gate = sel!(allowsWritingToolsAffordance);
    // SAFETY: with_webview supplies the live WKWebView. Asking -class gives
    // wry's class even if KVO has temporarily changed the object's isa.
    unsafe {
        let class: &AnyClass = msg_send![view.cast::<AnyObject>(), class];
        let base = AnyClass::get(c"WKWebView").expect("WebKit is loaded");
        if class.superclass() != Some(base) {
            return;
        }
        if let Some(method) = base.instance_method(gate) {
            let imp = std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel) -> Bool, Imp>(disabled);
            ffi::class_replaceMethod(
                std::ptr::from_ref(class).cast_mut(),
                gate,
                imp,
                ffi::method_getTypeEncoding(method),
            );
        }
    }
}

/// Read both switches from a built window for the native fixture. Older WebKit
/// versions omit the selectors, so the debug reply leaves those values empty.
pub fn writing_tools_state(view: *mut std::ffi::c_void) -> serde_json::Value {
    use objc2::{
        runtime::{AnyClass, AnyObject},
        sel,
    };
    // SAFETY: the debugger calls this on the main thread with wry's live WKWebView.
    unsafe {
        let view = view.cast::<AnyObject>();
        let config: *mut AnyObject = msg_send![view, configuration];
        let has_behavior: bool = msg_send![config, respondsToSelector: sel!(writingToolsBehavior)];
        let has_gate: bool = msg_send![view, respondsToSelector: sel!(allowsWritingToolsAffordance)];
        let behavior = has_behavior.then(|| -> isize { msg_send![config, writingToolsBehavior] });
        let allows = has_gate.then(|| -> bool { msg_send![view, allowsWritingToolsAffordance] });
        let class: &AnyClass = msg_send![view, class];
        let own_gate = class.instance_methods().iter().any(|m| m.name() == sel!(allowsWritingToolsAffordance));
        serde_json::json!({"behavior": behavior, "allows": allows, "ownGate": own_gate})
    }
}

/// Tab reaches every control of the app's own pages, its buttons too, and not only its fields: a WKWebView leaves
/// buttons and links out of Tab's reach unless the person turned on the system's keyboard navigation, and every
/// control of the pages is a button (a review found buttons out of reach).
/// WKPreferences `tabFocusesLinks` is the web view's own word for it; the page's preferences follow it at once.
pub fn tab_to_controls(webview: *mut std::ffi::c_void) {
    use objc2::runtime::AnyObject;
    // SAFETY: `webview` is the window's WKWebView; its configuration holds the preferences its pages run under, the
    // same object the view keeps, so setting one there sets it for the view.
    unsafe {
        let configuration: *mut AnyObject = msg_send![webview as *mut AnyObject, configuration];
        let preferences: *mut AnyObject = msg_send![configuration, preferences];
        let _: () = msg_send![preferences, setTabFocusesLinks: true];
    }
}

/// Tab (Shift-Tab with `back`) pressed in a web view, handed to that view as the keyboard would hand it, and to nothing
/// else: the debug channel's `tabkey`, so a check sees where Tab takes the keyboard in the app's own engine without
/// the system's keyboard or the app in front.
pub fn press_tab(webview: *mut std::ffi::c_void, back: bool) {
    press_view_key(webview, "\t", 48, back)
}
pub fn press_view_key(webview: *mut std::ffi::c_void, characters: &str, code: u16, back: bool) {
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSEventModifierFlags, NSEventType};
    let text = objc2_foundation::NSString::from_str(characters);
    let flags = if back { NSEventModifierFlags::Shift } else { NSEventModifierFlags::empty() };
    // SAFETY: `webview` is the window's WKWebView, an NSView in that window; a key event made for its window.
    unsafe {
        let window: *mut AnyObject = msg_send![webview as *mut AnyObject, window];
        let number: isize = if window.is_null() { 0 } else { msg_send![window, windowNumber] };
        // The view is its window's first responder, as it is once clicked: within the window only, the app in front
        // and the system's keyboard untouched.
        if !window.is_null() {
            let _: bool = msg_send![window, makeFirstResponder: webview as *mut AnyObject];
        }
        for down in [true, false] {
            let kind = if down { NSEventType::KeyDown } else { NSEventType::KeyUp };
            let Some(event) = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind, NSPoint::new(0.0, 0.0), flags, 0.0, number, None, &text, &text, false, code,
            ) else {
                continue;
            };
            if down {
                let _: () = msg_send![webview as *mut AnyObject, keyDown: &*event];
            } else {
                let _: () = msg_send![webview as *mut AnyObject, keyUp: &*event];
            }
        }
    }
}

/// Clicks a point in the fixture's child view without posting a system pointer event.
#[cfg(all(debug_assertions, feature = "review"))]
pub fn click_fixture_view(webview: &objc2_app_kit::NSView, x: f64, y: f64) {
    fixture_pointer(webview, PointerStep::Down, x, y);
    fixture_pointer(webview, PointerStep::Up, x, y);
}

#[cfg(all(debug_assertions, feature = "review"))]
#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PointerStep {
    Down,
    Drag,
    Up,
}

/// Deliver one event directly to this fixture's view, without moving the system cursor.
#[cfg(all(debug_assertions, feature = "review"))]
pub fn fixture_pointer(webview: &objc2_app_kit::NSView, step: PointerStep, x: f64, y: f64) {
    use objc2_app_kit::{NSEventModifierFlags, NSEventType};
    let size = webview.bounds().size;
    if !(0.0..size.width).contains(&x) || !(0.0..size.height).contains(&y) {
        return;
    }
    let Some(window) = webview.window() else { return };
    let kind = match step {
        PointerStep::Down => NSEventType::LeftMouseDown,
        PointerStep::Drag => NSEventType::LeftMouseDragged,
        PointerStep::Up => NSEventType::LeftMouseUp,
    };
    let y = if webview.isFlipped() { y } else { size.height - y };
    let location = webview.convertPoint_toView(NSPoint::new(x, y), None);
    let Some(event) = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        kind, location, NSEventModifierFlags::empty(), 0.0, window.windowNumber(), None, 0, 1, if matches!(step, PointerStep::Up) { 0.0 } else { 1.0 },
    ) else { return };
    match step {
        PointerStep::Down => webview.mouseDown(&event),
        PointerStep::Drag => webview.mouseDragged(&event),
        PointerStep::Up => webview.mouseUp(&event),
    }
}

/// Holds a web view to `rules`, a content rule list (frames.rs): compiled into `store`, a folder of this app's data,
/// and added to the view's own controller, so it holds for every load in every frame from then on. `done` hears
/// whether it holds.
pub fn confine(webview: *mut std::ffi::c_void, rules: &str, store: &std::path::Path, done: impl Fn(bool) + 'static) {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSString, NSURL};
    // The window can close while WebKit compiles. Keep its controller alive
    // until the completion block has finished with it.
    let controller: Retained<AnyObject> = unsafe {
        let view = webview.cast::<AnyObject>();
        let configuration: Retained<AnyObject> = msg_send![view, configuration];
        msg_send![&*configuration, userContentController]
    };
    let compiled = RcBlock::new(move |list: *mut AnyObject, _error: *mut AnyObject| {
        if !list.is_null() {
            // SAFETY: WebKit supplies the compiled list for this controller.
            unsafe {
                let _: () = msg_send![&*controller, addContentRuleList: list];
            }
        }
        done(!list.is_null());
    });
    let at = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(&store.display().to_string()), true);
    // SAFETY: public WebKit API, on the main thread; the block is copied by the store.
    unsafe {
        let store: *mut AnyObject = msg_send![objc2::class!(WKContentRuleListStore), storeWithURL: &*at];
        let identifier = if rules == crate::frames::RULES { "align52-frames" } else { "align52-remote-preview" };
        let _: () = msg_send![store, compileContentRuleListForIdentifier: &*NSString::from_str(identifier),
            encodedContentRuleList: &*NSString::from_str(rules), completionHandler: &*compiled];
    }
}

/// A folder panel, in front of every app; the person chose to open it. It opens in `at` where one is given.
pub fn pick_folder(at: Option<&str>) -> Option<PathBuf> {
    use objc2_foundation::{NSString, NSURL};
    let mtm = mtm();
    let open = NSOpenPanel::openPanel(mtm);
    open.setCanChooseDirectories(true);
    open.setCanChooseFiles(false);
    open.setAllowsMultipleSelection(false);
    open.setCanCreateDirectories(true);
    if let Some(at) = at {
        open.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(&NSString::from_str(at), true)));
    }
    let chosen = open.runModal() == NSModalResponseOK;
    chosen.then(|| open.URL().and_then(|url| url.path()).map(|p| PathBuf::from(p.to_string()))).flatten()
}

/// The places of the keys whose name is what they print, as the Mac numbers them (its virtual key codes) and as a
/// web page does (`KeyboardEvent.code`, WebKit's table): letters, digits and the signs.
#[rustfmt::skip]
const PLACES: [(u16, &str); 50] = [
    (0x00, "KeyA"), (0x01, "KeyS"), (0x02, "KeyD"), (0x03, "KeyF"), (0x04, "KeyH"), (0x05, "KeyG"), (0x06, "KeyZ"),
    (0x07, "KeyX"), (0x08, "KeyC"), (0x09, "KeyV"), (0x0A, "IntlBackslash"), (0x0B, "KeyB"), (0x0C, "KeyQ"),
    (0x0D, "KeyW"), (0x0E, "KeyE"), (0x0F, "KeyR"), (0x10, "KeyY"), (0x11, "KeyT"), (0x12, "Digit1"), (0x13, "Digit2"),
    (0x14, "Digit3"), (0x15, "Digit4"), (0x16, "Digit6"), (0x17, "Digit5"), (0x18, "Equal"), (0x19, "Digit9"),
    (0x1A, "Digit7"), (0x1B, "Minus"), (0x1C, "Digit8"), (0x1D, "Digit0"), (0x1E, "BracketRight"), (0x1F, "KeyO"),
    (0x20, "KeyU"), (0x21, "BracketLeft"), (0x22, "KeyI"), (0x23, "KeyP"), (0x25, "KeyL"), (0x26, "KeyJ"),
    (0x27, "Quote"), (0x28, "KeyK"), (0x29, "Semicolon"), (0x2A, "Backslash"), (0x2B, "Comma"), (0x2C, "Slash"),
    (0x2D, "KeyN"), (0x2E, "KeyM"), (0x2F, "Period"), (0x32, "Backquote"), (0x5D, "IntlYen"), (0x5E, "IntlRo"),
];

/// What each of those keys prints with no modifier, by its place, in the keyboard layout in use (`host.layout`): the
/// page names a key bound by its place as the person's keyboard prints it (keys.ts `learnLayout`), which a Mac's web
/// view cannot say itself. A dead key is given as its mark. Empty when the layout has no Unicode table to read. On
/// the main thread, where the text input sources must be asked.
pub fn layout() -> serde_json::Map<String, serde_json::Value> {
    use std::ffi::c_void;
    #[link(name = "Carbon", kind = "framework")]
    unsafe extern "C" {
        fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
        fn TISGetInputSourceProperty(source: *mut c_void, key: *const c_void) -> *const c_void;
        fn LMGetKbdType() -> u8;
        fn UCKeyTranslate(
            layout: *const c_void,
            code: u16,
            action: u16,
            modifiers: u32,
            keyboard: u32,
            options: u32,
            dead: *mut u32,
            most: usize,
            length: *mut usize,
            chars: *mut u16,
        ) -> i32;
        static kTISPropertyUnicodeKeyLayoutData: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFDataGetBytePtr(data: *const c_void) -> *const u8;
        fn CFRelease(object: *const c_void);
    }
    // kUCKeyActionDisplay, and kUCKeyTranslateNoDeadKeysMask: a dead key gives its own mark.
    const DISPLAY: u16 = 3;
    const NO_DEAD_KEYS: u32 = 1;
    let mut out = serde_json::Map::new();
    // SAFETY: public Carbon API, on the main thread (`host.layout` is answered there); the source is released once
    // read, and the layout data is the source's, read while it is held.
    unsafe {
        let source = TISCopyCurrentKeyboardLayoutInputSource();
        if source.is_null() {
            return out;
        }
        let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
        if !data.is_null() {
            let table = CFDataGetBytePtr(data) as *const c_void;
            let keyboard = u32::from(LMGetKbdType());
            for (code, place) in PLACES {
                let (mut dead, mut length, mut chars) = (0u32, 0usize, [0u16; 4]);
                let status = UCKeyTranslate(
                    table,
                    code,
                    DISPLAY,
                    0,
                    keyboard,
                    NO_DEAD_KEYS,
                    &mut dead,
                    chars.len(),
                    &mut length,
                    chars.as_mut_ptr(),
                );
                let printed = String::from_utf16_lossy(&chars[..length.min(chars.len())]);
                if status == 0 && printed.chars().count() == 1 && !printed.trim().is_empty() {
                    out.insert(place.into(), printed.to_lowercase().into());
                }
            }
        }
        CFRelease(source);
    }
    out
}

/// Configure before constructing the view. A supplied wry configuration
/// owns its website data store, even when the builder also requests incognito.
pub fn live_page_configuration(server: bool) -> Result<Retained<objc2_web_kit::WKWebViewConfiguration>, String> {
    use objc2::{
        class,
        runtime::{AnyObject, NSObjectProtocol},
        sel,
    };
    unsafe {
        let config = objc2_web_kit::WKWebViewConfiguration::new(mtm());
        if !server && !config.respondsToSelector(sel!(_setAllowedNetworkHosts:)) {
            return Err("WebKit cannot disable network access for this page.".into());
        }
        let store: Retained<AnyObject> = msg_send![class!(WKWebsiteDataStore), nonPersistentDataStore];
        let _: () = msg_send![&*config, setWebsiteDataStore: &*store];
        if !server {
            let empty: Retained<AnyObject> = msg_send![class!(NSSet), set];
            let _: () = msg_send![&*config, _setAllowedNetworkHosts: &*empty];
        }
        let preferences: Retained<AnyObject> = msg_send![&*config, preferences];
        let class: &objc2::runtime::AnyClass = msg_send![&*preferences, class];
        let has_features: bool = msg_send![class, respondsToSelector: sel!(_features)];
        let can_set: bool = msg_send![&*preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if has_features && can_set {
            let features: Retained<objc2_foundation::NSArray<AnyObject>> = msg_send![class, _features];
            for feature in features.iter() {
                let key: Retained<objc2_foundation::NSString> = msg_send![&*feature, key];
                let key = key.to_string();
                if ["WebRTC", "PeerConnection", "DNSPrefetch", "WebTransport"].iter().any(|name| key.contains(name)) {
                    let _: () = msg_send![&*preferences, _setEnabled: false, forFeature: &*feature];
                }
            }
        }
        if config.respondsToSelector(sel!(_setCPULimit:)) {
            let _: () = msg_send![&*config, _setCPULimit: 1.0_f64];
        }
        Ok(config)
    }
}

/// Only this nonpersistent data store can authenticate to the preview proxy.
pub fn preview_configuration(
    origin: &tauri::Url,
    proxy: Option<&crate::targets::preview_proxy::PreviewProxy>,
) -> Result<Retained<objc2_web_kit::WKWebViewConfiguration>, String> {
    use objc2::{runtime::AnyObject, sel};
    use objc2_foundation::NSArray;
    use std::ffi::{c_char, CString};
    let config = live_page_configuration(true)?;
    unsafe {
        let supported: bool = msg_send![&*config, respondsToSelector: sel!(_setAllowedNetworkHosts:)];
        if !supported {
            return Err("WebKit cannot restrict this environment preview to its own host.".into());
        }
        let host = objc2_foundation::NSString::from_str(origin.host_str().ok_or("The preview has no host.")?);
        let allowed: Retained<AnyObject> = msg_send![objc2::class!(NSSet), setWithObject: &*host];
        let _: () = msg_send![&*config, _setAllowedNetworkHosts: &*allowed];
    }
    let Some(proxy) = proxy else { return Ok(config) };
    #[link(name = "Network", kind = "framework")]
    extern "C" {
        fn nw_endpoint_create_host(host: *const c_char, port: *const c_char) -> *mut AnyObject;
    }
    // Resolve the macOS 14 symbols lazily so local windows still run on macOS 13.
    let unavailable = "This version of macOS cannot isolate an environment web preview.";
    unsafe {
        let store: Retained<AnyObject> = msg_send![&*config, websiteDataStore];
        let supported: bool = msg_send![&*store, respondsToSelector: sel!(setProxyConfigurations:)];
        if !supported {
            return Err(unavailable.into());
        }
        let create = libc::dlsym(libc::RTLD_DEFAULT, c"nw_proxy_config_create_http_connect".as_ptr());
        let credentials = libc::dlsym(libc::RTLD_DEFAULT, c"nw_proxy_config_set_username_and_password".as_ptr());
        if create.is_null() || credentials.is_null() {
            return Err(unavailable.into());
        }
        let create: unsafe extern "C" fn(*mut AnyObject, *mut AnyObject) -> *mut AnyObject =
            std::mem::transmute(create);
        let credentials: unsafe extern "C" fn(*mut AnyObject, *const c_char, *const c_char) =
            std::mem::transmute(credentials);
        let port = CString::new(proxy.port.to_string()).unwrap();
        let password = CString::new(proxy.password.as_str()).unwrap();
        let endpoint =
            Retained::from_raw(nw_endpoint_create_host(c"127.0.0.1".as_ptr(), port.as_ptr())).ok_or(unavailable)?;
        let route = Retained::from_raw(create(Retained::as_ptr(&endpoint).cast_mut(), std::ptr::null_mut()))
            .ok_or(unavailable)?;
        credentials(Retained::as_ptr(&route).cast_mut(), c"preview".as_ptr(), password.as_ptr());
        let routes = NSArray::from_slice(&[&*route]);
        let _: () = msg_send![&*store, setProxyConfigurations: &*routes];
    }
    Ok(config)
}

/// The page's WKUIDelegate has no window creation or permission grants.
/// File input activation always completes as a cancelled panel.
pub fn close_live_file_panel(view: &wry::WebView) {
    use objc2::runtime::{AnyObject, NSObject};
    use wry::WebViewExtMacOS;
    objc2::define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = objc2::MainThreadOnly]
        #[name = "Align52ClosedPageUI"]
        struct ClosedPageUI;
        impl ClosedPageUI {
            #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
            fn cancel_panel(&self, _view: &AnyObject, _params: &AnyObject, _frame: &AnyObject,
                            handler: &block2::Block<dyn Fn(*const AnyObject)>) {
                handler.call((std::ptr::null(),));
            }
        }
    );
    thread_local! {
        static DELEGATE: Retained<ClosedPageUI> = unsafe { msg_send![mtm().alloc::<ClosedPageUI>(), init] };
    }
    DELEGATE.with(|ui| unsafe {
        let _: () = msg_send![&*view.webview(), setUIDelegate: &**ui];
    });
}

fn preview_certificate(trust: &mut security_framework::trust::SecTrust, name: &str) -> bool {
    use security_framework::{policy::SecPolicy, secure_transport::SslProtocolSide};
    let policy = SecPolicy::create_ssl(SslProtocolSide::SERVER, Some(name));
    trust.set_network_fetch_allowed(false).is_ok()
        && trust.set_policy(&policy).is_ok()
        && trust.evaluate_with_error().is_ok()
}

#[test]
fn preview_tls_checks_the_registered_name_and_system_chain() {
    use security_framework::{certificate::SecCertificate, trust::SecTrust};
    use std::process::{Command, Stdio};
    let dir = tempfile::tempdir().unwrap();
    // This anchor is scoped to one test trust object, never installed.
    let cert = Command::new("openssl")
        .current_dir(dir.path())
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost",
            "-addext",
            "extendedKeyUsage=serverAuth",
            "-keyout",
            "fixture.key",
            "-outform",
            "DER",
        ])
        .stderr(Stdio::null())
        .output()
        .unwrap();
    assert!(cert.status.success());
    let cert = SecCertificate::from_der(&cert.stdout).unwrap();
    let policy = security_framework::policy::SecPolicy::create_ssl(
        security_framework::secure_transport::SslProtocolSide::SERVER,
        Some("localhost"),
    );
    let mut trust = SecTrust::create_with_certificates(std::slice::from_ref(&cert), &[policy]).unwrap();
    trust.set_trust_anchor_certificates_only(true).unwrap();
    assert!(!preview_certificate(&mut trust, "localhost"));
    trust.set_anchor_certificates(&[cert]).unwrap();
    assert!(preview_certificate(&mut trust, "localhost"));
    assert!(!preview_certificate(&mut trust, "preview.localhost"));
}

/// Check both the requested URL and the response URL after HTTP redirects.
pub fn dev_navigation(
    view: &wry::WebView,
    origin: tauri::Url,
    external: bool,
    tls_name: Option<String>,
    failed: Option<Box<dyn Fn()>>,
) {
    use objc2::{
        runtime::{AnyObject, NSObject},
        DefinedClass, MainThreadOnly,
    };
    use objc2_web_kit::{WKNavigationAction, WKNavigationResponse, WKNavigationType};
    use wry::WebViewExtMacOS;
    objc2::define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind=MainThreadOnly]
        #[name="Align52DevNavigation"]
        #[ivars=(tauri::Url, bool, Option<String>, Option<Box<dyn Fn()>>)]
        struct Navigation;
        impl Navigation {
            #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
            fn failed(&self, _view: &AnyObject, _navigation: *mut AnyObject, error: &AnyObject) {
                let code: isize = unsafe { msg_send![error, code] };
                // WebKit cancels superseded navigations when the person reloads.
                if code != -999 { if let Some(report) = &self.ivars().3 { report(); } }
            }
            #[unsafe(method(webView:didReceiveAuthenticationChallenge:completionHandler:))]
            fn challenge(&self, _view: &AnyObject, challenge: &AnyObject,
                         decide: &block2::Block<dyn Fn(isize, *mut AnyObject)>) {
                use core_foundation::base::TCFType;
                use security_framework::trust::SecTrust;
                use objc2_foundation::NSString;
                let nothing = std::ptr::null_mut();
                let Some(name) = &self.ivars().2 else { decide.call((1, nothing)); return; };
                unsafe {
                    let space: Retained<AnyObject> = msg_send![challenge, protectionSpace];
                    let method: Retained<NSString> = msg_send![&*space, authenticationMethod];
                    if method.to_string() != "NSURLAuthenticationMethodServerTrust" { decide.call((2, nothing)); return; }
                    let host: Retained<NSString> = msg_send![&*space, host];
                    let port: isize = msg_send![&*space, port];
                    let origin = &self.ivars().0;
                    let raw: *mut AnyObject = msg_send![&*space, serverTrust];
                    if host.to_string() != origin.host_str().unwrap_or("") || Some(port as u16) != origin.port() || raw.is_null() {
                        decide.call((2, nothing)); return;
                    }
                    // Verify the system chain for the registered server. The private
                    // proxy's routing name is never a certificate identity.
                    let mut trust = SecTrust::wrap_under_get_rule(raw.cast());
                    if preview_certificate(&mut trust, name) {
                        let credential: Retained<AnyObject> = msg_send![objc2::class!(NSURLCredential), credentialForTrust: raw];
                        decide.call((0, Retained::as_ptr(&credential).cast_mut()));
                    } else { decide.call((2, nothing)); }
                }
            }
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn action(&self,_view:&AnyObject,action:&WKNavigationAction, decide:&block2::Block<dyn Fn(isize)>) {
                let allowed = unsafe {
                    let link = action.navigationType() == WKNavigationType::LinkActivated;
                    action.request().URL().and_then(|u|u.absoluteString()).is_some_and(|url|
                        !action.shouldPerformDownload() && crate::live_page::server_navigation(&self.ivars().0,&url.to_string(),link && self.ivars().1))
                };
                decide.call((isize::from(allowed),));
            }
            #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
            fn response(&self,_view:&AnyObject,response:&WKNavigationResponse,decide:&block2::Block<dyn Fn(isize)>) {
                let allowed = unsafe { response.canShowMIMEType() && response.response().URL().and_then(|u|u.absoluteString()).is_some_and(|url|crate::live_page::server_navigation(&self.ivars().0,&url.to_string(),false)) };
                decide.call((isize::from(allowed),));
            }
        }
    );
    let view = view.webview();
    let delegate = Navigation::alloc(mtm()).set_ivars((origin, external, tls_name, failed));
    unsafe {
        let delegate: Retained<Navigation> = msg_send![super(delegate), init];
        // WKWebView keeps its delegate weakly. Tie its ownership to this view.
        static KEY: u8 = 0;
        objc2::ffi::objc_setAssociatedObject(
            Retained::as_ptr(&view).cast_mut().cast(),
            std::ptr::addr_of!(KEY).cast(),
            Retained::as_ptr(&delegate).cast_mut().cast(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        let _: () = msg_send![&*view,setNavigationDelegate:&*delegate];
    }
}
