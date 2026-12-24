//! Ephemeral container sandboxes ("Safe YOLO"): worktree-only mounts,
//! enforced container networking, crash-safe labelled sweeps, and diff-first
//! Keep / Discard settlement backed by `core/src/isolate.rs`.

mod address_policy;
pub mod agents;
pub(crate) mod ask;
pub(crate) mod disk;
mod own;
pub(crate) mod place;
pub(crate) mod review;
pub use disk::watch;
pub mod container;
pub mod proxy;
pub mod signin;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use align52_proto::target::Runtime;
use align52_proto::{
    ChangedFile, Changes, Code, Error, ProjectId, SandboxNetwork, Uuid, Workdir,
    validate_sandbox_image,
};
use serde::{Deserialize, Serialize};

use crate::isolate::{self, Git, KeepOutcome};
use crate::state::Worktree;

pub use container::{Fetched, ProxyStartOptions, PullProgress, SweepReport};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SandboxState {
    Running,
    AwaitingSettle,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SandboxRecord {
    pub id: Uuid,
    pub name: String,
    pub project_id: ProjectId,
    pub project_name: String,
    pub repo: PathBuf,
    pub workdir: Workdir,
    pub image: String,
    pub runtime: Runtime,
    pub network: SandboxNetwork,
    pub container: String,
    #[serde(default)]
    checks_each_address: bool,
    pub proxy_container: Option<String>,
    pub internal_network: Option<String>,
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refused_hosts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub state: SandboxState,
    pub created: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SandboxSummary {
    /// Stamped by the host for remote reviews after the /work route is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox_machine: Option<Uuid>,
    pub id: Uuid,
    pub name: String,
    pub project_id: ProjectId,
    pub project_name: String,
    pub image: String,
    pub runtime: Runtime,
    pub network: SandboxNetwork,
    pub network_label: String,
    pub container: String,
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refused_hosts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub state: SandboxState,
    pub branch: String,
    pub destination: Option<String>,
    pub left_out: bool,
    pub files: u32,
    pub insertions: u32,
    pub deletions: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_files: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_files: Vec<disk::RemovedFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low_disk_discard_bytes: Option<u64>,
    pub created: u64,
}

impl SandboxRecord {
    /// Ask just this sandbox's companion, outside the store lock. A sandbox in
    /// review already has its last snapshot, even after restarting the app.
    pub fn summary(&self) -> SandboxSummary {
        let mut summary = SandboxSummary::from(self);
        if let Some(proxy) = &self.proxy_container {
            summary.refused_hosts = container::refused_hosts(self.runtime, proxy);
        }
        summary
    }
}

impl From<&SandboxRecord> for SandboxSummary {
    fn from(r: &SandboxRecord) -> Self {
        Self {
            sandbox_machine: None,
            id: r.id,
            name: r.name.clone(),
            project_id: r.project_id,
            project_name: r.project_name.clone(),
            image: r.image.clone(),
            runtime: r.runtime,
            network: r.network,
            network_label: r.network.label().to_owned(),
            container: r.container.clone(),
            agent: r.agent.clone(),
            refused_hosts: r.refused_hosts.clone(),
            title: r.title.clone(),
            state: r.state,
            branch: r.workdir.branch.clone(),
            destination: r.workdir.destination.clone(),
            left_out: r.workdir.left_out,
            files: r.workdir.files,
            insertions: r.workdir.insertions,
            deletions: r.workdir.deletions,
            conflict_files: r.workdir.conflict_files.clone(),
            created: r.created,
            low_disk_discard_bytes: disk::remaining(Path::new(&r.workdir.path)),
            removed_files: disk::removed(Path::new(&r.workdir.path)),
            stop_reason: disk::reason(Path::new(&r.workdir.path)).map(str::to_owned),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SandboxDiff {
    pub oversized: Option<String>,
    pub notices: Vec<(String, String)>,
    pub sandbox: SandboxSummary,
    pub files: Vec<ChangedFile>,
    pub diff: String,
    pub size: u64,
    pub cut: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SandboxSettleResult {
    pub outcome: String,
    pub sandbox: Option<SandboxSummary>,
}

#[derive(Clone, Debug, Default)]
pub struct FullSweepReport {
    pub errors: Vec<String>,
    pub kept_running: Vec<Uuid>,
    pub awaiting_settle: Vec<Uuid>,
    pub tidied_clean: Vec<Uuid>,
    pub docker: SweepReport,
}

#[derive(Clone, Debug)]
pub struct CreateRequest {
    pub project_id: ProjectId,
    pub project_name: String,
    pub repo: PathBuf,
    pub image: String,
    pub network: SandboxNetwork,
    pub runtime: Option<Runtime>,
    pub agent: Option<String>,
    pub artifacts_dir: Option<PathBuf>,
    pub expected_build: String,
    pub proxy_options: ProxyStartOptions,
}

#[derive(Serialize, Deserialize)]
struct StoreFile {
    v: u8,
    sandboxes: Vec<SandboxRecord>,
}

struct Store {
    sandboxes: Vec<SandboxRecord>,
}

impl Store {
    fn path(data: &Path) -> PathBuf {
        data.join("sandboxes.json")
    }

    fn load(data: &Path) -> Result<Self, String> {
        let file = match fs::File::open(Self::path(data)) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    sandboxes: Vec::new(),
                });
            }
            Err(_) => return Err("The sandbox state file could not be opened.".into()),
        };
        let parsed: StoreFile = serde_json::from_reader(file)
            .map_err(|_| "The sandbox state file could not be read.")?;
        if parsed.v != 1 {
            return Err("This version of Align52 cannot read the sandbox state file.".into());
        }
        Ok(Self {
            sandboxes: parsed.sandboxes,
        })
    }

    fn save(&self, data: &Path) -> Result<(), String> {
        fs::create_dir_all(data)
            .map_err(|_| "The Align52 data folder could not be created.".to_owned())?;
        let payload = StoreFile {
            v: 1,
            sandboxes: self.sandboxes.clone(),
        };
        let write = || -> io::Result<()> {
            let mut next = tempfile::NamedTempFile::new_in(data)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                next.as_file()
                    .set_permissions(fs::Permissions::from_mode(0o600))?;
            }
            serde_json::to_writer(&mut next, &payload)?;
            next.write_all(b"\n")?;
            next.as_file().sync_all()?;
            next.persist(Self::path(data)).map_err(|e| e.error)?;
            Ok(())
        };
        write().map_err(|_| "The sandbox state could not be saved.".into())
    }
}

pub(super) fn load_records(data: &Path) -> Result<Vec<SandboxRecord>, String> {
    Store::load(data).map(|store| store.sandboxes)
}

pub(crate) fn check_move(data: &Path) -> Result<(), String> {
    if Store::load(data)?
        .sandboxes
        .iter()
        .any(|r| r.state == SandboxState::Running)
    {
        return Err("End the running sandboxes before moving the data folder.".into());
    }
    Ok(())
}

pub(crate) fn move_records(
    data: &Path,
    pairs: &[(PathBuf, PathBuf)],
) -> Result<HashMap<PathBuf, PathBuf>, String> {
    let mut store = Store::load(data)?;
    let relocate = |path: &Path| {
        pairs
            .iter()
            .find_map(|(old, new)| path.strip_prefix(old).ok().map(|tail| new.join(tail)))
    };
    let mut repos = HashMap::new();
    let mut changed = false;
    for r in &mut store.sandboxes {
        if let Some(repo) = relocate(&r.repo) {
            r.repo = repo;
            changed = true;
        }
        if let Some(path) = relocate(Path::new(&r.workdir.path)) {
            r.workdir.path = path
                .to_str()
                .ok_or("The sandbox path is unreadable.")?
                .to_owned();
            changed = true;
        }
        repos.insert(PathBuf::from(&r.workdir.path), r.repo.clone());
    }
    if changed {
        store.save(data)?;
    }
    Ok(repos)
}

pub struct Manager {
    watcher: PathBuf,
    data: PathBuf,
    app_tag: String,
    store: Mutex<Store>,
    address_links: Mutex<HashMap<Uuid, address_policy::Link>>,
    agents: agents::Shared,
    fetches: container::ImageFetches,
    /// The agents whose kept sign-in place a sandbox's start made, until the host asks once.
    signins_made: Mutex<HashMap<Uuid, Vec<signin::Agent>>>,
    /// The agents whose kept place a start did without, and why (`signin_busy`).
    signins_busy: Mutex<HashMap<Uuid, Vec<(signin::Agent, &'static str)>>>,
    /// Held by a start from deciding who shares a kept place until its sandbox's start has
    /// checked it, and by a removal of a place.
    signin_turn: Mutex<()>,
}

impl Manager {
    /// Whether new sandboxes get the person's agents from the shared installs (`agents.rs`).
    /// Off until the app turns it on, so a manager made by a test asks the runtime for nothing more.
    pub fn share_agents(&self, on: bool) {
        self.agents.set(on);
    }

    /// The agent a running sandbox still waits for: its shared install must be filled or refreshed.
    pub fn agent_waiting(&self, id: Uuid) -> Option<agents::Waiting> {
        self.agents.waiting(id)
    }

    /// Fills or refreshes the shared install a sandbox waits for, with the maker's installer in
    /// a helper container. A failure is one sentence for the person; the sandbox goes on without.
    pub fn prepare_agent(&self, id: Uuid) -> Result<(), agents::FillError> {
        let Some(record) = self.get(id) else {
            self.agents.forget(id);
            return Ok(());
        };
        self.agents
            .prepare(record.runtime, &self.data, &self.app_tag, id)
    }

    /// How far the fill a sandbox waits for is (`agents::Progress`); none before it runs.
    pub fn agent_progress(&self, id: Uuid) -> Option<agents::Progress> {
        let record = self.get(id)?;
        self.agents.progress(record.runtime, id)
    }

    /// How many other sandboxes wait for the same agent while this sandbox's fill is under way:
    /// stopping it makes them fill from the start (`agents::Shared::others_waiting`).
    pub fn agent_others_waiting(&self, id: Uuid) -> usize {
        self.agents.others_waiting(id)
    }

    /// The person stopped the fill their new sandbox waits for. When this returns no helper of
    /// this sandbox runs. The caller ends the sandbox, then hands what it waited for to
    /// `discard_agent_fill`.
    pub fn stop_agent_fill(&self, id: Uuid) -> Option<(Runtime, agents::Waiting)> {
        let record = self.get(id)?;
        let waited = self.agents.stop(record.runtime, id)?;
        Some((record.runtime, waited))
    }

    /// After a stopped first fill and the end of its sandbox: its half install is thrown away
    /// unless another sandbox mounts it. Whether it went.
    pub fn discard_agent_fill(&self, runtime: Runtime, waited: agents::Waiting) -> bool {
        self.agents.discard(runtime, &self.data, waited)
    }

    /// Whether a new sandbox with `network` must first wait for the image its companion runs
    /// (`agents::HELPER_IMAGE`). The page asks before `create`, and shows the download as a stage.
    /// A sandbox without a network has no companion: false, and the runtime is not asked.
    pub fn companion_missing(
        &self,
        runtime: Option<Runtime>,
        network: SandboxNetwork,
    ) -> Result<bool, String> {
        if network == SandboxNetwork::None {
            return Ok(false);
        }
        let runtime = runtime
            .or_else(container::detect_runtime)
            .ok_or("Docker or Podman is required to start a sandbox.")?;
        Ok(container::companion_missing(runtime, network))
    }

    /// Downloads the companion's image for a start that waits under `ticket`, unless it is there.
    /// Nothing of the sandbox exists yet: a failure or a stop leaves nothing to undo.
    pub fn fetch_companion(
        &self,
        runtime: Option<Runtime>,
        ticket: Uuid,
    ) -> Result<container::Fetched, String> {
        let runtime = runtime
            .or_else(container::detect_runtime)
            .ok_or("Docker or Podman is required to start a sandbox.")?;
        self.fetches.fetch(runtime, ticket)
    }

    /// How far the companion's image download is, when the runtime tells its parts.
    pub fn companion_progress(&self) -> Option<container::PullProgress> {
        self.fetches.progress()
    }

    /// The person stopped the start that waits under `ticket` for the companion's image.
    pub fn stop_companion_fetch(&self, ticket: Uuid) {
        self.fetches.stop(ticket);
    }

    /// The places agents keep their sign-in in for sandboxes, on `runtime` or on each this
    /// computer has. None when no runtime asked answers: then nothing is known of them.
    pub fn kept_signins(&self, runtime: Option<Runtime>) -> Option<Vec<signin::Kept>> {
        let installed =
            |r: &Runtime| crate::terminal::find(container::runtime_program(*r)).is_some();
        let asked: Vec<_> = match runtime {
            Some(runtime) => vec![runtime],
            None => [Runtime::Docker, Runtime::Podman]
                .into_iter()
                .filter(installed)
                .collect(),
        };
        let said: Vec<_> = asked.iter().filter_map(|r| signin::kept(*r)).collect();
        (asked.is_empty() || !said.is_empty()).then(|| said.concat())
    }

    /// Whether the start of sandbox `id` made the place `agent` keeps its sign-in in: asked once.
    pub fn signin_made(&self, id: Uuid, agent: &str) -> bool {
        let made = self.signins_made.lock().unwrap().remove(&id);
        made.is_some_and(|made| made.iter().any(|a| a.id() == agent))
    }

    /// Why the start of sandbox `id` did without the place `agent` keeps its sign-in in, so that
    /// it signs in for this sandbox alone, or none: `open` when another container had it open or
    /// the runtime could not say, `unready` when it could not be given to the sandbox's user.
    /// Asked once.
    pub fn signin_busy(&self, id: Uuid, agent: &str) -> Option<&'static str> {
        let busy = self.signins_busy.lock().unwrap().remove(&id)?;
        busy.into_iter()
            .find(|(a, _)| a.id() == agent)
            .map(|(_, why)| why)
    }

    /// Removes the place `agent` keeps its sign-in in for sandboxes, on every runtime. Never
    /// while a start decides: the runtime would otherwise make the place anew, unlabelled and
    /// not the sandbox's user's, for the sandbox it then starts.
    pub fn remove_kept_signin(&self, agent: &str) -> Result<(), String> {
        let agent = signin::Agent::of_id(agent).ok_or("That agent keeps no sandbox sign-in.")?;
        let _turn = self.signin_turn.lock().unwrap_or_else(|e| e.into_inner());
        for runtime in [Runtime::Docker, Runtime::Podman] {
            if crate::terminal::find(container::runtime_program(runtime)).is_some() {
                signin::remove(runtime, &self.data, agent)?;
            }
        }
        Ok(())
    }

    pub fn new(data: PathBuf, watcher: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&data)
            .map_err(|e| format!("Could not prepare Align52 data folder: {e}"))?;
        let app_tag = container::app_tag(&data);
        let store = Store::load(&data)?;
        Ok(Self {
            data,
            app_tag,
            watcher,
            store: Mutex::new(store),
            address_links: Mutex::default(),
            agents: agents::Shared::default(),
            fetches: container::ImageFetches::default(),
            signins_made: Mutex::default(),
            signins_busy: Mutex::default(),
            signin_turn: Mutex::default(),
        })
    }

    fn check_proxy_addresses(&self, id: Uuid, runtime: Runtime, name: &str) -> Result<(), String> {
        let mut links = self.address_links.lock().unwrap();
        if !links
            .get_mut(&id)
            .is_some_and(address_policy::Link::connected)
        {
            links.insert(id, address_policy::Link::start(runtime, name)?);
        }
        Ok(())
    }

    pub fn app_tag(&self) -> &str {
        &self.app_tag
    }

    pub fn data(&self) -> &Path {
        &self.data
    }

    pub fn get(&self, id: Uuid) -> Option<SandboxRecord> {
        self.store
            .lock()
            .unwrap()
            .sandboxes
            .iter()
            .find(|r| r.id == id)
            .cloned()
    }

    /// Saves a session title on a sandbox record so its sidebar row keeps that name
    /// across ending, review and app restarts.
    pub fn set_title(
        &self,
        id: Uuid,
        title: Option<String>,
    ) -> Result<Option<SandboxSummary>, String> {
        let clean = title
            .map(|s| s.lines().next().unwrap_or_default().trim().to_owned())
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(200).collect::<String>());
        let Some(clean) = clean else {
            return Ok(self.get(id).as_ref().map(SandboxSummary::from));
        };
        let mut store = self.store.lock().unwrap();
        let Some(entry) = store.sandboxes.iter_mut().find(|r| r.id == id) else {
            return Ok(None);
        };
        if entry.title.as_deref() == Some(clean.as_str()) {
            return Ok(Some(SandboxSummary::from(&*entry)));
        }
        entry.title = Some(clean);
        let summary = SandboxSummary::from(&*entry);
        store.save(&self.data)?;
        Ok(Some(summary))
    }

    pub fn running_records(&self) -> Vec<SandboxRecord> {
        self.store
            .lock()
            .unwrap()
            .sandboxes
            .iter()
            .filter(|r| r.state == SandboxState::Running)
            .cloned()
            .collect()
    }

    /// Lists all active and unsettled sandboxes, reconciling any running
    /// container that exited externally so its changes become inspectable.
    pub fn list(&self, project_id: Option<ProjectId>) -> Result<Vec<SandboxSummary>, String> {
        let running: Vec<(Uuid, Runtime, String)> = self
            .store
            .lock()
            .unwrap()
            .sandboxes
            .iter()
            .filter(|r| r.state == SandboxState::Running)
            .map(|r| (r.id, r.runtime, r.container.clone()))
            .collect();
        for (id, runtime, name) in running {
            if !container::container_running(runtime, &name) {
                let _ = self.end(id);
            }
        }
        let records: Vec<_> = self
            .store
            .lock()
            .unwrap()
            .sandboxes
            .iter()
            .filter(|r| project_id.is_none_or(|pid| r.project_id == pid))
            .cloned()
            .collect();
        Ok(records.iter().map(SandboxRecord::summary).collect())
    }

    /// Creates an isolated Git worktree via `core/src/isolate.rs`, enforces the
    /// project's network choice, and starts the hardened throwaway container.
    pub fn create(&self, req: CreateRequest) -> Result<SandboxRecord, String> {
        self.create_with_id(Uuid::new_v4(), req)
    }

    // A remote host reserves the ID before its start crosses a fallible link.
    fn create_with_id(&self, id: Uuid, req: CreateRequest) -> Result<SandboxRecord, String> {
        if let Some(id) = req.agent.as_deref()
            && agents::Family::of(id).is_none()
        {
            let name = crate::agents::find(id).map_or(id, |agent| agent.name());
            return Err(format!("{name} cannot run in a sandbox."));
        }
        validate_sandbox_image(&req.image).map_err(str::to_owned)?;
        let repo = fs::canonicalize(&req.repo)
            .map_err(|_| "The project folder is no longer available.".to_owned())?;
        if !repo.is_dir() || !repo.join(".git").exists() {
            return Err("Sandboxes require a Git repository.".into());
        }
        let runtime = req
            .runtime
            .or_else(container::detect_runtime)
            .ok_or("Docker or Podman is required to start a sandbox.")?;

        let hex = id.simple().to_string();
        let short = hex[hex.len() - isolate::NAME..].to_owned();
        let prefix = container::name_prefix();
        let container_name = format!("{prefix}{short}");
        let display_name = format!("sandbox-{}", &short[..6]);

        let git = Git::sandbox(&self.data, &repo, "HEAD")?;
        disk::check_start(&self.data.join(isolate::FOLDER), &self.data)?;
        let workdir = git.prepare(
            &repo,
            &Worktree::New {
                name: short.clone(),
            },
        )?;

        let mut proxy_container: Option<String> = None;
        let mut internal_network: Option<String> = None;
        let mut workspace_attempted = false;

        let starting = self.agents.starting();
        let setup = (|| -> Result<SandboxRecord, String> {
            disk::check_start(Path::new(&workdir.path), &self.data)?;
            let limits = container::WorkspaceLimits::read(runtime)?;
            let (user, image_agents) =
                container::resolve_image_user(runtime, &req.image, &self.app_tag)?;
            let shared = self
                .agents
                .plan(runtime, &self.data, &image_agents, req.agent.as_deref());
            let git_mask = container::ensure_git_mask(&self.data)?;

            let policy = proxy::Policy::for_sandbox(req.network, req.agent.as_deref());
            let provider_proxy = if let Some(policy) = policy {
                let artifacts = req
                    .artifacts_dir
                    .as_deref()
                    .ok_or("The app’s Linux core folder is unavailable for the sandbox proxy.")?;
                let started = container::start_provider_proxy(
                    runtime,
                    id,
                    &self.app_tag,
                    &short,
                    artifacts,
                    &req.expected_build,
                    &req.proxy_options,
                    policy,
                )?;
                proxy_container = Some(started.proxy_container.clone());
                if let container::ProxyRoute::Bridge { network, .. } = &started.route {
                    internal_network = Some(network.clone());
                }
                self.check_proxy_addresses(id, runtime, &started.proxy_container)?;
                Some(started.route)
            } else {
                None
            };

            // On Linux what the sandbox writes into `/work` belongs to the project folder's
            // owner. The companion proxy is Align52's image as its own user
            // (`container::COMPANION_USER`), never this one.
            let user = container::owner(runtime, Path::new(&workdir.path)).apply(user);
            // Each agent the sandbox runs keeps its own sign-in in its place for every sandbox.
            // One start at a time decides who may share a place, until its sandbox's start has
            // checked it; a removal waits for that too.
            let kept = kept_signins(
                req.network,
                req.agent.as_deref(),
                shared
                    .mounts
                    .iter()
                    .map(|m| m.family)
                    .chain(image_agents.has.iter().copied()),
            );
            let _turn = (!kept.is_empty())
                .then(|| self.signin_turn.lock().unwrap_or_else(|e| e.into_inner()));
            let signin::Prepared {
                mounts: signins,
                made,
                busy,
                unready,
            } = signin::prepare(
                runtime,
                &self.data,
                &self.app_tag,
                &kept,
                &user,
                &signin::project_key(&repo),
            );
            if !made.is_empty() {
                self.signins_made.lock().unwrap().insert(id, made);
            }
            let without: Vec<_> = (busy.into_iter().map(|a| (a, "open")))
                .chain(unready.into_iter().map(|a| (a, "unready")))
                .collect();
            if !without.is_empty() {
                self.signins_busy.lock().unwrap().insert(id, without);
            }
            let run_spec = container::WorkspaceRunSpec {
                limits,
                runtime,
                id,
                app_tag: self.app_tag.clone(),
                container_name: container_name.clone(),
                image: req.image.clone(),
                worktree: PathBuf::from(&workdir.path),
                git_mask,
                user,
                network: req.network,
                provider_proxy,
                signins,
                agents: shared.mounts,
            };
            let run_args = container::build_workspace_run_args(&run_spec)?;
            let arg_refs: Vec<&str> = run_args[1..].iter().map(String::as_str).collect();
            workspace_attempted = true;
            container::run_cmd(&run_args[0], &arg_refs, std::time::Duration::from_secs(60))
                .map_err(|e| format!("Could not start sandbox container: {e}"))?;
            if !run_spec.signins.is_empty() {
                // Nothing of the project runs before its start has checked the kept places, and
                // the sandbox does not start with one its start could not make sound.
                let said = container::run_cmd(
                    container::runtime_program(runtime),
                    &[
                        "exec",
                        "--",
                        &container_name,
                        "sh",
                        "-c",
                        &signin::wait_script(),
                    ],
                    std::time::Duration::from_secs(40),
                )
                .map_err(|e| format!("The sandbox could not start: {e}."))?;
                signin::checked(&String::from_utf8_lossy(&said))?;
            }
            if matches!(
                run_spec.provider_proxy,
                Some(container::ProxyRoute::Socket { .. })
            ) {
                // The verified executable lives on the companion's read-only mount. The relay
                // says ready only after one connect to the companion worked; otherwise it says
                // why, and that is the start's reason (`proxy::relay`).
                let script = "set -eu; fifo=/tmp/.align52-egress-ready; mkfifo \"$fifo\"; /run/align52-egress/align52 sandbox-proxy --relay --listen 127.0.0.1:3128 --ready-file \"$fifo\" </dev/null >/dev/null 2>&1 & read -r ready <\"$fifo\"; rm -f \"$fifo\"; [ \"$ready\" = 'A52 PROXY READY' ] || { printf '%s\\n' \"${ready#A52 PROXY FAILED }\" >&2; exit 1; }";
                container::run_cmd(
                    container::runtime_program(runtime),
                    &["exec", "--", &container_name, "sh", "-ec", script],
                    std::time::Duration::from_secs(30),
                )
                .map_err(|e| format!("The sandbox could not start: {e}."))?;
            }

            let created = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);

            let record = SandboxRecord {
                id,
                name: display_name,
                project_id: req.project_id,
                project_name: req.project_name,
                repo: repo.clone(),
                workdir: workdir.clone(),
                image: req.image,
                runtime,
                network: req.network,
                container: container_name.clone(),
                checks_each_address: true,
                proxy_container: proxy_container.clone(),
                internal_network: internal_network.clone(),
                agent: req.agent,
                refused_hosts: Vec::new(),
                title: None,
                state: SandboxState::Running,
                created,
            };
            let mut store = self.store.lock().unwrap();
            store.sandboxes.push(record.clone());
            if let Err(why) = store
                .save(&self.data)
                .and_then(|()| disk::start(&self.watcher, &self.data, id))
            {
                store.sandboxes.retain(|r| r.id != id);
                store.save(&self.data)?;
                return Err(why);
            }
            if let Some(wait) = shared.wait {
                self.agents.wait(id, wait);
            }
            Ok(record)
        })();
        drop(starting);

        if setup.is_err() {
            self.address_links.lock().unwrap().remove(&id);
            // Tried a few times: a container left running is in no list, and one with a kept
            // sign-in mounted keeps it from being removed in Settings.
            let stopped = !workspace_attempted
                || (0..3).any(|attempt| {
                    if attempt > 0 {
                        std::thread::sleep(std::time::Duration::from_secs(1));
                    }
                    container::remove_container(runtime, &container_name).is_ok()
                });
            if let Some(px) = &proxy_container {
                let _ = container::remove_container(runtime, px);
            }
            if let Some(net) = &internal_network {
                let _ = container::remove_network(runtime, net);
            }
            if stopped {
                let _ = git.discard_sandbox(&repo, &workdir);
                remove_kept_receipt(&workdir);
            } else {
                return setup.map_err(|why| left_running(&why, &container_name));
            }
        }

        setup
    }

    /// Stops and removes the sandbox container (and any companion egress proxy
    /// and internal network), then surveys the worktree after the container is
    /// gone. Clean worktrees are tidied immediately; changed worktrees wait in
    /// `AwaitingSettle` for Keep or Discard.
    pub fn end(&self, id: Uuid) -> Result<Option<SandboxSummary>, String> {
        let mut record = self
            .get(id)
            .ok_or_else(|| "The sandbox no longer exists.".to_owned())?;
        if let Some(hosts) = teardown_runtime_resources(&record)? {
            record.refused_hosts = hosts;
        }
        self.review_stopped(record)
    }

    fn review_stopped(&self, record: SandboxRecord) -> Result<Option<SandboxSummary>, String> {
        let id = record.id;
        disk::finish_recovery(Path::new(&record.workdir.path))?;
        self.address_links.lock().unwrap().remove(&id);
        self.agents.forget(id);
        let git = Git::sandbox(&self.data, &record.repo, &record.workdir.base);
        // What Align52 itself wrote into the copy is no change of the sandbox's: it goes before anything counts it, lists
        // it or keeps it. What cannot go stays, and shows in the review.
        if let Ok(git) = &git {
            self.take_own_out(&record, git);
        }
        let found = git
            .as_ref()
            .ok()
            .and_then(|git| git.survey(&record.repo, &record.workdir).ok())
            .unwrap_or_default();

        if found.gone
            || (found.spare
                && disk::reason(Path::new(&record.workdir.path)).is_none()
                && git?.tidy(&record.repo, &record.workdir)?.is_none())
        {
            remove_kept_receipt(&record.workdir);
            let mut store = self.store.lock().unwrap();
            store.sandboxes.retain(|r| r.id != id);
            store.save(&self.data)?;
            return Ok(None);
        }

        let mut store = self.store.lock().unwrap();
        let Some(entry) = store.sandboxes.iter_mut().find(|r| r.id == id) else {
            return Ok(None);
        };
        entry.state = SandboxState::AwaitingSettle;
        entry.refused_hosts = record.refused_hosts;
        entry.proxy_container = None;
        entry.internal_network = None;
        entry.workdir.changes = Changes::Pending;
        entry.workdir.files = found.files;
        entry.workdir.insertions = found.insertions;
        entry.workdir.deletions = found.deletions;
        let summary = SandboxSummary::from(&*entry);
        store.save(&self.data)?;
        Ok(Some(summary))
    }

    /// Takes Align52's own files out of the stopped sandbox's copy (`own.rs`), against the commit it started from.
    fn take_own_out(&self, record: &SandboxRecord, git: &Git) {
        let root = Path::new(&record.workdir.path);
        if !root.is_dir() || git.own_path(&record.workdir).as_deref() != Some(root) {
            return;
        }
        let scratch = self
            .data
            .join("sandbox")
            .join(format!("own-{}", record.id.simple()));
        let _ = fs::remove_dir_all(&scratch);
        let committed = |rel: &str| git.committed(&record.repo, &record.workdir.base, rel);
        if let Err(why) = git.restore_sandbox_board(&record.repo, &record.workdir) {
            crate::serve::say(format_args!(
                "align52: could not restore sandbox board: {why}"
            ));
        }
        if let Err(why) = own::take_out(&scratch, root, &committed) {
            crate::serve::say(format_args!(
                "align52: sandbox {}: Align52's own files stay in its review: {why}",
                record.id
            ));
        }
        let _ = fs::remove_dir_all(&scratch);
    }

    /// Reads the worktree's changes and unified diff (typically after the
    /// sandbox container is gone, before Keep or Discard).
    pub fn diff(&self, id: Uuid, path: Option<&str>) -> Result<SandboxDiff, String> {
        let record = self
            .get(id)
            .ok_or_else(|| "The sandbox no longer exists.".to_owned())?;
        if record.state != SandboxState::AwaitingSettle {
            return Err("End the sandbox before reviewing its changes.".into());
        }
        let git = Git::sandbox(&self.data, &record.repo, &record.workdir.base)?;
        let listed = git.list(&record.repo, &record.workdir, Some(path))?;
        let diff = String::from_utf8_lossy(&listed.diff).into_owned();
        let cut = listed.size > listed.diff.len() as u64;

        let mut summary = SandboxSummary::from(&record);
        if path.is_none() {
            summary.files = listed.files.len() as u32;
            summary.insertions = listed.files.iter().filter_map(|f| f.insertions).sum();
            summary.deletions = listed.files.iter().filter_map(|f| f.deletions).sum();
        }
        Ok(SandboxDiff {
            oversized: listed.oversized,
            sandbox: summary,
            notices: listed.notices,
            files: listed.files,
            diff,
            size: listed.size,
            cut,
        })
    }

    /// Settles a sandbox worktree using `core/src/isolate.rs` Keep or Discard.
    /// Guarantees the container is stopped and removed first; nothing ever
    /// reaches the person's branch without `keep == true`.
    pub fn settle(&self, id: Uuid, keep: bool) -> Result<SandboxSettleResult, Error> {
        let record = self
            .get(id)
            .ok_or_else(|| Error::new(Code::Gone, "The sandbox no longer exists."))?;
        teardown_runtime_resources(&record)?;
        if keep {
            if record.state != SandboxState::AwaitingSettle {
                return Err("Review the sandbox changes before keeping them."
                    .to_owned()
                    .into());
            }
            let git = Git::sandbox(&self.data, &record.repo, &record.workdir.base)?;
            let title = format!("Sandbox ({})", record.name);
            match git.keep(&record.repo, &record.workdir, &title) {
                Ok(KeepOutcome::Removed) => {
                    remove_kept_receipt(&record.workdir);
                    let mut store = self.store.lock().unwrap();
                    store.sandboxes.retain(|r| r.id != id);
                    store
                        .save(&self.data)
                        .map_err(|why| Error::new(Code::Failed, why))?;
                    Ok(SandboxSettleResult {
                        outcome: "kept".into(),
                        sandbox: None,
                    })
                }
                Ok(KeepOutcome::CopyRemains) => {
                    let mut store = self.store.lock().unwrap();
                    let summary =
                        if let Some(entry) = store.sandboxes.iter_mut().find(|r| r.id == id) {
                            entry.state = SandboxState::AwaitingSettle;
                            entry.workdir.changes = Changes::Kept;
                            entry.workdir.conflict_files = None;
                            Some(SandboxSummary::from(&*entry))
                        } else {
                            None
                        };
                    store
                        .save(&self.data)
                        .map_err(|why| Error::new(Code::Failed, why))?;
                    Ok(SandboxSettleResult {
                        outcome: "copy_remains".into(),
                        sandbox: summary,
                    })
                }
                Err(err) => {
                    if err.code == Code::Conflict {
                        let files: Option<Vec<String>> = err
                            .details
                            .as_deref()
                            .and_then(|d| serde_json::from_str(d).ok());
                        let mut store = self.store.lock().unwrap();
                        if let Some(entry) = store.sandboxes.iter_mut().find(|r| r.id == id) {
                            entry.state = SandboxState::AwaitingSettle;
                            entry.workdir.changes = Changes::Pending;
                            entry.workdir.conflict_files = files;
                            let _ = store.save(&self.data);
                        }
                    }
                    Err(err)
                }
            }
        } else {
            Git::new(&self.data, Vec::new())?.discard_sandbox(&record.repo, &record.workdir)?;
            remove_kept_receipt(&record.workdir);
            let mut store = self.store.lock().unwrap();
            store.sandboxes.retain(|r| r.id != id);
            store
                .save(&self.data)
                .map_err(|why| Error::new(Code::Failed, why))?;
            Ok(SandboxSettleResult {
                outcome: "discarded".into(),
                sandbox: None,
            })
        }
    }

    fn supervise_running(&self, record: &SandboxRecord) -> Result<(), &'static str> {
        if record.network != SandboxNetwork::None && !record.checks_each_address {
            // Preserve the worktree and shell only after retiring the old route.
            if let Some(name) = &record.proxy_container {
                container::remove_container(record.runtime, name)
                    .map_err(|_| "The old network companion could not be removed.")?;
            }
            container::disconnect_networks(record.runtime, &record.container)
                .map_err(|_| "The old sandbox network could not be disconnected.")?;
            let mut store = self.store.lock().unwrap();
            if let Some(entry) = store.sandboxes.iter_mut().find(|r| r.id == record.id) {
                entry.network = SandboxNetwork::None;
                entry.proxy_container = None;
                store
                    .save(&self.data)
                    .map_err(|_| "The sandbox network change could not be saved.")?;
            }
        } else if let Some(name) = &record.proxy_container {
            // Without the laptop bridge this version's companion denies each dial.
            let _ = self.check_proxy_addresses(record.id, record.runtime, name);
        }
        disk::start(&self.watcher, &self.data, record.id)
            .map_err(|_| "The sandbox disk watcher could not start.")
    }

    /// Startup sweep: keeps live sandboxes that survived app quit, transitions
    /// crashed/exited sandboxes with changes to `AwaitingSettle`, tidies clean
    /// ones, and removes orphaned Docker/Podman containers and networks carrying
    /// ONLY this app's own labels.
    pub fn sweep(&self) -> Result<FullSweepReport, String> {
        let mut report = FullSweepReport::default();
        let records = self.store.lock().unwrap().sandboxes.clone();
        let mut keep_ids = HashSet::new();
        let mut runtimes = Vec::new();
        if crate::terminal::find("docker").is_some() {
            runtimes.push(Runtime::Docker);
        }
        if crate::terminal::find("podman").is_some() {
            runtimes.push(Runtime::Podman);
        }

        for record in records {
            match record.state {
                SandboxState::Running => {
                    if container::container_running(record.runtime, &record.container) {
                        if let Err(why) = self.supervise_running(&record) {
                            report.errors.push(format!("Sandbox {}: {why}", record.id));
                            match self.end(record.id) {
                                Ok(Some(_)) => report.awaiting_settle.push(record.id),
                                Ok(None) => report.tidied_clean.push(record.id),
                                Err(_) => report.errors.push(format!(
                                    "Sandbox {}: Teardown could not be confirmed.",
                                    record.id
                                )),
                            }
                            continue;
                        }
                        keep_ids.insert(record.id);
                        report.kept_running.push(record.id);
                    } else {
                        match self.end(record.id) {
                            Ok(Some(_)) => report.awaiting_settle.push(record.id),
                            Ok(None) => report.tidied_clean.push(record.id),
                            Err(_) => {
                                let _ = teardown_runtime_resources(&record);
                            }
                        }
                    }
                }
                SandboxState::AwaitingSettle => {
                    if teardown_runtime_resources(&record).is_ok()
                        && let Ok(git) =
                            Git::sandbox(&self.data, &record.repo, &record.workdir.base)
                        && let Ok(found) = git.survey(&record.repo, &record.workdir)
                    {
                        if found.gone {
                            remove_kept_receipt(&record.workdir);
                            let mut store = self.store.lock().unwrap();
                            store.sandboxes.retain(|r| r.id != record.id);
                            let _ = store.save(&self.data);
                            report.tidied_clean.push(record.id);
                        } else {
                            report.awaiting_settle.push(record.id);
                        }
                    } else {
                        report.awaiting_settle.push(record.id);
                    }
                }
            }
        }

        for runtime in runtimes {
            if let Ok(part) = container::sweep_labelled(runtime, &self.app_tag, &keep_ids) {
                report
                    .docker
                    .removed_containers
                    .extend(part.removed_containers);
                report.docker.removed_networks.extend(part.removed_networks);
            }
            report
                .docker
                .removed_volumes
                .extend(self.agents.sweep(runtime, &self.data));
        }

        Ok(report)
    }
}

