//! The adapter of OpenCode (design §7): what its plugin's payloads say in
//! the core's one vocabulary, what a hook that waited prints for the
//! plugin, its command lines, the file and the variable a run is given, and
//! detection. The payloads are what the plugin gave the hook in runs of
//! the real tool (OpenCode 2.3.0), kept in `tests/fixtures/agents/opencode`
//! with their ids replaced, so the suite needs no OpenCode. Its live run is
//! in `tests/live.rs`, ignored by default.

mod common;

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use align52_core::agents::{self, Agent, Heard, Run};
use align52_proto::{Ask, Event, QuestionSource, QuestionState, SessionEvent, SessionId};
use common::*;
use serde_json::{Value, json};

const TALK: &str = "ses_01fixture";

fn opencode() -> &'static dyn Agent {
    agents::find("opencode").unwrap()
}

fn recorded(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/agents/opencode")
        .join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn payload(name: &str) -> Vec<u8> {
    recorded(&format!("{name}.json"))
}

/// The same payload with a value changed, at a JSON pointer.
fn changed(name: &str, pointer: &str, value: Value) -> Vec<u8> {
    let mut p: Value = serde_json::from_slice(&payload(name)).unwrap();
    *p.pointer_mut(pointer).unwrap() = value;
    p.to_string().into_bytes()
}

fn heard(bytes: &[u8]) -> Option<Heard> {
    opencode().event(&[], bytes).unwrap()
}

fn event(name: &str) -> SessionEvent {
    match heard(&payload(name)) {
        Some(Heard::Event(e)) => e,
        other => panic!("{name}: {other:?}"),
    }
}

fn asked_from(bytes: &[u8]) -> Ask {
    match heard(bytes) {
        Some(Heard::Event(SessionEvent {
            event: Event::Question { question },
            ..
        })) => question,
        other => panic!("{other:?}"),
    }
}

fn run<'a>(prompt: &'a str, model: Option<&'a str>, resume: Option<&'a str>) -> Run<'a> {
    Run {
        session: SessionId::try_from(
            "01930000-0000-7000-8000-000000000001"
                .parse::<align52_proto::Uuid>()
                .unwrap(),
        )
        .unwrap(),
        cwd: Path::new("/tmp/project"),
        prompt,
        words: None,
        model,
        effort: None,
        resume,
        hook: Path::new("/opt/align52/align52"),
        home: Path::new("/data/agents/opencode"),
        allowed: &[],
        args: &[],
    }
}

