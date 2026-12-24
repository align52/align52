//! The status item and tray menu from “Terminals first”. The core supplies the same
//! waiting terminals to every platform, even when the workspace window is closed.
use serde::Serialize;
use std::sync::{LazyLock, Mutex};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
#[cfg(not(target_os = "macos"))]
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

#[derive(Clone, Default, Debug, PartialEq, Eq, Serialize)]
pub struct Status {
    pub prompts: Vec<Prompt>,
    pub level: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Prompt {
    pub terminal: String,
    pub label: String,
}

impl Prompt {
    pub fn new(terminal: String, agent: &str, project: &str, prompt: &str) -> Self {
        let line = prompt.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("");
        Self { terminal, label: format!("{agent} — {project} — {line}") }
    }
}

#[derive(Default)]
struct State {
    status: Status,
    shown: Option<(bool, Option<u8>, bool, u32)>,
    menu: Vec<(String, String)>,
}
static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));
#[cfg(not(target_os = "macos"))]
const ID: &str = "align52-status";

fn description(waits: bool, level: Option<u8>) -> &'static str {
    match (level, waits) {
        (Some(_), _) => "Align52 recording",
        (_, true) => "Align52 — a terminal waits",
        _ => "Align52",
    }
}

/// Picks the smallest hand-drawn tray PNG size (16, 20, 24, or 32 px) that covers `target_px`.
fn tray_asset_size(target_px: u32) -> u32 {
    match target_px {
        0..=16 => 16,
        17..=20 => 20,
        21..=24 => 24,
        _ => 32,
    }
}

/// Whether a Windows `WM_SETTINGCHANGE` broadcast can affect the tray icon's tone or DPI bitmap.
#[cfg(any(windows, test))]
fn should_refresh_for_setting(wparam: usize, area: Option<&str>) -> bool {
    const SPI_SETLOGICALDPIOVERRIDE: usize = 0x009F;
    if wparam == SPI_SETLOGICALDPIOVERRIDE {
        return true;
    }
    match area {
        None => wparam == 0,
        Some(name) => {
            name.eq_ignore_ascii_case("ImmersiveColorSet") || name.eq_ignore_ascii_case("WindowsThemeElement")
        }
    }
}

/// Whether a Win32 broadcast or window message received by the hidden watcher should redraw the tray icon.
#[cfg(any(windows, test))]
fn should_refresh_for_message(message: u32, wparam: usize, area: Option<&str>, taskbar_created: u32) -> bool {
    const WM_SYSCOLORCHANGE: u32 = 0x0015;
    const WM_SETTINGCHANGE: u32 = 0x001A;
    const WM_DISPLAYCHANGE: u32 = 0x007E;
    const WM_DPICHANGED: u32 = 0x02E0;
    const WM_THEMECHANGED: u32 = 0x031A;
    match message {
        WM_SETTINGCHANGE => should_refresh_for_setting(wparam, area),
        WM_SYSCOLORCHANGE | WM_THEMECHANGED | WM_DPICHANGED | WM_DISPLAYCHANGE => true,
        m if taskbar_created != 0 && m == taskbar_created => true,
        _ => false,
    }
}

fn decode_png(bytes: &[u8]) -> Vec<u8> {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let mut reader = decoder.read_info().expect("Align52 mark");
    let mut rgba = vec![0; reader.output_buffer_size().expect("tray mark bytes")];
    reader.next_frame(&mut rgba).expect("Align52 mark pixels");
    rgba
}

fn base_rgba(light: bool, size: u32) -> &'static [u8] {
    static DARK_16: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/dark-16.png")));
    static DARK_20: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/dark-20.png")));
    static DARK_24: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/dark-24.png")));
    static DARK_32: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/dark-32.png")));
    static LIGHT_16: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/light-16.png")));
    static LIGHT_20: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/light-20.png")));
    static LIGHT_24: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/light-24.png")));
    static LIGHT_32: LazyLock<Vec<u8>> = LazyLock::new(|| decode_png(include_bytes!("../icons/tray/light-32.png")));
    match (light, tray_asset_size(size)) {
        (false, 16) => &DARK_16,
        (false, 20) => &DARK_20,
        (false, 24) => &DARK_24,
        (false, _) => &DARK_32,
        (true, 16) => &LIGHT_16,
        (true, 20) => &LIGHT_20,
        (true, 24) => &LIGHT_24,
        (true, _) => &LIGHT_32,
    }
}

