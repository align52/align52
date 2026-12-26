//! The roles (design §4) through the real binary: `event`, `hook`, the
//! shim and the fixture agent, each run as a process with a terminal's
//! session token, as an agent's hook or a person's shell runs them.
//!
//! The shims run without a terminal process: the core's fixture token names
//! a shell terminal that has only its record, the shim takes the test's pipes
//! for a terminal (`ALIGN52_FIXTURE_TTY`), and the fixture launcher plays the
//! terminal a follow-up is typed into.

mod common;

use align52_core::client::{self, Client};
use align52_core::roles::{self, shim};
use align52_proto::call::{self, Call, Code};
use align52_proto::{
    Adopt, Auth, Capture, Control, Event as Said, Frame, Hello, Mode, Reason, Ref, Role, Secret,
    Session, SessionEvent, SessionId, SessionState, ShimHold, Status, TerminalKind, ThoughtId,
    VERSION, Versions,
};
#[cfg(unix)]
use align52_proto::{OpenTerminal, StartTerminal, TerminalId, TerminalState};
use common::*;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

/// The fixture shell's token.
const SHELL: Secret = Secret([7; 32]);

fn hex(token: &Secret) -> String {
    serde_json::to_value(token)
        .unwrap()
        .as_str()
        .unwrap()
        .into()
}

/// The binary run as a role with the token of a terminal of `data`'s core,
/// and nothing else of Align52's in its environment.
fn role(data: &Path, token: &Secret, args: &[&str]) -> Command {
    in_terminal(Path::new(EXE), data, token, args)
}

/// `program` run in a terminal of `data`'s core whose token is `token`.
fn in_terminal(program: &Path, data: &Path, token: &Secret, args: &[&str]) -> Command {
    let mut c = bare(program, args);
    c.env(roles::SOCKET, data.join("core.sock"));
    c.env(roles::TOKEN, hex(token));
    c
}

/// `program` with no Align52 environment at all, as outside its terminals.
fn bare(program: &Path, args: &[&str]) -> Command {
    let mut c = Command::new(program);
    c.args(args);
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("ALIGN52_") {
            c.env_remove(name);
        }
    }
    c
}

fn run(mut c: Command, stdin: &str) -> Output {
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = c.spawn().unwrap();
    let written = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    // A role that refuses its arguments may exit before it reads.
    if let Err(e) = written {
        assert_eq!(e.kind(), std::io::ErrorKind::BrokenPipe, "{e}");
    }
    child.wait_with_output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// The token of the session the fixture launcher started.
fn token(s: &mut Scene, session: SessionId) -> Secret {
    let log = s.log();
    let launch = log.launched.iter().find(|l| l.session == session).unwrap();
    launch.token.clone()
}

/// A thought launched after its hold; its session is still starting.
fn started(s: &mut Scene, text: &str) -> (ThoughtId, SessionId, Secret) {
    let t = s.capture(text);
    s.tick(HOLD_MS);
    let session = s.w.model.thought(t).session_id.unwrap();
    let token = token(s, session);
    (t, session, token)
}

/// Whether `ready` holds within ten seconds, asking again every few
/// milliseconds: for what the core does without changing a record.
fn soon(mut ready: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if ready() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    false
}

/// A file written in the clock tick in which a turn begins cannot be told from
/// one the turn wrote, so it counts. Wait by the file system's own clock until
/// that tick (16 ms on Windows) has surely passed.
fn before_the_turn(file: &Path, data: &Path) {
    let stamp = |path: &Path| path.metadata().unwrap().modified().unwrap();
    let written = stamp(file);
    let probe = data.join("clock-probe");
    assert!(
        soon(|| {
            std::fs::write(&probe, "tick").unwrap();
            stamp(&probe)
                .duration_since(written)
                .is_ok_and(|passed| passed > Duration::from_millis(32))
        }),
        "the file system's clock stands still"
    );
}

// event

#[cfg(unix)]
#[test]
fn a_terminal_can_report_to_the_running_core_with_a_read_only_startup_gate() {
    use std::os::unix::fs::PermissionsExt;
    let mut s = Scene::new("read-only-gate");
    let (_, _, token) = started(&mut s, "Read the project");
    let gate = s.data.0.join("start.lock");
    let prior = std::fs::metadata(&gate).unwrap().permissions();
    std::fs::set_permissions(&gate, std::fs::Permissions::from_mode(0o400)).unwrap();
    let result = run(role(&s.data.0, &token, &["event", "ready"]), "");
    std::fs::set_permissions(gate, prior).unwrap();
    assert!(result.status.success(), "{}", text(&result.stderr));
}

#[test]
fn event_reports_to_the_session_of_its_terminal() {
    let mut s = Scene::new("re");
    let (t, session, token) = started(&mut s, "fix the login");
    let data = s.data.0.clone();
    let event = |args: &[&str]| {
        let out = run(role(&data, &token, &[&["event"], args].concat()), "");
        assert!(out.status.success(), "{args:?}: {}", text(&out.stderr));
    };
    event(&["ready"]);
    s.w.until("ready", |m| m.session(session).state == SessionState::Idle);
    event(&["turn_started", "--id", "turn-1"]);
    s.w.until("the turn", |m| {
        m.session(session).state == SessionState::Working
    });
    assert_eq!(s.w.model.session(session).thought_id, Some(t));
    event(&["activity", "Editing", "src/login.ts"]);
    s.w.until("the activity", |m| {
        m.session(session).activity == [align52_core::state::TURN_STARTED, "Editing src/login.ts"]
    });
    event(&["turn_finished", "Fixed.\nThe login works again."]);
    s.w.until("the result", |m| m.status(t) == Status::Done);
    assert_eq!(s.w.model.results_of(t)[0].summary, "Fixed.");
    // The same id again is the same event; an exit only a shim reports.
    event(&["turn_started", "--id", "turn-1"]);
    event(&["exited", "3"]);
    s.w.sync();
    assert_eq!(s.w.model.session(session).state, SessionState::Idle);
    assert_eq!(s.w.model.session(session).turn, 1);
    // Wrong arguments are said before anything is sent.
    for args in [
        &["no_such_kind"][..],
        &["ready", "text"],
        &["turn_started", "--turn", "x"],
    ] {
        let out = run(role(&data, &token, &[&["event"], args].concat()), "");
        assert_eq!(out.status.code(), Some(roles::USAGE.into()), "{args:?}");
    }
}

#[test]
fn a_hook_reports_events_and_returns_at_once() {
    let mut s = Scene::new("rh");
    let (_, session, mut agent) = s.launch("tidy up");
    let token = token(&mut s, session);
    let data = s.data.0.clone();
    let hook = || role(&data, &token, &["hook", "fixture"]);
    let activity = r#"{"id": "a1", "kind": "activity", "text": "Reading notes.md"}"#;
    assert!(run(hook(), activity).status.success());
    s.w.until("the activity", |m| {
        m.session(session)
            .activity
            .last()
            .is_some_and(|l| l == "Reading notes.md")
    });

    let question = serde_json::json!({
        "id": "tool-7",
        "kind": "question",
        "question": { "request": "tool-7", "prompt": "Which?" }
    })
    .to_string();
    let out = run(hook(), &question);
    assert_eq!((out.status.code(), text(&out.stdout)), (Some(0), "".into()));
    let q = s.shown();
    assert_eq!(s.w.model.question(q).prompt, "Which?");
    let continued = r#"{"id": "c1", "kind": "continued"}"#;
    assert!(run(hook(), continued).status.success());
    s.w.until("answered in its terminal", |m| {
        m.question(q).answered.is_some()
    });
    agent.sync();
}

#[test]
fn a_malformed_hook_payload_exits_cleanly_and_sends_nothing() {
    let mut s = Scene::new("rm");
    let (t, session, mut agent) = s.launch("tidy up");
    let token = token(&mut s, session);
    let before = (
        s.w.model.session(session).clone(),
        s.w.model.thought(t).clone(),
    );
    for payload in [
        "not json",
        r#"{"id": "x", "kind": "no_such_kind"}"#,
        "",
        "[1, 2]",
    ] {
        let out = run(role(&s.data.0, &token, &["hook", "fixture"]), payload);
        assert_eq!(
            out.status.code(),
            Some(roles::MALFORMED.into()),
            "{payload}"
        );
        assert_eq!(text(&out.stderr).lines().count(), 1, "{payload}");
        assert_eq!(text(&out.stdout), "");
    }
    let out = run(role(&s.data.0, &token, &["hook", "no-such-agent"]), "{}");
    assert_eq!(out.status.code(), Some(roles::USAGE.into()));
    s.w.sync();
    assert_eq!(
        (
            s.w.model.session(session).clone(),
            s.w.model.thought(t).clone()
        ),
        before
    );
    agent.say(Said::Activity {
        text: "still here".into(),
    });
}

#[test]
fn a_hook_whose_agent_never_closes_its_pipe_gives_up() {
    let mut s = Scene::new("rp");
    let (_, session, _agent) = s.launch("tidy up");
    let token = token(&mut s, session);
    let mut hook = role(&s.data.0, &token, &["hook", "fixture"]);
    let mut child = hook
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // Held open, as by an agent that never finishes writing.
    let _input = child.stdin.take();
    let started = Instant::now();
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(roles::UNREACHABLE.into()));
    assert!(started.elapsed() < roles::WAIT + Duration::from_secs(5));
}

// Errors

