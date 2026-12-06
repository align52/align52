// A window's program on Windows: started from the Start menu it opens no console.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
//! Workspace windows, the status menu and global shortcuts for “Terminals first”.
#[cfg(windows)]
mod chrome;
mod core;
// Windows shows no frame yet: what holds one to this machine there is not built, so its server is not called.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod frames;
mod keys;
mod live_page;
mod picture;
// Opening Align52 when the computer starts: the system's own login item, or Run entry on Windows.
// Linux has no packaged login integration. Its reply is shared with the tested login model.
#[cfg_attr(target_os = "linux", allow(dead_code))]
mod login;
#[cfg_attr(windows, path = "windows.rs")]
#[cfg_attr(target_os = "linux", path = "linux.rs")]
mod native;
mod open;
mod presence;
mod speech;
#[rustfmt::skip] // The core owns this shared file and formats it with its rules.
#[path = "../../core/src/move_gate.rs"]
mod move_gate;
mod tray;
mod update;
mod workspace;

use crate::core::{Core, Link, Stream};
use align52_proto::{QuestionId, Role};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::net::Shutdown;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody};
use tauri::webview::{PermissionKind, PermissionResponse};
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};

/// The app's own state. The core and the host's connection to it are there once the core has started, which the
/// app does not wait for: its windows show what their pages draw meanwhile, and what needs the core waits for it.
struct Host {
    core: OnceLock<Arc<Core>>,
    link: OnceLock<Arc<Link>>,
    /// Each page's connection to the core, by window label.
    pages: Mutex<Pages<Stream>>,
    /// The question `glance` names, which affirm and deny act on.
    question: Mutex<Option<QuestionId>>,
}

/// Which app this is. A build with the `review` feature (only `scripts/build-review.sh` sets it, with
/// `tauri.review.conf.json` for the bundle's name and identifier) is Align52 Review: the same app, to try beside the
/// person's own Align52 while it runs. It has a data folder of its own, and with it its own core, socket or pipe,
/// copy of the core and device key. It leaves the installed app’s global keys available.
pub(crate) const REVIEW: bool = cfg!(feature = "review");
pub(crate) const NAME: &str = if REVIEW { "Align52 Review" } else { "Align52" };

fn log(value: Value) {
    println!("{value}");
}

/// The app, for window events that carry none, set once its state is managed; and when it started, for the launch
/// measure.
static APP: OnceLock<AppHandle> = OnceLock::new();
/// The app once the core has started: what the host's connection hears is acted on from then on, as it was when the
/// app waited for the core before its event loop ran.
fn up() -> &'static AppHandle {
    let app = APP.wait();
    app.state::<Host>().link.wait();
    app
}
static START: OnceLock<Instant> = OnceLock::new();
fn since_start() -> u128 {
    START.get().map_or(0, |s| s.elapsed().as_millis())
}

/// Each page's connection to the core, by window label. A page asks for one as it loads, and it is made once the core
/// is there, which at a start may be a while: only the page that asked last for a label holds that label's
/// connection, and none is held for a window that is gone.
struct Pages<T> {
    held: HashMap<String, T>,
    asked: HashMap<String, u64>,
    next: u64,
}

impl<T> Default for Pages<T> {
    fn default() -> Self {
        Pages { held: HashMap::new(), asked: HashMap::new(), next: 0 }
    }
}

impl<T> Pages<T> {
    /// A page asks for its connection: the number that connection is held under.
    fn ask(&mut self, label: &str) -> u64 {
        self.next += 1;
        self.asked.insert(label.to_owned(), self.next);
        self.next
    }

    /// Holds the connection made for ask `n`, giving back the one it replaces; or, when a page asked for the label
    /// since (reloaded, or its window made again), gives it back itself, to be closed.
    fn hold(&mut self, label: &str, n: u64, connection: T) -> Result<Option<T>, T> {
        match self.asked.get(label) == Some(&n) {
            true => Ok(self.held.insert(label.to_owned(), connection)),
            false => Err(connection),
        }
    }

    /// The window of ask `n` is gone: the connection held for it, to be closed.
    fn gone(&mut self, label: &str, n: u64) -> Option<T> {
        if self.asked.get(label) != Some(&n) {
            return None;
        }
        self.asked.remove(label);
        self.held.remove(label)
    }

    /// The window is gone: its connection, to be closed.
    fn forget(&mut self, label: &str) -> Option<T> {
        self.asked.remove(label);
        self.held.remove(label)
    }

    fn get_mut(&mut self, label: &str) -> Option<&mut T> {
        self.held.get_mut(label)
    }
}

