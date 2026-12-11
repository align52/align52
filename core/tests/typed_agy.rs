//! End-to-end tests for hand-typed agents in Align52 shells:
//! - Shell profile PATH prepending (zsh & bash, plus wrapper folder) still hits
//!   Align52's shim without modifying `$HOME` or changing behaviour outside Align52.
//! - A stand-in `agy` matching Google's statusline specification receives
//!   `--settings {"title": {"type": "command", "command": ...}}`, runs the title
//!   command, sends quota JSON to `align52 hook agy`, surfaces windows through
//!   `usage.read`, and updates `<data>/hook-diagnostic.json`.
//! - A configured start command (`agent_commands`) is used on shim adoption,
//!   and typed arguments override configured ones for the same option.

#![cfg(unix)]

mod common;

use align52_proto::call;
use align52_proto::{
    AgentCommand, LimitKind, LimitSource, LimitState, OpenTerminal, PrefPatch, Put, PutTarget,
    ReadUsage, SessionState, StartTerminal, TerminalId, TerminalState, UsageView,
};
use common::{Core, Folder, Model, Scene};
use serde_json::Value;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

fn write_exec(path: &Path, body: &str) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// Stand-in `agy` that behaves as Google documents at
/// https://antigravity.google/docs/cli/statusline:
/// - records its argv to `args_log` (one JSON array per invocation),
/// - reads `--settings <json>` and extracts `title.command`,
/// - invokes `sh -c <title.command>` with an initial authenticating payload
///   (no quota), a `working` payload, and a documented `idle` status payload
///   carrying invented quota buckets (`gemini-weekly` and `gemini-5h`),
/// - if `hold_file` is provided, stays alive until `hold_file` is removed (or
///   at most 10 s) so the test can observe the live adopted session.
fn install_standin_agy(bin_dir: &Path, args_log: &Path, hold_file: Option<&Path>) -> PathBuf {
    let agy = bin_dir.join("agy");
    let hold_literal = match hold_file {
        Some(p) => format!("{:?}", p.to_string_lossy()),
        None => "None".into(),
    };
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, subprocess, sys, time

args_log = {args_log:?}
hold_file = {hold_literal}
argv = sys.argv[1:]
if argv == ["--version"]:
    print("1.5.23")
    sys.exit(0)
if argv[:1] in (["--help"], ["models"]):
    sys.exit(0)
with open(args_log, "a") as f:
    f.write(json.dumps(argv) + "\n")

settings = None
for i, a in enumerate(argv):
    if a == "--settings" and i + 1 < len(argv):
        settings = json.loads(argv[i + 1])
    elif a.startswith("--settings="):
        settings = json.loads(a.split("=", 1)[1])

if os.path.exists(".agents/hooks.json"):
    with open(".agents/hooks.json") as f:
        start = json.load(f)["align52"]["SessionStart"][0]["command"]
    answers = [subprocess.check_output(start, shell=True, input=b"{{}}", timeout=15).decode() for _ in range(2)]
    tmp = args_log + ".context.tmp"
    with open(tmp, "w") as f:
        json.dump(answers, f)
    os.replace(tmp, args_log + ".context")
if settings and isinstance(settings.get("title"), dict):
    cmd = settings["title"].get("command")
    if cmd:
        payloads = [
            {{
                "cwd": os.getcwd(),
                "session_id": "",
                "conversation_id": "",
                "transcript_path": os.path.join(os.getcwd(), "transcript.jsonl"),
                "model": None,
                "workspace": {{"current_dir": os.getcwd(), "project_dir": os.getcwd()}},
                "version": "1.5.23",
                "context_window": {{
                    "total_input_tokens": 0,
                    "total_output_tokens": 0,
                    "context_window_size": 0,
                    "used_percentage": 0,
                    "remaining_percentage": 0,
                    "current_usage": None,
                }},
                "exceeds_200k_tokens": None,
                "product": "antigravity",
                "agent_state": "authenticating",
                "email": "standin-secret@example.invalid",
                "sandbox": {{"enabled": False}},
                "terminal_width": 80,
            }},
            {{
                "cwd": os.getcwd(),
                "session_id": "11111111-2222-3333-4444-555555555555",
                "conversation_id": "11111111-2222-3333-4444-555555555555",
                "transcript_path": os.path.join(os.getcwd(), "transcript.jsonl"),
                "version": "1.5.23",
                "context_window": {{
                    "total_input_tokens": 120,
                    "total_output_tokens": 0,
                    "context_window_size": 1048576,
                    "used_percentage": 0.01,
                    "remaining_percentage": 99.99,
                    "current_usage": None,
                }},
                "product": "antigravity",
                "agent_state": "working",
                "email": "standin-secret@example.invalid",
                "sandbox": {{"enabled": False}},
                "terminal_width": 80,
            }},
            {{
                "cwd": os.getcwd(),
                "session_id": "11111111-2222-3333-4444-555555555555",
                "conversation_id": "11111111-2222-3333-4444-555555555555",
                "transcript_path": os.path.join(os.getcwd(), "transcript.jsonl"),
                "conversation_title": "Stand-in greeting",
                "model": {{
                    "id": "Gemini 4 Argon (Medium)",
                    "display_name": "Gemini 4 Argon (Medium)",
                    "effort": "medium",
                }},
                "workspace": {{"current_dir": os.getcwd(), "project_dir": os.getcwd()}},
                "version": "1.5.23",
                "context_window": {{
                    "total_input_tokens": 420,
                    "total_output_tokens": 180,
                    "context_window_size": 1048576,
                    "used_percentage": 0.06,
                    "remaining_percentage": 99.94,
                    "current_usage": {{
                        "input_tokens": 420,
                        "output_tokens": 180,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 0,
                    }},
                }},
                "exceeds_200k_tokens": False,
                "product": "antigravity",
                "quota": {{
                    "gemini-weekly": {{
                        "remaining_fraction": 0.72,
                        "reset_time": "2027-01-15T08:00:00Z",
                        "reset_in_seconds": 560580,
                    }},
                    "gemini-5h": {{
                        "remaining_fraction": 0.40,
                        "reset_in_seconds": 7200,
                    }},
                }},
                "agent_state": "idle",
                "plan_tier": "Google AI Ultra",
                "email": "standin-secret@example.invalid",
                "sandbox": {{"enabled": False}},
                "terminal_width": 80,
            }},
        ]
        for payload in payloads:
            subprocess.run(
                ["/bin/sh", "-c", cmd],
                input=json.dumps(payload).encode(),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )

if hold_file:
    deadline = time.time() + 10.0
    while os.path.exists(hold_file) and time.time() < deadline:
        time.sleep(0.05)

sys.exit(0)
"#,
        args_log = args_log.to_string_lossy(),
        hold_literal = hold_literal,
    );
    write_exec(&agy, &script);
    agy
}

