//! The one sign-in an agent keeps for every sandbox (design/agent-setup/NOTES.md, section 5, "Built:
//! one sign-in for every sandbox").
//!
//! A sandbox's home is thrown away with it, and so is the agent's folder in it: its settings,
//! its hooks, its trust of a folder, its conversations. Only the agent's sign-in file is kept, in
//! one named volume of Align52's per agent and runtime, so that a person signs in once and every
//! later sandbox of that agent is signed in. Nothing else that comes from one sandbox is ever read
//! in another as configuration. The agent writes the file itself, with its maker's flow; Align52
//! creates the place, gives it to the sandbox's user and removes it on request. The sandbox
//! checks file metadata and JSON structure at startup. No token reaches the host.
//!
//! | Agent | Its sign-in file | How it reaches the place | Observed without signing in (Claude Code 2.1.347, Codex 0.177.4, Antigravity 1.6.0) |
//! | --- | --- | --- | --- |
//! | Claude Code | `.credentials.json` | `CLAUDE_SECURESTORAGE_CONFIG_DIR`, its own variable for where its sign-in is stored, apart from its configuration folder | signed in from a fresh folder; a renewal writes the place's file (a new file renamed over it, its locks beside it); a `settings.json` in the place is never read; its sign-out removes the place's file |
//! | Antigravity | `antigravity-oauth-token-unified` | link from its CLI home | Linux 1.6.0 checks for an empty session marker then opens the unified token. Recreate the marker only for a saved token. Its file store uses JSON and os.WriteFile (follows links). A live OAuth save has not been tested. |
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
//! of the project runs, everything in it but a sound sign-in file, after making the place and what
//! it removes its own again; if what is left is anything else, the sandbox does not start, and the
//! person is told to remove the kept sign-in in Settings › Agents.
//!
//! OpenCode and Pi get none: OpenCode's maker documents moving a sign-in with
//! `opencode auth export` and `import`, which would pass it through Align52; Pi's says not to
//! mount its folder.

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
const MOST: u64 = 64 << 10;
/// What a sandbox's start leaves in its home once its kept places are checked and sound.
pub(super) const CHECKED: &str = ".align52-signin-checked";
/// What it leaves instead, followed by the agent's id, for a place it could not make sound: the
/// sandbox then does not start (`Manager::create`), and nothing of its project has run.
pub(super) const UNSAFE: &str = ".align52-signin-unsafe-";

/// An agent whose own program can keep its sign-in, and only that, outside its folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Agent {
    Claude,
    Codex,
    Antigravity,
}

impl Agent {
    pub const ALL: [Self; 3] = [Self::Claude, Self::Codex, Self::Antigravity];

    /// The agent of a shared install's family; none for one whose maker documents no such folder.
    pub fn of(family: Family) -> Option<Self> {
        match family {
            Family::Claude => Some(Self::Claude),
            Family::Codex => Some(Self::Codex),
            Family::Antigravity => Some(Self::Antigravity),
            Family::OpenCode => None,
        }
    }

