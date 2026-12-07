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
    Adopt, AnswerQuestion, Auth, Capture, Control, Event as Said, Frame, Hello, Mode, QuestionId,
    Reason, Ref, Response, Role, Secret, Session, SessionEvent, SessionId, SessionState, ShimHold,
    Status, TerminalKind, ThoughtId, VERSION, Versions,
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

fn answer(s: &mut Scene, id: QuestionId, response: Response) {
    s.w.ok::<call::QuestionAnswer>(&AnswerQuestion { id, response });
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

fn waiting(request: &str, choices: &[&str]) -> String {
    let question = serde_json::json!({
        "request": request, "kind": "choice", "choices": choices, "prompt": "Which?"
    });
    serde_json::json!({ "id": request, "kind": "question", "question": question, "wait": true })
        .to_string()
}

#[test]
fn a_hook_reports_or_waits_and_prints_its_adapters_reply() {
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

    let mut waiter = hook();
    waiter.stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut child = waiter.spawn().unwrap();
    let payload = waiting("tool-7", &["keep", "drop"]);
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.as_bytes())
        .unwrap();
    let q = s.shown();
    assert_eq!(s.w.model.question(q).prompt, "Which?");
    answer(&mut s, q, Response::Choice { choice: 1 });
    let out = child.wait_with_output().unwrap();
    assert_eq!(
        (out.status.code(), text(&out.stdout)),
        (Some(0), "drop\n".into())
    );
    s.w.until("the receipt", |m| {
        m.question(q)
            .answer
            .as_ref()
            .is_some_and(|a| a.delivered.is_some())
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
/// of them share the machine. A burst asks whether one core lets 200 clients
/// in within their 5 s; while another test starts thousands of processes
/// beside it on a small machine (the hosted Mac in CI), the processor is
/// what keeps them waiting, not the core.
static MACHINE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The machine to this test alone, among those that hold [`MACHINE`].
fn alone() -> std::sync::MutexGuard<'static, ()> {
    MACHINE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Spawns every command at once, as a burst of hooks does, and returns
/// their outputs.
fn burst(commands: Vec<Command>) -> Vec<Output> {
    let children: Vec<Child> = commands
        .into_iter()
        .map(|mut c| {
            c.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            c.spawn().unwrap()
        })
        .collect();
    children
        .into_iter()
        .map(|c| c.wait_with_output().unwrap())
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
            c
        })
        .collect();
    let outs = burst(commands);
    for (i, out) in outs.iter().enumerate() {
        assert!(out.status.success(), "{i}: {}", text(&out.stderr));
        assert!(text(&out.stdout).contains(&format!("\n{i}\n")), "{i}");
        assert_eq!(text(&out.stderr), "", "{i}");
    }
    // Some adopted their agent, which then ran with its hooks.
    assert!(outs.iter().any(|out| got(out).contains("--hook")));
    let starts = std::fs::read_to_string(data.0.join("starts")).unwrap();
    assert_eq!(starts.lines().count(), 1, "{starts}");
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
            let on = level != BoardLevel::Off;
            let agents_text = std::fs::read_to_string(root.join("AGENTS.md")).unwrap();
            let claude_path = root.join("CLAUDE.md");
            if on {
                let expected_agents = align52_core::plan_runs::standing(&[]);
                let expected_claude = align52_core::plan_runs::standing_for("CLAUDE.md", &[]);
                assert!(agents_text.contains(&expected_agents), "{agent}: AGENTS.md");
                assert!(
                    !agents_text.contains(align52_core::plan_runs::CLAUDE_BOARD),
                    "{agent}: AGENTS.md must not carry Claude artifact line"
                );
                let claude_text = std::fs::read_to_string(&claude_path).unwrap();
                assert!(claude_text.contains(&expected_claude), "{agent}: CLAUDE.md");
            } else {
                assert!(
                    !agents_text.contains("align52 show"),
                    "{agent}: AGENTS.md off"
                );
                assert!(
                    !claude_path.exists(),
                    "{agent}: CLAUDE.md removed when empty"
                );
            }
            for name in hooks.iter().chain(&grants) {
                assert_eq!(root.join(name).is_file(), on, "{name}");
            }
            if on {
                for file in &hooks[..3] {
                    let contents = std::fs::read_to_string(root.join(file)).unwrap();
                    assert_eq!(contents.contains("PreToolUse"), on, "{file}");
                }
                for file in &hooks[3..] {
                    let contents = std::fs::read_to_string(root.join(file)).unwrap();
                    assert_eq!(contents.contains("const watchShell = true;"), on, "{file}");
                }
            }
            std::fs::write(root.join("timer.ts"), "same").unwrap();
            hook(&begin);
            std::fs::write(root.join("timer.ts"), "same").unwrap();
            hook(&write);
            assert!(hook(&end).is_empty(), "{agent}: unchanged bytes");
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
                proc.current_dir(&dir).env("ALIGN52_PAGES_EXE", EXE);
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
        align52_core::project_guide::KIT_CSS
    );
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/guide.md")).unwrap(),
        align52_core::project_guide::guide()
    );
    let expected_agents = format!(
        "Personal rules.\n<!-- align52:project -->\n{}\n<!-- /align52:project -->\n",
        align52_core::plan_runs::standing(&[])
    );
    let expected_claude = format!(
        "Claude rules.\n<!-- align52:project -->\n{}\n<!-- /align52:project -->\n",
        align52_core::plan_runs::standing_for("CLAUDE.md", &[])
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        expected_agents
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        expected_claude
    );

    // Simulate an upgrade over stale managed files and stale blocks.
    std::fs::write(dir.join(".align52/kit.css"), "/* stale */").unwrap();
    std::fs::write(dir.join(".align52/guide.md"), "# stale").unwrap();
    std::fs::write(
        dir.join("AGENTS.md"),
        "Personal rules.\n<!-- align52:project -->\nstale\n<!-- /align52:project -->\n",
    )
    .unwrap();
    set(&mut scene, BoardLevel::Remind);
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/kit.css")).unwrap(),
        align52_core::project_guide::KIT_CSS
    );
    assert_eq!(
        std::fs::read_to_string(dir.join(".align52/guide.md")).unwrap(),
        align52_core::project_guide::guide()
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        expected_agents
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
    assert_eq!(css.bytes, align52_core::project_guide::KIT_CSS.as_bytes());
    assert!(
        std::fs::read_to_string(dir.join("CLAUDE.md"))
            .unwrap()
            .contains("Existing areas: design.")
    );

    // Off removes managed blocks (preserving personal lines) and keeps guide.md and kit.css.
    set(&mut scene, BoardLevel::Off);
    assert_eq!(
        std::fs::read_to_string(dir.join("AGENTS.md")).unwrap(),
        "Personal rules.\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
        "Claude rules.\n"
    );
    assert!(dir.join(".align52/guide.md").is_file());
    assert!(dir.join(".align52/kit.css").is_file());
    scene.core.stop();
}