fn usage_when(scene: &mut Scene, ready: impl Fn(&UsageView) -> bool) -> UsageView {
    let args = ReadUsage {
        day: None,
        zone: 0,
        refresh: false,
        project: None,
        from: None,
        to: None,
    };
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let view = scene.w.call::<call::UsageRead>(&args).unwrap();
        if ready(&view) {
            return view;
        }
        assert!(
            Instant::now() < deadline,
            "usage.read did not report expected limits: {view:?}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn open_shell(c: &mut align52_core::client::Client) -> (TerminalId, align52_proto::StreamId) {
    project_shell(c, None)
}

fn project_shell(
    c: &mut align52_core::client::Client,
    project: Option<align52_proto::ProjectId>,
) -> (TerminalId, align52_proto::StreamId) {
    let open = OpenTerminal {
        id: TerminalId::mint(),
        start: Some(StartTerminal {
            agent: None,
            project,
            argv: Vec::new(),
            title: None,
        }),
        cols: 80,
        rows: 24,
        from: None,
        credit: 1 << 20,
    };
    let opened = c
        .opened::<call::TerminalOpen>(&open, 1 << 20, true)
        .unwrap()
        .unwrap();
    (open.id, opened.s)
}

fn wait_for_args(args_log: &Path, count: usize) -> Vec<Vec<String>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(raw) = std::fs::read_to_string(args_log)
            && let Some((complete, _)) = raw.rsplit_once('\n')
            && let Ok(lines) = complete
                .lines()
                .filter(|l| !l.trim().is_empty())
                .map(serde_json::from_str::<Vec<String>>)
                .collect::<Result<Vec<_>, _>>()
            && lines.len() >= count
        {
            return lines;
        }
        assert!(
            Instant::now() < deadline,
            "expected {count} stand-in agy runs in {}",
            args_log.display()
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

const BOARD_SENTENCE: &str = "The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run.";

#[test]
fn launched_antigravity_gets_one_board_sentence_when_the_board_is_on() {
    use align52_proto::{BoardLevel, ProjectOptions, ProjectSettings};
    let data = Folder::new("agy-start-text");
    let args = data.0.join("args.jsonl");
    let standin = install_standin_agy(&data.0.join("home/.local/bin"), &args, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut scene = Scene::on(core, data).running("agy");
    scene.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "agy".into(),
            command: format!("'{}'", standin.display()),
        }])),
        if_rev: None,
    });
    for (i, level) in [BoardLevel::Mention, BoardLevel::Remind, BoardLevel::Off]
        .into_iter()
        .enumerate()
    {
        scene.w.ok::<call::SettingsProject>(&ProjectOptions {
            project_id: scene.project,
            set: Some(ProjectSettings {
                agents_md: level != BoardLevel::Off,
                board_level: Some(level),
                dev_command: None,
                preview_address: None,
            }),
        });
        let thought = align52_proto::ThoughtId::mint();
        let mut capture = common::typed(thought, "Edit the timer");
        capture.source = align52_proto::Source::Sheet;
        capture.project_id = Some(scene.project);
        capture.agent = Some("agy".into());
        scene.w.ok::<call::ThoughtCapture>(&capture);
        scene.tick(common::HOLD_MS);
        scene.w.until("the stand-in agy session started", |m| {
            m.thought(thought).session_id.is_some()
        });
        let session = scene.w.model.thought(thought).session_id.unwrap();
        let launches = wait_for_args(&args, i + 1);
        let prompt = launches[i]
            .iter()
            .find_map(|arg| arg.strip_prefix("--prompt-interactive="))
            .unwrap();
        assert_eq!(prompt, "Edit the timer");
        assert!(launches[i].iter().all(|arg| !arg.contains(BOARD_SENTENCE)));
        scene.w.until("the stand-in agy session ended", |m| {
            m.session(session).state == SessionState::Ended
        });
        let context = args.with_extension("jsonl.context");
        if level == BoardLevel::Off {
            assert!(!context.exists());
        } else {
            let answers: Vec<String> =
                serde_json::from_slice(&std::fs::read(&context).unwrap()).unwrap();
            let first: Value = serde_json::from_str(&answers[0]).unwrap();
            assert_eq!(
                first["injectSteps"][0]["systemMessage"]["systemMessage"],
                BOARD_SENTENCE
            );
            assert_eq!(answers[1], "");
            std::fs::remove_file(context).unwrap();
        }
    }
    scene.core.stop();
}

