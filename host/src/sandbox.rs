//! Host bridge for ephemeral container sandboxes (`host.sandbox_*`).
//!
//! Keeps sandbox creation, startup sweep, diff inspection and Keep/Discard
//! settlement separate from `host/src/targets/` while registering live sandbox
//! containers as ephemeral targets so they reuse the existing rollout, mux,
//! key-grant and terminal pathways unchanged.

use std::path::PathBuf;
use std::sync::Arc;

use align52_core::sandbox::{self, CreateRequest, ProxyStartOptions};
use align52_proto::target::{Hop, Runtime, Target};
use align52_proto::{Code, Error, ProjectId, SandboxNetwork, Uuid};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager as _};

use crate::Host;

pub struct HostSandboxes {
    inner: Result<Arc<sandbox::Manager>, String>,
}

impl HostSandboxes {
    pub fn new(data: PathBuf, watcher: PathBuf) -> Self {
        let inner = sandbox::Manager::new(data, watcher).map(Arc::new);
        // The app's sandboxes have the person's agents from one shared install each
        // (`core/src/sandbox/agents.rs`); a manager made elsewhere leaves them out.
        if let Ok(manager) = &inner {
            manager.share_agents(true);
        }
        Self { inner }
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
            for id in report.kept_running {
                let Some(rec) = manager.get(id).filter(|r| r.state == sandbox::SandboxState::Running) else {
                    continue;
                };
                host.targets.register_sandbox(
                    Target {
                        id: rec.id,
                        name: rec.name.clone(),
                        hops: vec![Hop::Docker { container: rec.container.clone(), runtime: rec.runtime }],
                    },
                    rec.image.clone(),
                    rec.network,
                    rec.agent.clone(),
                    // Whether its agent runs on a key through Align52 is not kept: no sign-in is carried into it.
                    None,
                );
            }
            let _ = host.targets.emit_environments(&app);
            emit_sandboxes(&app, &manager);
        });
    }

    pub fn disk_stop(&self, app: &AppHandle, id: Uuid) -> bool {
        let Ok(manager) = self.manager() else { return false };
        if !manager.get(id).is_some_and(|r| sandbox::SandboxSummary::from(&r).stop_reason.is_some()) {
            return false;
        }
        self.end_from_remove(app, id).is_ok()
    }

    /// Ends a sandbox when the person removes its live row in Settings › Environments.
    pub fn end_from_remove(&self, app: &AppHandle, id: Uuid) -> Result<(), String> {
        let manager = self.inner.as_ref().map_err(Clone::clone)?;
        let host = app.state::<Host>();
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
                let sandboxes = manager.list(project_id).map_err(|why| Error::new(Code::Failed, why))?;
                Ok(json!({ "sandboxes": sandboxes }))
            }
            "host.sandbox_start" => self.start(app, page, manager, args),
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
            // The places agents keep their own sign-in in for sandboxes (`sandbox::signin`):
            // only that they exist; what they hold is never read.
            "host.sandbox_signins" => Ok(json!({ "kept": manager.kept_signins() })),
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
            "host.sandbox_end" => {
                let id = parse_uuid(args, "sandbox")?;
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
            .ok_or_else(|| Error::new(Code::Invalid, "Set a sandbox image in Settings first."))?
            .to_owned();
        let network = parse_network(args)?;
        let runtime = parse_runtime(args)?;
        let agent =
            args.get("agent").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);

        let host = app.state::<Host>();
        if host.targets.target(page).is_some() {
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

        // A key through Align52 (core/src/sandbox/key_route.rs): only for a sandbox this
        // computer's own core starts, as this one is, with a network, whose agent is Claude
        // Code, and only when the person was told before the start (`may_use_key`). The host
        // reads the key from the system's store itself and hands it to the sandbox's companion;
        // the window never sees it, and the sandbox gets only the proxy's address and a stand-in.
        let keys = match may_use_key(network, agent.as_deref(), args) {
            true => sandbox::key_route::KeyStart {
                keys: sandbox::key_keep::for_sandbox(&align52_core::secrets::System(crate::NAME), "anthropic")
                    .into_iter()
                    .collect(),
                stand: None,
            },
            false => sandbox::key_route::KeyStart::default(),
        };
        let key_through = keys.keys.first().map(|k| k.provider());

        let rec = manager
            .create_keyed(
                CreateRequest {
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
                },
                keys,
            )
            .map_err(|why| Error::new(Code::Failed, why))?;

        let target = Target {
            id: rec.id,
            name: rec.name.clone(),
            hops: vec![Hop::Docker { container: rec.container.clone(), runtime: rec.runtime }],
        };
        // Its agent runs on the key when one was handed to its companion (`create_keyed` hands none without a network
        // or on a runtime the route does not serve).
        let keyed = key_through.is_some()
            && sandbox::key_route::serves(rec.runtime)
            && rec.network != align52_proto::SandboxNetwork::None;
        host.targets.register_sandbox(target, rec.image.clone(), rec.network, rec.agent.clone(), Some(keyed));
        let _ = host.targets.emit_environments(app);
        emit_sandboxes(app, manager);

        let summary = sandbox::SandboxSummary::from(&rec);
        // Asked once whatever the session's agent, so nothing of the start is kept after it.
        let made_here = manager.signin_made(rec.id, rec.agent.as_deref().unwrap_or_default());
        let busy_here = manager.signin_busy(rec.id, rec.agent.as_deref().unwrap_or_default());
        let environment = json!({
            "id": rec.id,
            "name": rec.name,
            "hops": [{ "kind": "docker", "container": rec.container, "runtime": rec.runtime }],
            "state": "offline",
            "offline": true,
            "sandbox": true,
            "sandbox_image": rec.image,
            "sandbox_network": rec.network,
        });
        Ok(json!({
            "environment": environment,
            "sandbox": summary,
            "preparing": preparing(manager.agent_waiting(rec.id)),
            // The provider whose key this sandbox's agent uses through Align52, or null.
            "key_through": key_through.filter(|_| sandbox::key_route::serves(rec.runtime)),
            // The session's agent whose place for its own sign-in this start made, or null: the
            // page tells once that a sign-in made here stays for the person's sandboxes. Never
            // beside the key's line: an agent given the key uses the key, as that line says.
            "signin_kept": rec.agent.as_deref()
                .filter(|_| made_here && key_through.is_none())
                .and_then(sandbox::signin::Agent::of_id)
                .map(sandbox::signin::Agent::name),
            // The session's agent whose kept sign-in this start did without, or null, and why
            // (`open`: another container had it open or the runtime could not say; `unready`: it
            // could not be given to the sandbox's user): the page tells once that it signs in
            // for this sandbox alone. Not with the key.
            "signin_busy": rec.agent.as_deref()
                .filter(|_| busy_here.is_some() && key_through.is_none())
                .and_then(sandbox::signin::Agent::of_id)
                .map(sandbox::signin::Agent::name),
            "signin_busy_why": busy_here.filter(|_| key_through.is_none()),
        }))
    }
}

