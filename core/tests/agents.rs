//! The adapters of Claude Code, Codex and Antigravity (design §7, §14 D):
//! what their hooks say in the core's one vocabulary, what a hook that
//! waited prints for each, their command lines, Codex's hook-trust probe
//! and detection. The payloads are recorded from the real tools (Claude
//! Code 2.1.326, Codex 0.169.0, Antigravity 1.5.11) in
//! `tests/fixtures/agents/`, with paths, ids and anything personal
//! replaced, so the suite needs none of the tools. The live runs are in
//! `tests/live.rs`, ignored by default.
//!
//! The adapters are pure functions, called here as the `align52 hook` role
//! calls them; the tests after them go through the binary: a hook that
//! waits on the core, the agent a capture names, detection and a run whose
//! agent needs a check before it starts.

mod common;

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use align52_core::agents::{self, Heard, Run};
use align52_proto::call;
use align52_proto::{
    Agents, Answer, Ask, Capture, DetectAgents, Event, Mode, QuestionKind, Response, SessionEvent,
    SessionId, Status, Time,
};
use common::*;
use serde_json::{Value, json};

fn payload(agent: &str, name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/agents")
        .join(agent)
        .join(format!("{name}.json"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The same payload with fields changed.
fn changed(agent: &str, name: &str, fields: Value) -> Vec<u8> {
    let mut p: Value = serde_json::from_slice(&payload(agent, name)).unwrap();
    for (key, value) in fields.as_object().unwrap() {
        p[key] = value.clone();
    }
    p.to_string().into_bytes()
}

fn heard(agent: &str, bytes: &[u8]) -> Option<Heard> {
    let adapter = agents::find(agent).unwrap();
    adapter.event(&[], bytes).unwrap()
}

fn event(agent: &str, name: &str) -> SessionEvent {
    match heard(agent, &payload(agent, name)) {
        Some(Heard::Event(e)) => e,
        other => panic!("{agent} {name}: {other:?}"),
    }
}

fn waits(agent: &str, name: &str) -> Ask {
    match heard(agent, &payload(agent, name)) {
        Some(Heard::Wait(ask)) => ask,
        other => panic!("{agent} {name}: {other:?}"),
    }
}

fn reply(agent: &str, bytes: &[u8], response: Response) -> Option<Value> {
    let answer = Answer {
        response,
        device_id: None,
        created: Time::ZERO,
        delivered: None,
    };
    let adapter = agents::find(agent).unwrap();
    let out = adapter.reply(&[], bytes, &answer)?;
    Some(serde_json::from_str(&out).unwrap())
}

const SESSION: &str = "00000000-0000-4000-8000-000000000001";
const TURN: &str = "00000000-0000-4000-8000-000000000002";
/// A session of the core, whose id a new Claude Code run takes.
const RUN: &str = "01930000-0000-7000-8000-000000000001";

#[test]
fn claude_hooks_map_to_the_one_vocabulary() {
    let ready = event("claude", "session-start");
    assert_eq!(ready.event, Event::Ready);
    assert_eq!(ready.id, format!("SessionStart:{SESSION}:startup"));
    assert_eq!(
        ready.resume.as_deref(),
        Some(SESSION),
        "the handle --resume takes"
    );
    assert!(!ready.subagent && ready.turn.is_none());

    let started = event("claude", "user-prompt-submit");
    let Event::TurnStarted {
        prompt: Some(prompt),
    } = &started.event
    else {
        panic!("{started:?}")
    };
    assert!(prompt.starts_with("First use the AskUserQuestion tool"));
    assert_eq!(started.id, format!("UserPromptSubmit:{TURN}"));

    // Its permission request asks; the tool's own hooks only report.
    assert!(heard("claude", &payload("claude", "pre-tool-use-question")).is_none());
    let asked = waits("claude", "permission-request-question");
    assert_eq!(asked.prompt, "Which color do you prefer?");
    assert_eq!(
        asked.kind,
        QuestionKind::Choice {
            choices: vec!["Red".into(), "Blue".into()]
        }
    );
    assert_eq!(
        asked.detail.as_deref(),
        Some("Red: Choose red.\nBlue: Choose blue.")
    );
    let went_on = event("claude", "post-tool-use-question");
    assert_eq!(
        went_on.event,
        Event::Continued {
            request: Some(asked.request.clone())
        },
        "names the question its hook may still wait on"
    );

    let activity = event("claude", "pre-tool-use-bash");
    assert_eq!(
        activity.event,
        Event::Activity {
            text: "Bash: Write trial text to trial.txt".into()
        }
    );
    let permission = waits("claude", "permission-request-bash");
    assert_eq!(permission.kind, QuestionKind::Confirm);
    assert_eq!(
        permission.prompt,
        "Claude Code asks to run echo trial > trial.txt"
    );
    assert!(
        permission
            .detail
            .unwrap()
            .contains("\"command\": \"echo trial > trial.txt\"")
    );
    assert!(
        permission
            .request
            .starts_with(&format!("PermissionRequest:{TURN}:"))
    );
    assert!(heard("claude", &payload("claude", "post-tool-use-bash")).is_none());
    // Its own hook asked already.
    assert!(heard("claude", &payload("claude", "notification-permission")).is_none());

    let finished = event("claude", "stop");
    assert_eq!(
        finished.event,
        Event::TurnFinished {
            answer: Some("Blue".into())
        }
    );
    assert_eq!(finished.id, format!("Stop:{TURN}"));
}

#[test]
fn claude_payloads_name_their_ids_sub_agents_and_failures() {
    // The same payload is the same event; another turn is another.
    let again = event("claude", "stop");
    assert_eq!(again.id, event("claude", "stop").id);
    let other = changed("claude", "stop", json!({ "prompt_id": "another" }));
    let Some(Heard::Event(other)) = heard("claude", &other) else {
        panic!()
    };
    assert_ne!(other.id, again.id);
    // A sub-agent's hook says so.
    let sub = changed("claude", "pre-tool-use-bash", json!({ "agent_id": "a1" }));
    let Some(Heard::Event(sub)) = heard("claude", &sub) else {
        panic!()
    };
    assert!(sub.subagent);
    // StopFailure, as Claude Code 2.1.326 builds it (not recorded: it
    // needs a failing request).
    let failed = changed(
        "claude",
        "stop",
        json!({ "hook_event_name": "StopFailure", "error": "rate_limit",
                "error_details": "429 Too many requests\nretry later" }),
    );
    let Some(Heard::Event(failed)) = heard("claude", &failed) else {
        panic!()
    };
    assert_eq!(
        failed.event,
        Event::TurnFailed {
            error: Some("429 Too many requests…".into())
        }
    );
    // An MCP server's question is answered in the terminal.
    let elicited = changed(
        "claude",
        "notification-permission",
        json!({ "notification_type": "elicitation_dialog", "message": "Pick a repository" }),
    );
    let Some(Heard::Event(elicited)) = heard("claude", &elicited) else {
        panic!()
    };
    let Event::Question { question } = elicited.event else {
        panic!()
    };
    assert_eq!(
        (question.kind, question.prompt.as_str()),
        (QuestionKind::Text, "Pick a repository")
    );
    // Nothing the core keeps, and nothing that disturbs the tool.
    for name in ["SessionEnd", "SubagentStop", "PreCompact", "NoSuchHook"] {
        let other = changed("claude", "stop", json!({ "hook_event_name": name }));
        assert!(heard("claude", &other).is_none(), "{name}");
    }
    assert!(heard("claude", b"{}").is_none());
    let claude = agents::find("claude").unwrap();
    assert!(claude.event(&[], b"not json").is_err());
    assert!(claude.event(&[], b"[1]").is_err());
}

#[test]
fn claude_hooks_decide_in_its_own_format() {
    let bash = payload("claude", "permission-request-bash");
    let decision = |response| reply("claude", &bash, response).unwrap();
    assert_eq!(
        decision(Response::Affirm),
        json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest",
                "decision": { "behavior": "allow" } } })
    );
    assert_eq!(
        decision(Response::Deny)["hookSpecificOutput"]["decision"]["behavior"],
        "deny"
    );
    // A text answer is "no, and do this instead".
    assert_eq!(
        decision(Response::Text {
            text: "Use a temp file.".into()
        })["hookSpecificOutput"]["decision"],
        json!({ "behavior": "deny", "message": "Use a temp file." })
    );
    assert!(reply("claude", &bash, Response::Terminal).is_none());

    // A question is answered by allowing it with its answers.
    let question = payload("claude", "permission-request-question");
    let input: Value = serde_json::from_slice::<Value>(&question).unwrap()["tool_input"].clone();
    for (response, said) in [
        (Response::Choice { choice: 1 }, "Blue"),
        (
            Response::Text {
                text: "Otter".into(),
            },
            "Otter",
        ),
    ] {
        let out = reply("claude", &question, response).unwrap();
        let decision = &out["hookSpecificOutput"]["decision"];
        assert_eq!(decision["behavior"], "allow");
        assert_eq!(decision["updatedInput"]["questions"], input["questions"]);
        assert_eq!(
            decision["updatedInput"]["answers"],
            json!({ "Which color do you prefer?": said })
        );
    }
    // Only a permission request is answered.
    assert!(reply("claude", &payload("claude", "stop"), Response::Affirm).is_none());
}