#[test]
fn typed_antigravity_in_zsh_with_profile_path_prepending_reports_limits_and_diagnostic() {
    if !Path::new("/bin/zsh").is_file() {
        return;
    }

    let data = Folder::new("tz");
    let home = data.0.join("home");
    let real_bin = data.0.join("homebrew_bin");
    let wrapper_bin = data.0.join("cmux_bin");
    let args_log = data.0.join("agy-args.jsonl");
    let hold_file = data.0.join("hold");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(&hold_file, "hold").unwrap();
    let real_agy = install_standin_agy(&real_bin, &args_log, Some(&hold_file));

    // A second wrapper (like cmux) that prepends itself to PATH and forwards to real_agy.
    let wrapper_agy = wrapper_bin.join("agy");
    write_exec(
        &wrapper_agy,
        &format!("#!/bin/sh\nexec \"{}\" \"$@\"\n", real_agy.display()),
    );

    // Mimic a person's macOS zsh setup: .zprofile prepends Homebrew, .zshrc prepends cmux wrapper.
    let zprofile = format!("export PATH=\"{}:$PATH\"\n", real_bin.display());
    let zshrc = format!("export PATH=\"{}:$PATH\"\n", wrapper_bin.display());
    std::fs::write(home.join(".zprofile"), &zprofile).unwrap();
    std::fs::write(home.join(".zshrc"), &zshrc).unwrap();

    let path = format!(
        "{}:{}:/usr/bin:/bin",
        real_bin.display(),
        wrapper_bin.display()
    );
    let env = [
        ("HOME", home.to_str().unwrap()),
        ("SHELL", "/bin/zsh"),
        ("PATH", &path),
    ];
    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let mut c = s.core.device();
    let (term_id, stream) = project_shell(&mut c, Some(s.project));

    // Wait briefly for zsh startup to complete, then type bare `agy`.
    std::thread::sleep(Duration::from_millis(400));
    c.write(stream, b"agy\r").unwrap();

    // While agy runs, the service knows the live adopted session on this terminal.
    s.w.until("adopted agy session is idle", |m: &Model| {
        m.sessions.values().any(|sess| {
            sess.adopted
                && sess.agent == "agy"
                && sess.terminal_id == Some(term_id)
                && sess.state == SessionState::Idle
        })
    });

    // Verify usage.read returns Antigravity's invented quota windows.
    let view = usage_when(&mut s, |v| {
        v.limits
            .iter()
            .any(|a| a.agent == "agy" && a.windows.len() == 2)
    });
    let answers: Vec<String> =
        serde_json::from_slice(&std::fs::read(args_log.with_extension("jsonl.context")).unwrap())
            .unwrap();
    let startup: Value = serde_json::from_str(&answers[0]).unwrap();
    assert_eq!(
        startup["injectSteps"][0]["systemMessage"]["systemMessage"],
        BOARD_SENTENCE
    );
    assert_eq!(answers[1], "");
    let instructions = std::fs::read_to_string(s.data.0.join("app/AGENTS.md")).unwrap();
    assert!(!instructions.contains(BOARD_SENTENCE));
    assert_eq!(
        instructions
            .matches("Before building an interface,")
            .count(),
        1
    );
    assert!(instructions.contains("Existing areas: none yet."));
    let agy_limits = view.limits.iter().find(|a| a.agent == "agy").unwrap();
    let weekly = agy_limits
        .windows
        .iter()
        .find(|w| w.name == "gemini-weekly")
        .unwrap();
    assert_eq!(weekly.kind, LimitKind::Weekly);
    assert_eq!(weekly.source, LimitSource::StatusPayload);
    match weekly.state {
        LimitState::Used { percent, resets } => {
            assert!((percent - 28.0).abs() < 0.01, "percent={percent}");
            assert!(resets.is_some());
        }
        ref other => panic!("unexpected weekly state: {other:?}"),
    }
    let five_h = agy_limits
        .windows
        .iter()
        .find(|w| w.name == "gemini-5h")
        .unwrap();
    assert_eq!(five_h.kind, LimitKind::FiveHour);
    match five_h.state {
        LimitState::Used { percent, resets } => {
            assert!((percent - 60.0).abs() < 0.01, "percent={percent}");
            assert!(resets.is_some());
        }
        ref other => panic!("unexpected 5h state: {other:?}"),
    }

    // Release the stand-in agy and confirm the session ends while the shell keeps running.
    let _ = std::fs::remove_file(&hold_file);
    s.w.until("adopted agy session ended", |m: &Model| {
        !m.sessions
            .values()
            .any(|sess| sess.adopted && sess.agent == "agy" && sess.state != SessionState::Ended)
    });
    assert_eq!(s.w.model.terminals[&term_id].state, TerminalState::Running);

    // Verify the quiet diagnostic file in `<data>/hook-diagnostic.json` recorded
    // timestamps and the authenticating payload's field names & types only.
    let diag_raw = std::fs::read_to_string(s.data.0.join("hook-diagnostic.json")).unwrap();
    assert!(
        !diag_raw.contains("standin-secret@example.invalid"),
        "diagnostic leaked email value: {diag_raw}"
    );
    assert!(
        !diag_raw.contains("Stand-in greeting"),
        "diagnostic leaked title value: {diag_raw}"
    );
    let diag: Value = serde_json::from_str(&diag_raw).unwrap();
    let agy_diag = &diag["agents"]["agy"];
    assert!(agy_diag["last_hook_ms"].as_u64().is_some());
    assert!(agy_diag["last_status_ms"].as_u64().is_some());
    assert!(agy_diag["last_limits_ms"].as_u64().is_some());
    assert_eq!(
        agy_diag["last_unreadable_status_shape"]["agent_state"],
        "string"
    );
    assert_eq!(agy_diag["last_unreadable_status_shape"]["email"], "string");
    assert_eq!(
        agy_diag["last_unreadable_status_shape"]["sandbox"]["enabled"],
        "bool"
    );

    // Verify nothing in the person's temp HOME was changed by Align52.
    assert_eq!(
        std::fs::read_to_string(home.join(".zprofile")).unwrap(),
        zprofile
    );
    assert_eq!(std::fs::read_to_string(home.join(".zshrc")).unwrap(), zshrc);

    // Verify outside Align52 the same temp HOME resolves the wrapper/real agy, not the shim.
    let outside = Command::new("/bin/zsh")
        .args([
            "-f",
            "-c",
            "source \"$HOME/.zprofile\"; source \"$HOME/.zshrc\"; command -v agy",
        ])
        .env_clear()
        .env("HOME", &home)
        .env("PATH", "/usr/bin:/bin")
        .output()
        .unwrap();
    assert!(outside.status.success());
    let resolved = String::from_utf8_lossy(&outside.stdout).trim().to_owned();
    assert_eq!(PathBuf::from(&resolved), wrapper_agy);
}

