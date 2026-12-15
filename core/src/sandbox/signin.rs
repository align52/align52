//! The place an agent keeps its own sign-in for sandboxes (design/agent-setup/NOTES.md, section
//! 7, "One sign-in for every sandbox").
//!
//! A sandbox's home is thrown away with it. So that a person signs in once and every later
//! sandbox of that agent is signed in, each agent whose maker documents a folder for it gets one
//! named volume of Align52's per runtime, mounted where the agent's own variable points: the
//! maker's way for containers. The agent signs in by itself, with its maker's flow, and writes its
//! sign-in there. Align52 only provides the place: it creates it, gives it to the sandbox's user,
//! and removes it when the person says so. No code here or elsewhere opens a file in it: Align52
//! knows that the place exists, never what it holds.
//!
//! | Agent | Its variable | Kept | Thrown away with each sandbox |
//! | --- | --- | --- | --- |
//! | Claude Code | `CLAUDE_CONFIG_DIR` | its configuration folder, `.claude.json` inside it (the maker's page "Development containers") | `projects`, `todos`, `shell-snapshots`, `file-history`, `session-env`, `plans`, `debug` (folders, memory mounts), `history.jsonl` (a link into the sandbox's home) |
//! | Codex | `CODEX_HOME` | its home, `auth.json` inside it (the maker's docs on `CODEX_HOME` and on signing in on a machine without a browser) | `sessions`, `archived_sessions`, `log`, `history.jsonl` |
//!
//! OpenCode, Pi and Antigravity get none: OpenCode's maker documents moving a sign-in with
//! `opencode auth export` and `import`, which would pass it through Align52; Pi's says not to
//! mount its folder; Antigravity keeps its sign-in in the system keyring only.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use align52_proto::target::Runtime;
use align52_proto::{SandboxNetwork, Uuid};

use super::agents::{Family, HELPER_IMAGE, LABEL_AGENT};
use super::container::{self, LABEL_APP, LABEL_ROLE, LABEL_SANDBOX, ResolvedUser};

/// The role label of a kept place.
pub const ROLE: &str = "signin";
const CMD_TIMEOUT: Duration = Duration::from_secs(30);
const OWNER_TIMEOUT: Duration = Duration::from_secs(120);
/// Its link in the place points into the sandbox's throwaway home, under this name.
const HISTORY: &str = "history.jsonl";

/// An agent whose maker documents a folder for its sign-in that a container can keep.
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

    /// Where the place is mounted in every sandbox, and where the agent's variable points.
    pub fn folder(self) -> &'static str {
        match self {
            Self::Claude => "/opt/align52/signin/claude",
            Self::Codex => "/opt/align52/signin/codex",
        }
    }

    /// The agent's own variable for its folder.
    pub fn variable(self) -> &'static str {
        match self {
            Self::Claude => "CLAUDE_CONFIG_DIR",
            Self::Codex => "CODEX_HOME",
        }
    }

    /// The folders in its place that hold one sandbox's own work, its conversations above all:
    /// each sandbox gets a memory mount over them, so one project's are never read from another
    /// project's sandbox. The names are the agents' own (in Claude Code's program, read from
    /// its install; Codex's docs).
    fn throwaway(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &[
                "projects",
                "todos",
                "shell-snapshots",
                "file-history",
                "session-env",
                "plans",
                "debug",
            ],
            Self::Codex => &["sessions", "archived_sessions", "log"],
        }
    }
}

/// One kept place mounted into a sandbox.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    pub agent: Agent,
    pub volume: String,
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

/// The flags that give a sandbox its kept places: the volume, read and written, never filled
/// from the image (`nocopy`: an image could otherwise put its own settings into every later
/// sandbox's agent); the agent's variable; and a memory mount, the sandbox user's alone, over
/// each folder that holds one sandbox's own work.
pub(super) fn mount_args(mounts: &[Mount], user: &ResolvedUser, size: u64) -> Vec<String> {
    let mut args = Vec::new();
    for m in mounts {
        let folder = m.agent.folder();
        args.push("-v".to_owned());
        args.push(format!("{}:{folder}:nocopy", m.volume));
        args.push("-e".to_owned());
        args.push(format!("{}={folder}", m.agent.variable()));
        for dir in m.agent.throwaway() {
            args.push("--tmpfs".to_owned());
            args.push(format!(
                "{folder}/{dir}:rw,nosuid,nodev,size={size},mode=0700,uid={},gid={}",
                user.uid, user.gid
            ));
        }
    }
    args
}

