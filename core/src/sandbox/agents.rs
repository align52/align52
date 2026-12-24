//! The person's agents in sandboxes without installing them there: one install per agent
//! family, kept in a volume Align52 owns, filled with the maker's own installer in a helper
//! container and mounted read-only into every sandbox (design/agent-setup/NOTES.md, section 7;
//! the recipe is design/agent-setup/proofs/sandbox-agents/RESULT.md).
//!
//! The helper has the network and nothing of the person's: no project folder, no home, no key.
//! A sandbox gets the volumes read-only and no more network than its setting. What is fresh is
//! decided on this computer, from a record kept in the data folder; the stamp file in the
//! volume says the same to whoever looks inside.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError, RwLock, RwLockReadGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use align52_proto::Uuid;
use align52_proto::target::Runtime;
use serde::{Deserialize, Serialize};

use super::container::{self, LABEL_APP, LABEL_ROLE, LABEL_SANDBOX};

pub const LABEL_AGENT: &str = "com.align52.sandbox.agent";
const ROLE: &str = "agents";
/// Debian 12 with curl and its certificates: what the makers' installers ask for, pinned to its
/// multi-architecture OCI image index digest (`linux/amd64`, `linux/arm64`, etc.).
pub const HELPER_IMAGE: &str = "docker.io/library/buildpack-deps:bookworm-curl@sha256:47829a8a72a39ce95fd43d0676572a3e6b7488caa2d6cadae9fe90b0ff77e755";
/// A shared install older than this is refreshed before the next sandbox that needs it: in a
/// sandbox an agent cannot write next to itself, so its own update is off there.
pub const REFRESH_AFTER: u64 = 7 * 24 * 60 * 60;
/// A shared install no sandbox on this computer has mounted for this long is removed when the
/// app starts; the next sandbox that needs it fills it again.
pub const UNUSED_AFTER: u64 = 30 * 24 * 60 * 60;
/// Allow time for installers that download hundreds of megabytes.
const FILL_TIMEOUT: Duration = Duration::from_secs(600);
const CMD_TIMEOUT: Duration = Duration::from_secs(30);
const STAMP_FILE: &str = ".align52-stamp";
const STAMP_MARK: &str = "A52 STAMP";

/// Agents with a non-interactive installer for shared sandbox use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Family {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
}

impl Family {
    pub const ALL: [Self; 4] = [Self::Claude, Self::Codex, Self::OpenCode, Self::Antigravity];

    /// The family of an agent as the app names it (`core/src/agents.rs`), which is also the
    /// name of its program.
    pub fn of(agent: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|family| family.id() == agent)
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::OpenCode => "opencode",
            Self::Antigravity => "agy",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::OpenCode => "OpenCode",
            Self::Antigravity => "Antigravity",
        }
    }

    /// The volume's name: the app's sandbox prefix, so a test's volumes carry the test's.
    pub fn volume(self, prefix: &str) -> String {
        format!("{prefix}agent-{}", self.id())
    }

    /// Where the volume is mounted, in the helper and in every sandbox alike: the installers
    /// leave links that name the full path.
    pub fn mount(self) -> String {
        format!("/opt/align52/agents/{}", self.id())
    }

    /// The maker's own installer, fetched over HTTPS to a file before a shell reads it.
    fn installer(self) -> &'static str {
        match self {
            Self::Claude => {
                "installer=$(mktemp /tmp/align52-installer.XXXXXX) && trap 'rm -f \"$installer\"' EXIT && curl -fsSL --proto =https --proto-redir =https --tlsv1.2 -o \"$installer\" https://claude.ai/install.sh && bash \"$installer\""
            }
            Self::Antigravity => {
                "installer=$(mktemp /tmp/align52-installer.XXXXXX) && trap 'rm -f \"$installer\"' EXIT && curl -fsSL --proto =https --proto-redir =https --tlsv1.2 -o \"$installer\" https://antigravity.google/cli/install.sh && bash \"$installer\""
            }
            Self::Codex => {
                "installer=$(mktemp /tmp/align52-installer.XXXXXX) && trap 'rm -f \"$installer\"' EXIT && curl -fsSL --proto =https --proto-redir =https --tlsv1.2 -o \"$installer\" https://chatgpt.com/codex/install.sh && sh \"$installer\""
            }
            Self::OpenCode => {
                "installer=$(mktemp /tmp/align52-installer.XXXXXX) && trap 'rm -f \"$installer\"' EXIT && curl -fsSL --proto =https --proto-redir =https --tlsv1.2 -o \"$installer\" https://opencode.ai/v2/install && bash \"$installer\""
            }
        }
    }

    /// The installed program, below the mount.
    fn program(self) -> &'static str {
        match self {
            Self::Claude => ".local/bin/claude",
            Self::Antigravity => ".local/bin/agy",
            Self::Codex => ".codex/packages/standalone/current/bin/codex",
            Self::OpenCode => ".opencode/bin/opencode",
        }
    }

    /// The line of a sandbox's start script that puts this agent where a session looks for
    /// programs (`terminal::process::path`). It never replaces what the image brought: one on
    /// the image's PATH, or in its home, which the lines before have linked.
    fn link(self) -> String {
        let mount = self.mount();
        let id = self.id();
        match self {
            Self::Claude | Self::Codex | Self::Antigravity => format!(
                "command -v {id} >/dev/null 2>&1 || [ -e \"$HOME/.local/bin/{id}\" ] || [ -L \"$HOME/.local/bin/{id}\" ] || ln -s {mount}/{program} \"$HOME/.local/bin/{id}\"\n",
                program = self.program(),
            ),
            Self::OpenCode => format!(
                "if ! command -v {id} >/dev/null 2>&1 && [ ! -e \"$HOME/.opencode/bin\" ] && [ ! -L \"$HOME/.opencode/bin\" ]; then mkdir -p \"$HOME/.opencode\"; ln -s {mount}/.opencode/bin \"$HOME/.opencode/bin\"; fi\n"
            ),
        }
    }
}

/// One shared install mounted into a sandbox.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    pub family: Family,
    pub volume: String,
}

/// The `-v` flags of a sandbox's shared installs: always read-only, and `nocopy`. A runtime
/// copies what an image holds at a mount's path into an empty volume the first time it is
/// mounted; without `nocopy` a sandbox image could put its own files into the install every
/// other sandbox then runs.
pub(super) fn mount_args(mounts: &[Mount]) -> Vec<String> {
    mounts
        .iter()
        .flat_map(|m| {
            [
                "-v".to_owned(),
                format!("{}:{}:ro,nocopy", m.volume, m.family.mount()),
            ]
        })
        .collect()
}