fn picture(waits: bool, level: Option<u8>, light: bool, size: u32) -> Image<'static> {
    let side_u32 = tray_asset_size(size);
    let side = side_u32 as usize;
    let mut rgba = base_rgba(light, side_u32).to_vec();
    if let Some(level) = level {
        rgba.fill(0);
        let half = side / 2;
        let bar_w = (4 * side).div_ceil(32).max(1);
        // Four bars leave a visible microphone level even during a quiet breath.
        for (bar, peak) in [8, 15, 12, 6].into_iter().enumerate() {
            let raw_h = 2 + peak * usize::from(level.min(100)) / 100;
            let height = (raw_h * side + 16) / 32;
            let height = height.max(1).min(half);
            let x0 = (3 + bar * 7) * side / 32;
            let x1 = (x0 + bar_w).min(side);
            for y in half - height..(half + height).min(side) {
                for x in x0..x1 {
                    rgba[(y * side + x) * 4..][..4].copy_from_slice(if light {
                        &[32, 32, 36, 255]
                    } else {
                        &[235, 235, 237, 255]
                    });
                }
            }
        }
    } else if waits {
        let scale = side as f64 / 32.0;
        let start = (17.0 * scale).floor() as usize;
        let center = 25.0 * scale;
        let radius = 5.0 * scale;
        for y in start..side {
            for x in start..side {
                let distance = ((x as f64 - center).hypot(y as f64 - center) - radius).clamp(0.0, 1.0);
                if distance < 1.0 {
                    rgba[(y * side + x) * 4..][..4].copy_from_slice(&[
                        0xea,
                        0xb6,
                        0x76,
                        ((1.0 - distance) * 255.0) as u8,
                    ]);
                }
            }
        }
    }
    Image::new_owned(rgba, side_u32, side_u32)
}

fn tray_size() -> u32 {
    #[cfg(windows)]
    {
        win::tray_size()
    }
    #[cfg(not(windows))]
    {
        32
    }
}

struct StatusMenu(Menu<tauri::Wry>);

pub fn start(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    for (id, label) in [("tray-open", "Open Align52"), ("tray-settings", "Settings…")] {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "tray-quit", "Quit Align52", true, None::<&str>)?)?;
    #[cfg(not(target_os = "macos"))]
    TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .icon(picture(false, None, light_surface(), tray_size()))
        .tooltip("Align52")
        .build(app)?;
    #[cfg(windows)]
    win::watch(app);
    #[cfg(target_os = "macos")]
    mac::start(&menu);
    app.manage(StatusMenu(menu));
    refresh(app)
}

pub fn state() -> serde_json::Value {
    let st = STATE.lock().unwrap();
    serde_json::json!({"prompts": st.status.prompts, "level": st.status.level,
        "description": description(!st.status.prompts.is_empty(), st.shown.and_then(|(_, level, _, _)| level))})
}

pub fn menu_event(app: &AppHandle, id: &str) {
    if let Some(terminal) = id.strip_prefix("tray-terminal-") {
        let (target, terminal) = terminal
            .split_once('/')
            .and_then(|(id, t)| Some((id.parse().ok()?, t)))
            .unwrap_or((align52_proto::Uuid::nil(), terminal));
        let _ = crate::show_target(app, target, &format!("terminal:{terminal}"));
        return;
    }
    match id {
        "tray-open" => drop(crate::workspace::show(app, None)),
        "tray-settings" => drop(crate::workspace::show(app, Some("settings:general"))),
        "tray-quit" => app.exit(0),
        other => crate::workspace::on_menu(app, other),
    }
}

