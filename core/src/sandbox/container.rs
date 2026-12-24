//! Container runtime (Docker / Podman) operations for Align52 sandboxes.
//!
//! Every container launched here uses `--rm`, `--cap-drop=ALL`, `--read-only`,
//! `--security-opt=no-new-privileges:true`, `--pids-limit`, no privileged
//! flags, no Docker socket, no host home mount, no SSH agent, and mounts only
//! the session's Git worktree (with `.git` masked read-only so the host repo
//! path is neither visible nor corruptible from inside).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, TryLockError, mpsc};
use std::time::{Duration, Instant};

use align52_proto::rollout::{self, Probe};
use align52_proto::target::Runtime;
use align52_proto::{SandboxNetwork, Uuid, validate_sandbox_image};
use serde::Deserialize;
use sha2::{Digest, Sha256};

pub const LABEL_SANDBOX: &str = "com.align52.sandbox";
pub const LABEL_ID: &str = "com.align52.sandbox.id";
pub const LABEL_APP: &str = "com.align52.sandbox.app";
pub const LABEL_ROLE: &str = "com.align52.sandbox.role";
pub const LABEL_NETWORK: &str = "com.align52.sandbox.network";

pub const PROXY_PORT: u16 = 3128;
const CMD_TIMEOUT: Duration = Duration::from_secs(30);
const RUN_TIMEOUT: Duration = Duration::from_secs(60);
const KEEP_ALIVE_SH: &str = "trap 'exit 0' TERM INT; while :; do sleep 3600 & wait; done";

/// Deterministic scope label derived from this app's canonical data directory
/// so startup sweeps remove only containers/networks belonging to this app
/// instance (never another checkout, installed app, or user container).
pub fn app_tag(data: &Path) -> String {
    let canonical = fs::canonicalize(data).unwrap_or_else(|_| data.to_path_buf());
    let digest = Sha256::digest(canonical.to_string_lossy().as_bytes());
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// Container/network name prefix. Tests set `A52RT_SANDBOX_PREFIX=a52rt-sb-`
/// so every test Docker resource carries the `a52rt-` prefix.
pub fn name_prefix() -> String {
    if let Ok(raw) = std::env::var("A52RT_SANDBOX_PREFIX") {
        let trimmed = raw.trim();
        if !trimmed.is_empty()
            && trimmed.len() <= 32
            && trimmed
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && trimmed.as_bytes()[0].is_ascii_alphanumeric()
        {
            return trimmed.to_owned();
        }
    }
    "align52-sb-".into()
}

pub fn runtime_program(runtime: Runtime) -> &'static str {
    match runtime {
        Runtime::Docker => "docker",
        Runtime::Podman => "podman",
    }
}

/// A command of `program`, a container runtime: the very one [`detect_runtime`] finds, on the PATH
/// it was found on, since Docker's program starts helpers of its own by name. An app opened from
/// the Dock has the system's short PATH, which holds neither: by its bare name a runtime that runs
/// would look stopped.
pub fn runtime_command(program: &str) -> Command {
    let Some(path) = crate::terminal::search_path() else {
        return Command::new(program);
    };
    let found = crate::roles::shim::find(program, &path, |_, _| true);
    let mut cmd = Command::new(found.unwrap_or_else(|| program.into()));
    cmd.env("PATH", path);
    cmd
}

/// Selects Docker when available, falling back to Podman if Docker is absent.
pub fn detect_runtime() -> Option<Runtime> {
    if crate::terminal::find("docker").is_some() {
        return Some(Runtime::Docker);
    }
    if crate::terminal::find("podman").is_some() {
        return Some(Runtime::Podman);
    }
    None
}

/// How long a question a window waits on may take. A runtime that is starting up can keep its
/// callers for minutes: it does not run yet.
pub(super) const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether `runtime` answers, in one process. Docker's program is there without its engine, and
/// Podman's on a Mac without its machine: both then fail. (`docker info` would start every one of
/// Docker's plugins as well.)
pub fn answers(runtime: Runtime) -> bool {
    let args = match runtime {
        Runtime::Docker => ["version", "--format", "{{.Server.Version}}"],
        Runtime::Podman => ["info", "--format", "{{.Host.CPUs}}"],
    };
    run_cmd(runtime_program(runtime), &args, ANSWER_TIMEOUT)
        .is_ok_and(|out| !out.trim_ascii().is_empty())
}

/// The runtime a sandbox on this computer would start on, as a window is told it: installed or
/// not, and whether it answers. Nothing is started to ask for a runtime that is not there.
#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct RuntimeSaid {
    pub runtime: Option<Runtime>,
    pub running: bool,
}

pub fn runtime_said() -> RuntimeSaid {
    let runtime = detect_runtime();
    RuntimeSaid {
        runtime,
        running: runtime.is_some_and(answers),
    }
}

/// Resolved user and home directory for a sandbox container.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedUser {
    pub uid: u32,
    pub gid: u32,
    pub home: String,
    /// Set when we explicitly pass `--user <uid>:<gid>` (e.g. an image whose
    /// default is root but `/etc/passwd` defines a regular non-root user).
    pub explicit_user: Option<String>,
    /// True when the image's user has no usable home directory (`/` or
    /// `/nonexistent`), so we provide an ephemeral tmpfs at `/run/align52`.
    pub override_home: bool,
    /// Rootless Podman on Linux: `--userns=keep-id`, so the person's own id is the same inside.
    pub keep_id: bool,
}

/// Who owns what a sandbox writes into `/work` on this computer (design/agent-setup/NOTES.md,
/// "Where a design like this breaks", 4). Docker Desktop on Windows and macOS gives every file in
/// a shared folder to the person, whatever user wrote it, so nothing changes there. Docker Engine
/// on Linux keeps the writer's id: the sandbox then runs as the owner of its project folder.
/// Rootless Podman maps its own root to the person, and `keep-id` maps the person's id instead.
/// Docker Desktop for Linux and rootless Docker map only the container's root to the person;
/// they keep the image's user, as before.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Image,
    Person { uid: u32, gid: u32, keep_id: bool },
}

impl Owner {
    /// The runtime's own words, as `owner` asks them: for Docker its system and security options,
    /// for Podman whether it is rootless. What cannot be read keeps the image's user.
    pub fn from_info(runtime: Runtime, info: &str, uid: u32, gid: u32) -> Self {
        let info = info.trim();
        if uid == 0 || info.is_empty() {
            return Self::Image;
        }
        let person = |keep_id| Self::Person { uid, gid, keep_id };
        match runtime {
            Runtime::Docker if info.contains("Docker Desktop") || info.contains("rootless") => {
                Self::Image
            }
            Runtime::Docker => person(false),
            Runtime::Podman => match info {
                "true" => person(true),
                "false" => person(false),
                _ => Self::Image,
            },
        }
    }

    /// The workspace's user. The image's home stays where its programs are linked from; the
    /// core's data moves to its own folder unless that home is the person's id's already.
    pub fn apply(self, user: ResolvedUser) -> ResolvedUser {
        match self {
            Self::Image => user,
            Self::Person { uid, gid, keep_id } => ResolvedUser {
                override_home: user.override_home || user.uid != uid,
                explicit_user: Some(format!("{uid}:{gid}")),
                uid,
                gid,
                keep_id,
                home: user.home,
            },
        }
    }
}

/// Asks the runtime how it maps ownership, for the project folder's owner. Only on Linux:
/// elsewhere the runtime is Docker Desktop, which hands every file to the person.
pub fn owner(runtime: Runtime, folder: &Path) -> Owner {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = fs::metadata(folder) else {
            return Owner::Image;
        };
        let template = match runtime {
            Runtime::Docker => "{{.OperatingSystem}} {{json .SecurityOptions}}",
            Runtime::Podman => "{{.Host.Security.Rootless}}",
        };
        match run_cmd(
            runtime_program(runtime),
            &["info", "--format", template],
            CMD_TIMEOUT,
        ) {
            Ok(out) => Owner::from_info(
                runtime,
                &String::from_utf8_lossy(&out),
                meta.uid(),
                meta.gid(),
            ),
            Err(_) => Owner::Image,
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (runtime, folder);
        Owner::Image
    }
}

impl ResolvedUser {
    /// Mount target for the read-write, executable tmpfs holding Align52's
    /// remote core binary, SQLite store, socket, and shims.
    pub fn data_tmpfs_target(&self) -> String {
        if self.override_home {
            "/run/align52".into()
        } else {
            format!("{}/.local/share/align52", self.home.trim_end_matches('/'))
        }
    }

    pub fn data_tmpfs_spec(&self) -> String {
        format!(
            "{}:rw,exec,nosuid,nodev,size=256m,mode=0700,uid={},gid={}",
            self.data_tmpfs_target(),
            self.uid,
            self.gid
        )
    }
}

#[derive(Clone, Copy, Debug)]
pub struct WorkspaceLimits {
    pub memory: u64,
    pub cpus: u64,
}

impl WorkspaceLimits {
    pub(super) fn from_capacity(bytes: u64, cpus: u64) -> Result<Self, String> {
        if bytes == 0 || cpus == 0 {
            return Err(
                "The container runtime did not report its memory and processor count.".into(),
            );
        }
        Ok(Self {
            memory: (bytes / 4 * 3 + bytes % 4 * 3 / 4).max(2 << 30),
            cpus: cpus.saturating_sub(1).max(2),
        })
    }

    pub fn read(runtime: Runtime) -> Result<Self, String> {
        let template = match runtime {
            Runtime::Docker => "{{.MemTotal}} {{.NCPU}}",
            Runtime::Podman => "{{.Host.MemTotal}} {{.Host.CPUs}}",
        };
        let output = run_cmd(
            runtime_program(runtime),
            &["info", "--format", template],
            CMD_TIMEOUT,
        )
        .map_err(
            |_| "The sandbox could not read the container runtime's memory and processor count.",
        )?;
        let info = String::from_utf8_lossy(&output);
        let mut fields = info.split_whitespace();
        let mut next = || fields.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        Self::from_capacity(next(), next())
    }
}

/// Parameters for building the workspace sandbox container's `docker run` / `podman run` argv.
#[derive(Clone, Debug)]
pub struct WorkspaceRunSpec {
    pub limits: WorkspaceLimits,
    pub runtime: Runtime,
    pub id: Uuid,
    pub app_tag: String,
    pub container_name: String,
    pub image: String,
    pub worktree: PathBuf,
    pub git_mask: PathBuf,
    pub user: ResolvedUser,
    pub network: SandboxNetwork,
    /// Only the verified companion supplies network access.
    pub provider_proxy: Option<ProxyRoute>,
    /// The places the sandbox's agents keep their own sign-in in, one per agent for every
    /// sandbox (`signin.rs`).
    pub signins: Vec<super::signin::Mount>,
    /// The shared installs of the person's agents, each mounted read-only (`agents.rs`).
    pub agents: Vec<super::agents::Mount>,
}

#[derive(Clone, Debug)]
pub enum ProxyRoute {
    Bridge { network: String, ip: String },
    Socket { volume: String },
}
const SOCKET_MOUNT: &str = "/run/align52-egress";

/// The same allowlist at both process boundaries: proxy to remote core, and
/// core to terminal. A proxy URL with credentials never enters either child.
pub(crate) fn workspace_environment() -> Vec<(&'static str, std::ffi::OsString)> {
    let mut vars = Vec::new();
    if std::env::var("ALIGN52_SANDBOX").as_deref() != Ok("1") {
        return vars;
    }
    let Ok(network) = std::env::var("ALIGN52_SANDBOX_NETWORK") else {
        return vars;
    };
    if !matches!(network.as_str(), "none" | "providers" | "full") {
        return vars;
    }
    vars.push(("ALIGN52_SANDBOX", "1".into()));
    vars.push(("ALIGN52_SANDBOX_NETWORK", network.as_str().into()));
    if let Some(dir) = std::env::var_os("RUSTUP_HOME")
        && Path::new(&dir).is_absolute()
        && Path::new(&dir).is_dir()
    {
        vars.push(("RUSTUP_HOME", dir));
    }
    // The default Debian image has no trust bundle. Codex and Antigravity
    // need roots for sign-in and for the session afterwards. Only use the
    // fixed file from the read-only installation, never a path from the project.
    if network != "none" && !Path::new("/etc/ssl/certs/ca-certificates.crt").is_file() {
        use super::agents::Family;
        for (family, key) in [
            (Family::Codex, "CODEX_CA_CERTIFICATE"),
            (Family::Antigravity, "SSL_CERT_FILE"),
        ] {
            let roots = PathBuf::from(family.mount()).join("roots.crt");
            if roots.is_file() {
                vars.push((key, roots.into_os_string()));
            }
        }
    }
    // An agent's variable for its kept sign-in passes only as Align52 set it: the place, mounted.
    for agent in super::signin::Agent::ALL {
        if let Some(variable) = agent.variable()
            && std::env::var(variable).as_deref() == Ok(agent.folder())
            && Path::new(agent.folder()).is_dir()
        {
            vars.push((variable, agent.folder().into()));
        }
    }
    if network != "none"
        && let Ok(url) = std::env::var("HTTP_PROXY")
        && let Some(address) = url
            .strip_prefix("http://")
            .and_then(|s| s.parse::<std::net::SocketAddrV4>().ok())
        && address.port() == PROXY_PORT
    {
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
            vars.push((key, format!("http://{address}").into()));
        }
        for key in ["NO_PROXY", "no_proxy"] {
            vars.push((key, "localhost,127.0.0.1,::1".into()));
        }
    }
    vars
}