/// The lines of a sandbox's start script that keep each agent's prompt history to the sandbox:
/// a link from the place into the throwaway home, made once, where nothing is yet. A file the
/// agent made there itself is left as it is: Align52 never touches what the agent wrote.
pub(super) fn start_lines(mounts: &[Mount]) -> String {
    let mut lines = String::new();
    for m in mounts {
        let folder = m.agent.folder();
        lines.push_str(&format!(
            "if [ ! -e \"{folder}/{HISTORY}\" ] && [ ! -L \"{folder}/{HISTORY}\" ]; then ln -s \"$HOME/.align52-{id}-{HISTORY}\" \"{folder}/{HISTORY}\" 2>/dev/null || :; fi\n",
            id = m.agent.id(),
        ));
    }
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

/// The kept places a new sandbox mounts, made when missing and given to its user, and the agents
/// whose place this start made. A place that cannot be made or given is left out: the agent then
/// asks to sign in, as in a sandbox before.
pub fn prepare(
    runtime: Runtime,
    data: &Path,
    app_tag: &str,
    agents: &[Agent],
    user: &ResolvedUser,
) -> (Vec<Mount>, Vec<Agent>) {
    let prefix = container::name_prefix();
    let mut owners = Owners::load(data);
    let mut mounts = Vec::new();
    let mut made = Vec::new();
    for &agent in agents {
        let volume = agent.volume(&prefix);
        let key = record(runtime, &volume);
        let state = volume_state(runtime, &volume);
        if state == Volume::Other {
            continue;
        }
        if state == Volume::Missing {
            owners.0.remove(&key);
            if let Err(why) = run(&build_volume_args(runtime, agent, &volume), CMD_TIMEOUT) {
                eprintln!(
                    "align52: the sandbox sign-in place for {} was not made: {why}",
                    agent.name()
                );
                continue;
            }
            made.push(agent);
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
        mounts.push(Mount { agent, volume });
    }
    made.retain(|agent| mounts.iter().any(|m| m.agent == *agent));
    (mounts, made)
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

    /// Each agent its maker's way: Claude Code's configuration folder and Codex's home, each a
    /// volume at the folder its variable names, with memory mounts over the folders of one
    /// sandbox's own work; OpenCode, whose maker documents none, gets nothing.
    #[test]
    fn each_agent_keeps_its_sign_in_where_its_variable_points() {
        let mounts = [
            Mount {
                agent: Agent::Claude,
                volume: "align52-sb-signin-claude".into(),
            },
            Mount {
                agent: Agent::Codex,
                volume: "align52-sb-signin-codex".into(),
            },
        ];
        let args = mount_args(&mounts, &user(1000), 1 << 30);
        let joined = args.join(" ");
        for want in [
            "-v align52-sb-signin-claude:/opt/align52/signin/claude:nocopy",
            "-e CLAUDE_CONFIG_DIR=/opt/align52/signin/claude",
            "--tmpfs /opt/align52/signin/claude/projects:rw,nosuid,nodev,size=1073741824,mode=0700,uid=1000,gid=1000",
            "--tmpfs /opt/align52/signin/claude/todos:",
            "--tmpfs /opt/align52/signin/claude/shell-snapshots:",
            "--tmpfs /opt/align52/signin/claude/file-history:",
            "--tmpfs /opt/align52/signin/claude/session-env:",
            "--tmpfs /opt/align52/signin/claude/plans:",
            "--tmpfs /opt/align52/signin/claude/debug:",
            "-v align52-sb-signin-codex:/opt/align52/signin/codex:nocopy",
            "-e CODEX_HOME=/opt/align52/signin/codex",
            "--tmpfs /opt/align52/signin/codex/sessions:",
            "--tmpfs /opt/align52/signin/codex/archived_sessions:",
            "--tmpfs /opt/align52/signin/codex/log:",
        ] {
            assert!(joined.contains(want), "{want} in {joined}");
        }
        // Read and written, never filled from the image, and nothing else of this computer.
        assert!(!joined.contains(":ro"));
        assert_eq!(args.iter().filter(|a| *a == "-v").count(), 2);
        assert_eq!(Agent::of(Family::OpenCode), None);
        let lines = start_lines(&mounts);
        assert!(lines.contains("ln -s \"$HOME/.align52-claude-history.jsonl\" \"/opt/align52/signin/claude/history.jsonl\""));
        assert!(lines.contains("[ ! -e \"/opt/align52/signin/codex/history.jsonl\" ] && [ ! -L \"/opt/align52/signin/codex/history.jsonl\" ]"));
    }

    /// No agent that keeps a sign-in, no place: a sandbox with only OpenCode, or none, gets none;
    /// nor does a sandbox without a network.
    /// One agent from both its image and a shared install gets one.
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
        assert!(mount_args(&[], &user(0), 1).is_empty());
        assert!(start_lines(&[]).is_empty());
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

    /// A stand-in Claude Code: `login` writes a made-up file where the real one keeps its
    /// sign-in, `whoami` reads it back, `chat` writes a conversation and a line of prompt
    /// history as the real one does, `past` shows what of earlier conversations it can see.
    const STAND_IN: &str = r#"#!/bin/sh
dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
case "$1" in
login) printf 'made-up-stand-in-not-a-credential\n' > "$dir/.credentials.json" ;;
whoami) cat "$dir/.credentials.json" 2>/dev/null || echo 'not signed in' ;;
chat) mkdir -p "$dir/projects/-work" && echo "$2" > "$dir/projects/-work/s.jsonl" && echo "$2" >> "$dir/history.jsonl" ;;
past) ls -A "$dir/projects"; cat "$dir/history.jsonl" 2>/dev/null; true ;;
esac
"#;

    /// Against a real Docker, with a throwaway prefix and app tag: a sign-in made in one
    /// project's sandbox is there in the next sandbox, of another project, whose conversations
    /// it cannot see; the sweep leaves it; removing it is refused while a sandbox is open, and
    /// once done the next sandbox finds nothing. `A52RT_SANDBOX_PREFIX=a52dev-keep-` and
    /// `cargo test --lib against_docker -- --ignored`.
    #[test]
    #[ignore = "needs Docker, ubuntu:24.04 and a throwaway prefix"]
    fn a_sign_in_made_in_one_sandbox_is_there_in_the_next_against_docker() {
        use super::super::agents::{Mount as Install, Shared};
        use super::super::container::{
            Owner, WorkspaceLimits, WorkspaceRunSpec, build_workspace_run_args, ensure_git_mask,
        };
        use align52_proto::SandboxNetwork;
        let prefix = container::name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let (rt, tag) = (Runtime::Docker, "a52dev-keep");
        let docker = |args: &[&str]| container::run_cmd("docker", args, OWNER_TIMEOUT);
        let said = |name: &str, script: &str| {
            let out = docker(&["exec", name, "sh", "-c", script]).unwrap();
            String::from_utf8(out).unwrap().trim().to_owned()
        };
        let place = Agent::Claude.volume(&prefix);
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
        let names = ["one", "two", "three"].map(|n| format!("{prefix}{n}"));
        let _leave = Leave(
            names.to_vec(),
            vec![one.clone(), two.clone(), install.clone(), place.clone()],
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
        let start = |name: &str, work: &str| {
            let (signins, made) = prepare(rt, data.path(), tag, &[Agent::Claude], &user);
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
                network: SandboxNetwork::None,
                provider_proxy: None,
                keyed: Vec::new(),
                signins,
                agents: vec![Install {
                    family: Family::Claude,
                    volume: install.clone(),
                }],
            };
            let args = build_workspace_run_args(&spec).unwrap();
            let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
            docker(&rest).unwrap();
            made
        };
        let claude = |what: &str| format!("\"$HOME/.local/bin/claude\" {what}");

        // The first sandbox: its place is made, given to its user, and the agent signs in.
        assert_eq!(start(&names[0], &one), [Agent::Claude]);
        assert_eq!(said(&names[0], &claude("whoami")), "not signed in");
        said(&names[0], &claude("login"));
        said(&names[0], &claude("chat 'project one talk'"));
        assert_eq!(said(&names[0], &claude("past")), "-work\nproject one talk");
        assert_eq!(
            said(&names[0], "stat -c '%u:%g %a' \"$CLAUDE_CONFIG_DIR\""),
            "1234:1234 700"
        );
        container::remove_container(rt, &names[0]).unwrap();

        // The second, of another project: signed in, and nothing of the first one's work.
        assert!(start(&names[1], &two).is_empty());
        assert_eq!(
            said(&names[1], &claude("whoami")),
            "made-up-stand-in-not-a-credential"
        );
        assert_eq!(said(&names[1], &claude("past")), "");
        // What the runtime tells of it is the mount and the variable, nothing it holds.
        let inspect = String::from_utf8(docker(&["inspect", "--", &names[1]]).unwrap()).unwrap();
        assert!(inspect.contains(&place));
        assert!(inspect.contains("CLAUDE_CONFIG_DIR=/opt/align52/signin/claude"));
        assert!(!inspect.contains("made-up") && !inspect.contains("project one"));
        // Kept: Settings sees it. Open: it cannot be removed, and the person is told why.
        assert_eq!(
            kept(rt).iter().map(|k| k.agent).collect::<Vec<_>>(),
            ["claude"]
        );
        let refused = remove(rt, data.path(), Agent::Claude).unwrap_err();
        assert_eq!(refused, "An open sandbox uses it. End that sandbox first.");

        // The sweep takes the sandbox and leaves the sign-in.
        let report = container::sweep_labelled(rt, tag, &Default::default()).unwrap();
        assert_eq!(report.removed_containers, [names[1].clone()]);
        let shared = Shared::default();
        shared.set(true);
        let swept = shared.sweep(rt, data.path());
        assert!(!swept.contains(&place), "{swept:?}");
        assert_eq!(volume_state(rt, &place), Volume::Ours);

        // Removed: the next sandbox's agent asks to sign in again.
        remove(rt, data.path(), Agent::Claude).unwrap();
        assert_eq!(volume_state(rt, &place), Volume::Missing);
        assert!(kept(rt).is_empty());
        assert_eq!(start(&names[2], &one), [Agent::Claude]);
        assert_eq!(said(&names[2], &claude("whoami")), "not signed in");
        container::remove_container(rt, &names[2]).unwrap();
        remove(rt, data.path(), Agent::Claude).unwrap();
    }
}
