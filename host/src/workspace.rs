//! The workspace windows and the application around it: the main window, which holds every workspace that is
//! not out, a window of its own for each workspace that is (`pop`), and the tab windows each holding tabs that left a
//! project's main window, which give them back to their places as they close. Each is a real titled window whose close,
//! minimise and zoom buttons sit over the page's own top row (1.2's layout), its frame kept in
//! `<data>/host.json` between launches; the application menu; the Dock icon that brings the
//! window back. Closing the window leaves the status menu available.
use align52_proto::WindowTheme;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
#[cfg(target_os = "macos")]
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
#[cfg(target_os = "macos")]
use tauri::Wry;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// The main window's label; a window of a workspace's own is `ws-<project>`.
pub const LABEL: &str = "workspace";
pub const PROMPT: &str = "new-session";
const PREFIX: &str = "ws-";

pub fn label_of(project: &str) -> String {
    format!("{PREFIX}{project}")
}

// A window of its own is a whole project's (`<project>`) or one of the project's tab windows (`<project>_<window>`),
// which holds tabs the project's layout keeps for it (ui/src/workspace/layout.ts `windows`), any kind of tab. Each
// has its own frame and identity. Project ids are UUIDs and window ids the page's own, letters, digits and hyphens, so
// the two never collide.
fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

// A detached window is native state on the laptop. Its label must distinguish
// checkouts even when two cores minted the same project and tab-window IDs.
fn scope_key(target: Option<align52_proto::Uuid>, key: String) -> String {
    match target {
        Some(id) => format!("rt-{id}--{key}"),
        None => key,
    }
}

fn split_scope(key: &str) -> (Option<align52_proto::Uuid>, &str) {
    if let Some((id, local)) = key.strip_prefix("rt-").and_then(|k| k.split_once("--")) {
        if let Ok(target) = id.parse() {
            return (Some(target), local);
        }
    }
    (None, key)
}

pub fn window_target(label: &str) -> Option<align52_proto::Uuid> {
    split_scope(label.strip_prefix(PREFIX)?).0
}

/// The key of a project's window: its whole workspace's, or with `window` one of its tab windows.
fn window_key(project: &str, window: Option<&str>) -> Result<String, String> {
    if !id_ok(project) {
        return Err(format!("{project} is not a project a window can be named for"));
    }
    match window {
        None => Ok(project.to_owned()),
        Some(window) if id_ok(window) && window.len() <= 40 => Ok(format!("{project}_{window}")),
        Some(window) => Err(format!("{window} is not a tab window's name")),
    }
}

/// A tab window's key, as its project and its window id.
fn tab_key(key: &str) -> Option<(&str, &str)> {
    split_scope(key).1.split_once('_').filter(|(project, window)| id_ok(project) && id_ok(window))
}

/// What a window's page is told it shows: the workspace of a project, and for a tab window which one it is.
fn project_query(key: &str) -> String {
    let (target, local) = split_scope(key);
    let mut query = match tab_key(local) {
        Some((project, window)) => format!("project={project}&window={window}"),
        None => format!("project={local}"),
    };
    if let Some(id) = target {
        query.push_str(&format!("&environment={id}"));
    }
    query
}

/// Whether `label` is one of a project's tab windows.
fn tab_window(label: &str) -> bool {
    label.strip_prefix(PREFIX).is_some_and(|key| tab_key(key).is_some())
}

/// Whether `label` is the main window or a workspace's own.
pub fn is_window(label: &str) -> bool {
    label == LABEL || label == PROMPT || label.starts_with(PREFIX)
}

/// A workspace that is out, in a window of its own: its project, and where that window stood.
#[derive(Serialize, Deserialize)]
struct Out {
    project: String,
    frame: Option<[f64; 4]>,
}

/// What the host keeps between launches.
#[derive(Default, Serialize, Deserialize)]
struct Settings {
    /// The window's frame in points: x, y, width, height.
    frame: Option<[f64; 4]>,
    /// The workspaces that were out, which come back in their windows at the next start.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    windows: Vec<Out>,
}

struct State {
    path: PathBuf,
    theme: WindowTheme,
    settings: Settings,
    rules: FrameRules,
    /// The windows whose page's first paint showed them.
    shown: Vec<String>,
    pages: std::collections::HashSet<String>,
    destinations: std::collections::HashMap<String, String>,
    /// The workspaces to bring back in their windows, one after another as each window shows.
    queue: Vec<String>,
    /// Tab windows coming back at the start, which show without taking the keyboard from the main window.
    quiet: std::collections::HashSet<String>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// The web view loads nothing from the network but this machine's own addresses (frames.rs `RULES`): only then is a
/// preview given a frame.
#[derive(Default)]
struct FrameRules {
    windows: std::collections::HashMap<String, Arc<AtomicBool>>,
}

impl FrameRules {
    fn begin(&mut self, label: &str) -> Arc<AtomicBool> {
        let ready = Arc::new(AtomicBool::new(false));
        self.windows.insert(label.to_owned(), ready.clone());
        ready
    }

    fn ready(&self, label: &str) -> bool {
        self.windows.get(label).is_some_and(|ready| ready.load(Ordering::Relaxed))
    }

    fn closed(&mut self, label: &str) {
        self.windows.remove(label);
    }
}

pub fn confined(label: &str) -> bool {
    with(|st| st.rules.ready(label))
}

/// The page each window shows: where its top frame is sent back to, should it ever be anywhere else.
static HOME: Mutex<Vec<(String, Url)>> = Mutex::new(Vec::new());
/// The app is ending: windows that go with it are not workspaces put back.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// A place a frame may not go, or a window one asked for: said in the log, and, when it is an address of the web,
/// to the page, which offers it to the person for the browser. Nothing is opened here.
fn stopped(app: &AppHandle, label: &str, url: &str) -> bool {
    crate::log(json!({"event": "frame", "stopped": url}));
    if align52_proto::web(url) == align52_proto::Web::Remote {
        let _ = app.emit_to(label, "ui", json!({"do": "stopped", "url": url}));
    }
    false
}

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    f(STATE.lock().unwrap().as_mut().expect("workspace::start ran"))
}