/// Pure argv builder for starting the sandbox workspace container.
/// Never passes any flag to a local shell.
pub fn build_workspace_run_args(spec: &WorkspaceRunSpec) -> Result<Vec<String>, String> {
    validate_sandbox_image(&spec.image).map_err(str::to_owned)?;
    // A container runtime does not read Windows's canonical spelling (`\\?\C:\…`): a folder is
    // "not a valid Windows path" to it, and a file a mount with too many colons. It takes the
    // same path without the prefix.
    let worktree = crate::terminal::folder(spec.worktree.clone());
    let worktree = worktree
        .to_str()
        .ok_or("The worktree path is not valid UTF-8.")?;
    let git_mask = crate::terminal::folder(spec.git_mask.clone());
    let git_mask = git_mask
        .to_str()
        .ok_or("The sandbox mask path is not valid UTF-8.")?;

    let mut args = vec![
        runtime_program(spec.runtime).into(),
        "run".into(),
        "--pull=never".into(),
        "--log-driver=none".into(),
        "-d".into(),
        "--rm".into(),
        "--name".into(),
        spec.container_name.clone(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ID}={}", spec.id),
        "--label".into(),
        format!("{LABEL_ROLE}=workspace"),
        "--label".into(),
        format!("{LABEL_APP}={}", spec.app_tag),
        "--label".into(),
        format!("{LABEL_NETWORK}={}", spec.network.as_str()),
        "--cap-drop=ALL".into(),
        "--security-opt=no-new-privileges:true".into(),
        "--read-only".into(),
        format!("--memory={}", spec.limits.memory),
        format!("--memory-swap={}", spec.limits.memory),
        format!("--cpus={}", spec.limits.cpus),
        "--pids-limit=4096".into(),
        "--tmpfs".into(),
        format!(
            "/tmp:rw,exec,nosuid,nodev,size={},mode=1777",
            spec.limits.memory / 2
        ),
        "--tmpfs".into(),
        format!(
            "/var/tmp:rw,exec,nosuid,nodev,size={},mode=1777",
            spec.limits.memory / 2
        ),
        "--tmpfs".into(),
        spec.user.data_tmpfs_spec(),
    ];

    if let Some(user) = &spec.user.explicit_user {
        args.push("--user".into());
        args.push(user.clone());
    }
    if spec.user.keep_id {
        args.push("--userns=keep-id".into());
    }
    // The image root stays read-only. Tools get a private home on the existing
    // temp mount; rollout still writes the verified core on its own data mount.
    args.extend(
        [
            "-e",
            "HOME=/var/tmp/align52-home",
            "-e",
            "CARGO_HOME=/var/tmp/align52-home/.cargo",
            "-e",
            "GOPATH=/var/tmp/align52-home/go",
        ]
        .map(String::from),
    );

    match spec.network {
        SandboxNetwork::None => {
            args.push("--network=none".into());
        }
        SandboxNetwork::Providers | SandboxNetwork::Full => {
            let route = spec
                .provider_proxy
                .as_ref()
                .ok_or("The sandbox network proxy is missing.")?;
            let ip = match route {
                ProxyRoute::Bridge { network, ip } => {
                    args.extend(["--network".into(), network.clone()]);
                    ip.as_str()
                }
                ProxyRoute::Socket { volume } => {
                    args.extend([
                        "--network=none".into(),
                        "-v".into(),
                        format!("{volume}:{SOCKET_MOUNT}:ro"),
                    ]);
                    "127.0.0.1"
                }
            };
            let proxy_url = format!("http://{ip}:{PROXY_PORT}");
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
                args.push("-e".into());
                args.push(format!("{key}={proxy_url}"));
            }
            for key in ["NO_PROXY", "no_proxy"] {
                args.push("-e".into());
                args.push(format!("{key}=localhost,127.0.0.1,::1"));
            }
        }
    }

    args.extend([
        "-e".into(),
        "ALIGN52_SANDBOX=1".into(),
        "-e".into(),
        format!("ALIGN52_SANDBOX_NETWORK={}", spec.network.as_str()),
        "-v".into(),
        format!("{worktree}:/work"),
        "-v".into(),
        format!("{git_mask}:/work/.git:ro"),
    ]);
    args.extend(super::agents::mount_args(&spec.agents));
    args.extend(super::signin::mount_args(&spec.signins));

    args.extend([
        "-w".into(),
        "/work".into(),
        "--entrypoint".into(),
        "sh".into(),
        spec.image.clone(),
        "-c".into(),
        format!(r#"set -eu
mkdir -m 700 "$HOME"
mkdir -p "$HOME/.local/share"
ln -s "$1" "$HOME/.local/share/align52"
if [ -d "$2/.local/bin" ]; then ln -s "$2/.local/bin" "$HOME/.local/bin"; fi
if [ -d "$2/.opencode/bin" ]; then mkdir "$HOME/.opencode"; ln -s "$2/.opencode/bin" "$HOME/.opencode/bin"; fi
{agents}{signins}{KEEP_ALIVE_SH}"#, agents = super::agents::start_lines(&spec.agents), signins = super::signin::start_lines(&spec.signins, spec.user.uid)),
        "workspace".into(),
        spec.user.data_tmpfs_target(),
        spec.user.home.clone(),
    ]);

    Ok(args)
}

/// Pure argv builder for creating the private `--internal` network used by
/// `SandboxNetwork::Providers`.
pub fn build_internal_network_args(
    runtime: Runtime,
    id: Uuid,
    app_tag: &str,
    net_name: &str,
) -> Vec<String> {
    let mut args = vec![
        runtime_program(runtime).into(),
        "network".into(),
        "create".into(),
        "--internal".into(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ID}={id}"),
        "--label".into(),
        format!("{LABEL_APP}={app_tag}"),
    ];
    if matches!(runtime, Runtime::Docker) {
        args.extend([
            "--opt".into(),
            "com.docker.network.bridge.gateway_mode_ipv4=isolated".into(),
            "--opt".into(),
            "com.docker.network.bridge.gateway_mode_ipv6=isolated".into(),
        ]);
    }
    args.push(net_name.into());
    args
}

/// The companion's own user: no user of any image's, and no privilege.
pub const COMPANION_USER: (u32, u32) = (65534, 65534);

/// Pure argv builder for starting the companion egress-proxy container. It
/// runs the image Align52 names ([`super::agents::HELPER_IMAGE`]) as
/// [`COMPANION_USER`], never the project's image: everything that puts the
/// proxy in place and runs it (its shell, `sha256sum`, `gzip`) is then
/// Align52's choice, not the project's.
pub fn build_proxy_run_args(
    runtime: Runtime,
    id: Uuid,
    app_tag: &str,
    proxy_name: &str,
    internal_net: &str,
) -> Vec<String> {
    let (uid, gid) = COMPANION_USER;
    vec![
        runtime_program(runtime).into(),
        "run".into(),
        // Align52's own image, pulled the first time it is missing.
        "--pull=missing".into(),
        "--log-driver=none".into(),
        "-d".into(),
        "--rm".into(),
        "--name".into(),
        proxy_name.into(),
        "--label".into(),
        format!("{LABEL_SANDBOX}=1"),
        "--label".into(),
        format!("{LABEL_ID}={id}"),
        "--label".into(),
        format!("{LABEL_ROLE}=proxy"),
        "--label".into(),
        format!("{LABEL_APP}={app_tag}"),
        "--network".into(),
        internal_net.into(),
        "--cap-drop=ALL".into(),
        "--security-opt=no-new-privileges:true".into(),
        "--read-only".into(),
        "--memory=256m".into(),
        "--memory-swap=256m".into(),
        "--cpus=1".into(),
        "--pids-limit=128".into(),
        "--tmpfs".into(),
        format!("/run/align52:rw,exec,nosuid,nodev,size=256m,mode=0700,uid={uid},gid={gid}"),
        "--tmpfs".into(),
        "/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777".into(),
        "--user".into(),
        format!("{uid}:{gid}"),
        "--entrypoint".into(),
        "sh".into(),
        super::agents::HELPER_IMAGE.into(),
        "-c".into(),
        KEEP_ALIVE_SH.into(),
    ]
}

/// How long the companion's image may take to download the first time.
const COMPANION_PULL_TIMEOUT: Duration = Duration::from_secs(300);

/// The runtime as a person knows it.
fn runtime_name(runtime: Runtime) -> &'static str {
    match runtime {
        Runtime::Docker => "Docker",
        Runtime::Podman => "Podman",
    }
}

/// What a person reads when the companion's image could not be had: the start stops before any
/// container of the sandbox exists, and the sentence says what was fetched, what for, the
/// runtime's own reason, and what to check.
fn download_failed(runtime: Runtime, image: &str, why: &str) -> String {
    format!(
        "The sandbox did not start: {} could not download {image}, the image that carries the sandbox's network ({}). Check that this computer is online and can reach Docker Hub, then start the sandbox again.",
        runtime_name(runtime),
        plain_reason(why)
    )
}

/// The longest reason of a runtime that a failure's sentence carries, in characters.
const REASON_CHARS: usize = 200;

/// A runtime's reason as the sentence carries it: what a registry or a mirror sends can be long
/// or carry control characters, and must not push the sentence's advice out of view.
fn plain_reason(why: &str) -> String {
    let clean: String = why
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim_end_matches('.');
    if clean.chars().count() <= REASON_CHARS {
        return clean.to_owned();
    }
    let cut: String = clean.chars().take(REASON_CHARS - 1).collect();
    format!("{}…", cut.trim_end())
}

/// The reason of a download that went quiet for all of `silence`.
fn stalled(runtime: Runtime, silence: Duration) -> String {
    let secs = silence.as_secs();
    let span = match secs / 60 {
        0 => format!("{secs} seconds"),
        1 => "1 minute".to_owned(),
        minutes => format!("{minutes} minutes"),
    };
    format!(
        "the download stalled: {} said nothing new for {span}",
        runtime_name(runtime)
    )
}

/// The runtime's own reason in its error output: the line that names an error, else the first.
/// Podman tells its progress there too ("Trying to pull …"), and that is no reason.
fn reason(errors: &str) -> Option<String> {
    let lines: Vec<&str> = errors
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    lines
        .iter()
        .find(|l| l.to_ascii_lowercase().contains("error"))
        .or(lines.first())
        .map(|l| (*l).to_owned())
}

fn image_present(prog: &str, image: &str) -> bool {
    run_cmd(prog, &["image", "inspect", "--", image], CMD_TIMEOUT).is_ok()
}

/// The start's own guard: the page downloads the companion's image first, as a stage it shows
/// (`ImageFetches`), so here it is found. When it is not (removed in between, or a start that
/// did not ask first), it is downloaded on its own before the network and the companion exist,
/// and a failure stops the start with `download_failed`.
fn fetch_companion_image(runtime: Runtime) -> Result<(), String> {
    let prog = runtime_program(runtime);
    let image = super::agents::HELPER_IMAGE;
    if image_present(prog, image) {
        return Ok(());
    }
    run_cmd(prog, &["pull", "--", image], COMPANION_PULL_TIMEOUT)
        .map(drop)
        .map_err(|e| download_failed(runtime, image, &e))
}

/// Whether a new sandbox with `network` waits for the companion's image to download first. A
/// sandbox without a network has no companion and asks the runtime nothing.
pub fn companion_missing(runtime: Runtime, network: SandboxNetwork) -> bool {
    needs_fetch(network, || {
        image_present(runtime_program(runtime), super::agents::HELPER_IMAGE)
    })
}

fn needs_fetch(network: SandboxNetwork, present: impl FnOnce() -> bool) -> bool {
    network != SandboxNetwork::None && !present()
}

/// How far a download is, as the runtime tells it: the parts (layers) it has downloaded so far.
/// No total: Docker's lines without a terminal name a part only as it begins it (a download
/// here first named 5 parts and had 7), and give no bytes, so a total would grow under the
/// person's eyes. The count only grows: a part once downloaded stays downloaded. Podman names
/// no parts: no count, only that it downloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct PullProgress {
    pub done: usize,
}

impl PullProgress {
    /// Reads Docker's lines without a terminal (`<12 hex>: <status>`); `None` without any.
    pub fn read(output: &str) -> Option<Self> {
        let mut parts: Vec<(&str, bool)> = Vec::new();
        for line in output.lines() {
            let Some((id, status)) = line.trim().split_once(": ") else {
                continue;
            };
            if id.len() != 12 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                continue;
            }
            let done = matches!(
                status.trim(),
                "Download complete" | "Pull complete" | "Already exists"
            );
            match parts.iter_mut().find(|(part, _)| *part == id) {
                Some((_, was)) => *was |= done,
                None => parts.push((id, done)),
            }
        }
        (!parts.is_empty()).then(|| Self {
            done: parts.iter().filter(|(_, done)| *done).count(),
        })
    }
}

/// How a download a person waits for ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fetched {
    /// The image was there: nothing was downloaded, nothing was shown.
    Present,
    Downloaded,
    /// The person stopped it: no sandbox starts, and the parts downloaded stay with the runtime.
    Stopped,
}

#[derive(Debug, PartialEq, Eq)]
enum Watched {
    Done,
    Failed(String),
    /// The runtime said nothing new for the whole of the silence allowed.
    Stalled,
    Stopped,
}

/// How long the download a person watches may go without a new word from the runtime before it
/// ends as stalled. There is no limit on the whole: with its progress and a stop on screen, the
/// person on a slow line decides. Docker without a terminal says nothing while one part
/// downloads: the largest part of the companion's image is about 50 MB, so a line below about
/// 0.45 Mbit/s would reach this.
const COMPANION_SILENCE: Duration = Duration::from_secs(15 * 60);

/// A download's program as `follow` sees it: the runtime's own, or in tests one the test drives.
trait Running: Send {
    /// `Some(true)` once it ended well, `Some(false)` once it failed or was ended.
    fn ended(&mut self) -> io::Result<Option<bool>>;
    /// Ends it at once.
    fn end(&mut self);
    /// Waits until it has ended, after `end`.
    fn wait_ended(&mut self);
}

impl Running for Child {
    fn ended(&mut self) -> io::Result<Option<bool>> {
        Ok(self.try_wait()?.map(|status| status.success()))
    }
    fn end(&mut self) {
        let _ = self.kill();
    }
    fn wait_ended(&mut self) {
        let _ = self.wait();
    }
}

/// The time a download's silence is measured by: the real one, in tests one the test moves.
type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// A download under way: its program, and what it says on its two outputs.
struct Download {
    program: String,
    child: Box<dyn Running>,
    stdout: Box<dyn Read + Send>,
    stderr: Box<dyn Read + Send>,
}

/// What a start learns of a download it waited for.
fn fetched(
    runtime: Runtime,
    image: &str,
    silence: Duration,
    watched: Watched,
) -> Result<Fetched, String> {
    match watched {
        Watched::Done => Ok(Fetched::Downloaded),
        Watched::Stopped => Ok(Fetched::Stopped),
        Watched::Failed(why) => Err(download_failed(runtime, image, &why)),
        Watched::Stalled => Err(download_failed(runtime, image, &stalled(runtime, silence))),
    }
}

struct Pulling {
    ticket: Uuid,
    child: Arc<Mutex<Box<dyn Running>>>,
    output: Arc<Mutex<String>>,
}

/// The downloads of the companion's image that a person waits for at a sandbox's start, before
/// `Manager::create` runs: one at a time, each under a ticket its page made, with how far it is
/// and a stop. A second start waits for the first one's download and sees its progress; when
/// that one is stopped, the second downloads the rest itself.
#[derive(Default)]
pub struct ImageFetches {
    turn: Mutex<()>,
    current: Mutex<Option<Pulling>>,
    /// The tickets of the fetches under way, downloading or waiting for their turn.
    waiting: Mutex<HashSet<Uuid>>,
    stopped: Mutex<HashSet<Uuid>>,
}

