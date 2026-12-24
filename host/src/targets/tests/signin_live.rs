//! A coding agent's own sign-in in a real sandbox, as the app starts one and carries its answer.
//!
//! What the person does: a sandbox of a project with the image `debian:bookworm` and the network
//! "Model providers", a shell in it, `claude auth login` typed there, the page opened in the
//! browser on this computer, and the maker sending the browser back to `localhost:<port>/callback`.
//! Here the sandbox is started by the core's own manager, its agent's shared install filled by the
//! maker's installer, the Linux core rolled out by this host's rollout, the page's address taken
//! from the stand-in opener as the app takes it, the carry started as the person's "Open" starts
//! it, and the browser's answer made as Safari makes it: `localhost`, so `[::1]` and `127.0.0.1`,
//! two connections at once, keep-alive, and a second request for the icon. Nothing is approved
//! and no real code is sent: a made-up code, which the maker refuses, and Claude Code says so.
//! Then a line and a file of the agent's beside what Align52 wrote there: once the sandbox has
//! ended, its review lists, counts and keeps them alone (core `sandbox/own.rs`).
//!
//! Until 2026-12-17 the browser's connection was dropped: Claude Code's Bun server defers its
//! accept until the first byte, and the sandbox's core let no byte through before it had seen the
//! owner of the server's side, which a deferred connection has only once accepted (core
//! `proxy/port.rs`).
//!
//! ```text
//! unset ALIGN52_DATA ALIGN52_SOCKET
//! scripts/build-linux-core.sh <folder>
//! A52RT_SANDBOX_PREFIX=a52dev-sbx- A52RT_ARTIFACTS=<folder> TMPDIR=<a throwaway folder> \
//!   cargo test --locked -- --ignored --nocapture signs_in_through_a_sandboxs_own_carry_against_docker
//! ```
//! Without `A52RT_ARTIFACTS` the bundled Linux core (`binaries/remote-linux`) is rolled out.
//! `A52RT_LOGIN=interactive` starts `claude` and asks for `/login` at its prompt, as the person
//! did; `A52RT_AGENT=` (empty) starts the sandbox for a plain terminal instead of Claude Code;
//! `A52RT_KEEP_AGENT=1` keeps the filled install for the next run.
use crate::core::Core;
use crate::targets::{answer, arg, device, mux, pages, rollout};
use align52_core::sandbox::{CreateRequest, Manager, ProxyStartOptions, SandboxState};
use align52_proto::mux as wire;
use align52_proto::target::{Hop, Runtime};
use align52_proto::{
    encode_control, encode_data, CallId, Control, Decoder, Frame as CoreFrame, Outcome, ProjectId, Request, Role,
    SandboxNetwork, StreamId, TerminalId, Uuid,
};
use serde_json::{json, Value};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// The remote core over one mux channel: calls, the terminal's screen, and the streams whose process exited.
struct Remote {
    channel: mux::Channel,
    frames: mpsc::Receiver<CoreFrame>,
    next: u32,
    screen: Vec<u8>,
    exited: Vec<u32>,
}

impl Remote {
    fn new(channel: mux::Channel, first: Vec<u8>) -> Self {
        let (tx, frames) = mpsc::channel();
        let mut reading = channel.clone();
        std::thread::spawn(move || {
            let mut decoder = Decoder::new();
            decoder.push(&first);
            loop {
                while let Ok(Some(frame)) = decoder.next_frame() {
                    if tx.send(frame).is_err() {
                        return;
                    }
                }
                match crate::core::read_frame(&mut reading) {
                    Ok(bytes) => decoder.push(&bytes),
                    Err(_) => return,
                }
            }
        });
        Self { channel, frames, next: 0, screen: Vec::new(), exited: Vec::new() }
    }

    fn take(&mut self, frame: CoreFrame) -> Option<align52_proto::Reply> {
        match frame {
            CoreFrame::Data(data) => {
                self.screen.extend_from_slice(&data.bytes);
                None
            }
            CoreFrame::Control(Control::Reply(reply)) => Some(reply),
            CoreFrame::Control(Control::Mark(mark)) => {
                if mark.exit.is_some() {
                    self.exited.push(mark.s.0);
                }
                None
            }
            CoreFrame::Control(_) => None,
        }
    }