fn write_settings(path: &std::path::Path, settings: &Settings) -> std::io::Result<()> {
    // A crash during a save leaves the previous arrangement readable.
    let next = path.with_extension(format!("{}.new", std::process::id()));
    std::fs::write(&next, serde_json::to_vec(settings)?)?;
    std::fs::rename(next, path)
}

fn save() {
    with(|st| {
        if let Err(e) = write_settings(&st.path, &st.settings) {
            eprintln!("Cannot save window positions in {}: {e}", st.path.display());
        }
    })
}

/// Reads the settings.
pub fn start(data: PathBuf) {
    let theme = align52_core::store::Store::window_theme(&data.join("core.db")).unwrap_or_else(|error| {
        eprintln!("Cannot read the saved window theme: {error}");
        WindowTheme::Graphite
    });
    let path = data.join("host.json");
    let settings: Settings =
        std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let queue = settings.windows.iter().map(|w| w.project.clone()).collect();
    *STATE.lock().unwrap() = Some(State {
        path,
        theme,
        settings,
        rules: FrameRules::default(),
        shown: Vec::new(),
        pages: Default::default(),
        destinations: Default::default(),
        queue,
        quiet: Default::default(),
    });
}

/// The window the keys and the menu speak of: the one that has or last had the keyboard, else the main window.
fn keyed(app: &AppHandle) -> String {
    let last = crate::presence::last();
    if app.get_webview_window(&last).is_some() {
        last
    } else {
        LABEL.to_owned()
    }
}

/// Background capture and the toolbar use the same composer. Keep the active
/// project's window when the app already has the keyboard.
pub fn capture(app: &AppHandle) {
    let label = if crate::presence::status_front() { keyed(app) } else { LABEL.to_owned() };
    let _ = raise(app, &label, Some("capture:new-task"));
}

// At login the main workspace is prepared without bringing it forward.
static BACKGROUND: AtomicBool = AtomicBool::new(false);
static TALK_HELD: AtomicBool = AtomicBool::new(false);
pub fn prepare_background(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(LABEL).is_none() {
        BACKGROUND.store(true, Ordering::Relaxed);
        if let Err(error) = make_or_raise(app, LABEL, None, Keyboard::Take) {
            BACKGROUND.store(false, Ordering::Relaxed);
            return Err(error);
        }
    }
    Ok(())
}

pub fn talk_down(app: &AppHandle) {
    TALK_HELD.store(true, Ordering::Relaxed);
    if raise(app, LABEL, None).is_ok() && with(|st| st.pages.contains(LABEL)) {
        let _ = app.emit_to(LABEL, "ui", json!({"do":"talk-down"}));
    }
}

pub fn talk_up(app: &AppHandle) {
    TALK_HELD.store(false, Ordering::Relaxed);
    let _ = app.emit_to(LABEL, "ui", json!({"do":"talk-up"}));
}
/// Shows the main window, made the first time; with `at`, the page shows that session's or terminal's tab (a
/// workspace that is out has the window that shows it brought forward by that page). A passive run (the checks)
/// never gives it the keyboard.
pub fn show(app: &AppHandle, at: Option<&str>) -> tauri::Result<()> {
    raise(app, LABEL, at)
}

pub fn after_reload(label: &str, at: &str) {
    with(|st| {
        st.pages.remove(label);
        st.destinations.insert(label.into(), at.into());
    });
}

/// Whether a window brought forward takes the keyboard. “Same page”: Open beside brings the plan's own window forward
/// and leaves the keyboard in the terminal the person types in.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Keyboard {
    Take,
    Keep,
}

pub(crate) fn raise(app: &AppHandle, label: &str, at: Option<&str>) -> tauri::Result<()> {
    raise_with(app, label, at, Keyboard::Take)
}

pub(crate) fn show_remote_project(
    app: &AppHandle,
    label: &str,
    project: align52_proto::ProjectId,
) -> tauri::Result<()> {
    // A close racing the remote reply must never recreate a focused window.
    let window = app.get_webview_window(label).ok_or(tauri::Error::WindowNotFound)?;
    front_keeping_keyboard(&window, crate::passive_run());
    send_destination(app, label, &format!("remote-project:{}", project.uuid()))
}

fn send_destination(app: &AppHandle, label: &str, at: &str) -> tauri::Result<()> {
    let ready = with(|st| {
        if st.pages.contains(label) {
            return true;
        }
        st.destinations.insert(label.into(), at.into());
        false
    });
    if ready {
        app.emit_to(label, "ui", json!({"do":"focus","at":at}))?;
    }
    Ok(())
}

fn raise_with(app: &AppHandle, label: &str, at: Option<&str>, keyboard: Keyboard) -> tauri::Result<()> {
    if label == LABEL {
        BACKGROUND.store(false, Ordering::Relaxed);
    }
    make_or_raise(app, label, at, keyboard)
}

/// Shows `window` in front of every app's without making it key, so that the keyboard stays where it is; a passive
/// run's window goes behind instead.
fn front_keeping_keyboard(window: &tauri::WebviewWindow, passive: bool) {
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = window.ns_window() {
        let ptr = ptr as usize;
        let _ = window.run_on_main_thread(move || {
            if passive {
                crate::native::order_back(ptr);
            } else {
                crate::native::order_front(ptr);
            }
        });
    }
    // Windows shows a passive run's window too, without activating it.
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        let _ = passive;
        unsafe { ShowWindow(hwnd.0, SW_SHOWNOACTIVATE) };
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (window.show(), passive);
}