fn teardown_runtime_resources(record: &SandboxRecord) -> Result<Option<Vec<String>>, String> {
    container::remove_container(record.runtime, &record.container)?;
    // No more writers. Read before the companion's private tmpfs disappears.
    let mut refused = None;
    if let Some(px) = &record.proxy_container {
        refused = Some(container::refused_hosts(record.runtime, px));
        container::remove_container(record.runtime, px)?;
    }
    if let Some(net) = &record.internal_network {
        container::remove_network(record.runtime, net)?;
    }
    Ok(refused)
}

fn remove_kept_receipt(workdir: &Workdir) {
    disk::clear(Path::new(&workdir.path));
    let receipt = PathBuf::from(&workdir.path).with_extension("kept-result");
    let _ = fs::remove_file(receipt);
}

/// A start that failed and whose container could not be removed: the container is in no list,
/// and a kept sign-in mounted in it cannot be removed in Settings until it goes. Align52's sweep at
/// its own start removes every container of its labels that is not a sandbox it keeps.
fn left_running(why: &str, container: &str) -> String {
    format!(
        "{why} Its container {container} could not be removed: quit Align52 and start it again, which removes it."
    )
}

/// The agents whose kept sign-in volume a sandbox mounts: only the explicitly requested session
/// agent, when present in the sandbox's shared mounts or image, with a network. A plain-shell
/// sandbox (`session_agent == None`) mounts none.
fn kept_signins(
    network: SandboxNetwork,
    session_agent: Option<&str>,
    available: impl IntoIterator<Item = agents::Family>,
) -> Vec<signin::Agent> {
    let Some(family) = session_agent.and_then(agents::Family::of) else {
        return Vec::new();
    };
    if !available.into_iter().any(|f| f == family) {
        return Vec::new();
    }
    signin::wanted(network, [family])
}

