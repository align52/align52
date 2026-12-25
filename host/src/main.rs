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
mod page_write;
mod presence;
mod sandbox;
mod speech;
#[rustfmt::skip] // The core owns this shared file and formats it with its rules.
#[path = "../../core/src/move_gate.rs"]
mod move_gate;
mod targets;
mod tray;
mod update;
mod workspace;

use crate::core::{Connection, Core, Link};
use align52_proto::{QuestionId, Role};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;
use tauri::ipc::{Channel, Invoke, InvokeBody, InvokeMessage, InvokeResponseBody};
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
    pages: Mutex<Pages<Arc<PageWriter>>>,
    targets: Arc<targets::Manager>,
    sandboxes: Arc<sandbox::HostSandboxes>,
    local_status: Mutex<tray::Status>,
    /// The question `glance` names, which the waiting-terminal shortcut jumps to.
    question: Mutex<Option<QuestionId>>,
}

// A tagged channel is bound once. The receiver acknowledges every eight
// raw packets, so a busy environment can be at most two batches ahead.
struct WindowFrames {
    frames: Channel<InvokeResponseBody>,
    acknowledgements: std::sync::mpsc::Receiver<(u64, bool)>,
    sent: u64,
    consumed: u64,
}

impl WindowFrames {
    /// Waits until the page has taken enough of what it was sent before.
    fn room(&mut self, tagged: bool) -> bool {
        while tagged && self.sent - self.consumed >= 16 {
            match self.acknowledgements.recv_timeout(std::time::Duration::from_secs(30)) {
                // Invocations can finish out of order. An older cumulative
                // acknowledgement cannot release any more of the window.
                Ok((n, true)) if n <= self.sent => self.consumed = self.consumed.max(n),
                _ => return false,
            }
        }
        true
    }

    fn send(&mut self, tagged: bool, bytes: Vec<u8>) -> bool {
        if !self.room(tagged) {
            return false;
        }
        self.sent += 1;
        self.frames.send(InvokeResponseBody::Raw(bytes)).is_ok()
    }

    /// A terminal's picture, a key's echo: what is small enough goes straight into the page as text. The way for bytes
    /// has the page ask for them again (Tauri's channel, from 1,024 bytes on): a second trip through both processes'
    /// main threads, which took longer than all the rest of a repaint's way from the program to the page.
    fn deliver(&mut self, tagged: bool, bytes: Vec<u8>) -> bool {
        use base64::{prelude::BASE64_STANDARD, Engine};
        if bytes.is_empty() || bytes.len() > 4 * DIRECT {
            return self.send(tagged, bytes);
        }
        bytes.chunks(DIRECT).all(|piece| {
            // Each piece counts: the page acknowledges what it received, and both count the same.
            self.room(tagged) && {
                self.sent += 1;
                self.frames.send(InvokeResponseBody::Json(format!("\"{}\"", BASE64_STANDARD.encode(piece)))).is_ok()
            }
        })
    }
}

/// The most bytes that go into the page as text at once: in base64 with its quotes just below the 8,192 characters from
/// which Tauri has the page fetch text too.
const DIRECT: usize = 6141;
/// The most that is joined into one delivery.
const JOINED: usize = 256 << 10;

/// Reads the core's next frame, and with it every whole frame that has arrived meanwhile: they reach the page together.
fn read_arrived(input: &mut std::io::BufReader<impl std::io::Read>) -> std::io::Result<Vec<u8>> {
    let mut frames = core::read_frame(input)?;
    while frames.len() < JOINED {
        let waiting = input.buffer();
        let Some(size) = waiting.first_chunk::<4>() else { break };
        if waiting.len() - 4 < u32::from_le_bytes(*size) as usize {
            break;
        }
        frames.extend(core::read_frame(input)?);
    }
    Ok(frames)
}

// Linked streams are isolated on authenticated owner connections. Their
// window-side identifiers count down from u32::MAX, separate from the
// ascending IDs on the main connection.
#[derive(Default)]
struct LinkedReads {
    used: u32,
    stopped: bool,
    active: HashMap<u32, Option<page_write::Writes>>,
}