/// The three native colours used before CSS loads, in the same order as the page tokens.
pub(crate) fn palette(theme: WindowTheme) -> (Color, Color, Color) {
    let (ground, line, text) = match theme {
        WindowTheme::Graphite => (0x0a0a0b, 0x222328, 0xafb0b8),
        WindowTheme::Black => (0x000000, 0x1b1b1e, 0xa9aab2),
        WindowTheme::Slate => (0x0f1319, 0x232a35, 0xa9b3c2),
        WindowTheme::Umber => (0x12100e, 0x2a2521, 0xb9afa3),
    };
    let rgb = |value: u32| Color((value >> 16) as u8, (value >> 8) as u8, value as u8, 255);
    (rgb(ground), rgb(line), rgb(text))
}

pub fn set_theme(app: &AppHandle, theme: WindowTheme) {
    let previous = with(|state| std::mem::replace(&mut state.theme, theme));
    if previous == theme {
        return;
    }
    for (label, window) in app.webview_windows() {
        if is_window(&label) {
            let _ = window.set_background_color(Some(palette(theme).0));
            #[cfg(windows)]
            crate::chrome::theme(&window, theme);
        }
    }
}

fn make_or_raise(app: &AppHandle, label: &str, at: Option<&str>, keyboard: Keyboard) -> tauri::Result<()> {
    let passive = crate::passive_run();
    if let Some(window) = app.get_webview_window(label) {
        if !passive {
            window.unminimize()?;
        }
        if passive || keyboard == Keyboard::Keep {
            front_keeping_keyboard(&window, passive);
        } else {
            window.show()?;
            window.set_focus()?;
        }
        // “The workspace”: return the caret after the native window is in place.
        if let Some(at) = at {
            send_destination(app, label, at)?;
        }
        return Ok(());
    }
    let theme = with(|state| state.theme);
    let prompt = label == PROMPT;
    let mut query = Vec::new();
    if theme != WindowTheme::Graphite {
        query.push(format!("theme={}", json!(theme).as_str().unwrap()));
    }
    if prompt {
        query.push("session-sheet".to_owned());
    }
    if let Some(project) = label.strip_prefix(PREFIX) {
        query.push(project_query(project));
    }
    if let Some(at) = at {
        query.push(format!("focus={at}"));
    }
    // On Windows the page is told whose title bar the window has: its own top row, or the system's (chrome.rs).
    #[cfg(windows)]
    query.push(format!("chrome={}", if crate::chrome::own() { "own" } else { "native" }));
    let path =
        if query.is_empty() { "workspace.html".to_owned() } else { format!("workspace.html?{}", query.join("&")) };
    let stored = frame_of(label);
    let frame = stored.filter(|f| on_screen(app, f));
    let (to, asks, here, there) = (app.clone(), app.clone(), label.to_owned(), label.to_owned());
    // A tab window is drawn whether or not it is in front, as it stands beside the window it came from.
    let tab = tab_window(label);
    let quiet = with(|st| st.quiet.contains(label));
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(path.into()))
        // A click on a window of Align52 that is not in front acts at once, as well as bringing the window
        // forward: a person answering from another app does not click twice.
        .accept_first_mouse(true)
        // “Hands on the board”. WebKit supplies files and attributed text to
        // the same DOM drop target, including drops between Align52 windows.
        .disable_drag_drop_handler()
        // What a preview's frame is held to (frames.rs): it goes to this machine's own addresses and nowhere else,
        // it opens no window, and the top frame stays on the app's own pages.
        .on_navigation(move |url| crate::frames::allowed(url.as_str()) || stopped(&to, &here, url.as_str()))
        .on_new_window(move |url, _| {
            stopped(&asks, &there, url.as_str());
            NewWindowResponse::Deny
        })
        // A preview's frame shows no scrollbar, as nothing in the app does, where a page's own styles leave that to
        // the app (frames.rs BARS); the app's own page is left as it is.
        .initialization_script_for_all_frames(crate::frames::BARS)
        .on_page_load(|window, load| {
            if load.event() != PageLoadEvent::Started {
                return;
            }
            let mut homes = HOME.lock().unwrap();
            let at = homes.iter().position(|(label, _)| label == window.label());
            if crate::frames::own(load.url().as_str()) {
                crate::live_page::forget(window.label());
                // A page loaded anew has no sign-in of its New session menu under way any more.
                window.app_handle().state::<crate::Host>().sandboxes.page_left(window.app_handle(), window.label());
                match at {
                    Some(at) => homes[at].1 = load.url().clone(),
                    None => homes.push((window.label().to_owned(), load.url().clone())),
                }
            } else if let Some(at) = at {
                crate::log(json!({"event": "frame", "top": load.url().as_str()}));
                let _ = window.navigate(homes[at].1.clone());
            }
        })
        .title("Align52")
        .min_inner_size(640.0, 400.0)
        .transparent(true)
        .background_color(palette(theme).0)
        .visible(false)
        .focused(!passive && !quiet && !BACKGROUND.load(Ordering::Relaxed))
        // A check reads the terminal while the window sits behind the person's own apps, where
        // WebKit would stop drawing it.
        .background_throttling(if passive || tab {
            BackgroundThrottlingPolicy::Disabled
        } else {
            BackgroundThrottlingPolicy::Suspend
        });
    // The Mac's buttons sit over the page's own top row, and its menu is the application's. On
    // Windows the page's top row is the title bar, with the window's buttons and a menu button of
    // the page's own in it (chrome.rs), and the window is dark whatever the system's setting is:
    // its backdrop, its menus and what it shows before the page has drawn.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .with_webview_configuration(crate::native::writing_configuration())
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, crate::native::window_buttons_top()));
    }
    #[cfg(windows)]
    {
        builder = builder
            .theme(Some(tauri::Theme::Dark))
            .decorations(!crate::chrome::own())
            .additional_browser_args(crate::frames::BROWSER);
    }
    builder = match (frame, stored) {
        (Some([x, y, w, h]), _) => builder.position(x, y).inner_size(w, h),
        // A tab window whose place is off every screen keeps its size, in the middle of the main screen.
        (None, Some([_, _, w, h])) if tab => builder.inner_size(w, h).center(),
        _ => {
            let (w, h) = first_size(app);
            builder.inner_size(w, h).center()
        }
    };
    if prompt {
        builder = builder
            .title("New session")
            .decorations(false)
            .resizable(false)
            .min_inner_size(320.0, 100.0)
            .inner_size(520.0, 320.0)
            .center();
    }
    let label = label.to_owned();
    let window = builder.build()?;
    #[cfg(windows)]
    if !prompt {
        crate::chrome::dress(app, &window, theme);
    }
    let confined = with(|st| st.rules.begin(&label));
    // Linux keeps the preview closed until the host can confine its frame.
    #[cfg(target_os = "linux")]
    drop(confined);
    #[cfg(target_os = "macos")]
    {
        let rules = with(|st| st.path.with_file_name("frames"));
        window.with_webview(move |view| {
            crate::native::suppress_writing_button(view.inner());
            crate::native::tab_to_controls(view.inner());
            crate::native::confine(view.inner(), crate::frames::RULES, &rules, move |ok| {
                confined.store(ok, Ordering::Relaxed);
                crate::log(json!({"event": "frame", "confined": ok}));
            })
        })?;
    }
    #[cfg(windows)]
    {
        let (to, label) = (app.clone(), label.clone());
        window.with_webview(move |view| {
            let ok = crate::native::confine(&view, move |url| {
                stopped(&to, &label, url);
            });
            confined.store(ok, Ordering::Relaxed);
            crate::log(json!({"event": "frame", "confined": ok}));
        })?;
    }
    let handle = app.clone();
    #[cfg(windows)]
    let view = window.clone();
    let named = label.clone();
    window.on_window_event(move |event| {
        let label = &named;
        if let WindowEvent::ThemeChanged(_) | WindowEvent::ScaleFactorChanged { .. } = event {
            crate::tray::redraw(&handle);
        }
        if let WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. } = event {
            remember(label);
        }
        // Minimised, its web view is out of sight as WebView2 knows it, which it does not learn from the window: the
        // page is hidden and given no frames, whatever moves in it, until the window is put back.
        #[cfg(windows)]
        if let WindowEvent::Resized(_) = event {
            crate::native::seen(&view, !view.is_minimized().unwrap_or(false));
        }
        // Whether the window is in front (presence.rs): on the Mac the window taking or losing the keyboard, beside the
        // app's own activation (main.rs); on Windows workspace focus and the current foreground process.
        #[cfg(not(target_os = "macos"))]
        if let WindowEvent::Focused(key) = event {
            crate::presence::told(&handle, Some(*key), Some(key.then_some(label)));
        }
        #[cfg(target_os = "macos")]
        if let WindowEvent::Focused(key) = event {
            focused(&handle, label, *key);
        }
        if let WindowEvent::Destroyed = event {
            with(|st| {
                st.rules.closed(label);
                st.pages.remove(label);
                st.destinations.remove(label);
                st.shown.retain(|l| l != label);
            });
            HOME.lock().unwrap().retain(|(l, _)| l != label);
            crate::forget_page(&handle, label);
            handle.state::<crate::Host>().sandboxes.page_left(&handle, label);
            crate::presence::closed(&handle, label);
            #[cfg(target_os = "macos")]
            {
                crate::native::unwatch_seen(label);
                focused(&handle, label, false);
            }
            if let Some(project) = label.strip_prefix(PREFIX).filter(|_| !QUITTING.load(Ordering::Relaxed)) {
                put_back(&handle, project);
            }
            save();
        }
    });
    // And whether any of it can be seen: on the Mac a window on another Space can stay the key window of the active
    // app (presence.rs `seen`); on Windows the window in front is asked as it is minimised and put back.
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = window.ns_window() {
        let (handle, label) = (app.clone(), label.clone());
        let named = label.clone();
        crate::native::watch_seen(&label, ptr as usize, move |seen| crate::presence::seen(&handle, &named, seen));
    }
    // Shown once the page has drawn, or after 3 s if it never says so.
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || ready(&inner, &label, "fallback"));
    });
    Ok(())
}