/// The lines a sandbox's start script runs after its own, with the image's home as `$2`.
/// The script links the image's `~/.local/bin` as a whole; an agent beside it needs a folder
/// of its own, holding a link to each program the image had there.
pub(super) fn start_lines(mounts: &[Mount]) -> String {
    let mut lines = String::new();
    if mounts.iter().any(|m| m.family != Family::OpenCode) {
        lines.push_str(
            r#"if [ -L "$HOME/.local/bin" ]; then
rm "$HOME/.local/bin"
mkdir "$HOME/.local/bin"
for f in "$2/.local/bin"/* "$2/.local/bin"/.[!.]*; do
if [ -e "$f" ] || [ -L "$f" ]; then ln -s "$f" "$HOME/.local/bin/" 2>/dev/null || :; fi
done
else mkdir -p "$HOME/.local/bin"; fi
"#,
        );
    }
    for m in mounts {
        lines.push_str(&m.family.link());
    }
    lines
}

/// What a sandbox image already has, as its probe printed it. The image speaks for itself
/// here and can only lose by it: an agent it claims is not mounted, one it hides is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ImageAgents {
    /// The makers' builds in the volumes need glibc. An Alpine image would need a fill of
    /// its own, which is not built: it gets no shared installs and keeps what it has.
    pub glibc: bool,
    pub has: Vec<Family>,
}

/// The probe's part for agents: `has <home>` prints one line, `HAS <libc> <agent>…`.
pub(super) const PROBE_SH: &str = r#"
has() {
    found=
    for name in claude codex opencode agy; do
        if command -v "$name" >/dev/null 2>&1 || [ -x "$1/.local/bin/$name" ] || [ -x "$1/.opencode/bin/$name" ] || [ -x "/usr/local/bin/$name" ]; then
            found="$found $name"
        fi
    done
    libc=other
    for f in /lib64/ld-linux-* /lib/ld-linux-*; do if [ -e "$f" ]; then libc=glibc; fi; done
    for f in /lib/ld-musl-*; do if [ -e "$f" ]; then libc=musl; fi; done
    printf 'HAS %s%s\n' "$libc" "$found"
}
"#;

impl ImageAgents {
    pub(super) fn parse(probe: &str) -> Self {
        let Some(line) = probe.lines().find_map(|l| l.trim().strip_prefix("HAS ")) else {
            return Self::default();
        };
        let mut words = line.split_whitespace();
        Self {
            glibc: words.next() == Some("glibc"),
            has: words.filter_map(Family::of).collect(),
        }
    }
}

/// What a filled volume holds: written into the volume as `.align52-stamp`, and kept on this
/// computer, where it is read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamp {
    pub agent: String,
    pub version: String,
    /// Seconds since 1970, by this computer's clock.
    pub filled: u64,
    /// Older Codex installs lack the helper's public roots for minimal images.
    #[serde(default)]
    pub codex_roots: bool,
}

impl Stamp {
    /// Reads the stamp the helper printed after its mark. It must name the agent and the time
    /// this computer gave it, so nothing an installer prints can pass for one.
    fn read(output: &str, family: Family, now: u64) -> Option<Self> {
        let mut lines = output
            .lines()
            .skip_while(|l| l.trim() != STAMP_MARK)
            .skip(1);
        let mut field = |key: &str| {
            let line = lines.next()?.trim();
            Some(line.strip_prefix(key)?.strip_prefix('=')?.to_owned())
        };
        let (agent, version, filled) = (field("agent")?, field("version")?, field("filled")?);
        let plain = !version.is_empty()
            && version.len() <= 64
            && version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b" ._()+-".contains(&b));
        (agent == family.id() && plain && filled.parse() == Ok(now)).then_some(Self {
            agent,
            version,
            filled: now,
            codex_roots: family == Family::Codex,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fill {
    /// The image has the agent, or the shared install is fresh.
    No,
    /// There is no shared install yet.
    First,
    /// There is one, filled more than seven days ago.
    Refresh,
}

/// Whether a session's agent needs its shared install filled before the sandbox is used.
pub fn decide(image_has: bool, volume: bool, stamp: Option<&Stamp>, now: u64) -> Fill {
    if image_has {
        return Fill::No;
    }
    match stamp {
        Some(stamp) if volume => {
            if now.saturating_sub(stamp.filled) > REFRESH_AFTER
                || (stamp.agent == "codex" && !stamp.codex_roots)
            {
                Fill::Refresh
            } else {
                Fill::No
            }
        }
        _ => Fill::First,
    }
}

/// A sandbox whose agent is not ready yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub family: Family,
    pub refresh: bool,
}

impl Waiting {
    /// The one sentence a person reads when the fill failed. The start goes on either way.
    pub fn failed(self) -> String {
        let name = self.family.name();
        if self.refresh {
            format!(
                "{name} for sandboxes could not be refreshed, so this sandbox uses the copy it already had."
            )
        } else {
            format!(
                "{name} could not be made ready for sandboxes, so this sandbox starts without it."
            )
        }
    }
}

/// A fill that failed: the sentence for the person, and what the runtime said for the log.
/// A fill the person stopped says nothing: their sandbox ends.
#[derive(Clone, Debug)]
pub struct FillError {
    pub said: String,
    pub detail: String,
    pub stopped: bool,
}

impl FillError {
    fn stopped() -> Self {
        Self {
            said: String::new(),
            detail: "The person stopped the fill.".into(),
            stopped: true,
        }
    }
}

/// How far a fill is, from what it can know: the step its script is at (`download`, `check`,
/// `finish`) and the bytes in the volume so far. The makers' installers give no size before they
/// download, so there is no share of a whole.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub step: String,
    pub bytes: Option<u64>,
}

impl Progress {
    /// What `progress` asks the helper prints: its step, then `du -sk` of the volume.
    fn parse(out: &str) -> Option<Self> {
        let mut lines = out.lines().map(str::trim);
        let step = lines.next()?;
        if !matches!(step, "download" | "check" | "finish") {
            return None;
        }
        let bytes = lines
            .next()
            .and_then(|l| l.split_whitespace().next()?.parse::<u64>().ok())
            .map(|kb| kb * 1024);
        Some(Self {
            step: step.into(),
            bytes,
        })
    }
}

/// The fill under way: whose sandbox started it, and its helper container.
#[derive(Clone, Debug)]
struct Current {
    family: Family,
    helper: String,
    id: Uuid,
}

const STEP_FILE: &str = "/tmp/align52-step";

#[derive(Clone, Debug, Default)]
pub(super) struct Plan {
    pub mounts: Vec<Mount>,
    pub wait: Option<Waiting>,
}

/// The manager's part: whether sandboxes get shared installs at all, which sandboxes wait for
/// one, and one fill at a time.
#[derive(Default)]
pub(super) struct Shared {
    on: AtomicBool,
    waiting: Mutex<HashMap<Uuid, Waiting>>,
    filling: Mutex<()>,
    /// Held by a sandbox's start from its plan until its container runs with the volumes
    /// mounted; the sweep of unused volumes waits for no start and skips while one is under way.
    starting: RwLock<()>,
    /// The sandboxes inside `prepare`, filling or waiting their turn, with what they wait for.
    preparing: Mutex<HashMap<Uuid, Waiting>>,
    current: Mutex<Option<Current>>,
    /// Sandboxes whose person stopped the fill they waited for.
    stopped: Mutex<HashSet<Uuid>>,
}

impl Shared {
    /// How far the fill a sandbox waits for is: the fill of its agent under way, whoever started
    /// it. None before it runs, or when the helper cannot be asked.
    pub fn progress(&self, runtime: Runtime, id: Uuid) -> Option<Progress> {
        let family = self.preparing.lock().unwrap().get(&id)?.family;
        let helper = self
            .current
            .lock()
            .unwrap()
            .as_ref()
            .filter(|c| c.family == family)?
            .helper
            .clone();
        let ask = format!(
            "cat {STEP_FILE} 2>/dev/null || echo; du -sk {} 2>/dev/null",
            family.mount()
        );
        let out = container::run_cmd(
            container::runtime_program(runtime),
            &["exec", "--", &helper, "sh", "-c", &ask],
            CMD_TIMEOUT,
        )
        .ok()?;
        Progress::parse(&String::from_utf8_lossy(&out))
    }

    /// How many other sandboxes wait for the same agent while this sandbox's own fill is under
    /// way: stopping it makes them fill from the start. None when this sandbox only waits for
    /// another's fill, or has none under way.
    pub fn others_waiting(&self, id: Uuid) -> usize {
        let current = self.current.lock().unwrap().clone();
        let Some(family) = current.filter(|c| c.id == id).map(|c| c.family) else {
            return 0;
        };
        let stopped = self.stopped.lock().unwrap().clone();
        let same = |(other, waiting): (&Uuid, &Waiting)| {
            (waiting.family == family && *other != id && !stopped.contains(other)).then_some(*other)
        };
        let mut others: HashSet<Uuid> = self
            .preparing
            .lock()
            .unwrap()
            .iter()
            .filter_map(same)
            .collect();
        others.extend(self.waiting.lock().unwrap().iter().filter_map(same));
        others.len()
    }

    /// Stops the fill a sandbox waits for: its helper is removed when this sandbox started it, and
    /// a sandbox still waiting its turn goes without filling. Returns what it waited for. Another
    /// sandbox waiting for the same agent is not stopped: it fills the install itself, from the
    /// start. When this returns, no helper of this sandbox runs.
    pub fn stop(&self, runtime: Runtime, id: Uuid) -> Option<Waiting> {
        self.stopped.lock().unwrap().insert(id);
        let waited = self
            .waiting
            .lock()
            .unwrap()
            .remove(&id)
            .or_else(|| self.preparing.lock().unwrap().get(&id).copied());
        // Until the fill lets go: a helper named but not yet created is removed once it is.
        for _ in 0..50 {
            let helper = self
                .current
                .lock()
                .unwrap()
                .as_ref()
                .filter(|c| c.id == id)
                .map(|c| c.helper.clone());
            let Some(helper) = helper else {
                break;
            };
            let _ = container::remove_container(runtime, &helper);
            std::thread::sleep(Duration::from_millis(100));
        }
        waited
    }

    /// After a stopped first fill and the end of its sandbox: the half install is thrown away
    /// when nothing mounts it and no other fill is under way (otherwise the record's missing
    /// stamp keeps it out of every other sandbox, and the start's sweep removes it). A refresh
    /// keeps the copy it had.
    pub fn discard(&self, runtime: Runtime, data: &Path, waited: Waiting) -> bool {
        if waited.refresh {
            return false;
        }
        // The stopped fill lets go of its turn as soon as its helper is gone.
        let mut turn = None;
        for _ in 0..100 {
            if let Ok(guard) = self.filling.try_lock() {
                turn = Some(guard);
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let Some(_turn) = turn else {
            return false;
        };
        let volume = waited.family.volume(&container::name_prefix());
        let mut stamps = Stamps::load(data);
        if stamps.get(&volume).is_some() || volume_state(runtime, &volume) != Volume::Ours {
            return false;
        }
        let removed = container::run_cmd(
            container::runtime_program(runtime),
            &["volume", "rm", "--", &volume],
            CMD_TIMEOUT,
        )
        .is_ok();
        if removed && stamps.1.remove(&volume).is_some() {
            let _ = stamps.save(data);
        }
        removed
    }

    fn take_stopped(&self, id: Uuid) -> bool {
        self.stopped.lock().unwrap().remove(&id)
    }

    /// Held while a sandbox starts: the volumes its plan chose are not swept before they are
    /// mounted (a runtime makes an unlabelled volume of a missing name at `run`).
    pub fn starting(&self) -> RwLockReadGuard<'_, ()> {
        self.starting.read().unwrap_or_else(PoisonError::into_inner)
    }

    /// Removes the shared installs no sandbox on this computer has used for `UNUSED_AFTER`, and
    /// those whose fill this computer never saw finish (a quit or a crash cut it off). The runtime
    /// is asked without force, so it refuses a volume that a container has mounted, running or
    /// not: a sandbox's install is never taken from under it. Returns the volumes removed.
    pub fn sweep(&self, runtime: Runtime, data: &Path) -> Vec<String> {
        let mut removed = Vec::new();
        if !self.on.load(Ordering::Relaxed) {
            return removed;
        }
        let (Ok(_start), Ok(_fill)) = (self.starting.try_write(), self.filling.try_lock()) else {
            return removed;
        };
        let mut stamps = Stamps::load(data);
        let now = now();
        for family in Family::ALL {
            let volume = family.volume(&container::name_prefix());
            if !unused(stamps.last_use(&volume), now)
                || volume_state(runtime, &volume) != Volume::Ours
            {
                continue;
            }
            if container::run_cmd(
                container::runtime_program(runtime),
                &["volume", "rm", "--", &volume],
                CMD_TIMEOUT,
            )
            .is_ok()
            {
                stamps.0.remove(&volume);
                stamps.1.remove(&volume);
                removed.push(volume);
            }
        }
        if !removed.is_empty() {
            let _ = stamps.save(data);
        }
        removed
    }

    pub fn set(&self, on: bool) {
        self.on.store(on, Ordering::Relaxed);
    }

    pub fn wait(&self, id: Uuid, waiting: Waiting) {
        self.waiting.lock().unwrap().insert(id, waiting);
    }

    pub fn waiting(&self, id: Uuid) -> Option<Waiting> {
        self.waiting.lock().unwrap().get(&id).copied()
    }

    pub fn forget(&self, id: Uuid) {
        self.waiting.lock().unwrap().remove(&id);
    }

    /// Which volumes a new sandbox mounts, and whether its session's agent must be filled
    /// first. The session's volume is created here when it is missing, so that the sandbox
    /// can mount it; the others are mounted only when they exist.
    pub fn plan(
        &self,
        runtime: Runtime,
        data: &Path,
        image: &ImageAgents,
        agent: Option<&str>,
    ) -> Plan {
        let mut plan = Plan::default();
        if !self.on.load(Ordering::Relaxed) || !image.glibc {
            return plan;
        }
        let prefix = container::name_prefix();
        let wanted = agent.and_then(Family::of);
        let mut stamps = Stamps::load(data);
        for family in Family::ALL {
            if image.has.contains(&family) {
                continue;
            }
            let volume = family.volume(&prefix);
            let state = volume_state(runtime, &volume);
            let stamp = stamps.get(&volume);
            if !mounts(Some(family) == wanted, state, stamp) {
                continue;
            }
            if Some(family) == wanted {
                let fill = decide(false, state == Volume::Ours, stamp, now());
                if state == Volume::Missing && create_volume(runtime, family, &volume).is_err() {
                    continue;
                }
                if fill != Fill::No {
                    plan.wait = Some(Waiting {
                        family,
                        refresh: fill == Fill::Refresh,
                    });
                }
            }
            plan.mounts.push(Mount { family, volume });
        }
        // What the sweep of unused installs reads, written into the record as it is now: a fill
        // may have finished meanwhile. A record that cannot be saved only makes an install look
        // older: it is filled again sooner.
        if !plan.mounts.is_empty() {
            let now = now();
            stamps = Stamps::load(data);
            for m in &plan.mounts {
                stamps.1.insert(m.volume.clone(), now);
            }
            let _ = stamps.save(data);
        }
        plan
    }

    /// Fills or refreshes the shared install a sandbox waits for. Nothing to do is no error; a
    /// fill its person stopped is `FillError::stopped`, whatever the fill came to.
    pub fn prepare(
        &self,
        runtime: Runtime,
        data: &Path,
        app_tag: &str,
        id: Uuid,
    ) -> Result<(), FillError> {
        let waiting = self.waiting.lock().unwrap().remove(&id);
        if self.take_stopped(id) {
            return Err(FillError::stopped());
        }
        let Some(waiting) = waiting else {
            return Ok(());
        };
        self.preparing.lock().unwrap().insert(id, waiting);
        let result = self.fill_for(runtime, data, app_tag, id, waiting);
        self.preparing.lock().unwrap().remove(&id);
        if self.take_stopped(id) {
            return Err(FillError::stopped());
        }
        result
    }

    fn fill_for(
        &self,
        runtime: Runtime,
        data: &Path,
        app_tag: &str,
        id: Uuid,
        waiting: Waiting,
    ) -> Result<(), FillError> {
        let _one = self.filling.lock().unwrap_or_else(PoisonError::into_inner);
        let helper = format!(
            "{}agent-fill-{}-{}",
            container::name_prefix(),
            waiting.family.id(),
            &Uuid::new_v4().simple().to_string()[..8]
        );
        // Named before it runs, and the stop asked after: a stop either finds the helper to
        // remove or is seen here.
        *self.current.lock().unwrap() = Some(Current {
            family: waiting.family,
            helper: helper.clone(),
            id,
        });
        let result = self.fill_turn(runtime, data, app_tag, id, waiting, &helper);
        *self.current.lock().unwrap() = None;
        result
    }

    fn fill_turn(
        &self,
        runtime: Runtime,
        data: &Path,
        app_tag: &str,
        id: Uuid,
        waiting: Waiting,
        helper: &str,
    ) -> Result<(), FillError> {
        if self.stopped.lock().unwrap().contains(&id) {
            return Err(FillError::stopped());
        }
        let volume = waiting.family.volume(&container::name_prefix());
        let mut stamps = Stamps::load(data);
        let now = now();
        // Another sandbox's start may have filled it while this one waited its turn.
        if decide(false, true, stamps.get(&volume), now) == Fill::No {
            return Ok(());
        }
        let failed = |detail: String| FillError {
            said: waiting.failed(),
            detail,
            stopped: false,
        };
        // The record loses the stamp while the helper writes: a fill cut off by a quit or a
        // crash leaves a volume that is mounted nowhere but in the next sandbox of its own
        // agent, which fills it again first.
        if stamps.0.remove(&volume).is_some() {
            stamps.save(data).map_err(failed)?;
        }
        let filled = fill(runtime, waiting.family, &volume, app_tag, now, helper);
        let detail = filled.as_ref().err().cloned();
        record_fill(data, &volume, filled.ok()).map_err(failed)?;
        detail.map_or(Ok(()), |detail| Err(failed(detail)))
    }
}

/// What the record says once a fill ended, read again (other sandboxes started meanwhile and
/// noted their use): a fill that finished, its stamp; one that failed or was stopped, none, a
/// refresh too. Such a volume may hold part of a new version, whatever the installer meant to
/// leave, so no sandbox of another agent mounts it and the next of its own agent fills it again
/// first ([`mounts`], [`decide`]).
fn record_fill(data: &Path, volume: &str, filled: Option<Stamp>) -> Result<(), String> {
    let mut stamps = Stamps::load(data);
    match filled {
        Some(stamp) => {
            stamps.0.insert(volume.to_owned(), stamp);
            stamps.save(data)
        }
        None if stamps.0.remove(volume).is_some() => stamps.save(data),
        None => Ok(()),
    }
}

/// Whether a new sandbox mounts a family's volume. The session's own agent's is mounted when
/// it is ours or can be made, because it is filled after the sandbox starts; any other only
/// after a fill this computer saw finish. A name taken by something else is never mounted.
fn mounts(wanted: bool, state: Volume, stamp: Option<&Stamp>) -> bool {
    match state {
        Volume::Other => false,
        Volume::Missing => wanted,
        Volume::Ours => wanted || stamp.is_some(),
    }
}

/// Whether a shared install goes at the app's start: no finished fill on this computer's record,
/// or none of its sandboxes mounted it for `UNUSED_AFTER`.
fn unused(last_use: Option<u64>, now: u64) -> bool {
    last_use.is_none_or(|t| now.saturating_sub(t) > UNUSED_AFTER)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Volume {
    Missing,
    /// It carries Align52's label.
    Ours,
    /// Something else has the name. It is neither filled nor mounted.
    Other,
}

fn volume_state(runtime: Runtime, volume: &str) -> Volume {
    let format = format!("{{{{index .Labels \"{LABEL_ROLE}\"}}}}");
    match container::run_cmd(
        container::runtime_program(runtime),
        &["volume", "inspect", "--format", &format, "--", volume],
        CMD_TIMEOUT,
    ) {
        Ok(out) if String::from_utf8_lossy(&out).trim() == ROLE => Volume::Ours,
        Ok(_) => Volume::Other,
        Err(_) => Volume::Missing,
    }
}

/// Pure argv builder for creating an agent family's volume.
pub fn build_volume_args(runtime: Runtime, family: Family, volume: &str) -> Vec<String> {
    vec![
        container::runtime_program(runtime).into(),
        "volume".into(),
        "create".into(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ROLE}={ROLE}"),
        "--label".into(),
        format!("{LABEL_AGENT}={}", family.id()),
        volume.into(),
    ]
}

fn create_volume(runtime: Runtime, family: Family, volume: &str) -> Result<(), String> {
    let args = build_volume_args(runtime, family, volume);
    let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
    container::run_cmd(&args[0], &rest, CMD_TIMEOUT).map(|_| ())
}

/// What the helper runs, with the mount, the agent and the time as `$1` to `$3`: the maker's
/// installer with the volume as its home, everything readable by all (a sandbox's root has no
/// capabilities, and a sandbox may run as any user), then the stamp. What the installer prints
/// stays in the helper but its last lines when it fails: the core reads only so much of it.
/// The helper's root has no capabilities, so `tar` must not give files the owner the archive
/// names (Codex's does, and failed with "Cannot change ownership"). Each step is written to
/// `STEP_FILE` before it runs, for `Shared::progress`.
fn fill_script(family: Family) -> String {
    let installer = stand_in().unwrap_or_else(|| family.installer().to_owned());
    format!(
        r#"set -euo pipefail
export HOME="$1" TAR_OPTIONS=--no-same-owner
cd "$HOME"
# Google's installer skips an existing binary. Stage on the same volume so a
# failed refresh leaves the previous version usable until the check passes.
if [ "$2" = agy ]; then
    stage=$(mktemp -d "$1/.agy.XXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    HOME="$stage"
fi
echo download > {STEP_FILE}
if ! ( {installer} ) >/tmp/align52-install.log 2>&1; then tail -n 5 /tmp/align52-install.log >&2; exit 1; fi
echo check > {STEP_FILE}
if [ "$2" = codex ] || [ "$2" = agy ]; then
    cp /etc/ssl/certs/ca-certificates.crt "$HOME/roots.crt.new"
    mv "$HOME/roots.crt.new" "$HOME/roots.crt"
fi
version=$("$HOME/{program}" --version 2>/dev/null | head -n 1 | tr -cd '[:alnum:] ._()+-' | cut -c1-64)
[ -n "$version" ]
echo finish > {STEP_FILE}
if [ "$2" = agy ]; then
    mkdir -p "$1/.local/bin"
    chmod 755 "$HOME/{program}"
    mv "$HOME/roots.crt" "$1/roots.crt"
    mv "$HOME/{program}" "$1/{program}"
    HOME="$1"
fi
chmod -R a+rX "$HOME"
printf 'agent=%s\nversion=%s\nfilled=%s\n' "$2" "$version" "$3" > "$HOME/{STAMP_FILE}"
chmod a+r "$HOME/{STAMP_FILE}"
printf '{STAMP_MARK}\n'
cat "$HOME/{STAMP_FILE}"
"#,
        program = family.program(),
    )
}

/// A test's stand-in for the makers' installers, so a fill can be stopped with no download.
#[cfg(test)]
static STAND_IN: Mutex<Option<String>> = Mutex::new(None);

#[cfg(test)]
fn stand_in() -> Option<String> {
    STAND_IN.lock().unwrap().clone()
}

#[cfg(not(test))]
fn stand_in() -> Option<String> {
    None
}

/// Pure argv builder for the helper container that fills a volume. It is the only container
/// here with the runtime's ordinary network, and it mounts the one volume and nothing else.
pub fn build_fill_args(
    runtime: Runtime,
    family: Family,
    volume: &str,
    app_tag: &str,
    helper: &str,
    now: u64,
) -> Vec<String> {
    let mount = family.mount();
    vec![
        container::runtime_program(runtime).into(),
        "run".into(),
        "--log-driver=none".into(),
        "--rm".into(),
        "--name".into(),
        helper.into(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ROLE}={ROLE}"),
        "--label".into(),
        format!("{LABEL_APP}={app_tag}"),
        "--label".into(),
        format!("{LABEL_AGENT}={}", family.id()),
        "--cap-drop=ALL".into(),
        "--security-opt=no-new-privileges:true".into(),
        "--pids-limit=1024".into(),
        "-v".into(),
        format!("{volume}:{mount}"),
        "-e".into(),
        format!("HOME={mount}"),
        "--entrypoint".into(),
        "bash".into(),
        HELPER_IMAGE.into(),
        "-c".into(),
        fill_script(family),
        "align52-agents".into(),
        mount,
        family.id().into(),
        now.to_string(),
    ]
}

fn fill(
    runtime: Runtime,
    family: Family,
    volume: &str,
    app_tag: &str,
    now: u64,
    helper: &str,
) -> Result<Stamp, String> {
    // A helper of an app that quit mid-fill still runs in the runtime: two installers must not
    // write the same volume.
    let leftover = format!(
        "name=^{}agent-fill-{}-",
        container::name_prefix(),
        family.id()
    );
    let role = format!("label={LABEL_ROLE}={ROLE}");
    if let Ok(out) = container::run_cmd(
        container::runtime_program(runtime),
        &["ps", "-aq", "--filter", &leftover, "--filter", &role],
        CMD_TIMEOUT,
    ) {
        for old in String::from_utf8_lossy(&out).split_whitespace() {
            let _ = container::remove_container(runtime, old);
        }
    }
    let args = build_fill_args(runtime, family, volume, app_tag, helper, now);
    let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
    let out = container::run_cmd(&args[0], &rest, FILL_TIMEOUT).inspect_err(|_| {
        // A helper stopped at its time limit is still running in the runtime.
        let _ = container::remove_container(runtime, helper);
    })?;
    Stamp::read(&String::from_utf8_lossy(&out), family, now)
        .ok_or_else(|| "The helper did not report what it installed.".to_owned())
}

/// This computer's record of the volumes it filled, and when a sandbox last mounted each, by
/// volume name.
#[derive(Default)]
struct Stamps(HashMap<String, Stamp>, HashMap<String, u64>);

#[derive(Serialize, Deserialize)]
struct StampsFile {
    v: u8,
    volumes: HashMap<String, Stamp>,
    #[serde(default)]
    used: HashMap<String, u64>,
}

impl Stamps {
    fn path(data: &Path) -> PathBuf {
        data.join("sandbox").join("agent-volumes.json")
    }

    /// A record that is missing or unreadable is an empty one: the volume is filled again.
    fn load(data: &Path) -> Self {
        let read = || -> Option<StampsFile> {
            serde_json::from_reader(fs::File::open(Self::path(data)).ok()?).ok()
        };
        read()
            .filter(|file| file.v == 1)
            .map(|file| Self(file.volumes, file.used))
            .unwrap_or_default()
    }

    fn get(&self, volume: &str) -> Option<&Stamp> {
        self.0.get(volume)
    }

    /// When a sandbox last mounted a finished install, or its fill finished; none without one.
    fn last_use(&self, volume: &str) -> Option<u64> {
        let filled = self.0.get(volume)?.filled;
        Some(self.1.get(volume).map_or(filled, |&used| used.max(filled)))
    }

    fn save(&self, data: &Path) -> Result<(), String> {
        let path = Self::path(data);
        let dir = path.parent().unwrap_or(data);
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(dir)?;
            let mut next = tempfile::NamedTempFile::new_in(dir)?;
            let file = StampsFile {
                v: 1,
                volumes: self.0.clone(),
                used: self.1.clone(),
            };
            serde_json::to_writer(&mut next, &file)?;
            next.write_all(b"\n")?;
            next.persist(&path).map_err(|e| e.error)?;
            Ok(())
        };
        write().map_err(|_| "The record of the sandbox agents could not be saved.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 24 * 60 * 60;

    fn stamp(filled: u64) -> Stamp {
        Stamp {
            agent: "claude".into(),
            version: "2.1.346 (Claude Code)".into(),
            filled,
            codex_roots: false,
        }
    }

    #[test]
    fn codex_installs_without_roots_refresh_once_even_when_recent() {
        let old: Stamp =
            serde_json::from_str(r#"{"agent":"codex","version":"0.178.0","filled":77}"#).unwrap();
        assert_eq!(decide(false, true, Some(&old), 78), Fill::Refresh);
        let fresh = Stamp::read(
            "A52 STAMP\nagent=codex\nversion=0.179.0\nfilled=78",
            Family::Codex,
            78,
        )
        .unwrap();
        assert_eq!(decide(false, true, Some(&fresh), 79), Fill::No);
        assert!(fill_script(Family::Codex).contains("cp /etc/ssl/certs/ca-certificates.crt"));
    }

    #[test]
    fn a_fill_is_due_when_the_volume_is_missing_or_older_than_seven_days() {
        let now = 100 * DAY;
        // The image's own agent is left alone, whatever the volume holds.
        assert_eq!(decide(true, false, None, now), Fill::No);
        assert_eq!(decide(true, true, Some(&stamp(0)), now), Fill::No);
        // No volume, or one this computer never finished filling.
        assert_eq!(decide(false, false, None, now), Fill::First);
        assert_eq!(decide(false, true, None, now), Fill::First);
        assert_eq!(decide(false, false, Some(&stamp(now)), now), Fill::First);
        // Fresh up to seven days, then refreshed.
        assert_eq!(decide(false, true, Some(&stamp(now)), now), Fill::No);
        let week = now - REFRESH_AFTER;
        assert_eq!(decide(false, true, Some(&stamp(week)), now), Fill::No);
        assert_eq!(
            decide(false, true, Some(&stamp(week - 1)), now),
            Fill::Refresh
        );
        // A clock set back does not start a download.
        assert_eq!(decide(false, true, Some(&stamp(now + DAY)), now), Fill::No);
    }

    #[test]
    fn the_helper_runs_the_makers_installer_on_the_volume_alone() {
        for (family, url, shell) in [
            (Family::Claude, "https://claude.ai/install.sh", "bash"),
            (Family::Codex, "https://chatgpt.com/codex/install.sh", "sh"),
            (Family::OpenCode, "https://opencode.ai/v2/install", "bash"),
            (
                Family::Antigravity,
                "https://antigravity.google/cli/install.sh",
                "bash",
            ),
        ] {
            let installer = format!(
                "installer=$(mktemp /tmp/align52-installer.XXXXXX) && trap 'rm -f \"$installer\"' EXIT && curl -fsSL --proto =https --proto-redir =https --tlsv1.2 -o \"$installer\" {url} && {shell} \"$installer\""
            );
            let volume = family.volume("a52rt-sb-");
            let args = build_fill_args(Runtime::Docker, family, &volume, "0123", "helper", 77);
            let mount = family.mount();
            assert_eq!(args[..2], ["docker", "run"]);
            assert!(args.contains(&"--rm".into()));
            assert!(args.contains(&"--cap-drop=ALL".into()));
            assert!(args.contains(&format!("HOME={mount}")));
            // One mount, writable, at the path every sandbox mounts it at; no folder of this
            // computer, no socket, and the runtime's own network.
            let mounts: Vec<_> = args.windows(2).filter(|a| a[0] == "-v").collect();
            assert_eq!(mounts.len(), 1);
            assert_eq!(
                mounts[0][1],
                format!("a52rt-sb-agent-{}:{mount}", family.id())
            );
            assert!(!args.iter().any(|a| a.starts_with("--network")));
            assert!(!args.iter().any(|a| a.contains(".sock")));
            let at = args.iter().position(|a| a == HELPER_IMAGE).unwrap();
            assert_eq!(args[at - 2..at], ["--entrypoint", "bash"]);
            assert_eq!(args[at + 1], "-c");
            let script = &args[at + 2];
            assert!(
                script
                    .lines()
                    .any(|line| line.starts_with(&format!("if ! ( {installer} ) >/tmp/")))
            );
            assert!(script.contains("chmod -R a+rX \"$HOME\""));
            assert!(script.contains(STAMP_FILE));
            assert_eq!(
                args[at + 4..],
                [mount, family.id().to_owned(), "77".to_owned()]
            );
        }
        assert_eq!(
            build_volume_args(Runtime::Podman, Family::Codex, "align52-sb-agent-codex"),
            [
                "podman",
                "volume",
                "create",
                "--label",
                "com.align52.sandbox=1",
                "--label",
                "com.align52.sandbox.role=agents",
                "--label",
                "com.align52.sandbox.agent=codex",
                "align52-sb-agent-codex",
            ]
        );
    }

    #[test]
    fn a_stamp_is_read_only_after_the_mark_and_only_for_this_fill() {
        let printed = "installer says agent=codex\nA52 STAMP\nagent=claude\nversion=2.1.346 (Claude Code)\nfilled=77\n";
        let read = Stamp::read(printed, Family::Claude, 77).unwrap();
        assert_eq!(
            (read.agent.as_str(), read.version.as_str(), read.filled),
            ("claude", "2.1.346 (Claude Code)", 77)
        );
        assert_eq!(Stamp::read(printed, Family::Codex, 77), None);
        assert_eq!(Stamp::read(printed, Family::Claude, 78), None);
        assert_eq!(
            Stamp::read("agent=claude\nversion=1\nfilled=77\n", Family::Claude, 77),
            None
        );
        let odd = "A52 STAMP\nagent=claude\nversion=1;rm\nfilled=77\n";
        assert_eq!(Stamp::read(odd, Family::Claude, 77), None);
    }

    #[test]
    fn the_record_of_filled_volumes_survives_a_restart_and_a_broken_file() {
        let data = tempfile::tempdir().unwrap();
        assert!(
            Stamps::load(data.path())
                .get("align52-sb-agent-claude")
                .is_none()
        );
        let mut stamps = Stamps::default();
        stamps.0.insert("align52-sb-agent-claude".into(), stamp(5));
        stamps.save(data.path()).unwrap();
        let again = Stamps::load(data.path());
        assert_eq!(again.get("align52-sb-agent-claude"), Some(&stamp(5)));
        fs::write(Stamps::path(data.path()), b"{").unwrap();
        assert!(
            Stamps::load(data.path())
                .get("align52-sb-agent-claude")
                .is_none()
        );
        // A record from before use times were kept still reads.
        fs::write(
            Stamps::path(data.path()),
            br#"{"v":1,"volumes":{"align52-sb-agent-claude":{"agent":"claude","version":"2.1.346 (Claude Code)","filled":5}}}"#,
        )
        .unwrap();
        let old = Stamps::load(data.path());
        assert_eq!(old.last_use("align52-sb-agent-claude"), Some(5));
    }

    #[test]
    fn an_install_goes_after_thirty_days_unused_or_when_its_fill_never_finished() {
        let now = 100 * DAY;
        let volume = "align52-sb-agent-claude";
        let mut stamps = Stamps::default();
        // A fill cut off by a crash leaves no stamp: nothing on record, so it goes.
        stamps.1.insert(volume.into(), now);
        assert_eq!(stamps.last_use(volume), None);
        assert!(unused(stamps.last_use(volume), now));
        // Filled long ago, mounted by a sandbox yesterday: it stays.
        stamps.0.insert(volume.into(), stamp(now - 60 * DAY));
        stamps.1.insert(volume.into(), now - DAY);
        assert!(!unused(stamps.last_use(volume), now));
        // Mounted last 31 days ago: it goes; 30 days: it stays.
        stamps.1.insert(volume.into(), now - 31 * DAY);
        assert!(unused(stamps.last_use(volume), now));
        stamps.1.insert(volume.into(), now - 30 * DAY);
        assert!(!unused(stamps.last_use(volume), now));
        // A refresh counts as use.
        stamps.0.insert(volume.into(), stamp(now - 2 * DAY));
        assert_eq!(stamps.last_use(volume), Some(now - 2 * DAY));
    }

    /// Against a real Docker with a throwaway prefix:
    /// `A52RT_SANDBOX_PREFIX=a52dev-sbx2-` and `cargo test --lib against_docker -- --ignored`.
    #[test]
    #[ignore = "needs Docker and a throwaway prefix"]
    fn the_sweep_of_unused_installs_against_docker() {
        let prefix = container::name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let (rt, docker) = (Runtime::Docker, "docker");
        let data = tempfile::tempdir().unwrap();
        let [claude, codex, opencode, agy] = Family::ALL.map(|f| f.volume(&prefix));
        for family in Family::ALL {
            create_volume(rt, family, &family.volume(&prefix)).unwrap();
        }
        let now = now();
        let old = |agent: &str| Stamp {
            agent: agent.into(),
            version: "1.0.0".into(),
            filled: now - 40 * DAY,
            codex_roots: false,
        };
        let mut stamps = Stamps::default();
        stamps.0.insert(claude.clone(), old("claude"));
        stamps.0.insert(codex.clone(), old("codex"));
        stamps.1.insert(codex.clone(), now - DAY);
        stamps.save(data.path()).unwrap();
        // A running sandbox mounts Claude Code's install, and has an anonymous volume of its own.
        let holder = format!("{prefix}holder");
        let mount = format!("{claude}:/opt/align52/agents/claude:ro,nocopy");
        container::run_cmd(
            docker,
            &[
                "run",
                "-d",
                "--rm",
                "--name",
                &holder,
                "-v",
                &mount,
                "-v",
                "/scratch",
                "--entrypoint",
                "sleep",
                HELPER_IMAGE,
                "600",
            ],
            CMD_TIMEOUT,
        )
        .unwrap();
        let anonymous = container::run_cmd(
            docker,
            &[
                "inspect",
                "--format",
                "{{range .Mounts}}{{if eq .Destination \"/scratch\"}}{{.Name}}{{end}}{{end}}",
                "--",
                &holder,
            ],
            CMD_TIMEOUT,
        )
        .map(|out| String::from_utf8_lossy(&out).trim().to_owned())
        .unwrap();
        assert!(!anonymous.is_empty());

        let shared = Shared::default();
        shared.set(true);
        // Never finished: gone. In use: refused. Used yesterday: kept.
        assert_eq!(shared.sweep(rt, data.path()), [opencode, agy]);
        assert_eq!(volume_state(rt, &claude), Volume::Ours);
        assert_eq!(volume_state(rt, &codex), Volume::Ours);

        container::remove_container(rt, &holder).unwrap();
        let exists = |v: &str| {
            container::run_cmd(docker, &["volume", "inspect", "--", v], CMD_TIMEOUT).is_ok()
        };
        // The container went with its anonymous volume; the named install stays.
        assert!(!exists(&anonymous));
        assert!(exists(&claude));
        // Nothing mounts it now, and none of this computer's sandboxes did for 40 days.
        assert_eq!(shared.sweep(rt, data.path()), std::slice::from_ref(&claude));
        let left = Stamps::load(data.path());
        assert!(left.get(&claude).is_none() && left.get(&codex).is_some());
        assert!(shared.sweep(rt, data.path()).is_empty());
        container::run_cmd(docker, &["volume", "rm", "--", &codex], CMD_TIMEOUT).unwrap();
    }

    #[test]
    fn a_fill_tells_its_step_and_the_bytes_so_far_and_nothing_else() {
        assert_eq!(
            Progress::parse("download\n86016\t/opt/align52/agents/claude\n"),
            Some(Progress {
                step: "download".into(),
                bytes: Some(86016 * 1024),
            })
        );
        assert_eq!(
            Progress::parse("check\n"),
            Some(Progress {
                step: "check".into(),
                bytes: None,
            })
        );
        // Before the script's first step, or anything else: nothing.
        assert_eq!(Progress::parse("\n4\t/opt\n"), None);
        assert_eq!(Progress::parse("50 %\n"), None);
        let script = fill_script(Family::Codex);
        let steps: Vec<_> = ["download", "check", "finish"]
            .map(|s| script.find(&format!("echo {s} > {STEP_FILE}")).unwrap())
            .into();
        assert!(steps.is_sorted());
    }

    /// A stopped fill against a real Docker, with a stand-in installer that writes 40 MB and then
    /// waits: `A52RT_SANDBOX_PREFIX=a52dev-sbx2-` and `cargo test --lib against_docker -- --ignored`.
    #[test]
    #[ignore = "needs Docker and a throwaway prefix"]
    fn a_stopped_fill_against_docker() {
        let prefix = container::name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let (rt, docker) = (Runtime::Docker, "docker");
        *STAND_IN.lock().unwrap() =
            Some("head -c 41943040 /dev/zero > \"$HOME/part\"; sleep 600".into());
        let data = tempfile::tempdir().unwrap();
        let volume = Family::Claude.volume(&prefix);
        create_volume(rt, Family::Claude, &volume).unwrap();
        let shared = std::sync::Arc::new(Shared::default());
        shared.set(true);
        let first = Waiting {
            family: Family::Claude,
            refresh: false,
        };
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        // Two sandboxes mount the half install while it is filled, as their plans have them.
        let mount = format!("{volume}:/opt/align52/agents/claude:ro,nocopy");
        let sandboxes = [format!("{prefix}sb-a"), format!("{prefix}sb-b")];
        for name in &sandboxes {
            container::run_cmd(
                docker,
                &[
                    "run",
                    "-d",
                    "--rm",
                    "--name",
                    name,
                    "-v",
                    &mount,
                    "--entrypoint",
                    "sleep",
                    HELPER_IMAGE,
                    "600",
                ],
                CMD_TIMEOUT,
            )
            .unwrap();
        }
        let helpers = || {
            let filter = format!("name=^{prefix}agent-fill-claude-");
            container::run_cmd(docker, &["ps", "-aq", "--filter", &filter], CMD_TIMEOUT)
                .map(|out| String::from_utf8_lossy(&out).split_whitespace().count())
                .unwrap()
        };
        let prepare = |id: Uuid| {
            let (shared, data) = (shared.clone(), data.path().to_owned());
            shared.wait(id, first);
            std::thread::spawn(move || shared.prepare(rt, &data, "a52dev", id))
        };
        let first_fill = prepare(a);
        // The progress says the step and grows to the stand-in's 40 MB.
        let mut seen = None;
        for _ in 0..120 {
            seen = shared.progress(rt, a).filter(|p| p.bytes >= Some(40 << 20));
            if seen.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        assert_eq!(seen.unwrap().step, "download");
        let second_fill = prepare(b);
        std::thread::sleep(Duration::from_millis(500));
        // B waits its turn and is told the same fill's progress.
        assert_eq!(
            shared.progress(rt, b).map(|p| p.step),
            Some("download".into())
        );

        assert_eq!(shared.stop(rt, a), Some(first));
        assert!(first_fill.join().unwrap().unwrap_err().stopped);
        // B is not stopped with it: it takes its turn and fills from the start itself.
        let mut b_fills = false;
        for _ in 0..60 {
            b_fills = shared
                .current
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|c| c.id == b);
            if b_fills && helpers() == 1 {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        assert!(b_fills);
        // A's end: its container goes, and B still mounts the half install, so it stays.
        container::remove_container(rt, &sandboxes[0]).unwrap();
        assert!(!shared.discard(rt, data.path(), first));

        assert_eq!(shared.stop(rt, b), Some(first));
        assert!(second_fill.join().unwrap().unwrap_err().stopped);
        assert_eq!(helpers(), 0);
        container::remove_container(rt, &sandboxes[1]).unwrap();
        // Nothing half counts as filled, the half install is thrown away, and nothing is held.
        assert!(Stamps::load(data.path()).get(&volume).is_none());
        assert!(shared.discard(rt, data.path(), first));
        assert_eq!(volume_state(rt, &volume), Volume::Missing);
        assert!(shared.starting.try_write().is_ok() && shared.filling.try_lock().is_ok());
        assert!(
            shared.preparing.lock().unwrap().is_empty() && shared.current.lock().unwrap().is_none()
        );
        // The next start fills again: its plan makes the volume and waits for a first fill.
        let plan = shared.plan(
            rt,
            data.path(),
            &ImageAgents {
                glibc: true,
                has: Vec::new(),
            },
            Some("claude"),
        );
        assert_eq!(plan.wait, Some(first));
        assert_eq!(volume_state(rt, &volume), Volume::Ours);
        *STAND_IN.lock().unwrap() = None;
        container::run_cmd(docker, &["volume", "rm", "--", &volume], CMD_TIMEOUT).unwrap();
    }

    #[test]
    fn the_sweep_waits_for_no_start_and_touches_nothing_while_one_is_under_way() {
        let data = tempfile::tempdir().unwrap();
        let shared = Shared::default();
        // Off: a manager made by a test asks the runtime nothing.
        assert!(shared.sweep(Runtime::Docker, data.path()).is_empty());
        shared.set(true);
        let start = shared.starting();
        assert!(shared.sweep(Runtime::Docker, data.path()).is_empty());
        drop(start);
        let fill = shared.filling.lock().unwrap();
        assert!(shared.sweep(Runtime::Docker, data.path()).is_empty());
        drop(fill);
    }

    #[test]
    fn the_probe_line_names_the_libc_and_the_agents_an_image_has() {
        let debian = ImageAgents::parse("HAS glibc claude opencode agy\nIMG 1000 1000 /home/dev\n");
        assert!(debian.glibc);
        assert_eq!(
            debian.has,
            [Family::Claude, Family::OpenCode, Family::Antigravity]
        );
        let alpine = ImageAgents::parse("HAS musl\nROOT 0 0 /root\n");
        assert!(!alpine.glibc && alpine.has.is_empty());
        // An image whose probe says nothing gets nothing.
        assert_eq!(
            ImageAgents::parse("ROOT 0 0 /root\n"),
            ImageAgents::default()
        );
        assert_eq!(Family::of("agy"), Some(Family::Antigravity));
        assert_eq!(Family::of("pi"), None);
    }

    #[test]
    fn a_sandbox_without_shared_installs_plans_nothing() {
        let data = tempfile::tempdir().unwrap();
        let shared = Shared::default();
        let image = ImageAgents {
            glibc: true,
            has: Vec::new(),
        };
        // Off, as a manager starts: no runtime is asked anything.
        let plan = shared.plan(Runtime::Docker, data.path(), &image, Some("claude"));
        assert!(plan.mounts.is_empty() && plan.wait.is_none());
        // An Alpine image keeps what it has.
        shared.set(true);
        let alpine = ImageAgents::default();
        let plan = shared.plan(Runtime::Docker, data.path(), &alpine, Some("claude"));
        assert!(plan.mounts.is_empty() && plan.wait.is_none());
    }

    #[test]
    fn a_volume_whose_fill_never_finished_is_mounted_only_where_it_is_filled_again() {
        let done = stamp(5);
        // The session's own agent: mounted to be filled after the start, unless the name is
        // someone else's.
        assert!(mounts(true, Volume::Missing, None));
        assert!(mounts(true, Volume::Ours, None));
        assert!(mounts(true, Volume::Ours, Some(&done)));
        assert!(!mounts(true, Volume::Other, Some(&done)));
        // Another agent's: only after a fill this computer saw finish. A fill cut off by a
        // quit leaves no stamp in the record, so its half volume is not mounted here...
        assert!(mounts(false, Volume::Ours, Some(&done)));
        assert!(!mounts(false, Volume::Ours, None));
        assert!(!mounts(false, Volume::Missing, Some(&done)));
        assert!(!mounts(false, Volume::Other, Some(&done)));
        // ...and the next start of its own agent fills it again.
        assert_eq!(decide(false, true, None, 10 * DAY), Fill::First);
    }

    #[test]
    fn the_helper_never_needs_to_change_an_owner() {
        // The helper has no capabilities; Codex's archive names owners (uid 1001).
        for family in Family::ALL {
            let script = fill_script(family);
            assert_eq!(
                script.lines().nth(1),
                Some("export HOME=\"$1\" TAR_OPTIONS=--no-same-owner")
            );
        }
    }

    #[test]
    fn a_failed_fill_is_said_in_one_sentence() {
        let first = Waiting {
            family: Family::Claude,
            refresh: false,
        };
        assert_eq!(
            first.failed(),
            "Claude Code could not be made ready for sandboxes, so this sandbox starts without it."
        );
        let refresh = Waiting {
            family: Family::OpenCode,
            refresh: true,
        };
        assert_eq!(
            refresh.failed(),
            "OpenCode for sandboxes could not be refreshed, so this sandbox uses the copy it already had."
        );
    }

    #[test]
    fn a_refresh_that_did_not_finish_leaves_no_stamp_so_its_volume_is_filled_again_before_use() {
        let dir = tempfile::tempdir().unwrap();
        let volume = Family::Claude.volume("a52dev-test-");
        let old = Stamp {
            agent: "claude".into(),
            version: "2.0.0".into(),
            filled: now() - 8 * 24 * 3600,
            codex_roots: false,
        };
        let mut stamps = Stamps::load(dir.path());
        stamps.0.insert(volume.clone(), old);
        stamps.save(dir.path()).unwrap();
        // Stopped or failed: whatever the old copy was, the record no longer vouches for it.
        record_fill(dir.path(), &volume, None).unwrap();
        let after = Stamps::load(dir.path());
        assert!(!after.0.contains_key(&volume));
        assert!(
            !mounts(false, Volume::Ours, after.0.get(&volume)),
            "no sandbox of another agent mounts it"
        );
        assert_eq!(
            decide(false, true, after.0.get(&volume), now()),
            Fill::First,
            "its own fills it first"
        );
        // A fill that finished is stamped.
        let new = Stamp {
            agent: "claude".into(),
            version: "2.1.0".into(),
            filled: now(),
            codex_roots: false,
        };
        record_fill(dir.path(), &volume, Some(new.clone())).unwrap();
        assert_eq!(Stamps::load(dir.path()).0.get(&volume), Some(&new));
    }

    #[test]
    fn a_stop_names_the_other_sandboxes_that_would_fill_from_the_start() {
        let shared = Shared::default();
        let (a, b, c, d) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let claude = Waiting {
            family: Family::Claude,
            refresh: false,
        };
        let codex = Waiting {
            family: Family::Codex,
            refresh: false,
        };
        shared.preparing.lock().unwrap().insert(a, claude);
        *shared.current.lock().unwrap() = Some(Current {
            family: Family::Claude,
            helper: "a52dev-test-fill".into(),
            id: a,
        });
        assert_eq!(shared.others_waiting(a), 0, "nobody else waits");
        // C waits for another agent: it is not held up by A's fill.
        shared.waiting.lock().unwrap().insert(c, codex);
        assert_eq!(shared.others_waiting(a), 0);
        // B waits its turn for the same agent, and D's start planned the same fill.
        shared.preparing.lock().unwrap().insert(b, claude);
        shared.waiting.lock().unwrap().insert(d, claude);
        assert_eq!(shared.others_waiting(a), 2);
        assert_eq!(
            shared.others_waiting(b),
            0,
            "B only waits for A's fill: its stop restarts nothing"
        );
        // D's person stopped it already: it fills nothing.
        shared.stopped.lock().unwrap().insert(d);
        assert_eq!(shared.others_waiting(a), 1);
    }

    #[test]
    fn shared_fill_enforces_https_and_downloads_to_file_before_shell() {
        for family in Family::ALL {
            let cmd = family.installer();
            assert!(cmd.contains("--proto =https"), "{cmd}");
            assert!(cmd.contains("--proto-redir =https"), "{cmd}");
            assert!(cmd.contains("--tlsv1.2"), "{cmd}");
            assert!(!cmd.contains("| bash") && !cmd.contains("| sh"), "{cmd}");
            assert!(cmd.contains("-o "), "{cmd}");
        }
    }

    #[test]
    fn the_helper_image_is_pinned_by_sha256_digest() {
        let Some((name, digest)) = HELPER_IMAGE.split_once("@sha256:") else {
            panic!("HELPER_IMAGE must be pinned by @sha256: digest: {HELPER_IMAGE}");
        };
        assert!(!name.is_empty());
        assert_eq!(digest.len(), 64, "{HELPER_IMAGE}");
        assert!(
            digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
            "{HELPER_IMAGE}"
        );
    }
}