struct PageWriter {
    out: Mutex<WindowFrames>,
    linked: Mutex<LinkedReads>,
    received: Mutex<Option<std::sync::mpsc::SyncSender<(u64, bool)>>>,
    board_subscription: align52_proto::Uuid,
    board_group: Mutex<align52_proto::Uuid>,
    route: Option<(align52_proto::Uuid, u64)>,
    core: Arc<Core>,
    writes: page_write::Writes,
}
impl PageWriter {
    fn deliver(&self, bytes: Vec<u8>) -> bool {
        self.out.lock().unwrap().deliver(self.route.is_some(), bytes)
    }

    fn shutdown(&self) {
        self.writes.close();
        // Disconnect even if all four acknowledgement slots are occupied.
        self.received.lock().unwrap().take();
        let mut linked = self.linked.lock().unwrap();
        linked.stopped = true;
        linked.active.clear(); // Dropping each writer interrupts its owner connection too.
    }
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

    fn forget_window(&mut self, label: &str) -> Vec<T> {
        let prefix = format!("{label}/");
        let keys: Vec<_> =
            self.asked.keys().filter(|k| k.as_str() == label || k.starts_with(&prefix)).cloned().collect();
        keys.iter().filter_map(|k| self.forget(k)).collect()
    }

    fn get_mut(&mut self, label: &str) -> Option<&mut T> {
        self.held.get_mut(label)
    }
}

