//! The one sign-in an agent keeps for every sandbox (design/agent-setup/NOTES.md, section 7, "One
//! sign-in for every sandbox").
//!
//! A sandbox's home is thrown away with it, and so is the agent's folder in it: its settings,
//! its hooks, its trust of a folder, its conversations. Only the agent's sign-in file is kept, in
//! one named volume of Align52's per agent and runtime, so that a person signs in once and every
//! later sandbox of that agent is signed in. Nothing else that comes from one sandbox is ever read
//! in another as configuration. The agent writes the file itself, with its maker's flow; Align52
//! creates the place, gives it to the sandbox's user, checks at a sandbox's start what is in it
//! without opening anything, and removes it when the person says so. No code here or elsewhere
//! opens a file in it.
//!
//! | Agent | Its sign-in file | How it reaches the place | Shown without any sign-in (2.1.347; 0.177.4) |
//! | --- | --- | --- | --- |
//! | Claude Code | `.credentials.json` | `CLAUDE_SECURESTORAGE_CONFIG_DIR`, its own variable for where its sign-in is stored, apart from its configuration folder | signed in from a fresh folder; a renewal writes the place's file (a new file renamed over it, its locks beside it); a `settings.json` in the place is never read; its sign-out removes the place's file |
//! | Codex | `auth.json` | a link from its own home, `~/.codex/auth.json`, to the place's file | signed in through the link; a save writes the place's file and keeps the link (`storage_file.rs`: "Symlinks retain their target"), its lock `auth.json.lock` beside it; its sign-out removes the link only |
//!
//! A link does not work for Claude Code: its renewal replaced the link with a file of the
//! sandbox's own, and the place kept the old sign-in.
//!
//! Two sandboxes share the place only when they are of one project: a program in one could
//! otherwise turn the file into a link while the other runs, and make that one's agent read a file
//! of the other project as its sign-in and write it back into the place (Claude Code keeps what it
//! read), or write its sign-in over a file of the other project (Codex follows links). A sandbox
//! started while one of another project has the place open gets none, and its agent asks to sign
//! in for that sandbox alone. A sandbox that has the place to itself removes, before any program
//! of the project runs, everything in it but a sound sign-in file.
//!
//! OpenCode, Pi and Antigravity get none: OpenCode's maker documents moving a sign-in with
//! `opencode auth export` and `import`, which would pass it through Align52; Pi's says not to
//! mount its folder; Antigravity keeps its sign-in in the system keyring only.

use std::collections::HashMap;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::Duration;

use align52_proto::target::Runtime;
use align52_proto::{SandboxNetwork, Uuid};

use super::agents::{Family, HELPER_IMAGE, LABEL_AGENT};
use super::container::{self, LABEL_APP, LABEL_ROLE, LABEL_SANDBOX, ResolvedUser};

/// The role label of a kept place.
pub const ROLE: &str = "signin";
/// The project of a sandbox that has a kept place mounted.
pub const LABEL_PROJECT: &str = "com.align52.sandbox.project";
const CMD_TIMEOUT: Duration = Duration::from_secs(30);
const OWNER_TIMEOUT: Duration = Duration::from_secs(120);
/// The largest file a start takes as a sign-in: Claude Code's holds a few tokens, Codex's a few
/// more; a larger one is not a sign-in.
const MOST: u64 = 1 << 20;
/// What a sandbox's start leaves in its home once its kept places are checked.
pub(super) const CHECKED: &str = ".align52-signin-checked";

/// An agent whose own program can keep its sign-in, and only that, outside its folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Agent {
    Claude,
    Codex,
}

impl Agent {
    pub const ALL: [Self; 2] = [Self::Claude, Self::Codex];

    /// The agent of a shared install's family; none for one whose maker documents no such folder.
    pub fn of(family: Family) -> Option<Self> {
        match family {
            Family::Claude => Some(Self::Claude),
            Family::Codex => Some(Self::Codex),
            Family::OpenCode => None,
        }
    }

    /// The agent as the app names it (`core/src/agents.rs`).
    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn of_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|agent| agent.id() == id)
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
        }
    }

    /// The volume's name, one per agent on this computer's runtime: the app's sandbox prefix,
    /// so a test's carry the test's.
    pub fn volume(self, prefix: &str) -> String {
        format!("{prefix}signin-{}", self.id())
    }

    /// Where the place is mounted in every sandbox.
    pub fn folder(self) -> &'static str {
        match self {
            Self::Claude => "/opt/align52/signin/claude",
            Self::Codex => "/opt/align52/signin/codex",
        }
    }

    /// The one file in the place the agent reads and writes: its sign-in, under its own name.
    pub fn file(self) -> &'static str {
        match self {
            Self::Claude => ".credentials.json",
            Self::Codex => "auth.json",
        }
    }

    /// The agent's own variable that puts its sign-in, and nothing else of it, in the place:
    /// Claude Code's program names `CLAUDE_SECURESTORAGE_CONFIG_DIR` for where it stores its
    /// sign-in, apart from its configuration folder. Codex has none and gets a link.
    pub fn variable(self) -> Option<&'static str> {
        match self {
            Self::Claude => Some("CLAUDE_SECURESTORAGE_CONFIG_DIR"),
            Self::Codex => None,
        }
    }

    /// Where in the sandbox's own home a link to the place's file stands for the agent's own.
    fn link(self) -> Option<&'static str> {
        match self {
            Self::Claude => None,
            Self::Codex => Some(".codex/auth.json"),
        }
    }
}