#[test]
fn a_role_without_a_good_token_or_a_core_fails_fast_with_one_line() {
    let mut s = Scene::new("rt");
    let (_, session, _agent) = s.launch("tidy up");
    let data = s.data.0.clone();
    let good = token(&mut s, session);
    let cases: [(Command, u8); 5] = [
        (bare(Path::new(EXE), &["event", "ready"]), roles::OUTSIDE),
        (
            role(&data, &Secret([9; 32]), &["event", "ready"]),
            roles::REFUSED,
        ),
        (
            {
                let mut c = role(&data, &good, &["event", "ready"]);
                c.env(roles::TOKEN, "not a token");
                c
            },
            roles::REFUSED,
        ),
        (
            role(&data.join("nowhere"), &good, &["event", "ready"]),
            roles::UNREACHABLE,
        ),
        (role(&data, &good, &["nonsense"]), roles::USAGE),
    ];
    for (c, code) in cases {
        let started = Instant::now();
        let out = run(c, "");
        assert_eq!(
            out.status.code(),
            Some(code.into()),
            "{}",
            text(&out.stderr)
        );
        assert_eq!(text(&out.stderr).lines().count(), 1);
        if matches!(code, roles::OUTSIDE | roles::REFUSED | roles::UNREACHABLE) {
            assert!(
                text(&out.stderr).contains("Align52 terminal"),
                "{}",
                text(&out.stderr)
            );
        }
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}

// The shim

/// A core whose fixture token is a shell's, with the shims installed, and a
/// "real" fixture agent elsewhere on the PATH: a copy of the binary, since
/// a link to it would be the shim itself.
struct Shell {
    s: Scene,
    shims: PathBuf,
    real: PathBuf,
}

impl Shell {
    fn new(prefix: &str) -> Shell {
        let data = Folder::new(prefix);
        let core = Core::start_with(&data.0, &["--fixture-token", &hex(&SHELL)]);
        let shims = shim::install(&data.0, Path::new(EXE)).unwrap();
        let real = data.0.join("real");
        std::fs::create_dir_all(&real).unwrap();
        if as_batch_files() {
            batch_file(&real, "fixture");
        } else {
            let agent = real
                .join("fixture")
                .with_extension(std::env::consts::EXE_EXTENSION);
            std::fs::copy(EXE, agent).unwrap();
        }
        let s = Scene::on(core, data);
        Shell { s, shims, real }
    }

    /// `fixture ARGS` typed in the shell.
    fn shim(&self, args: &[&str]) -> Command {
        typed_in(&self.s.data.0, &self.shims, &self.real, args)
    }

    fn spawn(&self, args: &[&str]) -> Child {
        let mut c = self.shim(args);
        c.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        c.spawn().unwrap()
    }

    /// The adopted session, once one is alive.
    fn adopted(&mut self) -> Session {
        self.s.w.until("an adopted session", |m| {
            m.sessions
                .values()
                .any(|s| s.adopted && s.state != SessionState::Ended)
        });
        let mut live = self.s.w.model.sessions.values();
        live.find(|s| s.adopted && s.state != SessionState::Ended)
            .unwrap()
            .clone()
    }

    /// The session once it has ended; `None` when it left the live records
    /// with that, having no thought that keeps it.
    fn ended(&mut self, session: SessionId) -> Option<Session> {
        let ended = |m: &Model| {
            m.sessions
                .get(&session)
                .is_none_or(|s| s.state == SessionState::Ended)
        };
        self.s.w.until("the session ends", ended);
        self.s.w.model.sessions.get(&session).cloned()
    }

    /// A follow-up for the session, routed and started once its hold ends.
    fn follow_up(&mut self, session: SessionId, text: &str) -> ThoughtId {
        let f = ThoughtId::mint();
        let capture = Capture {
            session_id: Some(session),
            ..typed(f, text)
        };
        self.s.w.ok::<call::ThoughtCapture>(&capture);
        assert_eq!(self.s.w.model.thought(f).mode, Mode::Nudge);
        self.s.tick(HOLD_MS);
        f
    }
}

/// `fixture ARGS` typed in a shell of `data`'s core, with the shims first
/// on the PATH and the real fixture agent after them.
fn typed_in(data: &Path, shims: &Path, real: &Path, args: &[&str]) -> Command {
    let program = shims
        .join("fixture")
        .with_extension(std::env::consts::EXE_EXTENSION);
    let mut c = in_terminal(&program, data, &SHELL, args);
    c.env("ALIGN52_FIXTURE_TTY", "1");
    c.env("PATH", std::env::join_paths([shims, real]).unwrap());
    c
}

/// The first line the fixture agent prints: `fixture-agent` and what it got.
fn got(out: &Output) -> String {
    text(&out.stdout)
        .lines()
        .next()
        .unwrap_or_default()
        .to_owned()
}

#[test]
fn a_shim_adopts_its_agent_attaches_its_hooks_and_reports_its_exit() {
    let mut sh = Shell::new("rs");
    let out = run(
        sh.shim(&[
            "event:ready",
            "event:turn_started:rename the module",
            "print:busy",
            "exit:4",
        ]),
        "",
    );
    assert_eq!(out.status.code(), Some(4), "{}", text(&out.stderr));
    // The hooks run `align52` from the shim folder, the policy comes before
    // the person's own arguments.
    let line = got(&out);
    let (hook, rest) = line
        .strip_prefix("fixture-agent --hook ")
        .and_then(|rest| rest.split_once(" event:ready "))
        .unwrap_or_else(|| panic!("{line}"));
    let hook = Path::new(hook);
    assert_eq!(hook.file_stem().unwrap(), "align52");
    assert_eq!(
        std::fs::canonicalize(hook.parent().unwrap()).unwrap(),
        std::fs::canonicalize(&sh.shims).unwrap()
    );
    assert_eq!(
        rest,
        "event:turn_started:rename the module print:busy exit:4"
    );
    assert!(text(&out.stdout).contains("\nbusy\n"));
    // Its typed prompt's thought keeps it among the live records.
    let ended = |m: &Model| {
        m.sessions
            .values()
            .any(|s| s.adopted && s.state == SessionState::Ended)
    };
    sh.s.w.until("the adopted session ends", ended);
    let session =
        sh.s.w
            .model
            .sessions
            .values()
            .find(|s| s.adopted)
            .unwrap()
            .clone();
    let shell =
        sh.s.w
            .model
            .terminals
            .values()
            .find(|t| t.kind == TerminalKind::Shell)
            .unwrap();
    assert_eq!(session.terminal_id, Some(shell.id));
    assert_eq!(
        (session.agent.as_str(), session.exit, session.turn),
        ("fixture", Some(4), 1)
    );
    // The prompt typed by hand became a thought, which the exit ended.
    let t =
        sh.s.w
            .model
            .thoughts
            .values()
            .find(|t| t.text == "rename the module")
            .unwrap();
    assert_eq!((t.status, t.reason), (Status::Failed, Some(Reason::Exited)));

    // A policy of the person's own is kept, and no default is added.
    let out = run(sh.shim(&["--no-approve", "print:x"]), "");
    let words: Vec<String> = got(&out).split(' ').map(Into::into).collect();
    assert!(words.contains(&"--no-approve".into()) && !words.contains(&"--approve".into()));
}

/// The same in a real shell the core runs, which has the shims first on its
/// PATH: the agent's name typed there is adopted as a session of that shell.
#[cfg(unix)]
#[test]
fn an_agent_typed_in_a_shell_of_the_core_is_adopted() {
    let data = Folder::new("rq");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::split_paths(&inherited).collect::<Vec<_>>();
    let path = std::env::join_paths([real].into_iter().chain(path)).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];
    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let mut c = s.core.device();
    let open = OpenTerminal {
        id: TerminalId::mint(),
        start: Some(StartTerminal {
            project: None,
            argv: Vec::new(),
            title: None,
            agent: None,
        }),
        cols: 80,
        rows: 24,
        from: None,
        credit: 1 << 20,
    };
    let opened = c.opened::<call::TerminalOpen>(&open, 1 << 20, true);
    let shell = opened.unwrap().unwrap().s;
    // The first shell filled the shim folder: a shim for each agent with an
    // adapter, and align52; any other agent runs as typed.
    let mut shims: Vec<String> = std::fs::read_dir(s.data.0.join("shims"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    shims.sort();
    assert_eq!(
        shims,
        [
            "agy", "align52", "claude", "codex", "fixture", "opencode", "pi"
        ]
    );
    let typed = b"fixture event:ready event:turn_started:tidy exit:4\r";
    c.write(shell, typed).unwrap();
    let ended = |m: &Model| {
        m.sessions
            .values()
            .any(|s| s.adopted && s.state == SessionState::Ended)
    };
    s.w.until("the adopted session ends", ended);
    let session = s.w.model.sessions.values().find(|s| s.adopted).unwrap();
    assert_eq!(session.terminal_id, Some(open.id));
    assert_eq!((session.agent.as_str(), session.exit), ("fixture", Some(4)));
    assert_eq!(s.w.model.terminals[&open.id].state, TerminalState::Running);
}

#[test]
fn a_shim_steps_aside_where_no_one_types_or_an_agent_runs_already() {
    let mut sh = Shell::new("rx");
    // What `align52_shell.py` ran untouched still runs untouched.
    for args in [
        &["--version"][..],
        &["-h"],
        &["help", "me"],
        &["--json", "print:x"],
    ] {
        let out = run(sh.shim(args), "");
        assert!(out.status.success(), "{args:?}: {}", text(&out.stderr));
        assert_eq!(got(&out), format!("fixture-agent {}", args.join(" ")));
    }
    // Not a terminal, or not a Align52 shell.
    let mut piped = sh.shim(&["print:x"]);
    piped.env_remove("ALIGN52_FIXTURE_TTY");
    let mut outside = sh.shim(&["print:x"]);
    outside.env_remove(roles::TOKEN);
    for c in [piped, outside] {
        assert_eq!(got(&run(c, "")), "fixture-agent print:x");
    }
    sh.s.w.sync();
    assert!(sh.s.w.model.sessions.is_empty());

    // An agent runs in this terminal: another one runs inside it, unobserved.
    let outer = sh.spawn(&["event:ready", "event:turn_started:outer", "wait"]);
    let session = sh.adopted();
    let inner = run(sh.shim(&["print:inside"]), "");
    assert_eq!(got(&inner), "fixture-agent print:inside");
    assert_eq!(text(&inner.stderr), "");
    outer.stdin.as_ref().unwrap().write_all(b"done\n").unwrap();
    let out = outer.wait_with_output().unwrap();
    assert!(text(&out.stdout).contains("read:done"));
    // Without its exit the core did not take the shim's report within
    // roles::WAIT, or refused it: what the shim said tells which.
    let exit = sh.ended(session.id).unwrap().exit;
    assert_eq!(exit, Some(0), "the shim said: {}", text(&out.stderr));
    assert_eq!(sh.s.w.model.sessions.len(), 1);

    // Nothing to step aside to.
    let mut lost = sh.shim(&["print:x"]);
    lost.env("PATH", &sh.shims);
    let out = run(lost, "");
    assert_eq!(out.status.code(), Some(127));
    assert_eq!(text(&out.stderr).lines().count(), 1);
}

#[test]
fn a_shim_killed_ends_its_session_and_stopping_one_never_ends_the_shell() {
    let mut sh = Shell::new("rk");
    let mut child = sh.spawn(&["event:ready", "event:turn_started:task", "wait"]);
    let session = sh.adopted();
    sh.s.w
        .until("the turn", |m| m.session(session.id).turn == 1);
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(sh.ended(session.id).unwrap().exit, None);
    // The agent it left reads the end of its input and goes.
    drop(child.stdin.take());

    let mut child = sh.spawn(&["event:ready", "wait"]);
    let session = sh.adopted();
    sh.s.w.until("idle", |m| {
        m.session(session.id).state == SessionState::Idle
    });
    let f = sh.follow_up(session.id, "and the docs");
    assert!(soon(|| sh.s.log().delivered.contains(&f)));
    sh.s.w.ok::<call::ThoughtStop>(&Ref { id: f });
    // No terminal is stopped: the shim ends its agent, which waited to read
    // a line, and then itself, with the agent's end.
    let log = sh.s.log();
    assert!(log.killed.is_empty(), "{:?}", log.killed);
    sh.ended(session.id);
    // The session ends with the stop; the shim ends with its agent, which
    // must go without its input closing, as it would never close there.
    assert!(
        soon(|| child.try_wait().unwrap().is_some()),
        "the agent runs on"
    );
    let out = child.wait_with_output().unwrap();
    assert!(!out.status.success(), "{out:?}");
    assert!(!text(&out.stdout).contains("read:"), "{out:?}");
}

#[test]
fn a_follow_up_is_typed_while_the_shim_holds_and_never_after_its_agent_left() {
    let mut sh = Shell::new("rf");
    let child = sh.spawn(&["event:ready", "wait", "print:after"]);
    let session = sh.adopted();
    sh.s.w.until("idle", |m| {
        m.session(session.id).state == SessionState::Idle
    });
    let f = sh.follow_up(session.id, "and the tests");
    assert!(soon(|| sh.s.log().delivered.contains(&f)));
    assert_eq!(sh.s.w.model.status(f), Status::Working);
    child
        .stdin
        .as_ref()
        .unwrap()
        .write_all(b"and the tests\n")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(text(&out.stdout).contains("read:and the tests\nafter\n"));
    sh.ended(session.id);

    // Its agent exits while the core types: the shim keeps the terminal
    // until the text is written.
    sh.s.pause = true;
    sh.s.log();
    let mut child = sh.spawn(&["event:ready", "wait"]);
    let session = sh.adopted();
    sh.s.w.until("idle", |m| {
        m.session(session.id).state == SessionState::Idle
    });
    let f = sh.follow_up(session.id, "and the changelog");
    assert!(soon(|| sh.s.log().held.contains(&f)));
    child.stdin.as_ref().unwrap().write_all(b"bye\n").unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        child.try_wait().unwrap().is_none(),
        "the shim left while held"
    );
    sh.s.w.sync();
    assert_ne!(sh.s.w.model.session(session.id).state, SessionState::Ended);
    sh.s.pause = false;
    assert!(sh.s.log().delivered.contains(&f));
    assert!(child.wait().unwrap().success());
    sh.ended(session.id);

    // After the agent's exit a follow-up to its session is never typed.
    let late = align52_proto::ThoughtId::mint();
    let mut c = typed(late, "and the readme");
    c.session_id = Some(session.id);
    sh.s.w.refused::<call::ThoughtCapture>(&c);
    sh.s.w.sync();
    assert!(!sh.s.log().delivered.contains(&late));
}

/// A connection with the shell's token that adopts as a shim does, offering
/// `shim.hold` or not, and answers what the test says.
fn fake_shim(sh: &Shell, agent: &str, holds: bool, command_on_path: bool) -> (Client, SessionId) {
    let stream = client::connect(&sh.s.data.0).unwrap();
    let hello = Hello {
        v: Versions(VERSION, VERSION),
        role: Role::Cli,
        client: "fake shim".into(),
        auth: Some(Auth::Session { token: SHELL }),
        abilities: holds.then(|| "shim.hold".into()).into_iter().collect(),
    };
    let mut c = Client::hello(stream, hello).unwrap().unwrap();
    let adopt = Adopt {
        project_command_on_path: Some(command_on_path),
        board_via_hook: None,
        agent: agent.into(),
        cwd: "/".into(),
    };
    let session = c.call::<call::SessionAdopt>(&adopt).unwrap().unwrap();
    let ready = SessionEvent {
        id: "ready".into(),
        turn: None,
        subagent: false,
        event: Said::Ready,
        resume: None,
    };
    c.call::<call::SessionEvent>(&ready).unwrap().unwrap();
    (c, session)
}

#[test]
fn a_follow_up_the_shim_cannot_hold_for_fails_and_is_never_typed() {
    let mut sh = Shell::new("rn");
    // The shim says its agent is gone.
    let (mut shim, session) = fake_shim(&sh, "fixture", true, true);
    // A second adoption in the same shell is refused while this one lives.
    let mut twice = sh.s.core.agent(&SHELL);
    let adopt = serde_json::json!({ "agent": "fixture", "cwd": "/" });
    assert_eq!(code(twice.raw("session.adopt", adopt)), Code::Conflict);
    let f = sh.follow_up(session, "and the tests");
    let Frame::Control(Control::Call(request)) = shim.recv().unwrap() else {
        panic!("expected shim.hold");
    };
    assert_eq!(request.name, "shim.hold");
    assert_eq!(
        call::ShimHold::args(request.args).unwrap(),
        ShimHold {
            hold: true,
            stop: false
        }
    );
    let gone = align52_proto::Error::new(Code::Gone, "the agent has exited");
    shim.send(&call::ShimHold::reply(request.id, Err(gone)))
        .unwrap();
    sh.s.w.until("failed", |m| m.status(f) == Status::Failed);
    assert_eq!(sh.s.w.model.thought(f).reason, Some(Reason::Launch));
    assert!(!sh.s.log().delivered.contains(&f));
    // Its connection ends: the session it adopted ends.
    drop(shim);
    sh.ended(session);

    // A shim that cannot hold: the follow-up fails at once.
    let (_shim, session) = fake_shim(&sh, "fixture", false, true);
    let f = sh.follow_up(session, "and the docs");
    sh.s.w.until("failed", |m| m.status(f) == Status::Failed);
    assert!(!sh.s.log().delivered.contains(&f));
}

// Many at once

/// Held by each test that starts processes by the hundred, so that no two
/// of them compete with another process storm in this test binary.
static MACHINE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The machine to this test alone, among those that hold [`MACHINE`].
fn alone() -> std::sync::MutexGuard<'static, ()> {
    MACHINE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start the whole burst before waiting. A single outer deadline catches a
/// wedged core and reaps the load even when spawning or an assertion fails.
fn burst(commands: Vec<Command>) -> Vec<Output> {
    struct Running(Child);
    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let files = Folder::new("role-burst");
    let deadline = Instant::now() + Duration::from_secs(120);
    let children: Vec<_> = commands
        .into_iter()
        .enumerate()
        .map(|(i, mut command)| {
            // While the parent waits for another child, even verbose failures
            // must be able to finish writing without filling a pipe.
            let stdout = files.0.join(format!("{i}.out"));
            let stderr = files.0.join(format!("{i}.err"));
            let child = command
                .stdin(Stdio::null())
                .stdout(std::fs::File::create(&stdout).unwrap())
                .stderr(std::fs::File::create(&stderr).unwrap())
                .spawn()
                .unwrap();
            (Running(child), stdout, stderr)
        })
        .collect();
    children
        .into_iter()
        .map(|(mut child, stdout, stderr)| {
            let status = loop {
                if let Some(status) = child.0.try_wait().unwrap() {
                    break status;
                }
                assert!(Instant::now() < deadline, "role burst stalled for 120 s");
                std::thread::sleep(Duration::from_millis(10));
            };
            Output {
                status,
                stdout: std::fs::read(stdout).unwrap(),
                stderr: std::fs::read(stderr).unwrap(),
            }
        })
        .collect()
}

#[test]
fn two_hundred_roles_started_at_once_start_one_core_and_all_get_through() {
    let _alone = alone();
    let data = Folder::new("rb");
    let _core = Started(&data.0);
    let shims = shim::install(&data.0, Path::new(EXE)).unwrap();
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(
        EXE,
        real.join("fixture")
            .with_extension(std::env::consts::EXE_EXTENSION),
    )
    .unwrap();
    let serve = format!("--fixture-token {} --idle-ms 600000", hex(&SHELL));
    // Shims, so each needs the core and gets through with a session: one
    // adopts its agent at a time, the others step aside.
    let commands = (0..200)
        .map(|i| {
            let mut c = typed_in(&data.0, &shims, &real, &[&format!("print:{i}")]);
            c.env("ALIGN52_FIXTURE_SERVE", &serve);
            c.env("ALIGN52_FIXTURE_ADMISSION_TIME", "1");
            c
        })
        .collect();
    let outs = burst(commands);
    let mut timings = Vec::with_capacity(outs.len());
    for (i, out) in outs.iter().enumerate() {
        assert!(out.status.success(), "{i}: {}", text(&out.stderr));
        assert!(text(&out.stdout).contains(&format!("\n{i}\n")), "{i}");
        let stderr = text(&out.stderr);
        timings.push(
            stderr
                .lines()
                .find_map(|line| line.strip_prefix("admission_us="))
                .unwrap_or_else(|| panic!("{i}: {stderr}"))
                .parse::<u64>()
                .unwrap(),
        );
    }
    timings.sort_unstable();
    println!(
        "{} cold-start admissions, microseconds: min={} median={} max={} over_5s={}",
        timings.len(),
        timings[0],
        timings[timings.len() / 2],
        timings.last().unwrap(),
        timings.iter().filter(|&&t| t >= 5_000_000).count()
    );
    // Some adopted their agent, which then ran with its hooks.
    assert!(outs.iter().any(|out| got(out).contains("--hook")));
    let starts = std::fs::read_to_string(data.0.join("starts")).unwrap();
    assert_eq!(starts.lines().count(), 1, "{starts}");
}

/// A slow starter owns this gate through its ready signal. Hold it until the
/// ordinary shim returns, so this covers the deadline independently of CPU load.
#[test]
fn a_cold_core_behind_the_start_lock_hits_the_interactive_shim_deadline() {
    let dir = Folder::new("rdl");
    let shims = shim::install(&dir.0, Path::new(EXE)).unwrap();
    let gate = std::fs::File::create(dir.0.join("start.lock")).unwrap();
    gate.lock().unwrap();
    let start = Instant::now();
    let out = burst(vec![typed_in(&dir.0, &shims, &dir.0, &["print:held"])])
        .pop()
        .unwrap();
    let elapsed = start.elapsed();
    assert!(
        text(&out.stderr).contains("the core did not answer within 5 s"),
        "{}",
        text(&out.stderr)
    );
    assert!(elapsed >= roles::WAIT);
    println!(
        "Interactive shim behind the cold-start gate: {} ms",
        elapsed.as_millis()
    );
}

#[test]
fn two_hundred_hooks_at_once_on_a_running_core_all_get_through() {
    let _alone = alone();
    let mut s = Scene::new("rq");
    let (_, session, _agent) = s.launch("tidy up");
    let token = token(&mut s, session);
    let commands = (0..200)
        .map(|i| {
            role(
                &s.data.0,
                &token,
                &["event", "activity", &format!("step {i}")],
            )
        })
        .collect();
    for (i, out) in burst(commands).iter().enumerate() {
        assert!(out.status.success(), "{i}: {}", text(&out.stderr));
    }
    let starts = std::fs::read_to_string(s.data.0.join("starts")).unwrap();
    assert_eq!(starts.lines().count(), 1, "{starts}");
}

/// macOS checks each program it starts by reading it, and kills the one it
/// cannot read. With a second name for the binary (a hard link) the name it
/// reads may be one link's name in another link's folder, a file that does
/// not exist: the shims, and the binary under its own name, must start
/// while other shim folders come and go, as each test's do.
#[cfg(target_os = "macos")]
#[test]
fn shims_start_while_other_shim_folders_come_and_go() {
    use std::os::unix::process::ExitStatusExt;
    let _alone = alone();
    let rounds: Vec<_> = (0..8)
        .map(|_| {
            std::thread::spawn(|| {
                let mut killed = Vec::new();
                for _ in 0..12 {
                    let data = Folder::new("rk");
                    let shims = shim::install(&data.0, Path::new(EXE)).unwrap();
                    let align52 = shims.join("align52");
                    let runs: Vec<Child> = (0..80)
                        .map(|i| {
                            let program = if i % 2 == 0 { &align52 } else { Path::new(EXE) };
                            let mut c = Command::new(program);
                            c.stdout(Stdio::null()).stderr(Stdio::null());
                            c.spawn().unwrap()
                        })
                        .collect();
                    for mut run in runs {
                        let status = run.wait().unwrap();
                        killed.extend(status.signal());
                    }
                }
                killed
            })
        })
        .collect();
    let killed: Vec<i32> = rounds.into_iter().flat_map(|r| r.join().unwrap()).collect();
    assert!(killed.is_empty(), "signals that ended a run: {killed:?}");
}

/// The core a role started on a folder: retired when this is dropped, also
/// when the test fails, so it never outlives its test by its idle delay.
struct Started<'a>(&'a Path);