    fn call(&mut self, name: &str, args: Value) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        let mut bytes = Vec::new();
        encode_control(&Control::Call(Request { id: CallId(id), name: name.into(), args }), &mut bytes).unwrap();
        self.channel.write_all(&bytes).map_err(|e| e.to_string())?;
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            let frame = self
                .frames
                .recv_timeout(until.saturating_duration_since(Instant::now()))
                .map_err(|_| format!("{name}: no reply"))?;
            if let Some(reply) = self.take(frame).filter(|r| r.id.0 == id) {
                return match reply.outcome {
                    Outcome::Ok(value) => Ok(value),
                    Outcome::Err(e) => Err(format!("{name}: {e:?}")),
                };
            }
        }
    }

    fn type_in(&mut self, stream: u32, text: &str) {
        let mut bytes = Vec::new();
        encode_data(StreamId(stream), text.as_bytes(), &mut bytes).unwrap();
        self.channel.write_all(&bytes).unwrap();
    }

    /// Reads the screen for `wait`, and says whether `needle` showed.
    fn shows(&mut self, needle: &str, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        loop {
            if String::from_utf8_lossy(&self.screen).contains(needle) {
                return true;
            }
            let Ok(frame) = self.frames.recv_timeout(until.saturating_duration_since(Instant::now())) else {
                return false;
            };
            self.take(frame);
        }
    }

    /// Reads the screen for `wait`, and says whether the process of `stream` exited.
    fn exits(&mut self, stream: u32, wait: Duration) -> bool {
        let until = Instant::now() + wait;
        loop {
            if self.exited.contains(&stream) {
                return true;
            }
            let Ok(frame) = self.frames.recv_timeout(until.saturating_duration_since(Instant::now())) else {
                return false;
            };
            self.take(frame);
        }
    }

    /// The screen so far as text, its escape sequences left out.
    fn text(&self) -> String {
        let raw = String::from_utf8_lossy(&self.screen);
        let mut out = String::new();
        let mut chars = raw.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\u{1b}' {
                if chars.peek() == Some(&'[') {
                    chars.next();
                    for c in chars.by_ref() {
                        if c.is_ascii_alphabetic() || c == '~' {
                            break;
                        }
                    }
                } else if chars.peek() == Some(&']') {
                    for c in chars.by_ref() {
                        if c == '\u{7}' {
                            break;
                        }
                    }
                } else {
                    chars.next();
                }
            } else if c != '\r' {
                out.push(c);
            }
        }
        out
    }
}

/// What a browser saw for one request.
#[derive(Debug, PartialEq)]
enum Seen {
    /// An HTTP answer: its status line and its words.
    Answer(String, String),
    /// The connection was taken, and closed with no answer: "the server unexpectedly dropped the connection".
    Dropped,
    /// Nothing listens there.
    Refused,
    /// Taken, and nothing said within the wait.
    Silent,
}

/// One request as Safari makes it for a navigation (`image`: for the page's icon), on a connection of its own.
fn ask(address: SocketAddr, port: u16, target: &str, image: bool) -> Seen {
    let Ok(socket) = TcpStream::connect_timeout(&address, Duration::from_secs(2)) else {
        return Seen::Refused;
    };
    send(socket, port, target, image)
}