/// Opens this page's connection; the core's bytes reach the page on `frames` as they arrive,
/// whole frames or not. An empty message means the connection ended. Made on a thread of its own once the core is
/// there, which at a start may be a while: the page waits for its welcome, and the app does not.
#[tauri::command]
fn bridge_open(webview: tauri::Webview, frames: Channel<InvokeResponseBody>, app: AppHandle) -> Result<(), String> {
    let label = webview.label().to_owned();
    let asked = app.state::<Host>().pages.lock().unwrap().ask(&label);
    std::thread::spawn(move || {
        let host = app.state::<Host>();
        let opened = host.core.wait().connect(Role::Page, &format!("align52-app {label}"));
        let Ok((stream, first)) = opened else {
            // As a refused connection always ended: the page starts over a moment later.
            let _ = frames.send(InvokeResponseBody::Raw(Vec::new()));
            return;
        };
        let Ok(mut reader) = stream.try_clone() else {
            let _ = frames.send(InvokeResponseBody::Raw(Vec::new()));
            return;
        };
        // Held first, then the window looked at: a window closed before the hold is found gone, one closed after it
        // lets go of it as its page is forgotten. Either way no connection the core would keep streams for is held
        // for a window that is gone.
        let held = host.pages.lock().unwrap().hold(&label, asked, stream);
        let replaced = match held {
            Ok(replaced) => replaced,
            // A page that asked since holds the label's connection: this one is no one's.
            Err(superseded) => {
                let _ = superseded.shutdown(Shutdown::Both);
                return;
            }
        };
        if let Some(old) = replaced {
            let _ = old.shutdown(Shutdown::Both);
        }
        if app.get_webview_window(&label).is_none() {
            if let Some(stream) = host.pages.lock().unwrap().gone(&label, asked) {
                let _ = stream.shutdown(Shutdown::Both);
            }
            return;
        }
        let mut receiving = frames.send(InvokeResponseBody::Raw(first)).is_ok();
        let mut buf = vec![0u8; 64 << 10];
        while receiving {
            let Ok(n @ 1..) = reader.read(&mut buf) else { break };
            receiving = frames.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_ok();
        }
        if let Some(stream) = host.pages.lock().unwrap().gone(&label, asked) {
            let _ = stream.shutdown(Shutdown::Both);
        }
        let _ = frames.send(InvokeResponseBody::Raw(Vec::new()));
    });
    Ok(())
}

/// A page whose window is gone lets go of its connection, so the core stops holding its streams
/// for it and answers its terminals' questions again while no window is attached (design §9).
fn forget_page(app: &AppHandle, label: &str) {
    live_page::forget(label);
    if let Some(stream) = app.state::<Host>().pages.lock().unwrap().forget(label) {
        let _ = stream.shutdown(Shutdown::Both);
    }
}

/// Frames from the page to the core, already encoded; the host does not read them.
#[tauri::command]
fn bridge_send(webview: tauri::Webview, request: tauri::ipc::Request, host: tauri::State<Host>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("frames travel as bytes".into()) };
    let mut pages = host.pages.lock().unwrap();
    let stream = pages.get_mut(webview.label()).ok_or("no connection")?;
    stream.write_all(bytes).map_err(|e| e.to_string())
}

/// A `host.*` call from the page, answered here: the reply frame.
#[cfg(not(windows))]
#[tauri::command]
fn bridge_host(webview: tauri::Webview, app: AppHandle, frame: String) -> String {
    host_call(&app, webview.label(), &frame)
}

/// On Windows a call is answered from the event loop, not from inside the web view's own callback, where Tauri
/// would run it: the folder dialog runs a message loop of its own until it is closed, and WebView2 allows none
/// inside one of its callbacks.
#[cfg(windows)]
#[tauri::command]
async fn bridge_host(webview: tauri::Webview, app: AppHandle, frame: String) -> String {
    let (answer, mut answered) = tauri::async_runtime::channel(1);
    let (to, page) = (app.clone(), webview.label().to_owned());
    let asked = app.run_on_main_thread(move || drop(answer.try_send(host_call(&to, &page, &frame))));
    match (asked, answered.recv().await) {
        (Ok(()), Some(reply)) => reply,
        _ => {
            json!({"t": "reply", "id": null, "err": {"code": "unknown", "message": "the app is quitting"}}).to_string()
        }
    }
}