impl Drop for Started<'_> {
    fn drop(&mut self) {
        if let Some(mut c) = device(self.0)
            && let Err(error) = common::retire_detached(&mut c, self.0)
            && !std::thread::panicking()
        {
            panic!("retiring the fixture core: {error}");
        }
    }
}

fn device(data: &Path) -> Option<Client> {
    let stream = client::connect(data).ok()?;
    let hello = Hello {
        v: Versions(VERSION, VERSION),
        role: Role::Cli,
        client: "test".into(),
        auth: Some(Auth::Device {
            device: align52_proto::DeviceId::mint(),
            key: Secret([1; 32]),
            register: Some(align52_proto::Register {
                name: "test".into(),
            }),
        }),
        abilities: Vec::new(),
    };
    Client::hello(stream, hello).ok()?.ok()
}

// Speed

/// `cargo test --release --test roles -- --ignored --nocapture`: start to
/// exit of `align52 event` against a running core (design §10: 10 ms).
#[test]
#[ignore]
fn event_start_to_exit() {
    let mut s = Scene::new("rv");
    let (_, session, _agent) = s.launch("measure");
    let token = token(&mut s, session);
    let mut times: Vec<Duration> = (0..301)
        .map(|i| {
            let mut c = role(
                &s.data.0,
                &token,
                &["event", "activity", &format!("step {i}")],
            );
            c.stdout(Stdio::null()).stderr(Stdio::null());
            let started = Instant::now();
            assert!(c.status().unwrap().success());
            started.elapsed()
        })
        .collect();
    times.sort();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    println!(
        "align52 event, {} runs: median {:.2} ms, p90 {:.2} ms, max {:.2} ms (target 10 ms)",
        times.len(),
        ms(times[times.len() / 2]),
        ms(times[times.len() * 9 / 10]),
        ms(times[times.len() - 1]),
    );
}

#[test]
fn show_and_read_the_run_request_for_each_revision() {
    let dir = Folder::new("run-request");
    std::fs::create_dir_all(dir.0.join(".align52/project")).unwrap();
    let file = dir.0.join("timeline.html");
    std::fs::write(&file, "<script>document.title='Playing'</script>").unwrap();
    let command = |args: &[&str]| {
        let mut cmd = bare(Path::new(EXE), args);
        cmd.current_dir(&dir.0);
        let output = run(cmd, "");
        assert!(output.status.success(), "{}", text(&output.stderr));
        text(&output.stdout)
    };
    assert!(command(&["--help"]).contains("--run"));
    command(&[
        "show",
        "timeline.html",
        "--as",
        "timeline",
        "--run",
        "Watch the timeline play",
    ]);
    assert!(command(&["read"]).contains("Watch the timeline play"));
    assert!(command(&["read", "timeline"]).contains("Watch the timeline play"));
    command(&["show", "timeline.html", "--as", "timeline"]);
    assert!(!command(&["read", "timeline"]).contains("Watch the timeline play"));
}

/// Replay the agent's native boundary through the installed CLI and a fixture
/// session token. The code edited by the fixture is the only change report.
#[test]
fn page_turns_for_five_fixture_agents() {
    use serde_json::{Value, json};
    let _alone = alone();
    let data = Folder::new("five-page-hooks");
    let core = Core::start_patient(&data.0, &[], &[], Duration::from_secs(240));
    let mut scene = Scene::on(core, data);
    let (_, _, token) = started(&mut scene, "Describe the clock");
    let root = scene.data.0.join("app");
    let source = root.join("clock.rs");
    std::fs::write(root.join("clock.md"), "# Clock").unwrap();
    let command = |args: &[&str], body: &str| {
        let mut cmd = role(&scene.data.0, &token, args);
        cmd.current_dir(&root)
            .env("HOME", scene.data.0.join("home"));
        let out = run(cmd, body);
        assert!(out.status.success(), "{args:?} {}", text(&out.stderr));
        text(&out.stdout)
    };
    let fixture = |name: &str| {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agents");
        serde_json::from_slice::<Value>(&std::fs::read(base.join(name)).unwrap()).unwrap()
    };
    let write = |first, second| {
        std::fs::write(
            &source,
            format!("fn clock() {{ tick({first}); }}\nfn other() {{ tick({second}); }}"),
        )
        .unwrap()
    };
    for agent in ["claude", "codex", "agy", "opencode", "pi"] {
        note(&format!("page turns: {agent}"));
        let (begin, end) = match agent {
            "claude" | "codex" => (
                fixture(&format!("{agent}/user-prompt-submit.json")),
                fixture(&format!("{agent}/stop.json")),
            ),
            "agy" => (
                json!({"hookEventName":"PreInvocation"}),
                json!({"hookEventName":"Stop","fullyIdle":true,"continuationActive":false}),
            ),
            "pi" => (
                fixture("pi/before-agent-start.json"),
                json!({"event":"agent_before_settle","entries":[]}),
            ),
            _ => (
                fixture("opencode/execution-started.json"),
                fixture("opencode/execution-succeeded.json"),
            ),
        };
        let event = |payload: &Value| command(&["hook", agent, "pages"], &payload.to_string());
        let show = || {
            command(
                &[
                    "show",
                    "clock.md",
                    "--as",
                    "clock",
                    "--describes",
                    "clock.rs:clock",
                ],
                "",
            )
        };
        let index = || {
            let path = root.join(".align52/project/pages/index.json");
            serde_json::from_slice::<Value>(&std::fs::read(path).unwrap()).unwrap()
        };
        write(0, 0);
        show();
        for n in 1..=4 {
            event(&begin);
            write(n, 0);
            let out = event(&end);
            if n <= 3 {
                let message = "You changed what these pages describe: clock. Renew them with align52 show, or say align52 still-true <name>.";
                let expected = match agent {
                    "claude" => {
                        r#"{"hookSpecificOutput":{"additionalContext":"MESSAGE","hookEventName":"Stop"}}"#
                    }
                    "codex" => r#"{"decision":"block","reason":"MESSAGE"}"#,
                    "agy" => r#"{"decision":"continue","reason":"MESSAGE"}"#,
                    _ => r#"{"context":"MESSAGE"}"#,
                };
                let expected = format!("{}\n", expected.replace("MESSAGE", message));
                assert_eq!(out.as_bytes(), expected.as_bytes(), "{agent}");
                assert!(event(&end).is_empty());
                command(&["still-true", "clock"], "");
            } else {
                assert!(out.is_empty(), "{agent}: {out}");
            }
        }
        assert_eq!(index()["clock"]["described_files_changed"], true, "{agent}");
        show();
        event(&begin);
        write(5, 0);
        show();
        write(6, 0);
        assert!(event(&end).is_empty(), "{agent}: renewed in this turn");
        show();
        event(&begin);
        write(6, 1);
        assert!(event(&end).is_empty(), "{agent}: unrelated symbol");
        assert_eq!(index()["clock"]["described_files_changed"], true, "{agent}");
        show();
        event(&begin);
        std::fs::write(
            &source,
            "fn clock ( ) {\n tick(6);\n}\nfn other(){tick(1);}\n",
        )
        .unwrap();
        assert!(event(&end).is_empty());
        assert_eq!(
            index()["clock"]["described_files_changed"],
            false,
            "{agent}"
        );
    }
    command(
        &[
            "show",
            "clock.md",
            "--as",
            "absent",
            "--describes",
            "clock.rs:missing",
        ],
        "",
    );
    assert!(
        command(&["read", "absent"], "")
            .contains("Could not locate clock.rs:missing. Tracking the whole file.")
    );
    scene.core.stop();
}