fn send(mut socket: TcpStream, port: u16, target: &str, image: bool) -> Seen {
    let (dest, mode, accept) = if image {
        ("image", "no-cors", "image/webp,image/png,image/svg+xml,image/*;q=0.8,video/*;q=0.8,*/*;q=0.5")
    } else {
        ("document", "navigate", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
    };
    let _ = socket.set_read_timeout(Some(Duration::from_secs(25)));
    let request = format!(
        "GET {target} HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Dest: {dest}\r\nUpgrade-Insecure-Requests: 1\r\n\
         User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15\r\n\
         Accept: {accept}\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: {mode}\r\nAccept-Language: en-GB,en;q=0.9\r\n\
         Priority: u=0, i\r\nAccept-Encoding: gzip, deflate\r\nConnection: keep-alive\r\n\r\n"
    );
    if socket.write_all(request.as_bytes()).is_err() {
        return Seen::Dropped;
    }
    let mut got = Vec::new();
    let mut buffer = [0; 4096];
    let silent = loop {
        match socket.read(&mut buffer) {
            Ok(0) => break false,
            Ok(n) => got.extend_from_slice(&buffer[..n]),
            Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => break true,
            Err(_) => break false,
        }
    };
    if got.is_empty() {
        return if silent { Seen::Silent } else { Seen::Dropped };
    }
    let text = String::from_utf8_lossy(&got).into_owned();
    let status = text.lines().next().unwrap_or_default().to_owned();
    let words = text.split("<p>").nth(1).map(|w| w.trim_end().trim_end_matches("</p>").to_owned()).unwrap_or_default();
    Seen::Answer(status, words)
}

/// Safari's answer to the maker's redirect to `http://localhost:<port><target>`: `localhost` is `[::1]` and
/// `127.0.0.1` here, both tried at once; the first connected takes the request, the other is let go unused, and the
/// icon follows on a connection of its own.
fn safari(port: u16, target: &str) -> (Seen, Seen) {
    let six = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
    let four = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let (a, b) = (
        std::thread::spawn(move || TcpStream::connect_timeout(&six, Duration::from_secs(2))),
        std::thread::spawn(move || TcpStream::connect_timeout(&four, Duration::from_secs(2))),
    );
    let (six, four) = (a.join().unwrap(), b.join().unwrap());
    let page = match (six, four) {
        (Ok(first), other) => {
            drop(other);
            send(first, port, target, false)
        }
        (Err(_), Ok(first)) => send(first, port, target, false),
        (Err(_), Err(_)) => Seen::Refused,
    };
    let icon = ask(SocketAddr::from((Ipv6Addr::LOCALHOST, port)), port, "/favicon.ico", true);
    (page, icon)
}

/// The value of `name` in the page's address.
fn parameter(address: &str, name: &str) -> Option<String> {
    url::Url::parse(address).ok()?.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

/// The page's address with its one-time values left out, for the record.
fn shape(address: &str) -> String {
    let Ok(mut page) = url::Url::parse(address) else { return "<not an address>".into() };
    let pairs: Vec<(String, String)> = page
        .query_pairs()
        .map(|(k, v)| {
            let v =
                if matches!(&*k, "code_challenge" | "state") { format!("<{} characters>", v.len()) } else { v.into() };
            (k.into_owned(), v)
        })
        .collect();
    page.query_pairs_mut().clear().extend_pairs(pairs);
    page.to_string()
}

/// Removes what the proof made, whatever happened.
struct Leave {
    manager: Arc<Manager>,
    sandbox: Option<Uuid>,
    volumes: Vec<String>,
}

impl Drop for Leave {
    fn drop(&mut self) {
        if let Some(id) = self.sandbox.take() {
            let _ = self.manager.end(id);
            if self.manager.get(id).is_some_and(|r| r.state == SandboxState::AwaitingSettle) {
                let _ = self.manager.settle(id, false);
            }
        }
        for volume in &self.volumes {
            let _ = std::process::Command::new("docker").args(["volume", "rm", "-f", "--", volume]).output();
        }
    }
}

#[test]
#[ignore = "needs Docker, debian:bookworm, the internet and a throwaway prefix: see signin_live.rs"]
fn signs_in_through_a_sandboxs_own_carry_against_docker() {
    let prefix = std::env::var("A52RT_SANDBOX_PREFIX").unwrap_or_default();
    assert!(prefix.starts_with("a52dev-"), "set A52RT_SANDBOX_PREFIX to a throwaway prefix");
    assert!(std::env::var_os("ALIGN52_DATA").is_none() && std::env::var_os("ALIGN52_SOCKET").is_none());
    // The whole proof ends by itself.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(1500));
        eprintln!("signin_live: out of time");
        std::process::exit(3);
    });
    let agent = match std::env::var("A52RT_AGENT") {
        Ok(agent) if agent.is_empty() => None,
        Ok(agent) => Some(agent),
        Err(_) => Some("claude".to_owned()),
    };
    let scratch = tempfile::tempdir().unwrap();
    let repo = scratch.path().join("project");
    std::fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("README.md"), "A project.\n").unwrap();
    git(&["add", "README.md"]);
    git(&["-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "First"]);

    let binaries = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
    let bundled = binaries.join(format!("align52-{}", env!("TAURI_ENV_TARGET_TRIPLE")));
    // The Linux core of this checkout (`scripts/build-linux-core.sh <folder>`), or the bundled one.
    let artifacts = std::env::var_os("A52RT_ARTIFACTS").map_or_else(|| binaries.join("remote-linux"), PathBuf::from);
    let manifest: Value = serde_json::from_slice(&std::fs::read(artifacts.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap().to_owned();

    // The sandbox, as `host.sandbox_start` and `host.sandbox_prepare` make it.
    let manager = Arc::new(Manager::new(scratch.path().join("data"), bundled.clone()).unwrap());
    manager.share_agents(true);
    let keep_agent = std::env::var("A52RT_KEEP_AGENT").as_deref() == Ok("1");
    let mut leave = Leave {
        manager: manager.clone(),
        sandbox: None,
        volumes: [(!keep_agent).then(|| format!("{prefix}agent-claude")), Some(format!("{prefix}signin-claude"))]
            .into_iter()
            .flatten()
            .collect(),
    };
    let started = Instant::now();
    let record = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "Proof".into(),
            repo: repo.clone(),
            image: "debian:bookworm".into(),
            network: SandboxNetwork::Providers,
            runtime: Some(Runtime::Docker),
            agent: agent.clone(),
            artifacts_dir: Some(artifacts.clone()),
            expected_build: build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    leave.sandbox = Some(record.id);
    eprintln!("signin_live: sandbox {} started in {:?}", record.container, started.elapsed());
    if agent.is_some() {
        let started = Instant::now();
        manager.prepare_agent(record.id).map_err(|e| e.detail).unwrap();
        eprintln!("signin_live: shared install ready in {:?}", started.elapsed());
    }
    let hops = vec![Hop::Docker { container: record.container.clone(), runtime: record.runtime }];

    // The connection, as `Manager::session` makes it.
    let laptop = scratch.path().join("laptop");
    let core = Core::prepare(laptop.clone(), &bundled, build.clone()).unwrap();
    let life = Arc::new(rollout::Lifetime::default());
    let connected = rollout::Start {
        dir: &artifacts,
        data: &laptop,
        build: &build,
        hops: &hops,
        helper: &bundled,
        ssh_config: None,
    }
    .run(life.clone(), |_, _, _, _| {}, |_, _| None)
    .unwrap();
    let mux = connected.mux;
    let mut input = connected.input;
    let (pages, opened) = mpsc::channel::<(Uuid, String)>();
    let reader = mux.clone();
    let pump = std::thread::spawn(move || {
        while let Ok(Some(frame)) = wire::Frame::read(&mut input) {
            let accepted = reader.accept(frame, |message| match message {
                wire::Message::OpenPage { id, terminal, address, .. } => {
                    let _ = pages.send((terminal, address));
                    reader.page_taken(id)
                }
                _ => Err(io::Error::other("not in this proof")),
            });
            if accepted.is_err() {
                break;
            }
        }
        reader.stop();
    });
    let (channel, first, welcome) = device(&core, record.id, mux.open(None).unwrap(), Role::Host).unwrap();
    let mut remote = Remote::new(channel, first);
    assert_eq!(welcome.build, build);
    if welcome.calls.iter().any(|c| c == "remote.bind") {
        remote.call("remote.bind", json!({"link": arg(&mux.machine, "link").unwrap()})).unwrap();
    }
    remote.call("put", json!({"c":"prefs","id":"agent_full_permissions","patch":true})).unwrap();
    let project = remote.call("project.add", json!({"id":ProjectId::mint(),"folder":"/work"})).unwrap();
    remote.call("put", json!({"c":"projects","id":project,"patch":{"isolate":"never"}})).unwrap();

    // A shell in the sandbox, and the agent's own sign-in typed there.
    let terminal = TerminalId::mint();
    let opened_terminal = remote
        .call(
            "terminal.open",
            json!({"id":terminal,"cols":120,"rows":40,"credit":4_000_000,"start":{"project":project}}),
        )
        .unwrap();
    let stream = opened_terminal["s"].as_u64().unwrap() as u32;
    assert!(remote.shows("/work", Duration::from_secs(20)), "{}", remote.text());
    // `claude auth login`, or as the person did it: `claude`, through its first screens (each one's first choice: the
    // look, the sign-in with a Claude account, this folder trusted), then `/login`.
    let interactive = std::env::var("A52RT_LOGIN").as_deref() == Ok("interactive");
    let page = if interactive {
        remote.type_in(stream, "claude\r");
        let (mut asked, mut login) = (None, false);
        for _ in 0..20 {
            if let Ok(page) = opened.recv_timeout(Duration::from_secs(3)) {
                asked = Some(page);
                break;
            }
            remote.shows("\u{0}", Duration::from_millis(10));
            // At its prompt, which says it is not signed in: the sign-in is asked for as the person asked for it, and
            // each screen after it gets its first choice.
            let at_prompt = !login && remote.text().contains("/login");
            remote.type_in(stream, if at_prompt { "/login\r" } else { "\r" });
            login |= at_prompt;
        }
        asked.ok_or(())
    } else {
        remote.type_in(stream, "claude --version; claude auth login\r");
        opened.recv_timeout(Duration::from_secs(120)).map_err(drop)
    };
    let (asker, address) = page.unwrap_or_else(|()| {
        remote.shows("\u{0}", Duration::from_secs(1));
        panic!("no page was asked for:\n{}", remote.text())
    });
    eprintln!("signin_live: the terminal asked for {}", shape(&address));
    assert_eq!(json!(asker), json!(terminal));
    let port = answer::return_port(&address).expect("the page names a return port");
    let known = answer::sign_in_of(&address).map(|s| s.agent);
    eprintln!("signin_live: return port {port}, known sign-in: {known:?}");

    // The person's "Open" (`pages::press`, `Manager::page_opened`): its port reserved, the page opened, the carry.
    let sandbox = pages::Sandbox { network: record.network, agent: record.agent.clone(), started_here: true };
    let decided = pages::sandbox_page(&address, &sandbox);
    eprintln!("signin_live: the page in this sandbox: {decided:?}");
    let withheld = !matches!(decided, pages::SandboxPage::SignIn(_));
    let reservation = answer::reserve(port, record.id, asker).unwrap();
    let answers = answer::Answers::default();
    let carried = answers
        .opener(mux.clone(), record.id, asker)
        .reserved(Some(reservation))
        .sealed(answer::Sealed::of(&address))
        .opened(&hops, withheld, &address, |_| {});
    eprintln!("signin_live: carry {carried:?}");

    // The maker sends the browser back with a made-up code and the page's own state.
    let state = parameter(&address, "state").unwrap();
    let target = format!("/callback?code=madeUpCodeNotAnyMakersCode0123456789&state={state}");
    let (page, icon) = safari(port, &target);
    eprintln!("signin_live: the browser's page: {page:?}");
    eprintln!("signin_live: the browser's icon: {icon:?}");
    if !matches!(&page, Seen::Answer(status, _) if status.starts_with("HTTP/1.1 200")) {
        // What the sandbox's core says of the port now (the sign-in there may have ended meanwhile).
        let dialled = mux.open(std::num::NonZeroU16::new(port)).map(drop);
        eprintln!("signin_live: the port dialled again through the connection: {dialled:?}");
    }
    remote.shows("\u{0}", Duration::from_secs(5));
    let said = remote.text();
    let tail: Vec<&str> = said.lines().filter(|l| !l.trim().is_empty()).collect();
    eprintln!("signin_live: the terminal, last lines:\n{}", tail[tail.len().saturating_sub(12)..].join("\n"));

    remote.type_in(stream, "\u{3}");
    drop(answers);
    life.cancel();
    mux.stop();
    let _ = pump.join();
    // The agent's work beside what Align52 wrote there: a line under its block in `CLAUDE.md`, and a file.
    let wrote = std::process::Command::new("docker")
        .args([
            "exec",
            &record.container,
            "sh",
            "-c",
            "printf 'The agent note.\\n' >> /work/CLAUDE.md; echo made > /work/made.txt",
        ])
        .status()
        .unwrap();
    assert!(wrote.success());
    // "End sandbox": the review lists, counts and keeps the agent's work alone.
    let ended = manager.end(record.id).unwrap().expect("the agent's work waits for review");
    let review = manager.diff(record.id, None).unwrap();
    let listed: Vec<String> = review.files.iter().map(|f| f.path.clone()).collect();
    eprintln!("signin_live: after the end, the review lists {listed:?}, counted {} files", ended.files);
    eprintln!("signin_live: its diff:\n{}", review.diff);
    let count = (ended.files, review.sandbox.files);
    let kept = manager.settle(record.id, true).map(|s| s.outcome).unwrap_or_else(|e| e.message);
    let show = |what: &str| {
        let out = std::process::Command::new("git").arg("-C").arg(&repo).args(["show", what]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    let tree = show("main^{tree}");
    let claude_md = show("main:CLAUDE.md");
    eprintln!("signin_live: kept: {kept}; main holds:\n{tree}");
    drop(leave);
    assert!(
        matches!(&page, Seen::Answer(status, _) if status.starts_with("HTTP/1.1 200")),
        "the browser's answer: {page:?}"
    );
    // The answer reached Claude Code there: it sent the made-up code to its maker, which refused it.
    assert!(said.contains("Couldn't log in") || said.contains("OAuth error") || said.contains("400"), "{said}");
    assert_eq!(listed, ["CLAUDE.md", "made.txt"], "Align52's own files are no change of the sandbox's");
    assert!(review.diff.contains("+The agent note.") && !review.diff.contains("align52"), "{}", review.diff);
    assert_eq!(count, (2, 2));
    assert_eq!(kept, "kept");
    assert_eq!(claude_md, "The agent note.\n");
    assert!(!tree.contains("AGENTS.md") && !tree.contains(".gitignore") && !tree.contains(".claude"), "{tree}");
}

/// The agent's own sign-in command as the New session menu runs it in a sandbox, with no project
/// (`ui/src/workspace/agent-signin.ts` `signInArgv`, which `agent-signin.test.ts` holds to these words).
const SIGN_IN: &str = r#"cd "$HOME" || exit 1; printf '$ %s\n' 'claude auth login'; PATH="$PATH:$HOME/.local/bin:$HOME/.opencode/bin"; export PATH; exec claude auth login"#;

/// What the runtime lists under `prefix` of one kind (`ps -a`, `volume ls`, `network ls`).
fn listed(kind: &[&str], prefix: &str) -> Vec<String> {
    let name = if kind[0] == "ps" { "{{.Names}}" } else { "{{.Name}}" };
    let out = std::process::Command::new("docker")
        .args(kind)
        .args(["--filter", &format!("name={prefix}"), "--format", name])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).lines().map(str::to_owned).filter(|n| n.starts_with(prefix)).collect()
}

/// The host and core side of the sign-in in the New session menu (`ui/src/workspace/sandbox-signin-menu.ts`), in a
/// real sandbox, with made-up answers only. The menu's key: a sandbox for the project (`host.sandbox_start`), whose
/// start makes the agent's kept place, its agent filled (`host.sandbox_prepare`), a connection to it that leaves the
/// window where it is (`host.environment_connect` in the background), and the agent asked by its own status command
/// whether it is signed in (`agents.detect`): it is not. Then its own sign-in command in a terminal of the sandbox's
/// core with no project; its page asked for, decided as the menu's sign-in (`pages::sandbox_page`), opened by the
/// menu's key and its answer carried in; a made-up answer, which the maker refuses, so the command ends and the agent
/// still says it is not signed in. Try again: a second sign-in in the same sandbox, whose own wait takes a made-up code
/// typed into it (Paste code, whose code page as printed the host takes as the agent's own), and refuses it. Try again
/// once more, its page opened and waiting, and the window leaves (or Cancel): the host ends it as Cancel does, and the
/// sign-in, its carry, the sandbox, its copy and the kept place the start made are gone; nothing with the prefix is left.
///
/// ```text
/// unset ALIGN52_DATA ALIGN52_SOCKET
/// A52RT_SANDBOX_PREFIX=a52dev-sign- TMPDIR=<a throwaway folder> \
///   cargo test --locked -- --ignored --nocapture signs_in_from_the_new_session_menu_against_docker
/// ```
#[test]
#[ignore = "needs Docker, debian:bookworm, the internet and a throwaway prefix: see signin_live.rs"]
fn signs_in_from_the_new_session_menu_against_docker() {
    let prefix = std::env::var("A52RT_SANDBOX_PREFIX").unwrap_or_default();
    assert!(prefix.starts_with("a52dev-"), "set A52RT_SANDBOX_PREFIX to a throwaway prefix");
    assert!(std::env::var_os("ALIGN52_DATA").is_none() && std::env::var_os("ALIGN52_SOCKET").is_none());
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(1500));
        eprintln!("signin_menu_live: out of time");
        std::process::exit(3);
    });
    let place = format!("{prefix}signin-claude");
    // Nothing of an earlier run of this prefix: the start makes the place anew.
    let _ = std::process::Command::new("docker").args(["volume", "rm", "-f", "--", &place]).output();
    let scratch = tempfile::tempdir().unwrap();
    let repo = scratch.path().join("project");
    std::fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    git(&["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("README.md"), "A project.\n").unwrap();
    git(&["add", "README.md"]);
    git(&["-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "First"]);

    let binaries = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
    let bundled = binaries.join(format!("align52-{}", env!("TAURI_ENV_TARGET_TRIPLE")));
    let artifacts = std::env::var_os("A52RT_ARTIFACTS").map_or_else(|| binaries.join("remote-linux"), PathBuf::from);
    let manifest: Value = serde_json::from_slice(&std::fs::read(artifacts.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap().to_owned();

    // The menu's key: the sandbox, as `host.sandbox_start` and `host.sandbox_prepare` make it.
    let manager = Arc::new(Manager::new(scratch.path().join("data"), bundled.clone()).unwrap());
    manager.share_agents(true);
    let keep_agent = std::env::var("A52RT_KEEP_AGENT").as_deref() == Ok("1");
    let mut leave = Leave {
        manager: manager.clone(),
        sandbox: None,
        volumes: [(!keep_agent).then(|| format!("{prefix}agent-claude")), Some(place.clone())]
            .into_iter()
            .flatten()
            .collect(),
    };
    let record = manager
        .create(CreateRequest {
            project_id: ProjectId::mint(),
            project_name: "Proof".into(),
            repo: repo.clone(),
            image: "debian:bookworm".into(),
            network: SandboxNetwork::Providers,
            runtime: Some(Runtime::Docker),
            agent: Some("claude".into()),
            artifacts_dir: Some(artifacts.clone()),
            expected_build: build.clone(),
            proxy_options: ProxyStartOptions::default(),
        })
        .unwrap();
    leave.sandbox = Some(record.id);
    // `host.sandbox_start`'s `signin_kept`: this start made the place, so Cancel takes it away again.
    let made = manager.signin_made(record.id, "claude");
    assert!(made, "the start makes the kept place");
    // `host.sandbox_start` with `signin`: the window whose menu signs in is noted with the sandbox, so that the host ends
    // it if that window leaves before its session starts (`sandbox.rs` `page_left`, the app's start-up sweep).
    let data = scratch.path().join("data");
    crate::sandbox::record_signin(
        &data,
        record.id,
        crate::sandbox::SignInOwner { page: "workspace".into(), agent: "claude".into(), made },
    );
    assert_eq!(listed(&["volume", "ls"], &place), [place.as_str()]);
    manager.prepare_agent(record.id).map_err(|e| e.detail).unwrap();
    eprintln!("signin_menu_live: sandbox {} started and filled", record.container);
    let hops = vec![Hop::Docker { container: record.container.clone(), runtime: record.runtime }];

    // The connection in the background, as `Manager::session` makes it: the menu's window stays where it is.
    let laptop = scratch.path().join("laptop");
    let core = Core::prepare(laptop.clone(), &bundled, build.clone()).unwrap();
    let life = Arc::new(rollout::Lifetime::default());
    let connected = rollout::Start {
        dir: &artifacts,
        data: &laptop,
        build: &build,
        hops: &hops,
        helper: &bundled,
        ssh_config: None,
    }
    .run(life.clone(), |_, _, _, _| {}, |_, _| None)
    .unwrap();
    let mux = connected.mux;
    let mut input = connected.input;
    let (pages, opened) = mpsc::channel::<(Uuid, String)>();
    let reader = mux.clone();
    let pump = std::thread::spawn(move || {
        while let Ok(Some(frame)) = wire::Frame::read(&mut input) {
            let accepted = reader.accept(frame, |message| match message {
                wire::Message::OpenPage { id, terminal, address, .. } => {
                    let _ = pages.send((terminal, address));
                    reader.page_taken(id)
                }
                _ => Err(io::Error::other("not in this proof")),
            });
            if accepted.is_err() {
                break;
            }
        }
        reader.stop();
    });
    let (channel, first, welcome) = device(&core, record.id, mux.open(None).unwrap(), Role::Host).unwrap();
    let mut remote = Remote::new(channel, first);
    assert_eq!(welcome.build, build);
    if welcome.calls.iter().any(|c| c == "remote.bind") {
        remote.call("remote.bind", json!({"link": arg(&mux.machine, "link").unwrap()})).unwrap();
    }
    let signed_in = |remote: &mut Remote| {
        let said = remote.call("agents.detect", json!({"agents":["claude"],"unchecked":false})).unwrap();
        said["agents"].as_array().unwrap().iter().find(|a| a["id"] == "claude").unwrap()["signed_in"].clone()
    };
    // The agent's own word in the sandbox, before any sign-in: not signed in.
    assert_eq!(signed_in(&mut remote), json!(false));

    let sandbox = pages::Sandbox { network: record.network, agent: record.agent.clone(), started_here: true };
    let answers = answer::Answers::default();
    // One sign-in: its command in a terminal with no project, and the page it asks for.
    let sign_in = |remote: &mut Remote| {
        let terminal = TerminalId::mint();
        let opened_terminal = remote
            .call(
                "terminal.open",
                json!({"id":terminal,"cols":100,"rows":30,"credit":4_000_000,
                    "start":{"argv":["sh","-c",SIGN_IN],"title":"Sign in to Claude Code"}}),
            )
            .unwrap();
        let stream = opened_terminal["s"].as_u64().unwrap() as u32;
        let (asker, address) = opened.recv_timeout(Duration::from_secs(120)).unwrap_or_else(|_| {
            remote.shows("\u{0}", Duration::from_secs(1));
            panic!("no page was asked for:\n{}", remote.text())
        });
        assert_eq!(json!(asker), json!(terminal));
        // `environment_page` asks with `signin`: the menu shows what the person allows and the key that opens it.
        assert!(matches!(pages::sandbox_page(&address, &sandbox), pages::SandboxPage::SignIn("Claude Code")));
        eprintln!("signin_menu_live: the sign-in asked for {}", shape(&address));
        (terminal, stream, asker, address)
    };
    // The menu's “Open claude.ai in browser” (`host.environment_page_open`): the port reserved, the answer carried.
    let open = |asker: Uuid, address: &str| {
        let port = answer::return_port(address).expect("the page names a return port");
        let reservation = answer::reserve(port, record.id, asker).unwrap();
        let carried = answers
            .opener(mux.clone(), record.id, asker)
            .reserved(Some(reservation))
            .sealed(answer::Sealed::of(address))
            .opened(&hops, false, address, |_| {});
        assert_eq!(carried, answer::Answer::Carried(port));
        port
    };

    // The first sign-in: opened, and the browser comes back with a made-up code the maker refuses.
    let (first_terminal, first_stream, asker, address) = sign_in(&mut remote);
    let port = open(asker, &address);
    let state = parameter(&address, "state").unwrap();
    let (page, _) = safari(port, &format!("/callback?code=madeUpCodeNotAnyMakersCode0123456789&state={state}"));
    assert!(matches!(&page, Seen::Answer(status, _) if status.starts_with("HTTP/1.1 200")), "{page:?}");
    // Its command ends without a sign-in: the agent still says it is not signed in ("Claude Code did not sign in").
    assert!(remote.exits(first_stream, Duration::from_secs(60)), "{}", remote.text());
    answers.ended(vec![first_terminal.uuid()]);
    assert!(remote.text().contains("Couldn't log in"), "{}", remote.text());
    assert_eq!(signed_in(&mut remote), json!(false));

    // Try again, in the same sandbox: a new sign-in, whose own wait takes a code typed into it (Paste code).
    let (second_terminal, second_stream, _, _) = sign_in(&mut remote);
    assert!(remote.shows("Paste code here", Duration::from_secs(20)), "{}", remote.text());
    // "Paste code" opens the code page this waiting sign-in printed, which the host takes only as the agent's own.
    let printed = remote.text();
    let at = printed.rfind("https://claude.ai/oauth/authorize?z-").expect("the sign-in prints its code page");
    let page: String = printed[at..].chars().take_while(|c| !c.is_whitespace()).collect();
    eprintln!("signin_menu_live: its code page has {} characters", page.len());
    assert_eq!(answer::code_page_of(&page).map(|c| c.id), Some("claude"), "the code page as printed");
    remote.type_in(second_stream, "madeUpPastedCodeNotAnyMakers0123#madeUpState0123\r");
    assert!(remote.exits(second_stream, Duration::from_secs(60)), "{}", remote.text());
    assert!(remote.text().contains("That code wasn't accepted"), "{}", remote.text());
    answers.ended(vec![second_terminal.uuid()]);
    assert_eq!(signed_in(&mut remote), json!(false));

    // Try again once more: its page opened, and the carry waits for the browser. Then Cancel sign-in.
    let (third_terminal, _, asker, address) = sign_in(&mut remote);
    let port = open(asker, &address);
    assert_eq!(answers.carrying(), [port]);
    remote.call("terminal.stop", json!({"id": third_terminal})).unwrap();
    answers.ended(vec![third_terminal.uuid()]);
    assert!(answers.carrying().is_empty(), "the carry ends with the sign-in");
    drop(answers);
    life.cancel();
    mux.stop();
    let _ = pump.join();
    // The window leaves (reloaded or closed) with the sign-in unfinished, or Cancel: the host ends the sandbox as Cancel
    // does (`host.sandbox_signin_leave`, `page_left`, start-up sweep), and the kept place this start made goes.
    let left = crate::sandbox::take_signins(&data, Some("workspace"));
    assert_eq!(left.len(), 1);
    assert!(crate::sandbox::take_signins(&data, None).is_empty(), "taken once");
    for (id, owner) in &left {
        crate::sandbox::leave_signin(&manager, *id, owner);
    }
    leave.sandbox = None;

    // Nothing is left: no container, network or kept place with the prefix, no record of the sandbox, no copy or
    // branch of the project, and no listener on the ports carried.
    let containers = listed(&["ps", "-a"], &prefix);
    let networks = listed(&["network", "ls"], &prefix);
    let places = listed(&["volume", "ls"], &place);
    let records = manager.list(None).unwrap();
    let branches = git(&["branch", "--list", "align52/*"]);
    let worktrees = git(&["worktree", "list"]);
    let free = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok();
    eprintln!("signin_menu_live: left: containers {containers:?}, networks {networks:?}, places {places:?}, records {}, branches {branches:?}, worktrees {worktrees:?}, port {port} free {free}", records.len());
    drop(leave);
    assert!(
        containers.is_empty() && networks.is_empty() && places.is_empty(),
        "{containers:?} {networks:?} {places:?}"
    );
    assert!(records.is_empty() && manager.get(record.id).is_none());
    assert!(branches.trim().is_empty() && worktrees.lines().count() == 1, "{branches} {worktrees}");
    assert!(free);
}