/// A window took the keyboard, or lost it (the Mac). Where it went to another of Align52's windows, that window says
/// so at once and nothing was ever in between: the one that has it is looked at a moment after the other let go.
#[cfg(target_os = "macos")]
fn focused(app: &AppHandle, label: &str, key: bool) {
    if key {
        return crate::presence::told(app, None, Some(Some(label)));
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(40));
        let inner = app.clone();
        let _ = app.run_on_main_thread(move || {
            let has =
                inner.webview_windows().into_iter().find(|(l, w)| is_window(l) && w.is_focused().unwrap_or(false));
            crate::presence::told(&inner, None, Some(has.as_ref().map(|(l, _)| l.as_str())));
        });
    });
}

/// The size of a window the first time it opens, before the person has given it a frame of their own: most of the
/// main screen, up to the maximum comfortable workspace size.
fn first_size(app: &AppHandle) -> (f64, f64) {
    let screen = app.primary_monitor().ok().flatten().map(|m| {
        let s: LogicalSize<f64> = m.size().to_logical(m.scale_factor());
        (s.width, s.height)
    });
    match screen {
        Some((w, h)) => ((w * 0.9).min(1920.0), (h * 0.86).min(1200.0)),
        None => (1180.0, 760.0),
    }
}

/// Where a window of its own stood, or where the main window did.
fn frame_of(label: &str) -> Option<[f64; 4]> {
    with(|st| match label.strip_prefix(PREFIX) {
        Some(project) => st.settings.windows.iter().find(|w| w.project == project).and_then(|w| w.frame),
        None => st.settings.frame,
    })
}