#[test]
fn foreign_adopted_sessions_get_no_project_brief() {
    for agent in ["claude", "codex", "agy", "opencode", "pi"] {
        let sh = Shell::new("adopt-pages");
        let (_shim, _) = fake_shim(&sh, agent, true, true);
        let (args, payload) = match agent {
            "claude" | "codex" => (
                vec!["hook", agent],
                r#"{"hook_event_name":"SessionStart","session_id":"fixture-session"}"#,
            ),
            "agy" => (vec!["hook", agent, "startup"], "{}"),
            "opencode" => (vec!["hook", agent], r#"{"type":"board.context"}"#),
            _ => (
                vec!["hook", agent],
                r#"{"event":"before_agent_start","session":"fixture","at":"1","prompt":"Start"}"#,
            ),
        };
        let send = || {
            let mut cmd = role(&sh.s.data.0, &SHELL, &args);
            cmd.env("HOME", sh.s.data.0.join("home"));
            let out = run(cmd, payload);
            assert!(out.status.success(), "{agent}: {}", text(&out.stderr));
            text(&out.stdout)
        };
        assert!(send().is_empty(), "{agent}");
    }
}

/// Real CLI, native hook envelopes and a real project setting change in one
/// service. Use a fresh session per dialect so one cannot consume another's turn.
#[test]
fn board_levels_in_five_dialects() {
    use align52_proto::{BoardLevel, ProjectOptions, ProjectSettings};
    use serde_json::json;
    let _alone = alone();
    let open = |prefix| {
        let data = Folder::new(prefix);
        let core = Core::start_patient(&data.0, &[], &[], Duration::from_secs(240));
        Scene::on(core, data)
    };
    for agent in ["claude", "codex", "agy", "opencode", "pi"] {
        note(&format!("board level: {agent}"));
        let mut scene = open("board-level");
        let root = scene.data.0.join("app");
        let settings = |scene: &mut Scene, level| {
            scene.w.ok::<call::SettingsProject>(&ProjectOptions {
                project_id: scene.project,
                set: Some(ProjectSettings {
                    agents_md: true,
                    board_level: Some(level),
                    dev_command: None,
                    preview_address: None,
                }),
            })
        };
        let (begin, write, end) = match agent {
            "agy" => (
                json!({"hookEventName":"PreInvocation"}),
                json!({"hookEventName":"PostToolUse","toolCall":{"name":"replace_file_content","args":{"TargetFile":"timer.ts"}}}),
                json!({"hookEventName":"Stop","fullyIdle":true}),
            ),
            "pi" => (
                json!({"event":"before_agent_start"}),
                json!({"event":"tool_result","tool":"edit","input":{"path":"timer.ts"}}),
                json!({"event":"agent_before_settle"}),
            ),
            "opencode" => (
                json!({"type":"session.execution.started"}),
                json!({"type":"tool.completed","tool":"edit","input":{"filePath":"timer.ts"}}),
                json!({"type":"session.execution.succeeded"}),
            ),
            "codex" => (
                json!({"hook_event_name":"UserPromptSubmit"}),
                json!({"hook_event_name":"PostToolUse","tool_name":"apply_patch","tool_input":{"patch":"*** Update File: timer.ts"}}),
                json!({"hook_event_name":"Stop"}),
            ),
            _ => (
                json!({"hook_event_name":"UserPromptSubmit"}),
                json!({"hook_event_name":"PostToolUse","tool_name":"Edit","tool_input":{"file_path":"timer.ts"}}),
                json!({"hook_event_name":"Stop"}),
            ),
        };
        let (_, _, token) = started(&mut scene, "Edit the timer");
        let data = scene.data.0.clone();
        let command = |args: &[&str], body: &str| {
            let mut cmd = role(&data, &token, args);
            cmd.current_dir(&root);
            let out = run(cmd, body);
            assert!(
                out.status.success(),
                "{agent} {args:?}: {}",
                text(&out.stderr)
            );
            text(&out.stdout)
        };
        let hook = |v: &serde_json::Value| command(&["hook", agent, "pages"], &v.to_string());
        // Own the strings/paths used by the CLI so the device can keep writing settings.
        let personal = "Keep my rules.\r\n";
        std::fs::write(root.join("AGENTS.md"), personal).unwrap();
        let hooks = [
            ".claude/settings.local.json",
            ".codex/hooks.json",
            ".agents/hooks.json",
            ".opencode/plugins/align52-pages.js",
            ".pi/extensions/align52-pages.js",
        ];
        let grants = [".codex/rules/align52-board.rules", "opencode.jsonc"];
        for level in [BoardLevel::Off, BoardLevel::Mention, BoardLevel::Remind] {
            settings(&mut scene, level);
            assert_eq!(
                std::fs::read_to_string(root.join("AGENTS.md")).unwrap(),
                personal,
                "{agent}: AGENTS.md stays untouched at {level:?}"
            );
            assert!(
                !root.join("CLAUDE.md").exists(),
                "{agent}: CLAUDE.md is never created at {level:?}"
            );
            for name in hooks.iter().chain(&grants) {
                assert!(
                    !root.join(name).exists(),
                    "{agent}: standing file {name} must not be written at {level:?}"
                );
            }
            std::fs::write(root.join("timer.ts"), "same").unwrap();
            before_the_turn(&root.join("timer.ts"), &data);
            hook(&begin);
            hook(&write);
            assert!(hook(&end).is_empty(), "{agent}: an untouched file");
            hook(&begin);
            std::fs::write(root.join("timer.ts"), format!("{level:?}")).unwrap();
            hook(&write);
            let message = hook(&end);
            assert_eq!(
                message.contains("You changed timer.ts"),
                level == BoardLevel::Remind,
                "{agent}: {message}"
            );
            assert!(hook(&end).is_empty());
            hook(&begin);
            std::fs::write(root.join("timer.ts"), "one more change").unwrap();
            hook(&write);
            assert!(hook(&end).is_empty());
        }
        settings(&mut scene, BoardLevel::Off);
        assert_eq!(
            std::fs::read(root.join("AGENTS.md")).unwrap(),
            personal.as_bytes()
        );
        assert!(command(&["show", "-", "--as", "pause"], "# Pause\n").contains("Showed pause"));
        let outside = scene.data.0.join("external.sql");
        std::fs::write(&outside, "CREATE TABLE lap (id int);").unwrap();
        assert!(
            command(&["show", outside.to_str().unwrap(), "--as", "schema"], "")
                .contains("Showed schema")
        );
        assert!(command(&["read", "schema"], "").contains("CREATE TABLE"));
        scene.core.stop();

        // A fresh run that showed or renewed a page must stay quiet, even if its first
        // change followed the show. A different run's page does not consume its reminder.
        for renew in [false, true] {
            note(&format!("board level: {agent} renew={renew}"));
            let mut shown = open("already-shown");
            settings(&mut shown, BoardLevel::Remind);
            let dir = shown.data.0.join("app");
            if renew {
                let mut seed = bare(Path::new(EXE), &["show", "-", "--as", "pause"]);
                seed.current_dir(&dir);
                assert!(run(seed, "# First version").status.success());
            }
            let (_, _, token) = started(&mut shown, "Change this timer");
            let invoke = |args: &[&str], body: &str| {
                let mut proc = role(&shown.data.0, &token, args);
                proc.current_dir(&dir).env("ALIGN52_RUN_PAGES_EXE", EXE);
                let out = run(proc, body);
                assert!(
                    out.status.success(),
                    "{agent} renew={renew} {args:?}: {}",
                    text(&out.stderr)
                );
                text(&out.stdout)
            };
            let event = |payload: &serde_json::Value| {
                invoke(&["hook", agent, "pages"], &payload.to_string())
            };
            event(&begin);
            invoke(&["show", "-", "--as", "pause"], "# New decision");
            std::fs::write(dir.join("timer.ts"), "new").unwrap();
            event(&write);
            assert_eq!(
                invoke(&["built", "pause"], ""),
                "Built pause. Describes timer.ts.\n"
            );
            assert!(event(&end).is_empty(), "{agent}, renewed={renew}");
            event(&begin);
            std::fs::write(dir.join("timer.ts"), "different").unwrap();
            event(&write);
            let notice = if renew && matches!(agent, "claude" | "codex") {
                // A headless launch may invoke only its run-scoped hook.
                invoke(&["hook", agent], &end.to_string())
            } else {
                event(&end)
            };
            assert!(
                notice.contains("You changed what these pages describe: pause."),
                "{agent}"
            );
            assert!(event(&end).is_empty());
            shown.core.stop();
        }
    }
}

#[test]
fn passive_page_hook_does_not_start_a_core() {
    let data = Folder::new("page-hook-stopped");
    let out = run(
        role(&data.0, &SHELL, &["hook", "claude", "pages"]),
        r#"{"hook_event_name":"UserPromptSubmit"}"#,
    );
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert!(out.stdout.is_empty(), "{}", text(&out.stdout));
    assert!(out.stderr.is_empty(), "{}", text(&out.stderr));
    assert!(!data.0.join("starts").exists());
    assert!(!data.0.join("core.lock").exists());
}

#[test]
fn shell_edits_are_observed_only_inside_the_reported_tool_call() {
    use align52_proto::{BoardLevel, ProjectOptions, ProjectSettings};
    use serde_json::json;
    let mut scene = Scene::new("shell-change");
    scene.w.ok::<call::SettingsProject>(&ProjectOptions {
        project_id: scene.project,
        set: Some(ProjectSettings {
            agents_md: true,
            board_level: Some(BoardLevel::Remind),
            dev_command: None,
            preview_address: None,
        }),
    });
    let (_, _, token) = started(&mut scene, "Implement pause");
    let dir = scene.data.0.join("app");
    let event = |name| {
        let payload = json!({"hook_event_name":name, "tool_name":"Bash","tool_use_id":"call-1","tool_input":{"command":"node update.js > timer.ts"}});
        let mut proc = role(&scene.data.0, &token, &["hook", "claude", "pages"]);
        proc.current_dir(&dir);
        let out = run(proc, &payload.to_string());
        assert!(out.status.success(), "{}", text(&out.stderr));
        text(&out.stdout)
    };
    event("UserPromptSubmit");
    std::fs::write(dir.join("timer.ts"), "someone else").unwrap();
    before_the_turn(&dir.join("timer.ts"), &scene.data.0);
    event("PreToolUse");
    event("PostToolUse");
    assert!(event("Stop").is_empty());
    event("UserPromptSubmit");
    event("PreToolUse");
    std::fs::write(dir.join("timer.ts"), "pause").unwrap();
    event("PostToolUse");
    assert!(event("Stop").contains("You changed timer.ts"));
}

#[test]
fn a_generated_session_in_the_project_does_not_get_a_board_reminder() {
    let mut scene = Scene::new("generated-session");
    scene
        .w
        .ok::<call::SettingsProject>(&align52_proto::ProjectOptions {
            project_id: scene.project,
            set: Some(align52_proto::ProjectSettings {
                agents_md: true,
                board_level: Some(align52_proto::BoardLevel::Remind),
                dev_command: None,
                preview_address: None,
            }),
        });
    let id = ThoughtId::mint();
    let mut capture = typed(id, "Edit the timer");
    capture.project_id = Some(scene.project);
    capture.source = align52_proto::Source::Generated;
    scene.w.ok::<call::ThoughtCapture>(&capture);
    scene.tick(HOLD_MS);
    let session = scene.w.model.thought(id).session_id.unwrap();
    let key = token(&mut scene, session);
    let dir = scene.data.0.join("app");
    let send = |payload: &str| {
        let mut cmd = role(&scene.data.0, &key, &["hook", "claude", "pages"]);
        cmd.current_dir(&dir);
        let output = run(cmd, payload);
        assert!(output.status.success(), "{}", text(&output.stderr));
        text(&output.stdout)
    };
    send(r#"{"hook_event_name":"UserPromptSubmit"}"#);
    std::fs::write(dir.join("clock.ts"), "pause").unwrap();
    send(
        r#"{"hook_event_name":"PostToolUse","tool_name":"Write","tool_input":{"file_path":"clock.ts"}}"#,
    );
    assert!(send(r#"{"hook_event_name":"Stop"}"#).is_empty());
}

#[test]
fn managed_guide_kit_and_dialect_blocks_over_wire() {
    use align52_proto::{
        BoardLevel, FetchPage, ListPages, Offset, ProjectOptions, ProjectSettings,
    };
    let mut scene = Scene::new("managed-kit-wire");
    let dir = scene.data.0.join("app");
    std::fs::write(dir.join("AGENTS.md"), "Personal rules.\n").unwrap();
    std::fs::write(dir.join("CLAUDE.md"), "Claude rules.\n").unwrap();
    let set = |scene: &mut Scene, level| {
        scene.w.ok::<call::SettingsProject>(&ProjectOptions {
            project_id: scene.project,
            set: Some(ProjectSettings {
                agents_md: level != BoardLevel::Off,
                board_level: Some(level),
                dev_command: None,
                preview_address: None,
            }),
        });
    };

    set(&mut scene, BoardLevel::Mention);
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/kit.css")).unwrap(),
        align52_core::project_guide::kit_css()
    );
    assert!(
        !dir.join(".align52/guide.md").exists(),
        "opening or toggling board level must not write .align52/guide.md"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        "Personal rules.\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        "Claude rules.\n"
    );
    assert!(
        scene
            .data
            .0
            .join("kit/skills/align52-board/SKILL.md")
            .is_file(),
        "board kit unpacked in Align52's data folder"
    );

    // Simulate an upgrade over a stale stylesheet under .align52/ while leaving
    // any pre-existing .align52/guide.md, AGENTS.md and CLAUDE.md completely untouched.
    std::fs::write(dir.join(".align52/kit.css"), "/* stale */").unwrap();
    std::fs::write(dir.join(".align52/guide.md"), "# personal or legacy guide").unwrap();
    set(&mut scene, BoardLevel::Remind);
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/kit.css")).unwrap(),
        align52_core::project_guide::kit_css()
    );
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/guide.md")).unwrap(),
        "# personal or legacy guide"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        "Personal rules.\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        "Claude rules.\n"
    );

    // An HTML page linking .align52/kit.css gets kit.css attached over the wire without copying it.
    let (_, _, key) = started(&mut scene, "Show a picture");
    let html = "<!doctype html><head><meta charset=\"utf-8\"><link rel=\"stylesheet\" href=\".align52/kit.css\"><title>Choice</title></head><body><section><h2>Choice</h2></section></body>";
    let mut cmd = role(
        &scene.data.0,
        &key,
        &["show", "-", "--as", "choice.html", "--in", "design"],
    );
    cmd.current_dir(&dir);
    let out = run(cmd, html);
    assert!(out.status.success(), "{}", text(&out.stderr));
    let listed = scene.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(scene.project),
        since: None,
        cursor: None,
    });
    let page = listed
        .pages
        .iter()
        .find(|p| p.area.as_deref() == Some("design"))
        .unwrap();
    assert_eq!(
        page.files
            .iter()
            .map(|f| f.name.as_str())
            .collect::<Vec<_>>(),
        vec!["choice.html", "kit.css"]
    );
    let css = scene.w.ok::<call::PagesContent>(&FetchPage {
        project_id: Some(scene.project),
        name: format!("design/{}", page.name),
        file: Some("kit.css".into()),
        offset: Offset::ZERO,
        version: Some(page.version.clone()),
    });
    assert_eq!(css.bytes, align52_core::project_guide::kit_css().as_bytes());
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        "Claude rules.\n"
    );

    // Off keeps personal files untouched and leaves existing .align52/ files in place.
    set(&mut scene, BoardLevel::Off);
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        "Personal rules.\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        "Claude rules.\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/guide.md")).unwrap(),
        "# personal or legacy guide"
    );
    assert!(dir.join(".align52/kit.css").is_file());
    scene.core.stop();
}

