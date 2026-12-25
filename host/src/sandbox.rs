//! Host bridge for ephemeral container sandboxes (`host.sandbox_*`).
//!
//! Keeps sandbox creation, startup sweep, diff inspection and Keep/Discard
//! settlement separate from `host/src/targets/` while registering live sandbox
//! containers as ephemeral targets so they reuse the existing rollout, mux,
//! key-grant and terminal pathways unchanged.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use align52_core::sandbox::{self, CreateRequest, ProxyStartOptions};
use align52_proto::target::{Hop, Runtime, Target};
use align52_proto::{Code, Error, ProjectId, SandboxNetwork, Uuid};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager as _};

use crate::Host;

pub struct HostSandboxes {
    inner: Result<Arc<sandbox::Manager>, String>,
    /// The sandboxes the New session menu of a window made, or took over, to sign their agent in, whose session has
    /// not started (`ui/src/workspace/sandbox-signin-menu.ts`), as kept in [`SIGNINS`] in the manager's folder.
    signins: Mutex<()>,
}

/// The file in the sandbox manager's folder that names the sandboxes of sign-ins under way, so that one a window left
/// behind (reloaded, closed, or the app quit) is ended at the window's next page or the app's next start.
const SIGNINS: &str = "sandbox-signins.json";

/// The window whose New session menu signs a sandbox's agent in, the agent, and whether that sandbox's start made the
/// place the agent keeps its sign-in in.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SignInOwner {
    pub page: String,
    pub agent: String,
    pub made: bool,
}