/// The projects whose windows are shown now, the workspaces that are out; and every tab window the host keeps, shown or
/// on its way, whose tabs its project's main window does not give back.
fn out() -> Vec<String> {
    with(|st| {
        let kept = |w: &&Out| tab_key(&w.project).is_some() || st.shown.contains(&label_of(&w.project));
        st.settings.windows.iter().filter(kept).map(|w| w.project.clone()).collect()
    })
}

fn out_for(keys: &[String], target: Option<align52_proto::Uuid>) -> Vec<&str> {
    keys.iter().map(|k| split_scope(k)).filter(|(t, _)| *t == target).map(|(_, k)| k).collect()
}

/// Every workspace window's page hears which workspaces are out and which tab windows there are, and which came back
/// (`back`): the main window shows a workspace that did; a project's main window gives a tab window's tabs back to
/// their places.
fn tell_out(app: &AppHandle, back: Option<&str>) {
    let all = out();
    for label in app.webview_windows().keys().filter(|l| is_window(l)) {
        let target = app.state::<crate::Host>().targets.target(label);
        let back = back.map(split_scope).filter(|(t, _)| *t == target).map(|(_, k)| k);
        let state = json!({"do":"windows","out":out_for(&all, target),"back":back});
        let _ = app.emit_to(label.as_str(), "ui", &state);
    }
}