#[cfg(test)]
mod fetch_tests {
    use super::*;

    /// A failed start whose container stays says which, and what removes it.
    #[test]
    fn a_failed_start_whose_container_stays_says_what_removes_it() {
        let said = left_running("The sandbox did not start: …", "align52-sb-0123456789ab");
        assert_eq!(
            said,
            "The sandbox did not start: … Its container align52-sb-0123456789ab could not be removed: quit Align52 and start it again, which removes it."
        );
    }

    /// A start without a network waits for no image and asks no runtime, even where none is.
    #[test]
    fn a_sandbox_without_a_network_waits_for_no_image() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().join("data"), dir.path().join("watcher")).unwrap();
        assert_eq!(
            manager.companion_missing(None, SandboxNetwork::None),
            Ok(false)
        );
        assert_eq!(manager.companion_progress(), None);
    }

    #[test]
    fn sandbox_only_mounts_kept_signin_of_its_own_agent_and_none_for_plain_shell() {
        use agents::Family;
        let both = [Family::Claude, Family::Codex];
        // Plain shell gets no kept sign-in.
        assert!(kept_signins(SandboxNetwork::Providers, None, both).is_empty());
        assert!(kept_signins(SandboxNetwork::Full, None, both).is_empty());
        // Claude sandbox gets only Claude's sign-in, not Codex's.
        assert_eq!(
            kept_signins(SandboxNetwork::Providers, Some("claude"), both),
            vec![signin::Agent::Claude]
        );
        // Codex sandbox gets only Codex's sign-in, not Claude's.
        assert_eq!(
            kept_signins(SandboxNetwork::Full, Some("codex"), both),
            vec![signin::Agent::Codex]
        );
        assert_eq!(
            kept_signins(SandboxNetwork::Providers, Some("agy"), Family::ALL),
            [signin::Agent::Antigravity]
        );
        assert!(kept_signins(SandboxNetwork::None, Some("agy"), Family::ALL).is_empty());
        // OpenCode sandbox gets neither Claude's nor Codex's sign-in.
        assert!(
            kept_signins(
                SandboxNetwork::Providers,
                Some("opencode"),
                [Family::Claude, Family::Codex, Family::OpenCode],
            )
            .is_empty()
        );
        // If the requested agent is not present in shared mounts or the image, nothing is mounted.
        assert!(
            kept_signins(SandboxNetwork::Providers, Some("claude"), [Family::Codex],).is_empty()
        );
    }

    #[test]
    fn sandbox_title_persists_across_reloads_and_reads_legacy_records_without_title() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let id = Uuid::new_v4();
        let project = ProjectId::mint();
        let legacy = serde_json::json!({
            "v": 1,
            "sandboxes": [{
                "id": id,
                "name": "sandbox-123456",
                "project_id": project,
                "project_name": "Tidepool",
                "repo": "/tmp/tidepool",
                "workdir": {
                    "path": "/tmp/wt",
                    "branch": "align52/123456",
                    "base": "deadbeef",
                    "destination": "main",
                    "changes": "none",
                    "files": 0,
                    "insertions": 0,
                    "deletions": 0,
                    "left_out": false
                },
                "image": "node:22-bookworm",
                "runtime": "docker",
                "network": "providers",
                "container": "align52-sb-123456",
                "proxy_container": null,
                "internal_network": null,
                "agent": "claude",
                "state": "awaiting_settle",
                "created": 1
            }]
        });
        std::fs::write(data.join("sandboxes.json"), legacy.to_string()).unwrap();
        let manager = Manager::new(data.clone(), dir.path().join("watcher")).unwrap();
        assert_eq!(manager.get(id).unwrap().title, None);
        let updated = manager
            .set_title(id, Some("  Pool export\nSecond line ".into()))
            .unwrap()
            .unwrap();
        assert_eq!(updated.title.as_deref(), Some("Pool export"));
        let reloaded = Manager::new(data, dir.path().join("watcher")).unwrap();
        assert_eq!(
            reloaded.get(id).unwrap().title.as_deref(),
            Some("Pool export")
        );
    }
}