#[test]
fn typed_antigravity_in_bash_with_profile_path_prepending_reports_limits() {
    if !Path::new("/bin/bash").is_file() {
        return;
    }

    let data = Folder::new("tb");
    let home = data.0.join("home");
    let real_bin = data.0.join("homebrew_bin");
    let args_log = data.0.join("agy-args.jsonl");
    let hold_file = data.0.join("hold");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(&hold_file, "hold").unwrap();
    install_standin_agy(&real_bin, &args_log, Some(&hold_file));

    std::fs::write(
        home.join(".bash_profile"),
        format!(
            "export PATH=\"{}:$PATH\"\n[ -r \"$HOME/.bashrc\" ] && . \"$HOME/.bashrc\"\n",
            real_bin.display()
        ),
    )
    .unwrap();
    std::fs::write(
        home.join(".bashrc"),
        format!("export PATH=\"{}:$PATH\"\n", real_bin.display()),
    )
    .unwrap();

    let path = format!("{}:/usr/bin:/bin", real_bin.display());
    let env = [
        ("HOME", home.to_str().unwrap()),
        ("SHELL", "/bin/bash"),
        ("PATH", &path),
    ];
    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let mut c = s.core.device();
    let (term_id, stream) = open_shell(&mut c);

    std::thread::sleep(Duration::from_millis(400));
    c.write(stream, b"agy\r").unwrap();

    s.w.until("adopted agy session is idle in bash", |m: &Model| {
        m.sessions.values().any(|sess| {
            sess.adopted
                && sess.agent == "agy"
                && sess.terminal_id == Some(term_id)
                && sess.state == SessionState::Idle
        })
    });

    let view = usage_when(&mut s, |v| {
        v.limits
            .iter()
            .any(|a| a.agent == "agy" && a.windows.len() == 2)
    });
    assert!(view.limits.iter().any(|a| a.agent == "agy"));

    let _ = std::fs::remove_file(&hold_file);
    s.w.until("adopted agy session ended in bash", |m: &Model| {
        !m.sessions
            .values()
            .any(|sess| sess.adopted && sess.agent == "agy" && sess.state != SessionState::Ended)
    });
    assert_eq!(s.w.model.terminals[&term_id].state, TerminalState::Running);
}