/// A workspace's window is gone and the app is not: the workspace is in the main window again, which is brought forward
/// if it is there; a tab window's tabs go back to their places in their project's main window. Nothing in them stops.
fn put_back(app: &AppHandle, key: &str) {
    with(|st| st.settings.windows.retain(|w| w.project != key));
    tell_out(app, Some(key));
    if tab_key(key).is_some() || crate::passive_run() {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Takes a workspace out of the main window into a window of its own, which stands over the content area of the window
/// it left (`from`, of `size`) a little to its side, so that its terminals keep their size; or opens one of a project's
/// tab windows (`key`), there or with its top left at `at` on the screen, where a tab was let go. The main window lets
/// go of a workspace when its window is shown (`ready`); a tab window's tabs left their window before it was asked for.
fn pop(app: &AppHandle, key: &str, from: &str, size: Option<(f64, f64)>, at: Option<(f64, f64)>) -> Result<(), String> {
    let label = label_of(key);
    if app.get_webview_window(&label).is_some() {
        return raise(app, &label, None).map_err(|e| e.to_string());
    }
    let beside = app.get_webview_window(from).or_else(|| app.get_webview_window(LABEL)).and_then(|was| {
        let (pos, scale) = (was.outer_position().ok()?, was.scale_factor().ok()?);
        let at = pos.to_logical::<f64>(scale);
        Some((at.x + 32.0, at.y + 32.0))
    });
    let frame = size.zip(at.or(beside)).map(|((w, h), (x, y))| [x, y, w, h]);
    with(|st| {
        st.settings.windows.retain(|w| w.project != key);
        st.settings.windows.push(Out { project: key.to_owned(), frame });
    });
    save();
    // The pages hear of a tab window at once, so that none gives its tabs back while it opens.
    if tab_key(key).is_some() {
        tell_out(app, None);
    }
    raise(app, &label, None).map_err(|e| {
        with(|st| st.settings.windows.retain(|w| w.project != key));
        e.to_string()
    })
}

/// The workspace windows under point `at` of the screen, in points, but `asking`'s: the key window first, then tab
/// windows, which open over the window their tabs came from, then the rest. Each is its label, its frame in points and
/// whether it has the keyboard.
fn under(at: (f64, f64), windows: &[(String, [f64; 4], bool)], asking: &str) -> Vec<String> {
    let (x, y) = at;
    let mut hit: Vec<_> = windows
        .iter()
        .filter(|(label, [l, t, w, h], _)| label != asking && x >= *l && x < l + w && y >= *t && y < t + h)
        .collect();
    hit.sort_by_key(|(label, _, key)| (!key, !tab_window(label)));
    hit.into_iter().map(|(label, _, _)| label.clone()).collect()
}

/// `host.ready`: the page has drawn its first frame; the window appears with it, not blank. `by` says which showed it:
/// the page (`ready`) or the fallback 3 s after the window was made (`fallback`). A workspace's window shown tells the
/// main window, which lets go of the workspace, and starts the next window that was open at the last quit.
pub fn ready(app: &AppHandle, label: &str, by: &str) {
    let Some(window) = app.get_webview_window(label) else { return };
    if by != "fallback" {
        let at = with(|st| {
            st.pages.insert(label.to_owned());
            st.destinations.remove(label)
        });
        if let Some(at) = at {
            let _ = app.emit_to(label, "ui", json!({"do":"focus","at":at}));
        }
        if label == LABEL && TALK_HELD.load(Ordering::Relaxed) {
            let _ = app.emit_to(label, "ui", json!({"do":"talk-down"}));
        }
    }
    if with(|st| {
        st.shown.iter().any(|l| l == label) || {
            st.shown.push(label.to_owned());
            false
        }
    }) {
        return;
    }
    if label == LABEL && BACKGROUND.load(Ordering::Relaxed) {
        return;
    }
    let passive = crate::passive_run();
    if passive || with(|st| st.quiet.remove(label)) {
        // “The workspace”: a tab window coming back at the start leaves the keyboard in the main window.
        // The ordinary show operation can make a window key even without a set_focus call.
        front_keeping_keyboard(&window, passive);
    } else {
        let _ = window.show();
        let _ = window.set_focus();
    }
    println!("{}", json!({"event": "window", "label": label, "ms": crate::since_start(), "by": by}));
    if label.starts_with(PREFIX) {
        tell_out(app, None);
    }
    if label != PROMPT {
        restore_next(app);
    }
}

pub fn forget_target(app: &AppHandle, target: align52_proto::Uuid) {
    with(|st| {
        st.queue.retain(|key| split_scope(key).0 != Some(target));
        st.settings.windows.retain(|w| split_scope(&w.project).0 != Some(target));
    });
    save();
    for (label, window) in app.webview_windows() {
        if window_target(&label) == Some(target) {
            let _ = window.close();
        }
    }
}

pub fn restore_next(app: &AppHandle) {
    let targets = &app.state::<crate::Host>().targets;
    let next = with(|st| {
        let i = st.queue.iter().position(|k| split_scope(k).0.is_none_or(|id| targets.online(id)))?;
        let next = st.queue.remove(i);
        if tab_key(&next).is_some() {
            st.quiet.insert(label_of(&next));
        }
        Some(next)
    });
    if let Some(key) = next {
        let _ = raise(app, &label_of(&key), None);
    }
}

/// The window's frame in points, kept in memory as it changes and written at close and at quit.
fn remember(label: &str) {
    if label == PROMPT {
        return;
    }
    let Some(app) = crate::APP.get() else { return };
    let Some(window) = app.get_webview_window(label) else { return };
    let (Ok(pos), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let p = pos.to_logical::<f64>(scale);
    let s: LogicalSize<f64> = size.to_logical(scale);
    let frame = Some([p.x, p.y, s.width, s.height]);
    with(|st| match label.strip_prefix(PREFIX) {
        Some(project) => st.settings.windows.iter_mut().filter(|w| w.project == project).for_each(|w| w.frame = frame),
        None => st.settings.frame = frame,
    });
}
pub fn quit() {
    QUITTING.store(true, Ordering::Relaxed);
    if let Some(app) = crate::APP.get() {
        for label in app.webview_windows().keys().filter(|l| is_window(l)) {
            remember(label);
        }
    }
    save();
}

/// A remembered frame whose top-left corner is on a screen this Mac still has.
fn on_screen(app: &AppHandle, f: &[f64; 4]) -> bool {
    app.available_monitors().unwrap_or_default().iter().any(|m| {
        let (p, s) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
        f[0] >= p.x - 20.0 && f[0] < p.x + s.width - 40.0 && f[1] >= p.y - 20.0 && f[1] < p.y + s.height - 40.0
    })
}

/// The About panel's notices: the terminal's typefaces, whose licences ship in the app's pages (licenses/).
#[cfg(target_os = "macos")]
fn about() -> AboutMetadata<'static> {
    AboutMetadata {
        credits: Some(
            "Terminal text is set in Hack 3.003 (MIT and Bitstream Vera licences), with symbols from Nerd Fonts 3.4.0 (MIT). \
             Speech on this Mac is written down by whisper.cpp 1.9.5 (MIT) with OpenAI's Whisper model (MIT). \
             Their licences are in the app, under licenses/."
                .to_owned(),
        ),
        ..Default::default()
    }
}

/// `host.window`, for the window whose page asks (`page`): `do` minimize, maximize or close, for the page's own caption
/// buttons and its menu (Windows; the buttons' window in chrome.rs does the same for the pointer); `quit`, for the
/// menu's Exit: closing the window leaves the app in the notification area, as it leaves the status item on a Mac. And
/// `pop {project, window?, w, h, x?, y?}`: the workspace goes out into a window of its own, or with `window` the
/// project's tab window of that id opens, at `x`, `y` when given; `front {project, window?, at?, focus?}`: that window
/// comes forward, at `at`, and with `focus` false without taking the keyboard; `title {text}`: the window's name, the
/// project's; `out`: the projects whose windows are shown, and the tab windows; `under {x, y}`: the workspace windows
/// under that point of the screen, the asking one aside; `menu {id}`: a command that only the main window carries out.
pub fn window(app: &AppHandle, page: &str, args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let what = args["do"].as_str().unwrap_or_default();
    let project = args["project"].as_str().filter(|p| !p.is_empty() && *p != "loose");
    let target = app.state::<crate::Host>().targets.target(page);
    let key = |project| window_key(project, args["window"].as_str()).map(|key| scope_key(target, key));
    match (what, project) {
        ("quit", _) => {
            quit();
            app.exit(0);
            return Ok(serde_json::Value::Null);
        }
        ("out", _) => return Ok(json!(out_for(&out(), target))),
        ("menu", _) => {
            on_menu(app, args["id"].as_str().unwrap_or_default());
            return Ok(serde_json::Value::Null);
        }
        ("under", _) => {
            let at = args["x"].as_f64().zip(args["y"].as_f64()).ok_or("under needs x and y")?;
            let windows: Vec<_> = app
                .webview_windows()
                .into_iter()
                .filter(|(label, w)| {
                    is_window(label)
                        && app.state::<crate::Host>().targets.target(label) == target
                        && w.is_visible().unwrap_or(false)
                        && !w.is_minimized().unwrap_or(true)
                })
                .filter_map(|(label, w)| {
                    let scale = w.scale_factor().ok()?;
                    let p = w.outer_position().ok()?.to_logical::<f64>(scale);
                    let s: LogicalSize<f64> = w.outer_size().ok()?.to_logical(scale);
                    Some((label, [p.x, p.y, s.width, s.height], w.is_focused().unwrap_or(false)))
                })
                .collect();
            return Ok(json!(under(at, &windows, page)));
        }
        ("pop", Some(project)) => {
            let size = args["w"].as_f64().zip(args["h"].as_f64());
            let at = args["x"].as_f64().zip(args["y"].as_f64());
            return pop(app, &key(project)?, page, size, at).map(|_| serde_json::Value::Null);
        }
        ("front", Some(project)) => {
            let keyboard = if args["focus"].as_bool() == Some(false) { Keyboard::Keep } else { Keyboard::Take };
            let label = label_of(&key(project)?);
            return raise_with(app, &label, args["at"].as_str(), keyboard)
                .map(|_| serde_json::Value::Null)
                .map_err(|e| e.to_string());
        }
        _ => {}
    }
    let window = app.get_webview_window(page).ok_or("the window is not open")?;
    match what {
        "fit-session" if page == PROMPT => {
            window.set_size(LogicalSize::new(520.0, args["height"].as_f64().unwrap_or(320.0).clamp(100.0, 900.0)))
        }
        "minimize" => window.minimize(),
        "maximize" if window.is_maximized().unwrap_or(false) => window.unmaximize(),
        "maximize" => window.maximize(),
        "close" => window.close(),
        "title" => window.set_title(args["text"].as_str().unwrap_or("Align52")),
        _ => return Err(format!("a window cannot {what}")),
    }
    .map(|_| serde_json::Value::Null)
    .map_err(|e| e.to_string())
}

/// The Mac's application menu: Quit, the Edit commands a web view needs for ⌘C and ⌘V, and the
/// workspace's own commands, which go to its page (`command` in ui/src/workspace/main.tsx). On
/// Windows the page has the same commands behind its menu button, each with its Windows key
/// (ui/src/workspace/chrome.tsx).
#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    // “Words”: the shortcut description and the native menu use the same command name.
    let item = |id: &str| {
        let command =
            align52_proto::keys::APP_KEYS.iter().find(|command| command.id == id).expect("native shortcut in APP_KEYS");
        let accelerator =
            command.key.replace('⌃', "Ctrl+").replace('⌥', "Alt+").replace('⇧', "Shift+").replace('⌘', "Super+");
        MenuItem::with_id(app, id, command.name, true, Some(accelerator))
    };
    let sep = || PredefinedMenuItem::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "Align52",
                true,
                &[
                    &PredefinedMenuItem::about(app, Some("About Align52"), Some(about()))?,
                    &sep()?,
                    #[cfg(target_os = "macos")]
                    &PredefinedMenuItem::hide(app, None)?,
                    #[cfg(target_os = "macos")]
                    &PredefinedMenuItem::hide_others(app, None)?,
                    #[cfg(target_os = "macos")]
                    &PredefinedMenuItem::show_all(app, None)?,
                    #[cfg(target_os = "macos")]
                    &sep()?,
                    &PredefinedMenuItem::quit(app, Some("Quit Align52"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("new-task")?,
                    &item("new-terminal")?,
                    &item("open-workspace")?,
                    &item("pop-out")?,
                    &item("pop-tab")?,
                    &sep()?,
                    &item("close-tab")?,
                    &PredefinedMenuItem::close_window(app, Some("Close window"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    // The web view routes physical Undo and Redo to its focused field, terminal or canvas.
                    &MenuItem::with_id(app, "undo", "Undo", true, None::<&str>)?,
                    &MenuItem::with_id(app, "redo", "Redo", true, None::<&str>)?,
                    &sep()?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, Some("Select all"))?,
                    &sep()?,
                    &item("find")?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &item("sidebar")?,
                    &MenuItem::with_id(app, "focus", "Focus pane", true, None::<&str>)?,
                    &item("split-right")?,
                    &item("split-down")?,
                    &sep()?,
                    &item("session")?,
                    &item("project-tab")?,
                    &item("open-beside")?,
                    &item("next-machine")?,
                    &item("previous-machine")?,
                    &item("preview")?,
                    &item("reload-preview")?,
                    &sep()?,
                    &item("bigger")?,
                    &item("smaller")?,
                    &item("reset")?,
                    &sep()?,
                    &item("settings")?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
                    &sep()?,
                    &MenuItem::with_id(app, "show", "Workspace", true, None::<&str>)?,
                ],
            )?,
        ],
    )
}

/// A menu command: the window's own are its page's, the window being the one that has or last had the keyboard; New
/// Task and New Terminal open it first; Open Workspace and Settings are the main window's. Commands for a tab act
/// only while a workspace window is the key window, so a background tab keeps running.
pub fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "undo" | "redo" if !crate::presence::can_edit_workspace() => {}
        "show" => drop(show(app, None)),
        "new-task" | "new-terminal" => {
            let label = keyed(app);
            let _ = raise(app, &label, None);
            let _ = app.emit_to(&label, "ui", json!({"do": "menu", "id": id}));
        }
        "open-workspace" | "settings" => {
            let _ = show(app, None);
            let _ = app.emit_to(LABEL, "ui", json!({"do": "menu", "id": id}));
        }
        _ => {
            if crate::presence::front() {
                let _ = app.emit_to(keyed(app), "ui", json!({"do": "menu", "id": id}));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_project_and_tab_window_ids_only_resolve_within_their_environment() {
        let target = align52_proto::Uuid::new_v4();
        let other = align52_proto::Uuid::new_v4();
        let local = window_key("p1", Some("w1")).unwrap();
        let key = scope_key(Some(target), local.clone());
        assert_eq!(window_target(&label_of(&key)), Some(target));
        assert_eq!(tab_key(&key), Some(("p1", "w1")));
        assert_eq!(project_query(&key), format!("project=p1&window=w1&environment={target}"));
        let keys = vec![key, local, scope_key(Some(other), "p1".into())];
        assert_eq!(out_for(&keys, Some(other)), ["p1"]);
        assert_eq!(out_for(&keys, Some(target)), ["p1_w1"]);
        assert_eq!(out_for(&keys, None), ["p1_w1"]);
    }

    #[test]
    fn each_window_waits_for_its_own_preview_rules() {
        let mut rules = FrameRules::default();
        let main = rules.begin(LABEL);
        main.store(true, Ordering::Relaxed);
        let first = rules.begin("ws-plan-one");
        assert!(rules.ready(LABEL));
        assert!(!rules.ready("ws-plan-one"));
        rules.closed("ws-plan-one");
        let second = rules.begin("ws-plan-one");
        first.store(true, Ordering::Relaxed);
        assert!(!rules.ready("ws-plan-one"));
        second.store(true, Ordering::Relaxed);
        assert!(rules.ready("ws-plan-one"));
        assert!(!rules.ready("unrelated"));
    }

    #[test]
    fn a_reader_of_window_positions_sees_one_complete_save() {
        use std::io::Read;
        let dir = align52_test_folder::root().join(format!("tt-frame-{}", align52_proto::DeviceId::mint().uuid()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("host.json");
        write_settings(&path, &Settings::default()).unwrap();
        let mut before = std::fs::File::open(&path).unwrap();
        let frame = Some([12., 32., 840., 600.]);
        write_settings(&path, &Settings { frame, ..Default::default() }).unwrap();
        let mut previous = Vec::new();
        before.read_to_end(&mut previous).unwrap();
        assert_eq!(serde_json::from_slice::<Settings>(&previous).unwrap().frame, None);
        assert_eq!(serde_json::from_slice::<Settings>(&std::fs::read(&path).unwrap()).unwrap().frame, frame);
        drop(before);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_tab_window_has_its_own_identity_and_frame_and_its_page_is_told_which_it_is() {
        let project = "0190b3c2-7d1e-7a00-8000-00000000abcd";
        let key = window_key(project, Some("wm4k2x1")).unwrap();
        assert_eq!(key, format!("{project}_wm4k2x1"));
        assert_ne!(key, window_key(project, None).unwrap());
        assert_ne!(key, window_key(project, Some("wm4k2x2")).unwrap());
        let label = label_of(&key);
        assert!(is_window(&label) && tab_window(&label));
        assert!(!tab_window(&label_of(project)) && !tab_window(LABEL));
        assert_eq!(tab_key(&key), Some((project, "wm4k2x1")));
        assert_eq!(project_query(&key), format!("project={project}&window=wm4k2x1"));
        assert_eq!(project_query(project), format!("project={project}"));
    }

    #[test]
    fn only_ids_a_window_label_can_hold_make_window_keys() {
        assert!(window_key("p1", Some("w 1")).is_err());
        assert!(window_key("p1", Some("w_1")).is_err());
        assert!(window_key("p1", Some("")).is_err());
        assert!(window_key("p1", Some(&"w".repeat(41))).is_err());
        assert!(window_key("p_1", None).is_err());
        assert!(window_key("../p1", Some("w1")).is_err());
        assert_eq!(tab_key("p1"), None);
        assert_eq!(tab_key("p1_"), None);
        assert_eq!(tab_key("_w1"), None);
    }

    #[test]
    fn the_window_under_a_dropped_tab_is_the_key_one_then_a_tab_window_and_never_the_asking_one() {
        let windows = vec![
            (LABEL.to_owned(), [0.0, 0.0, 1200.0, 800.0], false),
            ("ws-p1_w1".to_owned(), [600.0, 100.0, 500.0, 400.0], false),
            ("ws-p2".to_owned(), [900.0, 300.0, 600.0, 400.0], false),
        ];
        assert_eq!(under((700.0, 200.0), &windows, "ws-p1_w2"), ["ws-p1_w1", LABEL]);
        assert_eq!(under((700.0, 200.0), &windows, "ws-p1_w1"), [LABEL]);
        assert_eq!(under((1000.0, 350.0), &windows, LABEL), ["ws-p1_w1", "ws-p2"]);
        let mut keyed = windows.clone();
        keyed[2].2 = true;
        assert_eq!(under((1000.0, 350.0), &keyed, "ws-p1_w2"), ["ws-p2", "ws-p1_w1", LABEL]);
        assert!(under((1600.0, 900.0), &windows, LABEL).is_empty());
    }

    #[test]
    fn a_workspace_window_is_named_by_its_project_and_no_other_page_is_a_workspace_window() {
        assert_eq!(label_of("p1"), "ws-p1");
        assert!(is_window(LABEL) && is_window("ws-p1"));
        assert!(!is_window("unrelated"));
    }

    #[test]
    fn native_window_and_caption_colours_match_the_four_page_palettes() {
        let css = include_str!("../../ui/src/tokens.css");
        for theme in WindowTheme::ALL {
            let selector = format!("[data-theme={}]", json!(theme));
            let block = css.split_once(&selector).unwrap().1.split_once('}').unwrap().0;
            let (bg, line, text) = palette(*theme);
            for (name, c) in [("bg", bg), ("line", line), ("fg2", text)] {
                assert!(block.contains(&format!("--{name}: #{:02x}{:02x}{:02x};", c.0, c.1, c.2)));
            }
        }
    }

    #[test]
    fn the_windows_that_were_out_are_kept_with_their_frames_and_an_older_file_has_none() {
        let kept = Settings {
            windows: vec![
                Out { project: "p1".into(), frame: Some([1.0, 2.0, 3.0, 4.0]) },
                Out { project: "p1_w1".into(), frame: Some([5.0, 6.0, 700.0, 500.0]) },
            ],
            ..Default::default()
        };
        let back: Settings = serde_json::from_slice(&serde_json::to_vec(&kept).unwrap()).unwrap();
        assert_eq!((back.windows[0].project.as_str(), back.windows[0].frame), ("p1", Some([1.0, 2.0, 3.0, 4.0])));
        // A tab window comes back at the next start with its frame, as a whole project's window does.
        assert_eq!(
            (back.windows[1].project.as_str(), back.windows[1].frame),
            ("p1_w1", Some([5.0, 6.0, 700.0, 500.0]))
        );
        assert_eq!(project_query(&back.windows[1].project), "project=p1&window=w1");
        let older: Settings = serde_json::from_str(r#"{"frame":[0,0,9,9]}"#).unwrap();
        assert!(older.windows.is_empty());
        assert!(!serde_json::to_string(&older).unwrap().contains("windows"));
    }
}
