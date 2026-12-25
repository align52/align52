//! A sandbox on an environment uses that machine's Git, Docker and Linux
//! core. Only an authenticated host can ask. No checkout crosses the link.
use super::*;
use crate::calls::Cx;
use align52_proto::call::Call;
use align52_proto::{Control, PlaceRuntime, PlaceSandbox, Role, StartPlaceSandbox, call};
use align52_proto::{ManagePlaceSandbox, PlaceSandboxAction as Action};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{process::Command, time::Duration};

#[derive(Default)]
pub(crate) struct Machine {
    manager: Mutex<Option<Manager>>,
}

pub(crate) fn call(cx: &mut Cx, args: PlaceSandbox) -> Option<Control> {
    if cx.link.peer().is_none_or(|p| p.role != Role::Host)
        || args.start.is_some() && args.manage.is_some()
        || std::env::var("ALIGN52_SANDBOX").as_deref() == Ok("1")
    {
        return Some(call::RemotePlaceSandbox::reply(
            cx.id,
            Err(Error::new(Code::Denied, "Choose a machine.")),
        ));
    }
    let source = if let Some(id) = args.start.as_ref().and_then(|s| s.source) {
        match crate::plan::project(cx, Some(id)) {
            Ok(p) => Some(PathBuf::from(p.folder)),
            Err(e) => return Some(call::RemotePlaceSandbox::reply(cx.id, Err(e))),
        }
    } else {
        None
    };
    let data = cx.core.terminals.data().to_owned();
    let machine = cx.core.machine_sandboxes.clone();
    crate::calls::off_thread::<call::RemotePlaceSandbox, _>(
        cx,
        move || machine.run(&data, args, source),
        |_, result| result,
    )
}

/// The first of this machine's runtimes that answers: what a sandbox starts on here.
fn runtime() -> Option<Runtime> {
    [Runtime::Docker, Runtime::Podman].into_iter().find(|r| {
        crate::terminal::find(container::runtime_program(*r)).is_some() && container::answers(*r)
    })
}

/// What a window is told of this machine: that runtime, or one that is installed and stopped.
fn said() -> PlaceRuntime {
    let running = runtime();
    let runtime = running.or_else(container::detect_runtime);
    PlaceRuntime {
        runtime: runtime.map(|r| container::runtime_program(r).into()),
        running: Some(running.is_some()),
        git: running.and_then(|_| crate::isolate::unfit_for_sandboxes()),
        container: None,
        result: Value::Null,
    }
}

impl Machine {
    // When the last SSH connection goes away, a networked workspace still
    // needs this service to check each address for its companion. Never wait
    // on a concurrent Docker call in the service event loop.
    pub(crate) fn busy(self: &std::sync::Arc<Self>) -> bool {
        if std::sync::Arc::strong_count(self) > 1 {
            return true;
        }
        let Ok(guard) = self.manager.try_lock() else {
            return true;
        };
        let Some(manager) = guard.as_ref() else {
            return false;
        };
        let mut links = manager.address_links.lock().unwrap();
        links.values_mut().any(address_policy::Link::connected)
    }

    fn run(
        &self,
        data: &Path,
        args: PlaceSandbox,
        source: Option<PathBuf>,
    ) -> Result<PlaceRuntime, Error> {
        if args.start.is_none() && args.manage.is_none() {
            return Ok(said());
        }
        let mut guard = self.manager.lock().unwrap();
        if guard.is_none() {
            let exe = std::env::current_exe()
                .map_err(|_| Error::new(Code::Failed, "The sandbox service is unavailable."))?;
            let manager = Manager::new(data.join("machine-sandboxes"), exe)?;
            manager.share_agents(true);
            // Reattach the address checks after this service was restarted.
            // A probe never sweeps, pulls an image or creates a volume.
            for record in manager.running_records() {
                if container::container_running(record.runtime, &record.container) {
                    let _ = manager.supervise_running(&record);
                }
            }
            *guard = Some(manager);
        }
        let manager = guard.as_ref().unwrap();
        if let Some(request) = args.manage {
            let result = manage(manager, request)?;
            return Ok(PlaceRuntime {
                runtime: None,
                running: None,
                git: None,
                container: None,
                result,
            });
        }
        let runtime = runtime().ok_or_else(|| Error::new(Code::Failed, "Docker unavailable"))?;
        start_here(manager, runtime, args.start.unwrap(), source)
            .map_err(|why| Error::new(Code::Failed, why))
    }
}