fn read_signins(data: &Path) -> HashMap<Uuid, SignInOwner> {
    std::fs::read(data.join(SIGNINS)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_signins(data: &Path, all: &HashMap<Uuid, SignInOwner>) {
    let file = data.join(SIGNINS);
    if all.is_empty() {
        let _ = std::fs::remove_file(file);
    } else if let Ok(text) = serde_json::to_vec(all) {
        let _ = std::fs::write(file, text);
    }
}

/// Notes that the sandbox `id` serves a sign-in of `owner`'s menu.
pub fn record_signin(data: &Path, id: Uuid, owner: SignInOwner) {
    let mut all = read_signins(data);
    all.insert(id, owner);
    write_signins(data, &all);
}

/// Lets go of the sandbox `id`: its sign-in finished into its session, or it is being ended. What it was, if anything.
pub fn forget_signin(data: &Path, id: Uuid) -> Option<SignInOwner> {
    let mut all = read_signins(data);
    let owner = all.remove(&id);
    write_signins(data, &all);
    owner
}

/// Takes the sign-ins under way that `page` left behind (every one, without a page), for ending.
pub fn take_signins(data: &Path, page: Option<&str>) -> Vec<(Uuid, SignInOwner)> {
    let mut all = read_signins(data);
    let taken: Vec<(Uuid, SignInOwner)> =
        all.iter().filter(|(_, o)| page.is_none_or(|p| o.page == p)).map(|(id, o)| (*id, o.clone())).collect();
    all.retain(|id, _| !taken.iter().any(|(t, _)| t == id));
    write_signins(data, &all);
    taken
}

/// Before a running sandbox's container goes, its usage is kept with this computer's core under its real project, so
/// that Statistics still counts its past sessions: the figures only (`usage.export` in the sandbox, `usage.keep`
/// here), never a log or what was said. Nothing is kept while the sandbox's core cannot be reached.
fn keep_usage(app: &AppHandle, manager: &sandbox::Manager, id: Uuid) {
    let Some(rec) = manager.get(id).filter(|r| r.state == sandbox::SandboxState::Running) else { return };
    keep_project_usage(app, id, rec.project_id);
}
pub(crate) fn keep_project_usage(app: &AppHandle, id: Uuid, project_id: ProjectId) {
    let host = app.state::<Host>();
    let (Some(there), Some(here)) = (host.targets.link_to(id), host.link.get().cloned()) else { return };
    let limit = std::time::Duration::from_secs(15);
    let align52_proto::Outcome::Ok(export) = crate::targets::timed_call(&there, "usage.export", json!({}), limit)
    else {
        return;
    };
    let sessions = &export["sessions"];
    if sessions.as_array().is_none_or(|s| s.is_empty()) {
        return;
    }
    let keep = json!({ "project": project_id, "source": id, "sessions": sessions });
    if let align52_proto::Outcome::Err(why) = crate::targets::timed_call(&here, "usage.keep", keep, limit) {
        eprintln!("align52-app: sandbox usage not kept: {}", why.message);
    }
}

/// Ends a sandbox made for a sign-in exactly as the menu's Cancel does: a fill under way stops, the container and its
/// network go, the copy (which a sign-in never changes) is let go and anything left in it discarded, and the place the
/// agent keeps its sign-in in goes when this sandbox's start made it. The manager's part, without the windows'.
pub fn leave_signin(manager: &sandbox::Manager, id: Uuid, owner: &SignInOwner) {
    let waited = manager.stop_agent_fill(id);
    if let Ok(Some(_)) = manager.end(id) {
        let _ = manager.settle(id, false);
    }
    if let Some((runtime, waited)) = waited {
        manager.discard_agent_fill(runtime, waited);
    }
    if owner.made {
        if let Err(why) = manager.remove_kept_signin(&owner.agent) {
            eprintln!("align52-app: sandbox sign-in place left: {why}");
        }
    }
}

impl HostSandboxes {
    pub fn new(data: PathBuf, watcher: PathBuf) -> Self {
        let inner = sandbox::Manager::new(data, watcher).map(Arc::new);
        // The app's sandboxes have the person's agents from one shared install each
        // (`core/src/sandbox/agents.rs`); a manager made elsewhere leaves them out.
        if let Ok(manager) = &inner {
            manager.share_agents(true);
        }
        Self { inner, signins: Mutex::new(()) }
    }

    /// Ends a sign-in sandbox with the windows told: detached from its connection, ended as Cancel ends it.
    fn leave(&self, app: &AppHandle, manager: &sandbox::Manager, id: Uuid, owner: &SignInOwner) {
        let host = app.state::<Host>();
        let (existed, labels) = host.targets.detach_sandbox(id);
        leave_signin(manager, id, owner);
        host.targets.finish_sandbox_detach(app, existed, labels);
        let _ = host.targets.emit_environments(app);
        emit_sandboxes(app, manager);
    }

    /// A window's page loaded anew or the window closed: the sign-ins its menu ran cannot finish, and their sandboxes
    /// end as Cancel would end them.
    pub fn page_left(self: &Arc<Self>, app: &AppHandle, page: &str) {
        app.state::<Host>().targets.leave_remote_signins(app, page);
        let Ok(manager) = self.inner.as_ref().map(Arc::clone) else { return };
        let left = {
            let _turn = self.signins.lock().unwrap();
            take_signins(manager.data(), Some(page))
        };
        if left.is_empty() {
            return;
        }
        let (me, app) = (self.clone(), app.clone());
        std::thread::spawn(move || {
            for (id, owner) in left {
                me.leave(&app, &manager, id, &owner);
            }
        });
    }

    fn manager(&self) -> Result<&Arc<sandbox::Manager>, Error> {
        self.inner.as_ref().map_err(|why| Error::new(Code::Failed, why.clone()))
    }

    /// Runs the startup sweep on a background thread so window creation never
    /// blocks on Docker. Any live sandbox that survived app quit is registered
    /// back into `targets::Manager`; crashed/orphaned resources carrying this
    /// app's label are cleaned up.
    pub fn startup_sweep(self: &Arc<Self>, app: &AppHandle) {
        let Ok(manager) = self.inner.as_ref().map(Arc::clone) else {
            return;
        };
        let app = app.clone();
        std::thread::spawn(move || {
            let report = match manager.sweep() {
                Ok(report) => report,
                Err(why) => {
                    eprintln!("align52-app: sandbox startup sweep: {why}");
                    return;
                }
            };
            for why in &report.errors {
                eprintln!("align52-app: sandbox startup sweep: {why}");
            }
            let host = app.state::<Host>();
            // Sign-ins of the New session menu the last run left unfinished: their sandboxes end as Cancel ends them.
            let left = take_signins(manager.data(), None);
            for (id, owner) in &left {
                leave_signin(&manager, *id, owner);
            }
            for id in report.kept_running {
                if left.iter().any(|(gone, _)| *gone == id) {
                    continue;
                }
                let Some(rec) = manager.get(id).filter(|r| r.state == sandbox::SandboxState::Running) else {
                    continue;
                };
                host.targets.register_sandbox(
                    rec.project_id,
                    Target {
                        id: rec.id,
                        name: rec.name.clone(),
                        hops: vec![Hop::Docker { container: rec.container.clone(), runtime: rec.runtime }],
                    },
                    rec.image.clone(),
                    rec.network,
                    rec.agent.clone(),
                    // Started by an earlier run, whose start this one did not see: no sign-in is carried into it.
                    false,
                );
            }
            let _ = host.targets.emit_environments(&app);
            emit_sandboxes(&app, &manager);
        });
    }

    pub(crate) fn emit(&self, app: &AppHandle) {
        if let Ok(manager) = self.manager() {
            emit_sandboxes(app, manager);
        }
    }

    pub fn disk_stop(&self, app: &AppHandle, id: Uuid) -> bool {
        // A dropped child route may be a disk stop. Ask the parent before
        // retrying the connection to a container which no longer exists.
        let host = app.state::<Host>();
        if host.targets.is_sandbox(id) {
            if let Some(result) = host.targets.remote_sandbox_call(app, id, "host.sandbox_list", &json!({})) {
                return result.is_ok() && !host.targets.is_sandbox(id);
            }
        }
        let Ok(manager) = self.manager() else { return false };
        if !manager.get(id).is_some_and(|r| sandbox::SandboxSummary::from(&r).stop_reason.is_some()) {
            return false;
        }
        self.end_from_remove(app, id).is_ok()
    }

    /// Ends a sandbox when the person removes its live row in Settings › Environments.
    pub fn end_from_remove(&self, app: &AppHandle, id: Uuid) -> Result<(), String> {
        let host = app.state::<Host>();
        if let Some(result) = host.targets.remote_sandbox_call(app, id, "host.sandbox_end", &json!({})) {
            return result.map(|_| ()).map_err(|why| why.message);
        }
        let manager = self.inner.as_ref().map_err(Clone::clone)?;
        keep_usage(app, manager, id);
        let (existed, labels) = host.targets.detach_sandbox(id);
        let result = manager.end(id);
        host.targets.finish_sandbox_detach(app, existed, labels);
        let _ = host.targets.emit_environments(app);
        emit_sandboxes(app, manager);
        result.map(|_| ())
    }

    pub fn call(self: &Arc<Self>, app: &AppHandle, page: &str, name: &str, args: &Value) -> Result<Value, Error> {
        if !crate::workspace::is_window(page) {
            return Err(Error::new(Code::Denied, "Only a workspace window can manage sandboxes."));
        }
        let host = app.state::<Host>();
        if args.get("sandbox").is_some() {
            let id = parse_uuid(args, "sandbox")?;
            if matches!(name, "host.sandbox_signin_own" | "host.sandbox_signin_done" | "host.sandbox_signin_leave") {
                if let Some(reply) = host.targets.remote_signin(app, page, id, name) {
                    return reply;
                }
            }
            if let Some(reply) = host.targets.remote_sandbox_call(app, id, name, args) {
                return reply;
            }
        }
        let manager = self.manager()?;
        match name {
            "host.sandbox_list" => {
                let project_id = match args.get("project_id") {
                    Some(Value::Null) | None => None,
                    Some(v) => Some(
                        serde_json::from_value::<ProjectId>(v.clone())
                            .map_err(|_| Error::new(Code::Invalid, "The project identity is invalid."))?,
                    ),
                };
                // Opening one tab's details should never wait for the other containers.
                let sandboxes = if args.get("sandbox").is_some() {
                    manager
                        .get(parse_uuid(args, "sandbox")?)
                        .filter(|r| project_id.is_none_or(|id| id == r.project_id))
                        .map(|r| r.summary())
                        .into_iter()
                        .collect()
                } else {
                    let mut all = manager.list(project_id).map_err(|why| Error::new(Code::Failed, why))?;
                    all.extend(
                        host.targets
                            .remote_summaries()
                            .into_iter()
                            .filter(|s| project_id.is_none_or(|id| id == s.project_id)),
                    );
                    all
                };
                Ok(json!({ "sandboxes": sandboxes }))
            }
            "host.sandbox_start" => self.start(app, page, manager, args),
            // The menu took over the sandbox of a start its agent refused, to sign the agent in there.
            "host.sandbox_signin_own" => {
                let id = parse_uuid(args, "sandbox")?;
                let agent = manager
                    .get(id)
                    .and_then(|r| r.agent)
                    .ok_or_else(|| Error::new(Code::Gone, "The sandbox no longer exists."))?;
                let _turn = self.signins.lock().unwrap();
                record_signin(
                    manager.data(),
                    id,
                    SignInOwner { page: page.to_owned(), agent, made: args["made"] == true },
                );
                Ok(json!({}))
            }
            // The sign-in finished, and its session starts in the sandbox: it is an ordinary sandbox from now on.
            "host.sandbox_signin_done" => {
                let id = parse_uuid(args, "sandbox")?;
                let _turn = self.signins.lock().unwrap();
                forget_signin(manager.data(), id);
                Ok(json!({}))
            }
            // The menu's Cancel: the sandbox made for the sign-in, and the kept place its start made, go.
            "host.sandbox_signin_leave" => {
                let id = parse_uuid(args, "sandbox")?;
                let owner = {
                    let _turn = self.signins.lock().unwrap();
                    forget_signin(manager.data(), id)
                };
                let owner = owner.unwrap_or(SignInOwner { page: page.to_owned(), agent: String::new(), made: false });
                self.leave(app, manager, id, &owner);
                Ok(json!({}))
            }
            // A start with a network first waits for the image its companion runs: the page asks
            // whether it must, and if so shows that download as a stage, with how far it is and a
            // stop, before it calls `host.sandbox_start`. Nothing of the sandbox exists until then,
            // so a failure or a stop leaves nothing behind. A sandbox without a network asks the
            // runtime nothing.
            "host.sandbox_fetch_needed" => {
                let needed = manager
                    .companion_missing(parse_runtime(args)?, parse_network(args)?)
                    .map_err(|why| Error::new(Code::Failed, why))?;
                Ok(json!({ "needed": needed, "image": sandbox::agents::HELPER_IMAGE }))
            }
            "host.sandbox_fetch" => {
                let ticket = parse_uuid(args, "ticket")?;
                let fetched = manager
                    .fetch_companion(parse_runtime(args)?, ticket)
                    .map_err(|why| Error::new(Code::Failed, why))?;
                Ok(json!({ "stopped": fetched == sandbox::Fetched::Stopped }))
            }
            // How far that download is, when the runtime tells its parts (Docker does, Podman not).
            "host.sandbox_fetch_progress" => Ok(json!({ "progress": manager.companion_progress() })),
            "host.sandbox_fetch_stop" => {
                manager.stop_companion_fetch(parse_uuid(args, "ticket")?);
                Ok(json!({}))
            }
            // The container runtime a sandbox would start on, as a start finds it (`container::detect_runtime`), and
            // whether it answers: a New tab says which of the two is missing, or that this computer's Git is too old for
            // a sandbox's review. One process each, none without a runtime.
            "host.sandbox_runtime" => Ok(json!(sandbox::container::runtime_said())),
            // The places agents keep their own sign-in in for sandboxes (`sandbox::signin`):
            // only that they exist; what they hold is never read. Null while the runtime does not answer.
            "host.sandbox_signins" => Ok(json!({ "kept": manager.kept_signins(parse_runtime(args)?) })),
            "host.sandbox_signin_remove" => {
                let agent = args
                    .get("agent")
                    .and_then(Value::as_str)
                    .ok_or_else(|| Error::new(Code::Invalid, "The agent is missing."))?;
                manager.remove_kept_signin(agent).map_err(|why| Error::new(Code::Failed, why))?;
                Ok(json!({}))
            }
            // Fills or refreshes the shared install a new sandbox's agent waits for, before the
            // page connects. A fill that fails is one sentence; the start goes on either way.
            "host.sandbox_prepare" => {
                let id = parse_uuid(args, "sandbox")?;
                let failed = manager.prepare_agent(id).err();
                if failed.as_ref().is_some_and(|f| f.stopped) {
                    return Ok(json!({ "said": null, "stopped": true }));
                }
                let said = failed.map(|failed| {
                    eprintln!("align52-app: sandbox agent fill: {}", failed.detail);
                    failed.said
                });
                Ok(json!({ "said": said }))
            }
            // How far that fill is: its step and the bytes in the install so far, or null; and how
            // many other sandboxes wait for it, which fill from the start if it is stopped.
            "host.sandbox_prepare_progress" => {
                let id = parse_uuid(args, "sandbox")?;
                Ok(json!({ "progress": manager.agent_progress(id), "others": manager.agent_others_waiting(id) }))
            }
            // The person stopped that fill: its helper goes, the sandbox ends, and a first fill's
            // half install is thrown away unless another sandbox mounts it. A sandbox waiting for
            // the same agent goes on and fills it itself.
            "host.sandbox_prepare_stop" => {
                let id = parse_uuid(args, "sandbox")?;
                let waited = manager.stop_agent_fill(id);
                let host = app.state::<Host>();
                let (existed, labels) = host.targets.detach_sandbox(id);
                let outcome = manager.end(id).map_err(|why| Error::new(Code::Failed, why));
                host.targets.finish_sandbox_detach(app, existed, labels);
                let _ = host.targets.emit_environments(app);
                emit_sandboxes(app, manager);
                let discarded = waited.is_some_and(|(runtime, waited)| manager.discard_agent_fill(runtime, waited));
                let sandbox = outcome?;
                Ok(json!({ "sandbox": sandbox, "discarded": discarded }))
            }
            "host.sandbox_title" => {
                let id = parse_uuid(args, "sandbox")?;
                let title = args.get("title").and_then(Value::as_str).map(str::to_owned);
                let sandbox = manager.set_title(id, title).map_err(|why| Error::new(Code::Failed, why))?;
                emit_sandboxes(app, manager);
                Ok(json!({ "sandbox": sandbox }))
            }
            "host.sandbox_end" => {
                let id = parse_uuid(args, "sandbox")?;
                keep_usage(app, manager, id);
                if let Some(title) = args.get("title").and_then(Value::as_str) {
                    let _ = manager.set_title(id, Some(title.to_owned()));
                }
                let host = app.state::<Host>();
                let (existed, labels) = host.targets.detach_sandbox(id);
                let outcome = manager.end(id).map_err(|why| Error::new(Code::Failed, why));
                host.targets.finish_sandbox_detach(app, existed, labels);
                let _ = host.targets.emit_environments(app);
                emit_sandboxes(app, manager);
                let sandbox = outcome?;
                Ok(json!({ "sandbox": sandbox }))
            }
            "host.sandbox_diff" => {
                let id = parse_uuid(args, "sandbox")?;
                let path = args.get("path").and_then(Value::as_str);
                let diff = manager.diff(id, path).map_err(|why| Error::new(Code::Failed, why))?;
                Ok(json!(diff))
            }
            "host.sandbox_settle" => {
                let id = parse_uuid(args, "sandbox")?;
                let keep = args["keep"]
                    .as_bool()
                    .ok_or_else(|| Error::new(Code::Invalid, "Specify keep as true or false."))?;
                let host = app.state::<Host>();
                host.targets.unregister_sandbox(app, id);
                let result = manager.settle(id, keep)?;
                let _ = host.targets.emit_environments(app);
                emit_sandboxes(app, manager);
                Ok(json!(result))
            }
            _ => Err(Error::new(Code::Unknown, "The sandbox command is unavailable.")),
        }
    }

    fn start(
        &self,
        app: &AppHandle,
        page: &str,
        manager: &Arc<sandbox::Manager>,
        args: &Value,
    ) -> Result<Value, Error> {
        let project_id: ProjectId = serde_json::from_value(args["project_id"].clone())
            .map_err(|_| Error::new(Code::Invalid, "Choose a project for the sandbox."))?;
        let repo = args["repo"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| Error::new(Code::Invalid, "The project folder is missing."))?;
        let project_name =
            args["project_name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Project").to_owned();
        let image = args["image"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| Error::new(Code::Invalid, "Choose a sandbox image first."))?
            .to_owned();
        let network = parse_network(args)?;
        let runtime = parse_runtime(args)?;
        let agent =
            args.get("agent").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
        let title = args.get("title").and_then(Value::as_str).map(str::to_owned);

        let host = app.state::<Host>();
        if args["target"].is_string() && args["target"] != json!(Uuid::nil()) {
            return Err(Error::new(Code::Denied, "Choose a project on this computer to start a sandbox."));
        }
        let local = host.link.get().ok_or_else(|| Error::new(Code::Gone, "The local core is still starting."))?;
        if !local
            .folders
            .lock()
            .unwrap()
            .iter()
            .any(|(id, path)| *id == project_id && path == std::path::Path::new(repo))
        {
            return Err(Error::new(Code::Denied, "Open the sandbox project on this computer first."));
        }
        let core =
            host.core.get().ok_or_else(|| Error::new(Code::Failed, "The local core is still starting."))?.clone();
        let artifacts_dir = Some(
            app.path()
                .resource_dir()
                .map_err(|_| Error::new(Code::Failed, "The app’s Linux core folder is unavailable."))?
                .join("remote-linux"),
        );

        let rec = manager
            .create(CreateRequest {
                project_id,
                project_name,
                repo: PathBuf::from(repo),
                image,
                network,
                runtime,
                agent,
                artifacts_dir,
                expected_build: core.build.clone(),
                proxy_options: ProxyStartOptions::default(),
            })
            .map_err(|why| Error::new(Code::Failed, why))?;

        if title.is_some() {
            let _ = manager.set_title(rec.id, title);
        }
        let rec = manager.get(rec.id).unwrap_or(rec);

        let target = Target {
            id: rec.id,
            name: rec.name.clone(),
            hops: vec![Hop::Docker { container: rec.container.clone(), runtime: rec.runtime }],
        };
        host.targets.register_sandbox(rec.project_id, target, rec.image.clone(), rec.network, rec.agent.clone(), true);
        let _ = host.targets.emit_environments(app);
        emit_sandboxes(app, manager);

        let summary = sandbox::SandboxSummary::from(&rec);
        // Asked once whatever the session's agent, so nothing of the start is kept after it.
        let made_here = manager.signin_made(rec.id, rec.agent.as_deref().unwrap_or_default());
        // Made for the New session menu's sign-in: kept in mind until its session starts or it is ended.
        if args["signin"] == true {
            let _turn = self.signins.lock().unwrap();
            let owner =
                SignInOwner { page: page.to_owned(), agent: rec.agent.clone().unwrap_or_default(), made: made_here };
            record_signin(manager.data(), rec.id, owner);
        }
        let busy_here = manager.signin_busy(rec.id, rec.agent.as_deref().unwrap_or_default());
        let environment = json!({
            "id": rec.id,
            "name": rec.name,
            "hops": [{ "kind": "docker", "container": rec.container, "runtime": rec.runtime }],
            "state": "offline",
            "offline": true,
            "sandbox": true,
            "sandbox_project_id": rec.project_id,
            "sandbox_image": rec.image,
            "sandbox_network": rec.network,
        });
        let notices = start_notices(rec.agent.as_deref(), made_here, busy_here);
        Ok(json!({
            "environment": environment,
            "sandbox": summary,
            "preparing": preparing(manager.agent_waiting(rec.id)),
            "signin_kept": notices["signin_kept"],
            "signin_busy": notices["signin_busy"],
            "signin_busy_why": notices["signin_busy_why"],
        }))
    }
}

/// The kept-sign-in fields of `host.sandbox_start`'s reply, which follow what was really mounted.
pub(crate) fn start_notices(agent: Option<&str>, made_here: bool, busy_here: Option<&str>) -> Value {
    json!({
        "signin_kept": agent
            .filter(|_| made_here)
            .and_then(sandbox::signin::Agent::of_id)
            .map(sandbox::signin::Agent::name),
        "signin_busy": agent
            .filter(|_| busy_here.is_some())
            .and_then(sandbox::signin::Agent::of_id)
            .map(sandbox::signin::Agent::name),
        "signin_busy_why": busy_here,
    })
}

/// The agent a new sandbox waits for, as its start shows it: its shared install is filled
/// (or refreshed) by `host.sandbox_prepare` before the page connects. Nothing waits: null.
fn preparing(waiting: Option<sandbox::agents::Waiting>) -> Value {
    waiting.map_or(Value::Null, |w| json!({ "agent": w.family.id(), "name": w.family.name(), "refresh": w.refresh }))
}

fn parse_network(args: &Value) -> Result<SandboxNetwork, Error> {
    match args.get("network") {
        Some(Value::Null) | None => Ok(SandboxNetwork::Providers),
        Some(v) => serde_json::from_value(v.clone())
            .map_err(|_| Error::new(Code::Invalid, "Choose a valid sandbox network setting.")),
    }
}

fn parse_runtime(args: &Value) -> Result<Option<Runtime>, Error> {
    match args.get("runtime") {
        Some(Value::Null) | None => Ok(None),
        Some(v) => serde_json::from_value(v.clone())
            .map(Some)
            .map_err(|_| Error::new(Code::Invalid, "Choose Docker or Podman.")),
    }
}

fn parse_uuid(args: &Value, name: &str) -> Result<Uuid, Error> {
    serde_json::from_value(args[name].clone())
        .map_err(|_| Error::new(Code::Invalid, format!("The {name} identity is invalid.")))
}

fn emit_sandboxes(app: &AppHandle, manager: &sandbox::Manager) {
    let Ok(mut sandboxes) = manager.list(None) else {
        return;
    };
    sandboxes.extend(app.state::<Host>().targets.remote_summaries());
    let payload = json!({ "sandboxes": sandboxes });
    for label in app.webview_windows().keys().filter(|l| crate::workspace::is_window(l)) {
        let _ = app.emit_to(label.as_str(), "sandboxes_changed", &payload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_uuid_rejects_bad_and_missing_values() {
        assert_eq!(parse_uuid(&json!({}), "sandbox").unwrap_err().code, Code::Invalid);
        assert_eq!(parse_uuid(&json!({ "sandbox": "not-a-uuid" }), "sandbox").unwrap_err().code, Code::Invalid);
        let id = Uuid::new_v4();
        assert_eq!(parse_uuid(&json!({ "sandbox": id }), "sandbox").unwrap(), id);
    }

    #[test]
    fn a_start_names_the_agent_it_makes_ready_first() {
        use sandbox::agents::{Family, Waiting};
        assert_eq!(preparing(None), Value::Null);
        assert_eq!(
            preparing(Some(Waiting { family: Family::Claude, refresh: false })),
            json!({ "agent": "claude", "name": "Claude Code", "refresh": false })
        );
        assert_eq!(
            preparing(Some(Waiting { family: Family::OpenCode, refresh: true })),
            json!({ "agent": "opencode", "name": "OpenCode", "refresh": true })
        );
    }

    /// The fetch's question reads the network the start reads; a sandbox without a network is
    /// never told to wait for the companion's image, and no runtime is asked.
    #[test]
    fn a_start_without_a_network_waits_for_no_image() {
        assert_eq!(parse_network(&json!({})).unwrap(), SandboxNetwork::Providers);
        assert_eq!(parse_network(&json!({ "network": "none" })).unwrap(), SandboxNetwork::None);
        assert_eq!(parse_network(&json!({ "network": "elsewhere" })).unwrap_err().code, Code::Invalid);
        assert!(matches!(parse_runtime(&json!({ "runtime": "podman" })).unwrap(), Some(Runtime::Podman)));
        assert!(parse_runtime(&json!({})).unwrap().is_none());
        let dir = tempfile::tempdir().unwrap();
        let sandboxes = HostSandboxes::new(dir.path().to_path_buf(), dir.path().join("core"));
        let manager = sandboxes.manager().unwrap();
        assert_eq!(manager.companion_missing(None, parse_network(&json!({ "network": "none" })).unwrap()), Ok(false));
    }

    /// The window reads the runtime a sandbox would start on as the hops name it, or null for none.
    #[test]
    fn the_runtime_is_said_as_the_window_reads_it() {
        use sandbox::container::RuntimeSaid;
        let said = |runtime, running| json!(RuntimeSaid { runtime, running, git: None });
        assert_eq!(said(Some(Runtime::Docker), true), json!({ "runtime": "docker", "running": true }));
        assert_eq!(said(Some(Runtime::Podman), false), json!({ "runtime": "podman", "running": false }));
        assert_eq!(said(None, false), json!({ "runtime": null, "running": false }));
        let old = RuntimeSaid { runtime: Some(Runtime::Docker), running: true, git: Some("2.39.5".into()) };
        assert_eq!(json!(old), json!({ "runtime": "docker", "running": true, "git": "2.39.5" }));
    }

    /// A sign-in a window left unfinished is taken once for ending: at that window's next page, or for every window at
    /// the app's next start; one whose session started is let go.
    #[test]
    fn a_sign_in_a_window_left_is_taken_once_for_ending() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let owner = |page: &str, made| SignInOwner { page: page.into(), agent: "claude".into(), made };
        record_signin(dir.path(), a, owner("workspace", true));
        record_signin(dir.path(), b, owner("new-session", false));
        record_signin(dir.path(), c, owner("workspace", false));
        assert_eq!(forget_signin(dir.path(), c), Some(owner("workspace", false)));
        assert_eq!(take_signins(dir.path(), Some("workspace")), vec![(a, owner("workspace", true))]);
        assert!(take_signins(dir.path(), Some("workspace")).is_empty());
        assert_eq!(take_signins(dir.path(), None), vec![(b, owner("new-session", false))]);
        assert!(!dir.path().join(SIGNINS).exists());
        assert_eq!(forget_signin(dir.path(), a), None);
    }

    #[test]
    fn host_sandboxes_initialises_empty_and_lists() {
        let dir = tempfile::tempdir().unwrap();
        let sandboxes = HostSandboxes::new(dir.path().to_path_buf(), dir.path().join("core"));
        let list = sandboxes.manager().unwrap().list(None).unwrap();
        assert!(list.is_empty());
    }

    #[test]
    fn signin_notice_follows_what_is_really_mounted() {
        assert_eq!(start_notices(Some("agy"), true, None)["signin_kept"], json!("Antigravity"));
        assert_eq!(start_notices(Some("agy"), false, Some("open"))["signin_busy"], json!("Antigravity"));
        let kept = start_notices(Some("claude"), true, None);
        assert_eq!(kept["signin_kept"], json!("Claude Code"));
        assert_eq!(kept["signin_busy"], Value::Null);
        assert_eq!(kept["signin_busy_why"], Value::Null);

        let busy = start_notices(Some("codex"), false, Some("open"));
        assert_eq!(busy["signin_kept"], Value::Null);
        assert_eq!(busy["signin_busy"], json!("Codex"));
        assert_eq!(busy["signin_busy_why"], json!("open"));

        // A plain terminal, or an agent that keeps no sign-in, gets no notice.
        assert_eq!(start_notices(None, true, None)["signin_kept"], Value::Null);
        assert_eq!(start_notices(Some("opencode"), true, None)["signin_kept"], Value::Null);
        assert!(start_notices(Some("claude"), true, None).get("key_through").is_none());
    }
}