/// `page` is the window whose page asks.
fn host_call(app: &AppHandle, page: &str, frame: &str) -> String {
    let call: Value = serde_json::from_str(frame).unwrap_or_default();
    let (id, args) = (call["id"].clone(), &call["args"]);
    let outcome = match call["name"].as_str().unwrap_or_default() {
        "host.voice_status" => {
            tray::capture_status(app, args["error"].as_str());
            Ok(Value::Null)
        }
        "host.show" => workspace::show(app, args["at"].as_str()).map(|_| Value::Null).map_err(|e| e.to_string()),
        "host.ready" => {
            // Said even when the fallback showed the window already: when the page's word came, and before what.
            log(json!({"event": "page-ready", "ms": since_start()}));
            workspace::ready(app, page, "ready");
            Ok(Value::Null)
        }
        // The system's own folder panel, or the folder a check names instead. `at`: the folder it opens in, where the
        // person keeps their projects.
        "host.pick" => match std::env::var("ALIGN52_PICK") {
            Ok(folder) => Ok(json!(folder)),
            // The window's own folder panel: while it is open the window counts as in front still.
            #[cfg(not(windows))]
            Err(_) => {
                let chosen = presence::with_folder_panel(workspace::is_window(page), || {
                    native::pick_folder(args["at"].as_str())
                });
                Ok(json!(chosen))
            }
            // Modal to the window that asks: the workspace's, or the tab's, whose sheet stays open behind it.
            #[cfg(windows)]
            Err(_) => {
                let chosen = presence::with_folder_panel(workspace::is_window(page), || {
                    native::pick_folder(
                        app.get_webview_window(page).and_then(|w| w.hwnd().ok()).map(|w| w.0 as isize),
                        args["at"].as_str(),
                    )
                });
                chosen.map(|folder| json!(folder))
            }
        },
        "host.window" => workspace::window(app, page, args),
        "host.clipboard" => Ok(json!(native::clipboard(args["text"].as_str(), passive_run()))),
        "host.power" => Ok(json!(native::low_power())),
        // What each key prints in the keyboard layout in use, by its place: a Mac's web view cannot say (keys.ts
        // `watchLayout`); on Windows the page asks its own web view.
        #[cfg(target_os = "macos")]
        "host.layout" => Ok(Value::Object(native::layout())),
        // A web address, or what is inside a folder the person opened or a copy Align52 made of one (open.rs).
        "host.open" => match started(app) {
            Some((core, link)) => {
                let mut roots: Vec<_> = link.folders.lock().unwrap().iter().map(|(_, folder)| folder.clone()).collect();
                roots.push(core.data.join("worktrees"));
                return reply_frame(&id, open::open(args, &roots, passive_run()));
            }
            None => Err(STARTING.into()),
        },
        "host.capture_key" => keys::call(app, args),
        // The keys that answer a waiting question from any app: the ones in use, or one changed (keys.rs).
        "host.answer_key" => keys::answer_call(app, args),
        // The key held to talk: asked of the system as it is recorded, so that one another app holds is refused.
        "host.talk_key" => keys::talk_call(app, args),
        // Whether Align52 opens when the computer starts, as the system says; or set (login.rs).
        "host.login" => login::call(args),
        // Where Align52 shows itself; with `shows`, what the workspace window shows now (presence.rs).
        "host.where" => Ok(presence::call(app, page, args)),
        // New versions: what is known, a look (About is shown), or the install the person asked for (update.rs).
        align52_proto::HOST_UPDATE => update::call(app, args),
        align52_proto::HOST_RESTART => update::restart_installed(app),
        // Where a preview's frame loads a file from (frames.rs): given only once the web view is held to this
        // machine's own addresses.
        "host.frame" if !workspace::confined(page) => Err("The preview frame is unavailable.".into()),
        "host.picture_power" => Ok(json!(picture::watts())),
        "host.frame" => {
            let Some((core, link)) = started(app) else { return reply_to(&id, Err(STARTING.into())) };
            let worktrees = core.data.join("worktrees");
            frames::base(core.data.join("package-pictures"), move || {
                let mut roots: Vec<_> = link.folders.lock().unwrap().iter().map(|(_, folder)| folder.clone()).collect();
                roots.push(worktrees.clone());
                roots
            })
            // With `listens`, a local web address: whether anything answers there now.
            .map(|base| match args["listens"].as_str() {
                Some(address) => json!({"base": base, "listens": frames::listens(address)}),
                None => json!({"base": base}),
            })
        }
        name => Err(format!("this host has no {name}")),
    };
    reply_to(&id, outcome)
}

/// What a page's `host.*` call is answered with, as a frame.
fn reply_to(id: &Value, outcome: Result<Value, String>) -> String {
    reply_frame(id, outcome.map_err(|message| align52_proto::Error::new(align52_proto::Code::Unknown, message)))
}

fn reply_frame(id: &Value, outcome: Result<Value, align52_proto::Error>) -> String {
    match outcome {
        Ok(ok) => json!({"t": "reply", "id": id, "ok": ok}),
        Err(error) => json!({"t": "reply", "id": id, "err": error}),
    }
    .to_string()
}