fn manage(manager: &Manager, request: ManagePlaceSandbox) -> Result<Value, Error> {
    let ManagePlaceSandbox {
        id,
        project_id,
        action,
    } = request;
    let Some(record) = manager.get(id) else {
        return match action {
            Action::Read | Action::End { .. } | Action::CancelSignIn => Ok(json!({"sandbox":null})),
            _ => Err(Error::new(Code::Gone, "The sandbox no longer exists.")),
        };
    };
    if record.project_id != project_id {
        return Err(Error::new(
            Code::Denied,
            "Choose a sandbox in this project.",
        ));
    }
    let review = record.state == SandboxState::AwaitingSettle;
    Ok(match action {
        Action::Read if !review && container::stopped(record.runtime, &record.container)? => {
            let sandbox = manager.end(id)?;
            manager.signins_made.lock().unwrap().remove(&id);
            json!({"sandbox":sandbox})
        }
        Action::Read => {
            if !review && let Some(proxy) = &record.proxy_container {
                manager.check_proxy_addresses(id, record.runtime, proxy)?;
            }
            json!({"sandbox":record.summary()})
        }
        Action::Title { title } => json!({"sandbox":manager.set_title(id, Some(title))?}),
        Action::CancelSignIn => {
            let agent = record
                .agent
                .as_deref()
                .ok_or_else(|| Error::new(Code::Invalid, "Choose an agent sandbox."))?;
            if review {
                return Ok(json!({"sandbox":record.summary()}));
            }
            // Never take a client's word for which volume was made by this
            // start. If the service restarted, leave the sign-in untouched.
            let sandbox = manager.end(id)?;
            if manager.signin_made(id, agent)
                && let Some(agent) = signin::Agent::of_id(agent)
            {
                signin::remove(record.runtime, manager.data(), agent)?;
            }
            json!({"sandbox":sandbox})
        }
        Action::End { title } => {
            if title.is_some() {
                manager.set_title(id, title)?;
            }
            let sandbox = if review {
                manager.get(id).map(|r| r.summary())
            } else {
                manager.end(id)?
            };
            manager.signins_made.lock().unwrap().remove(&id);
            json!({"sandbox":sandbox})
        }
        Action::Diff { path, offset } => {
            let diff = manager.diff(id, path.as_deref())?;
            diff_part(
                &serde_json::to_string(&diff)
                    .map_err(|_| Error::new(Code::Failed, "Could not read the changes."))?,
                offset,
            )?
        }
        Action::Settle { keep } => {
            if !review {
                return Err(Error::new(Code::Busy, "End the sandbox first."));
            }
            json!(manager.settle(id, keep)?)
        }
    })
}

// A local diff can exceed the service frame limit. Split the whole reply,
// including the file list, and detect any change between consecutive reads.
fn diff_part(text: &str, offset: u32) -> Result<Value, Error> {
    let from = offset as usize;
    if from >= text.len() || !text.is_char_boundary(from) {
        return Err(Error::new(Code::Invalid, "Read the changes again."));
    }
    let end = text.floor_char_boundary((from + (384 << 10)).min(text.len()));
    let digest = Sha256::digest(text.as_bytes());
    Ok(json!({"part":&text[from..end], "more":end<text.len(), "digest":digest.as_slice()}))
}

// With no checkout on the machine, start from an empty repository rather
// than cloning the project or guessing a source folder.
fn empty_repo(data: &Path) -> Result<PathBuf, String> {
    let repo = data.join("empty");
    fs::create_dir_all(&repo).map_err(|e| e.to_string())?;
    let run = |args: &[&str]| {
        let mut git = Command::new("git");
        git.current_dir(&repo)
            .env_clear()
            .envs(crate::isolate::environment(&repo))
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "user.name=Align52",
                "-c",
                "user.email=sandbox@localhost",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args);
        crate::command::run(
            git,
            vec![],
            Duration::from_secs(10),
            4096,
            std::sync::mpsc::channel(),
        )
        .is_ok_and(|v| v.code == Some(0))
    };
    if !(repo.join(".git").exists() && run(&["rev-parse", "--verify", "HEAD"])
        || run(&["init", "-q", "-b", "main"])
            && run(&["commit", "--allow-empty", "-qm", "Start an empty sandbox."]))
    {
        return Err("Git unavailable".into());
    }
    Ok(repo)
}