#[test]
fn codex_hooks_map_to_the_one_vocabulary() {
    let ready = event("codex", "session-start");
    assert_eq!(ready.event, Event::Ready);
    assert_eq!(
        ready.resume.as_deref(),
        Some(SESSION),
        "the thread codex resume takes"
    );
    let started = event("codex", "user-prompt-submit");
    assert!(matches!(
        started.event,
        Event::TurnStarted { prompt: Some(_) }
    ));
    assert_eq!(started.id, format!("UserPromptSubmit:{TURN}"));

    // request_user_input is shown, and answered in the terminal.
    let asked = event("codex", "pre-tool-use-question");
    let Event::Question { question } = &asked.event else {
        panic!("{asked:?}")
    };
    assert_eq!(question.prompt, "Which color do you prefer?");
    assert_eq!(
        question.kind,
        QuestionKind::Choice {
            choices: vec!["Red".into(), "Blue".into()]
        }
    );
    assert_eq!(
        event("codex", "post-tool-use-question").event,
        Event::Continued { request: None }
    );

    assert_eq!(
        event("codex", "pre-tool-use-bash").event,
        Event::Activity {
            text: "Bash: echo trial > trial.txt".into()
        }
    );
    let permission = waits("codex", "permission-request-bash");
    assert_eq!(permission.kind, QuestionKind::Confirm);
    assert_eq!(
        permission.prompt,
        "Codex asks to run echo trial > trial.txt"
    );
    assert!(heard("codex", &payload("codex", "post-tool-use-bash")).is_none());

    let finished = event("codex", "stop");
    assert_eq!(
        finished.event,
        Event::TurnFinished {
            answer: Some("Red".into())
        }
    );
    // Interrupt, as Codex 0.169 describes its input (not recorded).
    let interrupted = changed("codex", "stop", json!({ "hook_event_name": "Interrupt" }));
    let Some(Heard::Event(interrupted)) = heard("codex", &interrupted) else {
        panic!()
    };
    assert_eq!(interrupted.event, Event::TurnInterrupted);
    assert_eq!(interrupted.id, format!("Interrupt:{TURN}"));
    let sub = changed("codex", "pre-tool-use-bash", json!({ "agent_id": "a1" }));
    let Some(Heard::Event(sub)) = heard("codex", &sub) else {
        panic!()
    };
    assert!(sub.subagent);
    for name in ["SessionEnd", "SubagentStart", "PostCompact"] {
        let other = changed("codex", "stop", json!({ "hook_event_name": name }));
        assert!(heard("codex", &other).is_none(), "{name}");
    }
}

#[test]
fn codex_hooks_decide_in_its_own_format() {
    let bash = payload("codex", "permission-request-bash");
    assert_eq!(
        reply("codex", &bash, Response::Affirm).unwrap(),
        json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest",
                "decision": { "behavior": "allow" } } })
    );
    let denied = reply("codex", &bash, Response::Deny).unwrap();
    assert_eq!(denied["hookSpecificOutput"]["decision"]["behavior"], "deny");
    assert!(reply("codex", &bash, Response::Terminal).is_none());
}

fn run<'a>(prompt: &'a str, model: Option<&'a str>, resume: Option<&'a str>) -> Run<'a> {
    Run {
        session: SessionId::try_from(uuid(RUN)).unwrap(),
        cwd: Path::new("/tmp/project"),
        prompt,
        words: None,
        model,
        effort: None,
        resume,
        hook: Path::new("/opt/align52/align52"),
        home: Path::new("/data/agents/x"),
        allowed: &[],
        args: &[],
    }
}

fn uuid(text: &str) -> align52_proto::Uuid {
    text.parse().unwrap()
}

#[test]
fn interactive_start_keeps_one_literal_message_after_the_launch_options() {
    let prompts = [
        "--model".into(),
        "--yolo".into(),
        "-y".into(),
        "--".into(),
        "@file".into(),
        " \"雪\" 'Grüße'\nnext ".into(),
        "é".repeat(20_000),
    ];
    for id in ["codex", "claude", "pi", "opencode", "agy"] {
        let agent = agents::find(id).unwrap();
        assert!(agent.accepts_initial_prompt());
        let options = agent.launch(&run("", Some("model"), None));
        for text in &prompts {
            let argv = agent.launch(&run(text, Some("model"), None));
            let args = argv.strip_prefix(options.as_slice()).unwrap();
            match id {
                "codex" | "claude" => assert_eq!(args, ["--", text]),
                "agy" => assert_eq!(args, [format!("--prompt-interactive={text}")]),
                "opencode" => assert_eq!(args, [format!("--prompt={text}")]),
                "pi" if text.starts_with(['-', '@']) => {
                    assert_eq!(args, [format!(" {text}")]);
                    assert!(agent.launch_environment(&run(text, None, None)).iter()
                        .any(|(key, value)| *key == "ALIGN52_PI_ESCAPED_PROMPT" && value == "1"));
                }
                _ => assert_eq!(args, [text.as_str()]),
            }
        }
    }
}

#[test]
fn claude_runs_with_its_hooks_its_id_and_own_permissions() {
    let claude = agents::find("claude").unwrap();
    let argv = claude.launch(&run("Fix it", Some("sonnet"), None));
    let settings: Value = serde_json::from_str(&argv[4]).unwrap();
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert_eq!(rest[..4], ["claude", "--model", "sonnet", "--settings"]);
    assert_eq!(rest[5..], ["--session-id", RUN, "--", "Fix it"]);
    let hooks = settings["hooks"].as_object().unwrap();
    assert_eq!(hooks.len(), 8);
    let stop = &hooks["Stop"][0]["hooks"][0];
    assert_eq!(
        stop["command"],
        format!("{} hook claude", quoted("/opt/align52/align52"))
    );
    assert_eq!(hooks["PermissionRequest"][0]["hooks"][0]["timeout"], 600);
    // A resumed run continues the conversation, with the model it had.
    let argv = claude.launch(&run("Go on", Some("sonnet"), Some("abc")));
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert_eq!(rest[0], "claude");
    assert_eq!(rest[3..], ["--resume", "abc", "--", "Go on"]);
    assert!(
        claude
            .probe(Path::new("/x"), Path::new("/y"), None)
            .is_none()
    );
}

/// `exe` as the adapters quote it for the shell that runs a hook command.
fn quoted(exe: &str) -> String {
    if cfg!(windows) {
        format!("\"{exe}\"")
    } else {
        format!("'{exe}'")
    }
}

/// The app server's answer to `hooks/list`, recorded on a Mac with the
/// hooks of `/tmp/align52`, its commands quoted as this system's adapter
/// quotes them.
fn recorded_hooks() -> String {
    let list = String::from_utf8(payload("codex", "hooks-list")).unwrap();
    let recorded = json!("'/tmp/align52' hook codex").to_string();
    let here = json!(format!("{} hook codex", quoted("/tmp/align52"))).to_string();
    list.trim().replace(&recorded, &here)
}