pub fn update(app: &AppHandle, status: Status) {
    STATE.lock().unwrap().status = status;
    redraw(app);
}

pub fn redraw(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(e) = refresh(&handle) {
            eprintln!("Align52 status menu: {e}");
        }
    });
}

#[cfg(windows)]
fn light_surface() -> bool {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let mut light = 0u32;
    let mut size = size_of::<u32>() as u32;
    // Windows keeps the taskbar colour separately from the app's colour.
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize").as_ptr(),
            wide("SystemUsesLightTheme").as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut light as *mut u32).cast(),
            &mut size,
        )
    };
    result == 0 && light != 0
}
#[cfg(not(any(windows, target_os = "macos")))]
fn light_surface() -> bool {
    use gtk::prelude::*;
    gtk::Settings::default().is_some_and(|s| {
        !s.is_gtk_application_prefer_dark_theme()
            && !s.gtk_theme_name().is_some_and(|name| name.to_lowercase().contains("dark"))
    })
}

fn refresh(app: &AppHandle) -> tauri::Result<()> {
    let mut st = STATE.lock().unwrap();
    let waits = !st.status.prompts.is_empty();
    let level = st.status.level.filter(|_| !crate::presence::status_front());
    #[cfg(target_os = "macos")]
    let light = mac::light();
    #[cfg(not(target_os = "macos"))]
    let light = light_surface();
    let size = tray_size();
    if st.shown != Some((waits, level, light, size)) {
        #[cfg(any(windows, target_os = "macos"))]
        let text = description(waits, level);
        let image = picture(waits, level, light, size);
        #[cfg(target_os = "macos")]
        mac::draw(&image, level.is_some() || !waits, !waits && level.is_none(), text);
        #[cfg(not(target_os = "macos"))]
        if let Some(tray) = app.tray_by_id(ID) {
            tray.set_icon(Some(image))?;
            #[cfg(windows)]
            tray.set_tooltip(Some(text))?;
        }
        st.shown = Some((waits, level, light, size));
    }
    let rows: Vec<_> =
        st.status.prompts.iter().map(|q| (format!("tray-terminal-{}", q.terminal), q.label.clone())).collect();
    if rows != st.menu {
        let menu = &app.state::<StatusMenu>().0;
        for _ in 0..st.menu.len() + usize::from(!st.menu.is_empty()) {
            menu.remove_at(0)?;
        }
        if !rows.is_empty() {
            menu.prepend(&PredefinedMenuItem::separator(app)?)?;
        }
        for (id, label) in rows.iter().rev() {
            menu.prepend(&MenuItem::with_id(app, id, label.replace('&', "&&"), true, None::<&str>)?)?;
        }
        st.menu = rows;
    }
    Ok(())
}