// A remote service is itself the deployed Linux executable. Supply its
// checked archive to the same proxy bootstrap as a bundled desktop host.
fn proxy_files(data: &Path, exe: &Path) -> Result<tempfile::TempDir, String> {
    let tmp = tempfile::tempdir_in(data).map_err(|e| e.to_string())?;
    let triple = format!("{}-unknown-linux-musl", std::env::consts::ARCH);
    let name = format!("align52-{triple}");
    let archive = format!("{name}.gz");
    let bytes = fs::read(exe).map_err(|e| e.to_string())?;
    let mut gzip = Command::new("gzip");
    gzip.args(["-c", "-1"]);
    let hex = |data: &[u8]| {
        Sha256::digest(data)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let digest = hex(&bytes);
    let size = bytes.len();
    let result = crate::command::run(
        gzip,
        bytes,
        Duration::from_secs(45),
        64 << 20,
        std::sync::mpsc::channel(),
    )
    .map_err(|_| "gzip unavailable")?;
    if result.code != Some(0) {
        return Err("gzip unavailable".into());
    }
    let manifest = json!({"v":1,"build":crate::serve::BUILD,"targets":{(triple):{
        "binary":{"file":name,"size":size,"sha256":digest},
        "gzip":{"file":archive,"size":result.out.len(),"sha256":hex(&result.out)}
    }}});
    fs::write(tmp.path().join(archive), result.out).map_err(|e| e.to_string())?;
    fs::write(tmp.path().join("manifest.json"), manifest.to_string()).map_err(|e| e.to_string())?;
    Ok(tmp)
}
fn start_here(
    manager: &Manager,
    runtime: Runtime,
    start: StartPlaceSandbox,
    source: Option<PathBuf>,
) -> Result<PlaceRuntime, String> {
    let id = start.id;
    if id.is_nil() || manager.get(id).is_some() {
        return Err("Choose a new sandbox.".into());
    }
    validate_sandbox_image(&start.image).map_err(str::to_owned)?;
    let data = manager.data();
    let repo = match source {
        Some(repo) => repo,
        None => empty_repo(&data.join(start.project_id.uuid().to_string()))?,
    };
    let files = (start.network != SandboxNetwork::None)
        .then(|| proxy_files(data, &manager.watcher))
        .transpose()?;
    let rec = manager.create_with_id(
        id,
        CreateRequest {
            project_id: start.project_id,
            project_name: "Sandbox".into(),
            repo,
            image: start.image,
            network: start.network,
            runtime: Some(runtime),
            agent: start.agent,
            artifacts_dir: files.as_ref().map(|t| t.path().to_owned()),
            expected_build: crate::serve::BUILD.into(),
            proxy_options: ProxyStartOptions::default(),
        },
    )?;
    let agent = rec.agent.as_deref().unwrap_or_default();
    let made = manager
        .signins_made
        .lock()
        .unwrap()
        .get(&id)
        .is_some_and(|agents| agents.iter().any(|a| a.id() == agent));
    let busy = manager.signin_busy(id, agent);
    // Only the maker's program runs in the helper. No laptop install, config,
    // command override or credentials cross the machine link.
    let warning = manager.prepare_agent(id).err().map(|e| e.said);
    Ok(PlaceRuntime {
        runtime: Some(container::runtime_program(runtime).into()),
        running: Some(true),
        git: None,
        container: Some(rec.container.clone()),
        result: json!({"sandbox":SandboxSummary::from(&rec),"made":made,"busy":busy,"warning":warning}),
    })
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    #[test]
    fn the_parent_stays_for_a_network_companion_after_the_window_leaves() {
        let dir = tempfile::tempdir().unwrap();
        let machine = std::sync::Arc::new(super::Machine::default());
        assert!(!machine.busy());
        let manager =
            super::Manager::new(dir.path().into(), std::env::current_exe().unwrap()).unwrap();
        let id = super::Uuid::new_v4();
        let link = super::address_policy::Link::here(dir.path());
        manager.address_links.lock().unwrap().insert(id, link);
        *machine.manager.lock().unwrap() = Some(manager);
        assert!(machine.busy());
        machine
            .manager
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .address_links
            .lock()
            .unwrap()
            .remove(&id);
        assert!(!machine.busy());
    }

    /// A window is told of a machine whose runtime is installed and stopped, not that it has none;
    /// and of the one a start would use where two are installed and one runs. The runtimes here
    /// are made up.
    #[cfg(unix)]
    #[test]
    fn a_machine_says_whether_its_runtime_answers() {
        use std::os::unix::fs::PermissionsExt;
        const CHILD: &str = "A52RT_PLACE_SAID";
        if let Some(home) = std::env::var_os(CHILD).map(std::path::PathBuf::from) {
            let said = || {
                let said = super::said();
                (said.runtime, said.running)
            };
            let stop = |name: &str| std::fs::write(home.join(name), "").unwrap();
            assert_eq!(said(), (Some("docker".into()), Some(true)));
            let asked = std::fs::read_to_string(home.join("asked")).unwrap();
            assert_eq!(asked, "docker version\n", "one process where Docker runs");
            stop("docker-stopped");
            assert_eq!(said(), (Some("podman".into()), Some(true)));
            stop("podman-stopped");
            assert_eq!(said(), (Some("docker".into()), Some(false)));
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        for name in ["docker", "podman"] {
            let path = bin.join(name);
            let script = format!(
                "#!/bin/sh\necho \"{name} $1\" >> \"$HOME/asked\"\n[ ! -e \"$HOME/{name}-stopped\" ] || exit 1\necho 8\n"
            );
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "sandbox::place::tests::a_machine_says_whether_its_runtime_answers",
                "--nocapture",
            ])
            .env(CHILD, dir.path())
            .env("HOME", dir.path())
            .env("PATH", "/usr/bin:/bin")
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// The review of a sandbox needs a Git that takes the attributes of files from the commit it
    /// began at. A window is told of an older one, with its version, before a sandbox is asked for;
    /// a start with it makes nothing. The Git and the runtime here are made up.
    #[cfg(unix)]
    #[test]
    fn a_machine_says_that_its_git_is_too_old_before_a_sandbox_is_made() {
        use std::os::unix::fs::PermissionsExt;
        const CHILD: &str = "A52RT_PLACE_OLD_GIT";
        if let Some(home) = std::env::var_os(CHILD).map(std::path::PathBuf::from) {
            let said = super::said();
            assert_eq!(said.runtime.as_deref(), Some("docker"));
            assert_eq!(said.git.as_deref(), Some("2.39.5"));
            let here = super::container::runtime_said();
            assert_eq!(here.git.as_deref(), Some("2.39.5"));

            let data = home.join("data");
            let manager =
                super::Manager::new(data.clone(), std::env::current_exe().unwrap()).unwrap();
            let refused = manager.create(super::CreateRequest {
                project_id: align52_proto::ProjectId::mint(),
                project_name: "Tea".into(),
                repo: home.join("repo"),
                image: "debian:bookworm".into(),
                network: super::SandboxNetwork::None,
                runtime: Some(super::Runtime::Docker),
                agent: None,
                artifacts_dir: None,
                expected_build: String::new(),
                proxy_options: super::ProxyStartOptions::default(),
            });
            assert!(refused.unwrap_err().contains("Git 2.41 or newer"));
            assert!(manager.list(None).unwrap().is_empty());
            let copies = std::fs::read_dir(data.join(crate::isolate::FOLDER)).unwrap();
            assert_eq!(copies.count(), 0, "no copy of the project");
            let asked = std::fs::read_to_string(home.join("asked")).unwrap();
            assert!(asked.lines().all(|line| line == "version"), "{asked}");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(dir.path().join("repo/.git")).unwrap();
        for (name, script) in [
            ("docker", "echo \"$1\" >> \"$HOME/asked\"; echo 28"),
            (
                "git",
                "[ \"$*\" = --version ] || exit 129; echo 'git version 2.39.5 (Apple Git-154)'",
            ),
        ] {
            let path = bin.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "--nocapture"])
            .arg("sandbox::place::tests::a_machine_says_that_its_git_is_too_old_before_a_sandbox_is_made")
            .env(CHILD, dir.path())
            .env("HOME", dir.path())
            .env("PATH", "/usr/bin:/bin")
            .status()
            .unwrap();
        assert!(status.success());
    }

    #[test]
    fn large_reviews_fit_frames_and_keep_utf8_boundaries() {
        let text = serde_json::to_string(&"🗺📝".repeat(180_000)).unwrap();
        let mut got = String::new();
        loop {
            let part = super::diff_part(&text, got.len() as u32).unwrap();
            assert!(serde_json::to_vec(&part).unwrap().len() < align52_proto::MAX_FRAME - 1024);
            got.push_str(part["part"].as_str().unwrap());
            if part["more"] == false {
                break;
            }
        }
        assert_eq!(got, text);
        assert!(super::diff_part("👋", 1).is_err());
    }

    #[test]
    fn first_sandbox_has_no_source_files_or_upstream() {
        let dir = tempfile::tempdir().unwrap();
        let repo = super::empty_repo(dir.path()).unwrap();
        assert_eq!(super::empty_repo(dir.path()).unwrap(), repo);
        assert!(repo.join(".git/refs/heads/main").exists());
        assert_eq!(std::fs::read_dir(repo).unwrap().count(), 1);
    }
}