#[cfg(unix)]
#[test]
fn retiring_the_core_keeps_draft_pages_while_a_normal_exit_bins_them() {
    use align52_proto::{ListPages, PageState};

    let data = Folder::new("retire-drafts");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app");

    let open_shell = |c: &mut Client| {
        let open = OpenTerminal {
            id: TerminalId::mint(),
            start: Some(StartTerminal {
                project: Some(project),
                argv: Vec::new(),
                title: None,
                agent: None,
            }),
            cols: 80,
            rows: 24,
            from: None,
            credit: 1 << 20,
        };
        c.opened::<call::TerminalOpen>(&open, 1 << 20, true)
            .unwrap()
            .unwrap()
            .s
    };
    let page_state = |w: &mut Watch, name: &str| {
        let listed = w.ok::<call::PagesList>(&ListPages {
            canvas: None,
            project_id: Some(project),
            since: None,
            cursor: None,
        });
        listed
            .pages
            .into_iter()
            .find(|p| p.name == name)
            .unwrap_or_else(|| panic!("missing page {name}"))
            .state
    };
    let free = |w: &mut Watch| {
        w.ok::<call::PagesList>(&ListPages {
            canvas: None,
            project_id: Some(project),
            since: None,
            cursor: None,
        })
        .tidy
        .map(|t| t.free)
        .unwrap_or_default()
    };
    let parse_token = |path: &Path| -> Secret {
        let raw = std::fs::read_to_string(path).unwrap();
        serde_json::from_value(serde_json::Value::String(raw)).unwrap()
    };

    // An adopted fixture session shows a draft page while running.
    let mut c = s.core.device();
    let shell = open_shell(&mut c);
    c.write(
        shell,
        b"printf '%s' \"$ALIGN52_TOKEN\" > tok1 && fixture event:ready event:turn_started:draft-work wait\r",
    )
    .unwrap();
    s.w.until("first adopted session", |m| {
        m.sessions
            .values()
            .any(|sess| sess.adopted && sess.state != SessionState::Ended)
    });
    let tok1 = parse_token(&dir.join("tok1"));
    let mut show = role(&s.data.0, &tok1, &["show", "-", "--as", "plan"]);
    show.current_dir(&dir);
    let out = run(show, "# Draft plan\n");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert_eq!(page_state(&mut s.w, "plan"), PageState::Draft);

    // Retiring the core with When::Now stops the shell and shim, but must not
    // bin the session's draft page on shutdown or on subsequent restarts.
    let data = s.data;
    drop(c);
    drop(s.w);
    s.core.stop();

    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    assert_eq!(page_state(&mut w2, "plan"), PageState::Draft);
    drop(w2);
    core2.stop();

    // A second restart still remembers the session was lost, not exited.
    let core3 = Core::start_env(&data.0, &[], &env);
    let mut w3 = core3.watch();
    assert_eq!(page_state(&mut w3, "plan"), PageState::Draft);

    // A normal exit of an adopted session leaves its draft on the board, free for another session.
    let mut c3 = core3.device();
    let shell2 = open_shell(&mut c3);
    c3.write(
        shell2,
        b"printf '%s' \"$ALIGN52_TOKEN\" > tok2 && fixture event:ready event:turn_started:ephemeral-work wait\r",
    )
    .unwrap();
    w3.until("second adopted session", |m| {
        m.sessions
            .values()
            .any(|sess| sess.adopted && sess.state != SessionState::Ended)
    });
    let sess2 = w3
        .model
        .sessions
        .values()
        .find(|sess| sess.adopted && sess.state != SessionState::Ended)
        .unwrap()
        .id;
    let tok2 = parse_token(&dir.join("tok2"));
    let mut show2 = role(&data.0, &tok2, &["show", "-", "--as", "ephemeral"]);
    show2.current_dir(&dir);
    let out2 = run(show2, "# Ephemeral draft\n");
    assert!(out2.status.success(), "{}", text(&out2.stderr));
    assert_eq!(page_state(&mut w3, "ephemeral"), PageState::Draft);
    assert!(!free(&mut w3).contains(&"ephemeral".to_owned()));

    c3.write(shell2, b"done\r").unwrap();
    w3.until("second adopted session ends", |m| {
        m.sessions
            .get(&sess2)
            .is_none_or(|sess| sess.state == SessionState::Ended)
    });
    assert_eq!(page_state(&mut w3, "ephemeral"), PageState::Draft);
    assert!(free(&mut w3).contains(&"ephemeral".to_owned()));
    assert_eq!(page_state(&mut w3, "plan"), PageState::Draft);

    drop(c3);
    drop(w3);
    core3.stop();
}

#[cfg(unix)]
#[test]
fn retire_with_relaunch_reopens_adopted_agent_and_plain_shell_preserving_ids_scrollback_and_drafts()
{
    use align52_proto::{Empty, ListPages, PageState, Retire, When};

    let data = Folder::new("relaunch-adopted");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app");
    let sub = dir.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    let sub_canonical = std::fs::canonicalize(&sub).unwrap();

    let start_shell = |title: Option<&str>| StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: title.map(str::to_owned),
        agent: None,
    };
    let page_state = |w: &mut Watch, name: &str| {
        let listed = w.ok::<call::PagesList>(&ListPages {
            canvas: None,
            project_id: Some(project),
            since: None,
            cursor: None,
        });
        listed
            .pages
            .into_iter()
            .find(|p| p.name == name)
            .unwrap_or_else(|| panic!("missing page {name}"))
            .state
    };
    let parse_token = |path: &Path| -> Secret {
        let raw = std::fs::read_to_string(path).unwrap();
        serde_json::from_value(serde_json::Value::String(raw)).unwrap()
    };

    // 1. Adopted fixture agent with a resume handle, scrollback, and a draft page.
    let agent_tid = TerminalId::mint();
    let mut agent_screen = Screen::start(&s.core, agent_tid, Some(start_shell(None)));
    agent_screen.prompt();
    agent_screen.line(
        "echo scrollback-before-update && printf '%s' \"$ALIGN52_TOKEN\" > tok && fixture event:ready:handle-adopted-1 event:turn_started:keep-this-name wait",
    );
    agent_screen.until("scrollback-before-update");
    s.w.until("adopted agent with resume handle", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(agent_tid)
                && sess.adopted
                && sess.resume.as_deref() == Some("handle-adopted-1")
                && sess.state == SessionState::Working
        })
    });
    let sess_id =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(agent_tid))
            .unwrap()
            .id;
    let tok = parse_token(&dir.join("tok"));
    let mut show = role(&s.data.0, &tok, &["show", "-", "--as", "plan"]);
    show.current_dir(&dir);
    let out = run(show, "# Draft kept across update\n");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert_eq!(page_state(&mut s.w, "plan"), PageState::Draft);

    // 2. Plain shell that cd'd into a subfolder and wrote scrollback.
    let plain_tid = TerminalId::mint();
    let mut plain_screen = Screen::start(&s.core, plain_tid, Some(start_shell(Some("dev server"))));
    plain_screen.prompt();
    plain_screen.line("cd sub && echo plain-scrollback");
    plain_screen.until("plain-scrollback");

    // 3. Adopted agent without a resume handle: must stay exited, not relaunched.
    let no_handle_tid = TerminalId::mint();
    let mut no_handle_screen = Screen::start(&s.core, no_handle_tid, Some(start_shell(None)));
    no_handle_screen.prompt();
    no_handle_screen.line("fixture event:ready event:turn_started:no-handle-work wait");
    s.w.until("adopted agent without handle", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(no_handle_tid)
                && sess.adopted
                && sess.resume.is_none()
                && sess.state == SessionState::Working
        })
    });
    let no_handle_sid =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(no_handle_tid))
            .unwrap()
            .id;

    // Retire with relaunch: true.
    let status = s.w.ok::<call::CoreStatus>(&Empty {});
    assert_eq!(status.terminals, 3);
    s.w.ok::<call::CoreRetire>(&Retire {
        when: When::Now,
        expected_terminal_set: status.terminal_set,
        relaunch: true,
    });
    let data = s.data;
    drop(agent_screen);
    drop(plain_screen);
    drop(no_handle_screen);
    drop(s.w);
    assert!(s.core.exit().success());

    // Boot a new core on the same data folder.
    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("resumed session is live and no longer lost", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-adopted-1")
        })
    });
    let resumed_sess = w2.model.session(sess_id).clone();
    assert_eq!(resumed_sess.name.as_deref(), Some("keep-this-name"));
    assert_eq!(w2.model.terminals[&agent_tid].state, TerminalState::Running);
    assert_eq!(w2.model.terminals[&agent_tid].kind, TerminalKind::Shell);
    assert_eq!(page_state(&mut w2, "plan"), PageState::Draft);

    // Saved scrollback stays above, and the resume command carried the handle.
    let mut resumed_screen = Screen::open(&core2, agent_tid);
    resumed_screen.until("scrollback-before-update");
    resumed_screen.until("--resume handle-adopted-1");

    // Exiting the resumed agent leaves the shell alive and its draft on the board.
    resumed_screen.line("exit:0");
    w2.until("resumed session ends cleanly", |m| {
        m.sessions
            .get(&sess_id)
            .is_some_and(|sess| sess.state == SessionState::Ended && !sess.lost)
    });
    assert_eq!(page_state(&mut w2, "plan"), PageState::Draft);
    resumed_screen.line("echo shell-still-alive");
    resumed_screen.until("shell-still-alive");

    // Plain shell reopened under the same id in its subfolder with scrollback intact.
    assert_eq!(w2.model.terminals[&plain_tid].state, TerminalState::Running);
    assert_eq!(w2.model.terminals[&plain_tid].title, "dev server");
    let mut reopened_plain = Screen::open(&core2, plain_tid);
    reopened_plain.until("plain-scrollback");
    reopened_plain.line("pwd");
    reopened_plain.until(&sub_canonical.to_string_lossy());

    // Agent without a resume handle was not relaunched.
    assert_ne!(
        w2.model.terminals[&no_handle_tid].state,
        TerminalState::Running
    );
    let lost_sess = w2.model.session(no_handle_sid);
    assert_eq!(lost_sess.state, SessionState::Ended);
    assert!(lost_sess.lost);

    drop(resumed_screen);
    drop(reopened_plain);
    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn retire_with_relaunch_resumes_an_app_launched_agent_under_the_same_terminal_id() {
    use align52_proto::{Retire, When};

    let data = Folder::new("relaunch-launched");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    std::fs::copy(EXE, real.join("fixture-agent")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data).running("fixture");
    let thought = s.capture("Fix the flaky export test");
    s.w.until("launched terminal exists", |m| {
        m.thoughts[&thought]
            .session_id
            .and_then(|sid| m.sessions.get(&sid))
            .is_some_and(|sess| sess.terminal_id.is_some())
    });
    let sess_id = s.w.model.thought(thought).session_id.unwrap();
    let tid = s.w.model.session(sess_id).terminal_id.unwrap();
    assert_eq!(s.w.model.terminals[&tid].kind, TerminalKind::Agent);

    let mut screen = Screen::open(&s.core, tid);
    screen.until("Fix the flaky export test");
    screen.line("event:ready:handle-launched-2");
    s.w.until("launched session reports resume handle", |m| {
        m.session(sess_id).resume.as_deref() == Some("handle-launched-2")
            && m.session(sess_id).state == SessionState::Idle
    });

    s.w.ok::<call::CoreRetire>(&Retire {
        when: When::Now,
        expected_terminal_set: None,
        relaunch: true,
    });
    let data = s.data;
    drop(screen);
    drop(s.w);
    assert!(s.core.exit().success());

    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("launched session resumed under same id", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(tid)
                && sess.resume.as_deref() == Some("handle-launched-2")
        })
    });
    assert_eq!(w2.model.terminals[&tid].state, TerminalState::Running);
    assert_eq!(w2.model.terminals[&tid].kind, TerminalKind::Shell);
    assert_eq!(
        w2.model.session(sess_id).name.as_deref(),
        Some("Fix the flaky export test")
    );
    let mut resumed = Screen::open(&core2, tid);
    resumed.until("Fix the flaky export test");
    resumed.until("--resume handle-launched-2");

    drop(resumed);
    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn retire_with_relaunch_false_is_accepted_and_still_reopens_live_terminals() {
    use align52_proto::{Retire, When};

    let data = Folder::new("retire-no-relaunch");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let start_shell = || StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };

    let agent_tid = TerminalId::mint();
    let mut agent_screen = Screen::start(&s.core, agent_tid, Some(start_shell()));
    agent_screen
        .line("fixture event:ready:handle-no-relaunch event:turn_started:no-relaunch-work wait");
    s.w.until("agent with handle running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-no-relaunch")
                && sess.state == SessionState::Working
        })
    });
    let sess_id =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(agent_tid))
            .unwrap()
            .id;

    let plain_tid = TerminalId::mint();
    let mut plain_screen = Screen::start(&s.core, plain_tid, Some(start_shell()));
    plain_screen.line("echo plain-live");
    plain_screen.until("plain-live");

    // Retire with relaunch: false is still accepted, and relaunch is implied.
    s.w.ok::<call::CoreRetire>(&Retire {
        when: When::Now,
        expected_terminal_set: None,
        relaunch: false,
    });
    let data = s.data;
    drop(agent_screen);
    drop(plain_screen);
    drop(s.w);
    assert!(s.core.exit().success());

    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("agent resumed even with relaunch: false", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-no-relaunch")
        })
    });
    assert_eq!(w2.model.terminals[&agent_tid].state, TerminalState::Running);
    assert_eq!(w2.model.terminals[&plain_tid].state, TerminalState::Running);
    let mut resumed_screen = Screen::open(&core2, agent_tid);
    resumed_screen.until("--resume handle-no-relaunch");

    drop(resumed_screen);
    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn sigkill_relaunches_running_agent_with_latest_resume_handle_and_keeps_drafts() {
    use align52_proto::{ListPages, PageState};

    let data = Folder::new("relaunch-sigkill");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app");
    let start_shell = || StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };
    let page_state = |w: &mut Watch, name: &str| {
        let listed = w.ok::<call::PagesList>(&ListPages {
            canvas: None,
            project_id: Some(project),
            since: None,
            cursor: None,
        });
        listed
            .pages
            .into_iter()
            .find(|p| p.name == name)
            .unwrap_or_else(|| panic!("missing page {name}"))
            .state
    };
    let parse_token = |path: &Path| -> Secret {
        let raw = std::fs::read_to_string(path).unwrap();
        serde_json::from_value(serde_json::Value::String(raw)).unwrap()
    };

    let agent_tid = TerminalId::mint();
    let mut agent_screen = Screen::start(&s.core, agent_tid, Some(start_shell()));
    agent_screen.line("printf '%s' \"$ALIGN52_TOKEN\" > tok && fixture");
    s.w.until("adopted interactive fixture session", |m| {
        m.sessions
            .values()
            .any(|sess| sess.terminal_id == Some(agent_tid) && sess.adopted)
    });
    let sess_id =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(agent_tid))
            .unwrap()
            .id;

    // First handle appears, then changes: the manifest must carry the latest handle.
    agent_screen.line("event:ready:handle-sigkill-1");
    s.w.until("first resume handle recorded", |m| {
        m.session(sess_id).resume.as_deref() == Some("handle-sigkill-1")
    });
    agent_screen.line("event:ready:handle-sigkill-2");
    s.w.until("updated resume handle recorded", |m| {
        m.session(sess_id).resume.as_deref() == Some("handle-sigkill-2")
    });
    let tok = parse_token(&dir.join("tok"));
    let mut show = role(&s.data.0, &tok, &["show", "-", "--as", "plan"]);
    show.current_dir(&dir);
    let out = run(show, "# Draft kept across SIGKILL\n");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert_eq!(page_state(&mut s.w, "plan"), PageState::Draft);

    // Kill the core abruptly with SIGKILL (no shutdown hook runs).
    let pid = i32::try_from(s.core.pid()).unwrap();
    let data = s.data;
    drop(agent_screen);
    drop(s.w);
    // SAFETY: `pid` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
    assert!(!s.core.exit().success());

    // Start a new core on the same data folder: same terminal id resumes with updated handle.
    let mut core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("session resumed after SIGKILL", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-sigkill-2")
        })
    });
    assert_eq!(w2.model.terminals[&agent_tid].state, TerminalState::Running);
    assert_eq!(page_state(&mut w2, "plan"), PageState::Draft);
    let mut resumed = Screen::open(&core2, agent_tid);
    resumed.until("--resume handle-sigkill-2");

    // Once resumed and adopted, a subsequent SIGKILL also recovers it.
    let pid2 = i32::try_from(core2.pid()).unwrap();
    drop(resumed);
    drop(w2);
    // SAFETY: `pid2` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid2, libc::SIGKILL) }, 0);
    assert!(!core2.exit().success());

    let core3 = Core::start_env(&data.0, &[], &env);
    let mut w3 = core3.watch();
    w3.until("session resumed again after second SIGKILL", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-sigkill-2")
        })
    });
    assert_eq!(w3.model.terminals[&agent_tid].state, TerminalState::Running);
    let mut resumed3 = Screen::open(&core3, agent_tid);
    resumed3.until("--resume handle-sigkill-2");

    drop(resumed3);
    drop(w3);
    core3.stop();
}

