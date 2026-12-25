//! One bootstrap child and one authenticated host subscription per active route.
mod answer;
pub mod askpass;
mod boards;
mod discovery;
mod keys;
mod launch;
mod life;
pub mod mux;
mod pages;
mod preview;
pub(crate) mod preview_proxy;
mod rollout;
mod setup;
mod store;
mod stream;
use crate::{
    core::{self, Connection, Core, Link},
    Host,
};
use align52_proto::{
    target::{Hop, Target},
    Control, Decoder, Frame, Identity, Outcome, PreviewId, QuestionId, Role, Uuid, VERSION,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager as _};

struct Prompt {
    event: Value,
    owner: String,
    id: Uuid,
    reply: mpsc::SyncSender<Option<String>>,
}
#[derive(Default)]
struct FolderRequests {
    pending: bool,
    next: Option<Instant>,
}

impl FolderRequests {
    fn begin(&mut self, now: Instant) -> bool {
        if self.pending || self.next.is_some_and(|next| now < next) {
            return false;
        }
        self.pending = true;
        true
    }

    fn finish(&mut self, now: Instant) {
        self.pending = false;
        self.next = Some(now + Duration::from_secs(5));
    }
}

struct Active {
    attempt: Uuid,
    generation: u64,
    requested: HashSet<String>,
    life: Arc<rollout::Lifetime>,
    wake: mpsc::SyncSender<()>,
    prompt: Option<Prompt>,
    mux: Option<Arc<mux::Mux>>,
    link: Option<Arc<Link>>,
    grants: keys::Grants,
    folders: FolderRequests,
    start_calls: Vec<String>,
    can_create_folder: bool,
    bound: bool,
    snapshot: bool,
    online: bool,
    sleeping: bool,
    invalid_frame: bool,
    connected_once: bool,
    /// The person asked for this connection in Settings and it has not succeeded or failed yet: a window, a row or a
    /// page that asks for this environment meanwhile joins it, also after a removal with no known outcome
    /// (`life::may_join`).
    asked: bool,
    question: Option<QuestionId>,
    status: crate::tray::Status,
    previews: HashMap<PreviewId, String>,
    tunnels: HashMap<(String, PreviewId), preview::Tunnel>,
    /// The answer of a sign-in whose page opened from here, carried back while it is due (answer.rs).
    answers: answer::Answers,
    /// The build of the core that serves this connection, as its welcome said, and whether this app asked that
    /// older core to end once its sessions have ended (life.rs).
    core_build: Option<String>,
    retiring: bool,
}
impl Active {
    fn new(attempt: Uuid, generation: u64, page: &str, wake: mpsc::SyncSender<()>) -> Self {
        Self {
            attempt,
            generation,
            requested: HashSet::from([page.to_owned()]),
            life: Default::default(),
            wake,
            grants: Default::default(),
            folders: Default::default(),
            prompt: None,
            mux: None,
            link: None,
            start_calls: Vec::new(),
            can_create_folder: false,
            bound: false,
            snapshot: false,
            online: false,
            sleeping: false,
            invalid_frame: false,
            connected_once: false,
            asked: false,
            status: Default::default(),
            question: None,
            previews: Default::default(),
            tunnels: Default::default(),
            answers: Default::default(),
            core_build: None,
            retiring: false,
        }
    }
    /// A page the terminal `terminal` here asked for opened in the browser on this computer: what carrying its
    /// sign-in's answer back needs, taken under the Manager's lock. The carry starts once that lock is let go
    /// (answer.rs), a newer page of the same terminal takes the place of an older one, and it ends with that terminal
    /// ([`Self::hear`]).
    /// Nothing when not connected.
    fn page_opener(&self, target: Uuid, terminal: Uuid) -> Option<answer::Opener> {
        self.mux.as_ref().map(|mux| self.answers.opener(mux.clone(), target, terminal))
    }
    /// What this connection's own subscription to the environment's core heard (`core::Link::read`), under the
    /// Manager's lock. It waits for nothing and costs the same whatever the far end sent: what the end of terminals
    /// asks of the carries is handed back, to be done once that lock is let go ([`answer::Ending::run`]).
    fn hear(&mut self, heard: core::Heard) -> Option<answer::Ending> {
        match heard {
            core::Heard::Snapshot => self.snapshot = true,
            core::Heard::Status(status) => self.status = status,
            core::Heard::Questions => {}
            core::Heard::Previews(put, del) => {
                for id in del {
                    self.previews.remove(&id);
                    self.tunnels.retain(|(_, p), _| *p != id);
                }
                for (id, address) in put {
                    if self.previews.insert(id, address.clone()).is_some_and(|old| old != address) {
                        self.tunnels.retain(|(_, p), _| *p != id);
                    }
                }
            }
            // A terminal there ended, by itself or by the person's Stop: the answer of a page it asked for is not
            // carried any longer, and the port on this computer is free again.
            core::Heard::Terminals { ended, running } => return Some(self.answers.ending(ended, running)),
        }
        None
    }
    fn detach(&mut self, page: &str, app: &AppHandle) {
        self.requested.remove(page);
        self.tunnels.retain(|(owner, _), _| owner != page);
        if let Some(p) = self.prompt.as_mut().filter(|p| p.owner == page) {
            if let Some(owner) = self.requested.iter().min() {
                p.owner = owner.clone();
                p.id = Uuid::new_v4();
                p.event["prompt"] = json!(p.id);
                let _ = app.emit_to(owner.as_str(), "environment_prompt", &p.event);
            } else {
                self.prompt.take();
            }
        }
    }
    fn stop(&mut self) {
        self.life.cancel();
        if let Some(mux) = self.mux.take() {
            mux.stop();
        }
        self.prompt.take();
        self.grants = Default::default();
        if self.folders.pending {
            self.folders.finish(Instant::now());
        }
        self.tunnels.clear();
        self.previews.clear();
        self.answers.clear();
        self.link.take();
        self.bound = false;
        self.snapshot = false;
        self.online = false;
        self.question = None;
        self.status = Default::default();
        self.core_build = None;
        self.retiring = false;
    }
}
struct SandboxTarget {
    source: Option<align52_proto::ProjectId>,
    parent: Uuid,
    project_id: align52_proto::ProjectId,
    agent: Option<String>,
    target: Target,
    image: String,
    network: align52_proto::SandboxNetwork,
    /// This run of Align52 started it (`sandbox.rs`); `false` for a sandbox found running at the start, whose start
    /// an earlier run made.
    started_here: bool,
}
struct State {
    saved: Result<store::Store, String>,
    sandboxes: BTreeMap<Uuid, SandboxTarget>,
    active: BTreeMap<Uuid, Active>,
    pages: HashMap<String, Uuid>,
    selected: HashMap<String, Uuid>,
    generation: u64,
    /// Environments whose removal of Align52 the person confirmed and that are not forgotten yet: nothing connects
    /// to them (`life::may_connect`).
    removing: HashSet<Uuid>,
}
pub struct Manager {
    boards: Mutex<boards::Hub>,
    board_edit: Mutex<()>,
    local_board: std::sync::OnceLock<std::sync::Weak<Link>>,
    data: PathBuf,
    inner: Mutex<State>,
    /// Pages programs on environments ask for: the switch, the session in front, and what waits (pages.rs).
    opener: Mutex<pages::Opener>,
}
fn arg(v: &Value, name: &str) -> Result<Uuid, String> {
    serde_json::from_value(v[name].clone()).map_err(|_| format!("The {name} identity is invalid."))
}
fn state(t: &Target, a: Option<&Active>) -> Value {
    let mut v = json!(t);
    v["state"] = json!(match a {
        Some(a) if a.online => "online",
        Some(a) if !a.sleeping => "connecting",
        _ => "offline",
    });
    v["activity"] = json!(match a {
        Some(a) if a.online => "connected",
        Some(a) if a.sleeping => "asleep",
        Some(a) if a.prompt.is_some() => "signing_in",
        Some(_) => "connecting",
        None => "offline",
    });
    if let Some(a) = a {
        v["generation"] = json!(a.generation);
        v["attempt"] = json!(a.attempt);
    }
    v["offline"] = json!(v["state"] != "online");
    if let Some(mux) = a.filter(|a| a.online).and_then(|a| a.mux.as_ref()) {
        let mut machine = json!({});
        for field in ["build", "os", "arch", "home", "data", "capabilities"] {
            machine[field] = mux.machine[field].clone();
        }
        v["machine"] = machine;
    }
    // The core that serves the environment, which may be older than the build just installed there.
    if let Some(build) = a.filter(|a| a.online).and_then(|a| a.core_build.as_ref()) {
        v["core"] = json!({"build": build, "retiring": a.is_some_and(|a| a.retiring)});
    }
    v
}
pub type PageConnection = (Connection, Vec<u8>, Option<(Uuid, u64)>);
impl Manager {
    pub fn new(data: PathBuf) -> Self {
        let boards = boards::Hub::load(&data);
        let saved = store::Store::load(&data);
        let sandboxes = boards.sandboxes(&saved);
        Self {
            boards: Mutex::new(boards),
            board_edit: Mutex::new(()),
            local_board: Default::default(),
            inner: Mutex::new(State {
                saved,
                sandboxes,
                active: Default::default(),
                pages: Default::default(),
                selected: Default::default(),
                generation: 0,
                removing: Default::default(),
            }),
            opener: Mutex::new(pages::Opener::load(&data)),
            data,
        }
    }
    pub fn register_sandbox(
        &self,
        project_id: align52_proto::ProjectId,
        target: Target,
        image: String,
        network: align52_proto::SandboxNetwork,
        agent: Option<String>,
        started_here: bool,
    ) {
        self.inner.lock().unwrap().sandboxes.insert(
            target.id,
            SandboxTarget {
                source: Some(project_id),
                parent: Uuid::nil(),
                project_id,
                target,
                image,
                network,
                agent,
                started_here,
            },
        );
    }
    pub fn is_sandbox(&self, id: Uuid) -> bool {
        self.inner.lock().unwrap().sandboxes.contains_key(&id)
    }
    /// Removes a sandbox from target routing and stops its active mux without reloading
    /// attached windows yet, so container teardown and worktree survey finish before reload.
    pub fn detach_sandbox(&self, id: Uuid) -> (bool, Vec<String>) {
        let mut s = self.inner.lock().unwrap();
        let removed = s.sandboxes.remove(&id);
        if let Some(mut a) = s.active.remove(&id) {
            a.stop();
        }
        let labels = s.pages.iter().filter(|(_, t)| **t == id).map(|(p, _)| p.clone()).collect::<Vec<_>>();
        s.pages.retain(|_, t| *t != id);
        s.selected.retain(|_, t| *t != id);
        drop(s);
        if removed.as_ref().is_some_and(|sb| sb.parent.is_nil()) {
            if let Err(why) = self.forget_local_sandbox(id) {
                eprintln!("align52-app: closing sandbox place: {why}");
            }
        }
        (removed.is_some(), labels)
    }
    pub fn finish_sandbox_detach(&self, app: &AppHandle, existed: bool, labels: Vec<String>) {
        if existed || !labels.is_empty() {
            for page in labels {
                crate::switch_page(app, &page);
            }
            refresh(app);
        }
    }
    pub fn unregister_sandbox(&self, app: &AppHandle, id: Uuid) {
        let (existed, labels) = self.detach_sandbox(id);
        self.finish_sandbox_detach(app, existed, labels);
    }
    pub fn emit_environments(&self, app: &AppHandle) -> Result<(), String> {
        let list = self.list_for_window(app)?;
        for label in app.webview_windows().keys().filter(|label| crate::workspace::is_window(label)) {
            let _ = app.emit_to(label.as_str(), "environments_changed", &list);
        }
        Ok(())
    }
    fn list(&self) -> Result<Value, String> {
        let s = self.inner.lock().unwrap();
        let saved = s.saved.as_ref().map_err(Clone::clone)?;
        let mut rows: Vec<Value> = saved
            .environments
            .iter()
            .map(|t| {
                let mut row = state(t, s.active.get(&t.id));
                if s.removing.contains(&t.id) {
                    row["removal"] = json!("removing");
                } else if saved.unsure(t.id) {
                    row["removal"] = json!("unknown");
                }
                row
            })
            .collect();
        for sb in s.sandboxes.values() {
            let mut v = state(&sb.target, s.active.get(&sb.target.id));
            v["sandbox"] = json!(true);
            v["sandbox_machine"] = json!(sb.parent);
            v["sandbox_project_id"] = json!(sb.project_id);
            if let Some(source) = sb.source {
                v["sandbox_source"] = json!(source);
            }
            v["sandbox_image"] = json!(sb.image);
            v["sandbox_network"] = json!(sb.network);
            rows.push(v);
        }
        Ok(json!({"environments":rows}))
    }
    pub fn target(&self, page: &str) -> Option<Uuid> {
        crate::workspace::window_target(page).or_else(|| self.inner.lock().unwrap().pages.get(page).copied())
    }
    pub fn online(&self, id: Uuid) -> bool {
        self.inner.lock().unwrap().active.get(&id).is_some_and(|a| a.online)
    }
    pub fn close_window(&self, app: &AppHandle, page: &str) {
        self.forget_front(page);
        let mut s = self.inner.lock().unwrap();
        s.pages.remove(page);
        s.selected.remove(page);
        for a in s.active.values_mut() {
            a.detach(page, app);
        }
        s.active.retain(|_, a| {
            if !a.online && a.requested.is_empty() {
                a.stop();
                false
            } else {
                true
            }
        });
    }
    pub fn stop(&self) {
        let mut s = self.inner.lock().unwrap();
        for a in s.active.values_mut() {
            a.stop();
        }
        s.active.clear();
    }
    pub fn invalid_frame(&self, id: Uuid, generation: u64) {
        let life = self.inner.lock().unwrap().active.get_mut(&id).filter(|a| a.generation == generation).map(|a| {
            a.invalid_frame = true;
            a.life.clone()
        });
        if let Some(life) = life {
            life.cancel();
        }
    }
    pub fn wake(&self) {
        for a in self.inner.lock().unwrap().active.values().filter(|a| a.sleeping) {
            let _ = a.wake.try_send(());
        }
    }
    fn attempt<T>(&self, id: Uuid, attempt: Uuid, f: impl FnOnce(&mut Active) -> T) -> Option<T> {
        self.inner.lock().unwrap().active.get_mut(&id).filter(|a| a.attempt == attempt).map(f)
    }
    fn emit(app: &AppHandle, name: &str, mut value: Value, id: Uuid, attempt: Uuid, generation: u64) {
        value["target"] = json!(id);
        value["attempt"] = json!(attempt);
        value["generation"] = json!(generation);
        // Only the trusted workspace webviews receive target events.
        for label in app.webview_windows().keys().filter(|l| crate::workspace::is_window(l)) {
            let _ = app.emit_to(label.as_str(), name, &value);
        }
    }
    fn prompt(
        &self,
        app: &AppHandle,
        id: Uuid,
        attempt: Uuid,
        generation: u64,
        kind: &str,
        label: String,
    ) -> Option<String> {
        let (reply, rx) = mpsc::sync_channel(1);
        let owner=self.attempt(id,attempt,|a|{
            let owner=a.requested.iter().min()?.clone();
            let prompt=Uuid::new_v4();
            let event=json!({"target":id,"attempt":attempt,"generation":generation,"prompt":prompt,"kind":kind,"label":label});
            a.prompt=Some(Prompt{owner:owner.clone(),id:prompt,reply,event:event.clone()});
            Some((owner,event))
        })??;
        let _ = app.emit_to(owner.0.as_str(), "environment_prompt", owner.1);
        let answer = rx.recv_timeout(Duration::from_secs(120)).ok().flatten();
        self.attempt(id, attempt, |a| {
            a.prompt.take();
            if answer.is_none() {
                a.life.cancel();
            }
        });
        answer
    }
    /// `asked`: the person asked for this connection in Settings, which alone reaches an environment whose removal
    /// has no known outcome.
    fn connect(
        self: &Arc<Self>,
        app: &AppHandle,
        page: &str,
        id: Uuid,
        select: bool,
        asked: bool,
    ) -> Result<Value, String> {
        if id.is_nil() {
            let mut s = self.inner.lock().unwrap();
            s.pages.remove(page);
            s.selected.remove(page);
            drop(s);
            crate::switch_page(app, page);
            return Ok(json!({"attempt":Uuid::new_v4()}));
        }
        let mut s = self.inner.lock().unwrap();
        let unsure = s.saved.as_ref().is_ok_and(|saved| saved.unsure(id));
        // The mark that a removal's outcome is not known stays until this connection has succeeded (`ready`); a
        // request while the person's own connection is being made joins it.
        let joins = s.active.get(&id).is_some_and(|a| a.asked);
        life::may_join(s.removing.contains(&id), unsure, asked, joins)?;
        let is_sandbox = s.sandboxes.contains_key(&id);
        let select = select && !is_sandbox;
        let hops = if let Some(sb) = s.sandboxes.get(&id) {
            sb.target.hops.clone()
        } else {
            s.saved
                .as_ref()
                .map_err(Clone::clone)?
                .environments
                .iter()
                .find(|t| t.id == id)
                .ok_or("Choose a saved environment.")?
                .hops
                .clone()
        };
        if select {
            s.selected.insert(page.into(), id);
        }
        // Cancel only an unfinished first connection superseded by this selection.
        for (target, a) in &mut s.active {
            if select && *target != id && !a.connected_once {
                a.detach(page, app);
            }
        }
        s.active.retain(|_, a| {
            if !a.online && a.requested.is_empty() {
                a.stop();
                false
            } else {
                true
            }
        });
        if let Some(a) = s.active.get_mut(&id) {
            a.requested.insert(page.into());
            a.asked |= asked && !a.online;
            let attempt = a.attempt;
            if a.sleeping {
                let _ = a.wake.try_send(());
            }
            if select && a.online && s.pages.insert(page.into(), id) != Some(id) {
                drop(s);
                crate::switch_page(app, page);
            }
            return Ok(json!({"attempt":attempt}));
        }
        s.generation += 1;
        let generation = s.generation;
        let attempt = Uuid::new_v4();
        let (wake, retry) = mpsc::sync_channel(1);
        let mut active = Active::new(attempt, generation, page, wake);
        active.asked = asked;
        s.active.insert(id, active);
        let (me, app) = (self.clone(), app.clone());
        std::thread::spawn(move || me.run(app, id, hops, attempt, retry));
        Ok(json!({"attempt":attempt}))
    }
    fn run(self: Arc<Self>, app: AppHandle, id: Uuid, hops: Vec<Hop>, mut attempt: Uuid, retry: mpsc::Receiver<()>) {
        let mut delay = 1;
        let mut connected = false;
        loop {
            let Some((generation, life)) = self.attempt(id, attempt, |a| (a.generation, a.life.clone())) else {
                return;
            };
            let (done, timer) = mpsc::channel::<()>();
            let cancel = life.clone();
            std::thread::spawn(move || {
                if matches!(timer.recv_timeout(Duration::from_secs(180)), Err(mpsc::RecvTimeoutError::Timeout)) {
                    cancel.cancel();
                }
            });
            let result = self.session(&app, id, attempt, generation, &hops, life, done);
            if app.state::<Host>().sandboxes.disk_stop(&app, id) {
                return;
            }
            let mut s = self.inner.lock().unwrap();
            let Some(a) = s.active.get_mut(&id).filter(|a| a.attempt == attempt) else { return };
            if a.online {
                connected = true;
                delay = 1;
            }
            let invalid = a.invalid_frame || result.as_ref().is_err_and(|e| e == "invalid_frame");
            a.stop();
            // Whatever the person asked for has succeeded or failed: what comes next joins nothing.
            a.asked = false;
            if connected {
                a.sleeping = true;
                Self::emit(
                    &app,
                    "environment_lost",
                    json!({"code":if invalid { "invalid_frame" } else { "disconnected" }}),
                    id,
                    attempt,
                    generation,
                );
            } else {
                s.active.remove(&id);
            }
            if let Err(why) = result {
                Self::emit(&app, "environment_progress", json!({"phase":"failed","code":why}), id, attempt, generation);
            }
            if !connected {
                drop(s);
                refresh(&app);
                return;
            }
            s.generation += 1;
            let generation = s.generation;
            let a = s.active.get_mut(&id).unwrap();
            attempt = Uuid::new_v4();
            a.attempt = attempt;
            a.generation = generation;
            a.invalid_frame = false;
            a.life = Default::default();
            drop(s);
            refresh(&app);
            if matches!(retry.recv_timeout(Duration::from_secs(delay)), Err(mpsc::RecvTimeoutError::Disconnected)) {
                return;
            }
            delay = backoff(delay);
            // Not again by itself while Align52 is being removed from it, or after a removal with no known outcome.
            if self.stops_reconnecting(&app, id, attempt) {
                return;
            }
            if self.attempt(id, attempt, |a| a.sleeping = false).is_none() {
                return;
            }
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn session(
        self: &Arc<Self>,
        app: &AppHandle,
        id: Uuid,
        attempt: Uuid,
        generation: u64,
        hops: &[Hop],
        life: Arc<rollout::Lifetime>,
        done: mpsc::Sender<()>,
    ) -> Result<(), String> {
        let host = app.state::<Host>();
        let core = host.core.get().ok_or("The local core is still starting.")?.clone();
        let dir =
            app.path().resource_dir().map_err(|_| "The app’s Linux core folder is unavailable.")?.join("remote-linux");
        let exe = std::env::current_exe().map_err(|_| "The sign-in helper is unavailable.")?;
        let (me, handle) = (self.clone(), app.clone());
        let start = rollout::Start {
            dir: &dir,
            data: &self.data,
            build: &core.build,
            hops,
            helper: &exe,
            #[cfg(test)]
            ssh_config: None,
        };
        let progress = |phase: &str, sent: u64, total: u64, arch: Option<&str>| {
            if self.attempt(id, attempt, |_| ()).is_some() {
                Self::emit(
                    app,
                    "environment_progress",
                    progress_payload(phase, sent, total, arch),
                    id,
                    attempt,
                    generation,
                );
            }
        };
        let started = start
            .run(life.clone(), progress, move |kind, label| me.prompt(&handle, id, attempt, generation, kind, label))?;
        let mux = started.mux;
        let mut input = started.input;
        self.attempt(id, attempt, |a| a.mux = Some(mux.clone())).ok_or("The connection was cancelled.")?;
        let (me, handle, reader) = (self.clone(), app.clone(), mux.clone());
        let transport = life.clone();
        let pump = std::thread::spawn(move || {
            while let Ok(Some(frame)) = align52_proto::mux::Frame::read(&mut input) {
                if reader
                    .accept(frame, |message| match message {
                        align52_proto::mux::Message::KeyRequest { id: request, grant, usage, input } => {
                            me.key(&handle, id, attempt, &reader, request, grant, usage, input)
                        }
                        align52_proto::mux::Message::OpenFolder { id: request, path } => {
                            me.open_folder(&handle, id, attempt, &reader, request, path)
                        }
                        align52_proto::mux::Message::OpenPage { id: request, terminal, address, program } => {
                            me.open_page(&handle, id, attempt, generation, &reader, request, terminal, address, program)
                        }
                        _ => Err(io::Error::other("The reverse request is unavailable.")),
                    })
                    .is_err()
                {
                    break;
                }
            }
            transport.cancel();
            reader.stop();
        });
        let result = (|| {
            let (mut channel, link, offered, serving) = host_channel(&core, id, &mux)?;
            self.listen_board(id, &link);
            // Design §3, as for this computer's core: only a strictly newer app asks an older core to end once idle.
            let retiring = life::retires(&core.build, &serving);
            if retiring {
                life::retire_when_idle(&link);
            }
            self.attempt(id, attempt, |a| {
                a.core_build = Some(serving);
                a.retiring = retiring;
                a.link = Some(link.clone());
                a.can_create_folder = offered.iter().any(|name| name == "fs.mkdir");
                a.start_calls = offered
                    .iter()
                    .filter(|n| matches!(n.as_str(), "remote.capture" | "remote.terminal" | "remote.agent_capture"))
                    .cloned()
                    .collect();
            })
            .ok_or("The connection was cancelled.")?;
            let (me, handle) = (self.clone(), app.clone());
            if offered.iter().any(|name| name == "remote.bind")
                && (mux.supports("key_use") || mux.supports("open_folder"))
            {
                let link_id =
                    arg(&mux.machine, "link").map_err(|_| "The environment credential broker has no link identity.")?;
                let me = self.clone();
                link.call("remote.bind", json!({"link":link_id}), move |r| {
                    me.attempt(id, attempt, |a| a.bound = matches!(r, Outcome::Ok(_)));
                });
            }
            let sandbox = self.inner.lock().unwrap().sandboxes.contains_key(&id);
            let prepare_link = link.clone();
            let cancel = life.clone();
            let (setup_failed, failure) = mpsc::channel();
            let ready = move |outcome| {
                if !matches!(outcome, Outcome::Ok(_)) {
                    return;
                }
                let labels = {
                    let mut s = me.inner.lock().unwrap();
                    let Some(a) = s.active.get_mut(&id).filter(|a| a.attempt == attempt) else { return };
                    if !a.snapshot {
                        return;
                    }
                    a.online = true;
                    a.connected_once = true;
                    a.asked = false;
                    // Connected, as the person asked: a removal's unknown outcome no longer stands in its way, and
                    // it connects by itself again (`life::still_unsure`).
                    let unsure = s.saved.as_ref().is_ok_and(|saved| saved.unsure(id));
                    if unsure && !life::still_unsure(unsure, true) {
                        if let Ok(saved) = s.saved.as_mut() {
                            let _ = saved.set_unsure(&me.data, id, false);
                        }
                    }
                    let labels = s
                        .selected
                        .iter()
                        .filter(|(_, target)| **target == id)
                        .filter(|(label, _)| s.pages.get(*label) != Some(&id))
                        .map(|(label, _)| label.clone())
                        .collect::<Vec<_>>();
                    for label in &labels {
                        s.pages.insert(label.clone(), id);
                    }
                    labels
                };
                me.restore_boards(&handle, id);
                let _ = done.send(());
                Self::emit(&handle, "environment_progress", json!({"phase":"ready"}), id, attempt, generation);
                Self::emit(&handle, "environment_back", json!({}), id, attempt, generation);
                for label in labels {
                    crate::switch_page(&handle, &label);
                }
                let owner = handle.clone();
                let _ = handle.run_on_main_thread(move || crate::workspace::restore_next(&owner));
                refresh(&handle);
            };
            if sandbox {
                let sandbox_project = self.sandbox_folder(id);
                let manager = self.clone();
                // A page may start the agent as soon as its first snapshot arrives.
                // Finish configuring the disposable core before issuing that subscription.
                std::thread::spawn(move || {
                    let prepare = || -> Result<(), String> {
                        rpc(&prepare_link, "put", json!({"c":"prefs","id":"agent_full_permissions","patch":true}))?;
                        let id = rpc(
                            &prepare_link,
                            "project.add",
                            json!({"id":sandbox_project.unwrap_or_else(align52_proto::ProjectId::mint),"folder":"/work"}),
                        )?;
                        let project: align52_proto::ProjectId = serde_json::from_value(id)
                            .map_err(|_| "The sandbox could not open its working folder.".to_owned())?;
                        rpc(&prepare_link, "put", json!({"c":"projects","id":project,"patch":{"isolate":"never"}}))?;
                        Ok(())
                    };
                    if prepare().is_ok() {
                        manager.prime_boards(id, &prepare_link);
                        prepare_link.remote_subscribe(ready);
                    } else {
                        let _ = setup_failed.send(());
                        cancel.cancel();
                    }
                });
            } else {
                self.prime_boards(id, &link);
                link.remote_subscribe(ready);
            }
            let read = link.read(
                &mut channel,
                &mut Decoder::new(),
                &|g| {
                    self.attempt(id, attempt, |a| a.question = g.question);
                    refresh(app);
                },
                &|_| {},
                &|heard| {
                    let tray_changed = matches!(heard, core::Heard::Status(_) | core::Heard::Questions);
                    if let Some(ending) = self.attempt(id, attempt, |a| a.hear(heard)).flatten() {
                        ending.run();
                    }
                    if tray_changed {
                        refresh(app);
                    }
                },
            );
            link.disconnected();
            if failure.try_recv().is_ok() {
                return Err("The sandbox could not configure its working folder and permissions.".into());
            }
            read?;
            Err("The connection to the environment core ended.".into())
        })();
        life.cancel();
        mux.stop();
        let _ = pump.join();
        result
    }
    pub fn page_for(&self, core: &Core, window: &str, id: Uuid, expected: Option<u64>) -> io::Result<PageConnection> {
        let (mux, generation) = {
            let mut s = self.inner.lock().unwrap();
            let a = s
                .active
                .get_mut(&id)
                .filter(|a| a.online && expected.is_none_or(|g| g == a.generation))
                .ok_or_else(|| io::Error::other("The environment page is disconnected."))?;
            a.requested.insert(window.to_owned());
            (a.mux.as_ref().unwrap().clone(), a.generation)
        };
        let (channel, first, _) = authenticated(core, id, &mux, Role::Page)?;
        Ok((Connection::Remote(channel), first, Some((id, generation))))
    }
    fn live(&self, id: Uuid) -> Result<Arc<mux::Mux>, String> {
        self.inner
            .lock()
            .unwrap()
            .active
            .get(&id)
            .filter(|a| a.online)
            .and_then(|a| a.mux.clone())
            .ok_or("The environment is offline.".into())
    }
    fn list_for_window(&self, app: &AppHandle) -> Result<Value, String> {
        let mut rows = self.list()?;
        if let Some(link) = app.state::<Host>().link.get() {
            let providers = [align52_proto::mux::KeyUse::SpeechTranscription]
                .into_iter()
                .filter(|usage| link.provider(usage).is_some())
                .collect::<Vec<_>>();
            for env in rows["environments"].as_array_mut().into_iter().flatten() {
                env["providers"] = json!(providers);
            }
        }
        Ok(rows)
    }
    pub fn call(self: &Arc<Self>, app: &AppHandle, page: &str, name: &str, args: &Value) -> Result<Value, String> {
        if !crate::workspace::is_window(page) {
            return Err("Only a workspace window can manage environments.".into());
        }
        match name {
            "host.environment_pages"
            | "host.environment_pages_set"
            | "host.environment_front"
            | "host.environment_page_open"
            | "host.environment_signin_code" => self.pages_call(app, page, name, args),
            "host.environment_projects" => self.project_membership(),
            "host.environment_place_sandbox" => self.place_sandbox(app, page, args),
            "host.environment_place_add" => self.add_place(app, args),
            "host.environment_place_remove" => self.remove_place(app, args),
            "host.environment_shared" => self.shared_settings(app, args),
            "host.environment_board_pending" => self.board_pending(args),
            "host.environment_board_sessions" => self.board_sessions(args),
            "host.environment_board_transfer" => self.transfer_board(app, args),
            "host.environment_project_boards" => self.project_boards(),
            "host.environment_sessions" => self.environment_sessions(args),
            "host.environment_session_stop" => self.environment_session_stop(args),
            "host.environment_removal" => self.environment_removal(args),
            // Align52 taken off an environment, then the environment forgotten here: kept in the list, the next
            // connection would set it up again. What was removed is answered even if forgetting it failed.
            "host.environment_remove_align52" => {
                let result = self.environment_remove_align52(app, args);
                if !matches!(result, Ok(Some(_))) {
                    let _ = self.emit_environments(app);
                }
                let Some(removal) = result? else {
                    return Ok(json!({"unknown": true}));
                };
                let forget = self.call(app, page, "host.environment_remove", &json!({"target": args["target"]}));
                self.removal_ended(arg(args, "target")?, forget.is_ok());
                if forget.is_err() {
                    let _ = self.emit_environments(app);
                }
                Ok(json!({"removal": removal, "forgotten": forget.is_ok(), "why": forget.err()}))
            }
            "host.environment_commands" | "host.environment_command_set" => {
                let id = arg(args, "target")?;
                let mut s = self.inner.lock().unwrap();
                let store = s.saved.as_mut().map_err(|e| e.clone())?;
                if name.ends_with("_set") {
                    store.set_command(
                        &self.data,
                        id,
                        args["agent"].as_str().ok_or("Choose an agent.")?,
                        args["command"].as_str().ok_or("Enter a start command.")?,
                    )?;
                }
                Ok(json!({"commands":store.masked_commands(id)?}))
            }
            // Whether an agent missing on an environment is set up there, and with
            // which command: answered from this computer's files and this build's table.
            "host.environment_agent_setup" => {
                let id = arg(args, "target")?;
                let agent = args["agent"].as_str().ok_or("Choose an agent.")?;
                let s = self.inner.lock().unwrap();
                let store = s.saved.as_ref().map_err(|e| e.clone())?;
                let saved = store.environments.iter().find(|t| t.id == id);
                Ok(setup::offer(saved.map(|t| t.hops.as_slice()), false, agent))
            }
            "host.environments_list" => self.list_for_window(app),
            "host.environment_wake" => {
                self.wake();
                Ok(json!({}))
            }
            "host.environment_add" => {
                let name = args["name"].as_str().ok_or("Enter an environment name.")?.trim().to_owned();
                let hops: Vec<Hop> =
                    serde_json::from_value(args["hops"].clone()).map_err(|_| "Choose a valid environment route.")?;
                let _edit = self.board_edit.lock().unwrap();
                let boards = self.boards.lock().unwrap();
                let mut s = self.inner.lock().unwrap();
                let store = s.saved.as_mut().map_err(|e| e.clone())?;
                let returning = boards.returning(store, &hops)?;
                drop(boards);
                store.add_connection(&self.data, name, hops, returning)?;
                let saved = state(store.environments.last().unwrap(), None);
                drop(s);
                drop(_edit);
                boards::membership_changed(app);
                self.emit_environments(app)?;
                Ok(json!({"environment":saved}))
            }
            "host.environment_update" => {
                let id = arg(args, "target")?;
                let name = args["name"].as_str().ok_or("Enter an environment name.")?.trim().to_owned();
                let hops =
                    serde_json::from_value(args["hops"].clone()).map_err(|_| "Choose a valid environment route.")?;
                let mut s = self.inner.lock().unwrap();
                let reroute = s.saved.as_mut().map_err(|e| e.clone())?.update(&self.data, id, name, hops)?;
                let pages = if reroute {
                    s.active
                        .remove(&id)
                        .map(|mut a| {
                            a.stop();
                            a.requested
                        })
                        .unwrap_or_default()
                } else {
                    HashSet::new()
                };
                drop(s);
                for page in pages {
                    self.connect(app, &page, id, false, false)?;
                }
                let list = self.list_for_window(app)?;
                let environment = list["environments"]
                    .as_array()
                    .and_then(|rows| rows.iter().find(|r| r["id"] == json!(id)))
                    .cloned()
                    .ok_or("The environment was removed.")?;
                self.emit_environments(app)?;
                Ok(json!({"environment":environment}))
            }
            "host.environment_remove" => {
                let id = arg(args, "target")?;
                if self.inner.lock().unwrap().sandboxes.contains_key(&id) {
                    app.state::<Host>().sandboxes.end_from_remove(app, id)?;
                    return Ok(json!({}));
                }
                let _edit = self.board_edit.lock().unwrap();
                let mut boards = self.boards.lock().unwrap();
                let mut s = self.inner.lock().unwrap();
                boards.before_forget(&self.data, s.saved.as_ref().map_err(Clone::clone)?, id)?;
                drop(boards);
                s.saved.as_mut().map_err(|e| e.clone())?.remove(&self.data, id)?;
                if let Some(mut a) = s.active.remove(&id) {
                    a.stop();
                }
                let labels = s.pages.iter().filter(|(_, t)| **t == id).map(|(p, _)| p.clone()).collect::<Vec<_>>();
                s.pages.retain(|_, t| *t != id);
                s.selected.retain(|_, t| *t != id);
                drop(s);
                drop(_edit);
                boards::membership_changed(app);
                crate::workspace::forget_target(app, id);
                for page in labels {
                    crate::switch_page(app, &page);
                }
                self.emit_environments(app)?;
                refresh(app);
                Ok(json!({}))
            }
            "host.environment_connect" => {
                self.connect(app, page, arg(args, "target")?, args["background"] != true, args["asked"] == true)
            }
            "host.environment_answer" | "host.environment_cancel" => {
                let (id, attempt) = (arg(args, "target")?, arg(args, "attempt")?);
                let mut s = self.inner.lock().unwrap();
                let a = s
                    .active
                    .get_mut(&id)
                    .filter(|a| a.attempt == attempt && a.requested.contains(page))
                    .ok_or("This sign-in attempt has ended.")?;
                if name.ends_with("_answer") {
                    let prompt = arg(args, "prompt")?;
                    if !a.prompt.as_ref().is_some_and(|p| p.id == prompt && p.owner == page) {
                        return Err("This prompt belongs to another window or has ended.".into());
                    }
                    let answer = match args.get("answer") {
                        Some(Value::Null) => None,
                        Some(Value::String(s)) if s.len() <= 4096 => Some(s.clone()),
                        _ => return Err("The sign-in answer is invalid.".into()),
                    };
                    let _ = a.prompt.take().unwrap().reply.try_send(answer);
                } else {
                    a.detach(page, app);
                    if a.requested.is_empty() {
                        a.stop();
                        s.active.remove(&id);
                    }
                }
                Ok(json!({}))
            }
            "host.environments_discover" => {
                let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                    .ok_or("The home folder is unavailable.")?;
                let mut found = discovery::ssh_hosts(&PathBuf::from(home))
                    .map_err(|_| "The SSH configuration could not be read.")?
                    .into_iter()
                    .map(|name| json!({"name":name,"source":"ssh_config","hops":[{"kind":"ssh","host":name}]}))
                    .collect::<Vec<_>>();
                #[cfg(windows)]
                {
                    // A private home is named before anything connects, so a caller can refuse to go on without it.
                    // One that cannot be used is not named here, and leaves the rest of the list alone: the
                    // connection to a distribution is what refuses it.
                    let home = rollout::wsl_home().ok().flatten();
                    for distro in discovery::distros().unwrap_or_default().into_iter().filter(|d| d.version == 2) {
                        let mut entry =
                            json!({"name":distro.name,"source":"wsl","hops":[{"kind":"wsl","distro":distro.name}]});
                        if let Some(home) = &home {
                            entry["home"] = json!(home);
                        }
                        found.push(entry);
                    }
                }
                for runtime in [align52_proto::target::Runtime::Docker, align52_proto::target::Runtime::Podman] {
                    if let Ok(rows) = discovery::containers(runtime) {
                        for row in rows["containers"].as_array().into_iter().flatten() {
                            found.push(json!({"name":row["name"],"image":row["image"],"source":"container",
                                "hops":[{"kind":"docker","runtime":runtime,"container":row["name"]}]}));
                        }
                    }
                }
                Ok(json!({"discovered":found}))
            }
            "host.environment_discover" => match args["kind"].as_str() {
                Some("ssh") => {
                    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                        .ok_or("The home folder is unavailable.")?;
                    Ok(
                        json!({"hosts":discovery::ssh_hosts(&PathBuf::from(home)).map_err(|_|"The SSH configuration could not be read.")?}),
                    )
                }
                Some("wsl") => Ok(json!({"distributions":discovery::distros()?})),
                _ => Err("Choose SSH or WSL discovery.".into()),
            },
            "host.environment_containers" => {
                let id = arg(args, "target")?;
                let runtime =
                    serde_json::from_value(args["runtime"].clone()).map_err(|_| "Choose Docker or Podman.")?;
                if id.is_nil() {
                    discovery::containers(runtime)
                } else {
                    self.live(id)?.containers(runtime).map_err(|e| e.to_string())
                }
            }
            "host.environment_key_use" => self.grant(app, page, args),
            "host.environment_create_folder" => self.create_folder(args),
            "host.environment_folders" => {
                let id = arg(args, "target")?;
                let mut fields = json!({"limit":128});
                for key in ["path", "cursor"] {
                    if let Some(value) = args[key].as_str() {
                        fields[key] = json!(value);
                    }
                }
                let link = self.link(id)?;
                let mut result = rpc(&link, "fs.list", fields).map_err(|_| "The folder could not be listed.")?;
                if !result.is_object() {
                    return Err("The folder could not be listed.".into());
                }
                let s = self.inner.lock().unwrap();
                result["can_create"] = json!(s.active.get(&id).is_some_and(|a| a.can_create_folder));
                let wsl = s.saved.as_ref().is_ok_and(|s| {
                    s.environments.iter().any(|t| t.id == id && matches!(t.hops.first(), Some(Hop::Wsl { .. })))
                });
                // Said beside the Open key each time the picker shows a folder on a Windows drive, of every letter.
                if let Some(words) = result["path"].as_str().filter(|_| wsl).and_then(discovery::windows_drive_words) {
                    result["warning"] = json!(words);
                }
                Ok(result)
            }
            _ => Err("The environment command is unavailable.".into()),
        }
    }
    // The route is already connected for fs.list. No path or name enters
    // a transport's startup argv, even at a nested SSH boundary.
    fn create_folder(&self, args: &Value) -> Result<Value, String> {
        use align52_proto::{call::FsMkdir, remote::CreateFolder, Call};
        let id = arg(args, "target")?;
        let (link, windows) = {
            let s = self.inner.lock().unwrap();
            let active = s
                .active
                .get(&id)
                .filter(|a| a.online && a.can_create_folder)
                .ok_or("This environment cannot make folders.")?;
            let link = active.link.clone().ok_or("The environment is offline.")?;
            let machine = &active.mux.as_ref().ok_or("The environment is offline.")?.machine;
            (link, machine["os"] == "windows")
        };
        let folder: CreateFolder = serde_json::from_value(args.clone()).map_err(|_| "Choose a folder and name.")?;
        folder.validate(windows)?;
        let outcome = timed_call(&link, FsMkdir::NAME.as_str(), json!(folder), Duration::from_secs(15));
        Ok(folder_reply(&folder, windows, outcome))
    }

    fn open_folder(
        self: &Arc<Self>,
        app: &AppHandle,
        id: Uuid,
        attempt: Uuid,
        mux: &Arc<mux::Mux>,
        request: u32,
        path: String,
    ) -> io::Result<()> {
        use align52_proto::mux::ErrorCode;
        if !path.starts_with('/') || path.len() > align52_proto::MAX_LINE || path.chars().any(char::is_control) {
            return mux.error(request, ErrorCode::Invalid);
        }
        let link = self
            .attempt(id, attempt, |a| {
                let link = a.link.clone().filter(|_| a.bound && a.online).ok_or(ErrorCode::Denied)?;
                if !a.grants.reserve(request) {
                    return Err(ErrorCode::Busy);
                }
                if !a.folders.begin(Instant::now()) {
                    a.grants.release(request);
                    return Err(ErrorCode::Busy);
                }
                Ok(link)
            })
            .unwrap_or(Err(ErrorCode::Denied));
        let link = match link {
            Ok(link) => link,
            Err(code) => return mux.error(request, code),
        };
        let (me, app, mux) = (self.clone(), app.clone(), mux.clone());
        std::thread::spawn(move || {
            // The folder is resolved exclusively by the owning remote core.
            let args = json!({"id":align52_proto::ProjectId::mint(),"folder":path});
            let project = rpc(&link, "project.add", args)
                .ok()
                .and_then(|v| serde_json::from_value::<align52_proto::ProjectId>(v).ok());
            let app2 = app.clone();
            let (tell, told) = mpsc::channel();
            let _ = app.run_on_main_thread(move || {
                if me.attempt(id, attempt, |a| {
                    a.folders.finish(Instant::now());
                    a.grants.release(request)
                }) != Some(true)
                {
                    return;
                }
                let shown = project.is_some_and(|project| {
                    let detached = crate::workspace::label_of(&format!("rt-{id}--{}", project.uuid()));
                    let page = folder_page(&me.inner.lock().unwrap().pages, id, &detached);
                    page.is_some_and(|p| crate::workspace::show_remote_project(&app2, &p, project).is_ok())
                });
                let _ = tell.send(shown);
            });
            // A full SSH queue may hold this worker, never the window it just showed.
            if let Ok(shown) = told.recv() {
                let _ = if shown { mux.folder_opened(request) } else { mux.error(request, ErrorCode::Unavailable) };
            }
        });
        Ok(())
    }
    /// The host's own link to a connected environment's core, for what the host itself asks there.
    pub fn link_to(&self, id: Uuid) -> Option<Arc<Link>> {
        self.link(id).ok()
    }
    fn link(&self, id: Uuid) -> Result<Arc<Link>, String> {
        self.inner
            .lock()
            .unwrap()
            .active
            .get(&id)
            .filter(|a| a.online)
            .and_then(|a| a.link.clone())
            .ok_or("The environment is offline.".into())
    }
    pub fn open(&self, page: &str, args: &Value) -> Result<Value, String> {
        let target = args["target"].as_str().ok_or("Choose a path or preview address.")?;
        let id = args
            .get("environment")
            .and_then(|v| serde_json::from_value::<Uuid>(v.clone()).ok())
            .filter(|id| !id.is_nil())
            .or_else(|| self.target(page))
            .ok_or("Choose an environment.")?;
        if align52_proto::web(target) == align52_proto::Web::Local {
            return Err("Open this environment preview in its workspace pane.".into());
        }
        if args["probe"] == true {
            return Ok(Value::Null);
        }
        if args["terminal"].is_null() {
            return Err("Choose a terminal to open this environment path.".into());
        }
        let mut fields = json!({"terminal":args["terminal"],"target":target});
        if let Some(cwd) = args["cwd"].as_str() {
            fields["cwd"] = json!(cwd);
        }
        rpc(self.link(id)?.as_ref(), "preview.open", fields)?;
        Ok(json!(target))
    }
    pub fn preview(&self, core: Arc<Core>, page: &str, args: &Value) -> Result<Value, String> {
        let id = self.target(page).ok_or("Choose an environment preview.")?;
        let mux = self.live(id)?;
        let (pid, address) = {
            let s = self.inner.lock().unwrap();
            let a = s.active.get(&id).ok_or("The environment is offline.")?;
            let preview = args
                .get("preview")
                .map(|v| serde_json::from_value::<PreviewId>(v.clone()))
                .transpose()
                .map_err(|_| "The preview identity is invalid.")?;
            let (pid, address) = a
                .previews
                .iter()
                .find(|(p, url)| preview.map_or_else(|| args["listens"].as_str() == Some(url), |id| id == **p))
                .ok_or("The preview is no longer registered.")?;
            if args["listens"].as_str().is_some_and(|s| s != address) {
                return Err("The preview address has changed.".into());
            }
            if let Some(t) = a.tunnels.get(&(page.to_owned(), *pid)) {
                return Ok(json!({"base":t.url,"url":t.url,"posix":true,"listens":true}));
            }
            (*pid, address.clone())
        };
        let tunnel = if address.starts_with('/') {
            preview::Tunnel::files(core, id, mux.clone())
        } else {
            preview::Tunnel::start(mux.clone(), &address)
        }
        .map_err(|e| e.to_string())?;
        let mut s = self.inner.lock().unwrap();
        if s.pages.get(page) != Some(&id) {
            return Err("The preview window changed environments.".into());
        }
        let a = s
            .active
            .get_mut(&id)
            .filter(|a| {
                a.mux.as_ref().is_some_and(|m| Arc::ptr_eq(m, &mux))
                    && a.previews.get(&pid).is_some_and(|p| p == &address)
            })
            .ok_or("The environment preview closed.")?;
        let t = a.tunnels.entry((page.into(), pid)).or_insert(tunnel);
        Ok(json!({"base":t.url,"url":t.url,"listens":true,"posix":true}))
    }
    pub fn preview_surface(
        &self,
        page: &str,
        preview: PreviewId,
        address: &str,
    ) -> Option<Option<preview_proxy::PreviewProxy>> {
        let s = self.inner.lock().unwrap();
        let tunnel = s.active.get(s.pages.get(page)?)?.tunnels.get(&(page.to_owned(), preview))?;
        let valid = if tunnel.proxy.is_some() {
            address == tunnel.url
        } else {
            address.strip_prefix(&tunnel.url)?.starts_with('/')
        };
        valid.then(|| tunnel.proxy.clone())
    }
    pub fn status(&self, mut local: crate::tray::Status) -> crate::tray::Status {
        let s = self.inner.lock().unwrap();
        let mut remaining = 64;
        for (id, a) in s.active.iter().filter(|(_, a)| a.online) {
            let count = remaining.min(a.status.prompts.len());
            remaining -= count;
            local.prompts.extend(a.status.prompts.iter().take(count).cloned().map(|mut p| {
                p.terminal = format!("{id}/{}", p.terminal);
                p
            }));
        }
        local
    }
    pub fn question(&self) -> Option<(Uuid, QuestionId, Arc<Link>)> {
        self.inner
            .lock()
            .unwrap()
            .active
            .iter()
            .filter(|(_, a)| a.online)
            .find_map(|(id, a)| Some((*id, a.question?, a.link.clone()?)))
    }
}
fn folder_page(pages: &HashMap<String, Uuid>, target: Uuid, detached: &str) -> Option<String> {
    [detached, crate::workspace::LABEL].into_iter().find(|p| pages.get(*p) == Some(&target)).map(str::to_owned)
}

fn backoff(seconds: u64) -> u64 {
    (seconds * 2).min(30)
}
/// One step of a connection for the page. Only the push counts bytes: the page keeps the last
/// count it was sent, so a later phase that named zero would erase what a first connection pushed.
fn progress_payload(phase: &str, sent: u64, total: u64, arch: Option<&str>) -> Value {
    let mut payload = json!({"phase":phase,"os":arch.map(|_| "linux"),"arch":arch});
    if phase == "push" {
        payload["sent"] = json!(sent);
        payload["total"] = json!(total);
    }
    payload
}
fn refresh(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static QUEUED: AtomicBool = AtomicBool::new(false);
    if QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            QUEUED.store(false, Ordering::Release);
            crate::refresh_questions(&handle);
        })
        .is_err()
    {
        QUEUED.store(false, Ordering::Release);
    }
}