#[test]
fn its_events_map_to_the_one_vocabulary() {
    // The plugin is set up: ready, before any session.
    let ready = event("ready");
    assert_eq!((ready.id.as_str(), &ready.event), ("ready", &Event::Ready));
    assert_eq!(ready.resume, None);
    // What a person tells it, at its start or typed in its terminal, opens
    // a turn with those words.
    let told = event("inbox-enqueued");
    let Event::TurnStarted {
        prompt: Some(prompt),
    } = &told.event
    else {
        panic!("{told:?}");
    };
    assert!(prompt.starts_with("Align52 test: run the shell command"));
    assert_eq!(told.resume.as_deref(), Some(TALK));
    // What a sub-agent brings back is given to it the same way, and is no
    // prompt.
    let brought = changed("inbox-enqueued", "/data/item/type", json!("synthetic"));
    assert!(heard(&brought).is_none());
    // Its work starts: the turn the prompt opened goes on, or one starts by
    // itself, as when a sub-agent it left at work is done.
    let started = event("execution-started");
    assert_eq!(started.event, Event::TurnStarted { prompt: None });
    // Each event has the id the server gave it and the session's, which
    // `--session` takes; it numbers no turns, and none is a sub-agent's.
    assert_eq!(started.id, "evt_01fixture");
    assert_eq!(started.resume.as_deref(), Some(TALK));
    assert_eq!((started.turn, started.subagent), (None, false));
    // A tool it runs, named by the plugin: the call itself names none.
    let shell = event("tool-called-shell");
    let text = "shell: echo Red".to_owned();
    assert_eq!(shell.event, Event::Activity { text });
    assert_eq!(shell.resume.as_deref(), Some(TALK));
    // Its question tool is no activity: the form it makes asks.
    assert!(heard(&payload("tool-called-question")).is_none());
    // The turn's end, with the last text it said.
    let finished = event("execution-succeeded");
    let answer = Some("You chose red, and the echo command confirmed it.".to_owned());
    assert_eq!(finished.event, Event::TurnFinished { answer });
    assert_eq!(finished.resume.as_deref(), Some(TALK));
    // A turn that said nothing has no answer.
    let mut silent: Value = serde_json::from_slice(&payload("execution-succeeded")).unwrap();
    silent.as_object_mut().unwrap().remove("text");
    let Some(Heard::Event(silent)) = heard(silent.to_string().as_bytes()) else {
        panic!("an event");
    };
    assert_eq!(silent.event, Event::TurnFinished { answer: None });
    // A failure says why in its first line; one without a message, as it is.
    let failed = event("execution-failed");
    let Event::TurnFailed { error: Some(why) } = &failed.event else {
        panic!("{failed:?}");
    };
    assert!(why.starts_with("Authentication Fails, Your api key: ****test is invalid"));
    let bare = changed("execution-failed", "/data/error", json!({ "type": "x" }));
    let Some(Heard::Event(bare)) = heard(&bare) else {
        panic!("an event");
    };
    let error = Some(r#"{"type":"x"}"#.to_owned());
    assert_eq!(bare.event, Event::TurnFailed { error });
    // Stopped by the person, or by a question they dismissed.
    assert_eq!(event("execution-interrupted").event, Event::TurnInterrupted);
    // Ended because a new prompt took its place: that prompt said so.
    let superseded = changed("execution-interrupted", "/data/reason", json!("superseded"));
    assert!(heard(&superseded).is_none());
    // Every event has its own id, so a repeat is ignored and the next is not.
    let ids: Vec<String> = [
        "inbox-enqueued",
        "execution-started",
        "tool-called-shell",
        "permission-replied",
        "form-replied",
        "execution-succeeded",
    ]
    .iter()
    .map(|name| event(name).id)
    .collect();
    let mut once = ids.clone();
    once.sort();
    once.dedup();
    assert_eq!(once.len(), ids.len(), "{ids:?}");
    assert_eq!(event("execution-started").id, started.id);
    // What the core keeps nothing of, and what is no payload at all.
    for other in [
        json!({ "id": "evt_1", "type": "session.text.ended", "data": { "sessionID": TALK } }),
        json!({ "id": "evt_1", "type": "session.execution.started" }),
        json!({ "type": "session.execution.started", "data": { "sessionID": TALK } }),
        json!({ "data": {} }),
    ] {
        assert!(heard(other.to_string().as_bytes()).is_none(), "{other}");
    }
    assert!(opencode().event(&[], b"not json").is_err());
}

#[test]
fn a_permission_request_is_noticed_and_closed_when_replied() {
    let request = payload("permission-asked");
    let ask = asked_from(&request);
    assert_eq!(ask.request, "per_01fixture");
    assert_eq!(ask.prompt, "OpenCode asks to run echo Red");
    assert_eq!(ask.source, Some(QuestionSource::Permission));
    // Another action names what it touches.
    let edit = changed("permission-asked", "/data/action", json!("edit"));
    assert_eq!(
        asked_from(&edit).prompt,
        "OpenCode asks to use edit: echo Red"
    );
    assert_eq!(event("permission-replied").event, Event::Continued);
}

#[test]
fn a_form_is_noticed_and_closed_when_replied_or_cancelled() {
    let form = payload("form-created");
    let ask = asked_from(&form);
    assert_eq!(ask.request, "frm_01fixture");
    assert_eq!(ask.prompt, "Do you prefer red or blue?");
    assert_eq!(ask.source, None);
    let field = json!({ "key": "ok", "title": "Go on?", "type": "boolean" });
    let yes_or_no = changed("form-created", "/data/form/fields", json!([field]));
    assert_eq!(asked_from(&yes_or_no).prompt, "Go on?");
    assert_eq!(event("form-replied").event, Event::Continued);
    assert_eq!(event("form-cancelled").event, Event::Continued);
}

#[test]
fn a_form_with_several_questions_is_noticed() {
    let several = event("form-created-several");
    assert_eq!(several.id, "evt_01fixture");
    assert_eq!(several.resume.as_deref(), Some(TALK));
    let Event::Question { question } = several.event else {
        panic!("{several:?}");
    };
    assert_eq!(question.request, "frm_01fixture");
    assert_eq!(question.prompt, "What is your favourite colour?");
    // So is one question with several answers.
    let form = payload("form-created-several");
    let mut one: Value = serde_json::from_slice(&form).unwrap();
    one["data"]["form"]["fields"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let Some(Heard::Event(many)) = heard(one.to_string().as_bytes()) else {
        panic!("noticed in the terminal");
    };
    assert!(matches!(many.event, Event::Question { .. }));
}

#[test]
fn it_runs_with_a_server_of_its_own_and_its_plugin_named_by_a_variable() {
    let agent = opencode();
    assert_eq!(
        (agent.id(), agent.name(), agent.program()),
        ("opencode", "OpenCode", "opencode")
    );
    // A new run: a server of its own, which ends with its terminal, and
    // the prompt as one argument, so that it may begin with a dash. Its
    // interface takes no model.
    let argv = agent.launch(&run("--fix it", Some("deepseek/deepseek-flash"), None));
    assert_eq!(argv, ["opencode", "--standalone", "--prompt=--fix it"]);
    // A resumed run continues the session.
    let argv = agent.launch(&run("Go on", None, Some("ses_abc")));
    assert_eq!(
        argv,
        [
            "opencode",
            "--standalone",
            "--session",
            "ses_abc",
            "--prompt=Go on"
        ]
    );
    // Typed by hand it gets no argument: the server is the person's choice.
    let (exe, home) = (
        Path::new("/opt/align52/align52"),
        Path::new("/data/agents/opencode"),
    );
    assert!(agent.attach(exe, home).is_empty());
    assert!(agent.probe(exe, Path::new("/y"), None).is_none());
    // The plugin is one file in Align52's folder, the part OpenCode's
    // terminal interface loads, and runs this program's hook.
    let space = Path::new("/Applications/Align52/it's \"align52\"");
    let files = agent.files(space);
    let [(path, plugin), (server_path, server)] = files.as_slice() else {
        panic!("one file: {files:?}");
    };
    assert_eq!(*path, "plugin/tui.js");
    assert_eq!(*server_path, "board/server.js");
    assert!(server.contains("ctx.session.hook"));
    assert!(plugin.contains(r#"const ALIGN52 = "/Applications/Align52/it's \"align52\"";"#));
    assert!(!plugin.contains("@ALIGN52@"));
    assert!(plugin.contains(r#"spawn(ALIGN52, ["hook", "opencode"]"#));
    // Every event the adapter reads is one the plugin gives the hook.
    for kind in [
        "session.inbox.enqueued",
        "session.execution.started",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.tool.called",
        "permission.asked",
        "permission.replied",
        "form.created",
        "form.replied",
        "form.cancelled",
    ] {
        assert!(plugin.contains(&format!("\"{kind}\"")), "{kind}");
    }
    // Its folder is named for the run by the variable OpenCode lays over
    // the person's own settings of its interface: nothing of theirs is
    // written.
    let env = agent.environment(exe, Path::new("/data dir/agents/opencode"));
    let [(name, value), (server_name, server_config)] = env.as_slice() else {
        panic!("one variable: {env:?}");
    };
    assert_eq!(*name, "OPENCODE_CLI_CONFIG_CONTENT");
    assert_eq!(*server_name, "OPENCODE_CONFIG_CONTENT");
    assert!(server_config.contains("board"));
    let settings: Value = serde_json::from_str(value).unwrap();
    // As this system writes the path of a folder in it.
    let folder = Path::new("/data dir/agents/opencode").join("plugin");
    assert_eq!(settings, json!({ "plugins": [folder.to_string_lossy()] }));
    let caps = agent.caps();
    assert!(caps.events && caps.resume);
    // It shows nothing to wait on before it is ready: it asks for no trust
    // in a folder and runs signed out, on the models it offers for free.
    assert!(agents::Watch::new(agent.prompts()).is_none());
    // It answers no question without a session: `opencode run` keeps one
    // in the person's store, so it places no thought.
    assert_eq!(
        agent.told("Brief.", "my words"),
        agents::find("agy").unwrap().told("Brief.", "my words")
    );
}

#[test]
fn it_is_signed_in_when_it_lists_an_account() {
    let detect = opencode().detect();
    assert_eq!(detect.version, ["--version"]);
    assert_eq!(
        (detect.version_of)("opencode v2.3.0\n").as_deref(),
        Some("2.3.0")
    );
    assert_eq!(
        detect.account,
        ["auth", "list", "--standalone", "--format", "json"]
    );
    // What it listed, with the account's own id and label replaced: the
    // integration's name is all that is kept.
    let listed = String::from_utf8(recorded("auth-list.json")).unwrap();
    assert_eq!(
        (detect.account_of)(Some(0), &listed),
        (Some(true), Some("OpenCode Console".into()))
    );
    // No account says nothing either way: it runs without one. Neither
    // does a failure, or an integration with no connection.
    let unconnected = r#"[{"id":"opencode","name":"OpenCode Console","connections":[]}]"#;
    for (code, out) in [
        (Some(0), "[]\n"),
        (Some(0), unconnected),
        (Some(1), listed.as_str()),
        (Some(0), "No authenticated integrations\n"),
        (None, ""),
    ] {
        assert_eq!((detect.account_of)(code, out), (None, None), "{out}");
    }
}

// Through the binary.

#[test]
fn its_hook_reports_the_form_at_once_and_closes_on_reply() {
    let mut s = Scene::new("oc");
    let (_, session, mut agent) = s.launch_as("tidy up", Some("opencode"));
    let log = s.log();
    let launched = log.launched.iter().find(|l| l.session == session);
    let token = launched.unwrap().token.clone();
    let socket = s.data.0.join("core.sock");
    let run_hook = |bytes: &[u8]| {
        let mut hook = Command::new(EXE);
        hook.args(["hook", "opencode"])
            .env("ALIGN52_SOCKET", &socket)
            .env(
                "ALIGN52_TOKEN",
                serde_json::to_value(&token).unwrap().as_str().unwrap(),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let mut child = hook.spawn().unwrap();
        child.stdin.take().unwrap().write_all(bytes).unwrap();
        child.wait_with_output().unwrap()
    };
    let out = run_hook(&payload("form-created"));
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty());
    let q = s.shown();
    let asked = s.w.model.question(q).clone();
    assert_eq!(asked.prompt, "Do you prefer red or blue?");
    assert_eq!(asked.state, QuestionState::Open);
    let out = run_hook(&payload("form-replied"));
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty());
    s.w.until("replied in its terminal", |m| {
        m.question(q).state == QuestionState::Answered && m.question(q).answered.is_some()
    });
    agent.sync();
}