/// Opens this page's connection; the core's bytes reach the page on `frames` as they arrive, in whole frames, of which
/// a small delivery's text may be parted ([`WindowFrames::deliver`]). An empty message means the connection ended. Made on a thread of its own once the core is
/// there, which at a start may be a while: the page waits for its welcome, and the app does not.
#[tauri::command]
fn bridge_open(
    webview: tauri::Webview,
    frames: Channel<InvokeResponseBody>,
    app: AppHandle,
    target: Option<align52_proto::Uuid>,
    generation: Option<u64>,
    secondary: Option<bool>,
) -> Result<(), String> {
    let label = webview.label().to_owned();
    let primary = app.state::<Host>().targets.target(&label);
    if target.is_some() && !workspace::is_window(&label) {
        return Err("Only a workspace window can subscribe to environments.".into());
    }
    if target.is_some() != generation.is_some() || target.is_some_and(|id| id.is_nil()) && generation != Some(0) {
        return Err("The environment page has an invalid connection address.".into());
    }
    let slot = match (secondary == Some(true), target) {
        (true, Some(id)) if id != primary.unwrap_or_default() => format!("{label}/{id}"),
        (false, Some(id)) if Some(id) == primary => label.clone(),
        (false, None) => label.clone(),
        _ => return Err("The selected environment has changed.".into()),
    };
    if target.is_none() {
        reset_page(&app, &label);
    }
    let (asked, old) = {
        let host = app.state::<Host>();
        let mut pages = host.pages.lock().unwrap();
        (pages.ask(&slot), pages.held.remove(&slot))
    };
    if let Some(old) = old {
        old.shutdown();
    }
    std::thread::spawn(move || {
        let host = app.state::<Host>();
        let core = host.core.wait();
        let destination = target.or(primary).filter(|id| !id.is_nil());
        let opened = destination.map(|id| host.targets.page_for(core, &label, id, generation)).unwrap_or_else(|| {
            core.connect(Role::Page, &format!("align52-app {label}"))
                .map(|(s, b)| (Connection::Local(s), b, target.map(|id| (id, 0))))
        });
        let Ok((stream, first, route)) = opened else {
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
        let Ok((writes, _)) = page_write::Writes::start(stream) else {
            let _ = frames.send(InvokeResponseBody::Raw(Vec::new()));
            return;
        };
        let (received, acknowledgements) = std::sync::mpsc::sync_channel(4);
        let writer = Arc::new(PageWriter {
            linked: Mutex::default(),
            out: Mutex::new(WindowFrames { frames: frames.clone(), acknowledgements, sent: 0, consumed: 0 }),
            received: Mutex::new(Some(received)),
            board_subscription: align52_proto::Uuid::new_v4(),
            board_group: Mutex::new(align52_proto::Uuid::new_v4()),
            route,
            core: core.clone(),
            writes,
        });
        let held = host.pages.lock().unwrap().hold(&slot, asked, writer.clone());
        let replaced = match held {
            Ok(replaced) => replaced,
            // A page that asked since holds the label's connection: this one is no one's.
            Err(superseded) => {
                superseded.shutdown();
                return;
            }
        };
        if let Some(old) = replaced {
            old.shutdown();
        }
        if app.get_webview_window(&label).is_none() {
            host.pages.lock().unwrap().gone(&slot, asked);
            writer.shutdown();
            return;
        }
        let bound = route.is_none_or(|(target, generation)| {
            let tag = json!({"target":target,"generation":generation,"connection":asked});
            frames.send(InvokeResponseBody::Json(tag.to_string())).is_ok()
        });
        if bound && writer.deliver(first) {
            let mut input = std::io::BufReader::with_capacity(64 << 10, &mut reader);
            loop {
                match read_arrived(&mut input) {
                    Ok(frames) => {
                        if !writer.deliver(frames) {
                            break;
                        }
                    }
                    Err(e) => {
                        if e.kind() == std::io::ErrorKind::InvalidData {
                            if let Some((id, generation)) = route {
                                host.targets.invalid_frame(id, generation);
                            }
                        }
                        break;
                    }
                }
            }
        }
        host.pages.lock().unwrap().gone(&slot, asked);
        writer.shutdown();
        let _ = frames.send(InvokeResponseBody::Raw(Vec::new()));
    });
    Ok(())
}

/// A page whose window is gone lets go of its connection, so the core stops holding its streams
/// for it and answers its terminals' questions again while no window is attached (design §9).
fn forget_page(app: &AppHandle, label: &str) {
    live_page::forget(label);
    app.state::<Host>().targets.close_window(app, label);
    reset_page(app, label);
}
fn reset_page(app: &AppHandle, label: &str) {
    let host = app.state::<Host>();
    let mut pages = host.pages.lock().unwrap();
    let streams = pages.forget_window(label);
    drop(pages);
    for stream in streams {
        stream.shutdown();
    }
}

/// A selection changes the webview's primary connection, including when its
/// old transport is already gone and can no longer wake the page reader.
fn switch_page(app: &AppHandle, label: &str) {
    reset_page(app, label);
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.reload();
    }
}

/// Release a batch of deliveries on this connection only. A late
/// acknowledgement from a previous page cannot release the replacement.
#[tauri::command]
fn bridge_received(
    webview: tauri::Webview,
    host: tauri::State<Host>,
    connection: u64,
    sequence: u64,
    valid: bool,
    secondary: Option<align52_proto::Uuid>,
) {
    let pages = host.pages.lock().unwrap();
    let slot = secondary.map(|id| format!("{}/{id}", webview.label()));
    let page = slot.as_deref().unwrap_or(webview.label());
    if pages.asked.get(page) == Some(&connection) {
        if let Some(writer) = pages.held.get(page).filter(|w| w.route.is_some()).cloned() {
            drop(pages);
            if let Some(received) = writer.received.lock().unwrap().as_ref() {
                let _ = received.try_send((sequence, valid));
            }
            if !valid {
                if let Some((id, generation)) = writer.route {
                    host.targets.invalid_frame(id, generation);
                }
                writer.shutdown();
            }
        }
    }
}