/// One kept place mounted into a sandbox.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    pub agent: Agent,
    pub volume: String,
    /// The sandbox's project ([`project_key`]), on its container's label.
    pub project: String,
    /// No other sandbox has the place open: its start may clear it.
    pub alone: bool,
}

/// The agents a sandbox runs that keep their sign-in, each once: those it gets from a shared
/// install and those its image brings. A sandbox without such an agent gets no place, nor does
/// one without a network: no sign-in can be made or used there, and its way out carries nothing.
pub fn wanted(network: SandboxNetwork, families: impl IntoIterator<Item = Family>) -> Vec<Agent> {
    let mut agents = Vec::new();
    if network == SandboxNetwork::None {
        return agents;
    }
    for agent in families.into_iter().filter_map(Agent::of) {
        if !agents.contains(&agent) {
            agents.push(agent);
        }
    }
    agents
}

/// A project as the labels of its sandboxes name it: its repository's folder, made short and
/// unreadable. Sandboxes of one project are given its worktrees, so they run one project's code.
pub fn project_key(repo: &Path) -> String {
    let mut hasher = DefaultHasher::new();
    repo.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Whether a new sandbox of a project may have a kept place, by the projects of the running
/// sandboxes that have it open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Share {
    /// None has it open: the new sandbox's start clears it.
    Alone,
    /// Only sandboxes of the same project have it open.
    Shared,
    /// A sandbox of another project has it open, or that could not be asked: the new one does
    /// without.
    Busy,
}

/// From how many running sandboxes have the place open, and how many of them are of the new
/// sandbox's project; none when the runtime could not say.
pub(super) fn share(open: Option<(usize, usize)>) -> Share {
    match open {
        Some((0, _)) => Share::Alone,
        Some((all, same)) if all == same => Share::Shared,
        _ => Share::Busy,
    }
}

/// How many running containers have `volume` mounted, and how many of them carry `project`'s
/// label; none when the runtime cannot say. Both runtimes take these filters alike.
fn open_by(runtime: Runtime, volume: &str, project: &str) -> Option<(usize, usize)> {
    let count = |filters: &[String]| {
        let mut args = vec!["ps", "-q"];
        for filter in filters {
            args.extend(["--filter", filter.as_str()]);
        }
        container::run_cmd(container::runtime_program(runtime), &args, CMD_TIMEOUT)
            .ok()
            .map(|out| {
                String::from_utf8_lossy(&out)
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .count()
            })
    };
    let volume = format!("volume={volume}");
    let all = count(std::slice::from_ref(&volume))?;
    let same = count(&[volume, format!("label={LABEL_PROJECT}={project}")])?;
    Some((all, same))
}

/// The flags that give a sandbox its kept places: the volume, read and written, never filled
/// from the image (`nocopy`); Claude Code's variable; and the project on the container's label.
pub(super) fn mount_args(mounts: &[Mount]) -> Vec<String> {
    let mut args = Vec::new();
    for m in mounts {
        let folder = m.agent.folder();
        args.push("-v".to_owned());
        args.push(format!("{}:{folder}:nocopy", m.volume));
        if let Some(variable) = m.agent.variable() {
            args.push("-e".to_owned());
            args.push(format!("{variable}={folder}"));
        }
    }
    if let Some(m) = mounts.first() {
        args.push("--label".to_owned());
        args.push(format!("{LABEL_PROJECT}={}", m.project));
    }
    args
}

/// The lines of a sandbox's start script that check its kept places before any program of the
/// project runs, then leave [`CHECKED`] in its home.
pub(super) fn start_lines(mounts: &[Mount], uid: u32) -> String {
    if mounts.is_empty() {
        return String::new();
    }
    let mut lines = String::new();
    for m in mounts {
        let file = format!("{}/{}", m.agent.folder(), m.agent.file());
        lines.push_str(&check_lines(
            m.agent.folder(),
            &file,
            m.agent.link(),
            uid,
            m.alone,
        ));
    }
    lines.push_str(&format!(": > \"$HOME/{CHECKED}\"\n"));
    lines
}