#[cfg(unix)]
#[test]
fn sigterm_stops_orderly_and_relaunches_running_agent_preserving_scrollback_and_drafts() {
    use align52_proto::{ListPages, PageState};

    let data = Folder::new("relaunch-sigterm");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app");
    let start_shell = || StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };
    let page_state = |w: &mut Watch, name: &str| {
        let listed = w.ok::<call::PagesList>(&ListPages {
            canvas: None,
            project_id: Some(project),
            since: None,
            cursor: None,
        });
        listed
            .pages
            .into_iter()
            .find(|p| p.name == name)
            .unwrap_or_else(|| panic!("missing page {name}"))
            .state
    };
    let parse_token = |path: &Path| -> Secret {
        let raw = std::fs::read_to_string(path).unwrap();
        serde_json::from_value(serde_json::Value::String(raw)).unwrap()
    };

    // 1. Resumable agent with scrollback and a draft page.
    let agent_tid = TerminalId::mint();
    let mut agent_screen = Screen::start(&s.core, agent_tid, Some(start_shell()));
    agent_screen.line(
        "echo scrollback-before-sigterm && printf '%s' \"$ALIGN52_TOKEN\" > tok1 && fixture event:ready:handle-sigterm-1 event:turn_started:sigterm-work wait",
    );
    agent_screen.until("scrollback-before-sigterm");
    s.w.until("agent with handle running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-sigterm-1")
                && sess.state == SessionState::Working
        })
    });
    let sess_id =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(agent_tid))
            .unwrap()
            .id;
    let tok1 = parse_token(&dir.join("tok1"));
    let mut show1 = role(&s.data.0, &tok1, &["show", "-", "--as", "resumable"]);
    show1.current_dir(&dir);
    let out1 = run(show1, "# Resumable draft\n");
    assert!(out1.status.success(), "{}", text(&out1.stderr));
    assert_eq!(page_state(&mut s.w, "resumable"), PageState::Draft);

    // 2. Agent without a resume handle and a draft page: SIGTERM must stop it
    // orderly and recover it as lost so its draft stays unbinned.
    let no_handle_tid = TerminalId::mint();
    let mut no_handle_screen = Screen::start(&s.core, no_handle_tid, Some(start_shell()));
    no_handle_screen.line(
        "printf '%s' \"$ALIGN52_TOKEN\" > tok2 && fixture event:ready event:turn_started:unresumable-work wait",
    );
    s.w.until("agent without handle running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(no_handle_tid)
                && sess.resume.is_none()
                && sess.state == SessionState::Working
        })
    });
    let no_handle_sid =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(no_handle_tid))
            .unwrap()
            .id;
    let tok2 = parse_token(&dir.join("tok2"));
    let mut show2 = role(&s.data.0, &tok2, &["show", "-", "--as", "lost-draft"]);
    show2.current_dir(&dir);
    let out2 = run(show2, "# Draft of lost session\n");
    assert!(out2.status.success(), "{}", text(&out2.stderr));
    assert_eq!(page_state(&mut s.w, "lost-draft"), PageState::Draft);

    // Stop the core via SIGTERM (the way an install/service stop terminates it).
    let pid = i32::try_from(s.core.pid()).unwrap();
    let data = s.data;
    drop(agent_screen);
    drop(no_handle_screen);
    drop(s.w);
    // SAFETY: `pid` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid, libc::SIGTERM) }, 0);
    assert!(
        s.core.exit().success(),
        "SIGTERM must stop the core cleanly"
    );

    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("session resumed after SIGTERM", |m| {
        m.sessions.get(&sess_id).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-sigterm-1")
        })
    });
    assert_eq!(w2.model.terminals[&agent_tid].state, TerminalState::Running);
    assert_eq!(page_state(&mut w2, "resumable"), PageState::Draft);
    let mut resumed = Screen::open(&core2, agent_tid);
    resumed.until("scrollback-before-sigterm");
    resumed.until("--resume handle-sigterm-1");

    // Unresumable session was recovered as lost and kept its draft.
    assert_ne!(
        w2.model.terminals[&no_handle_tid].state,
        TerminalState::Running
    );
    let lost = w2.model.session(no_handle_sid);
    assert_eq!(lost.state, SessionState::Ended);
    assert!(lost.lost);
    assert_eq!(page_state(&mut w2, "lost-draft"), PageState::Draft);

    drop(resumed);
    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn closed_and_exited_terminals_are_not_relaunched() {
    use align52_proto::Empty;

    let data = Folder::new("relaunch-closed");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let start_shell = || StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };

    // 1. Live agent with handle that stays open.
    let kept_tid = TerminalId::mint();
    let mut kept_screen = Screen::start(&s.core, kept_tid, Some(start_shell()));
    kept_screen.line("fixture event:ready:handle-stay-1 event:turn_started:stay-work wait");
    s.w.until("kept agent running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(kept_tid)
                && sess.resume.as_deref() == Some("handle-stay-1")
                && sess.state == SessionState::Working
        })
    });
    let kept_sid =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(kept_tid))
            .unwrap()
            .id;

    // 2. Agent with handle that the person explicitly closes via terminal.stop.
    let stopped_tid = TerminalId::mint();
    let mut stopped_screen = Screen::start(&s.core, stopped_tid, Some(start_shell()));
    stopped_screen.line("fixture event:ready:handle-stopped-2 event:turn_started:stop-work wait");
    s.w.until("stopped agent running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(stopped_tid)
                && sess.resume.as_deref() == Some("handle-stopped-2")
                && sess.state == SessionState::Working
        })
    });

    // 3. Plain shell whose shell exits on its own.
    let exited_tid = TerminalId::mint();
    let mut exited_screen = Screen::start(&s.core, exited_tid, Some(start_shell()));
    exited_screen.line("echo bye && exit 0");
    s.w.until("exited shell ended", |m| {
        m.terminals
            .get(&exited_tid)
            .is_some_and(|t| t.state == TerminalState::Exited)
    });

    // Person closes stopped_tid, then core is immediately killed with SIGKILL.
    s.w.ok::<call::TerminalStop>(&Ref { id: stopped_tid });
    let pid = i32::try_from(s.core.pid()).unwrap();
    let data = s.data;
    drop(kept_screen);
    drop(stopped_screen);
    drop(exited_screen);
    drop(s.w);
    // SAFETY: `pid` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid, libc::SIGKILL) }, 0);
    assert!(!s.core.exit().success());

    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    w2.until("only kept agent resumed", |m| {
        m.sessions.get(&kept_sid).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && !sess.lost
                && sess.terminal_id == Some(kept_tid)
                && sess.resume.as_deref() == Some("handle-stay-1")
        })
    });
    assert_eq!(w2.ok::<call::CoreStatus>(&Empty {}).terminals, 1);
    assert_eq!(w2.model.terminals[&kept_tid].state, TerminalState::Running);
    assert_ne!(
        w2.model.terminals[&stopped_tid].state,
        TerminalState::Running
    );
    assert_eq!(w2.model.terminals[&exited_tid].state, TerminalState::Exited);

    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn core_dying_during_relaunch_does_not_relaunch_a_second_time() {
    use align52_proto::Empty;

    let data = Folder::new("relaunch-loop-guard");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let start_shell = || StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };

    let agent_tid = TerminalId::mint();
    let mut agent_screen = Screen::start(&s.core, agent_tid, Some(start_shell()));
    agent_screen.line("fixture event:ready:handle-loop-1 event:turn_started:loop-work wait");
    s.w.until("agent with handle running", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(agent_tid)
                && sess.resume.as_deref() == Some("handle-loop-1")
                && sess.state == SessionState::Working
        })
    });
    let sess_id =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(agent_tid))
            .unwrap()
            .id;

    let plain_tid = TerminalId::mint();
    let mut plain_screen = Screen::start(&s.core, plain_tid, Some(start_shell()));
    plain_screen.line("echo plain-before-loop");
    plain_screen.until("plain-before-loop");

    // Kill Core 1 with SIGKILL while both terminals are live.
    let pid1 = i32::try_from(s.core.pid()).unwrap();
    let data = s.data;
    drop(agent_screen);
    drop(plain_screen);
    drop(s.w);
    // SAFETY: `pid1` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid1, libc::SIGKILL) }, 0);
    assert!(!s.core.exit().success());

    // Start Core 2 with a relaunch gate so we can kill it mid-relaunch
    // (after marking the attempt and reopening, before clearing the manifest).
    let gate_path = data.0.join("relaunch.gate");
    let ready_path = gate_path.with_extension("ready");
    let gate_file = std::fs::File::create(&gate_path).unwrap();
    gate_file.lock().unwrap();
    let gate_str = gate_path.to_str().unwrap();
    let env2 = [
        ("SHELL", "/bin/sh"),
        ("PATH", path.to_str().unwrap()),
        ("ALIGN52_FIXTURE_RELAUNCH_GATE", gate_str),
    ];
    let mut core2 = Core::start_env(&data.0, &[], &env2);
    let waited = Instant::now();
    while !ready_path.exists() {
        assert!(
            waited.elapsed() < watchdog::PATIENCE,
            "core2 never reached relaunch gate"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let pid2 = i32::try_from(core2.pid()).unwrap();
    // SAFETY: `pid2` is this test's own core child process.
    assert_eq!(unsafe { libc::kill(pid2, libc::SIGKILL) }, 0);
    assert!(!core2.exit().success());
    drop(gate_file);

    // Core 3 must see the marked attempt, clear the manifest, and relaunch nothing.
    let core3 = Core::start_env(&data.0, &[], &env);
    let mut w3 = core3.watch();
    w3.sync();
    assert_eq!(w3.ok::<call::CoreStatus>(&Empty {}).terminals, 0);
    assert_eq!(w3.model.terminals[&agent_tid].state, TerminalState::Lost);
    assert_eq!(w3.model.terminals[&plain_tid].state, TerminalState::Lost);
    let sess = w3.model.session(sess_id);
    assert_eq!(sess.state, SessionState::Ended);
    assert!(sess.lost);
    assert!(!data.0.join("relaunch.json").exists());

    drop(w3);
    core3.stop();
}

#[test]
fn align52_bin_bins_agent_pages_and_pieces_with_reason_and_refuses_person_pages() {
    use align52_proto::{EditPage, ListPages, PageEdit, PagePlace, PageState, ReadRecord};

    let mut s = Scene::new("agent-bin");
    let dir = PathBuf::from(&s.w.model.projects[&s.project].folder);
    // Start the grace period before the agent writes either page. Obsolete
    // values sent by a previous window must not change either deadline.
    let settings = s.w.raw(
        "settings.project",
        serde_json::json!({
            "project_id":s.project, "set":{"agents_md":true, "draft_days":0, "bin_days":90}
        }),
    );
    assert!(matches!(settings, align52_proto::Outcome::Ok(_)));
    s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    let (_, _, key) = started(&mut s, "Clean up board");
    let mut c = s.core.device();

    // The person writes a note on the board.
    let id = c
        .call::<call::PagesEdit>(&EditPage {
            project_id: Some(s.project),
            edit: PageEdit::SaveNote {
                id: None,
                version: None,
                text: "Note colours\nDark ink.".into(),
                place: Some(PagePlace { x: 0, y: 0 }),
                on: None,
            },
        })
        .unwrap()
        .unwrap();
    assert_eq!(id, "note-colours");

    // An agent shows two pages (one with pieces).
    let mut show1 = role(&s.data.0, &key, &["show", "-", "--as", "login-flow"]);
    show1.current_dir(&dir);
    let out = run(show1, "<h1>Login flow</h1>");
    assert!(out.status.success(), "{}", text(&out.stderr));

    let mut show2 = role(&s.data.0, &key, &["show", "-", "--as", "export.html"]);
    show2.current_dir(&dir);
    let out = run(
        show2,
        r#"<div data-piece="old-table">Old</div><div data-piece="timeline">New</div>"#,
    );
    assert!(out.status.success(), "{}", text(&out.stderr));

    // The agent cannot bin or change the person's note; the refusal names it.
    for args in [
        &["bin", "note-colours"][..],
        &["note", "note-colours", "Mine now"],
    ] {
        let mut refuse = role(&s.data.0, &key, args);
        refuse.current_dir(&dir);
        let out = run(refuse, "");
        assert_eq!(out.status.code(), Some(1));
        assert!(
            text(&out.stderr).contains("Refused note-colours: made by the person."),
            "expected refusal naming note-colours, got: {}",
            text(&out.stderr)
        );
    }

    // The agent notes a decision on a piece; the note records its maker and sits on that piece.
    let mut note = role(
        &s.data.0,
        &key,
        &[
            "note",
            "export-html/timeline",
            "Timeline first\nThe table stays below it.",
        ],
    );
    note.current_dir(&dir);
    let out = run(note, "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert_eq!(
        text(&out.stdout),
        "Noted timeline-first on export-html/timeline.\n"
    );
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    const DAY: u64 = 86_400_000;
    let draft = listed
        .pages
        .iter()
        .find(|p| p.name == "login-flow")
        .unwrap();
    assert_eq!(
        listed.tidy.as_ref().unwrap().due["login-flow"].get(),
        draft.time.get() + 14 * DAY
    );
    let noted = listed
        .notes
        .iter()
        .find(|n| n.id == "timeline-first")
        .unwrap();
    assert_eq!(noted.maker.agent, "claude");
    assert!(noted.maker.session.is_some());
    assert_eq!(noted.on.as_deref(), Some("export-html/timeline"));
    // The next agent reads the note with what it is on.
    let mut read = role(&s.data.0, &key, &["read", "export-html"]);
    read.current_dir(&dir);
    let out = run(read, "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert!(
        text(&out.stdout).contains(
            r#"timeline-first (note by claude, on export-html/timeline): "Timeline first\nThe table stays below it.""#
        ),
        "{}",
        text(&out.stdout)
    );

    // Agent bins an agent page and an agent piece with --why.
    let mut bin = role(
        &s.data.0,
        &key,
        &[
            "bin",
            "login-flow",
            "export-html/old-table",
            "--why",
            "Replaced by login-flow-2",
        ],
    );
    bin.current_dir(&dir);
    let out = run(bin, "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    let stdout = text(&out.stdout);
    assert!(
        stdout.contains("login-flow") && stdout.contains("page"),
        "{stdout}"
    );
    assert!(
        stdout.contains("export-html/old-table") && stdout.contains("piece"),
        "{stdout}"
    );

    // Device sees binned metadata (who, session, reason) and bin_disk; agent's read hides them.
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    let login = listed
        .pages
        .iter()
        .find(|p| p.name == "login-flow")
        .unwrap();
    assert_eq!(login.state, PageState::IdeaBin);
    let info = login.binned.as_ref().unwrap();
    assert_eq!(info.by.agent, "claude");
    assert!(info.by.session.is_some());
    assert_eq!(info.reason.as_deref(), Some("Replaced by login-flow-2"));
    assert_eq!(
        listed.tidy.as_ref().unwrap().due["login-flow"].get(),
        info.at.get() + 30 * DAY
    );
    assert!(listed.bin_disk.is_some());

    let export = listed
        .pages
        .iter()
        .find(|p| p.name == "export-html")
        .unwrap();
    let old = export
        .pieces
        .iter()
        .find(|p| p.name == "old-table")
        .unwrap();
    assert_eq!(old.state, PageState::IdeaBin);
    assert_eq!(
        old.binned.as_ref().unwrap().reason.as_deref(),
        Some("Replaced by login-flow-2")
    );

    let mut read = role(&s.data.0, &key, &["read"]);
    read.current_dir(&dir);
    let out = run(read, "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert!(!text(&out.stdout).contains("login-flow"));

    // Record lines carry who, "moved to the idea bin", thing, and reason.
    let rec = s.w.ok::<call::PagesRecord>(&ReadRecord {
        project_id: Some(s.project),
        before: None,
        decisions: false,
    });
    assert!(rec.lines.iter().any(|r| {
        r.who == "claude"
            && r.action == "moved to the idea bin"
            && r.thing == "login-flow"
            && r.reason.as_deref() == Some("Replaced by login-flow-2")
    }));
    s.core.stop();
}

#[cfg(unix)]
#[test]
fn session_resume_reopens_exited_terminal_and_mints_new_one_when_shell_is_running_or_missing() {
    use align52_proto::{Ref, Rev, Session, Time};

    let data = Folder::new("session-resume-ok");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    std::fs::copy(EXE, real.join("fixture-agent")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app");
    let sub = dir.join("nested");
    std::fs::create_dir_all(&sub).unwrap();
    let sub_canonical = std::fs::canonicalize(&sub).unwrap();

    let start_shell = StartTerminal {
        project: Some(project),
        argv: Vec::new(),
        title: None,
        agent: None,
    };

    // 1. Adopted agent in a subfolder exits, then its shell exits: session.resume reopens the same terminal id.
    let t1 = TerminalId::mint();
    let mut screen1 = Screen::start(&s.core, t1, Some(start_shell.clone()));
    screen1.line(
        "cd nested && echo kept-scrollback && fixture event:ready:handle-resume-1 event:turn_started:nested-task wait",
    );
    screen1.until("kept-scrollback");
    s.w.until("first session active with handle", |m| {
        m.sessions.values().any(|sess| {
            sess.terminal_id == Some(t1)
                && sess.resume.as_deref() == Some("handle-resume-1")
                && sess.state == SessionState::Working
        })
    });
    let s1 =
        s.w.model
            .sessions
            .values()
            .find(|sess| sess.terminal_id == Some(t1))
            .unwrap()
            .id;
    screen1.line("exit:0");
    s.w.until("first session exited cleanly", |m| {
        m.session(s1).state == SessionState::Ended && !m.session(s1).lost
    });
    screen1.line("exit");
    s.w.until("first terminal exited", |m| {
        m.terminals[&t1].state == TerminalState::Exited
    });
    drop(screen1);

    // The resumed agent reads the saved environment through the shim. The shell
    // receives only the ordinary resume command, including in its scrollback.
    let secret = align52_proto::Uuid::new_v4().to_string();
    let command = align52_proto::AgentCommand {
        agent: "fixture".into(),
        command: format!("RESUME_ROUTE='{secret} two' fixture-agent"),
    };
    s.w.ok::<call::Put>(&align52_proto::Put {
        target: align52_proto::PutTarget::Prefs(align52_proto::PrefPatch::AgentCommands(vec![
            command,
        ])),
        if_rev: None,
    });
    let resumed_t1 = s.w.ok::<call::SessionResume>(&Ref { id: s1 });
    assert_eq!(resumed_t1, t1, "reopens exited terminal in place");
    // A second resume while the first is still awaiting adoption or already live is refused.
    let dup = s.w.refused::<call::SessionResume>(&Ref { id: s1 });
    assert_eq!(dup.code, Code::Conflict);

    s.w.until("first session resumed as same id", |m| {
        m.sessions.get(&s1).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && sess.terminal_id == Some(t1)
                && sess.resume.as_deref() == Some("handle-resume-1")
                && sess.name.as_deref() == Some("nested-task")
                && sess.turn == 1
                && sess.adopted
        })
    });
    assert_eq!(
        std::fs::canonicalize(&s.w.model.session(s1).cwd).unwrap(),
        sub_canonical
    );
    let mut reopened1 = Screen::open(&s.core, t1);
    reopened1.until("kept-scrollback");
    reopened1.until("--resume handle-resume-1");
    reopened1.line("present:RESUME_ROUTE");
    reopened1.until("variable present: true");
    assert!(!reopened1.text().contains(&secret));
    assert!(!s.w.model.stored().to_string().contains(&secret));

    // 2. Exit the agent while leaving its shell running: session.resume mints a fresh terminal id.
    reopened1.line("exit:0");
    s.w.until("first session ended with shell still alive", |m| {
        m.session(s1).state == SessionState::Ended
            && m.terminals[&t1].state == TerminalState::Running
    });
    let t2 = s.w.ok::<call::SessionResume>(&Ref { id: s1 });
    assert_ne!(t2, t1, "must not hijack a still-running shell");
    s.w.until("first session adopted into fresh terminal", |m| {
        m.sessions.get(&s1).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && sess.terminal_id == Some(t2)
                && sess.resume.as_deref() == Some("handle-resume-1")
        })
    });
    // Original shell stayed alive and untouched.
    reopened1.line("echo original-shell-ok");
    reopened1.until("original-shell-ok");
    let mut screen2 = Screen::open(&s.core, t2);
    screen2.until("--resume handle-resume-1");
    drop(reopened1);
    drop(screen2);
    let data = s.data;
    drop(s.w);
    s.core.stop();

    // 3. Ended session whose terminal_id is None: opens a new terminal and resumes as the same session.
    let detached = SessionId::mint();
    {
        let (mut store, _) = align52_core::store::Store::open(
            &data.0.join("core.db"),
            Time::new(1_000_000).unwrap(),
        )
        .unwrap();
        let mut tx = store.begin().unwrap();
        tx.insert_session(&Session {
            id: detached,
            rev: Rev::ZERO,
            project_id: project,
            agent: "fixture".into(),
            terminal_id: None,
            adopted: false,
            state: SessionState::Ended,
            thought_id: None,
            turn: 2,
            resume: Some("handle-detached-3".into()),
            name: Some("detached-work".into()),
            named_at: None,
            model: None,
            cwd: dir.to_string_lossy().into_owned(),
            exit: Some(0),
            error: None,
            lost: false,
            activity: Vec::new(),
            sandbox_ask: None,
        })
        .unwrap();
        tx.commit().unwrap();
    }
    let core2 = Core::start_env(&data.0, &[], &env);
    let mut w2 = core2.watch();
    let t3 = w2.ok::<call::SessionResume>(&Ref { id: detached });
    w2.until("detached session adopted into new terminal", |m| {
        m.sessions.get(&detached).is_some_and(|sess| {
            sess.state == SessionState::Idle
                && sess.terminal_id == Some(t3)
                && sess.resume.as_deref() == Some("handle-detached-3")
                && sess.name.as_deref() == Some("detached-work")
                && sess.turn == 2
        })
    });
    let mut screen3 = Screen::open(&core2, t3);
    screen3.until("--resume handle-detached-3");
    drop(screen3);
    drop(w2);
    core2.stop();
}