// Take ownership of the raw invocation. A command Request only lends its bytes, and
// starting one async command per batch would let the runtime reorder adjacent writes.
fn bridge_send(invoke: Invoke) {
    let Invoke { message, resolver, .. } = invoke;
    let InvokeBody::Raw(bytes) = message.payload() else { return resolver.reject("frames travel as bytes") };
    let writer = match destination(&message) {
        Ok(writer) => writer,
        Err(error) => return resolver.reject(error),
    };
    let page = writer.clone();
    if !writer.writes.send(bytes.len(), move |stream| {
        let Some(stream) = stream else {
            resolver.reject("The environment page is disconnected.");
            return false;
        };
        let result = write_batch(&message, &page, stream);
        let ok = result.is_ok();
        if !ok {
            page.shutdown();
        }
        resolver.respond(result.map_err(Into::into));
        ok
    }) {
        writer.shutdown();
    }
}

fn destination(request: &InvokeMessage) -> Result<Arc<PageWriter>, String> {
    let webview = request.webview_ref();
    let host = webview.state::<Host>();
    let target = request.headers().get("x-align52-target");
    let generation = request.headers().get("x-align52-generation");
    let route = match (target, generation) {
        (None, None) => None,
        (Some(t), Some(g)) => Some((
            t.to_str().ok().and_then(|v| v.parse().ok()).ok_or("invalid target")?,
            g.to_str().ok().and_then(|v| v.parse().ok()).ok_or("invalid generation")?,
        )),
        _ => return Err("incomplete environment address".into()),
    };
    let label = webview.label();
    let mut pages = host.pages.lock().unwrap();
    let slot = if request.headers().contains_key("x-align52-secondary") {
        let (id, _) = route.ok_or("The environment address is missing.")?;
        format!("{label}/{id}")
    } else {
        label.to_owned()
    };
    let writer = pages.get_mut(&slot).cloned().ok_or("The environment page is disconnected.")?;
    drop(pages);
    if route != writer.route {
        return Err("The page connection has changed.".into());
    }
    Ok(writer)
}

fn write_batch(
    request: &InvokeMessage,
    writer: &Arc<PageWriter>,
    stream: &mut Connection,
) -> Result<Vec<Value>, String> {
    let InvokeBody::Raw(bytes) = request.payload() else { unreachable!() };
    let webview = request.webview_ref();
    let host = webview.state::<Host>();
    let mut refused = Vec::new();
    if !workspace::is_window(webview.label()) {
        stream.write_all(bytes).map_err(|e| e.to_string())?;
        return Ok(refused);
    }
    let routed = host.targets.linked_reads(writer, &writer.core, bytes, &mut refused)?;
    let bytes = routed.as_deref().unwrap_or(bytes);
    let marked = host.targets.board_frame(
        writer.route.map(|r| r.0).unwrap_or_default(),
        writer.board_subscription,
        &writer.board_group,
        bytes,
        &mut refused,
    )?;
    stream.write_all(marked.as_deref().unwrap_or(bytes)).map_err(|e| e.to_string())?;
    Ok(refused)
}

/// Native pickers run on the event loop. Remote requests can wait for mux
/// credit or another process, so the webview stays available for sign-in.
#[tauri::command]
async fn bridge_host(webview: tauri::Webview, app: AppHandle, frame: String) -> String {
    let page = webview.label().to_owned();
    let call = serde_json::from_str::<Value>(&frame).unwrap_or_default();
    let name = call["name"].as_str().unwrap_or("");
    if matches!(name, "host.capture_key" | "host.answer_key" | "host.talk_key") {
        return reply_to(&call["id"], keys::call(&app, name, &call["args"]).await);
    }
    if name.starts_with("host.environment")
        || name.starts_with("host.sandbox_")
        || matches!(name, "host.open" | "host.frame")
    {
        return tauri::async_runtime::spawn_blocking(move || host_call(&app, &page, &frame)).await.unwrap_or_default();
    }
    on_main(&app, move |app| Ok(host_call(app, &page, &frame)))
        .await
        .unwrap_or_else(|error| reply_to(&call["id"], Err(error)))
}

async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    run: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (answer, answered) = tokio::sync::oneshot::channel();
    let to = app.clone();
    app.run_on_main_thread(move || drop(answer.send(run(&to)))).map_err(|_| "The app is quitting.")?;
    answered.await.map_err(|_| "The app is quitting.")?
}