/// Hidden top-level message window on Windows so taskbar theme changes (`SystemUsesLightTheme` via
/// `WM_SETTINGCHANGE` `ImmersiveColorSet`) and display DPI changes (`WM_DPICHANGED`, `WM_DISPLAYCHANGE`)
/// redraw the tray icon immediately, even when the workspace window is forced dark or closed to the tray.
#[cfg(windows)]
mod win {
    use super::{redraw, should_refresh_for_message, tray_asset_size};
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::{GetDpiForSystem, GetDpiForWindow, GetSystemMetricsForDpi};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, FindWindowW, GetWindowLongPtrW, KillTimer, RegisterClassExW,
        RegisterWindowMessageW, SetTimer, SetWindowLongPtrW, CREATESTRUCTW, GWLP_USERDATA, SM_CXSMICON,
        SPI_SETLOGICALDPIOVERRIDE, WM_CREATE, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_NCDESTROY, WM_SETTINGCHANGE,
        WM_TIMER, WNDCLASSEXW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    };

    const DPI_SETTLE_TIMER: usize = 1;
    const DPI_SETTLE_MS: u32 = 250;

    struct Watcher {
        app: AppHandle,
        taskbar_created: u32,
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// Reads the live taskbar window's DPI (falling back to system DPI) so live scaling changes
    /// select the exact hand-drawn 16, 20, 24, or 32 px tray icon without restarting the app.
    pub fn tray_size() -> u32 {
        let shell = wide("Shell_TrayWnd");
        // SAFETY: `shell` is NUL-terminated UTF-16; a null HWND falls back to system DPI.
        let px = unsafe {
            let taskbar = FindWindowW(shell.as_ptr(), null());
            let dpi = if !taskbar.is_null() { GetDpiForWindow(taskbar) } else { 0 };
            let dpi = if dpi != 0 { dpi } else { GetDpiForSystem() };
            let dpi = if dpi != 0 { dpi } else { 96 };
            GetSystemMetricsForDpi(SM_CXSMICON, dpi)
        };
        tray_asset_size(px.max(1) as u32)
    }

    /// Creates a non-visible top-level window (never `HWND_MESSAGE`, which misses `HWND_BROADCAST`
    /// notifications like `WM_SETTINGCHANGE`) on the main event-loop thread.
    pub fn watch(app: &AppHandle) {
        let name = wide("ALIGN52_TRAY_WATCHER");
        let created_name = wide("TaskbarCreated");
        // SAFETY: class and window strings are NUL-terminated and live across registration/creation;
        // ownership of `Watcher` moves into `GWLP_USERDATA` in `WM_CREATE` and is freed in `WM_NCDESTROY`.
        unsafe {
            let instance = GetModuleHandleW(null());
            let mut class: WNDCLASSEXW = std::mem::zeroed();
            class.cbSize = size_of::<WNDCLASSEXW>() as u32;
            class.lpfnWndProc = Some(watch_proc);
            class.hInstance = instance;
            class.lpszClassName = name.as_ptr();
            RegisterClassExW(&class);
            let taskbar_created = RegisterWindowMessageW(created_name.as_ptr());
            let data = Box::into_raw(Box::new(Watcher { app: app.clone(), taskbar_created }));
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                name.as_ptr(),
                name.as_ptr(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                instance,
                data.cast::<c_void>(),
            );
            if hwnd.is_null() {
                drop(Box::from_raw(data));
            }
        }
    }

    unsafe fn setting_area(w: WPARAM, l: LPARAM) -> Option<String> {
        if w != 0 || l == 0 {
            return None;
        }
        let ptr = l as *const u16;
        let len = (0..64).take_while(|&i| *ptr.add(i) != 0).count();
        Some(String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len)))
    }

    unsafe extern "system" fn watch_proc(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if message == WM_CREATE {
            let made = &*(l as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, made.lpCreateParams as isize);
            return 0;
        }
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut Watcher;
        if message == WM_NCDESTROY {
            if !ptr.is_null() {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                drop(Box::from_raw(ptr));
            }
            return DefWindowProcW(hwnd, message, w, l);
        }
        if let Some(data) = ptr.as_ref() {
            if message == WM_TIMER && w == DPI_SETTLE_TIMER {
                KillTimer(hwnd, DPI_SETTLE_TIMER);
                redraw(&data.app);
                return 0;
            }
            let area = if message == WM_SETTINGCHANGE { setting_area(w, l) } else { None };
            if should_refresh_for_message(message, w, area.as_deref(), data.taskbar_created) {
                redraw(&data.app);
                // After a display-scale change, Explorer's Shell_TrayWnd may finish updating its DPI a moment later.
                let dpi_event = message == WM_DPICHANGED
                    || message == WM_DISPLAYCHANGE
                    || (message == WM_SETTINGCHANGE && w == SPI_SETLOGICALDPIOVERRIDE as usize);
                if dpi_event {
                    SetTimer(hwnd, DPI_SETTLE_TIMER, DPI_SETTLE_MS, None);
                }
            }
        }
        DefWindowProcW(hwnd, message, w, l)
    }
}