/// A fetch under way; when it returns, its ticket and any stop of it are forgotten.
struct Waits<'a> {
    fetches: &'a ImageFetches,
    ticket: Uuid,
}

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        self.fetches.waiting.lock().unwrap().remove(&self.ticket);
        self.fetches.stopped.lock().unwrap().remove(&self.ticket);
    }
}

impl ImageFetches {
    /// Downloads [`super::agents::HELPER_IMAGE`] unless it is there, for as long as it takes while
    /// the runtime keeps telling something ([`COMPANION_SILENCE`]).
    pub fn fetch(&self, runtime: Runtime, ticket: Uuid) -> Result<Fetched, String> {
        self.fetch_image(
            runtime,
            super::agents::HELPER_IMAGE,
            ticket,
            COMPANION_SILENCE,
        )
    }

    fn fetch_image(
        &self,
        runtime: Runtime,
        image: &str,
        ticket: Uuid,
        silence: Duration,
    ) -> Result<Fetched, String> {
        // Under way from here: a stop is remembered for it until it returns, and then forgotten.
        self.waiting.lock().unwrap().insert(ticket);
        let _waits = Waits {
            fetches: self,
            ticket,
        };
        let _turn = loop {
            if self.take_stopped(ticket) {
                return Ok(Fetched::Stopped);
            }
            match self.turn.try_lock() {
                Ok(turn) => break turn,
                Err(TryLockError::Poisoned(turn)) => break turn.into_inner(),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(100)),
            }
        };
        let prog = runtime_program(runtime);
        if image_present(prog, image) {
            return Ok(Fetched::Present);
        }
        let mut pull = runtime_command(prog);
        pull.args(["pull", "--", image]);
        fetched(runtime, image, silence, self.watch(ticket, pull, silence))
    }

    /// Runs `cmd` and follows it (`follow`) by the real time.
    fn watch(&self, ticket: Uuid, mut cmd: Command, silence: Duration) -> Watched {
        let program = Path::new(cmd.get_program())
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        crate::sys::no_window(&mut cmd);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let Ok(mut child) = cmd.spawn() else {
            return Watched::Failed(format!("{program} is unavailable"));
        };
        let download = Download {
            program,
            stdout: Box::new(child.stdout.take().unwrap()),
            stderr: Box::new(child.stderr.take().unwrap()),
            child: Box::new(child),
        };
        self.follow(ticket, download, silence, Arc::new(Instant::now))
    }

    /// Follows a download with its output kept for `progress`, until it ends, `stop(ticket)` ends
    /// it, or it says nothing new, on either of its outputs, for `silence` by `now`.
    fn follow(&self, ticket: Uuid, download: Download, silence: Duration, now: Clock) -> Watched {
        let Download {
            program,
            child,
            stdout,
            stderr,
        } = download;
        // Each line on either output is a word from the runtime (Podman tells its progress on
        // its error output). Each output is read to its end whatever it carries, so the program
        // never waits on a full pipe; past 256 KiB its lines still count as words, unkept.
        let heard = Arc::new(Mutex::new(now()));
        let (reading, read) = mpsc::channel::<()>();
        let keep = |from: Box<dyn Read + Send>, into: Arc<Mutex<String>>| {
            let heard = Arc::clone(&heard);
            let now = Arc::clone(&now);
            let reading = reading.clone();
            std::thread::spawn(move || {
                let mut from = BufReader::new(from);
                let mut line = Vec::new();
                while from.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                    *heard.lock().unwrap() = now();
                    let mut into = into.lock().unwrap();
                    if into.len() < 256 << 10 {
                        into.push_str(
                            String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']),
                        );
                        into.push('\n');
                    }
                    line.clear();
                }
                drop(reading);
            });
        };
        let output = Arc::new(Mutex::new(String::new()));
        let errors = Arc::new(Mutex::new(String::new()));
        keep(stdout, Arc::clone(&output));
        keep(stderr, Arc::clone(&errors));
        drop(reading);
        let child = Arc::new(Mutex::new(child));
        *self.current.lock().unwrap() = Some(Pulling {
            ticket,
            child: Arc::clone(&child),
            output,
        });
        // A stop that came before the download was in `current` ends it here.
        if self.stopped.lock().unwrap().contains(&ticket) {
            child.lock().unwrap().end();
        }
        let ended = loop {
            let mut running = child.lock().unwrap();
            let unknown = match running.ended() {
                Ok(Some(well)) => break Some(well),
                Ok(None) => false,
                Err(_) => true,
            };
            // The time first, then the last word: a word heard in between counts as heard now.
            let at = now();
            let quiet = at.saturating_duration_since(*heard.lock().unwrap());
            if unknown || quiet >= silence {
                running.end();
                running.wait_ended();
                break None;
            }
            drop(running);
            std::thread::sleep(Duration::from_millis(50));
        };
        *self.current.lock().unwrap() = None;
        if self.take_stopped(ticket) {
            return Watched::Stopped;
        }
        match ended {
            Some(true) => Watched::Done,
            Some(false) => {
                // Its reason may still be on its way through a reader: both outputs closed with
                // the program, so this waits until they are read to their end, up to 2 s (an
                // output that a program it left behind still holds would never end).
                let bound = now() + Duration::from_secs(2);
                while let Err(mpsc::RecvTimeoutError::Timeout) =
                    read.recv_timeout(Duration::from_millis(50))
                {
                    if now() >= bound {
                        break;
                    }
                }
                Watched::Failed(
                    reason(&errors.lock().unwrap())
                        .unwrap_or_else(|| format!("{program} returned an error")),
                )
            }
            None => Watched::Stalled,
        }
    }

    /// How far the download under way is; `None` while there is none or it tells no parts.
    pub fn progress(&self) -> Option<PullProgress> {
        let output = Arc::clone(&self.current.lock().unwrap().as_ref()?.output);
        let text = output.lock().unwrap().clone();
        PullProgress::read(&text)
    }

    /// The person stopped the start that waits under `ticket`: its download ends, or, waiting
    /// for another start's download, it stops waiting. When `fetch` returns, nothing of it runs.
    /// Only a ticket that is downloading or waiting is remembered, and it leaves with its fetch,
    /// so the set never grows past the starts under way.
    pub fn stop(&self, ticket: Uuid) {
        let current = self.current.lock().unwrap();
        let pulling = current.as_ref().filter(|p| p.ticket == ticket);
        if pulling.is_some() || self.waiting.lock().unwrap().contains(&ticket) {
            self.stopped.lock().unwrap().insert(ticket);
        }
        if let Some(pulling) = pulling {
            pulling.child.lock().unwrap().end();
        }
    }

    fn take_stopped(&self, ticket: Uuid) -> bool {
        self.stopped.lock().unwrap().remove(&ticket)
    }
}

/// Ensures the read-only empty file `<data>/sandbox/.git-mask` exists.
pub fn ensure_git_mask(data: &Path) -> Result<PathBuf, String> {
    let dir = data.join("sandbox");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not prepare sandbox folder: {e}"))?;
    let mask = dir.join(".git-mask");
    if !mask.is_file() {
        fs::write(&mask, b"").map_err(|e| format!("Could not create sandbox mask: {e}"))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&mask, fs::Permissions::from_mode(0o444));
    }
    fs::canonicalize(&mask).map_err(|e| format!("Could not locate sandbox mask: {e}"))
}

#[derive(Deserialize)]
struct ImageConfig {
    #[serde(rename = "User", default)]
    user: String,
    #[serde(rename = "Volumes", default)]
    volumes: Option<HashMap<String, serde_json::Value>>,
    #[serde(rename = "Env", default)]
    env: Option<Vec<String>>,
}

/// Verifies `image` exists locally (never pulls from the network) and probes
/// its non-root user and home directory, and which of the agents it already has.
pub fn resolve_image_user(
    runtime: Runtime,
    image: &str,
    app_tag: &str,
) -> Result<(ResolvedUser, super::agents::ImageAgents), String> {
    validate_sandbox_image(image).map_err(str::to_owned)?;
    let prog = runtime_program(runtime);
    let out = run_cmd(
        prog,
        &[
            "image",
            "inspect",
            "--format",
            "{{json .Config}}",
            "--",
            image,
        ],
        CMD_TIMEOUT,
    )
    .map_err(|_| format!("The sandbox image {image} is not available locally."))?;
    let cfg: ImageConfig = serde_json::from_slice(&out)
        .map_err(|_| format!("Could not read metadata for sandbox image {image}."))?;
    if cfg.volumes.is_some_and(|v| !v.is_empty()) {
        return Err(
            "The sandbox image declares writable volumes. Choose an image without extra volumes."
                .into(),
        );
    }
    let config_home = cfg
        .env
        .unwrap_or_default()
        .into_iter()
        .find_map(|entry| entry.strip_prefix("HOME=").map(str::to_owned));
    let image_sets_non_root = is_non_root_user_spec(&cfg.user);

    // Probe inside a short-lived read-only --network=none container to learn
    // exact numeric uid/gid, home directory, and whether /etc/passwd defines a
    // regular non-root user when the image left USER unset.
    let probe_name = format!(
        "{}probe-{}",
        name_prefix(),
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let probe_script = r#"
set -eu
uid=$(id -u)
gid=$(id -g)
home="${HOME:-}"
if [ "$uid" != "0" ]; then
    has "$home"
    printf 'IMG %s %s %s\n' "$uid" "$gid" "$home"
    exit 0
fi
if [ -r /etc/passwd ]; then
    while IFS=: read -r uname _ u g _ uhome ushell; do
        case "$u" in ''|*[!0-9]*) continue;; esac
        if [ "$u" -ge 1000 ] && [ "$u" -lt 65534 ]; then
            case "$ushell" in *nologin|*false|'') continue;; esac
            case "$uhome" in ''|'/'|'/nonexistent'|'/dev/null') continue;; esac
            if [ -d "$uhome" ]; then
                has "$uhome"
                printf 'PASSWD %s %s %s\n' "$u" "$g" "$uhome"
                exit 0
            fi
        fi
    done < /etc/passwd
fi
has "${home:-/root}"
printf 'ROOT %s %s %s\n' "$uid" "$gid" "${home:-/root}"
"#;
    let probe_script = format!("{}{probe_script}", super::agents::PROBE_SH);

    let probe_out = run_cmd(
        prog,
        &[
            "run",
            "--pull=never",
            "--log-driver=none",
            "--rm",
            "--name",
            &probe_name,
            "--label",
            &format!("{LABEL_SANDBOX}=1"),
            "--label",
            &format!("{LABEL_APP}={app_tag}"),
            "--label",
            &format!("{LABEL_ROLE}=probe"),
            "--network=none",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges:true",
            "--read-only",
            "--memory=128m",
            "--memory-swap=128m",
            "--cpus=1",
            "--pids-limit=64",
            "--entrypoint",
            "sh",
            image,
            "-c",
            &probe_script,
        ],
        CMD_TIMEOUT,
    )
    .map_err(|e| format!("The sandbox image {image} could not run POSIX sh: {e}"))?;

    let probe_out = String::from_utf8_lossy(&probe_out);
    let agents = super::agents::ImageAgents::parse(&probe_out);
    let line = probe_out
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("IMG ") || l.starts_with("PASSWD ") || l.starts_with("ROOT "))
        .ok_or_else(|| format!("Could not inspect user settings in sandbox image {image}."))?
        .to_owned();
    let user = parse_probe_user(&line, image_sets_non_root, config_home.as_deref())?;
    Ok((user, agents))
}

fn is_non_root_user_spec(user: &str) -> bool {
    let trimmed = user.trim();
    if trimmed.is_empty() {
        return false;
    }
    let primary = trimmed.split(':').next().unwrap_or("");
    !matches!(primary, "" | "0" | "root")
}

fn parse_probe_user(
    line: &str,
    image_sets_non_root: bool,
    config_home: Option<&str>,
) -> Result<ResolvedUser, String> {
    let mut parts = line.splitn(4, ' ');
    let kind = parts.next().unwrap_or("");
    let uid: u32 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or("Invalid sandbox UID.")?;
    let gid: u32 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or("Invalid sandbox GID.")?;
    let raw_home = parts.next().unwrap_or("").trim();
    let candidate_home = if !raw_home.is_empty() {
        raw_home
    } else if let Some(h) = config_home {
        h
    } else if uid == 0 {
        "/root"
    } else {
        ""
    };
    let unusable_home = candidate_home.is_empty()
        || candidate_home == "/"
        || candidate_home == "/nonexistent"
        || candidate_home == "/dev/null"
        || candidate_home == "/tmp"
        || candidate_home.starts_with("/tmp/")
        || !candidate_home.starts_with('/')
        || candidate_home.contains([':', ',', '\\'])
        || candidate_home.chars().any(char::is_control)
        || candidate_home
            .split('/')
            .skip(1)
            .any(|s| s.is_empty() || matches!(s, "." | ".."));
    let (home, override_home) = if unusable_home {
        ("/run/align52".into(), true)
    } else {
        (candidate_home.to_owned(), false)
    };
    let explicit_user = match kind {
        "PASSWD" if !image_sets_non_root => Some(format!("{uid}:{gid}")),
        _ => None,
    };
    Ok(ResolvedUser {
        uid,
        gid,
        home,
        explicit_user,
        override_home,
        keep_id: false,
    })
}

#[derive(Clone, Deserialize)]
struct ManifestFile {
    file: String,
    size: u64,
    sha256: String,
}
#[derive(Clone, Deserialize)]
struct ManifestImage {
    binary: ManifestFile,
    gzip: ManifestFile,
}
#[derive(Clone, Deserialize)]
struct Manifest {
    v: u8,
    build: String,
    targets: HashMap<String, ManifestImage>,
}

/// Companion egress-proxy resources returned once the proxy is verified,
/// running, and listening on the private internal network.
pub struct StartedProxy {
    pub proxy_container: String,
    pub route: ProxyRoute,
}

/// Options for starting the companion egress proxy (allows test-only extra
/// hosts and a test bridge network).
#[derive(Clone, Debug, Default)]
pub struct ProxyStartOptions {
    pub external_network: Option<String>,
    /// Test-only extra `host:port` arguments (only accepted by fixture-enabled Linux builds).
    pub allow_hosts: Vec<String>,
}