#[test]
fn codex_runs_trusted_with_its_hooks_after_a_probe() {
    let codex = agents::find("codex").unwrap();
    let argv = codex.launch(&run("Fix it", Some("o3"), None));
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert_eq!(rest[..4], ["codex", "--no-daemon", "--model", "o3"]);
    assert!(!rest.iter().any(|a| a.starts_with("projects=")));
    assert_eq!(rest[rest.len() - 2..], ["--", "Fix it"]);
    let hooks: Vec<&str> = (rest.iter())
        .filter(|a| a.starts_with("hooks."))
        .copied()
        .collect();
    assert_eq!(hooks.len(), 7);
    assert_eq!(
        hooks[4],
        format!(
            "hooks.PermissionRequest=[{{hooks=[{{type=\"command\",command={},timeout=600}}]}}]",
            json!(format!("{} hook codex", quoted("/opt/align52/align52")))
        )
    );
    let argv = codex.launch(&run("Go on", Some("o3"), Some("t-1")));
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert!(
        !rest.contains(&"--model"),
        "a resumed thread keeps its model"
    );
    assert_eq!(rest[rest.len() - 4..], ["resume", "t-1", "--", "Go on"]);

    // The probe asks the app server about the same hooks, and trusts
    // exactly those, with the hashes it gives, plus any the person trusted.
    let probe = codex
        .probe(Path::new("/tmp/align52"), Path::new("/tmp/project"), None)
        .unwrap();
    assert_eq!(probe.argv[0], "codex");
    assert!(!probe.argv.iter().any(|a| a.starts_with("projects=")));
    assert_eq!(
        probe.argv[probe.argv.len() - 3..],
        ["app-server", "--listen", "stdio://"]
    );
    let asked: Vec<Value> = (probe.input.lines())
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(asked[2]["method"], "hooks/list");
    assert_eq!(asked[2]["params"]["cwds"], json!(["/tmp/project"]));
    let mut read = probe.read;
    assert!(read(r#"{"id":1,"result":{}}"#).is_none());
    let list = recorded_hooks();
    let more = read(list.trim()).unwrap().unwrap();
    assert_eq!(more[0], "-c");
    let state = &more[1];
    assert!(state.starts_with("hooks.state={"), "{state}");
    assert_eq!(
        state.matches("trusted_hash=\"sha256:").count(),
        7,
        "{state}"
    );
    assert!(state.contains(r#""/<session-flags>/config.toml:stop:0:0"={trusted_hash="#));

    let mut listed: Value = serde_json::from_str(&list).unwrap();
    let hooks = listed["result"]["data"][0]["hooks"].as_array_mut().unwrap();
    let mut own = hooks[0].clone();
    hooks.truncate(6);
    own["key"] = "/Users/person/.codex/config.toml:stop:0:0".into();
    own["source"] = "user".into();
    own["trustStatus"] = "trusted".into();
    let mut untrusted = own.clone();
    untrusted["key"] = "/tmp/project/.codex/config.toml:stop:0:0".into();
    untrusted["trustStatus"] = "untrusted".into();
    hooks.extend([own, untrusted]);
    let probe = codex.probe(Path::new("/tmp/align52"), Path::new("/tmp/project"), None);
    let mut read = probe.unwrap().read;
    let refused = read(&listed.to_string()).unwrap().unwrap_err();
    assert_eq!(
        refused,
        "Codex listed 6 of the 7 hooks Align52 attaches, so none was trusted"
    );
    let hooks = listed["result"]["data"][0]["hooks"].as_array_mut().unwrap();
    let list: Value = serde_json::from_str(&recorded_hooks()).unwrap();
    hooks.push(list["result"]["data"][0]["hooks"][6].clone());
    let probe = codex.probe(Path::new("/tmp/align52"), Path::new("/tmp/project"), None);
    let mut read = probe.unwrap().read;
    let state = read(&listed.to_string()).unwrap().unwrap()[1].clone();
    assert!(
        state.contains("/Users/person/.codex/config.toml:stop:0:0"),
        "the person's trust is kept"
    );
    assert!(
        !state.contains("/tmp/project/.codex"),
        "nothing else is trusted"
    );
    let error = r#"{"id":2,"error":{"code":-32601,"message":"no such method"}}"#;
    let mut read = codex
        .probe(Path::new("/x"), Path::new("/y"), None)
        .unwrap()
        .read;
    assert_eq!(
        read(error).unwrap().unwrap_err(),
        "Codex did not list its hooks: no such method"
    );
}

#[test]
fn codex_trusts_only_align52s_four_project_board_handlers() {
    let cwd = Path::new("/tmp/project");
    let mut list: Value = serde_json::from_str(&recorded_hooks()).unwrap();
    let hooks = list["result"]["data"][0]["hooks"].as_array_mut().unwrap();
    let command = if cfg!(windows) {
        r#"if defined ALIGN52_TOKEN if defined ALIGN52_PAGES_EXE "%ALIGN52_PAGES_EXE%" hook codex pages"#
    } else {
        r#"if [ -n "${ALIGN52_TOKEN:-}" ] && [ -n "${ALIGN52_PAGES_EXE:-}" ]; then "$ALIGN52_PAGES_EXE" hook codex pages; fi"#
    };
    for (event, matcher) in [
        ("userPromptSubmit", None),
        ("preToolUse", Some("exec_command")),
        ("postToolUse", None),
        ("stop", None),
    ] {
        let board = json!({
            "key":format!("board-{event}"), "currentHash":format!("hash-{event}"),
            "source":"project", "sourcePath":cwd.join(".codex/hooks.json"),
            "eventName":event, "matcher":matcher, "handlerType":"command",
            "command":command, "trustStatus":"untrusted"
        });
        for (field, changed) in [
            ("sourcePath", "another/hooks.json"),
            ("command", "another tool"),
            ("handlerType", "agent"),
            ("matcher", "another_tool"),
            ("source", "user"),
        ] {
            let mut other = board.clone();
            other[field] = changed.into();
            other["key"] = format!("unreviewed-{event}-{field}").into();
            hooks.push(other);
        }
        hooks.push(board);
    }
    let mut probe = agents::find("codex")
        .unwrap()
        .probe(Path::new("/tmp/align52"), cwd, None)
        .unwrap();
    let flags = (probe.read)(&list.to_string()).unwrap().unwrap();
    assert_eq!(flags[1].matches("board-").count(), 0);
    assert!(!flags[1].contains("unreviewed"));
}

#[test]
fn each_agent_says_whether_it_is_signed_in_and_as_whom() {
    let claude = agents::find("claude").unwrap().detect();
    assert_eq!(claude.version, ["--version"]);
    assert_eq!(
        (claude.version_of)("2.1.326 (Claude Code)\n").as_deref(),
        Some("2.1.326")
    );
    let status = r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "person@example.com"}"#;
    assert_eq!(
        (claude.account_of)(Some(0), status),
        (Some(true), Some("person@example.com".into()))
    );
    assert_eq!(
        (claude.account_of)(Some(1), r#"{"loggedIn": false}"#),
        (Some(false), None)
    );
    assert_eq!((claude.account_of)(Some(0), "fine"), (None, None));
    assert_eq!(
        (claude.account_of)(Some(1), "Keychain unavailable"),
        (None, None)
    );

    let codex = agents::find("codex").unwrap().detect();
    assert_eq!(
        (codex.version_of)("codex-cli 0.169.0\n").as_deref(),
        Some("0.169.0")
    );
    assert_eq!(
        (codex.account_of)(Some(0), "Logged in using ChatGPT\n"),
        (Some(true), Some("ChatGPT".into()))
    );
    assert_eq!(
        (codex.account_of)(Some(1), "Not logged in\n"),
        (Some(false), None)
    );
    assert_eq!((codex.account_of)(None, ""), (None, None));
    assert_eq!((codex.account_of)(Some(0), "warning only"), (None, None));
    assert_eq!(
        (codex.account_of)(Some(1), "warning\nNot logged in"),
        (Some(false), None)
    );
    assert_eq!(
        (codex.account_of)(Some(0), "warning\nLogged in using ChatGPT"),
        (Some(true), Some("ChatGPT".into()))
    );
}

// Antigravity says what state it is in, not what happened (design §7).

/// The end of a transcript as Antigravity kept it then.
fn transcript(name: &str) -> String {
    printed(&format!("agy/transcript-{name}.jsonl"))
}

/// What a state says once the hook has read `transcript`, as the role does.
fn read(name: &str, transcript: Option<&str>) -> SessionEvent {
    match heard("agy", &payload("agy", name)) {
        Some(Heard::Read { event, files, fill }) => {
            // Where 1.5 really keeps it, the full one first; then as the state names it.
            let files: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
            let (cli, named) = (
                "/.gemini/antigravity-cli/brain/",
                "/.gemini/antigravity/brain/",
            );
            assert_eq!(files.len(), 4, "{files:?}");
            assert!(files[0].contains(cli) && files[0].ends_with("/logs/transcript_full.jsonl"));
            assert!(files[1].contains(named) && files[1].ends_with("/logs/transcript_full.jsonl"));
            assert!(files[2].contains(cli) && files[2].ends_with("/logs/transcript.jsonl"));
            assert!(files[3].contains(named) && files[3].ends_with("/logs/transcript.jsonl"));
            let filled = transcript.and_then(|end| fill(&event, end));
            filled.unwrap_or(event)
        }
        other => panic!("agy {name}: {other:?}"),
    }
}

#[test]
fn antigravitys_states_map_to_the_one_vocabulary() {
    const TALK: &str = "11111111-2222-4333-8444-555555555555";
    // Signing in, with no conversation yet: nothing. Then idle: ready.
    assert!(heard("agy", &payload("agy", "state-authenticating")).is_none());
    let ready = event("agy", "state-ready");
    assert_eq!((ready.id.as_str(), &ready.event), ("ready", &Event::Ready));
    assert_eq!(ready.resume, None);
    // At work: a turn starts, with no prompt, since its state names none.
    let working = event("agy", "state-working");
    assert_eq!(working.event, Event::TurnStarted { prompt: None });
    assert_eq!(working.id, format!("working:{TALK}:0"));
    assert_eq!(working.resume.as_deref(), Some(TALK));
    assert_eq!(working.turn, None);
    // The same state again is the same event; after its next step, another.
    assert_eq!(event("agy", "state-working").id, working.id);
    let on = event("agy", "state-working-on");
    assert_eq!(on.event, Event::TurnStarted { prompt: None });
    assert_eq!(on.id, format!("working:{TALK}:40"));

    // It waits for an approval in its terminal: what it asks to do is the
    // last step of its transcript.
    let asked = read("state-approval", Some(&transcript("approval")));
    assert_eq!(asked.id, format!("question:{TALK}:40"));
    let Event::Question { question } = asked.event else {
        panic!("{asked:?}");
    };
    assert_eq!(question.request, asked.id);
    assert_eq!(question.prompt, "Antigravity asks to run touch made.txt");
    assert_eq!(question.kind, QuestionKind::Confirm);
    assert_eq!(
        question.source,
        Some(align52_proto::QuestionSource::Permission)
    );
    let detail: Value = serde_json::from_str(question.detail.as_deref().unwrap()).unwrap();
    assert_eq!(detail["CommandLine"], "touch made.txt");
    // Without the transcript it still says that it waits there.
    let Event::Question { question } = read("state-approval", None).event else {
        panic!();
    };
    assert_eq!(
        (question.prompt.as_str(), question.detail),
        (
            "Antigravity is asking for an approval in its terminal",
            None
        )
    );

    // A question it asks with its own tool looks like any tool in use; the
    // transcript says it is one, with its options.
    let asked = read("state-question", Some(&transcript("question")));
    assert_eq!(asked.id, format!("question:{TALK}:45"));
    let Event::Question { question } = asked.event else {
        panic!("{asked:?}");
    };
    assert_eq!(question.prompt, "Which color do you choose?");
    let choices = ["(Recommended) red", "blue"].map(String::from).to_vec();
    assert_eq!(question.kind, QuestionKind::Choice { choices });
    assert_eq!(question.source, None);
    // Any other tool in use, or a transcript that cannot be read: at work.
    for end in [Some(transcript("approval")), None] {
        let using = read("state-question", end.as_deref());
        assert_eq!(using.event, Event::TurnStarted { prompt: None });
        assert_eq!(using.id, format!("working:{TALK}:45"));
    }

    // Idle in a conversation: the turn finished, with the last thing it
    // said since the prompt.
    let done = read("state-idle", Some(&transcript("finished")));
    assert_eq!(done.id, format!("idle:{TALK}:52"));
    let said = "The file `made.txt` has been successfully created.";
    let answer = Some(said.to_owned());
    assert_eq!(done.event, Event::TurnFinished { answer });
    // A transcript whose end is not a message of this turn gives none.
    let asked_only = read("state-idle", Some(&transcript("approval")));
    assert_eq!(asked_only.event, Event::TurnFinished { answer: None });
    assert_eq!(
        read("state-idle", None).event,
        Event::TurnFinished { answer: None }
    );

    // Idle with nothing said in the whole conversation, recorded with no
    // network: it could not work, and that is no result.
    let unanswered = event("agy", "state-idle-unanswered");
    assert_eq!(unanswered.id, format!("idle:{TALK}:0"));
    let error = Some("It went idle without an answer; its terminal says why".to_owned());
    assert_eq!(unanswered.event, Event::TurnFailed { error });

    // Not recorded live: waiting for a review of a plan, and an error.
    let reviewing = changed(
        "agy",
        "state-working-on",
        json!({ "agent_state": "reviewing" }),
    );
    let Some(Heard::Event(review)) = heard("agy", &reviewing) else {
        panic!();
    };
    let Event::Question { question } = review.event else {
        panic!();
    };
    assert_eq!(
        question.prompt,
        "Antigravity is waiting for your review in its terminal"
    );
    let failed = changed("agy", "state-idle", json!({ "agent_state": "error" }));
    let Some(Heard::Read { event, fill, .. }) = heard("agy", &failed) else {
        panic!();
    };
    assert_eq!(event.id, format!("error:{TALK}:52"));
    let step =
        r#"{"step_index":4,"type":"GENERIC","status":"ERROR","error":"the model is overloaded"}"#;
    let error = Some("the model is overloaded".to_owned());
    assert_eq!(
        fill(&event, step).unwrap().event,
        Event::TurnFailed { error }
    );
    // The short transcript keeps the questions as their JSON text: the same question.
    let short = transcript("question").replace(
        r#""questions":[{"is_multi_select":false,"options":["(Recommended) red","blue"],"question":"Which color do you choose?"}]"#,
        r#""questions":"[{\"is_multi_select\":false,\"options\":[\"(Recommended) red\",\"blue\"],\"question\":\"Which color do you choose?\"}]""#,
    );
    assert_ne!(short, transcript("question"));
    let Event::Question { question } = read("state-question", Some(&short)).event else {
        panic!();
    };
    assert_eq!(question.prompt, "Which color do you choose?");
    // A step still being written is no answer yet: the hook reads again.
    let Some(Heard::Read { event, fill, .. }) = heard("agy", &payload("agy", "state-question"))
    else {
        panic!();
    };
    let begun = r#"{"step_index":1,"type":"PLANNER_RESPONSE","tool_calls":[{"name":"ask_question","args":{}}]}"#;
    assert!(fill(&event, begun).is_none());
    let Some(Heard::Read { event, fill, .. }) = heard("agy", &payload("agy", "state-idle")) else {
        panic!();
    };
    assert!(fill(&event, &transcript("approval")).is_none());
    // A state it does not name, and what is no state at all.
    let other = changed("agy", "state-working", json!({ "agent_state": "dreaming" }));
    assert!(heard("agy", &other).is_none());
    assert!(heard("agy", b"{}").is_none());
    assert!(agents::find("agy").unwrap().event(&[], b"[]").is_err());
    // Nothing it asks is answered through a hook.
    let yes = Response::Affirm;
    assert!(reply("agy", &payload("agy", "state-approval"), yes).is_none());
}

#[test]
fn antigravity_runs_trusted_with_its_title_script_and_no_policy_of_ours() {
    let agy = agents::find("agy").unwrap();
    let argv = agy.launch(&run("Fix it", Some("gemini-4-carbon-low"), None));
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert_eq!(
        rest[..4],
        ["agy", "--model", "gemini-4-carbon-low", "--settings"]
    );
    assert_eq!(rest[5..], ["--prompt-interactive=Fix it"]);
    // One flag holds the script and the trust: of two it reads the last alone.
    let settings: Value = serde_json::from_str(&argv[4]).unwrap();
    assert_eq!(settings["queuedMessages"], "send-immediately");
    assert_eq!(settings["title"]["type"], "command");
    assert_eq!(
        settings["title"]["command"],
        format!("{} hook agy", quoted("/opt/align52/align52"))
    );
    assert!(settings.get("trustedWorkspaces").is_none());
    assert!(
        settings.get("hooks").is_none(),
        "per-run settings cannot carry hooks"
    );
    // A resumed run continues the conversation, and is told its model
    // again: by itself Antigravity would take the person's usual one.
    let argv = agy.launch(&run("Go on", Some("gemini-4-carbon-low"), Some("abc")));
    let rest: Vec<&str> = argv.iter().map(String::as_str).collect();
    assert_eq!(
        rest[..4],
        ["agy", "--model", "gemini-4-carbon-low", "--settings"]
    );
    let rest = &rest[2..];
    assert_eq!(
        rest[3..],
        ["--conversation", "abc", "--prompt-interactive=Go on"]
    );
    // A session typed in a Align52 shell hears plan edits too. The person
    // decides whether to trust its folder.
    let attached = agy.attach(
        Path::new("/opt/align52/align52"),
        Path::new("/data/agents/agy"),
    );
    assert_eq!(attached[0], "--settings");
    let settings: Value = serde_json::from_str(attached[1].to_str().unwrap()).unwrap();
    assert!(settings.get("trustedWorkspaces").is_none());
    assert_eq!(settings["queuedMessages"], "send-immediately");
    assert!(settings["title"]["command"].is_string());
    assert!(agy.probe(Path::new("/x"), Path::new("/y"), None).is_none());
    let caps = agy.caps();
    assert!(caps.events && caps.resume);
    let terminal = Some(align52_proto::ReplyVia::Terminal);
    assert_eq!((caps.permissions, caps.questions), (terminal, terminal));
}

#[test]
fn antigravity_is_signed_in_when_it_lists_its_models() {
    let agy = agents::find("agy").unwrap().detect();
    assert_eq!(agy.version, ["--version"]);
    assert_eq!((agy.version_of)("1.5.11\n").as_deref(), Some("1.5.11"));
    assert_eq!(agy.account, ["models"]);
    let listed = "Fetching available models...\n\
                  gemini-4-carbon-low\tGemini 4 Carbon (Low)\n\
                  gemini-3.8-flash-low\tGemini 3.8 Flash (Low)\n";
    assert_eq!((agy.account_of)(Some(0), listed), (Some(true), None));
    let out = "Fetching available models...\nError: Please sign in to view available models. \
               Launch the CLI without arguments to sign in.\n";
    assert_eq!((agy.account_of)(Some(1), out), (Some(false), None));
    // Anything else, such as no network, says nothing either way.
    for (code, said) in [
        (Some(1), "Error: deadline exceeded"),
        (Some(0), ""),
        (None, listed),
    ] {
        assert_eq!((agy.account_of)(code, said), (None, None), "{said}");
    }
}

#[test]
fn antigravitys_trust_dialog_is_read_from_its_terminal_once() {
    // Antigravity 1.5 in a folder it does not trust shows this before
    // anything else. A run the core starts is told its folder is trusted;
    // one typed by hand in a Align52 terminal shows it. Recorded with the
    // folder replaced.
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agents/agy/trust-dialog.bin");
    let dialog = std::fs::read(&path).unwrap();
    let agy = agents::find("agy").unwrap();
    let mut watch = agents::Watch::new(agy.prompts()).unwrap();
    let found: Vec<_> = dialog.chunks(7).filter_map(|c| watch.read(c)).collect();
    assert_eq!(found.len(), 1);
    assert_eq!(
        found[0].asks,
        "Antigravity is asking whether to trust this folder"
    );
    assert!(watch.read(&dialog).is_none());
    // Signed out, it stops at its choice of a sign-in before anything else
    // (recorded in an empty home): a run started while detection could not
    // tell says so in the notch, where it would otherwise sit starting.
    let path = path.with_file_name("sign-in.bin");
    let screen = std::fs::read(path).unwrap();
    let mut watch = agents::Watch::new(agy.prompts()).unwrap();
    let found: Vec<_> = screen.chunks(7).filter_map(|c| watch.read(c)).collect();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].asks, "Antigravity is asking you to sign in");
}

#[test]
fn every_sentence_names_an_agent_as_people_know_it() {
    let name = |id: &str| agents::find(id).unwrap().name();
    assert_eq!(
        ["claude", "codex", "agy", "fixture"].map(name),
        ["Claude Code", "Codex", "Antigravity", "Fixture agent"]
    );
    // What a run can be refused for is said of the agent, not of its program.
    let agy = agents::find("agy").unwrap();
    let row = |installed, signed_in| align52_proto::AgentHealth {
        installed,
        signed_in,
        ..agents::checks::found(agy)
    };
    let said = |row| agents::usable(agy, Some(&row)).unwrap_err();
    if agy.supported() {
        assert_eq!(
            said(row(false, None)),
            "Antigravity is not installed on this computer"
        );
        assert_eq!(said(row(true, Some(false))), "Antigravity is not signed in");
        assert_eq!(agents::usable(agy, Some(&row(true, None))), Ok(()));
    } else {
        // Its title script is run through a shell Windows has not got.
        assert_eq!(
            said(row(true, Some(true))),
            "Antigravity does not run on this system yet"
        );
    }
    assert_eq!(cfg!(windows), !agy.supported());
}

#[test]
fn a_look_that_could_not_tell_keeps_what_the_last_one_said() {
    use align52_proto::Time;
    let agy = agents::find("agy").unwrap();
    let seen = |signed_in: Option<bool>| align52_proto::AgentHealth {
        installed: true,
        supported: true,
        signed_in,
        ..agents::checks::found(agy)
    };
    let (then, now) = (
        Time::try_from(1_000).unwrap(),
        Time::try_from(9_000).unwrap(),
    );
    // The first look: whatever it says, as of now.
    let first = agents::merged(None, seen(Some(true)), then);
    assert_eq!(
        (first.signed_in, first.checked, first.stale),
        (Some(true), then, false)
    );
    // With no network its listing times out: what it last said stands,
    // with the time it said it, and says that it is old.
    let offline = agents::merged(Some(&first), seen(None), now);
    assert_eq!(
        (offline.signed_in, offline.checked, offline.stale),
        (Some(true), then, true)
    );
    // An answer replaces it, either way.
    let out = agents::merged(Some(&offline), seen(Some(false)), now);
    assert_eq!(
        (out.signed_in, out.checked, out.stale),
        (Some(false), now, false)
    );
    // Never known, it stays unknown, as of now.
    let never = agents::merged(None, seen(None), now);
    assert_eq!(
        (never.signed_in, never.checked, never.stale),
        (None, now, false)
    );
    let again = agents::merged(Some(&never), seen(None), now);
    assert_eq!((again.signed_in, again.stale), (None, false));
}

#[test]
fn an_antigravity_hook_reads_what_its_state_leaves_out_from_the_transcript() {
    let mut s = Scene::new("ag");
    let (thought, session, mut agent) = s.launch("tidy up");
    let log = s.log();
    let launched = log.launched.iter().find(|l| l.session == session);
    let token = serde_json::to_value(&launched.unwrap().token).unwrap();
    // The transcript where the state says it is, as Antigravity kept it then.
    let kept = s.data.0.join("transcript.jsonl");
    let socket = s.data.0.join("core.sock");
    let hook = |state: &str, end: &str| {
        std::fs::write(&kept, transcript(end)).unwrap();
        let named = json!({ "transcript_path": kept.to_string_lossy() });
        let mut hook = Command::new(EXE);
        hook.args(["hook", "agy"])
            .env("ALIGN52_SOCKET", &socket)
            .env("ALIGN52_TOKEN", token.as_str().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let mut child = hook.spawn().unwrap();
        let state = changed("agy", state, named);
        child.stdin.take().unwrap().write_all(&state).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.stdout.is_empty(), "it prints nothing: no title is set");
        out.status.code()
    };
    // It waits for an approval: shown, to be answered in its terminal.
    assert_eq!(hook("state-approval", "approval"), Some(0));
    let q = s.shown();
    let asked = s.w.model.question(q).clone();
    assert_eq!(asked.prompt, "Antigravity asks to run touch made.txt");
    assert_eq!(asked.reply_via, align52_proto::ReplyVia::Terminal);
    assert_eq!(asked.source, align52_proto::QuestionSource::Permission);
    // The same state again says nothing new, and is no failure: after 30
    // failed runs in a row Antigravity stops running the script.
    assert_eq!(hook("state-approval", "approval"), Some(0));
    // At work again: the turn goes on, and that was answered there.
    assert_eq!(hook("state-working-on", "approval"), Some(0));
    s.w.until("the approval closes", |m| {
        m.question(q).state == align52_proto::QuestionState::Answered
    });
    assert_eq!(
        s.w.model.session(session).state,
        align52_proto::SessionState::Working
    );
    assert_eq!(
        s.w.model.thought(thought).phase,
        align52_proto::Phase::Working
    );
    // Idle: the turn finished with what it said last.
    assert_eq!(hook("state-idle", "finished"), Some(0));
    s.w.until("the result", |m| !m.results_of(thought).is_empty());
    let results = s.w.model.results_of(thought);
    assert_eq!(
        results[0].summary,
        "The file `made.txt` has been successfully created."
    );
    let resume = s.w.model.session(session).resume.clone();
    assert_eq!(
        resume.as_deref(),
        Some("11111111-2222-4333-8444-555555555555")
    );
    agent.sync();
}

// Through the binary.

#[test]
fn a_claude_hook_waits_on_the_core_and_prints_the_decision() {
    let mut s = Scene::new("ah");
    let (_, session, mut agent) = s.launch("tidy up");
    let log = s.log();
    let token = log
        .launched
        .iter()
        .find(|l| l.session == session)
        .unwrap()
        .token
        .clone();
    let mut hook = Command::new(EXE);
    hook.args(["hook", "claude"])
        .env("ALIGN52_SOCKET", s.data.0.join("core.sock"))
        .env(
            "ALIGN52_TOKEN",
            serde_json::to_value(&token).unwrap().as_str().unwrap(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let mut child = hook.spawn().unwrap();
    let request = payload("claude", "permission-request-bash");
    child.stdin.take().unwrap().write_all(&request).unwrap();
    let q = s.shown();
    let asked = s.w.model.question(q).clone();
    assert_eq!(
        asked.prompt,
        "Claude Code asks to run echo trial > trial.txt"
    );
    assert_eq!(asked.reply_via, align52_proto::ReplyVia::Core);
    // Stored as what it is: the agent's permission request (design §5).
    assert_eq!(asked.source, align52_proto::QuestionSource::Permission);
    let answer = align52_proto::AnswerQuestion {
        id: q,
        response: Response::Affirm,
    };
    s.w.ok::<call::QuestionAnswer>(&answer);
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    let printed: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        printed["hookSpecificOutput"]["decision"]["behavior"],
        "allow"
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
fn claudes_trust_dialog_is_read_from_its_terminal_once() {
    // Claude Code 2.1.326 in a folder it does not trust shows this before
    // anything else, and runs no hook until it is answered; it has no way
    // to trust a folder for one run (design §7). Recorded with the folder
    // replaced; each word is placed with a cursor move, not a space.
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agents/claude/trust-dialog.bin");
    let dialog = std::fs::read(path).unwrap();
    let claude = agents::find("claude").unwrap();
    let mut watch = agents::Watch::new(claude.prompts()).unwrap();
    // In pieces, as the terminal delivers it.
    let found: Vec<_> = dialog.chunks(7).filter_map(|c| watch.read(c)).collect();
    assert_eq!(found.len(), 1);
    assert_eq!(
        found[0].asks,
        "Claude Code is asking whether to trust this folder"
    );
    // Drawn again, it is the same question: nothing new.
    assert!(watch.read(&dialog).is_none());
    let mut other = agents::Watch::new(claude.prompts()).unwrap();
    assert!(other.read(b"Yes, I trust that folder").is_none());
    // The person decides Codex folder trust in its terminal.
    let codex = agents::find("codex").unwrap();
    assert!(
        agents::Watch::new(codex.prompts())
            .unwrap()
            .read(b"Trust this folder?")
            .is_some()
    );
}

#[test]
fn a_sub_agents_permission_request_opens_nothing_and_waits_for_nothing() {
    // The guards drop what a sub-agent reports; a hook that waited would ask
    // past them, as the main agent.
    for agent in ["claude", "codex"] {
        let sub = changed(
            agent,
            "permission-request-bash",
            json!({ "agent_id": "a1" }),
        );
        assert!(heard(agent, &sub).is_none(), "{agent}");
    }
    let mut s = Scene::new("as");
    let (_, session, mut agent) = s.launch("tidy up");
    let log = s.log();
    let token = log
        .launched
        .iter()
        .find(|l| l.session == session)
        .unwrap()
        .token
        .clone();
    let mut hook = Command::new(EXE);
    hook.args(["hook", "claude"])
        .env("ALIGN52_SOCKET", s.data.0.join("core.sock"))
        .env(
            "ALIGN52_TOKEN",
            serde_json::to_value(&token).unwrap().as_str().unwrap(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let mut child = hook.spawn().unwrap();
    let sub = changed(
        "claude",
        "permission-request-bash",
        json!({ "agent_id": "a1" }),
    );
    child.stdin.take().unwrap().write_all(&sub).unwrap();
    let began = std::time::Instant::now();
    while child.try_wait().unwrap().is_none() {
        if began.elapsed() > std::time::Duration::from_secs(10) {
            let _ = child.kill();
            panic!("the hook of a sub-agent waits");
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty(), "it leaves the decision to the agent");
    agent.sync();
    s.w.sync();
    assert!(s.w.model.questions.is_empty(), "no question opened");
}

#[test]
fn a_capture_uses_its_named_agent_or_the_default_before_any_session_starts() {
    let data = Folder::new("aa");
    let core = Core::start(&data.0);
    let mut w = core.watch();
    let note = |w: &mut Watch, agent: Option<&str>, model: Option<&str>| {
        let id = align52_proto::ThoughtId::mint();
        let capture = Capture {
            mode: Some(Mode::Note),
            agent: agent.map(Into::into),
            model: model.map(Into::into),
            ..typed(id, "an idea")
        };
        w.call::<call::ThoughtCapture>(&capture).map(|()| {
            let t = w.model.thought(id);
            (t.agent.clone().unwrap(), t.model.clone())
        })
    };
    assert_eq!(note(&mut w, None, None).unwrap().0, "claude");
    assert_eq!(
        note(&mut w, Some("codex"), Some("o3")).unwrap(),
        ("codex".into(), Some("o3".into()))
    );
    for (agent, model) in [
        (Some("nobody"), None),
        (None, Some("--yolo")),
        (None, Some("")),
    ] {
        let e = note(&mut w, agent, model).unwrap_err();
        assert_eq!(e.code, align52_proto::Code::Invalid, "{agent:?} {model:?}");
    }
}

/// A capture's agent (design §7, "Which agent a run uses"): the one it
/// names runs the thought or nobody does, a follow-up keeps its session's,
/// and without a name the preference applies.
#[test]
fn a_capture_is_refused_for_an_agent_found_missing_or_signed_out_and_never_run_by_another() {
    use align52_proto::{AgentHealth, Code, Rev, ThoughtId};
    // The rule, on what detection found.
    let found = |installed, signed_in| AgentHealth {
        id: "codex".into(),
        name: "Codex".into(),
        program: "codex".into(),
        shell_observer: Some(true),
        command_fails: None,
        supported: true,
        own: false,
        note: None,
        checks: true,
        options: Vec::new(),
        stale: false,
        rev: Rev::ZERO,
        checked: Time::ZERO,
        installed,
        version: None,
        signed_in,
        identity: None,
        limited: None,
        events: true,
        resume: true,
        permissions: None,
        questions: None,
        choices: None,
    };
    let codex = agents::find("codex").unwrap();
    let usable = |health: Option<AgentHealth>| agents::usable(codex, health.as_ref());
    assert_eq!(
        usable(Some(found(false, None))).unwrap_err(),
        "Codex is not installed on this computer"
    );
    assert_eq!(
        usable(Some(found(true, Some(false)))).unwrap_err(),
        "Codex is not signed in"
    );
    // Signed in, or it would not say: it may run. So it may while nothing
    // was detected yet; a run that cannot start then fails and says why.
    for known in [Some(found(true, Some(true))), Some(found(true, None)), None] {
        assert_eq!(usable(known), Ok(()));
    }

    // Through the calls, in a core whose PATH has no fixture agent: a
    // thought runs, by the scene's stand-in launcher, and has a session.
    let mut s = Scene::new("an");
    let t = s.capture("fix the build");
    s.tick(HOLD_MS);
    let session = s.w.model.thought(t).session_id.unwrap();
    let ran_by = s.w.model.session(session).agent.clone();
    assert_ne!(ran_by, "fixture");
    let named = |id, text: &str| Capture {
        agent: Some("fixture".into()),
        ..typed(id, text)
    };
    // Detection finds the fixture agent missing: a capture that names it is
    // refused and leaves nothing behind.
    let asked = DetectAgents {
        agents: Some(vec!["fixture".into()]),
        unchecked: false,
    };
    let Agents { agents } = s.w.ok::<call::AgentsDetect>(&asked);
    assert!(!agents[0].installed);
    let refused = ThoughtId::mint();
    for capture in [
        named(refused, "and the docs"),
        Capture {
            project_id: Some(s.project),
            ..named(refused, "and the docs")
        },
    ] {
        let e = s.w.call::<call::ThoughtCapture>(&capture).unwrap_err();
        assert_eq!(
            (e.code, e.message.as_str()),
            (
                Code::Failed,
                "Fixture agent is not installed on this computer"
            )
        );
    }
    s.w.sync();
    assert!(!s.w.model.thoughts.contains_key(&refused));
    // A follow-up keeps its session's agent, whatever the capture names.
    let follow = ThoughtId::mint();
    let capture = Capture {
        session_id: Some(session),
        ..named(follow, "and the docs")
    };
    s.w.ok::<call::ThoughtCapture>(&capture);
    let th = s.w.model.thought(follow).clone();
    assert_eq!(
        (th.session_id, th.agent.as_deref(), th.mode),
        (Some(session), Some(ran_by.as_str()), Mode::Nudge)
    );
    s.script(clear(s.project), None);
    let unnamed = ThoughtId::mint();
    s.w.ok::<call::ThoughtCapture>(&typed(unnamed, "tidy up"));
    assert_eq!(
        s.w.model.thought(unnamed).agent.as_deref(),
        Some(ran_by.as_str())
    );
}

#[test]
fn detection_runs_each_agents_own_commands() {
    let data = Folder::new("ad");
    let core = Core::with_agents(&data.0);
    let mut c = core.device();
    let asked = DetectAgents {
        agents: Some(vec!["fixture".into()]),
        unchecked: false,
    };
    let Agents { agents } = c.call::<call::AgentsDetect>(&asked).unwrap().unwrap();
    assert_eq!(agents.len(), 1);
    let fixture = &agents[0];
    assert_eq!(fixture.id, "fixture");
    assert!(fixture.installed && fixture.events);
    assert_eq!(fixture.version.as_deref(), Some("fixture 1.0"));
    assert_eq!(
        (fixture.signed_in, fixture.identity.as_deref()),
        (Some(true), Some("fixture"))
    );
    let unknown = DetectAgents {
        agents: Some(vec!["nobody".into()]),
        unchecked: false,
    };
    let e = c.call::<call::AgentsDetect>(&unknown).unwrap().unwrap_err();
    assert_eq!(e.code, align52_proto::Code::Invalid);
}

#[test]
fn a_core_lists_its_agents_as_it_starts_and_runs_their_commands_only_when_asked() {
    use align52_proto::{AgentHealth, ThoughtId, Time};
    let data = Folder::new("aa");
    let path = path_with(&agents(&data.0));
    let core = Core::start_env(&data.0, &["--detect"], &[("PATH", &path)]);
    let mut w = core.watch();
    // Found off the core's thread as it starts, by what needs no command of
    // theirs: their names and whether their program is there, with the time
    // zero, so a page names them and shows their rings at once.
    w.until("the agents are found", |m| m.agents.len() == 3);
    // A build with the test fixtures lists only the fixture agents, so no
    // test runs a real agent's commands.
    let ids: Vec<&str> = w.model.agents.keys().map(String::as_str).collect();
    assert_eq!(ids, ["fixture", "fixture-probed", "fixture-silent"]);
    // No program of theirs has run, and none does while nobody asks: what
    // only their commands say is not known.
    w.sync();
    for first in w.model.agents.values() {
        assert!(first.installed, "{first:?}");
        assert_eq!(
            (first.checked, first.signed_in, first.version.as_deref()),
            (Time::ZERO, None, None),
            "{first:?}"
        );
    }
    let first = w.model.agents["fixture"].clone();
    assert_eq!(first.name, "Fixture agent");
    // A fresh subscriber's snapshot holds them.
    assert_eq!(core.watch().model.agents.len(), 3);
    // The person looks at their agents: those whose commands this core has
    // not run are checked, each by its own.
    let unchecked = DetectAgents {
        agents: None,
        unchecked: true,
    };
    let looked: Vec<AgentHealth> = w.ok::<call::AgentsDetect>(&unchecked).agents;
    assert_eq!(looked.len(), 3);
    let fixture = looked[0].clone();
    assert!(fixture.installed && fixture.events && !fixture.stale);
    assert_eq!(
        (
            fixture.version.as_deref(),
            fixture.signed_in,
            fixture.identity.as_deref()
        ),
        (Some("fixture 1.0"), Some(true), Some("fixture"))
    );
    assert!(fixture.checked > Time::ZERO && fixture.rev > first.rev);
    w.until("the rows change", |m| m.agents["fixture"] == fixture);
    // Looking again runs nothing: the rows are as they were.
    let again = w.ok::<call::AgentsDetect>(&unchecked).agents;
    assert_eq!(again, looked);
    // Asked to check again, it does, at a new revision.
    let asked = DetectAgents {
        agents: Some(vec!["fixture".into()]),
        unchecked: false,
    };
    let Agents { agents } = w.ok::<call::AgentsDetect>(&asked);
    assert_eq!(agents.len(), 1);
    assert!(agents[0].rev > fixture.rev);
    w.until("the row changes", |m| {
        m.agents["fixture"].rev == agents[0].rev
    });
    assert_eq!(w.model.agents["fixture"], agents[0]);
    let said = agents[0].clone();
    // Kept off the core's thread, a moment after the reply.
    let kept = || std::fs::read_to_string(data.0.join("agents.json")).unwrap_or_default();
    let now = format!("\"checked\":{}", said.checked.get());
    for _ in 0..200 {
        if kept().contains(&now) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert!(kept().contains(&now), "{}", kept());
    drop(w);
    drop(core);

    // The next core on this folder knows what they said and when, without
    // running them: marked as said then, and not whom it was signed in as.
    let core = Core::start_env(&data.0, &["--detect"], &[("PATH", &path)]);
    let mut w = core.watch();
    w.until("the agents are found", |m| m.agents.len() == 3);
    let kept = w.model.agents["fixture"].clone();
    assert_eq!(
        (kept.checked, kept.signed_in, kept.version, kept.stale),
        (said.checked, Some(true), said.version.clone(), true)
    );
    assert_eq!(kept.identity, None);
    // The first thought it gives an agent has it look at that one, beside
    // the run: the row is then what its commands say now.
    let named = Capture {
        agent: Some("fixture".into()),
        ..typed(ThoughtId::mint(), "tidy up")
    };
    w.ok::<call::ThoughtCapture>(&named);
    w.until("the agent is looked at", |m| {
        let row = &m.agents["fixture"];
        !row.stale && row.checked >= said.checked && row.identity.is_some()
    });
    let others = ["fixture-probed", "fixture-silent"];
    assert!(others.iter().all(|id| w.model.agents[*id].stale));

    // Without being asked to, such a build lists nothing as it starts, and
    // looks at nothing by itself.
    let quiet = Folder::new("ab");
    let core = Core::start_env(&quiet.0, &[], &[("PATH", &path)]);
    let mut w = core.watch();
    w.sync();
    assert!(w.model.agents.is_empty());
    let named = Capture {
        agent: Some("fixture".into()),
        ..typed(ThoughtId::mint(), "tidy up")
    };
    w.ok::<call::ThoughtCapture>(&named);
    w.sync();
    assert!(w.model.agents.is_empty());
}

#[test]
fn a_run_whose_agent_needs_a_check_starts_once_it_passed() {
    let mut s = Scene::real("ap", "fixture-probed");
    let t = s.capture("tidy up");
    s.tick(HOLD_MS);
    assert_eq!(s.w.model.status(t), Status::Working);
    let session = s.w.model.thought(t).session_id.unwrap();
    s.w.until("the run starts after its check", |m| {
        m.session(session).terminal_id.is_some()
    });
    let terminal = s.w.model.session(session).terminal_id.unwrap();
    let argv = &s.w.model.terminals[&terminal].argv;
    assert_eq!(
        argv[1], "--probed",
        "the check's arguments follow the program: {argv:?}"
    );
    let mut screen = Screen::open(&s.core, terminal);
    screen.until("tidy up");
    screen.line("event:ready");
    s.w.until("its hooks report", |m| {
        m.session(session).state == align52_proto::SessionState::Idle
    });
}

// Asked headless (design §8): the command line of each tool, its answer in
// what it really printed, and what a run is told with a brief.

/// What a tool printed for a routing question, as recorded from it.
fn printed(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/agents")
        .join(name);
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn the_time_a_tool_names_is_read_on_the_persons_clock_and_an_hour_where_it_names_none() {
    use align52_core::agents::quota::{back, until};
    // 2026-11-19 14:00 UTC: 15:00 in Berlin, an hour ahead.
    let now = time(1_795_096_800_000);
    let berlin = |text: &str| until(back(text), now, 3600).get() / 1000;
    let hour = 1_795_096_800 + 3600;
    // Claude Code: today, the next day once the time has passed, a day it names.
    assert_eq!(
        berlin("You've hit your 5-hour limit · resets 4pm (Europe/Berlin)"),
        1_795_100_400
    );
    assert_eq!(berlin("· resets 2pm"), 1_795_096_800 - 3600 + 86_400);
    assert_eq!(
        berlin("· resets Nov 21, 4:30pm (Europe/Berlin)"),
        1_795_275_000
    );
    assert_eq!(berlin("· resets Nov 21, 2026, 4:30pm"), 1_795_275_000);
    assert_eq!(berlin("usage limit reached|1795100400"), 1_795_100_400);
    // Codex, with the day and without, and a clock of 24 hours.
    assert_eq!(
        berlin("or try again at Nov 20th, 2026 4:05 PM."),
        1_795_187_100
    );
    assert_eq!(berlin("Try again at 4:05 PM."), 1_795_100_700);
    assert_eq!(berlin("resets at 16:00"), 1_795_100_400);
    // Gemini's tools, in a length of time.
    assert_eq!(
        berlin("Your quota will reset after 2h30m5s."),
        1_795_096_800 + 9005
    );
    assert_eq!(
        berlin("try again in 2 hours and 5 minutes"),
        1_795_096_800 + 7500
    );
    // The same clock time elsewhere: 4pm in New York, five hours behind.
    assert_eq!(
        until(back("resets 4pm"), now, -5 * 3600).get() / 1000,
        1_795_122_000
    );
    // A date without a year that has passed is next year's.
    let december = time(1_798_632_000_000);
    assert_eq!(
        until(back("resets Jan 2, 9am"), december, 3600).get() / 1000,
        1_798_876_800
    );
    // No time, one that cannot be read, one passed, one more than eight
    // days ahead: an hour.
    for text in [
        "Try again later.",
        "resets soon",
        "resets in 9223372036854775807s",
        "resets in 9223372036854775807s 1s",
        "resets 25pm",
        "usage limit reached|1700000000",
        "usage limit reached|1899999999",
    ] {
        assert_eq!(berlin(text), hour, "{text}");
    }
}

#[test]
fn the_persons_words_follow_the_brief_as_each_agent_takes_them() {
    let (brief, words) = ("Fix the stutter.", "um, that thing, it stutters, fix it");
    let frame = "The text above is a brief written from what the person said. \
                 What they said follows, word for word; where the two differ, their words count.";
    let claude = agents::find("claude").unwrap();
    assert_eq!(
        claude.told(brief, words),
        format!("{brief}\n\n{frame}\n<persons_words>\n{words}\n</persons_words>")
    );
    let codex = agents::find("codex").unwrap();
    assert_eq!(
        codex.told(brief, words),
        format!("{brief}\n\n---\n{frame}\n\n{words}")
    );
    let agy = agents::find("agy").unwrap();
    assert_eq!(agy.told(brief, words), codex.told(brief, words));
    // A run is told both, as its last argument; without a brief that
    // differs, the words alone, once.
    for agent in [claude, codex, agy] {
        let both = Run {
            words: Some(words),
            ..run(brief, None, None)
        };
        let flag = if agent.id() == "agy" {
            "--prompt-interactive="
        } else {
            ""
        };
        assert_eq!(
            agent.launch(&both).last(),
            Some(&format!("{flag}{}", agent.told(brief, words)))
        );
        assert_eq!(
            agent.launch(&run(words, None, None)).last(),
            Some(&format!("{flag}{words}"))
        );
    }
}

#[test]
fn synthetic_prompts_start_a_turn_without_a_prompt_for_every_adapter() {
    let synthetic = [
        "<task-notification>\n<task-id>1</task-id>\n</task-notification>",
        "  <command-name>/clear</command-name>",
        "<command-message>compact</command-message>",
        "<command-args>--all</command-args>",
        "<local-command-stdout>ok</local-command-stdout>",
        "<local-command-stderr>warn</local-command-stderr>",
        "<local-command-caveat>note</local-command-caveat>",
        "<system-reminder>keep going</system-reminder>",
        "<bash-input>ls</bash-input>",
        "<bash-stdout>a.txt</bash-stdout>",
        "<bash-stderr>err</bash-stderr>",
        "<new-diagnostics>none</new-diagnostics>",
        "[Request interrupted by user for tool use]",
        "<environment_context>\n<cwd>/tmp</cwd>\n</environment_context>",
        "<user_instructions>be brief</user_instructions>",
        "<turn_aborted>cancelled</turn_aborted>",
        "   \n\t ",
    ];

    for text in synthetic {
        let claude = changed("claude", "user-prompt-submit", json!({ "prompt": text }));
        let Some(Heard::Event(e)) = heard("claude", &claude) else {
            panic!("claude {text:?}");
        };
        assert_eq!(
            e.event,
            Event::TurnStarted { prompt: None },
            "claude {text:?}"
        );

        let codex = changed("codex", "user-prompt-submit", json!({ "prompt": text }));
        let Some(Heard::Event(e)) = heard("codex", &codex) else {
            panic!("codex {text:?}");
        };
        assert_eq!(
            e.event,
            Event::TurnStarted { prompt: None },
            "codex {text:?}"
        );

        let pi = json!({
            "event": "before_agent_start",
            "session": SESSION,
            "at": "t.1",
            "prompt": text,
        })
        .to_string()
        .into_bytes();
        let Some(Heard::Event(e)) = heard("pi", &pi) else {
            panic!("pi {text:?}");
        };
        assert_eq!(e.event, Event::TurnStarted { prompt: None }, "pi {text:?}");
    }

    // Real prompts — even mentioning a synthetic tag mid-sentence — are kept.
    let real = "Fix why <task-notification> shows up in the sidebar";
    let claude = changed("claude", "user-prompt-submit", json!({ "prompt": real }));
    let Some(Heard::Event(e)) = heard("claude", &claude) else {
        panic!();
    };
    assert_eq!(
        e.event,
        Event::TurnStarted {
            prompt: Some(real.into())
        }
    );
}