/// `page` is the window whose page asks.
fn host_call(app: &AppHandle, page: &str, frame: &str) -> String {
    let call: Value = serde_json::from_str(frame).unwrap_or_default();
    let (id, args) = (call["id"].clone(), &call["args"]);
    let outcome = match call["name"].as_str().unwrap_or_default() {
        name if name.starts_with("host.environment") => app.state::<Host>().targets.call(app, page, name, args),
        name if name.starts_with("host.sandbox_") => {
            return reply_frame(&id, app.state::<Host>().sandboxes.call(app, page, name, args));
        }
        "host.pick" if app.state::<Host>().targets.target(page).is_some() => {
            Err("Choose a folder in the environment.".into())
        }
        "host.open"
            if (args
                .get("environment")
                .and_then(|v| serde_json::from_value::<align52_proto::Uuid>(v.clone()).ok())
                .is_some_and(|id| !id.is_nil())
                || app.state::<Host>().targets.target(page).is_some())
                && align52_proto::web(args["target"].as_str().unwrap_or("")) != align52_proto::Web::Remote =>
        {
            let host = app.state::<Host>();
            host.targets.open(page, args)
        }
        "host.show"
            if page == workspace::PROMPT && args["at"].as_str().is_some_and(|at| at.starts_with("sheet-start:")) =>
        {
            show_target(app, align52_proto::Uuid::nil(), args["at"].as_str().unwrap()).map(|_| Value::Null)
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
        "host.frame" if app.state::<Host>().targets.target(page).is_some() => {
            let host = app.state::<Host>();
            host.core
                .get()
                .ok_or_else(|| STARTING.to_string())
                .and_then(|core| host.targets.preview(core.clone(), page, args))
        }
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

type Selected = (align52_proto::Uuid, QuestionId, Arc<Link>);

/// The waiting question `glance` names, for presence and the waiting-terminal shortcut.
fn selected(host: &Host) -> Option<Selected> {
    if let Some(id) = *host.question.lock().unwrap() {
        Some((align52_proto::Uuid::nil(), id, host.link.get()?.clone()))
    } else {
        host.targets.question()
    }
}
fn asks(app: &AppHandle) -> Option<presence::Asks> {
    let host = app.state::<Host>();
    let (target, id, link) = selected(&host)?;
    let questions = link.questions.lock().unwrap();
    let mut q = questions.get(&id)?.clone();
    if !target.is_nil() {
        q.target = Some(target);
        q.session = q.session.map(|s| format!("{target}/{s}"));
    }
    Some(q)
}

/// What the host's own connection heard besides `glance`: the open questions changed, or a question opened.
fn heard(app: &AppHandle, heard: core::Heard) {
    match heard {
        core::Heard::Questions => {
            presence::question(app, asks(app));
        }
        core::Heard::Status(state) => {
            let host = app.state::<Host>();
            *host.local_status.lock().unwrap() = state.clone();
            tray::update(app, host.targets.status(state));
        }
        core::Heard::Snapshot => app.state::<Host>().targets.restore_boards(app, align52_proto::Uuid::nil()),
        core::Heard::Previews(..) => {}
        // A terminal of this computer's own: no page's answer is ever carried to one (targets/answer.rs).
        core::Heard::Terminals { .. } => {}
    }
}

/// The answer keys are registered only while a question waits, so they take no keys from other
/// apps the rest of the time (keys.rs). On Windows the icon in the notification area follows the counts.
fn glance(app: &AppHandle, g: align52_proto::Glance) {
    let question = g.question;
    let host = app.state::<Host>();
    let before = selected(&host).is_some();
    *host.question.lock().unwrap() = question;
    presence::question(app, asks(app));
    // A review build has none of them (keys.rs `TAKES`): they are the person's own Align52's.
    if before != selected(&host).is_some() {
        keys::asking(app, selected(&host).is_some());
    }
}

fn refresh_questions(app: &AppHandle) {
    let host = app.state::<Host>();
    tray::update(app, host.targets.status(host.local_status.lock().unwrap().clone()));
    presence::question(app, asks(app));
    keys::asking(app, selected(&host).is_some());
}
fn show_target(app: &AppHandle, id: align52_proto::Uuid, at: &str) -> Result<(), String> {
    let host = app.state::<Host>();
    let page_target = if host.targets.is_sandbox(id) { align52_proto::Uuid::nil() } else { id };
    if host.targets.target(workspace::LABEL).unwrap_or_default() != page_target {
        workspace::after_reload(workspace::LABEL, at);
        host.targets.call(app, workspace::LABEL, "host.environment_connect", &json!({"target":page_target}))?;
        return workspace::show(app, None).map_err(|error| error.to_string());
    }
    workspace::show(app, Some(at)).map_err(|error| error.to_string())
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
    let selected = selected(&app.state::<Host>());
    let mut situation = presence::situation();
    situation.question = selected.as_ref().and_then(|(_, id, link)| link.questions.lock().unwrap().get(id).cloned());
    let goes = situation.key(key);
    log(json!({"event": "key", "key": format!("{key:?}"), "goes": format!("{goes:?}")}));
    match goes {
        presence::Goes::NewTask => workspace::capture(app),
        presence::Goes::Question(id) => {
            if let Some((target, _, _)) = selected {
                let _ = show_target(app, target, &format!("question:{id}"));
            }
        }
        presence::Goes::Nothing => {}
    }
}

// Keep the background talk registration until its own release, even after the
// session sheet takes focus or the person cancels with Escape.
static BACKGROUND_KEY: Mutex<Option<Shortcut>> = Mutex::new(None);

pub fn background_held() -> bool {
    BACKGROUND_KEY.lock().unwrap().is_some()
}

#[derive(Debug, PartialEq, Eq)]
enum KeyEdge {
    TalkDown,
    TalkUp,
    Command,
    Ignore,
}

fn key_edge(held: &mut Option<Shortcut>, key: Shortcut, talk: bool, front: bool, state: ShortcutState) -> KeyEdge {
    if state == ShortcutState::Released {
        return if held.take_if(|pressed| *pressed == key).is_some() { KeyEdge::TalkUp } else { KeyEdge::Ignore };
    }
    if !talk {
        return KeyEdge::Command;
    }
    if front || held.is_some() {
        return KeyEdge::Ignore;
    }
    *held = Some(key);
    KeyEdge::TalkDown
}

fn shortcut_event(app: &AppHandle, key: &Shortcut, state: ShortcutState) {
    let talk = keys::background_talk(key);
    let front = presence::status_front();
    let edge = key_edge(&mut BACKGROUND_KEY.lock().unwrap(), *key, talk, front, state);
    match edge {
        KeyEdge::TalkDown => workspace::talk_down(app),
        KeyEdge::TalkUp => {
            workspace::talk_up(app);
            keys::sync_talk(app, presence::status_front());
        }
        KeyEdge::Command => shortcut(app, key),
        KeyEdge::Ignore => {}
    }
}

#[cfg(test)]
mod speech_keys {
    use super::*;
    #[test]
    fn mac_and_windows_separate_session_press_from_speech_and_keep_the_release() {
        for mac in [true, false] {
            let talk = keys::system(&align52_proto::Shortcut::talk(mac)).unwrap();
            let start = keys::system(&align52_proto::Shortcut::capture(mac)).unwrap();
            let waiting =
                keys::system(&align52_proto::Shortcut::answer(mac, align52_proto::AnswerKey::Question)).unwrap();
            let mut held = None;
            use ShortcutState::{Pressed, Released};
            for key in [start, waiting] {
                assert_ne!(key, talk);
                assert_eq!(key_edge(&mut held, key, key == talk, false, Pressed), KeyEdge::Command);
                assert_eq!(key_edge(&mut held, key, key == talk, false, Released), KeyEdge::Ignore);
            }
            assert_eq!(key_edge(&mut held, talk, true, false, Pressed), KeyEdge::TalkDown);
            assert_eq!(key_edge(&mut held, talk, true, true, Pressed), KeyEdge::Ignore);
            assert_eq!(key_edge(&mut held, start, false, true, Released), KeyEdge::Ignore);
            assert_eq!(key_edge(&mut held, talk, true, true, Released), KeyEdge::TalkUp);
            assert!(held.is_none());
            assert_eq!(key_edge(&mut held, talk, true, true, Pressed), KeyEdge::Ignore);
        }
    }
}

fn shortcut(app: &AppHandle, shortcut: &Shortcut) {
    let capture_key = keys::CAPTURE.lock().unwrap().as_ref().and_then(keys::system);
    if capture_key.as_ref() == Some(shortcut) {
        return pressed(app, presence::Key::Capture);
    }
    if keys::question_pressed(shortcut) {
        pressed(app, presence::Key::Answer);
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
        eval(format!(
            "(async()=>{{try{{return await ({expr})}}catch(e){{return 'error: '+e}}}})().then(data=>window.__TAURI_INTERNALS__.invoke('debug_report',{{label:{label:?},data:data??null}}))"
        ))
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
        "capture-down" => pressed(app, presence::Key::Capture),
        "capture-up" => {}
        "talk-down" => workspace::talk_down(app),
        "talk-up" => workspace::talk_up(app),
        "answer" => pressed(app, presence::Key::Answer),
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
        // `hotkey <capture|j>`: a key from any app, as the system tells of it.
        "hotkey" => pressed(
            app,
            match rest {
                "j" => presence::Key::Answer,
                "capture" => presence::Key::Capture,
                _ => return,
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
            report(format!(
                "(()=>{{const t=document.activeElement||document.body;for(const type of ['keydown','keyup']){{const e=new KeyboardEvent(type,{{key:{arg:?},bubbles:true,cancelable:true}});Object.defineProperty(e,'keyCode',{{get:()=>{code}}});t.dispatchEvent(e)}}return t.id||t.className||t.tagName}})()"
            ))
        }
        "click" => report(format!("(()=>{{const e=document.querySelector({arg:?});e?.click();return !!e}})()")),
        "quit" => {
            workspace::quit();
            app.exit(0)
        }
        _ => log(json!({"event": "unknown-command", "line": line})),
    }
}

#[cfg(target_os = "macos")]
fn tell_power(app: &AppHandle) {
    if let Some(host) = app.try_state::<Host>() {
        host.targets.wake();
    }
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
    if let Some(ok) = targets::askpass::helper() {
        std::process::exit(if ok { 0 } else { 1 });
    }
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
    let sandbox_watcher = exe.clone();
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
                    workspace::set_theme(app, prefs.theme);
                    keys::sync_talk(app, presence::status_front());
                    keys::prefer(app, prefs.capture);
                    keys::question_key(app, prefs.question_key);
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
        .invoke_handler({
            let commands: fn(Invoke) -> bool = tauri::generate_handler![
                bridge_open,
                bridge_received,
                bridge_host,
                live_page::page_surface,
                debug_report,
                speech::speech_model,
                speech::speech_listen,
                speech::speech_audio,
                speech::speech_end
            ];
            move |invoke: Invoke| {
                if invoke.message.command() == "bridge_send" {
                    bridge_send(invoke);
                    true
                } else {
                    commands(invoke)
                }
            }
        })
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
                        // Debug RPCs stay in stdin order on this reader, including a stalled write.
                        if let Some(call) = line.trim().strip_prefix("call ") {
                            let (name, args) = call.split_once(' ').unwrap_or((call, "{}"));
                            let name = name.to_owned();
                            if let Some(link) = handle.try_state::<Host>().and_then(|host| host.link.get().cloned()) {
                                link.call(
                                    &name.clone(),
                                    serde_json::from_str(args).unwrap_or_default(),
                                    move |outcome| log(json!({"event": "reply", "name": name, "outcome": outcome})),
                                );
                            } else {
                                log(json!({"event": "reply", "name": name, "refused": STARTING}));
                            }
                        } else {
                            let inner = handle.clone();
                            let _ = handle.run_on_main_thread(move || command(&inner, line.trim()));
                        }
                    }
                });
            }
            // The app's state, there before any window: the core and the link join it once the core has started.
            let sandboxes = Arc::new(sandbox::HostSandboxes::new(data_folder(), sandbox_watcher));
            app.manage(Host {
                core: OnceLock::new(),
                link: OnceLock::new(),
                pages: Mutex::default(),
                targets: Arc::new(targets::Manager::new(data_folder())),
                sandboxes: sandboxes.clone(),
                local_status: Mutex::default(),
                question: Mutex::default(),
            });
            sandboxes.startup_sweep(app.handle());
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
                    host.targets.listen_board(align52_proto::Uuid::nil(), &link);
                    let _ = host.link.set(link);
                    host.targets.restore_boards(&handle, align52_proto::Uuid::nil());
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
        RunEvent::Resumed => {
            if let Some(host) = app.try_state::<Host>() {
                host.targets.wake();
            }
        }
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        RunEvent::ExitRequested { .. } => {
            // A core still starting is ended: none starts after the app that asked for it has gone. Here already,
            // and not only at the end, since over SSH (no desktop) the event loop is never seen to end.
            app.state::<Host>().targets.stop();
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

    /// Two frames that wait are one delivery, a third still on its way is not waited for; and small deliveries go into
    /// the page as text that Tauri does not have it fetch.
    #[test]
    fn frames_that_have_arrived_travel_together_and_small_ones_as_text() {
        use base64::{prelude::BASE64_STANDARD, Engine};
        let frame = |n: usize| {
            let mut out = Vec::new();
            align52_proto::encode_data(align52_proto::StreamId(1), &vec![b'x'; n], &mut out).unwrap();
            out
        };
        let (first, second, third) = (frame(3000), frame(9000), frame(20));
        let wire = [first.clone(), second.clone(), third.clone()[..12].to_vec()].concat();
        let both = read_arrived(&mut std::io::BufReader::with_capacity(64 << 10, wire.as_slice())).unwrap();
        assert_eq!(both, [first, second].concat());

        let (told, heard) = std::sync::mpsc::channel();
        let frames = Channel::new(move |body| {
            told.send(body).unwrap();
            Ok(())
        });
        let (_ack, acknowledgements) = std::sync::mpsc::sync_channel(4);
        let mut out = WindowFrames { frames, acknowledgements, sent: 0, consumed: 0 };
        assert!(out.deliver(true, both.clone()));
        assert!(out.deliver(true, frame(60_000)));
        let mut got = Vec::new();
        for _ in 0..2 {
            let Ok(InvokeResponseBody::Json(text)) = heard.recv() else { panic!("not text") };
            assert!(text.len() < 8192);
            got.extend(BASE64_STANDARD.decode(text.trim_matches('"')).unwrap());
        }
        assert_eq!(got, both);
        assert!(matches!(heard.recv(), Ok(InvokeResponseBody::Raw(bytes)) if bytes == frame(60_000)));
        assert_eq!(out.sent, 3);
    }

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
    fn closing_a_window_retires_each_page_link_and_pending_open_for_that_window() {
        let mut pages = Pages::default();
        for (i, slot) in ["work", "work/dev", "work2/dev"].iter().enumerate() {
            let asked = pages.ask(slot);
            assert_eq!(pages.hold(slot, asked, i), Ok(None));
        }
        let pending = pages.ask("work/other");
        let mut closed = pages.forget_window("work");
        closed.sort();
        assert_eq!(closed, vec![0, 1]);
        assert_eq!(pages.hold("work/other", pending, 3), Err(3));
        assert_eq!(pages.get_mut("work2/dev"), Some(&mut 2));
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
