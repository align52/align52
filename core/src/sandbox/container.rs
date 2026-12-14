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
use std::process::{Command, Stdio};
use std::sync::mpsc;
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
    fn from_capacity(bytes: u64, cpus: u64) -> Result<Self, String> {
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
{agents}{KEEP_ALIVE_SH}"#, agents = super::agents::start_lines(&spec.agents)),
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

/// Pure argv builder for starting the companion egress-proxy container.
pub fn build_proxy_run_args(
    runtime: Runtime,
    id: Uuid,
    app_tag: &str,
    proxy_name: &str,
    internal_net: &str,
    image: &str,
    user: &ResolvedUser,
) -> Vec<String> {
    let mut args = vec![
        runtime_program(runtime).into(),
        "run".into(),
        "--pull=never".into(),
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
        format!(
            "/run/align52:rw,exec,nosuid,nodev,size=256m,mode=0700,uid={},gid={}",
            user.uid, user.gid
        ),
        "--tmpfs".into(),
        "/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777".into(),
    ];
    if let Some(u) = &user.explicit_user {
        args.push("--user".into());
        args.push(u.clone());
    }
    args.extend([
        "--entrypoint".into(),
        "sh".into(),
        image.into(),
        "-c".into(),
        KEEP_ALIVE_SH.into(),
    ]);
    args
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
    image: &str,
    user: &ResolvedUser,
    artifacts_dir: &Path,
    expected_build: &str,
    opts: &ProxyStartOptions,
    full: bool,
) -> Result<StartedProxy, String> {
    let manifest = load_manifest(artifacts_dir, expected_build)?;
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
            let mut args =
                build_proxy_run_args(runtime, id, app_tag, &proxy_name, bridge, image, user);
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
                full,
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
        let run_args =
            build_proxy_run_args(runtime, id, app_tag, &proxy_name, &net_name, image, user);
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
            full,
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
    full: bool,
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
"$bin" sandbox-proxy --listen "$listen" --ready-file "$fifo" ${A52_EXTRA_ARGS:-} </dev/null >/dev/null 2>&1 &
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
    let mut extra_args = if full {
        String::from("--full ")
    } else {
        String::new()
    };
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
    let mut cmd = Command::new(prog);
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

pub fn container_running(runtime: Runtime, name: &str) -> bool {
    run_cmd(
        runtime_program(runtime),
        &["inspect", "--format", "{{.State.Running}}", "--", name],
        Duration::from_secs(10),
    )
    .ok()
    .is_some_and(|out| String::from_utf8_lossy(&out).trim() == "true")
}

pub fn remove_container(runtime: Runtime, name: &str) -> Result<(), String> {
    let prog = runtime_program(runtime);
    match run_cmd(prog, &["rm", "-f", "--", name], CMD_TIMEOUT) {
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
    let mut cmd = Command::new(program);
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
            },
            network: SandboxNetwork::None,
            provider_proxy: None,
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
                },
                network: SandboxNetwork::None,
                provider_proxy: None,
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
            },
            network: SandboxNetwork::Providers,
            provider_proxy: Some(ProxyRoute::Bridge {
                network: "a52rt-sb-net-aabbccddeeff".into(),
                ip: "172.28.0.2".into(),
            }),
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
            },
            network: SandboxNetwork::None,
            provider_proxy: None,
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
        ];
        // The three mounts stand together, each behind its own `-v`.
        let at = args.iter().position(|a| a == mounts[0]).unwrap() - 1;
        let mut rest = args.clone();
        let added: Vec<String> = rest.drain(at..at + 6).collect();
        assert_eq!(added, ["-v", mounts[0], "-v", mounts[1], "-v", mounts[2]]);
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
}