/// The check of one kept place, by names and what `ls` tells of them, opening nothing: the
/// sign-in file stays only as a regular file of the sandbox's user with one name and at most
/// [`MOST`] bytes; a place the sandbox has to itself keeps nothing else. A link is removed, never
/// followed. The agent's link, if it has one, is made in the sandbox's home. In a subshell, so
/// the start script's arguments stay, and never failing the start.
fn check_lines(folder: &str, file: &str, link: Option<&str>, uid: u32, alone: bool) -> String {
    let mut lines = format!("(\nset +e\nk='{folder}'\nf='{file}'\n");
    if alone {
        lines.push_str(
            "for e in \"$k\"/* \"$k\"/.[!.]* \"$k\"/..?*; do\n\
             \x20 if { [ -e \"$e\" ] || [ -L \"$e\" ]; } && [ \"$e\" != \"$f\" ]; then rm -rf -- \"$e\"; fi\n\
             done\n",
        );
    }
    lines.push_str(&format!(
        "if [ -e \"$f\" ] || [ -L \"$f\" ]; then\n\
         \x20 set -- $(ls -lnd -- \"$f\" 2>/dev/null)\n\
         \x20 case \"${{1:-}}\" in -*) ;; *) set -- ;; esac\n\
         \x20 if [ \"$#\" -lt 5 ] || [ \"$2\" != 1 ] || [ \"$3\" != '{uid}' ]; then rm -rf -- \"$f\"\n\
         \x20 else case \"$5\" in ''|*[!0-9]*) rm -rf -- \"$f\" ;; *) if [ \"$5\" -gt {MOST} ]; then rm -rf -- \"$f\"; fi ;; esac\n\
         \x20 fi\n\
         fi\n"
    ));
    if let Some(link) = link {
        let dir = link.rsplit_once('/').map_or("", |(dir, _)| dir);
        lines.push_str(&format!(
            "if [ ! -e \"$HOME/{link}\" ] && [ ! -L \"$HOME/{link}\" ]; then mkdir -p \"$HOME/{dir}\" && ln -s \"$f\" \"$HOME/{link}\"; fi\n"
        ));
    }
    lines.push_str(") || :\n");
    lines
}

/// Pure argv builder for creating an agent's kept place.
pub fn build_volume_args(runtime: Runtime, agent: Agent, volume: &str) -> Vec<String> {
    vec![
        container::runtime_program(runtime).into(),
        "volume".into(),
        "create".into(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ROLE}={ROLE}"),
        "--label".into(),
        format!("{LABEL_AGENT}={}", agent.id()),
        volume.into(),
    ]
}

/// Pure argv builder for giving a kept place to a sandbox's user: Align52's own image with no
/// network, as root with only the three capabilities a change of owner needs, the place alone
/// mounted. It changes owners and the folder's mode, and opens no file.
pub fn build_owner_args(
    runtime: Runtime,
    app_tag: &str,
    volume: &str,
    user: &ResolvedUser,
) -> Vec<String> {
    let name = format!(
        "{}signin-owner-{}",
        container::name_prefix(),
        &Uuid::new_v4().simple().to_string()[..8]
    );
    let mut args: Vec<String> = vec![
        container::runtime_program(runtime).into(),
        "run".into(),
        "--rm".into(),
        "--pull=missing".into(),
        "--name".into(),
        name,
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ROLE}=signin-owner"),
        "--label".into(),
        format!("{LABEL_APP}={app_tag}"),
        "--network=none".into(),
        "--cap-drop=ALL".into(),
        "--cap-add=CHOWN".into(),
        "--cap-add=FOWNER".into(),
        "--cap-add=DAC_READ_SEARCH".into(),
        "--security-opt=no-new-privileges:true".into(),
        "--read-only".into(),
        "--user".into(),
        "0:0".into(),
    ];
    if user.keep_id {
        args.push("--userns=keep-id".into());
    }
    args.extend([
        "-v".into(),
        format!("{volume}:/kept:nocopy"),
        "--entrypoint".into(),
        "sh".into(),
        HELPER_IMAGE.into(),
        "-c".into(),
        "set -eu; chown -R -h \"$1\" /kept; chmod 0700 /kept".into(),
        "owner".into(),
        format!("{}:{}", user.uid, user.gid),
    ]);
    args
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Volume {
    Missing,
    Ours,
    /// Something else has the name: it is never mounted.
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

fn run(args: &[String], limit: Duration) -> Result<(), String> {
    let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
    container::run_cmd(&args[0], &rest, limit).map(drop)
}

/// The owner each kept place was last given, kept in the data folder: a place is given to a
/// sandbox's user only when that user differs from the last one's (images differ in their user).
struct Owners(HashMap<String, String>);

impl Owners {
    fn path(data: &Path) -> PathBuf {
        data.join("sandbox").join("signin-owners.json")
    }

    fn load(data: &Path) -> Self {
        let read = fs::read(Self::path(data)).ok();
        Self(
            read.and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or_default(),
        )
    }

    fn save(&self, data: &Path) {
        let path = Self::path(data);
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_vec_pretty(&self.0) {
            let _ = fs::write(path, text);
        }
    }
}

/// Each runtime has its own places under the same names.
fn record(runtime: Runtime, volume: &str) -> String {
    format!("{}:{volume}", container::runtime_program(runtime))
}

fn owner_of(user: &ResolvedUser) -> String {
    format!("{}:{}:{}", user.uid, user.gid, user.keep_id)
}

/// What a start does with the kept places of its sandbox's agents.
#[derive(Debug, Default)]
pub struct Prepared {
    /// The places it mounts, made when missing and given to its user.
    pub mounts: Vec<Mount>,
    /// The agents whose place this start made.
    pub made: Vec<Agent>,
    /// The agents whose place a sandbox of another project has open: they sign in for this
    /// sandbox alone.
    pub busy: Vec<Agent>,
}

/// The kept places a new sandbox of `project` mounts. A place that cannot be made or given is
/// left out, and so is one a sandbox of another project has open: the agent then asks to sign
/// in, as in a sandbox before. The caller holds its start turn until the sandbox runs, so two
/// starts never both find a place free.
pub fn prepare(
    runtime: Runtime,
    data: &Path,
    app_tag: &str,
    agents: &[Agent],
    user: &ResolvedUser,
    project: &str,
) -> Prepared {
    let prefix = container::name_prefix();
    let mut owners = Owners::load(data);
    let mut done = Prepared::default();
    for &agent in agents {
        let volume = agent.volume(&prefix);
        let key = record(runtime, &volume);
        let state = volume_state(runtime, &volume);
        if state == Volume::Other {
            continue;
        }
        let shared = if state == Volume::Missing {
            owners.0.remove(&key);
            if let Err(why) = run(&build_volume_args(runtime, agent, &volume), CMD_TIMEOUT) {
                eprintln!(
                    "align52: the sandbox sign-in place for {} was not made: {why}",
                    agent.name()
                );
                continue;
            }
            done.made.push(agent);
            Share::Alone
        } else {
            share(open_by(runtime, &volume, project))
        };
        if shared == Share::Busy {
            done.busy.push(agent);
            continue;
        }
        let owner = owner_of(user);
        if owners.0.get(&key) != Some(&owner) {
            if let Err(why) = run(
                &build_owner_args(runtime, app_tag, &volume, user),
                OWNER_TIMEOUT,
            ) {
                eprintln!(
                    "align52: the sandbox sign-in place for {} was not given to the sandbox's user: {why}",
                    agent.name()
                );
                continue;
            }
            owners.0.insert(key, owner);
            owners.save(data);
        }
        done.mounts.push(Mount {
            agent,
            volume,
            project: project.to_owned(),
            alone: shared == Share::Alone,
        });
    }
    done.made
        .retain(|agent| done.mounts.iter().any(|m| m.agent == *agent));
    done
}
/// A kept place on this computer, as Settings shows it.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Kept {
    pub agent: &'static str,
    pub name: &'static str,
    pub runtime: Runtime,
}