/// Creates the `--internal` network, starts the hardened companion proxy
/// container, pushes and SHA-256-verifies the bundled Linux `align52` binary,
/// and starts `align52 sandbox-proxy` with a deterministic FIFO readiness check.
#[allow(clippy::too_many_arguments)]
pub fn start_provider_proxy(
    runtime: Runtime,
    id: Uuid,
    app_tag: &str,
    short: &str,
    artifacts_dir: &Path,
    expected_build: &str,
    opts: &ProxyStartOptions,
    policy: super::proxy::Policy,
) -> Result<StartedProxy, String> {
    let manifest = load_manifest(artifacts_dir, expected_build)?;
    fetch_companion_image(runtime)?;
    let prefix = name_prefix();
    let net_name = format!("{prefix}net-{short}");
    let proxy_name = format!("{prefix}px-{short}");
    let prog = runtime_program(runtime);

    let bridge =
        opts.external_network
            .as_deref()
            .unwrap_or(if matches!(runtime, Runtime::Docker) {
                "bridge"
            } else {
                "podman"
            });
    if matches!(runtime, Runtime::Podman) {
        let start = || {
            // Podman internal bridges still expose their host gateway. Only
            // the trusted companion has a network interface. An anonymous
            // volume carries one Unix socket and the verified relay binary.
            let mut args = build_proxy_run_args(runtime, id, app_tag, &proxy_name, bridge);
            args.splice(
                2..2,
                [
                    "--mount".into(),
                    format!("type=volume,destination={SOCKET_MOUNT},chown=true,relabel=shared"),
                ],
            );
            run_cmd(prog, &as_strs(&args[1..]), RUN_TIMEOUT)?;
            let fmt = format!(
                "{{{{range .Mounts}}}}{{{{if eq .Destination \"{SOCKET_MOUNT}\"}}}}{{{{.Name}}}}{{{{end}}}}{{{{end}}}}"
            );
            let out = run_cmd(
                prog,
                &["inspect", "--format", &fmt, "--", &proxy_name],
                CMD_TIMEOUT,
            )?;
            let volume = String::from_utf8_lossy(&out).trim().to_owned();
            if volume.is_empty()
                || !volume
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err("Podman could not identify the private sandbox proxy volume.".into());
            }
            push_and_start_proxy(
                runtime,
                &proxy_name,
                "127.0.0.1",
                artifacts_dir,
                &manifest,
                &opts.allow_hosts,
                policy,
            )?;
            Ok(StartedProxy {
                proxy_container: proxy_name.clone(),
                route: ProxyRoute::Socket { volume },
            })
        };
        let result = start();
        if result.is_err() {
            let _ = remove_container(runtime, &proxy_name);
        }
        return result;
    }

    let net_args = build_internal_network_args(runtime, id, app_tag, &net_name);
    run_cmd(&net_args[0], &as_strs(&net_args[1..]), CMD_TIMEOUT)
        .map_err(|e| format!("Could not create sandbox network: {e}"))?;

    let setup = (|| -> Result<StartedProxy, String> {
        let run_args = build_proxy_run_args(runtime, id, app_tag, &proxy_name, &net_name);
        run_cmd(&run_args[0], &as_strs(&run_args[1..]), RUN_TIMEOUT)
            .map_err(|e| format!("Could not start sandbox egress proxy: {e}"))?;

        run_cmd(
            prog,
            &["network", "connect", bridge, &proxy_name],
            CMD_TIMEOUT,
        )
        .map_err(|e| format!("Could not connect sandbox egress proxy to {bridge}: {e}"))?;

        let ip_fmt = format!("{{{{(index .NetworkSettings.Networks \"{net_name}\").IPAddress}}}}");
        let ip_out = run_cmd(
            prog,
            &["inspect", "--format", &ip_fmt, "--", &proxy_name],
            CMD_TIMEOUT,
        )
        .map_err(|e| format!("Could not inspect sandbox egress proxy IP: {e}"))?;
        let proxy_ip = String::from_utf8_lossy(&ip_out).trim().to_owned();
        if proxy_ip.is_empty() {
            return Err("Sandbox egress proxy received no internal network address.".into());
        }

        push_and_start_proxy(
            runtime,
            &proxy_name,
            &proxy_ip,
            artifacts_dir,
            &manifest,
            &opts.allow_hosts,
            policy,
        )?;

        Ok(StartedProxy {
            proxy_container: proxy_name.clone(),
            route: ProxyRoute::Bridge {
                network: net_name.clone(),
                ip: proxy_ip,
            },
        })
    })();

    if setup.is_err() {
        let _ = remove_container(runtime, &proxy_name);
        let _ = remove_network(runtime, &net_name);
    }
    setup
}

fn load_manifest(dir: &Path, expected_build: &str) -> Result<Manifest, String> {
    let file = fs::File::open(dir.join("manifest.json"))
        .map_err(|_| "The app’s Linux core manifest is unavailable for the sandbox proxy.")?;
    let m: Manifest = serde_json::from_reader(file)
        .map_err(|_| "The app’s Linux core manifest could not be read.")?;
    if m.v != 1 || (!expected_build.is_empty() && m.build != expected_build) {
        return Err("The Linux core manifest does not match this build.".into());
    }
    if m.targets.is_empty() {
        return Err("The Linux core manifest contains no Linux binaries.".into());
    }
    for (triple, img) in &m.targets {
        for (f, suffix) in [(&img.binary, ""), (&img.gzip, ".gz")] {
            if f.file != format!("align52-{triple}{suffix}")
                || !(1..=64 << 20).contains(&f.size)
                || f.sha256.len() != 64
                || !f
                    .sha256
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            {
                return Err("The Linux core manifest failed validation.".into());
            }
        }
    }
    Ok(m)
}

fn push_and_start_proxy(
    runtime: Runtime,
    proxy_name: &str,
    proxy_ip: &str,
    artifacts_dir: &Path,
    manifest: &Manifest,
    allow_hosts: &[String],
    policy: super::proxy::Policy,
) -> Result<(), String> {
    let x86 = manifest
        .targets
        .get("x86_64-unknown-linux-musl")
        .map(|t| t.binary.sha256.as_str())
        .unwrap_or("0000000000000000000000000000000000000000000000000000000000000000");
    let arm = manifest
        .targets
        .get("aarch64-unknown-linux-musl")
        .map(|t| t.binary.sha256.as_str())
        .unwrap_or("0000000000000000000000000000000000000000000000000000000000000000");

    // Verify SHA-256 on the container side before chmod +x and before running
    // sandbox-proxy. Never stage in /tmp; stage only under /run/align52.
    let bootstrap = r#"
set -eu
umask 077
export LC_ALL=C
x86=$1
arm=$2
listen=$3
shift 3
os=$(uname -s)
arch=$(uname -m)
[ "$os" = Linux ]
case $arch in
    x86_64) digest=$x86 ;;
    aarch64) digest=$arm ;;
    *) exit 69 ;;