fn folder_reply(folder: &align52_proto::remote::CreateFolder, windows: bool, outcome: Outcome) -> Value {
    use align52_proto::{call::FsMkdir, Call, Code};
    // No remote diagnostics or alternative location cross into the page.
    let separator = if windows { '\\' } else { '/' };
    let expected = format!("{}{}{}", folder.path.trim_end_matches(separator), separator, folder.name);
    match FsMkdir::result(outcome) {
        Ok(entry) if entry.path == expected && entry.name == folder.name => json!({"path":entry.path}),
        Err(e) if e.code == Code::Conflict => json!({"refusal":"exists"}),
        Err(e) if e.code == Code::Denied => json!({"refusal":"permission"}),
        _ => json!({"refusal":"failed"}),
    }
}

fn rpc(link: &Link, name: &str, args: Value) -> Result<Value, String> {
    match timed_call(link, name, args, Duration::from_secs(15)) {
        Outcome::Ok(v) => Ok(v),
        Outcome::Err(e) => Err(e.message),
    }
}
pub(crate) fn timed_call(link: &Link, name: &str, args: Value, timeout: Duration) -> Outcome {
    call_until(link, name, args, std::time::Instant::now() + timeout)
}
fn call_until(link: &Link, name: &str, args: Value, deadline: std::time::Instant) -> Outcome {
    let (tx, rx) = mpsc::sync_channel(1);
    let id = link.tracked_call(name, args, Some(deadline), move |r| {
        let _ = tx.try_send(r);
    });
    rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())).unwrap_or_else(|_| {
        link.cancel_waiter(id);
        Outcome::Err(align52_proto::Error::new(
            align52_proto::Code::Gone,
            "The environment could not complete the request.",
        ))
    })
}