/// The agent a new sandbox waits for, as its start shows it: its shared install is filled
/// (or refreshed) by `host.sandbox_prepare` before the page connects. Nothing waits: null.
fn preparing(waiting: Option<sandbox::agents::Waiting>) -> Value {
    waiting.map_or(Value::Null, |w| json!({ "agent": w.family.id(), "name": w.family.name(), "refresh": w.refresh }))
}

/// Whether a sandbox started with these arguments may get the key kept for sandboxes: only
/// with a network, for Claude Code, and only when the start says the person was told so
/// before it (`use_key: true`, which the page sets only where its New session sheet or a
/// sandbox's ask showed "Uses your Anthropic API key through Align52"). Without that mark
/// the sandbox starts without a key, and no line says it has one.
fn may_use_key(network: SandboxNetwork, agent: Option<&str>, args: &Value) -> bool {
    args.get("use_key").and_then(Value::as_bool) == Some(true)
        && matches!(network, SandboxNetwork::Providers | SandboxNetwork::Full)
        && agent == Some("claude")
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
    let Ok(sandboxes) = manager.list(None) else {
        return;
    };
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
    fn a_sandbox_gets_the_kept_key_only_when_the_person_was_told_before_its_start() {
        use SandboxNetwork::{Full, None as NoNetwork, Providers};
        let told = json!({ "use_key": true });
        // Started before the page heard that a key is kept, or while this computer's core was
        // away: the sheet and the ask showed no line, the start carries no mark, and no key goes.
        for untold in [json!({}), json!({ "use_key": false }), json!({ "use_key": "true" }), json!({ "use_key": 1 })] {
            assert!(!may_use_key(Providers, Some("claude"), &untold), "{untold}");
            assert!(!may_use_key(Full, Some("claude"), &untold), "{untold}");
        }
        // Told, through the sheet or the ask, which send the same mark.
        assert!(may_use_key(Providers, Some("claude"), &told));
        assert!(may_use_key(Full, Some("claude"), &told));
        // A mark never gives a key where none is used.
        assert!(!may_use_key(NoNetwork, Some("claude"), &told));
        assert!(!may_use_key(Providers, Some("codex"), &told));
        assert!(!may_use_key(Providers, None, &told));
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

    #[test]
    fn host_sandboxes_initialises_empty_and_lists() {
        let dir = tempfile::tempdir().unwrap();
        let sandboxes = HostSandboxes::new(dir.path().to_path_buf(), dir.path().join("core"));
        let list = sandboxes.manager().unwrap().list(None).unwrap();
        assert!(list.is_empty());
    }
}