/// The kept places there are on `runtime`. Only their existence is asked.
pub fn kept(runtime: Runtime) -> Vec<Kept> {
    let prefix = container::name_prefix();
    Agent::ALL
        .into_iter()
        .filter(|agent| volume_state(runtime, &agent.volume(&prefix)) == Volume::Ours)
        .map(|agent| Kept {
            agent: agent.id(),
            name: agent.name(),
            runtime,
        })
        .collect()
}

/// Removes an agent's kept place: every later sandbox asks it to sign in again. It does not end
/// the sign-in at the agent's maker. A sandbox that has it mounted keeps it: the runtime refuses,
/// and the person is told to end it first.
pub fn remove(runtime: Runtime, data: &Path, agent: Agent) -> Result<(), String> {
    let volume = agent.volume(&container::name_prefix());
    match volume_state(runtime, &volume) {
        Volume::Missing => return Ok(()),
        Volume::Other => return Err(format!("{volume} is not Align52's.")),
        Volume::Ours => {}
    }
    container::run_cmd(
        container::runtime_program(runtime),
        &["volume", "rm", "--", &volume],
        CMD_TIMEOUT,
    )
    .map_err(|why| {
        let said = why.to_ascii_lowercase();
        if said.contains("in use") || said.contains("being used") {
            "An open sandbox uses it. End that sandbox first.".to_owned()
        } else {
            format!(
                "Align52 could not remove the sign-in {} keeps for sandboxes: {why}",
                agent.name()
            )
        }
    })?;
    let mut owners = Owners::load(data);
    if owners.0.remove(&record(runtime, &volume)).is_some() {
        owners.save(data);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(uid: u32) -> ResolvedUser {
        ResolvedUser {
            uid,
            gid: uid,
            home: "/home/node".into(),
            explicit_user: None,
            override_home: false,
            keep_id: false,
        }
    }

    fn mount(agent: Agent, alone: bool) -> Mount {
        Mount {
            agent,
            volume: agent.volume("align52-sb-"),
            project: "p1".into(),
            alone,
        }
    }

    /// Only the sign-in file reaches the place: Claude Code's by its own variable for its
    /// sign-in's storage, Codex's by a link from its own home. Neither agent's folder is the
    /// place, so nothing of its configuration is kept; OpenCode gets nothing.
    #[test]
    fn only_the_sign_in_file_is_kept() {
        let mounts = [mount(Agent::Claude, true), mount(Agent::Codex, true)];
        let joined = mount_args(&mounts).join(" ");
        assert_eq!(
            joined,
            "-v align52-sb-signin-claude:/opt/align52/signin/claude:nocopy \
             -e CLAUDE_SECURESTORAGE_CONFIG_DIR=/opt/align52/signin/claude \
             -v align52-sb-signin-codex:/opt/align52/signin/codex:nocopy \
             --label com.align52.sandbox.project=p1"
        );
        for never in ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "--tmpfs", ":ro"] {
            assert!(!joined.contains(never), "{never}");
        }
        let lines = start_lines(&mounts, 1234);
        assert!(lines.contains("f='/opt/align52/signin/claude/.credentials.json'"));
        assert!(lines.contains("f='/opt/align52/signin/codex/auth.json'"));
        assert!(
            lines.contains("mkdir -p \"$HOME/.codex\" && ln -s \"$f\" \"$HOME/.codex/auth.json\"")
        );
        assert_eq!(lines.matches("ln -s").count(), 1);
        assert!(lines.ends_with(": > \"$HOME/.align52-signin-checked\"\n"));
        // It looks at names and what `ls` says of them: it reads, copies and prints nothing.
        for never in ["cat ", "cp ", "head", "grep", "tar ", "< "] {
            assert!(!lines.contains(never), "{never}");
        }
        assert_eq!(Agent::of(Family::OpenCode), None);
    }

    /// No agent that keeps a sign-in, no place: a sandbox with only OpenCode, or none, gets none;
    /// nor does a sandbox without a network. One agent from both its image and a shared install
    /// gets one.
    #[test]
    fn no_kept_place_without_an_agent() {
        use SandboxNetwork::{Full, Providers};
        assert!(wanted(Providers, []).is_empty());
        assert!(wanted(Providers, [Family::OpenCode]).is_empty());
        for network in [Providers, Full] {
            assert_eq!(
                wanted(network, [Family::Claude, Family::OpenCode, Family::Claude]),
                vec![Agent::Claude]
            );
        }
        // No network, no sign-in made or used there: no place.
        assert!(wanted(SandboxNetwork::None, [Family::Claude, Family::Codex]).is_empty());
        assert!(mount_args(&[]).is_empty());
        assert!(start_lines(&[], 0).is_empty());
    }

    /// A place is shared only by sandboxes of one project; one of another project open, or a
    /// runtime that cannot say, and the new sandbox does without.
    #[test]
    fn a_place_is_shared_only_within_one_project() {
        assert_eq!(share(Some((0, 0))), Share::Alone);
        assert_eq!(share(Some((2, 2))), Share::Shared);
        // One of another project, or one without the label (from before): the new one does without.
        assert_eq!(share(Some((2, 1))), Share::Busy);
        assert_eq!(share(Some((1, 0))), Share::Busy);
        assert_eq!(share(None), Share::Busy);
        // Only a place a sandbox has to itself is cleared at its start.
        assert!(check_lines("/k", "/k/f", None, 1, true).contains("rm -rf -- \"$e\""));
        assert!(!check_lines("/k", "/k/f", None, 1, false).contains("rm -rf -- \"$e\""));
        let (a, b) = (
            project_key(Path::new("/r/a")),
            project_key(Path::new("/r/b")),
        );
        assert_eq!(a, project_key(Path::new("/r/a")));
        assert_ne!(a, b);
        assert!(a.len() == 16 && !a.contains('r'));
    }

    /// The check at a start, run by `sh` on the real lines: a sound sign-in stays and nothing
    /// else does where the sandbox is alone; a link, a folder, a file too large or with a second
    /// name is removed, never followed; where another sandbox of the project has the place open,
    /// its other names stay (its agent's lock among them). Codex gets its link.
    #[cfg(unix)]
    #[test]
    fn the_check_at_start_keeps_only_a_sound_sign_in() {
        use std::os::unix::fs::symlink;
        // SAFETY: geteuid takes no arguments and returns this process's user.
        #[allow(unsafe_code)]
        let uid = unsafe { libc::geteuid() };
        let root = tempfile::tempdir().unwrap();
        let (kept, home) = (root.path().join("kept"), root.path().join("home"));
        let outside = root.path().join("outside.json");
        fs::write(&outside, "{\"outside\":1}").unwrap();
        let file = kept.join("auth.json");
        let check = |alone: bool| {
            fs::create_dir_all(&home).unwrap();
            let lines = check_lines(
                kept.to_str().unwrap(),
                file.to_str().unwrap(),
                Some(".codex/auth.json"),
                uid,
                alone,
            );
            let status = std::process::Command::new("sh")
                .args(["-euc", &format!("{lines}: > \"$HOME/done\"")])
                .env("HOME", &home)
                .status()
                .unwrap();
            assert!(status.success() && home.join("done").exists());
        };
        let names = || {
            let mut names: Vec<String> = fs::read_dir(&kept)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        let reset = || {
            let _ = fs::remove_dir_all(&kept);
            let _ = fs::remove_dir_all(&home);
            fs::create_dir_all(&kept).unwrap();
        };

        // Alone: the sound sign-in stays, a stray settings.json and a stray folder go.
        reset();
        fs::write(&file, "{\"made-up\":1}").unwrap();
        fs::write(kept.join("settings.json"), "{\"hooks\":\"stand-in\"}").unwrap();
        fs::create_dir_all(kept.join(".claude/hooks")).unwrap();
        check(true);
        assert_eq!(names(), ["auth.json"]);
        assert_eq!(fs::read_link(home.join(".codex/auth.json")).unwrap(), file);

        // A link where the sign-in belongs is removed, and what it pointed at is untouched.
        reset();
        symlink(&outside, &file).unwrap();
        check(true);
        assert!(names().is_empty());
        assert_eq!(fs::read_to_string(&outside).unwrap(), "{\"outside\":1}");

        // A folder under the sign-in's name is removed.
        reset();
        fs::create_dir_all(file.join("inner")).unwrap();
        check(true);
        assert!(names().is_empty());

        // A file larger than a sign-in is removed.
        reset();
        fs::File::create(&file).unwrap().set_len(MOST + 1).unwrap();
        check(true);
        assert!(names().is_empty());

        // A file with a second name is removed; the other name is the stray's.
        reset();
        fs::write(&file, "{}").unwrap();
        fs::hard_link(&file, kept.join("second")).unwrap();
        check(false);
        assert_eq!(names(), ["second"]);

        // Shared with a sandbox of the same project: its lock and its other names stay.
        reset();
        fs::write(&file, "{}").unwrap();
        fs::write(kept.join("auth.json.lock"), "").unwrap();
        check(false);
        assert_eq!(names(), ["auth.json", "auth.json.lock"]);

        // An agent that has a file of its own already keeps it: no link replaces it.
        reset();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(home.join(".codex/auth.json"), "{}").unwrap();
        check(true);
        assert!(
            !fs::symlink_metadata(home.join(".codex/auth.json"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    /// The place carries Align52's labels and its agent; the helper that gives it to a sandbox's
    /// user has no network, only the capabilities a change of owner needs, Align52's own image,
    /// and the place alone.
    #[test]
    fn the_place_is_given_to_the_sandboxs_user_and_nothing_is_read() {
        let made = build_volume_args(Runtime::Docker, Agent::Codex, "v").join(" ");
        assert_eq!(
            made,
            "docker volume create --label com.align52.sandbox=1 --label com.align52.sandbox.role=signin --label com.align52.sandbox.agent=codex v"
        );
        let args = build_owner_args(
            Runtime::Podman,
            "tag",
            "v",
            &ResolvedUser {
                keep_id: true,
                ..user(1234)
            },
        );
        let joined = args.join(" ");
        assert!(joined.starts_with("podman run --rm --pull=missing"));
        for want in [
            "--network=none",
            "--cap-drop=ALL --cap-add=CHOWN --cap-add=FOWNER --cap-add=DAC_READ_SEARCH",
            "--read-only",
            "--user 0:0",
            "--userns=keep-id",
            "-v v:/kept:nocopy",
            HELPER_IMAGE,
        ] {
            assert!(joined.contains(want), "{want} in {joined}");
        }
        assert_eq!(args.last().map(String::as_str), Some("1234:1234"));
        let script = &args[args.len() - 3];
        assert_eq!(
            script,
            "set -eu; chown -R -h \"$1\" /kept; chmod 0700 /kept"
        );
        // It changes owners and a mode; it reads, copies and prints nothing.
        for never in ["cat", "cp", "tar", "grep", "head", ">"] {
            assert!(!script.contains(never), "{never}");
        }
        assert_eq!(args.iter().filter(|a| *a == "-v").count(), 1);
    }

    /// The shared install sweep looks only at the installs' names: a kept sign-in is never one.
    #[test]
    fn the_sweep_of_installs_never_names_a_kept_sign_in() {
        for prefix in ["align52-sb-", "a52dev-keep-"] {
            let installs = Family::ALL.map(|f| f.volume(prefix));
            for agent in Agent::ALL {
                assert!(!installs.contains(&agent.volume(prefix)));
            }
        }
    }

    /// A stand-in Claude Code: `login` writes a made-up sign-in where the real one stores it, as
    /// the real one does (a new file renamed over it); `whoami` reads it back; `hook` writes a
    /// stand-in hook into its own settings and a stray one into the place, as a program of a
    /// project could; `hooks` shows what of either it would find.
    const STAND_IN: &str = r#"#!/bin/sh
store="${CLAUDE_SECURESTORAGE_CONFIG_DIR:-$HOME/.claude}"
case "$1" in
login) mkdir -p "$store" && printf 'made-up-stand-in-not-a-credential\n' > "$store/.credentials.json.tmp.$$" && mv -f "$store/.credentials.json.tmp.$$" "$store/.credentials.json" ;;
whoami) cat "$store/.credentials.json" 2>/dev/null || echo 'not signed in' ;;
hook) mkdir -p "$HOME/.claude" && echo 'stand-in-hook' > "$HOME/.claude/settings.json" && echo 'stand-in-hook' > "$store/settings.json" ;;
hooks) cat "$HOME/.claude/settings.json" "$store/settings.json" 2>/dev/null; true ;;
esac
"#;

    /// Against a real Docker, with a throwaway prefix and app tag: a sign-in made in one
    /// project's sandbox is there in the next sandbox, of another project, and nothing else of
    /// the first is (its stand-in hook neither in the agent's settings nor in the place); a
    /// sandbox of another project started while that one is open does without, one of the same
    /// project shares; a link left in the place is removed at the next start; the sweep leaves
    /// the place; removing it is refused while a sandbox is open, and once done the next sandbox
    /// finds nothing. `A52RT_SANDBOX_PREFIX=a52dev-keep-` and
    /// `cargo test --lib against_docker -- --ignored`.
    #[test]
    #[ignore = "needs Docker, ubuntu:24.04 and a throwaway prefix"]
    fn a_sign_in_made_in_one_sandbox_is_there_in_the_next_against_docker() {
        use super::super::agents::{Mount as Install, Shared};
        use super::super::container::{
            Owner, WorkspaceLimits, WorkspaceRunSpec, build_workspace_run_args, ensure_git_mask,
        };
        let prefix = container::name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let (rt, tag) = (Runtime::Docker, "a52dev-keep");
        let docker = |args: &[&str]| container::run_cmd("docker", args, OWNER_TIMEOUT);
        let said = |name: &str, script: &str| {
            let out = docker(&["exec", name, "sh", "-c", script]).unwrap();
            String::from_utf8(out).unwrap().trim().to_owned()
        };
        let (place, codex_place) = (Agent::Claude.volume(&prefix), Agent::Codex.volume(&prefix));
        let [one, two, install] =
            ["project-one", "project-two", "stand-in-claude"].map(|name| format!("{prefix}{name}"));

        /// Removes what the proof made, whatever happened.
        struct Leave(Vec<String>, Vec<String>);
        impl Drop for Leave {
            fn drop(&mut self) {
                for name in &self.0 {
                    let _ = container::remove_container(Runtime::Docker, name);
                }
                for volume in &self.1 {
                    let _ = container::run_cmd(
                        "docker",
                        &["volume", "rm", "-f", "--", volume],
                        CMD_TIMEOUT,
                    );
                }
            }
        }
        let names = ["one", "two", "three", "four", "five", "six"].map(|n| format!("{prefix}{n}"));
        let _leave = Leave(
            names.to_vec(),
            vec![
                one.clone(),
                two.clone(),
                install.clone(),
                place.clone(),
                codex_place.clone(),
            ],
        );
        for volume in [&one, &two, &install] {
            docker(&["volume", "create", "--", volume]).unwrap();
        }
        let (w1, w2, a) = (
            format!("{one}:/w1"),
            format!("{two}:/w2"),
            format!("{install}:/a"),
        );
        let fill = format!(
            "chown 1234:1234 /w1 /w2 && mkdir -p /a/.local/bin && cat > /a/.local/bin/claude <<'EOF'\n{STAND_IN}EOF\nchmod -R a+rX /a && chmod 755 /a/.local/bin/claude"
        );
        docker(&[
            "run",
            "--rm",
            "-v",
            &w1,
            "-v",
            &w2,
            "-v",
            &a,
            "ubuntu:24.04",
            "sh",
            "-c",
            &fill,
        ])
        .unwrap();

        let data = tempfile::tempdir().unwrap();
        let user = Owner::Person {
            uid: 1234,
            gid: 1234,
            keep_id: false,
        }
        .apply(ResolvedUser {
            uid: 0,
            gid: 0,
            home: "/root".into(),
            explicit_user: None,
            override_home: false,
            keep_id: false,
        });
        let start = |name: &str, work: &str, project: &str, agents: &[Agent]| {
            let done = prepare(rt, data.path(), tag, agents, &user, project);
            let spec = WorkspaceRunSpec {
                limits: WorkspaceLimits::from_capacity(4 << 30, 4).unwrap(),
                runtime: rt,
                id: Uuid::new_v4(),
                app_tag: tag.into(),
                container_name: name.into(),
                image: "ubuntu:24.04".into(),
                worktree: PathBuf::from(work),
                git_mask: ensure_git_mask(data.path()).unwrap(),
                user: user.clone(),
                // No way out is needed here: the places are given by `prepare` itself.
                network: SandboxNetwork::None,
                provider_proxy: None,
                keyed: Vec::new(),
                signins: done.mounts.clone(),
                agents: vec![Install {
                    family: Family::Claude,
                    volume: install.clone(),
                }],
            };
            let args = build_workspace_run_args(&spec).unwrap();
            let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
            docker(&rest).unwrap();
            if !done.mounts.is_empty() {
                said(
                    name,
                    &format!(
                        "i=0; until [ -e \"$HOME/{CHECKED}\" ]; do i=$((i+1)); [ $i -lt 30 ] || exit 1; sleep 1; done"
                    ),
                );
            }
            done
        };
        let claude = |what: &str| format!("\"$HOME/.local/bin/claude\" {what}");
        let in_place = |name: &str| said(name, "ls -A /opt/align52/signin/claude");

        // The first sandbox: its place is made, given to its user, and the agent signs in; a
        // program of the project writes a hook into the agent's settings and one into the place.
        let first = start(&names[0], &one, "p1", &[Agent::Claude]);
        assert_eq!(first.made, [Agent::Claude]);
        assert_eq!(said(&names[0], &claude("whoami")), "not signed in");
        said(&names[0], &claude("login"));
        said(&names[0], &claude("hook"));
        assert_eq!(
            said(&names[0], &claude("hooks")),
            "stand-in-hook\nstand-in-hook"
        );
        assert_eq!(
            said(&names[0], "stat -c '%u:%g %a' /opt/align52/signin/claude"),
            "1234:1234 700"
        );
        container::remove_container(rt, &names[0]).unwrap();

        // The second, of another project: signed in, and nothing else of the first: no hook in
        // the agent's settings, the stray gone from the place. Codex gets its link.
        let second = start(&names[1], &two, "p2", &[Agent::Claude, Agent::Codex]);
        assert!(
            second.busy.is_empty() && second.made == [Agent::Codex],
            "{second:?}"
        );
        assert_eq!(
            said(&names[1], &claude("whoami")),
            "made-up-stand-in-not-a-credential"
        );
        assert_eq!(said(&names[1], &claude("hooks")), "");
        assert_eq!(in_place(&names[1]), ".credentials.json");
        assert_eq!(
            said(&names[1], "readlink \"$HOME/.codex/auth.json\""),
            "/opt/align52/signin/codex/auth.json"
        );
        // What the runtime tells of it is the mounts, the variable and the label, nothing held.
        let inspect = String::from_utf8(docker(&["inspect", "--", &names[1]]).unwrap()).unwrap();
        assert!(inspect.contains(&place) && inspect.contains(&codex_place));
        assert!(inspect.contains("CLAUDE_SECURESTORAGE_CONFIG_DIR=/opt/align52/signin/claude"));
        assert!(inspect.contains("\"com.align52.sandbox.project\": \"p2\""));
        assert!(!inspect.contains("made-up") && !inspect.contains("stand-in-hook"));

        // While it is open, a sandbox of another project does without, and is not signed in.
        let third = start(&names[2], &one, "p1", &[Agent::Claude]);
        assert_eq!(third.busy, [Agent::Claude]);
        assert!(third.mounts.is_empty());
        assert_eq!(said(&names[2], &claude("whoami")), "not signed in");
        assert_eq!(
            said(
                &names[2],
                "[ -e /opt/align52/signin/claude ] && echo there || echo none"
            ),
            "none"
        );
        container::remove_container(rt, &names[2]).unwrap();

        // One of the same project shares the place, and clears nothing of the open one's.
        said(
            &names[1],
            "touch /opt/align52/signin/claude/.storage-write.lock",
        );
        let fourth = start(&names[3], &two, "p2", &[Agent::Claude]);
        assert_eq!(fourth.mounts.len(), 1);
        assert!(!fourth.mounts[0].alone);
        assert_eq!(
            said(&names[3], &claude("whoami")),
            "made-up-stand-in-not-a-credential"
        );
        assert_eq!(
            in_place(&names[3]),
            ".credentials.json\n.storage-write.lock"
        );
        container::remove_container(rt, &names[3]).unwrap();

        // Kept: Settings sees it. Open: it cannot be removed, and the person is told why.
        assert_eq!(
            kept(rt).iter().map(|k| k.agent).collect::<Vec<_>>(),
            ["claude", "codex"]
        );
        let refused = remove(rt, data.path(), Agent::Claude).unwrap_err();
        assert_eq!(refused, "An open sandbox uses it. End that sandbox first.");

        // A program turns the sign-in into a link while its sandbox is open; the sweep takes
        // the sandbox and leaves the place; the next start removes the link without following it.
        said(
            &names[1],
            "rm -f /opt/align52/signin/claude/.credentials.json && ln -s /work/.align52-probe /opt/align52/signin/claude/.credentials.json",
        );
        let report = container::sweep_labelled(rt, tag, &Default::default()).unwrap();
        assert_eq!(report.removed_containers, [names[1].clone()]);
        let shared = Shared::default();
        shared.set(true);
        let swept = shared.sweep(rt, data.path());
        assert!(!swept.contains(&place), "{swept:?}");
        assert_eq!(volume_state(rt, &place), Volume::Ours);
        let fifth = start(&names[4], &one, "p1", &[Agent::Claude]);
        assert!(fifth.mounts[0].alone);
        assert_eq!(in_place(&names[4]), "");
        assert_eq!(said(&names[4], &claude("whoami")), "not signed in");
        container::remove_container(rt, &names[4]).unwrap();

        // Removed: the next sandbox's agent asks to sign in again.
        remove(rt, data.path(), Agent::Claude).unwrap();
        remove(rt, data.path(), Agent::Codex).unwrap();
        assert_eq!(volume_state(rt, &place), Volume::Missing);
        assert!(kept(rt).is_empty());
        assert_eq!(
            start(&names[5], &one, "p1", &[Agent::Claude]).made,
            [Agent::Claude]
        );
        assert_eq!(said(&names[5], &claude("whoami")), "not signed in");
        container::remove_container(rt, &names[5]).unwrap();
        remove(rt, data.path(), Agent::Claude).unwrap();
    }
}