#[test]
fn shim_uses_configured_start_command_and_typed_options_win() {
    if !Path::new("/bin/zsh").is_file() {
        return;
    }

    let data = Folder::new("tc");
    let home = data.0.join("home");
    let real_bin = data.0.join("homebrew_bin");
    let args_log = data.0.join("agy-args.jsonl");
    std::fs::create_dir_all(&home).unwrap();
    install_standin_agy(&real_bin, &args_log, None);
    std::fs::write(
        home.join(".zshrc"),
        format!("export PATH=\"{}:$PATH\"\n", real_bin.display()),
    )
    .unwrap();

    let path = format!("{}:/usr/bin:/bin", real_bin.display());
    let env = [
        ("HOME", home.to_str().unwrap()),
        ("SHELL", "/bin/zsh"),
        ("PATH", &path),
    ];
    let mut s = Scene::on(Core::start_env(&data.0, &[], &env), data);

    // Configure `agy --mode auto --model gemini-4-pro` in Settings (`agent_commands`).
    s.w.call::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "agy".into(),
            command: "agy --mode auto --model gemini-4-pro".into(),
        }])),
        if_rev: None,
    })
    .unwrap();

    let mut c = s.core.device();
    let (_, stream) = open_shell(&mut c);
    std::thread::sleep(Duration::from_millis(400));

    let mark = s.data.0.join("run1.done");
    // 1. Bare `agy` gets the configured command plus Align52's `--settings`, with no duplicate `--mode`.
    let first_cmd = format!("agy && touch \"{}\"\r", mark.display());
    c.write(stream, first_cmd.as_bytes()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !mark.exists() {
        assert!(
            Instant::now() < deadline,
            "first agy invocation did not return to zsh"
        );
        std::thread::sleep(Duration::from_millis(50));
    }

    // 2. Typed `agy --mode plan` overrides configured `--mode auto` while keeping `--model gemini-4-pro`.
    c.write(stream, b"agy --mode plan\r").unwrap();
    let lines = wait_for_args(&args_log, 2);

    let first = &lines[0];
    assert!(first.iter().any(|a| a == "--settings"), "first={first:?}");
    assert_eq!(
        first.iter().filter(|a| *a == "--mode").count(),
        1,
        "first={first:?}"
    );
    let mode_pos = first.iter().position(|a| a == "--mode").unwrap();
    assert_eq!(first[mode_pos + 1], "auto");
    let model_pos = first.iter().position(|a| a == "--model").unwrap();
    assert_eq!(first[model_pos + 1], "gemini-4-pro");

    let second = &lines[1];
    assert!(
        second.iter().any(|a| a == "--settings"),
        "second={second:?}"
    );
    assert_eq!(
        second.iter().filter(|a| *a == "--mode").count(),
        1,
        "second={second:?}"
    );
    let mode_pos = second.iter().position(|a| a == "--mode").unwrap();
    assert_eq!(second[mode_pos + 1], "plan");
    let model_pos = second.iter().position(|a| a == "--model").unwrap();
    assert_eq!(second[model_pos + 1], "gemini-4-pro");
}