#[cfg(unix)]
#[test]
fn session_resume_refuses_unresumable_sessions_clearly() {
    use align52_proto::{CloseProject, Ref, Rev, Session, Time};

    let data = Folder::new("session-resume-refuse");
    let real = data.0.join("real");
    std::fs::create_dir_all(&real).unwrap();
    std::fs::copy(EXE, real.join("fixture")).unwrap();
    std::fs::copy(EXE, real.join("fixture-agent")).unwrap();
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path =
        std::env::join_paths([real].into_iter().chain(std::env::split_paths(&inherited))).unwrap();
    let env = [("SHELL", "/bin/sh"), ("PATH", path.to_str().unwrap())];

    let s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let project = s.project;
    let dir = s.data.0.join("app").to_string_lossy().into_owned();
    let data = s.data;
    drop(s.w);
    s.core.stop();

    let make = |agent: &str, resume: Option<&str>| Session {
        id: SessionId::mint(),
        rev: Rev::ZERO,
        project_id: project,
        agent: agent.into(),
        terminal_id: None,
        adopted: false,
        state: SessionState::Ended,
        thought_id: None,
        turn: 1,
        resume: resume.map(str::to_owned),
        name: Some("test".into()),
        named_at: None,
        model: None,
        cwd: dir.clone(),
        exit: Some(0),
        error: None,
        lost: false,
        activity: Vec::new(),
        sandbox_ask: None,
    };

    let no_handle = make("fixture", None);
    let blank_handle = make("fixture", Some("   "));
    let silent = make("fixture-silent", Some("h-silent"));
    let valid = make("fixture", Some("h-valid"));
    let unknown_agent = make("no-such-agent", Some("h-x"));
    {
        let (mut store, _) = align52_core::store::Store::open(
            &data.0.join("core.db"),
            Time::new(1_000_000).unwrap(),
        )
        .unwrap();
        let mut tx = store.begin().unwrap();
        for row in [&no_handle, &blank_handle, &silent, &valid, &unknown_agent] {
            tx.insert_session(row).unwrap();
        }
        tx.commit().unwrap();
    }

    let core = Core::start_env(&data.0, &[], &env);
    let mut w = core.watch();

    // Start a real running session to verify Conflict on live sessions.
    let run_tid = TerminalId::mint();
    let mut run_screen = Screen::start(
        &core,
        run_tid,
        Some(StartTerminal {
            project: Some(project),
            argv: Vec::new(),
            title: None,
            agent: None,
        }),
    );
    run_screen.line("fixture event:ready:h-run wait");
    w.until("running session ready", |m| {
        m.sessions
            .values()
            .any(|sess| sess.terminal_id == Some(run_tid) && sess.state == SessionState::Idle)
    });
    let running_id = w
        .model
        .sessions
        .values()
        .find(|sess| sess.terminal_id == Some(run_tid))
        .unwrap()
        .id;

    assert_eq!(
        w.refused::<call::SessionResume>(&Ref {
            id: SessionId::mint()
        })
        .code,
        Code::Gone
    );
    let err = w.refused::<call::SessionResume>(&Ref { id: running_id });
    assert_eq!(err.code, Code::Conflict);
    assert!(err.message.contains("already running"), "{}", err.message);

    for sid in [no_handle.id, blank_handle.id] {
        let err = w.refused::<call::SessionResume>(&Ref { id: sid });
        assert_eq!(err.code, Code::Failed);
        assert!(err.message.contains("resume handle"), "{}", err.message);
    }

    let err = w.refused::<call::SessionResume>(&Ref { id: silent.id });
    assert_eq!(err.code, Code::Failed);
    assert!(err.message.contains("cannot resume"), "{}", err.message);

    let err = w.refused::<call::SessionResume>(&Ref {
        id: unknown_agent.id,
    });
    assert_eq!(err.code, Code::Failed);

    // Closing the project refuses resume with Conflict.
    drop(run_screen);
    w.ok::<call::ProjectClose>(&CloseProject {
        id: project,
        stop: true,
    });
    let err = w.refused::<call::SessionResume>(&Ref { id: valid.id });
    assert_eq!(err.code, Code::Conflict);
    assert!(err.message.contains("closed"), "{}", err.message);
    drop(w);
    core.stop();

    // Uninstalled agent (PATH without fixture-agent) is refused clearly.
    let data2 = Folder::new("session-resume-uninstalled");
    let empty_bin = data2.0.join("empty");
    std::fs::create_dir_all(&empty_bin).unwrap();
    let env2 = [("SHELL", "/bin/sh"), ("PATH", empty_bin.to_str().unwrap())];
    let s2 = Scene::on(Core::start_env(&data2.0, &[], &env2), data2);
    let project2 = s2.project;
    let dir2 = s2.data.0.join("app").to_string_lossy().into_owned();
    let data2 = s2.data;
    drop(s2.w);
    s2.core.stop();
    let uninstalled = Session {
        id: SessionId::mint(),
        rev: Rev::ZERO,
        project_id: project2,
        agent: "fixture".into(),
        terminal_id: None,
        adopted: false,
        state: SessionState::Ended,
        thought_id: None,
        turn: 1,
        resume: Some("h-uninstalled".into()),
        name: Some("test".into()),
        named_at: None,
        model: None,
        cwd: dir2,
        exit: Some(0),
        error: None,
        lost: false,
        activity: Vec::new(),
        sandbox_ask: None,
    };
    {
        let (mut store, _) = align52_core::store::Store::open(
            &data2.0.join("core.db"),
            Time::new(1_000_000).unwrap(),
        )
        .unwrap();
        let mut tx = store.begin().unwrap();
        tx.insert_session(&uninstalled).unwrap();
        tx.commit().unwrap();
    }
    let core2 = Core::start_env(&data2.0, &[], &env2);
    let mut w2 = core2.watch();
    let err = w2.refused::<call::SessionResume>(&Ref { id: uninstalled.id });
    assert_eq!(err.code, Code::Failed);
    assert!(err.message.contains("not installed"), "{}", err.message);
    drop(w2);
    core2.stop();
}