#[tauri::command]
fn debug_report(label: String, data: Value) {
    log(json!({"event": "report", "label": label, "data": data}));
}

/// The core and the host's connection to it, once the core has started.
fn started(app: &AppHandle) -> Option<(Arc<Core>, Arc<Link>)> {
    let host = app.state::<Host>();
    Some((host.core.get()?.clone(), host.link.get()?.clone()))
}

/// What a call that needs the core is told while it starts.
const STARTING: &str = "Align52's core is still starting";

/// Affirm and deny act on the question `glance` names, from any app.
fn input(app: &AppHandle, action: &str) {
    let host = app.state::<Host>();
    let Some(question) = *host.question.lock().unwrap() else { return };
    let Some(link) = host.link.get() else { return };
    let action = action.to_owned();
    link.call("input", json!({"action": action, "question": question}), move |outcome| {
        log(json!({"event": "input", "action": action, "outcome": outcome}))
    });
}

/// The question the answer keys act on, as the rule needs it. One the host has not heard the row of yet is
/// answered as before: the core says whether the answer fits.
fn asks(app: &AppHandle) -> Option<presence::Asks> {
    let host = app.state::<Host>();
    let id = (*host.question.lock().unwrap())?;
    let questions = host.link.get()?.questions.lock().unwrap();
    questions.get(&id).cloned()
}

/// What the host's own connection heard besides `glance`: the open questions changed, or a question opened.
fn heard(app: &AppHandle, heard: core::Heard) {
    match heard {
        core::Heard::Questions => {
            presence::question(app, asks(app));
        }
        core::Heard::Status(state) => tray::update(app, state),
    }
}

/// The answer keys are registered only while a question waits, so they take no keys from other
/// apps the rest of the time (keys.rs). On Windows the icon in the notification area follows the counts.
fn glance(app: &AppHandle, g: align52_proto::Glance) {
    let question = g.question;
    let host = app.state::<Host>();
    let before = std::mem::replace(&mut *host.question.lock().unwrap(), question);
    presence::question(app, asks(app));
    // A review build has none of them (keys.rs `TAKES`): they are the person's own Align52's.
    if before.is_some() != question.is_some() {
        keys::asking(app, question.is_some());
    }
}

fn passive_run() -> bool {
    std::env::var_os("ALIGN52_PASSIVE").is_some()
}

/// The global shortcut either opens a terminal prompt or starts a task.
fn pressed(app: &AppHandle, key: presence::Key) {
    // The first capture of a day is when a new version is looked for (update.rs).
    if key == presence::Key::Capture {
        update::daily(app);
    }
    let goes = presence::situation().key(key);
    log(json!({"event": "key", "key": format!("{key:?}"), "goes": format!("{goes:?}")}));
    match goes {
        presence::Goes::Field => workspace::capture(app, "field"),
        presence::Goes::NewTask => workspace::capture(app, "new-task"),
        presence::Goes::Question(id) => drop(workspace::show(app, Some(&format!("question:{id}")))),
        presence::Goes::Core(action) => input(app, action),
        presence::Goes::Nothing => {}
    }
}

// “Terminals first”: the workspace records a held shortcut without taking focus.
static BACKGROUND_KEY: Mutex<Option<(Shortcut, bool)>> = Mutex::new(None);

pub fn background_held() -> bool {
    BACKGROUND_KEY.lock().unwrap().is_some()
}

fn shortcut_event(app: &AppHandle, key: &Shortcut, state: ShortcutState) {
    if state == ShortcutState::Released {
        let held = {
            let mut held = BACKGROUND_KEY.lock().unwrap();
            held.take_if(|(pressed, _)| pressed == key)
        };
        if let Some((_, talk)) = held {
            workspace::background_key(app, false, talk);
            keys::sync_talk(app, presence::status_front());
        }
        return;
    }
    let talk = keys::background_talk(key);
    let capture = keys::CAPTURE.lock().unwrap().as_ref().and_then(keys::system).as_ref() == Some(key);
    if (talk || capture) && !presence::status_front() {
        if background_held() {
            return;
        }
        *BACKGROUND_KEY.lock().unwrap() = Some((*key, talk));
        update::daily(app);
        workspace::background_key(app, true, talk);
        return;
    }
    if state == ShortcutState::Pressed {
        shortcut(app, key);
    }
}