// A native NSStatusItem owns its NSMenu for its entire life. AppKit can then
// expose the same menu to pointer users, VoiceOver, and Accessibility clients.
#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2::rc::Retained;
    use objc2_app_kit::{NSImage, NSMenu, NSStatusBar, NSStatusItem, NSVariableStatusItemLength};
    use objc2_foundation::{NSData, NSSize, NSString};
    thread_local! {
        static ITEM: std::cell::OnceCell<Retained<NSStatusItem>> = const { std::cell::OnceCell::new() };
    }
    pub fn start(menu: &impl tauri::menu::ContextMenu) {
        let item = NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
        // Tauri owns the menu. AppKit retains it when assigned to the status item.
        let native = unsafe { &*(menu.inner_context().ns_menu() as *const NSMenu) };
        item.setMenu(Some(native));
        ITEM.with(|slot| {
            let _ = slot.set(item);
        });
    }

    pub fn light() -> bool {
        use objc2_app_kit::NSAppearanceCustomization;
        ITEM.with(|slot| {
            slot.get()
                .and_then(|item| item.button(crate::native::mtm()))
                .is_some_and(|button| !button.effectiveAppearance().name().to_string().contains("Dark"))
        })
    }

    fn rest_template() -> Retained<NSImage> {
        use objc2::AnyThread;
        use objc2_app_kit::NSBitmapImageRep;
        static T1X: &[u8] = include_bytes!("../icons/tray/template-18.png");
        static T2X: &[u8] = include_bytes!("../icons/tray/template-36.png");
        let size = NSSize::new(18.0, 18.0);
        let image = NSImage::initWithSize(NSImage::alloc(), size);
        for bytes in [T1X, T2X] {
            if let Some(rep) = NSBitmapImageRep::imageRepWithData(&NSData::with_bytes(bytes)) {
                rep.setSize(size);
                image.addRepresentation(&rep);
            }
        }
        image.setTemplate(true);
        image
    }

    pub fn draw(image: &Image<'_>, template: bool, rest: bool, text: &str) {
        use objc2::AnyThread;
        let mtm = crate::native::mtm();
        let image = if rest {
            rest_template()
        } else {
            let mut bytes = Vec::new();
            {
                let mut png = png::Encoder::new(&mut bytes, image.width(), image.height());
                png.set_color(png::ColorType::Rgba);
                png.set_depth(png::BitDepth::Eight);
                png.write_header().expect("status image").write_image_data(image.rgba()).expect("status pixels");
            }
            let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&bytes)).expect("status image");
            image.setSize(NSSize::new(18.0, 18.0));
            image.setTemplate(template);
            image
        };
        let label = NSString::from_str(text);
        image.setAccessibilityDescription(Some(&label));
        ITEM.with(|slot| {
            if let Some(button) = slot.get().and_then(|item| item.button(mtm)) {
                button.setImage(Some(&image));
                button.setToolTip(Some(&label));
                unsafe {
                    let _: () = objc2::msg_send![&*button, setAccessibilityLabel:&*label];
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_names_the_prompt_and_only_its_first_line() {
        let q = Prompt::new("t".into(), "Codex", "Tea", "\n Which tea?\n1. Green");
        assert_eq!(q.label, "Codex — Tea — Which tea?");
        assert_eq!(description(true, None), "Align52 — a terminal waits");
        assert_eq!(description(false, None), "Align52");
    }

    // The product page uses the same RGBA images delivered to the system tray.
    #[test]
    fn render_status_pictures() {
        let Some(dir) = std::env::var_os("ALIGN52_STATUS_PICTURES") else { return };
        for (name, waits, level) in [("rest", false, None), ("waiting", true, None), ("recording", false, Some(76))] {
            let image = picture(waits, level, false, 32);
            let file = std::fs::File::create(std::path::Path::new(&dir).join(format!("status-{name}.png"))).unwrap();
            let mut png = png::Encoder::new(file, image.width(), image.height());
            png.set_color(png::ColorType::Rgba);
            png.set_depth(png::BitDepth::Eight);
            png.write_header().unwrap().write_image_data(image.rgba()).unwrap();
        }
    }

    #[test]
    fn waiting_adds_amber_and_recording_draws_the_input_level() {
        let rest = picture(false, None, false, 32);
        let waiting = picture(true, None, false, 32);
        let at = (25 * 32 + 25) * 4;
        assert_eq!(&waiting.rgba()[at..at + 4], &[0xea, 0xb6, 0x76, 255]);
        assert_ne!(rest.rgba(), waiting.rgba());
        assert_ne!(rest.rgba(), picture(false, None, true, 32).rgba());
        assert_ne!(picture(true, Some(10), false, 32).rgba(), picture(true, Some(80), false, 32).rgba());
    }

    #[test]
    fn tray_asset_size_maps_windows_dpi_metrics_to_exact_hand_drawn_pngs() {
        assert_eq!(tray_asset_size(0), 16);
        assert_eq!(tray_asset_size(16), 16); // 100% (96 DPI)
        assert_eq!(tray_asset_size(20), 20); // 125% (120 DPI)
        assert_eq!(tray_asset_size(24), 24); // 150% (144 DPI)
        assert_eq!(tray_asset_size(28), 32); // 175% (168 DPI)
        assert_eq!(tray_asset_size(32), 32); // 200% (192 DPI)
        assert_eq!(tray_asset_size(48), 32); // 300%
        for size in [16, 20, 24, 32] {
            for light in [false, true] {
                let rest = picture(false, None, light, size);
                let wait = picture(true, None, light, size);
                let rec = picture(false, Some(65), light, size);
                assert_eq!((rest.width(), rest.height()), (size, size));
                assert_eq!(rest.rgba().len(), (size * size * 4) as usize);
                assert_ne!(rest.rgba(), wait.rgba());
                assert_ne!(rest.rgba(), rec.rgba());
            }
        }
    }

    #[test]
    fn setting_change_decision_refreshes_on_theme_and_dpi_broadcasts_only() {
        assert!(should_refresh_for_setting(0, Some("ImmersiveColorSet")));
        assert!(should_refresh_for_setting(0, Some("immersivecolorset")));
        assert!(should_refresh_for_setting(0, Some("WindowsThemeElement")));
        assert!(should_refresh_for_setting(0, None));
        assert!(should_refresh_for_setting(0x009F, None)); // SPI_SETLOGICALDPIOVERRIDE
        assert!(!should_refresh_for_setting(0, Some("Environment")));
        assert!(!should_refresh_for_setting(0, Some("intl")));
        assert!(!should_refresh_for_setting(0x0014, None)); // unrelated SPI_SETDESKWALLPAPER

        const TASKBAR_CREATED: u32 = 0xC123;
        assert!(should_refresh_for_message(0x001A, 0, Some("ImmersiveColorSet"), TASKBAR_CREATED));
        assert!(!should_refresh_for_message(0x001A, 0, Some("Environment"), TASKBAR_CREATED));
        assert!(should_refresh_for_message(0x0015, 0, None, TASKBAR_CREATED)); // WM_SYSCOLORCHANGE
        assert!(should_refresh_for_message(0x031A, 0, None, TASKBAR_CREATED)); // WM_THEMECHANGED
        assert!(should_refresh_for_message(0x02E0, 0, None, TASKBAR_CREATED)); // WM_DPICHANGED
        assert!(should_refresh_for_message(0x007E, 0, None, TASKBAR_CREATED)); // WM_DISPLAYCHANGE
        assert!(should_refresh_for_message(TASKBAR_CREATED, 0, None, TASKBAR_CREATED));
        assert!(!should_refresh_for_message(0x000F, 0, None, TASKBAR_CREATED)); // WM_PAINT
        assert!(!should_refresh_for_message(0, 0, None, 0));
    }
}