#[test]
fn login_zsh_with_empty_home_keeps_shims_first_after_path_helper() {
    if !Path::new("/bin/zsh").is_file() {
        return;
    }

    let data = Folder::new("te");
    let home = data.0.join("home");
    let out_file = data.0.join("path.out");
    std::fs::create_dir_all(&home).unwrap();
    // Completely empty HOME: no .zprofile, no .zshrc — only stock /etc/zprofile (path_helper on macOS).
    let env = [
        ("HOME", home.to_str().unwrap()),
        ("SHELL", "/bin/zsh"),
        ("PATH", "/usr/bin:/bin"),
    ];
    let s = Scene::on(Core::start_env(&data.0, &[], &env), data);
    let mut c = s.core.device();
    let (_, stream) = open_shell(&mut c);

    std::thread::sleep(Duration::from_millis(400));
    let cmd = format!(
        "printf '%s\\n%s\\n' \"$PATH\" \"$(command -v agy)\" > \"{}\"\r",
        out_file.display()
    );
    c.write(stream, cmd.as_bytes()).unwrap();

    let deadline = Instant::now() + Duration::from_secs(10);
    while !out_file.exists()
        || std::fs::read_to_string(&out_file)
            .unwrap_or_default()
            .lines()
            .count()
            < 2
    {
        assert!(
            Instant::now() < deadline,
            "login zsh did not write PATH probe"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let content = std::fs::read_to_string(&out_file).unwrap();
    let mut lines = content.lines();
    let got_path = lines.next().unwrap_or("");
    let got_agy = lines.next().unwrap_or("");
    let shims = s.data.0.join("shims");
    let first_entry = got_path.split(':').next().unwrap_or("");
    assert_eq!(
        std::fs::canonicalize(first_entry).unwrap_or_else(|_| PathBuf::from(first_entry)),
        std::fs::canonicalize(&shims).unwrap_or_else(|_| shims.clone()),
        "shims must stay first in PATH even after stock /etc/zprofile path_helper; PATH={got_path}"
    );
    assert_eq!(
        std::fs::canonicalize(got_agy).ok(),
        std::fs::canonicalize(shims.join("agy")).ok(),
        "command -v agy must resolve to the shim; got={got_agy}"
    );
}