fn shortcut(app: &AppHandle, shortcut: &Shortcut) {
    let capture_key = keys::CAPTURE.lock().unwrap().as_ref().and_then(keys::system);
    if capture_key.as_ref() == Some(shortcut) {
        return pressed(app, presence::Key::Capture);
    }
    match keys::answering(shortcut) {
        Some(align52_proto::AnswerKey::Question) => pressed(app, presence::Key::Answer),
        Some(align52_proto::AnswerKey::Yes) => pressed(app, presence::Key::Yes),
        Some(align52_proto::AnswerKey::No) => pressed(app, presence::Key::No),
        None => {}
    }
}

/// The debug channel (ALIGN52_DEBUG=1): one command per line on standard input, so a check can
/// drive this app through its own process, never through the keyboard or pointer.
fn command(app: &AppHandle, line: &str) {
    let (verb, rest) = line.split_once(' ').unwrap_or((line, ""));
    let (label, arg) = rest.split_once(' ').unwrap_or((rest, ""));
    let eval = |js: String| match app.get_webview_window(label) {
        Some(w) => drop(w.eval(&js)),
        None => log(json!({"event": "report", "label": label, "data": null})),
    };
    // The value of an expression, awaited when it is a promise (a measurement), as one report.
    let report = |expr: String| {
        eval(format!("(async()=>{{try{{return await ({expr})}}catch(e){{return 'error: '+e}}}})().then(data=>window.__TAURI_INTERNALS__.invoke('debug_report',{{label:{label:?},data:data??null}}))"))
    };
    match verb {
        #[cfg(all(debug_assertions, feature = "review", target_os = "macos"))]
        "page-click" | "page-snapshot" if std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some() => {
            use live_page::FixtureAction;
            let action = if verb == "page-click" {
                let point = arg.split_once(' ').and_then(|(x, y)| Some((x.parse().ok()?, y.parse().ok()?)));
                let Some((x, y)) = point else { return };
                FixtureAction::Click { x, y }
            } else {
                FixtureAction::Snapshot(std::path::PathBuf::from(arg))
            };
            live_page::fixture_action(label, action);
        }
        #[cfg(all(debug_assertions, feature = "review", target_os = "macos"))]
        "workspace-pointer" if std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some() => {
            if let (Ok((step, x, y)), Some(window)) = (
                serde_json::from_str::<(native::PointerStep, f64, f64)>(rest),
                app.get_webview_window(workspace::LABEL),
            ) {
                let _ = window.with_webview(move |view| {
                    let webview = unsafe { &*view.inner().cast::<objc2_app_kit::NSView>() };
                    native::fixture_pointer(webview, step, x, y);
                });
            }
        }
        "capture" => pressed(app, presence::Key::Capture),
        "capture-down" => workspace::background_key(app, true, false),
        "capture-up" => workspace::background_key(app, false, false),
        "talk-down" | "talk-up" => {
            let key = keys::TALK.lock().unwrap().as_ref().and_then(keys::system);
            if let Some(key) = key {
                shortcut_event(
                    app,
                    &key,
                    if verb == "talk-down" { ShortcutState::Pressed } else { ShortcutState::Released },
                );
            }
        }
        "answer" => pressed(app, presence::Key::Answer),
        "affirm" => input(app, "answer.affirm"),
        "deny" => input(app, "answer.deny"),
        "show" => drop(workspace::show(app, (!rest.is_empty()).then_some(rest))),
        // Size the disposable Review window even when macOS has no active display for restoring its frame.
        "resize" if REVIEW || std::env::var_os("ALIGN52_PASSIVE").is_some() => {
            let size = arg.split_once(' ').and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)));
            if let (Some((width, height)), Some(window)) = (size, app.get_webview_window(label)) {
                let _ = window.set_size(tauri::LogicalSize::new(width, height));
            }
        }
        // `front`: the workspace window in front of every other, with the keyboard left where it is: a measurement
        // needs the window seen, and a passive one opens behind the app in use.
        #[cfg(target_os = "macos")]
        "front" => {
            if let Some(window) = app.get_webview_window(workspace::LABEL).and_then(|w| w.ns_window().ok()) {
                native::order_front(window as usize)
            }
        }
        // `back`: behind the other windows again, once a check has seen what it brought the window forward for.
        #[cfg(target_os = "macos")]
        "back" => {
            if let Some(window) = app.get_webview_window(workspace::LABEL).and_then(|w| w.ns_window().ok()) {
                native::order_back(window as usize)
            }
        }
        // `where`: where Align52 shows itself now. A check's run is never put in front by the system, so it says where
        // the window is instead, as the system would: `where front|behind|system`, `where full on|off|system`.
        "where" => match (label, arg) {
            ("front" | "behind", _) => presence::tell(app, Some(label == "front")),
            ("system", _) => presence::tell(app, None),
            _ => log(json!({"event": "where", "state": presence::state()})),
        },
        // `hotkey <capture|j|y|n>`: a key from any app, as the system tells of it.
        "hotkey" => pressed(
            app,
            match rest {
                "j" => presence::Key::Answer,
                "y" => presence::Key::Yes,
                "n" => presence::Key::No,
                _ => presence::Key::Capture,
            },
        ),
        "menu" => tray::menu_event(app, rest),
        // `shortcut`: the capture key, as the system tells of it.
        "shortcut" => pressed(app, presence::Key::Capture),
        #[cfg(windows)]
        "fullscreen" => {
            if let Some(window) = app.get_webview_window(workspace::LABEL) {
                let _ = window.set_fullscreen(rest == "on");
            }
        }
        "close" => {
            if let Some(window) = app.get_webview_window(rest) {
                let _ = window.close();
            }
        }
        "state" => {
            let workspace = app.get_webview_window(workspace::LABEL);
            #[cfg(target_os = "macos")]
            let workspace = workspace.and_then(|w| w.ns_window().ok()).map(|w| native::ns_window_number(w as usize));
            #[cfg(windows)]
            let workspace = workspace.and_then(|w| w.hwnd().ok()).map(|w| w.0 as isize);
            #[cfg(target_os = "linux")]
            let workspace = workspace.map(|w| w.label().to_owned());
            // The labels of the windows that are open, for a check of the windows of workspaces that are out.
            let mut windows: Vec<_> = app.webview_windows().into_keys().collect();
            windows.sort();
            log(
                json!({"event": "state", "status": tray::state(), "question": *app.state::<Host>().question.lock().unwrap(),
                "workspace": workspace, "windows": windows, "where": presence::state()}),
            )
        }
        #[cfg(target_os = "macos")]
        "writing-tools" => {
            if let Some(window) = app.get_webview_window(label) {
                let label = label.to_owned();
                let _ = window.with_webview(move |view| {
                    log(json!({"event": "writing-tools", "label": label, "state": native::writing_tools_state(view.inner())}));
                });
            }
        }
        // `snapshot <page> <file>`: the page as it is drawn, as PNG.
        #[cfg(windows)]
        "snapshot" => {
            let path = std::path::PathBuf::from(arg);
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.with_webview(move |view| {
                    let file = path.display().to_string();
                    native::snapshot(&view, &path, move |ok| log(json!({"event": "snapshot", "file": file, "ok": ok})))
                });
            }
        }
        #[cfg(target_os = "macos")]
        "snapshot" => {
            let path = std::path::PathBuf::from(arg);
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.with_webview(move |view| {
                    let file = path.display().to_string();
                    native::snapshot(view.inner(), path, move |ok| {
                        log(json!({"event": "snapshot", "file": file, "ok": ok}))
                    })
                });
            }
        }
        // `tabkey <page> [back]`: Tab (Shift-Tab) pressed in that page's web view, as the keyboard presses it there.
        #[cfg(target_os = "macos")]
        "tabkey" => {
            if let Some(window) = app.get_webview_window(label) {
                let back = arg == "back";
                let _ = window.with_webview(move |view| native::press_tab(view.inner(), back));
            }
        }
        "text" => report(format!("document.querySelector({arg:?})?.innerText ?? null")),
        "eval" => report(arg.to_owned()),
        "type" => report(format!("document.execCommand('insertText',false,{arg:?})")),
        "key" => {
            let code = match arg {
                "Enter" => 13,
                "Escape" => 27,
                "Tab" => 9,
                "ArrowUp" => 38,
                "ArrowDown" => 40,
                _ => arg.chars().next().map_or(0, |c| c.to_ascii_uppercase() as u32),
            };
            report(format!("(()=>{{const t=document.activeElement||document.body;for(const type of ['keydown','keyup']){{const e=new KeyboardEvent(type,{{key:{arg:?},bubbles:true,cancelable:true}});Object.defineProperty(e,'keyCode',{{get:()=>{code}}});t.dispatchEvent(e)}}return t.id||t.className||t.tagName}})()"))
        }
        "click" => report(format!("(()=>{{const e=document.querySelector({arg:?});e?.click();return !!e}})()")),
        "call" => {
            let (name, args) = rest.split_once(' ').unwrap_or((rest, "{}"));
            let name = name.to_owned();
            match app.state::<Host>().link.get() {
                Some(link) => {
                    link.call(&name.clone(), serde_json::from_str(args).unwrap_or_default(), move |outcome| {
                        log(json!({"event": "reply", "name": name, "outcome": outcome}))
                    })
                }
                None => log(json!({"event": "reply", "name": name, "refused": STARTING})),
            }
        }
        "quit" => {
            workspace::quit();
            app.exit(0)
        }
        _ => log(json!({"event": "unknown-command", "line": line})),
    }
}