esac
case $digest in *[!0-9a-f]*) exit 64;; esac
[ "${#digest}" -eq 64 ]
dir=/run/align52/bin
mkdir -p "$dir"
work=$(mktemp -d "$dir/.push.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
printf 'A52 NEED linux %s gz=1\n' "$arch"
set -- $(dd bs=1 count=8 2>/dev/null | od -An -tu1)
[ "$#" -eq 8 ]
[ "$1$2$3$4" = 0000 ] && [ "$5" -le 4 ] || exit 65
size=$(( (($5 * 256 + $6) * 256 + $7) * 256 + $8 ))
[ "$size" -gt 0 ] && [ "$size" -le 67108864 ] || exit 65
head -c "$size" > "$work/upload.gz"
[ "$(wc -c < "$work/upload.gz")" -eq "$size" ]
(ulimit -f 131072 && gzip -dc "$work/upload.gz") > "$work/align52"
sum=$(sha256sum < "$work/align52")
[ "${sum%% *}" = "$digest" ]
chmod 755 "$work/align52"
bin="$dir/align52"
mv -f "$work/align52" "$bin"
rm -rf "$work"
trap - EXIT
fifo="/run/align52/ready.fifo"
rm -f "$fifo"
mkfifo "$fifo" /run/align52/address-ask /run/align52/address-answer
"#;

    // Pass extra allow-host flags safely via positional arguments after listen.
    let mut script = String::from(bootstrap);
    script.push_str(
        r#"
"$bin" sandbox-proxy --listen "$listen" --record-refusals --ready-file "$fifo" ${A52_EXTRA_ARGS:-} </dev/null >/dev/null 2>&1 &
IFS= read -r ready < "$fifo"
rm -f "$fifo"
[ "$ready" = "A52 PROXY READY" ]
printf 'A52 READY\n'
"#,
    );

    if matches!(runtime, Runtime::Podman) {
        script = script
            .replace("bin=\"$dir/align52\"", "bin=/run/align52-egress/align52")
            .replace("sandbox-proxy --listen", "sandbox-proxy --unix --listen");
    }
    let mut extra_args = policy.flag().to_owned();
    for host in allow_hosts {
        if host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
        {
            if !extra_args.is_empty() {
                extra_args.push(' ');
            }
            extra_args.push_str("--allow-host ");
            extra_args.push_str(host);
        }
    }

    let listen = format!("{proxy_ip}:{PROXY_PORT}");
    let prog = runtime_program(runtime);
    let mut cmd = runtime_command(prog);
    crate::sys::no_window(&mut cmd);
    cmd.arg("exec").arg("-i");
    cmd.arg("-e").arg(format!("A52_EXTRA_ARGS={extra_args}"));
    cmd.args([
        "--",
        proxy_name,
        "sh",
        "-c",
        &script,
        "align52-proxy",
        x86,
        arm,
        &listen,
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not exec into sandbox egress proxy: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());

    let targets = manifest.targets.clone();
    let artifacts_dir = artifacts_dir.to_owned();
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let result = (|| {
            let probe = rollout::probe(&mut stdout)
                .map_err(|_| "The sandbox egress proxy probe failed.".to_owned())?;
            let arch = match probe {
                Probe::NeedArm => "aarch64",
                Probe::NeedX86 => "x86_64",
                Probe::Ready => {
                    return Err("The proxy did not request its verified binary.".to_owned());
                }
            };
            let triple = format!("{arch}-unknown-linux-musl");
            let gz = &targets
                .get(&triple)
                .ok_or_else(|| format!("The app has no bundled Linux binary for {triple}."))?
                .gzip;

            let mut bytes = Vec::new();
            fs::File::open(artifacts_dir.join(&gz.file))
                .and_then(|f| f.take(gz.size + 1).read_to_end(&mut bytes))
                .map_err(|_| "Could not read the bundled Linux core archive.")?;
            let digest: String = Sha256::digest(&bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            if bytes.len() as u64 != gz.size || digest != gz.sha256 {
                return Err(
                    "The bundled Linux core archive failed local checksum verification.".into(),
                );
            }

            (|| -> io::Result<()> {
                stdin.write_all(&gz.size.to_be_bytes())?;
                stdin.write_all(&bytes)?;
                stdin.flush()?;
                drop(stdin);
                if rollout::probe(&mut stdout)? != Probe::Ready {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                Ok(())
            })()
            .map_err(|_| "The sandbox proxy did not acknowledge the verified upload.".to_owned())
        })();
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + RUN_TIMEOUT;
    if let Err(message) = rx
        .recv_timeout(RUN_TIMEOUT)
        .unwrap_or_else(|_| Err("The sandbox proxy upload timed out.".into()))
    {
        let _ = child.kill();
        let _ = child.wait();
        return Err(message);
    }
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };

    if !status.is_some_and(|s| s.success()) {
        return Err("The sandbox egress proxy did not start cleanly.".into());
    }
    Ok(())
}

/// The trusted companion's private tmpfs, never the workspace container or its logs.
pub(super) fn refused_hosts(runtime: Runtime, proxy: &str) -> Vec<String> {
    let bytes = run_cmd(
        runtime_program(runtime),
        &["exec", "--", proxy, "cat", super::proxy::REFUSED_FILE],
        Duration::from_secs(2),
    )
    .unwrap_or_default();
    super::proxy::refused_hosts(&bytes)
}

/// A failed connection to the runtime is not evidence that work has ended.
pub(super) fn stopped(runtime: Runtime, name: &str) -> Result<bool, String> {
    match run_cmd(
        runtime_program(runtime),
        &[
            "container",
            "inspect",
            "--format",
            "{{.State.Running}}",
            "--",
            name,
        ],
        Duration::from_secs(10),
    ) {
        Ok(out) => Ok(String::from_utf8_lossy(&out).trim() == "false"),
        Err(msg) if is_not_found(&msg) => Ok(true),
        Err(_) => Err("Docker unavailable".into()),
    }
}

pub fn container_running(runtime: Runtime, name: &str) -> bool {
    run_cmd(
        runtime_program(runtime),
        &["inspect", "--format", "{{.State.Running}}", "--", name],
        Duration::from_secs(10),
    )
    .ok()
    .is_some_and(|out| String::from_utf8_lossy(&out).trim() == "true")
}

/// `rm` of a container with its anonymous volumes (`-v`): Podman's private proxy socket, or what
/// a crash left. A named volume, such as an agent's shared install, stays.
const REMOVE: [&str; 4] = ["rm", "-f", "-v", "--"];

pub fn remove_container(runtime: Runtime, name: &str) -> Result<(), String> {
    let prog = runtime_program(runtime);
    match run_cmd(prog, &[REMOVE.as_slice(), &[name]].concat(), CMD_TIMEOUT) {
        Ok(_) => Ok(()),
        Err(msg) if is_not_found(&msg) => Ok(()),
        Err(msg) => Err(msg),
    }
}

pub(super) fn disconnect_networks(runtime: Runtime, container: &str) -> Result<(), String> {
    let prog = runtime_program(runtime);
    let list = run_cmd(
        prog,
        &[
            "inspect",
            "--format",
            "{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}",
            "--",
            container,
        ],
        CMD_TIMEOUT,
    )?;
    for network in String::from_utf8_lossy(&list)
        .lines()
        .filter(|n| !n.is_empty() && *n != "none")
    {
        run_cmd(
            prog,
            &["network", "disconnect", "--", network, container],
            CMD_TIMEOUT,
        )?;
    }
    Ok(())
}

pub fn remove_network(runtime: Runtime, name: &str) -> Result<(), String> {
    let prog = runtime_program(runtime);
    match run_cmd(prog, &["network", "rm", "--", name], CMD_TIMEOUT) {
        Ok(_) => Ok(()),
        Err(msg) if is_not_found(&msg) => Ok(()),
        Err(msg) => Err(msg),
    }
}

/// Report of containers and networks removed by a labelled startup sweep.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub removed_containers: Vec<String>,
    pub removed_networks: Vec<String>,
    /// Shared agent installs no sandbox used any more (`agents.rs`); a crashed sandbox's
    /// anonymous volumes go with its container.
    pub removed_volumes: Vec<String>,
}

/// Removes ONLY containers and networks carrying BOTH `com.align52.sandbox=1`
/// and `com.align52.sandbox.app=<app_tag>` whose `com.align52.sandbox.id` is
/// not in `keep_ids`.
pub fn sweep_labelled(
    runtime: Runtime,
    app_tag: &str,
    keep_ids: &HashSet<Uuid>,
) -> Result<SweepReport, String> {
    let prog = runtime_program(runtime);
    let mut report = SweepReport::default();

    // 1. Containers first so networks become unattached and removable.
    let ps_out = run_cmd(
        prog,
        &[
            "ps",
            "-a",
            "--filter",
            &format!("label={LABEL_SANDBOX}=1"),
            "--filter",
            &format!("label={LABEL_APP}={app_tag}"),
            "--format",
            "{{.ID}}\t{{.Names}}\t{{.Label \"com.align52.sandbox.id\"}}",
        ],
        CMD_TIMEOUT,
    )?;
    for line in String::from_utf8_lossy(&ps_out).lines() {
        let mut cols = line.split('\t');
        let Some(cid) = cols.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let cname = cols.next().map(str::trim).unwrap_or(cid);
        let id_str = cols.next().map(str::trim).unwrap_or("");
        let keep = id_str
            .parse::<Uuid>()
            .ok()
            .is_some_and(|id| keep_ids.contains(&id));
        if !keep && remove_container(runtime, cid).is_ok() {
            report.removed_containers.push(cname.to_owned());
        }
    }

    // 2. Networks carrying this app's exact labels.
    let net_ids_out = run_cmd(
        prog,
        &[
            "network",
            "ls",
            "-q",
            "--filter",
            &format!("label={LABEL_SANDBOX}=1"),
            "--filter",
            &format!("label={LABEL_APP}={app_tag}"),
        ],
        CMD_TIMEOUT,
    )?;
    let net_ids: Vec<String> = String::from_utf8_lossy(&net_ids_out)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    if !net_ids.is_empty() {
        let mut inspect_args: Vec<&str> = vec![
            "network",
            "inspect",
            "--format",
            "{{.Id}}\t{{.Name}}\t{{index .Labels \"com.align52.sandbox.id\"}}",
            "--",
        ];
        inspect_args.extend(net_ids.iter().map(String::as_str));
        if let Ok(inspected) = run_cmd(prog, &inspect_args, CMD_TIMEOUT) {
            for line in String::from_utf8_lossy(&inspected).lines() {
                let mut cols = line.split('\t');
                let Some(nid) = cols.next().map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let nname = cols.next().map(str::trim).unwrap_or(nid);
                let id_str = cols.next().map(str::trim).unwrap_or("");
                let keep = id_str
                    .parse::<Uuid>()
                    .ok()
                    .is_some_and(|id| keep_ids.contains(&id));
                if !keep && remove_network(runtime, nid).is_ok() {
                    report.removed_networks.push(nname.to_owned());
                }
            }
        }
    }

    Ok(report)
}

fn is_not_found(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("no such container")
        || lower.contains("no such network")
        || lower.contains("no container with name or id")
        || lower.contains("network not found")
}

fn as_strs(v: &[String]) -> Vec<&str> {
    v.iter().map(String::as_str).collect()
}

pub fn run_cmd(program: &str, args: &[&str], limit: Duration) -> Result<Vec<u8>, String> {
    let mut cmd = runtime_command(program);
    crate::sys::no_window(&mut cmd);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|_| format!("{program} is unavailable."))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (tx_out, rx_out) = mpsc::channel();
    let (tx_err, rx_err) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = tx_out.send(
            stdout
                .take((2 << 20) + 1)
                .read_to_end(&mut buf)
                .map(|_| buf),
        );
    });
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = tx_err.send(
            stderr
                .take((64 << 10) + 1)
                .read_to_end(&mut buf)
                .map(|_| buf),
        );
    });

    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let out = rx_out
        .recv_timeout(Duration::from_secs(2))
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let err = rx_err
        .recv_timeout(Duration::from_secs(2))
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();

    match status {
        Some(s) if s.success() => Ok(out),
        Some(_) => {
            let line = BufReader::new(err.as_slice())
                .lines()
                .map_while(Result::ok)
                .map(|l| l.trim().to_owned())
                .find(|l| !l.is_empty())
                .unwrap_or_else(|| format!("{program} returned an error."));
            Err(line)
        }
        None => Err(format!("{program} timed out after {} s.", limit.as_secs())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    /// A sandbox without a network has no companion: it never asks the runtime for the image.
    /// One with a network waits for it only when it is missing.
    #[test]
    fn only_a_sandbox_with_a_network_waits_for_the_companions_image() {
        assert!(!needs_fetch(SandboxNetwork::None, || panic!(
            "a sandbox without a network asked for the image"
        )));
        for network in [SandboxNetwork::Providers, SandboxNetwork::Full] {
            assert!(needs_fetch(network, || false));
            assert!(!needs_fetch(network, || true));
        }
    }

    /// Docker's own lines without a terminal, from a download on this laptop: the parts it has
    /// downloaded so far, a count that only grows. Podman names no parts: no count.
    #[test]
    fn a_download_tells_its_parts_as_the_runtime_names_them() {
        let begun = "bookworm-curl: Pulling from library/buildpack-deps\n\
                     286d8c291daa: Pulling fs layer\n\
                     40748add9f4f: Pulling fs layer\n\
                     e3e428093f5e: Already exists\n\
                     30cf67d7101c: Waiting\n";
        assert_eq!(PullProgress::read(begun), Some(PullProgress { done: 1 }));
        let later = format!(
            "{begun}286d8c291daa: Verifying Checksum\n286d8c291daa: Download complete\n\
             40748add9f4f: Download complete\n40748add9f4f: Pull complete\n"
        );
        assert_eq!(PullProgress::read(&later), Some(PullProgress { done: 3 }));
        let podman = "Trying to pull docker.io/library/buildpack-deps:bookworm-curl...\n\
                      Getting image source signatures\n\
                      Copying blob sha256:286d8c291daa\n";
        assert_eq!(PullProgress::read(podman), None);
        assert_eq!(PullProgress::read(""), None);
    }

    /// A failed download says what was fetched, what for, the runtime's reason, and what to check.
    #[test]
    fn a_failed_download_says_what_to_check() {
        let said = download_failed(
            Runtime::Docker,
            super::super::agents::HELPER_IMAGE,
            "Error response from daemon: Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host.",
        );
        let expected_start = format!(
            "The sandbox did not start: Docker could not download {}, the image that carries the sandbox's network (Error response",
            super::super::agents::HELPER_IMAGE
        );
        assert!(said.starts_with(&expected_start), "{said}");
        assert!(said.contains("no such host). Check that this computer is online and can reach Docker Hub, then start the sandbox again."), "{said}");
        assert!(
            download_failed(Runtime::Podman, "x", "y").contains(": Podman could not download x,")
        );
    }

    /// Waits for what the code under test does, however slow the machine is: nothing here is
    /// decided by a time. The bound only turns a hang into a failure.
    fn until(what: &str, done: impl Fn() -> bool) {
        let bound = Instant::now() + Duration::from_secs(120);
        while !done() {
            assert!(Instant::now() < bound, "{what}: not after two minutes");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    /// Time that moves only when the test moves it, and that counts how often it was read.
    #[derive(Clone)]
    struct Hands {
        at: Arc<Mutex<Instant>>,
        reads: Arc<AtomicUsize>,
    }

    impl Hands {
        fn new() -> Self {
            Self {
                at: Arc::new(Mutex::new(Instant::now())),
                reads: Arc::new(AtomicUsize::new(0)),
            }
        }
        fn clock(&self) -> Clock {
            let hands = self.clone();
            Arc::new(move || {
                hands.reads.fetch_add(1, Ordering::SeqCst);
                *hands.at.lock().unwrap()
            })
        }
        fn on(&self, by: Duration) {
            *self.at.lock().unwrap() += by;
        }
        /// Waits until the watch has read the time twice since it was moved: it has decided at
        /// least once by the time as it is now. Only the watch reads it while nothing is said.
        fn looked(&self) {
            let from = self.reads.load(Ordering::SeqCst);
            until("the watch looked at the time", || {
                self.reads.load(Ordering::SeqCst) >= from + 2
            });
        }
    }

    /// A download's program that the test drives: it ends when the test says, or when it is ended.
    #[derive(Clone, Default)]
    struct Stand {
        ended: Arc<Mutex<Option<bool>>>,
        killed: Arc<AtomicBool>,
    }

    impl Stand {
        fn ends(&self, well: bool) {
            *self.ended.lock().unwrap() = Some(well);
        }
        fn killed(&self) -> bool {
            self.killed.load(Ordering::SeqCst)
        }
    }

    impl Running for Stand {
        fn ended(&mut self) -> io::Result<Option<bool>> {
            Ok(*self.ended.lock().unwrap())
        }
        fn end(&mut self) {
            self.killed.store(true, Ordering::SeqCst);
            self.ended.lock().unwrap().get_or_insert(false);
        }
        fn wait_ended(&mut self) {}
    }

    /// Follows `stand` on its own thread by `hands`; the test writes what it says.
    fn follow_stand(
        fetches: &Arc<ImageFetches>,
        stand: &Stand,
        hands: &Hands,
    ) -> (
        std::thread::JoinHandle<Watched>,
        io::PipeWriter,
        io::PipeWriter,
    ) {
        let (stdout, says) = io::pipe().unwrap();
        let (stderr, complains) = io::pipe().unwrap();
        let download = Download {
            program: "docker".to_owned(),
            child: Box::new(stand.clone()),
            stdout: Box::new(stdout),
            stderr: Box::new(stderr),
        };
        let theirs = Arc::clone(fetches);
        let clock = hands.clock();
        let following = std::thread::spawn(move || {
            theirs.follow(Uuid::new_v4(), download, COMPANION_SILENCE, clock)
        });
        until("the download began", || {
            fetches.current.lock().unwrap().is_some()
        });
        (following, says, complains)
    }

    /// How the followed download ended, once it has.
    fn ended(following: std::thread::JoinHandle<Watched>) -> Watched {
        until("the watch ended", || following.is_finished());
        following.join().unwrap()
    }

    fn sleeper() -> Command {
        if cfg!(windows) {
            // Silent while it waits, as a download of one large part is.
            let mut cmd = Command::new("powershell");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ]);
            cmd
        } else {
            let mut cmd = Command::new("sleep");
            cmd.arg("30");
            cmd
        }
    }

    /// The person's stop ends the download's program: it does not run to its end. Afterwards
    /// nothing of it runs and no stop is left over.
    #[test]
    fn a_stopped_download_ends_its_program() {
        let fetches = Arc::new(ImageFetches::default());
        let ticket = Uuid::new_v4();
        let watching = {
            let fetches = Arc::clone(&fetches);
            std::thread::spawn(move || fetches.watch(ticket, sleeper(), Duration::from_secs(600)))
        };
        until("the download began", || {
            fetches.current.lock().unwrap().is_some()
        });
        let child = Arc::clone(&fetches.current.lock().unwrap().as_ref().unwrap().child);
        fetches.stop(ticket);
        assert_eq!(watching.join().unwrap(), Watched::Stopped);
        // Ended, and not well: had the stop not ended it, it would have slept its 30 s and ended well.
        assert_eq!(child.lock().unwrap().ended().unwrap(), Some(false));
        assert!(fetches.current.lock().unwrap().is_none());
        assert!(fetches.stopped.lock().unwrap().is_empty());
        assert_eq!(fetches.progress(), None);
    }

    /// A start that waits for another start's download and is stopped stops waiting, without
    /// asking the runtime anything.
    #[test]
    fn a_stop_while_waiting_for_another_download_asks_the_runtime_nothing() {
        let fetches = Arc::new(ImageFetches::default());
        let ticket = Uuid::new_v4();
        let other = fetches.turn.lock().unwrap();
        let waiting = {
            let fetches = Arc::clone(&fetches);
            std::thread::spawn(move || {
                fetches.fetch_image(
                    Runtime::Docker,
                    "a52dev-sbx3-never/asked:none",
                    ticket,
                    Duration::from_secs(1),
                )
            })
        };
        until("the start waits for its turn", || {
            fetches.waiting.lock().unwrap().contains(&ticket)
        });
        fetches.stop(ticket);
        assert_eq!(waiting.join().unwrap(), Ok(Fetched::Stopped));
        drop(other);
        assert!(fetches.stopped.lock().unwrap().is_empty());
    }

    /// A download has no limit on the whole: one that keeps telling something is never ended,
    /// however long it runs. One that says nothing for all of the silence allowed ends as
    /// stalled, with a reason that says so. The time is the test's own, moved by hand, and the
    /// words are the test's: the machine's speed decides nothing.
    #[test]
    fn a_download_ends_only_when_it_goes_quiet() {
        let fetches = Arc::new(ImageFetches::default());
        let hands = Hands::new();
        let short = COMPANION_SILENCE - Duration::from_secs(1);
        let part = |n: usize| format!("{n:012x}: Download complete");

        // A word every 14 minutes 59 seconds, for 12 hours: it is never ended.
        let talking = Stand::default();
        let (following, mut says, complains) = follow_stand(&fetches, &talking, &hands);
        for n in 1..=48 {
            writeln!(says, "{}", part(n)).unwrap();
            until("the word was taken in", || {
                fetches.progress().is_some_and(|p| p.done == n)
            });
            hands.on(short);
            hands.looked();
            assert!(!talking.killed(), "ended after {n} words");
        }
        talking.ends(true);
        assert_eq!(ended(following), Watched::Done);
        assert!(!talking.killed());
        drop((says, complains));

        // Quiet after three words: a second short of the silence allowed it runs on; at the
        // whole of it, it is ended as stalled.
        let quiet = Stand::default();
        let (following, mut says, complains) = follow_stand(&fetches, &quiet, &hands);
        for n in 1..=3 {
            writeln!(says, "{}", part(n)).unwrap();
            until("the word was taken in", || {
                fetches.progress().is_some_and(|p| p.done == n)
            });
        }
        hands.on(short);
        hands.looked();
        assert!(!quiet.killed());
        hands.on(Duration::from_secs(1));
        let watched = ended(following);
        assert_eq!(watched, Watched::Stalled);
        assert!(quiet.killed());
        assert!(fetches.current.lock().unwrap().is_none());
        drop((says, complains));
        let said = fetched(
            Runtime::Docker,
            super::super::agents::HELPER_IMAGE,
            COMPANION_SILENCE,
            watched,
        )
        .unwrap_err();
        let expected = format!(
            "Docker could not download {}, the image that carries the sandbox's network (the download stalled: Docker said nothing new for 15 minutes). Check",
            super::super::agents::HELPER_IMAGE
        );
        assert!(said.contains(&expected), "{said}");
        let said = download_failed(
            Runtime::Podman,
            "x",
            &stalled(Runtime::Podman, COMPANION_SILENCE),
        );
        assert!(
            said.contains("(the download stalled: Podman said nothing new for 15 minutes). Check"),
            "{said}"
        );
    }

    /// A failed download gives the runtime's reason also when its reader takes the last line in
    /// only after the watch saw the program end.
    #[test]
    fn a_failed_download_keeps_its_reason_read_after_its_end() {
        let fetches = Arc::new(ImageFetches::default());
        let hands = Hands::new();
        let failing = Stand::default();
        let (following, says, mut complains) = follow_stand(&fetches, &failing, &hands);
        writeln!(complains, "Trying to pull docker.io/library/x:1...").unwrap();
        failing.ends(false);
        until("the watch saw the end", || {
            fetches.current.lock().unwrap().is_none()
        });
        writeln!(complains, "Error response from daemon: pull access denied").unwrap();
        drop((says, complains));
        assert_eq!(
            ended(following),
            Watched::Failed("Error response from daemon: pull access denied".to_owned())
        );
        assert!(!failing.killed());
    }

    /// The reason is the runtime's line that names an error, not Podman's progress before it.
    #[test]
    fn a_failed_download_gives_the_runtimes_reason() {
        assert_eq!(
            reason("Trying to pull docker.io/library/x:1...\nError: initializing source docker://x:1: no such host\n").as_deref(),
            Some("Error: initializing source docker://x:1: no such host")
        );
        assert_eq!(
            reason("\nError response from daemon: pull access denied\n").as_deref(),
            Some("Error response from daemon: pull access denied")
        );
        assert_eq!(reason("only this\n").as_deref(), Some("only this"));
        assert_eq!(reason("\n \n"), None);
    }

    /// What a registry or a mirror sends is cut and cleaned: the sentence's advice stays in view.
    #[test]
    fn a_long_reason_does_not_push_the_advice_out_of_view() {
        let long = format!(
            "Error: \u{1b}[31mbad\u{7}\tgateway {}",
            "x".repeat(64 << 10)
        );
        let said = download_failed(Runtime::Docker, "img", &long);
        assert!(!said.chars().any(char::is_control), "{said:?}");
        let reason = said
            .split_once("network (")
            .and_then(|(_, rest)| rest.split_once("). Check"))
            .unwrap()
            .0;
        assert_eq!(reason.chars().count(), REASON_CHARS);
        assert!(reason.starts_with("Error: [31mbad gateway x"), "{reason}");
        assert!(reason.ends_with('…'));
        assert!(said.ends_with("Check that this computer is online and can reach Docker Hub, then start the sandbox again."));
        assert_eq!(plain_reason("short reason."), "short reason");
    }

    /// A stop is remembered only for a fetch under way, and forgotten when it returns: pressed
    /// after the download ended, or for a ticket never seen, it leaves nothing behind.
    #[test]
    fn a_stop_for_no_fetch_under_way_is_not_kept() {
        let fetches = ImageFetches::default();
        fetches.stop(Uuid::new_v4());
        assert!(fetches.stopped.lock().unwrap().is_empty());
        assert!(fetches.waiting.lock().unwrap().is_empty());
    }
    /// A download of a name the registry does not have fails before any sandbox container
    /// exists, with the runtime's reason in the sentence (Docker; it asks Docker Hub).
    #[test]
    #[ignore = "needs Docker and a network: cargo test -- --ignored the_companions_download_fails_closed_against_docker"]
    fn the_companions_download_fails_closed_against_docker() {
        let fetches = ImageFetches::default();
        let image = "docker.io/library/a52dev-sbx3-missing:none";
        let failed = fetches
            .fetch_image(
                Runtime::Docker,
                image,
                Uuid::new_v4(),
                Duration::from_secs(120),
            )
            .unwrap_err();
        assert!(
            failed.starts_with(&format!("The sandbox did not start: Docker could not download {image}, the image that carries the sandbox's network (")),
            "{failed}"
        );
        assert!(
            failed.contains("Check that this computer is online"),
            "{failed}"
        );
        crate::serve::say(format_args!("said: {failed}"));
        assert!(!image_present("docker", image));
        assert!(fetches.current.lock().unwrap().is_none());
    }

    /// A real download tells its parts, and the person's stop ends it within a second; the parts
    /// it downloaded stay with Docker, so the next download does not start over. The image is
    /// not on this computer before, and is removed after.
    #[test]
    #[ignore = "needs Docker and a network: cargo test -- --ignored a_download_tells_its_parts_and_stops_against_docker"]
    fn a_download_tells_its_parts_and_stops_against_docker() {
        // An image whose parts were never on this computer: a download of parts Docker still
        // keeps tells none (it says only "Pulling from" and the digest). Set another with
        // A52_PROOF_IMAGE when this one was.
        let image = std::env::var("A52_PROOF_IMAGE")
            .unwrap_or_else(|_| "docker.io/library/perl:5.40-slim-bookworm".into());
        let image: &'static str = Box::leak(image.into_boxed_str());
        assert!(!image_present("docker", image), "{image} was already here");
        struct Removed(&'static str);
        impl Drop for Removed {
            fn drop(&mut self) {
                let _ = run_cmd("docker", &["image", "rm", "--", self.0], CMD_TIMEOUT);
            }
        }
        let _removed = Removed(image);
        let fetches = Arc::new(ImageFetches::default());
        let ticket = Uuid::new_v4();
        let fetching = {
            let fetches = Arc::clone(&fetches);
            std::thread::spawn(move || {
                fetches.fetch_image(Runtime::Docker, image, ticket, Duration::from_secs(300))
            })
        };
        let until = Instant::now() + Duration::from_secs(120);
        let (seen, first) = loop {
            if let Some(p) = fetches.progress().filter(|p| p.done > 0) {
                let text = fetches
                    .current
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|c| c.output.lock().unwrap().clone())
                    .unwrap_or_default();
                break (p, text);
            }
            assert!(Instant::now() < until, "no part was told");
            std::thread::sleep(Duration::from_millis(50));
        };
        crate::serve::say(format_args!("told: {} parts so far", seen.done));
        let stopped_at = Instant::now();
        fetches.stop(ticket);
        assert_eq!(fetching.join().unwrap(), Ok(Fetched::Stopped));
        let took = stopped_at.elapsed();
        crate::serve::say(format_args!("stopped in {} ms", took.as_millis()));
        assert!(took < Duration::from_secs(1));
        assert!(fetches.current.lock().unwrap().is_none());
        // The next download does not fetch again a part the stopped one had.
        let had: HashSet<&str> = first
            .lines()
            .filter_map(|l| l.split_once(": "))
            .filter(|(_, s)| matches!(*s, "Download complete" | "Pull complete" | "Already exists"))
            .map(|(id, _)| id)
            .collect();
        let again = run_cmd("docker", &["pull", "--", image], Duration::from_secs(300)).unwrap();
        let again = String::from_utf8_lossy(&again).into_owned();
        let fetched: HashSet<&str> = again
            .lines()
            .filter_map(|l| l.split_once(": "))
            .filter(|(_, s)| *s == "Download complete")
            .map(|(id, _)| id)
            .collect();
        crate::serve::say(format_args!(
            "the stopped download had {had:?}; the next one fetched {fetched:?}"
        ));
        assert!(!had.is_empty());
        assert!(had.is_disjoint(&fetched), "{again}");
    }

    fn image_user(uid: u32, home: &str) -> ResolvedUser {
        ResolvedUser {
            uid,
            gid: uid,
            home: home.into(),
            explicit_user: None,
            override_home: false,
            keep_id: false,
        }
    }

    /// On Linux the files a sandbox writes into `/work` belong to the project folder's owner:
    /// Docker Engine runs it as that id, rootless Podman with `keep-id`. Docker Desktop, rootless
    /// Docker and what cannot be read keep the image's user.
    #[test]
    fn a_sandbox_on_linux_writes_as_the_owner_of_its_project_folder() {
        let engine = "Debian GNU/Linux 12 (bookworm) [\"name=apparmor\",\"name=seccomp,profile=builtin\",\"name=cgroupns\"]";
        let desktop = "Docker Desktop [\"name=seccomp,profile=unconfined\",\"name=cgroupns\"]";
        let rootless = "Ubuntu 24.04 LTS [\"name=seccomp,profile=builtin\",\"name=rootless\",\"name=cgroupns\"]";
        let person = |keep_id| Owner::Person {
            uid: 1001,
            gid: 1002,
            keep_id,
        };
        assert_eq!(
            Owner::from_info(Runtime::Docker, engine, 1001, 1002),
            person(false)
        );
        assert_eq!(
            Owner::from_info(Runtime::Docker, desktop, 1001, 1002),
            Owner::Image
        );
        assert_eq!(
            Owner::from_info(Runtime::Docker, rootless, 1001, 1002),
            Owner::Image
        );
        assert_eq!(
            Owner::from_info(Runtime::Podman, "true\n", 1001, 1002),
            person(true)
        );
        assert_eq!(
            Owner::from_info(Runtime::Podman, "false", 1001, 1002),
            person(false)
        );
        assert_eq!(
            Owner::from_info(Runtime::Podman, "", 1001, 1002),
            Owner::Image
        );
        // A person who is root already writes as root.
        assert_eq!(
            Owner::from_info(Runtime::Docker, engine, 0, 0),
            Owner::Image
        );

        // The image's user of the same id keeps its home for the core's data.
        let node = person(false).apply(image_user(1001, "/home/node"));
        assert_eq!(node.explicit_user.as_deref(), Some("1001:1002"));
        assert_eq!((node.uid, node.gid), (1001, 1002));
        assert!(!node.override_home && !node.keep_id);
        assert_eq!(node.data_tmpfs_target(), "/home/node/.local/share/align52");
        // Root's home is closed to another id: the data goes to its own folder, which that id
        // owns; the home stays where the image's programs are linked from.
        let root = person(true).apply(image_user(0, "/root"));
        assert!(root.override_home && root.keep_id);
        assert_eq!(root.home, "/root");
        assert_eq!(
            root.data_tmpfs_spec(),
            "/run/align52:rw,exec,nosuid,nodev,size=256m,mode=0700,uid=1001,gid=1002"
        );
        assert_eq!(
            Owner::Image.apply(image_user(0, "/root")),
            image_user(0, "/root")
        );

        let data = tempfile::tempdir().unwrap();
        let spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
            runtime: Runtime::Podman,
            id: Uuid::nil(),
            app_tag: "0123456789abcdef".into(),
            container_name: "a52rt-sb-0123456789ab".into(),
            image: "debian:bookworm".into(),
            worktree: fs::canonicalize(data.path()).unwrap(),
            git_mask: ensure_git_mask(data.path()).unwrap(),
            user: root,
            network: SandboxNetwork::None,
            provider_proxy: None,
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let args = build_workspace_run_args(&spec).unwrap();
        let user = args.iter().position(|a| a == "--user").unwrap();
        assert_eq!(args[user + 1], "1001:1002");
        assert!(args.contains(&"--userns=keep-id".to_owned()));
        assert!(args.contains(
            &"/run/align52:rw,exec,nosuid,nodev,size=256m,mode=0700,uid=1001,gid=1002".to_owned()
        ));
        assert_eq!(args.last().unwrap(), "/root");
    }

    /// On Linux the folder's own owner is what `owner` reads; this test's folder is the test's.
    #[cfg(target_os = "linux")]
    #[test]
    fn the_owner_read_is_the_project_folders() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let meta = fs::metadata(dir.path()).unwrap();
        // No runtime answers here (`docker` is missing or named otherwise): the image's user.
        if crate::terminal::find("docker").is_none() {
            assert_eq!(owner(Runtime::Docker, dir.path()), Owner::Image);
        }
        assert_eq!(
            Owner::from_info(
                Runtime::Docker,
                "Debian GNU/Linux 12",
                meta.uid(),
                meta.gid()
            ),
            if meta.uid() == 0 {
                Owner::Image
            } else {
                Owner::Person {
                    uid: meta.uid(),
                    gid: meta.gid(),
                    keep_id: false,
                }
            }
        );
    }

    /// The argv this module builds, run for real in a Linux kernel: a named volume owned by
    /// 1234 stands for the person's project folder (a Windows folder through Docker Desktop
    /// would hide every owner), and a stand-in Claude Code fills its shared install as root.
    /// `A52RT_SANDBOX_PREFIX=a52dev-sbx2-` and `cargo test --lib against_docker -- --ignored`.
    #[test]
    #[ignore = "needs Docker, ubuntu:24.04 and a throwaway prefix"]
    fn the_owner_writes_into_work_against_docker() {
        use crate::sandbox::agents::{Family, Mount};
        let prefix = name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let docker = |args: &[&str]| run_cmd("docker", args, RUN_TIMEOUT);
        let (work, agent) = (format!("{prefix}work"), Family::Claude.volume(&prefix));
        docker(&["volume", "create", &work]).unwrap();
        docker(&["volume", "create", &agent]).unwrap();
        let (w, a) = (format!("{work}:/w"), format!("{agent}:/a"));
        docker(&[
            "run", "--rm", "-v", &w, "-v", &a, "ubuntu:24.04", "sh", "-c",
            // A file in it, as a project has: a runtime gives an empty volume the owner of the
            // folder it is first mounted on.
            "echo hello > /w/README && chown -R 1234:1234 /w && chmod 755 /w && mkdir -p /a/.local/bin && printf '#!/bin/sh\\necho 9.9.9 stand-in\\n' > /a/.local/bin/claude && chmod -R a+rX /a && chmod 755 /a/.local/bin/claude",
        ])
        .unwrap();
        let data = tempfile::tempdir().unwrap();
        let spec = |name: &str, owner: Owner| WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(4 << 30, 4).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::nil(),
            app_tag: "a52dev".into(),
            container_name: format!("{prefix}{name}"),
            image: "ubuntu:24.04".into(),
            worktree: PathBuf::from(&work),
            git_mask: ensure_git_mask(data.path()).unwrap(),
            user: owner.apply(image_user(0, "/root")),
            network: SandboxNetwork::None,
            provider_proxy: None,
            signins: Vec::new(),
            agents: vec![Mount {
                family: Family::Claude,
                volume: agent.clone(),
            }],
        };
        let start = |spec: &WorkspaceRunSpec| {
            let args = build_workspace_run_args(spec).unwrap();
            docker(&as_strs(&args[1..])).unwrap();
        };
        let person = spec(
            "person",
            Owner::Person {
                uid: 1234,
                gid: 1234,
                keep_id: false,
            },
        );
        let image = spec("image", Owner::Image);
        start(&person);
        start(&image);
        let check = "id -u; touch /work/made; stat -c %u:%g /work/made; \"$HOME/.local/bin/claude\" --version; stat -c %u \"$(readlink \"$HOME/.local/share/align52\")\"";
        let said = docker(&["exec", &person.container_name, "sh", "-c", check]);
        // As the image's root with no capabilities, the person's folder cannot even be written.
        let root = docker(&[
            "exec",
            &image.container_name,
            "sh",
            "-c",
            "touch /work/root",
        ]);
        for name in [&person.container_name, &image.container_name] {
            remove_container(Runtime::Docker, name).unwrap();
        }
        docker(&["volume", "rm", "--", &work, &agent]).unwrap();
        let said = String::from_utf8(said.unwrap()).unwrap();
        assert_eq!(
            said.lines().collect::<Vec<_>>(),
            ["1234", "1234:1234", "9.9.9 stand-in", "1234"]
        );
        assert!(root.is_err());
    }

    /// A container goes with its anonymous volumes; a named one stays (the runtime's own rule).
    #[test]
    fn a_container_is_removed_with_its_anonymous_volumes() {
        assert_eq!(REMOVE, ["rm", "-f", "-v", "--"]);
    }

    /// The companion is Align52's image as its own unprivileged user, whatever the project's
    /// image; the proof that runs it is in `core/tests/sandbox.rs`.
    #[test]
    fn the_companion_runs_align52s_image_as_its_own_user() {
        for runtime in [Runtime::Docker, Runtime::Podman] {
            let args = build_proxy_run_args(runtime, Uuid::nil(), "a52dev", "px", "net");
            let at = args.iter().position(|a| a == "--entrypoint").unwrap();
            assert_eq!(
                args[at + 1..at + 3],
                ["sh", super::super::agents::HELPER_IMAGE]
            );
            let user = args.iter().position(|a| a == "--user").unwrap();
            assert_eq!(args[user + 1], "65534:65534");
            assert!(args.contains(&"--pull=missing".to_owned()));
            assert!(
                !args
                    .iter()
                    .any(|a| a == "--pull=never" || a == "--privileged")
            );
            let tmpfs = args
                .iter()
                .find(|a| a.starts_with("/run/align52:"))
                .unwrap();
            assert!(tmpfs.ends_with("uid=65534,gid=65534"), "{tmpfs}");
        }
    }

    /// A sandbox's folder and its mask are canonical paths, and a mount flag refuses the `\\?\`
    /// Windows gives one.
    #[test]
    fn mount_flags_name_canonical_folders_the_way_a_runtime_reads_them() {
        let data = tempfile::tempdir().unwrap();
        let worktree = fs::canonicalize(data.path()).unwrap();
        let git_mask = ensure_git_mask(data.path()).unwrap();
        assert!(git_mask.is_file() && git_mask.ends_with("sandbox/.git-mask"));
        let spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::nil(),
            app_tag: "0123456789abcdef".into(),
            container_name: "a52rt-sb-0123456789ab".into(),
            image: "debian:bookworm".into(),
            worktree: worktree.clone(),
            git_mask: git_mask.clone(),
            user: ResolvedUser {
                uid: 1000,
                gid: 1000,
                home: "/home/node".into(),
                explicit_user: Some("1000:1000".into()),
                override_home: false,
                keep_id: false,
            },
            network: SandboxNetwork::None,
            provider_proxy: None,
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let args = build_workspace_run_args(&spec).unwrap();
        let mounted = |tail: &str| {
            let flag = args.iter().find(|arg| arg.ends_with(tail)).unwrap();
            PathBuf::from(flag.strip_suffix(tail).unwrap())
        };
        for (source, tail) in [(&worktree, ":/work"), (&git_mask, ":/work/.git:ro")] {
            let named = mounted(tail);
            assert!(!named.to_str().unwrap().starts_with(r"\\?\"));
            assert_eq!(&fs::canonicalize(named).unwrap(), source);
        }
    }

    #[test]
    fn small_runtime_keeps_the_workspace_minimum() {
        let limits = WorkspaceLimits::from_capacity(1 << 30, 1).unwrap();
        assert_eq!((limits.memory, limits.cpus), (2 << 30, 2));
        assert!(WorkspaceLimits::from_capacity(0, 0).is_err());
    }

    #[test]
    fn workspace_run_args_enforce_hardening_for_docker_and_podman() {
        for runtime in [Runtime::Docker, Runtime::Podman] {
            let spec = WorkspaceRunSpec {
                limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
                runtime,
                id: Uuid::nil(),
                app_tag: "0123456789abcdef".into(),
                container_name: "a52rt-sb-0123456789ab".into(),
                image: "debian:bookworm".into(),
                worktree: PathBuf::from("/tmp/data/worktrees/0123456789ab"),
                git_mask: PathBuf::from("/tmp/data/sandbox/.git-mask"),
                user: ResolvedUser {
                    uid: 1000,
                    gid: 1000,
                    home: "/home/node".into(),
                    explicit_user: Some("1000:1000".into()),
                    override_home: false,
                    keep_id: false,
                },
                network: SandboxNetwork::None,
                provider_proxy: None,
                signins: Vec::new(),
                agents: Vec::new(),
            };
            let args = build_workspace_run_args(&spec).unwrap();
            assert_eq!(args[0], runtime_program(runtime));
            assert!(args.contains(&"--rm".into()));
            assert!(args.contains(&"--cap-drop=ALL".into()));
            assert!(args.contains(&"--security-opt=no-new-privileges:true".into()));
            assert!(args.contains(&"--read-only".into()));
            assert!(args.contains(&"--network=none".into()));
            assert!(args.contains(&"--user".into()));
            assert!(args.contains(&"1000:1000".into()));
            assert!(args.contains(&"/tmp/data/worktrees/0123456789ab:/work".into()));
            assert!(args.contains(&"/tmp/data/sandbox/.git-mask:/work/.git:ro".into()));
            for limit in [
                "--log-driver=none",
                "--cpus=7",
                "--memory=6442450944",
                "--memory-swap=6442450944",
                "--pids-limit=4096",
                "/tmp:rw,exec,nosuid,nodev,size=3221225472,mode=1777",
                "/var/tmp:rw,exec,nosuid,nodev,size=3221225472,mode=1777",
            ] {
                assert!(args.contains(&limit.to_owned()));
            }
            assert!(
                args.windows(2)
                    .filter(|a| a[0] == "--tmpfs")
                    .all(|a| a[1].contains("size="))
            );
            // Must never contain privileged flags, docker socket, ssh agent or laptop home.
            for forbidden in [
                "--privileged",
                "--cap-add",
                "--net=host",
                "--pid=host",
                "docker.sock",
                "podman.sock",
                "SSH_AUTH_SOCK",
                "ANTHROPIC_API_KEY",
                "OPENAI_API_KEY",
            ] {
                assert!(
                    !args.iter().any(|a| a.contains(forbidden)),
                    "unexpected forbidden flag/token {forbidden} in {args:?}"
                );
            }
        }
    }

    #[test]
    fn provider_network_args_attach_internal_network_and_proxy_env() {
        let spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::nil(),
            app_tag: "deadbeef01234567".into(),
            container_name: "a52rt-sb-aabbccddeeff".into(),
            image: "alpine:latest".into(),
            worktree: PathBuf::from("/data/worktrees/aabbccddeeff"),
            git_mask: PathBuf::from("/data/sandbox/.git-mask"),
            user: ResolvedUser {
                uid: 0,
                gid: 0,
                home: "/root".into(),
                explicit_user: None,
                override_home: false,
                keep_id: false,
            },
            network: SandboxNetwork::Providers,
            provider_proxy: Some(ProxyRoute::Bridge {
                network: "a52rt-sb-net-aabbccddeeff".into(),
                ip: "172.28.0.2".into(),
            }),
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let args = build_workspace_run_args(&spec).unwrap();
        assert!(
            args.windows(2)
                .any(|w| w == ["--network", "a52rt-sb-net-aabbccddeeff"])
        );
        assert!(args.contains(&"HTTPS_PROXY=http://172.28.0.2:3128".into()));
        assert!(args.contains(&"HTTP_PROXY=http://172.28.0.2:3128".into()));
        assert!(args.contains(&"NO_PROXY=localhost,127.0.0.1,::1".into()));
        let mut podman = spec;
        podman.network = SandboxNetwork::Full;
        podman.runtime = Runtime::Podman;
        podman.provider_proxy = Some(ProxyRoute::Socket {
            volume: "fixture".into(),
        });
        let args = build_workspace_run_args(&podman).unwrap();
        assert!(args.contains(&"--network=none".into()));
        assert!(args.contains(&"fixture:/run/align52-egress:ro".into()));
        assert!(args.contains(&"HTTPS_PROXY=http://127.0.0.1:3128".into()));
    }

    /// A sandbox with the person's agents differs from one without only by read-only volumes
    /// and by links in its throwaway home: the walls and the network stay as they were.
    #[test]
    fn shared_agents_add_read_only_mounts_and_links_and_nothing_else() {
        use crate::sandbox::agents::{Family, Mount};
        let mut spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::nil(),
            app_tag: "0123456789abcdef".into(),
            container_name: "a52rt-sb-0123456789ab".into(),
            image: "debian:bookworm".into(),
            worktree: PathBuf::from("/tmp/data/worktrees/0123456789ab"),
            git_mask: PathBuf::from("/tmp/data/sandbox/.git-mask"),
            user: ResolvedUser {
                uid: 1000,
                gid: 1000,
                home: "/home/node".into(),
                explicit_user: Some("1000:1000".into()),
                override_home: false,
                keep_id: false,
            },
            network: SandboxNetwork::None,
            provider_proxy: None,
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let plain = build_workspace_run_args(&spec).unwrap();
        assert!(!plain.iter().any(|a| a.contains("/opt/align52/agents")));
        spec.agents = Family::ALL
            .map(|family| Mount {
                family,
                volume: family.volume("a52rt-sb-"),
            })
            .to_vec();
        let args = build_workspace_run_args(&spec).unwrap();
        let mounts = [
            "a52rt-sb-agent-claude:/opt/align52/agents/claude:ro,nocopy",
            "a52rt-sb-agent-codex:/opt/align52/agents/codex:ro,nocopy",
            "a52rt-sb-agent-opencode:/opt/align52/agents/opencode:ro,nocopy",
            "a52rt-sb-agent-agy:/opt/align52/agents/agy:ro,nocopy",
        ];
        // The four mounts stand together, each behind its own `-v`.
        let at = args.iter().position(|a| a == mounts[0]).unwrap() - 1;
        let mut rest = args.clone();
        let added: Vec<String> = rest.drain(at..at + 2 * mounts.len()).collect();
        assert_eq!(
            added,
            mounts
                .into_iter()
                .flat_map(|mount| ["-v", mount])
                .collect::<Vec<_>>()
        );
        // Everything else is the same, argument for argument, but the start script.
        let script = args.iter().find(|a| a.starts_with("set -eu")).unwrap();
        let before = plain.iter().find(|a| a.starts_with("set -eu")).unwrap();
        assert_eq!(rest.len(), plain.len());
        for (with, without) in rest.iter().zip(&plain) {
            assert!(with == without || with == script, "{with}");
        }
        for wall in ["--network=none", "--cap-drop=ALL", "--read-only"] {
            assert!(args.contains(&wall.to_owned()));
        }
        // The script still does what it did, then links each agent into the throwaway home.
        let (old_head, keep_alive) = before.split_once(KEEP_ALIVE_SH).unwrap();
        assert!(script.starts_with(old_head) && script.ends_with(KEEP_ALIVE_SH));
        assert!(keep_alive.is_empty());
        for link in [
            r#"ln -s /opt/align52/agents/agy/.local/bin/agy "$HOME/.local/bin/agy""#,
            r#"ln -s /opt/align52/agents/claude/.local/bin/claude "$HOME/.local/bin/claude""#,
            r#"ln -s /opt/align52/agents/codex/.codex/packages/standalone/current/bin/codex "$HOME/.local/bin/codex""#,
            r#"ln -s /opt/align52/agents/opencode/.opencode/bin "$HOME/.opencode/bin""#,
        ] {
            assert!(script.contains(link), "{link}");
        }
        // An agent the image has, on its PATH or in its home, is never replaced.
        assert!(script.contains(
            r#"command -v claude >/dev/null 2>&1 || [ -e "$HOME/.local/bin/claude" ] || [ -L "$HOME/.local/bin/claude" ] || ln -s"#
        ));
        assert!(script.contains(r#"if ! command -v opencode >/dev/null 2>&1 && [ ! -e"#));
        // OpenCode alone leaves the image's ~/.local/bin as the script linked it.
        spec.agents.retain(|m| m.family == Family::OpenCode);
        let args = build_workspace_run_args(&spec).unwrap();
        let script = args.iter().find(|a| a.starts_with("set -eu")).unwrap();
        assert!(!script.contains(r#"rm "$HOME/.local/bin""#));
    }

    #[test]
    fn probe_user_parser_preserves_image_user_and_falls_back_when_home_unusable() {
        let img = parse_probe_user("IMG 1001 1001 /home/dev", true, None).unwrap();
        assert_eq!(img.uid, 1001);
        assert_eq!(img.home, "/home/dev");
        assert_eq!(img.explicit_user, None);
        assert!(!img.override_home);

        let passwd = parse_probe_user("PASSWD 1000 1000 /home/node", false, None).unwrap();
        assert_eq!(passwd.explicit_user.as_deref(), Some("1000:1000"));
        assert_eq!(
            passwd.data_tmpfs_target(),
            "/home/node/.local/share/align52"
        );

        let no_home = parse_probe_user("IMG 1000 1000 /", true, None).unwrap();
        assert!(no_home.override_home);
        assert_eq!(no_home.home, "/run/align52");
        assert_eq!(no_home.data_tmpfs_target(), "/run/align52");
    }

    /// Claude Code's start command in Settings › Agents with an API key in it, the way a person
    /// who pays by API key gives the key (`ANTHROPIC_API_KEY=… claude`, as its maker documents),
    /// saved on this computer as Settings saves it.
    fn saved_with_key(data: &Path, key: &str) {
        use crate::store::Store;
        use align52_proto::{AgentCommand, PrefValue, Time};
        let (mut store, _) = Store::open(&data.join("core.db"), Time::ZERO).unwrap();
        let mut tx = store.begin().unwrap();
        tx.put_pref(&PrefValue::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("ANTHROPIC_API_KEY={key} claude"),
        }]))
        .unwrap();
        tx.commit().unwrap();
    }

    /// The commands a new session of `agent` hands the core it starts on (`prepare_target_start`):
    /// in a sandbox or another environment; `None` when it hands none of this computer's.
    fn handed(data: &Path, sandbox: bool, agent: &str) -> Option<serde_json::Value> {
        let mut call = align52_proto::Request {
            id: align52_proto::CallId(0),
            name: "thought.capture".into(),
            args: serde_json::json!({ "agent": agent, "text": "" }),
        };
        let prepared =
            crate::store::Store::prepare_target_start(data, &mut call, sandbox, Some(agent))
                .unwrap();
        prepared.then(|| {
            assert_eq!(call.name, "remote.capture");
            call.args["commands"].clone()
        })
    }

    /// What a sandbox's core makes of a handed command for Claude Code, after its network's check
    /// (`launch.rs`): the agent's environment, and its command line.
    fn started(command: &str, network: &str) -> (Vec<String>, Vec<String>) {
        let agent = crate::agents::find("claude").unwrap();
        let words = crate::agents::judge(agent, command).unwrap();
        crate::agents::check_sandbox_command(&words, Some(network)).unwrap();
        let env = crate::agents::command_parts(&words).0.to_vec();
        let start = crate::agents::start(agent.name(), agent.program(), &words, |_| {
            Some(PathBuf::from("/work/claude"))
        })
        .unwrap();
        (env, start.run(Vec::new(), Vec::new()))
    }

    /// An API key given the classic way: saved on this computer apart from the command, in a
    /// private file the command names; handed only to a sandbox started for that agent; there
    /// the agent's environment and never its command line; and in no argument of the sandbox's
    /// `docker run`.
    #[test]
    fn a_key_in_the_start_command_reaches_the_sandbox_agent_as_its_environment_only() {
        const KEY: &str = "stand-in-not-a-key";
        let data = tempfile::tempdir().unwrap();
        saved_with_key(data.path(), KEY);
        let db = rusqlite::Connection::open(data.path().join("core.db")).unwrap();
        let (program, private): (String, String) = db
            .query_row(
                "SELECT program, private FROM start_commands WHERE agent='claude'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        drop(db);
        assert_eq!(program, "claude");
        let folder = data.path().join("session-environment");
        assert_eq!(
            fs::read_to_string(folder.join(&private)).unwrap(),
            format!("ANTHROPIC_API_KEY={KEY} ")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&folder).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700);
        }
        // Settings shows the key masked, and no other file of this computer's data holds it.
        assert_eq!(
            crate::agents::public_command(&format!("ANTHROPIC_API_KEY={KEY} claude")).unwrap(),
            "ANTHROPIC_API_KEY=•••• claude"
        );
        for entry in fs::read_dir(data.path()).unwrap() {
            let path = entry.unwrap().path();
            if path.is_file() {
                let bytes = fs::read(&path).unwrap();
                assert!(
                    !bytes.windows(KEY.len()).any(|w| w == KEY.as_bytes()),
                    "{path:?}"
                );
            }
        }
        // Another environment gets none of it, nor does a sandbox started for another agent.
        assert_eq!(handed(data.path(), false, "claude"), None);
        assert_eq!(handed(data.path(), true, "codex"), None);
        // A sandbox started for Claude Code gets the whole command, in the call its core reads
        // from the standard input of `docker exec`.
        let commands = handed(data.path(), true, "claude").unwrap();
        let command = format!("ANTHROPIC_API_KEY={KEY} claude");
        assert_eq!(commands[0]["agent"], "claude");
        assert_eq!(commands[0]["command"], command.as_str());
        assert_eq!(commands.as_array().map(Vec::len), Some(1));
        // On every network the agent gets it as its environment; its command line holds none.
        for network in ["none", "providers", "full"] {
            let (env, argv) = started(&command, network);
            assert_eq!(env, [format!("ANTHROPIC_API_KEY={KEY}")]);
            assert_eq!(argv, ["/work/claude"]);
        }
        let spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(8 << 30, 8).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::nil(),
            app_tag: "deadbeef01234567".into(),
            container_name: "a52rt-sb-aabbccddeeff".into(),
            image: "alpine:latest".into(),
            worktree: PathBuf::from("/data/worktrees/aabbccddeeff"),
            git_mask: PathBuf::from("/data/sandbox/.git-mask"),
            user: image_user(0, "/root"),
            network: SandboxNetwork::Providers,
            provider_proxy: Some(ProxyRoute::Bridge {
                network: "a52rt-sb-net-aabbccddeeff".into(),
                ip: "172.28.0.2".into(),
            }),
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let args = build_workspace_run_args(&spec).unwrap();
        assert!(
            args.iter()
                .all(|a| !a.contains(KEY) && !a.contains("ANTHROPIC")),
            "{args:?}"
        );
    }

    /// A stand-in for Claude Code in a sandbox: says, as a digest, what `ANTHROPIC_API_KEY` holds,
    /// and what the sandbox's way out answers for the provider's own host and for another; then
    /// waits for a line.
    #[cfg(unix)]
    const STAND_IN_AGENT: &str = r#"#!/bin/bash
printf 'key %s\n' "$(printf %s "${ANTHROPIC_API_KEY-}" | sha256sum | cut -d' ' -f1)"
proxy=${HTTPS_PROXY#http://}
for target in api.anthropic.com:443 example.com:443; do
  if exec 3<>"/dev/tcp/${proxy%:*}/${proxy##*:}"; then
    printf 'CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n' "$target" "$target" >&3
    IFS= read -r -t 30 status <&3
    printf '%s %s\n' "$target" "${status%$'\r'}"
    exec 3<&- 3>&-
  else
    printf '%s unreachable\n' "$target"
  fi
done
IFS= read -r _
"#;

    /// The same against a real Docker: a real sandbox from this module's argv on Model providers
    /// only, whose way out is Align52's proxy with the shipped policy (`ProxyConfig::production`),
    /// run by this test on this computer's loopback port 3128, where Docker Desktop's
    /// `host.docker.internal` leads, in place of the companion (which needs a Linux core of this
    /// checkout). The stand-in agent starts with what the sandbox's core makes of the handed
    /// command (`started`), its environment over standard input, as the core gets the command,
    /// never as an argument. Needs Docker Desktop, `ubuntu:24.04`, the internet and port 3128
    /// free here: `A52RT_SANDBOX_PREFIX=a52dev-keep-` and
    /// `cargo test --lib against_docker -- --ignored --test-threads=1`.
    #[cfg(unix)]
    #[test]
    #[ignore = "needs Docker Desktop, ubuntu:24.04, the internet and a throwaway prefix"]
    fn a_key_in_the_start_command_reaches_only_the_agent_against_docker() {
        let prefix = name_prefix();
        assert!(prefix.starts_with("a52dev-"), "set a throwaway prefix");
        let key = format!(
            "stand-in-not-a-key-{}",
            &Uuid::new_v4().simple().to_string()[..8]
        );
        let docker = |args: &[&str]| run_cmd("docker", args, RUN_TIMEOUT);
        let [name, network, work, fill, observer] = [
            "key-agent",
            "key-net",
            "key-work",
            "key-fill",
            "key-observer",
        ]
        .map(|n| format!("{prefix}{n}"));
        /// Removes what the proof made, whatever happened.
        struct Leave([String; 4]);
        impl Drop for Leave {
            fn drop(&mut self) {
                let [name, network, work, observer] = &self.0;
                let _ = remove_container(Runtime::Docker, name);
                let _ = remove_container(Runtime::Docker, observer);
                let _ = run_cmd("docker", &["network", "rm", network], RUN_TIMEOUT);
                let _ = run_cmd("docker", &["volume", "rm", "-f", "--", work], RUN_TIMEOUT);
            }
        }
        let _leave = Leave([
            name.clone(),
            network.clone(),
            work.clone(),
            observer.clone(),
        ]);

        // This computer: the key saved in Claude Code's start command, and what a sandbox start of
        // Claude Code hands its core, and what that core makes of it.
        let data = tempfile::tempdir().unwrap();
        saved_with_key(data.path(), &key);
        let commands = handed(data.path(), true, "claude").unwrap();
        let (env, argv) = started(commands[0]["command"].as_str().unwrap(), "providers");

        // The way out, with the shipped policy for Model providers only, and the host's answer to
        // its question whether an address is one of this computer's (`address_policy::Link`).
        let fifos = tempfile::tempdir().unwrap();
        let answers = super::super::address_policy::Link::here(fifos.path());
        *super::super::address_policy::FOLDER.lock().unwrap() = Some(fifos.path().to_owned());
        let listen: std::net::SocketAddr = "127.0.0.1:3128".parse().unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let (bound, listening) = mpsc::channel();
        let proxy = std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                let Ok(listener) = tokio::net::TcpListener::bind(listen).await else {
                    let _ = bound.send(false);
                    return;
                };
                let _ = bound.send(true);
                let config = super::super::proxy::ProxyConfig::production(listen, None);
                tokio::select! {
                    _ = super::super::proxy::serve_listener(listener, Arc::new(config)) => {}
                    _ = stopped => {}
                }
            });
        });
        assert!(
            listening.recv().unwrap(),
            "port 3128 is free on this computer"
        );

        // The project's copy holds the stand-in agent, and no key.
        docker(&["network", "create", &network]).unwrap();
        docker(&["volume", "create", "--", &work]).unwrap();
        let script = format!(
            "cat > /w/claude <<'EOF'\n{STAND_IN_AGENT}EOF\nchown -R 1234:1234 /w && chmod 755 /w /w/claude"
        );
        let mount = format!("{work}:/w");
        docker(&[
            "run",
            "--rm",
            "--name",
            &fill,
            "-v",
            &mount,
            "ubuntu:24.04",
            "sh",
            "-c",
            &script,
        ])
        .unwrap();
        let spec = WorkspaceRunSpec {
            limits: WorkspaceLimits::from_capacity(4 << 30, 4).unwrap(),
            runtime: Runtime::Docker,
            id: Uuid::new_v4(),
            app_tag: "a52dev".into(),
            container_name: name.clone(),
            image: "ubuntu:24.04".into(),
            worktree: PathBuf::from(&work),
            git_mask: ensure_git_mask(data.path()).unwrap(),
            user: Owner::Person {
                uid: 1234,
                gid: 1234,
                keep_id: false,
            }
            .apply(image_user(0, "/root")),
            network: SandboxNetwork::Providers,
            provider_proxy: Some(ProxyRoute::Bridge {
                network: network.clone(),
                ip: "host.docker.internal".into(),
            }),
            signins: Vec::new(),
            agents: Vec::new(),
        };
        let args = build_workspace_run_args(&spec).unwrap();
        assert!(args.iter().all(|a| !a.contains(&key)), "{args:?}");
        docker(&as_strs(&args[1..])).unwrap();

        // The agent starts in the sandbox, its environment given over standard input.
        let wrapper =
            r#"while IFS= read -r pair && [ -n "$pair" ]; do export "$pair"; done; exec "$@""#;
        let mut exec_args = vec!["exec", "-i", name.as_str(), "sh", "-c", wrapper, "sh"];
        exec_args.extend(argv.iter().map(String::as_str));
        assert!(exec_args.iter().all(|a| !a.contains(&key)));
        let mut agent = Command::new("docker")
            .args(&exec_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut input = agent.stdin.take().unwrap();
        for pair in &env {
            writeln!(input, "{pair}").unwrap();
        }
        writeln!(input).unwrap();
        input.flush().unwrap();
        let (tx, rx) = mpsc::channel();
        let out = agent.stdout.take().unwrap();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let said: Vec<String> = (0..3)
            .map(|_| {
                rx.recv_timeout(Duration::from_secs(60))
                    .expect("the stand-in agent says three lines")
            })
            .collect();
        let digest: String = Sha256::digest(key.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(said[0], format!("key {digest}"), "{said:?}");
        assert!(
            said[1].starts_with("api.anthropic.com:443 HTTP/1.1 200"),
            "{said:?}"
        );
        assert!(
            said[2].starts_with("example.com:443 HTTP/1.1 403"),
            "{said:?}"
        );

        // While the agent runs: the container's record and its process list name no key, and of
        // every process in the sandbox only the agent holds it, in its environment.
        let inspect = String::from_utf8(docker(&["inspect", &name]).unwrap()).unwrap();
        assert!(!inspect.contains(&key));
        let top = String::from_utf8(docker(&["top", &name, "-eo", "pid,args"]).unwrap()).unwrap();
        assert!(!top.contains(&key), "{top}");
        let pid = format!("container:{name}");
        let scan = r#"for p in /proc/[0-9]*; do
            [ -d "$p" ] || continue
            printf '\nPID %s\n' "${p##*/}"
            tr '\000' ' ' < "$p/cmdline"
            printf '\n'
            tr '\000' '\n' < "$p/environ" 2>/dev/null || printf 'unreadable\n'
        done"#;
        let processes = docker(&[
            "run",
            "--rm",
            "--name",
            &observer,
            "--network=none",
            "--pid",
            &pid,
            "--read-only",
            "--user",
            "1234:1234",
            "--cap-drop=ALL",
            "ubuntu:24.04",
            "sh",
            "-ec",
            scan,
        ])
        .unwrap();
        let processes = String::from_utf8(processes).unwrap();
        assert!(!processes.contains("\nunreadable"), "{processes}");
        let holders: Vec<&str> = processes
            .split("\nPID ")
            .filter(|p| p.contains(&key))
            .collect();
        assert_eq!(holders.len(), 1, "{processes}");
        let command_line = holders[0].lines().nth(1).unwrap();
        assert!(
            command_line.contains("/work/claude") && !command_line.contains(&key),
            "{command_line}"
        );
        let variable = format!("ANTHROPIC_API_KEY={key}");
        assert!(holders[0].lines().any(|line| line == variable));

        writeln!(input, "done").unwrap();
        drop(input);
        let end = Instant::now() + Duration::from_secs(20);
        while agent.try_wait().unwrap().is_none() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = agent.kill();
        let _ = agent.wait();
        let _ = stop.send(());
        proxy.join().unwrap();
        *super::super::address_policy::FOLDER.lock().unwrap() = None;
        drop(answers);
    }
}