    /// The agent as the app names it (`core/src/agents.rs`).
    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "agy",
        }
    }

    pub fn of_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|agent| agent.id() == id)
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Antigravity => "Antigravity",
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
            Self::Antigravity => "/opt/align52/signin/agy",
        }
    }

    /// The one file in the place the agent reads and writes: its sign-in, under its own name.
    pub fn file(self) -> &'static str {
        match self {
            Self::Claude => ".credentials.json",
            Self::Codex => "auth.json",
            Self::Antigravity => "antigravity-oauth-token-unified",
        }
    }

    /// The agent's own variable that puts its sign-in, and nothing else of it, in the place:
    /// Claude Code's program names `CLAUDE_SECURESTORAGE_CONFIG_DIR` for where it stores its
    /// sign-in, apart from its configuration folder. Codex and Antigravity get links.
    pub fn variable(self) -> Option<&'static str> {
        match self {
            Self::Claude => Some("CLAUDE_SECURESTORAGE_CONFIG_DIR"),
            Self::Codex | Self::Antigravity => None,
        }
    }

    /// Where in the sandbox's own home a link to the place's file stands for the agent's own.
    fn link(self) -> Option<&'static str> {
        match self {
            Self::Claude => None,
            Self::Codex => Some(".codex/auth.json"),
            Self::Antigravity => Some(".gemini/antigravity-cli/antigravity-oauth-token-unified"),
        }
    }

    /// What the agent itself puts beside its sign-in file while it writes it, as shell patterns:
    /// its locks and the new file it renames over the old (the table above). Only these stay
    /// beside the file while a sandbox of the same project has the place open.
    fn beside(self) -> &'static str {
        match self {
            Self::Claude => {
                ".storage-write.lock|.oauth_refresh.lock|.oauth_refresh.lock.owner|.credentials.json.tmp.*"
            }
            Self::Codex => "auth.json.lock|.auth-*",
            Self::Antigravity => "",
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
/// project runs, then leave [`CHECKED`] in its home when every one is sound, or [`UNSAFE`] and
/// the agent's id for each that is not.
pub(super) fn start_lines(mounts: &[Mount], uid: u32) -> String {
    if mounts.is_empty() {
        return String::new();
    }
    let mut lines = String::from("unsafe=''\n");
    for m in mounts {
        lines.push_str(&check_lines(m.agent.folder(), m.agent, uid, m.alone));
        lines.push_str(&format!(" || unsafe=\"$unsafe {}\"\n", m.agent.id()));
    }
    lines.push_str(&format!(
        "if [ -z \"$unsafe\" ]; then : > \"$HOME/{CHECKED}\"; else for a in $unsafe; do : > \"$HOME/{UNSAFE}$a\"; done; fi\n"
    ));
    lines
}

/// What the core runs in a new sandbox to wait for its start's check: it says `checked`, or
/// `unsafe` and an agent's id, or `late` when the check has not ended in 30 seconds (a program of
/// an earlier sandbox can leave a very large tree in a place).
pub(super) fn wait_script() -> String {
    let ids = Agent::ALL.map(Agent::id).join(" ");
    format!(
        "i=0; while :; do [ -e \"$HOME/{CHECKED}\" ] && {{ echo checked; exit 0; }}; \
         for a in {ids}; do [ -e \"$HOME/{UNSAFE}$a\" ] && {{ echo \"unsafe $a\"; exit 0; }}; done; \
         i=$((i+1)); [ \"$i\" -lt 30 ] || {{ echo late; exit 0; }}; sleep 1; done"
    )
}

/// The start's outcome from what [`wait_script`] said: a sandbox whose kept place is not sound,
/// or whose check did not end in time, does not start, and the person is told what to do.
pub(super) fn checked(said: &str) -> Result<(), String> {
    match said.trim() {
        "checked" => Ok(()),
        said => match said.strip_prefix("unsafe ").and_then(Agent::of_id) {
            Some(agent) => Err(format!(
                "The sandbox did not start: the sign-in {} keeps for sandboxes could not be made safe to use here. Remove it in Settings › Agents, then start the sandbox again.",
                agent.name()
            )),
            None => Err("The sandbox did not start: the check of the sign-in kept for sandboxes did not end in time. If this happens again, remove it in Settings › Agents.".to_owned()),
        },
    }
}

/// POSIX `awk` script that validates standard input is a single RFC 8259 JSON object (`{ ... }`),
/// exiting 0 if valid and 1 otherwise, printing nothing. Callers map NUL bytes to `\001` first so
/// binary payloads cannot truncate input before parsing.
const JSON_OBJECT_AWK: &str = r#"function ws(){while(p<=n){c=substr(s,p,1);if(c==" "||c=="\t"||c=="\r"||c=="\n")p++;else break}}
function str(   c,h){if(substr(s,p,1)!="\"")return 0;p++;while(p<=n){c=substr(s,p,1);if(c=="\""){p++;return 1}if(c=="\\"){p++;if(p>n)return 0;c=substr(s,p,1);if(index("\"\\/bfnrt",c)>0){p++;continue}if(c=="u"){h=substr(s,p+1,4);if(length(h)!=4||h!~/^[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]$/)return 0;p+=5;continue}return 0}if(c~/[\001-\037]/)return 0;p++}return 0}
function num(   c){if(substr(s,p,1)=="-")p++;if(p>n)return 0;c=substr(s,p,1);if(c=="0"){p++}else if(c~/[1-9]/){p++;while(p<=n&&substr(s,p,1)~/[0-9]/)p++}else return 0;if(p<=n&&substr(s,p,1)=="."){p++;if(p>n||substr(s,p,1)!~/[0-9]/)return 0;while(p<=n&&substr(s,p,1)~/[0-9]/)p++}if(p<=n&&substr(s,p,1)~/[eE]/){p++;if(p<=n&&substr(s,p,1)~/[+-]/)p++;if(p>n||substr(s,p,1)!~/[0-9]/)return 0;while(p<=n&&substr(s,p,1)~/[0-9]/)p++}return 1}
function arr(d){if(d>32||substr(s,p,1)!="[")return 0;p++;ws();if(p<=n&&substr(s,p,1)=="]"){p++;return 1}while(1){if(!val(d+1))return 0;ws();if(p<=n&&substr(s,p,1)==","){p++;ws();continue}if(p<=n&&substr(s,p,1)=="]"){p++;return 1}return 0}}
function obj(d){if(d>32||substr(s,p,1)!="{")return 0;p++;ws();if(p<=n&&substr(s,p,1)=="}"){p++;return 1}while(1){if(!str())return 0;ws();if(p>n||substr(s,p,1)!=":")return 0;p++;ws();if(!val(d+1))return 0;ws();if(p<=n&&substr(s,p,1)==","){p++;ws();continue}if(p<=n&&substr(s,p,1)=="}"){p++;return 1}return 0}}
function val(d,   c){if(d>32||p>n)return 0;c=substr(s,p,1);if(c=="{")return obj(d);if(c=="[")return arr(d);if(c=="\"")return str();if(c=="-"||c~/[0-9]/)return num();if(substr(s,p,4)=="true"){p+=4;return 1}if(substr(s,p,5)=="false"){p+=5;return 1}if(substr(s,p,4)=="null"){p+=4;return 1}return 0}
BEGIN{s=""}
{s=(NR==1?$0:s"\n"$0)}
END{n=length(s);p=1;ws();ok=obj(0);ws();exit(ok&&p>n?0:1)}"#;

/// The check of one kept place, by names, `ls`, and JSON-object structure validation (printing and
/// copying nothing). The place is made the sandbox's user's own again first (a program of an
/// earlier sandbox may have taken away its right to write there). Where the sandbox has the place
/// to itself, each thing it removes is made removable first, never through a link; where a sandbox
/// of the same project has it open, nothing is walked: a program there could swap a thing for a
/// link between the test and `chmod -R`, which follows a link named on its command line, and
/// change modes in this sandbox's own files. What cannot be removed as it is then fails the check.
/// The sign-in file stays only as a regular file of the sandbox's user with one name, at most
/// [`MOST`] bytes (64 KiB), and containing a valid JSON object; a place the sandbox has to itself
/// keeps nothing else, one a sandbox of the same project has open also what that sandbox's agent
/// puts beside the file ([`Agent::beside`]). Then what is there is checked once more: anything
/// else, or a place it could not make its own, fails it, and nothing of a failure is ignored. In
/// a subshell, so the start script's arguments stay. The agent's link, if it has one, is made in
/// the sandbox's home last; without it the agent only asks to sign in.
fn check_lines(folder: &str, agent: Agent, uid: u32, alone: bool) -> String {
    let file = format!("{folder}/{}", agent.file());
    let beside = match alone || agent.beside().is_empty() {
        true => String::new(),
        false => format!("{}) [ ! -L \"$1\" ] ;; ", agent.beside()),
    };
    let loosen = match alone {
        true => "\x20 [ -L \"$e\" ] || chmod -R u+rwx -- \"$e\" 2>/dev/null\n",
        false => "",
    };
    let mut lines = format!(
        "(\n\
         set +e\n\
         k='{folder}'\n\
         f='{file}'\n\
         sound() {{ [ ! -L \"$f\" ] && [ -f \"$f\" ] && ls -lnd -- \"$f\" 2>/dev/null | {{ read -r m n u g s r && case \"$m\" in -*) true ;; *) false ;; esac && [ \"$n\" = 1 ] && [ \"$u\" = '{uid}' ] && case \"$s\" in ''|*[!0-9]*) false ;; *) [ \"$s\" -le {MOST} ] ;; esac; }} && LC_ALL=C tr '\\0' '\\001' <\"$f\" 2>/dev/null | LC_ALL=C awk '{JSON_OBJECT_AWK}' 2>/dev/null; }}\n\
         fits() {{ if [ \"$1\" = \"$f\" ]; then sound; else case \"${{1##*/}}\" in {beside}*) false ;; esac; fi; }}\n\
         chmod 700 \"$k\" && [ -r \"$k\" ] && [ -w \"$k\" ] && [ -x \"$k\" ] || exit 1\n\
         for e in \"$k\"/* \"$k\"/.[!.]* \"$k\"/..?*; do\n\
         \x20 {{ [ -e \"$e\" ] || [ -L \"$e\" ]; }} || continue\n\
         \x20 fits \"$e\" && continue\n\
         {loosen}\
         \x20 rm -rf -- \"$e\" 2>/dev/null\n\
         done\n\
         for e in \"$k\"/* \"$k\"/.[!.]* \"$k\"/..?*; do\n\
         \x20 {{ [ -e \"$e\" ] || [ -L \"$e\" ]; }} || continue\n\
         \x20 fits \"$e\" || exit 1\n\
         done\n"
    );
    if let Some(link) = agent.link() {
        let dir = link.rsplit_once('/').map_or("", |(dir, _)| dir);
        lines.push_str(&format!(
            "if [ ! -e \"$HOME/{link}\" ] && [ ! -L \"$HOME/{link}\" ]; then mkdir -p \"$HOME/{dir}\" && ln -s \"$f\" \"$HOME/{link}\" || exit 1; fi\n"
        ));
        if agent == Agent::Antigravity {
            // Without the marker login --status looks for the older, non-unified token.
            lines.push_str(&format!(
                "if [ -f \"$f\" ]; then (set -C; : > \"$HOME/{link}-session\") || exit 1; fi\n"
            ));
        }
    }
    lines.push_str("exit 0\n)");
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
    /// The agents whose place another container has open (a sandbox of another project, or one
    /// without a project's label), or whose use the runtime could not say: they sign in for this
    /// sandbox alone.
    pub busy: Vec<Agent>,
    /// The agents whose place could not be given to the sandbox's user, in time or at all: they
    /// sign in for this sandbox alone too, and the person is pointed to Settings › Agents.
    pub unready: Vec<Agent>,
}

/// The kept places a new sandbox of `project` mounts. A place that cannot be made or given is
/// left out, and so is one another container has open unless all of them are sandboxes of the
/// same project: the agent then asks to sign in, as in a sandbox before. The caller holds its
/// start turn until the sandbox's start has checked its places, so two starts never both find a
/// place free, and a removal never lands between.
pub fn prepare(
    runtime: Runtime,
    data: &Path,
    app_tag: &str,
    agents: &[Agent],
    user: &ResolvedUser,
    project: &str,
) -> Prepared {
    prepare_with(
        runtime,
        data,
        agents,
        user,
        project,
        |volume| volume_state(runtime, volume),
        |agent, volume| run(&build_volume_args(runtime, agent, volume), CMD_TIMEOUT),
        |volume, project| open_by(runtime, volume, project),
        |volume, user| {
            run(
                &build_owner_args(runtime, app_tag, volume, user),
                OWNER_TIMEOUT,
            )
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn prepare_with(
    runtime: Runtime,
    data: &Path,
    agents: &[Agent],
    user: &ResolvedUser,
    project: &str,
    mut inspect: impl FnMut(&str) -> Volume,
    mut create: impl FnMut(Agent, &str) -> Result<(), String>,
    mut open: impl FnMut(&str, &str) -> Option<(usize, usize)>,
    mut give_owner: impl FnMut(&str, &ResolvedUser) -> Result<(), String>,
) -> Prepared {
    let prefix = container::name_prefix();
    let mut owners = Owners::load(data);
    let mut done = Prepared::default();
    for &agent in agents {
        let volume = agent.volume(&prefix);
        let key = record(runtime, &volume);
        let state = inspect(&volume);
        if state == Volume::Other {
            continue;
        }
        let shared = if state == Volume::Missing {
            owners.0.remove(&key);
            if let Err(why) = create(agent, &volume) {
                crate::serve::say(format_args!(
                    "align52: the sandbox sign-in place for {} was not made: {why}",
                    agent.name()
                ));
                continue;
            }
            done.made.push(agent);
            Share::Alone
        } else {
            share(open(&volume, project))
        };
        if shared == Share::Busy {
            done.busy.push(agent);
            continue;
        }
        let owner = owner_of(user);
        if owners.0.get(&key) != Some(&owner) {
            if shared == Share::Shared {
                done.busy.push(agent);
                continue;
            }
            if let Err(why) = give_owner(&volume, user) {
                crate::serve::say(format_args!(
                    "align52: the sandbox sign-in place for {} was not given to the sandbox's user: {why}",
                    agent.name()
                ));
                done.unready.push(agent);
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

/// The kept places there are on `runtime`, or none when it does not answer: that a stopped
/// runtime shows no place says nothing about the places. Only their existence is asked, of all of
/// them in one process.
pub fn kept(runtime: Runtime) -> Option<Vec<Kept>> {
    let ours = format!("label={LABEL_ROLE}={ROLE}");
    let out = container::run_cmd(
        container::runtime_program(runtime),
        &["volume", "ls", "--filter", &ours, "--format", "{{.Name}}"],
        container::ANSWER_TIMEOUT,
    )
    .ok()?;
    Some(kept_in(
        runtime,
        &String::from_utf8_lossy(&out),
        &container::name_prefix(),
    ))
}

/// The agents whose place is among the runtime's `volumes`, one name to a line. Another app's
/// place (a test's, with its own prefix) is none of this one's.
fn kept_in(runtime: Runtime, volumes: &str, prefix: &str) -> Vec<Kept> {
    Agent::ALL
        .into_iter()
        .filter(|agent| {
            let volume = agent.volume(prefix);
            volumes.lines().any(|name| name.trim() == volume)
        })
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
        // The mark only when every place is sound; otherwise one that names the agent.
        assert!(lines.ends_with(
            "if [ -z \"$unsafe\" ]; then : > \"$HOME/.align52-signin-checked\"; \
             else for a in $unsafe; do : > \"$HOME/.align52-signin-unsafe-$a\"; done; fi\n"
        ));
        assert!(lines.contains(") || unsafe=\"$unsafe claude\"\n"));
        assert!(lines.contains(") || unsafe=\"$unsafe codex\"\n"));
        // Nothing of the check is ignored: no `|| :`, no `|| true`.
        for never in ["|| :", "|| true"] {
            assert!(!lines.contains(never), "{never}");
        }
        // It checks names, `ls`, and JSON object structure, never copying or printing the file.
        for never in ["cat ", "cp ", "head", "grep", "tar ", "print"] {
            assert!(!lines.contains(never), "{never}");
        }
        assert_eq!(Agent::of(Family::OpenCode), None);
    }

    /// A sandbox whose start could not make a place sound, or whose check did not end in time,
    /// does not start, and the person is told where to remove the kept sign-in.
    #[test]
    fn a_start_with_an_unsound_place_does_not_start() {
        assert_eq!(checked("checked\n"), Ok(()));
        let unsafe_ = checked("unsafe codex\n").unwrap_err();
        assert!(unsafe_.contains("the sign-in Codex keeps for sandboxes could not be made safe"));
        for said in ["late", "", "unsafe someone"] {
            let why = checked(said).unwrap_err();
            assert!(why.contains("did not end in time"), "{said}");
        }
        for why in [unsafe_, checked("late").unwrap_err()] {
            assert!(why.contains("Settings › Agents"), "{why}");
        }
        let wait = wait_script();
        assert!(wait.contains("[ -e \"$HOME/.align52-signin-checked\" ]"));
        assert!(
            wait.contains(
                "for a in claude codex agy; do [ -e \"$HOME/.align52-signin-unsafe-$a\" ]"
            )
        );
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
        assert_eq!(
            wanted(Providers, [Family::Claude, Family::Codex]),
            vec![Agent::Claude, Agent::Codex]
        );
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
        // A place a sandbox has to itself keeps only the file; one shared within a project also
        // what the other sandbox's agent puts beside it.
        let alone = check_lines("/k", Agent::Codex, 1, true);
        let shared = check_lines("/k", Agent::Codex, 1, false);
        assert!(alone.contains("case \"${1##*/}\" in *) false ;; esac"));
        // Only a place the sandbox has to itself is walked to make things removable: in a shared
        // one a program of the other sandbox could swap a thing for a link before the walk.
        assert!(alone.contains("[ -L \"$e\" ] || chmod -R u+rwx -- \"$e\""));
        assert!(!shared.contains("chmod -R"));
        assert!(shared.contains(
            "case \"${1##*/}\" in auth.json.lock|.auth-*) [ ! -L \"$1\" ] ;; *) false ;; esac"
        ));
        assert!(check_lines("/k", Agent::Claude, 1, false).contains(
            ".storage-write.lock|.oauth_refresh.lock|.oauth_refresh.lock.owner|.credentials.json.tmp.*)"
        ));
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
    /// its agent's lock stays and nothing else. A program of an earlier sandbox that took away the
    /// right to write in the place or in a folder of it (`chmod 500`, `chmod 000`) does not stop
    /// that: the place is made the user's own again first. A place it cannot make its own fails
    /// the check, never in silence. Codex gets its link.
    #[cfg(unix)]
    #[test]
    fn the_check_at_start_keeps_only_a_sound_sign_in() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        // SAFETY: geteuid takes no arguments and returns this process's user.
        #[allow(unsafe_code)]
        let uid = unsafe { libc::geteuid() };
        let root = tempfile::tempdir().unwrap();
        let (kept, home) = (root.path().join("kept"), root.path().join("home"));
        let outside = root.path().join("outside.json");
        fs::write(&outside, "{\"outside\":1}").unwrap();
        let file = kept.join("auth.json");
        let mode = |path: &Path, mode: u32| {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap()
        };
        // Whether the check passed, by the mark the start script leaves.
        let check_in = |folder: &Path, alone: bool| -> bool {
            fs::create_dir_all(&home).unwrap();
            let lines = check_lines(folder.to_str().unwrap(), Agent::Codex, uid, alone);
            let script = format!("{lines} && : > \"$HOME/sound\" || : > \"$HOME/unsafe\"");
            let status = std::process::Command::new("sh")
                .args(["-euc", &script])
                .env("HOME", &home)
                .status()
                .unwrap();
            assert!(status.success());
            let (sound, unsafe_) = (home.join("sound").exists(), home.join("unsafe").exists());
            assert!(sound != unsafe_);
            sound
        };
        let check = |alone: bool| check_in(&kept, alone);
        let names = || {
            let mut names: Vec<String> = fs::read_dir(&kept)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        let reset = || {
            if kept.exists() {
                let _ = std::process::Command::new("chmod")
                    .args(["-R", "u+rwx"])
                    .arg(&kept)
                    .status();
            }
            let _ = fs::remove_dir_all(&kept);
            let _ = fs::remove_dir_all(&home);
            fs::create_dir_all(&kept).unwrap();
        };
        let untouched = || assert_eq!(fs::read_to_string(&outside).unwrap(), "{\"outside\":1}");

        // Alone: the sound sign-in stays, a stray settings.json and a stray folder go.
        reset();
        fs::write(&file, "{\"made-up\":1}").unwrap();
        fs::write(kept.join("settings.json"), "{\"hooks\":\"stand-in\"}").unwrap();
        fs::create_dir_all(kept.join(".claude/hooks")).unwrap();
        assert!(check(true));
        assert_eq!(names(), ["auth.json"]);
        assert_eq!(fs::read_link(home.join(".codex/auth.json")).unwrap(), file);

        // A link where the sign-in belongs is removed, and what it pointed at is untouched.
        reset();
        symlink(&outside, &file).unwrap();
        assert!(check(true));
        assert!(names().is_empty());
        untouched();

        // A folder under the sign-in's name is removed, even with a folder in it that cannot be
        // written.
        reset();
        fs::create_dir_all(file.join("d")).unwrap();
        fs::write(file.join("d/x"), "").unwrap();
        mode(&file.join("d"), 0o500);
        assert!(check(true));
        assert!(names().is_empty());

        // A file larger than a sign-in is removed.
        reset();
        fs::File::create(&file).unwrap().set_len(MOST + 1).unwrap();
        assert!(check(true));
        assert!(names().is_empty());

        // A file with a second name is removed, and so is the second name.
        reset();
        fs::write(&file, "{}").unwrap();
        fs::hard_link(&file, kept.join("second")).unwrap();
        assert!(check(false));
        assert!(names().is_empty());

        // Shared with a sandbox of the same project: its agent's lock stays; a stray, or a link
        // under the lock's name, goes.
        reset();
        fs::write(&file, "{}").unwrap();
        fs::write(kept.join(".auth-tmp1"), "").unwrap();
        symlink(&outside, kept.join("auth.json.lock")).unwrap();
        fs::write(kept.join("settings.json"), "").unwrap();
        assert!(check(false));
        assert_eq!(names(), [".auth-tmp1", "auth.json"]);
        reset();
        fs::write(kept.join("auth.json.lock"), "").unwrap();
        assert!(check(false));
        assert_eq!(names(), ["auth.json.lock"]);
        // Shared, nothing is walked: a folder that cannot be written stays, and the check fails,
        // never in silence (as root it could be removed as it is).
        if uid != 0 {
            reset();
            fs::write(&file, "{}").unwrap();
            fs::create_dir_all(kept.join("d")).unwrap();
            fs::write(kept.join("d/x"), "").unwrap();
            mode(&kept.join("d"), 0o500);
            assert!(!check(false));
            assert!(names().contains(&"d".to_owned()));
        }

        // A program of an earlier sandbox plants a link and a lock, then takes away the right to
        // write in the place: the link still goes, never followed.
        for locked in [0o500, 0o000] {
            reset();
            symlink(&outside, &file).unwrap();
            fs::write(kept.join("auth.json.lock"), "").unwrap();
            mode(&kept, locked);
            assert!(check(true), "{locked:o}");
            assert!(names().is_empty(), "{locked:o}");
            untouched();
        }
        // The same with a folder in it that cannot be written.
        reset();
        symlink(&outside, &file).unwrap();
        fs::create_dir_all(kept.join("d")).unwrap();
        fs::write(kept.join("d/x"), "").unwrap();
        mode(&kept.join("d"), 0o500);
        assert!(check(true));
        assert!(names().is_empty());
        untouched();

        // A place the start cannot make its own fails the check: here one that is not there.
        reset();
        assert!(!check_in(&root.path().join("missing"), true));

        // An agent that has a file of its own already keeps it: no link replaces it.
        reset();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(home.join(".codex/auth.json"), "{}").unwrap();
        assert!(check(true));
        assert!(
            !fs::symlink_metadata(home.join(".codex/auth.json"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[test]
    fn same_project_sandbox_with_different_uid_finds_signin_busy_instead_of_chowning() {
        let data = tempfile::tempdir().unwrap();
        let rt = Runtime::Docker;
        let volume = Agent::Claude.volume(&container::name_prefix());
        let mut owners = Owners::load(data.path());
        owners.0.insert(record(rt, &volume), owner_of(&user(1000)));
        owners.save(data.path());

        let mut chowned = false;
        let done = prepare_with(
            rt,
            data.path(),
            &[Agent::Claude],
            &user(1001),
            "proj-a",
            |_| Volume::Ours,
            |_, _| unreachable!(),
            |_, _| Some((1, 1)),
            |_, _| {
                chowned = true;
                Ok(())
            },
        );
        assert!(
            !chowned,
            "must not chown while another same-project sandbox holds the volume"
        );
        assert_eq!(done.busy, [Agent::Claude]);
        assert!(done.mounts.is_empty());

        // Same UID shares without chowning.
        let shared = prepare_with(
            rt,
            data.path(),
            &[Agent::Claude],
            &user(1000),
            "proj-a",
            |_| Volume::Ours,
            |_, _| unreachable!(),
            |_, _| Some((1, 1)),
            |_, _| unreachable!(),
        );
        assert!(shared.busy.is_empty());
        assert_eq!(shared.mounts.len(), 1);
        assert!(!shared.mounts[0].alone);
    }

    #[cfg(unix)]
    #[test]
    fn kept_signin_file_must_be_a_json_object_of_at_most_64_kib() {
        // SAFETY: geteuid takes no arguments and returns this process's user.
        #[allow(unsafe_code)]
        let uid = unsafe { libc::geteuid() };
        let root = tempfile::tempdir().unwrap();
        let (kept, home) = (root.path().join("kept"), root.path().join("home"));
        let file = kept.join(".credentials.json");
        let run_check = |contents: &[u8]| -> bool {
            let _ = fs::remove_dir_all(&kept);
            let _ = fs::remove_dir_all(&home);
            fs::create_dir_all(&kept).unwrap();
            fs::create_dir_all(&home).unwrap();
            fs::write(&file, contents).unwrap();
            let lines = check_lines(kept.to_str().unwrap(), Agent::Claude, uid, true);
            let script = format!("{lines} && : > \"$HOME/sound\" || : > \"$HOME/unsafe\"");
            let status = std::process::Command::new("sh")
                .args(["-euc", &script])
                .env("HOME", &home)
                .status()
                .unwrap();
            assert!(status.success());
            assert!(home.join("sound").exists());
            file.exists()
        };

        assert!(run_check(
            br#"{"claudeAiOauth":{"accessToken":"tok","expiresAt":1}}"#
        ));
        // Non-object JSON, malformed JSON, raw text, and NUL bytes must be rejected and removed.
        for bad in [
            &b""[..],
            &b"plain text secret"[..],
            &b"[1,2,3]"[..],
            &b"\"just a string\""[..],
            &b"true"[..],
            &b"{\"a\":1} trailing"[..],
            &b"{\"a\":\"x\0y\"}"[..],
            &b"{}\0"[..],
        ] {
            assert!(
                !run_check(bad),
                "expected rejection for {:?}",
                String::from_utf8_lossy(bad)
            );
        }
        // Size cap is 64 KiB: a 64 KiB JSON object stays, 64 KiB + 1 byte is removed.
        let mut exact = b"{\"k\":\"".to_vec();
        exact.resize(65_536 - 2, b'a');
        exact.extend_from_slice(b"\"}");
        assert_eq!(exact.len(), 65_536);
        assert!(run_check(&exact), "exact 64 KiB JSON object should be kept");

        let mut too_big = b"{\"k\":\"".to_vec();
        too_big.resize(65_536 - 1, b'a');
        too_big.extend_from_slice(b"\"}");
        assert_eq!(too_big.len(), 65_537);
        assert!(
            !run_check(&too_big),
            "JSON object over 64 KiB must be removed"
        );
    }

    #[cfg(unix)]
    #[test]
    fn antigravity_keeps_only_the_unified_token_between_fresh_homes() {
        use std::os::unix::fs::MetadataExt;
        use std::process::Command;
        let root = tempfile::tempdir().unwrap();
        let kept = root.path().join("kept");
        fs::create_dir(&kept).unwrap();
        let agent = Agent::of_id("agy").unwrap();
        let token = kept.join(agent.file());
        let uid = fs::metadata(&kept).unwrap().uid();
        let stub = root.path().join("stand-in");
        fs::write(
            &stub,
            r#"set -eu
d="$HOME/.gemini/antigravity-cli"
t="$d/antigravity-oauth-token-unified"
case "$*" in
    "login --status") [ -f "$t-session" ] && [ -s "$t" ] ;;
    "login --no-browser")
        printf '{"stand_in":true}' > "$t"
        touch "$t-session" "$d/settings.json" "$d/history"
        mkdir "$d/cache" ;;
    *) exit 2 ;;
esac"#,
        )
        .unwrap();
        let start = |name: &str, alone| {
            let home = root.path().join(name);
            fs::create_dir(&home).unwrap();
            let check = check_lines(kept.to_str().unwrap(), agent, uid, alone);
            assert!(
                Command::new("sh")
                    .args(["-euc", &check])
                    .env("HOME", &home)
                    .status()
                    .unwrap()
                    .success()
            );
            home
        };
        let run = |home: &Path, arg: &str| {
            Command::new("sh")
                .arg(&stub)
                .args(["login", arg])
                .env("HOME", home)
                .status()
                .unwrap()
                .code()
        };
        let one = start("one", true);
        assert_eq!(run(&one, "--status"), Some(1));
        assert_eq!(run(&one, "--no-browser"), Some(0));
        assert!(token.is_file());
        assert_eq!(run(&start("shared", false), "--status"), Some(0));
        fs::write(kept.join("settings.json"), "{}").unwrap();
        let next = start("two", true);
        assert_eq!(run(&next, "--status"), Some(0));
        assert_eq!(fs::read_dir(&kept).unwrap().count(), 1);
        assert_eq!(
            fs::read_dir(next.join(".gemini/antigravity-cli"))
                .unwrap()
                .count(),
            2
        );
        fs::remove_file(&token).unwrap();
        std::os::unix::fs::symlink(&stub, &token).unwrap();
        assert_eq!(run(&start("three", true), "--status"), Some(1));
        assert!(!token.exists() && stub.exists());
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
login) mkdir -p "$store" && printf '{"made_up":"stand-in-not-a-credential"}\n' > "$store/.credentials.json.tmp.$$" && mv -f "$store/.credentials.json.tmp.$$" "$store/.credentials.json" ;;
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
        let names: Vec<String> = (1..=17).map(|n| format!("{prefix}s{n}")).collect();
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
        // A start as `Manager::create` makes it, with what its wait for the check said.
        let try_start = |name: &str, work: &str, project: &str, agents: &[Agent]| {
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
                signins: done.mounts.clone(),
                agents: vec![Install {
                    family: Family::Claude,
                    volume: install.clone(),
                }],
            };
            let args = build_workspace_run_args(&spec).unwrap();
            let rest: Vec<&str> = args[1..].iter().map(String::as_str).collect();
            docker(&rest).unwrap();
            let outcome = match done.mounts.is_empty() {
                true => Ok(()),
                false => checked(&said(name, &wait_script())),
            };
            (done, outcome)
        };
        let start = |name: &str, work: &str, project: &str, agents: &[Agent]| {
            let (done, outcome) = try_start(name, work, project, agents);
            assert_eq!(outcome, Ok(()), "{name}");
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
            r#"{"made_up":"stand-in-not-a-credential"}"#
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
            r#"{"made_up":"stand-in-not-a-credential"}"#
        );
        assert_eq!(
            in_place(&names[3]),
            ".credentials.json\n.storage-write.lock"
        );
        container::remove_container(rt, &names[3]).unwrap();

        // Kept: Settings sees it. Open: it cannot be removed, and the person is told why.
        assert_eq!(
            kept(rt)
                .unwrap()
                .iter()
                .map(|k| k.agent)
                .collect::<Vec<_>>(),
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

        // A program of project one plants a link to a file of the next sandbox's worktree where
        // Codex's sign-in belongs, and a lock, and takes away the right to write in the place or
        // in a folder of it. Project two's next start still has a clean place: Codex's save
        // goes into the place, never through the planted link.
        let codex = "/opt/align52/signin/codex";
        let plant = "ln -sf /work/.align52-probe auth.json && touch auth.json.lock";
        let plants = [
            format!("cd {codex} && {plant} && chmod 500 ."),
            format!("cd {codex} && {plant} && mkdir d && touch d/x && chmod 500 d"),
            format!(
                "cd {codex} && rm -f auth.json && mkdir -p auth.json/d && touch auth.json/d/x && chmod 500 auth.json/d"
            ),
            format!("cd {codex} && {plant} && chmod 000 ."),
        ];
        for (i, planted) in plants.iter().enumerate() {
            let (p1, p2) = (&names[6 + 2 * i], &names[7 + 2 * i]);
            assert!(start(p1, &one, "p1", &[Agent::Codex]).mounts[0].alone);
            said(p1, planted);
            container::remove_container(rt, p1).unwrap();
            let next = start(p2, &two, "p2", &[Agent::Codex]);
            assert!(next.mounts[0].alone, "{planted}");
            assert_eq!(said(p2, &format!("ls -A {codex}")), "", "{planted}");
            assert_eq!(said(p2, &format!("stat -c '%u %a' {codex}")), "1234 700");
            said(
                p2,
                r#"printf '{"made_up":true}\n' > "$HOME/.codex/auth.json""#,
            );
            assert_eq!(said(p2, &format!("ls -A {codex}")), "auth.json");
            assert_eq!(
                said(
                    p2,
                    "[ -e /work/.align52-probe ] && echo written || echo untouched"
                ),
                "untouched",
                "{planted}"
            );
            container::remove_container(rt, p2).unwrap();
        }
        // A place its user cannot make its own again (given to another user by hand here) is not
        // used: that sandbox does not start, and the person is told where to remove it.
        let codex_mount = format!("{codex_place}:/k");
        docker(&[
            "run",
            "--rm",
            "-v",
            &codex_mount,
            "ubuntu:24.04",
            "sh",
            "-c",
            "ln -sf /work/.align52-probe /k/auth.json && chown 0:0 /k && chmod 000 /k",
        ])
        .unwrap();
        let (_, refused) = try_start(&names[14], &two, "p2", &[Agent::Codex]);
        let why = refused.unwrap_err();
        assert!(
            why.contains("the sign-in Codex keeps for sandboxes could not be made safe"),
            "{why}"
        );
        assert!(why.contains("Settings › Agents"), "{why}");
        assert_eq!(
            said(
                &names[14],
                "[ -e \"$HOME/.align52-signin-checked\" ] && echo yes || echo no"
            ),
            "no"
        );
        container::remove_container(rt, &names[14]).unwrap();
        remove(rt, data.path(), Agent::Codex).unwrap();
        let anew = start(&names[15], &two, "p2", &[Agent::Codex]);
        assert_eq!(anew.made, [Agent::Codex]);
        assert_eq!(said(&names[15], &format!("ls -A {codex}")), "");
        container::remove_container(rt, &names[15]).unwrap();

        // Removed: the next sandbox's agent asks to sign in again.
        remove(rt, data.path(), Agent::Claude).unwrap();
        remove(rt, data.path(), Agent::Codex).unwrap();
        assert_eq!(volume_state(rt, &place), Volume::Missing);
        assert!(kept(rt).unwrap().is_empty());
        assert_eq!(
            start(&names[5], &one, "p1", &[Agent::Claude]).made,
            [Agent::Claude]
        );
        assert_eq!(said(&names[5], &claude("whoami")), "not signed in");
        container::remove_container(rt, &names[5]).unwrap();
        remove(rt, data.path(), Agent::Claude).unwrap();
        assert!(kept(rt).unwrap().is_empty());
    }
}