#[cfg(target_os = "macos")]
fn tell_power(app: &AppHandle) {
    let _ = app.emit("ui", json!({"do": "power", "low": native::low_power()}));
}

fn data_folder() -> std::path::PathBuf {
    match std::env::var_os("ALIGN52_DATA") {
        Some(dir) => dir.into(),
        #[cfg(target_os = "macos")]
        None => std::path::Path::new(&std::env::var_os("HOME").unwrap_or_default())
            .join("Library/Application Support")
            .join(NAME),
        #[cfg(target_os = "linux")]
        None => std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share")
            })
            .join(NAME),
        // The person's own, never roaming: the core's database and its pipe belong to this machine.
        #[cfg(windows)]
        None => std::path::Path::new(&std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join(NAME),
    }
}

/// Whether a page is given what its web view asks the system for. The microphone, and nothing else a web view can
/// ask for; and in a passive run (the checks: `ALIGN52_PASSIVE`) not the microphone either, whatever a check does:
/// one that forgot its stand-in for the microphone is refused and hears nothing.
fn granted(passive: bool, kind: PermissionKind) -> bool {
    !passive && kind == PermissionKind::Microphone
}

fn main() {
    if std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some()
        && !(REVIEW && cfg!(debug_assertions) && std::env::var_os("ALIGN52_PASSIVE").is_some())
    {
        eprintln!("The page fixture requires a passive debug Review build.");
        return;
    }
    START.get_or_init(Instant::now);
    // The core this app bundles, next to its own program; a check may name another.
    let (exe, build): (std::path::PathBuf, String) =
        match (std::env::var_os("ALIGN52_CORE_EXE"), std::env::var("ALIGN52_CORE_BUILD")) {
            (Some(exe), Ok(build)) => (exe.into(), build),
            _ => (
                std::env::current_exe()
                    .unwrap_or_default()
                    .with_file_name(format!("align52{}", std::env::consts::EXE_SUFFIX)),
                env!("ALIGN52_CORE_BUILD").to_owned(),
            ),
        };
    // The core starts while the app and its windows are made: macOS takes a tenth of a second over the first run of
    // a new copy of it, and nothing needs it before a page asks.
    let starting = std::thread::spawn(move || -> std::io::Result<(Arc<Core>, Arc<Link>)> {
        let core = Arc::new(Core::prepare(data_folder(), &exe, build)?);
        let link = Link::start(
            core.clone(),
            |g| {
                let app = up();
                let _ = app.run_on_main_thread(move || glance(app, g));
            },
            // The capture key is registered once the core's records say which it is, and again
            // whenever they change. A key the system refuses leaves the app running without it,
            // so that the person can choose another in Settings. The updater asks GitHub by itself
            // only while the person lets it.
            |prefs| {
                let app = up();
                update::allow(prefs.checks);
                keys::talk(prefs.talk);
                let _ = app.run_on_main_thread(move || {
                    keys::sync_talk(app, presence::status_front());
                    keys::prefer(app, prefs.capture);
                    keys::answers(app, prefs.answers);
                });
            },
            |told| {
                let app = up();
                let _ = app.run_on_main_thread(move || heard(app, told));
            },
        )?;
        Ok((core, link))
    });
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(false);
    // The updater, in a build that has its key (update.rs).
    let mut context = tauri::generate_context!();
    let builder = match update::configure(context.config_mut()) {
        true => builder.plugin(tauri_plugin_updater::Builder::new().build()),
        false => builder,
    };
    let app = builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, s, event| shortcut_event(app, s, event.state))
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            bridge_open,
            bridge_send,
            bridge_host,
            live_page::page_surface,
            debug_report,
            speech::speech_model,
            speech::speech_listen,
            speech::speech_audio,
            speech::speech_end
        ])
        // The person can start dictation, the microphone test or a voice effect in
        // Appearance. macOS shows the reason from Info.plist before granting access.
        .on_permission_request(|_, kind| match granted(std::env::var_os("ALIGN52_PASSIVE").is_some(), kind) {
            true => PermissionResponse::Allow,
            false => PermissionResponse::Deny,
        })
        .on_menu_event(|app, event| tray::menu_event(app, event.id().as_ref()))
        .setup(move |app| {
            // In the Dock with a menu, as 1.2 was; a passive run (the checks) stays out of both.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(if passive_run() {
                tauri::ActivationPolicy::Accessory
            } else {
                tauri::ActivationPolicy::Regular
            });
            workspace::start(data_folder());
            // On Windows the menu belongs to the workspace window (workspace::show).
            #[cfg(target_os = "macos")]
            {
                app.set_menu(workspace::menu(app.handle())?)?;
                native::keep_shortcut_labels();
            }

            tray::start(app.handle())?;
            #[cfg(target_os = "macos")]
            if !passive_run() {
                let handle = app.handle().clone();
                native::watch_active(move |active| presence::told(&handle, Some(active), None));
                presence::told(app.handle(), Some(native::app_active()), None);
            }

            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                native::watch_power(move || tell_power(&handle));
            }

            if std::env::var_os("ALIGN52_DEBUG").is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                        let inner = handle.clone();
                        let _ = handle.run_on_main_thread(move || command(&inner, line.trim()));
                    }
                });
            }
            // The app's state, there before any window: the core and the link join it once the core has started.
            app.manage(Host {
                core: OnceLock::new(),
                link: OnceLock::new(),
                pages: Mutex::default(),
                question: Mutex::default(),
            });
            let _ = APP.set(app.handle().clone());
            if login::started_at_login() {
                workspace::prepare_background(app.handle())?;
                log(json!({"event": "login-start"}));
            } else {
                workspace::show(app.handle(), None)?;
            }
            // The core may take a while to start (a first start's copy of it, a virus scanner's first look at it): nothing
            // here waits for it, so the event loop runs and the window shows as soon as its page has drawn, or after
            // 3 s. A core that cannot start ends the app as it always has, with why on standard error.
            let handle = app.handle().clone();
            std::thread::spawn(move || match starting.join() {
                Ok(Ok((core, link))) => {
                    log(json!({"event": "ready", "data": core.data}));
                    // The link first: a page connects once the core is there, and finds the link there too.
                    let host = handle.state::<Host>();
                    let _ = host.link.set(link);
                    let _ = host.core.set(core);
                }
                // Why, and then out through the app's own exit, as a quit goes: the window's frame is kept and, on
                // Windows, the icon taken away.
                Ok(Err(e)) if !core::abandoned() => {
                    eprintln!("Align52 failed to start: {e}");
                    handle.exit(101);
                }
                Ok(Err(_)) => {}
                Err(_) => {
                    eprintln!("Align52 failed to start: the core's start panicked");
                    handle.exit(101);
                }
            });
            Ok(())
        })
        .build(context)
        .expect("Align52 failed to start");
    // The status menu stays available after the last workspace closes.
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => drop(workspace::show(app, None)),
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        RunEvent::ExitRequested { .. } => {
            // A core still starting is ended: none starts after the app that asked for it has gone. Here already,
            // and not only at the end, since over SSH (no desktop) the event loop is never seen to end.
            core::abandon();
            workspace::quit();
            log(json!({"event": "quitting"}))
        }
        RunEvent::Exit => {
            core::abandon();
            log(json!({"event": "quit"}))
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_closed_while_its_page_waited_for_the_core_keeps_no_connection() {
        let mut pages = Pages::default();
        let asked = pages.ask("workspace");
        // The same window label can already exist again when this delayed connection arrives.
        assert_eq!(pages.forget("workspace"), None);
        assert_eq!(pages.hold("workspace", asked, 1), Err(1));
        assert_eq!(pages.gone("workspace", asked), None);
        assert_eq!(pages.get_mut("workspace"), None);
    }

    #[test]
    fn only_the_page_that_asked_last_holds_its_windows_connection() {
        let mut pages = Pages::default();
        let first = pages.ask("workspace");
        let reloaded = pages.ask("workspace");
        // The page reloaded while both waited for the core: the first page's connection, made last, is not held.
        assert_eq!(pages.hold("workspace", reloaded, 2), Ok(None));
        assert_eq!(pages.hold("workspace", first, 1), Err(1));
        assert_eq!(pages.get_mut("workspace"), Some(&mut 2));
        // A window made again holds its own, and gives back the one it replaces; the look for the earlier window
        // finding it gone takes nothing from the new one.
        let again = pages.ask("workspace");
        assert_eq!(pages.hold("workspace", again, 3), Ok(Some(2)));
        assert_eq!(pages.gone("workspace", reloaded), None);
        assert_eq!(pages.get_mut("workspace"), Some(&mut 3));
    }

    #[test]
    fn a_passive_run_is_never_given_the_microphone_and_no_run_anything_else() {
        assert!(granted(false, PermissionKind::Microphone), "the person's own run may request the microphone");
        for kind in [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::Geolocation] {
            assert!(!granted(true, kind), "{kind:?} in a passive run");
        }
        for kind in [PermissionKind::Camera, PermissionKind::Geolocation] {
            assert!(!granted(false, kind), "{kind:?}");
        }
    }
}