#[test]
fn align52_chosen_marks_draft_records_and_updates_note_refuses_truth_and_bin_and_builds_to_truth() {
    use align52_proto::{ListPages, PageState};

    let mut s = Scene::new("agent-chosen");
    let dir = PathBuf::from(&s.w.model.projects[&s.project].folder);
    let (_, _, key) = started(&mut s, "Build board buckets");

    let run_cli = |args: &[&str], stdin: &str| {
        let mut cmd = role(&s.data.0, &key, args);
        cmd.current_dir(&dir);
        run(cmd, stdin)
    };

    // Show a parent page, a draft shown --on the parent, and a draft to bin.
    let out = run_cli(
        &["show", "-", "--in", "app", "--as", "overview"],
        "# Overview\nMain board.",
    );
    assert!(out.status.success(), "{}", text(&out.stderr));
    let out = run_cli(
        &[
            "show",
            "-",
            "--in",
            "app",
            "--as",
            "buckets",
            "--on",
            "app/overview",
        ],
        "<section data-piece=\"three\">Three buckets</section><section data-piece=\"flat\">Flat</section>",
    );
    assert!(out.status.success(), "{}", text(&out.stderr));
    let out = run_cli(
        &["show", "-", "--in", "app", "--as", "discarded"],
        "# Discarded\nOld idea.",
    );
    assert!(out.status.success(), "{}", text(&out.stderr));
    let out = run_cli(&["bin", "app/discarded", "--why", "Dropped"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));

    // Add an unrelated note on the draft to confirm chosen does not overwrite it.
    let out = run_cli(&["note", "app/buckets", "Keep compact cards"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));

    // Chosen from draft: sets state to Chosen, records note by calling agent, keeps --on link.
    let out = run_cli(&["chosen", "app/buckets", "Three buckets by state"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert!(
        text(&out.stdout).contains("app/buckets"),
        "{}",
        text(&out.stdout)
    );

    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    let buckets = listed
        .pages
        .iter()
        .find(|p| p.area.as_deref() == Some("app") && p.name == "buckets")
        .unwrap();
    assert_eq!(buckets.state, PageState::Chosen);
    assert_eq!(
        serde_json::to_value(buckets).unwrap()["state"],
        serde_json::json!("chosen")
    );
    assert_eq!(buckets.threads, ["app/overview"]);
    let chosen_id = buckets.chosen_note.clone().unwrap();
    let chosen_note = listed.notes.iter().find(|n| n.id == chosen_id).unwrap();
    assert_eq!(chosen_note.text, "Three buckets by state");
    assert_eq!(chosen_note.maker.agent, "claude");
    assert!(chosen_note.maker.session.is_some());
    assert_eq!(chosen_note.on.as_deref(), Some("app/buckets"));
    let other_note = listed
        .notes
        .iter()
        .find(|n| n.on.as_deref() == Some("app/buckets") && n.id != chosen_id)
        .unwrap();
    assert_eq!(other_note.text, "Keep compact cards");

    // Read (unqualified and named) lists the state word `chosen` and the recorded note.
    let out = run_cli(&["read"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    let read_all = text(&out.stdout);
    assert!(read_all.contains("app/buckets (chosen)"), "{read_all}");
    assert!(
        read_all.contains(r#"on app/buckets): "Three buckets by state""#),
        "{read_all}"
    );
    let out = run_cli(&["read", "app/buckets"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    let read_one = text(&out.stdout);
    assert!(read_one.contains("app/buckets (chosen)"), "{read_one}");
    assert!(
        read_one.contains(r#"on app/buckets): "Three buckets by state""#),
        "{read_one}"
    );

    // Chosen again updates the sentence in place without duplicating notes or touching other notes.
    let out = run_cli(
        &[
            "chosen",
            "app/buckets",
            "Waiting on you, Being built, and Built",
        ],
        "",
    );
    assert!(out.status.success(), "{}", text(&out.stderr));
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    let notes_on_buckets: Vec<_> = listed
        .notes
        .iter()
        .filter(|n| n.on.as_deref() == Some("app/buckets") && n.binned.is_none())
        .collect();
    assert_eq!(notes_on_buckets.len(), 2);
    let updated = notes_on_buckets.iter().find(|n| n.id == chosen_id).unwrap();
    assert_eq!(updated.text, "Waiting on you, Being built, and Built");
    assert_eq!(updated.maker.agent, "claude");
    assert!(updated.time >= other_note.time);
    let out = run_cli(&["read"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    let read_updated = text(&out.stdout);
    assert!(
        read_updated.contains("app/buckets (chosen)"),
        "{read_updated}"
    );
    assert!(
        read_updated.contains(r#"on app/buckets): "Waiting on you, Being built, and Built""#),
        "{read_updated}"
    );
    assert!(
        !read_updated.contains("Three buckets by state"),
        "{read_updated}"
    );

    // Refusal for IdeaBin: clear one-line error, state unchanged, no note added.
    let out = run_cli(&["chosen", "app/discarded", "Try anyway"], "");
    assert_eq!(out.status.code(), Some(1));
    let bin_err = text(&out.stderr);
    assert_eq!(bin_err.lines().count(), 1, "{bin_err}");
    assert!(bin_err.contains("idea bin"), "{bin_err}");
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    assert_eq!(
        listed
            .pages
            .iter()
            .find(|p| p.name == "discarded")
            .unwrap()
            .state,
        PageState::IdeaBin
    );
    assert!(
        !listed
            .notes
            .iter()
            .any(|n| n.on.as_deref() == Some("app/discarded"))
    );

    // Built from chosen moves to Truth and keeps the recorded note.
    let out = run_cli(&["built", "app/buckets"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    assert_eq!(
        listed
            .pages
            .iter()
            .find(|p| p.name == "buckets")
            .unwrap()
            .state,
        PageState::Truth
    );
    assert!(
        listed
            .notes
            .iter()
            .any(|n| n.id == chosen_id && n.text == "Waiting on you, Being built, and Built")
    );
    let out = run_cli(&["read"], "");
    assert!(out.status.success(), "{}", text(&out.stderr));
    assert!(text(&out.stdout).contains("app/buckets (truth)"));

    // Refusal for Truth: clear one-line error, state and note unchanged.
    let out = run_cli(&["chosen", "app/buckets", "Change after built"], "");
    assert_eq!(out.status.code(), Some(1));
    let truth_err = text(&out.stderr);
    assert_eq!(truth_err.lines().count(), 1, "{truth_err}");
    assert!(truth_err.contains("already built"), "{truth_err}");
    let listed = s.w.ok::<call::PagesList>(&ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    });
    assert_eq!(
        listed
            .pages
            .iter()
            .find(|p| p.name == "buckets")
            .unwrap()
            .state,
        PageState::Truth
    );
    assert_eq!(
        listed
            .notes
            .iter()
            .find(|n| n.id == chosen_id)
            .unwrap()
            .text,
        "Waiting on you, Being built, and Built"
    );

    s.core.stop();
}