fn authenticated(
    core: &Core,
    id: Uuid,
    mux: &Arc<mux::Mux>,
    role: Role,
) -> io::Result<(mux::Channel, Vec<u8>, align52_proto::Welcome)> {
    welcome(core, id, mux.open(None)?, role)
}
fn welcome(
    core: &Core,
    id: Uuid,
    channel: mux::Channel,
    role: Role,
) -> io::Result<(mux::Channel, Vec<u8>, align52_proto::Welcome)> {
    let (channel, first, w) = device(core, id, channel, role)?;
    if w.v != VERSION {
        return Err(io::Error::other("The environment core needs a compatible update."));
    }
    Ok((channel, first, w))
}
/// The host's channel to an environment's core, the calls it offers, and the build of the core that answered.
type HostChannel = (mux::Channel, Arc<Link>, Vec<String>, String);
fn host_channel(core: &Core, id: Uuid, mux: &Arc<mux::Mux>) -> Result<HostChannel, String> {
    let opened = mux.open(None).map_err(|why| why.to_string())?;
    let (channel, _, welcome) = device(core, id, opened, Role::Host).map_err(|why| why.to_string())?;
    let link = Link::remote(channel.clone());
    if welcome.v != VERSION {
        // As for this computer's core (core.rs, `Link::open`): an older core that speaks another version still
        // answers `core.retire`, and ends once its sessions have, so the next connection starts this app's build.
        if life::retires(&core.build, &welcome.build) {
            let _ = link.use_until_idle(&mut channel.clone(), &mut Decoder::new());
        }
        return Err("The environment core needs a compatible update.".into());
    }
    Ok((channel, link, welcome.calls, welcome.build))
}
fn device(
    core: &Core,
    id: Uuid,
    mut channel: mux::Channel,
    role: Role,
) -> io::Result<(mux::Channel, Vec<u8>, align52_proto::Welcome)> {
    channel.write_all(&core.remote_hello(id, role)?)?;
    let first = core::read_frame(&mut channel)?;
    let mut decoder = Decoder::new();
    decoder.push(&first);
    match decoder.next_frame().map_err(io::Error::other)? {
        Some(Frame::Control(Control::Welcome(w))) if w.identity == Identity::Device => Ok((channel, first, w)),
        _ => Err(io::Error::other("The environment core refused this device or needs a compatible update.")),
    }
}
#[cfg(test)]
mod tests;
