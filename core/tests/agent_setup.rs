//! End-to-end proofs for C3 per-run agent setup:
//! - zero standing files written outside `.align52/` on project open or any agent start
//! - per-run delivery across Claude Code, Codex, Antigravity, Pi and OpenCode (start, resume,
//!   Off/Mention/Remind, sandbox and remote)
//! - single-source kit unpacked into `<data>/kit` (and `.align52/guide/` only for workspace-bound agents)
//! - moment-of-use CLI teaching lines (active in agent sessions, quiet in plain scripts)
//! - idempotent, once-per-open upgrade stripping and full project removal.

#![cfg(unix)]

mod common;

use align52_core::roles;
use align52_proto::call;
use align52_proto::{
    AddProject, AgentCommand, BoardLevel, OpenTerminal, PrefPatch, ProjectId, ProjectOptions,
    ProjectSettings, Put, PutTarget, Secret, SessionId, SessionState, Source, StartTerminal,
    StreamId, TerminalId, ThoughtId,
};
use common::{Core, EXE, Folder, Model, Scene};
use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

fn hex(token: &Secret) -> String {
    serde_json::to_value(token)
        .unwrap()
        .as_str()
        .unwrap()
        .into()
}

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

fn role(data: &Path, token: &Secret, args: &[&str]) -> Command {
    let mut c = bare(Path::new(EXE), args);
    c.env(roles::SOCKET, data.join("core.sock"));
    c.env(roles::TOKEN, hex(token));
    c
}

fn run(mut c: Command, stdin: &str) -> Output {
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = c.spawn().unwrap();
    let written = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    if let Err(e) = written {
        assert_eq!(e.kind(), std::io::ErrorKind::BrokenPipe, "{e}");
    }
    child.wait_with_output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn started(s: &mut Scene, prompt: &str) -> (ThoughtId, SessionId, Secret) {
    let t = s.capture(prompt);
    s.tick(common::HOLD_MS);
    let session = s.w.model.thought(t).session_id.unwrap();
    let log = s.log();
    let token = log
        .launched
        .iter()
        .find(|l| l.session == session)
        .unwrap()
        .token
        .clone();
    (t, session, token)
}

fn project_shell(
    c: &mut align52_core::client::Client,
    project: Option<ProjectId>,
) -> (TerminalId, StreamId) {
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

fn walk_relative(root: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            out.insert(rel);
            if is_dir {
                stack.push(path);
            }
        }
    }
    out
}

fn write_exec(path: &Path, body: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// Stand-in script that records argv and selected env vars to a JSONL file,
/// responds cleanly to `--version` and Codex's `app-server` hook probe, and exits.
fn install_standin_agent(dir: &Path, program: &str, log: &Path) -> PathBuf {
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, sys

log = {log:?}
prog = {program:?}
argv = sys.argv[1:]
if any(flag in argv for flag in ("--version", "--help", "--list-models", "--offline")) or argv[:1] in (["auth"], ["login"], ["models"]):
    if argv == ["--version"]:
        print("2.1.352 (standin)" if prog == "claude" else "0.169.0")
    sys.exit(0)
if prog == "codex" and "app-server" in argv:
    # Answer initialize + hooks/list with the sessionFlags hooks from -c hooks.*
    hooks = []
    i = 0
    while i < len(argv):
        if argv[i] == "-c" and i + 1 < len(argv) and argv[i + 1].startswith("hooks."):
            spec = argv[i + 1]
            ev = spec.split(".", 1)[1].split("=", 1)[0]
            cmd_start = spec.find('command="') + len('command="')
            cmd_end = spec.find('",timeout=', cmd_start)
            cmd = json.loads('"' + spec[cmd_start:cmd_end] + '"')
            ev_camel = ev[0].lower() + ev[1:]
            hooks.append({{
                "key": f"session:{{ev_camel}}:0:0",
                "currentHash": f"hash-{{ev_camel}}",
                "source": "sessionFlags",
                "eventName": ev_camel,
                "command": cmd,
                "trustStatus": "untrusted",
            }})
            i += 2
            continue
        i += 1
    for line in sys.stdin:
        msg = json.loads(line)
        mid = msg.get("id")
        if mid == 1:
            print(json.dumps({{"id": 1, "result": {{}}}}), flush=True)
        elif mid == 2:
            print(json.dumps({{"id": 2, "result": {{"data": [{{"hooks": hooks}}]}}}}), flush=True)
            break
    sys.exit(0)

record = {{
    "program": prog,
    "argv": argv,
    "cwd": os.getcwd(),
    "env": {{
        k: os.environ.get(k)
        for k in ("ALIGN52_START_INSTRUCTIONS", "OPENCODE_CONFIG_CONTENT", "ALIGN52_AGY_HOOK", "ALIGN52_PAGES_EXE", "ALIGN52_RUN_PAGES_EXE", "ALIGN52_SANDBOX", "ALIGN52_BOARD_TEACH", "ALIGN52_KIT_DIR", "ALIGN52_BOARD_FALLBACK")
        if k in os.environ
    }},
}}
with open(log, "a") as f:
    f.write(json.dumps(record) + "\n")
"#
    );
    let path = dir.join(program);
    write_exec(&path, &script);
    path
}

fn wait_records(log: &Path, count: usize) -> Vec<serde_json::Value> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Ok(raw) = fs::read_to_string(log) {
            let rows: Vec<serde_json::Value> = raw
                .lines()
                .filter(|l| !l.trim().is_empty())
                .filter_map(|l| serde_json::from_str(l).ok())
                .collect();
            if rows.len() >= count {
                return rows;
            }
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {count} stand-in launch record(s) in {}",
            log.display()
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn opening_a_project_and_starting_every_agent_writes_nothing_outside_dot_align52() {
    let data = Folder::new("no-standing-files");
    let bin = data.0.join("standin-bin");
    let log = data.0.join("launches.jsonl");
    let mut commands = Vec::new();
    for (agent, program) in [
        ("claude", "claude"),
        ("codex", "codex"),
        ("agy", "agy"),
        ("pi", "pi"),
        ("opencode", "opencode"),
    ] {
        let exe = install_standin_agent(&bin, program, &log);
        commands.push(AgentCommand {
            agent: agent.into(),
            command: format!("'{}'", exe.display()),
        });
    }
    // Plant personal files and capture their exact bytes BEFORE opening the project
    // (review-5 weak-test repair: opening-only writers must be caught).
    let project_dir = data.0.join("app");
    fs::create_dir_all(project_dir.join(".claude")).unwrap();
    fs::write(project_dir.join("README.md"), "# Demo\n").unwrap();
    fs::write(project_dir.join("AGENTS.md"), "Owner AGENTS notes.\n").unwrap();
    fs::write(project_dir.join("CLAUDE.md"), "Owner CLAUDE notes.\n").unwrap();
    fs::write(project_dir.join(".gitignore"), "target/\n").unwrap();
    fs::write(
        project_dir.join(".claude/settings.local.json"),
        "{\"permissions\":{\"allow\":[\"Bash(git status)\"]}}\n",
    )
    .unwrap();

    let snapshot_outside = |root: &Path| -> std::collections::BTreeMap<String, Vec<u8>> {
        walk_relative(root)
            .into_iter()
            .filter(|e| e != ".align52" && !e.starts_with(".align52/"))
            .filter_map(|e| {
                let p = root.join(&e);
                p.is_file().then(|| (e, fs::read(p).unwrap()))
            })
            .collect()
    };
    let bytes_before = snapshot_outside(&project_dir);

    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut scene = Scene::on(core, data).running("claude");
    scene.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(commands)),
        if_rev: None,
    });

    // After opening a project, nothing outside `.align52/` was added or altered.
    assert_eq!(
        snapshot_outside(&project_dir),
        bytes_before,
        "opening a project must neither add nor edit files outside .align52/"
    );

    // Start each of the five agents at Mention, Remind and Off.
    let mut expected_count = 0;
    for level in [BoardLevel::Mention, BoardLevel::Remind, BoardLevel::Off] {
        scene.w.ok::<call::SettingsProject>(&ProjectOptions {
            project_id: scene.project,
            set: Some(ProjectSettings {
                agents_md: level != BoardLevel::Off,
                board_level: Some(level),
                dev_command: None,
                preview_address: None,
            }),
        });
        for agent in ["claude", "codex", "agy", "pi", "opencode"] {
            let thought = ThoughtId::mint();
            let mut capture = common::typed(thought, "Design the settings page");
            capture.source = Source::Sheet;
            capture.project_id = Some(scene.project);
            capture.agent = Some(agent.into());
            scene.w.ok::<call::ThoughtCapture>(&capture);
            scene.tick(common::HOLD_MS);
            scene.w.until("agent session started", |m| {
                m.thought(thought).session_id.is_some()
            });
            let sid = scene.w.model.thought(thought).session_id.unwrap();
            expected_count += 1;
            let rows = wait_records(&log, expected_count);
            let row = rows.last().unwrap();
            let argv: Vec<String> = row["argv"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            // Legacy hook variables and deleted fallback env must NEVER be passed.
            for forbidden in [
                "ALIGN52_PAGES_EXE",
                "ALIGN52_AGY_HOOK",
                "ALIGN52_BOARD_FALLBACK",
            ] {
                assert!(
                    row["env"].get(forbidden).is_none(),
                    "{agent} at {level:?} must never pass {forbidden}: {:?}",
                    row["env"]
                );
            }
            assert!(
                row["env"].get("ALIGN52_RUN_PAGES_EXE").is_some(),
                "{agent} at {level:?} should receive ALIGN52_RUN_PAGES_EXE"
            );
            let delivery = align52_core::plan_runs::delivery_for(agent, level, &scene.data.0);
            if level == BoardLevel::Off {
                assert!(
                    !argv.iter().any(|a| a.contains("Align52 board")),
                    "{agent} Off leaked board text: {argv:?}"
                );
                assert!(!argv.iter().any(|a| a == "--plugin-dir"));
                assert!(row["env"].get("ALIGN52_START_INSTRUCTIONS").is_none());
            } else {
                match agent {
                    "claude" => {
                        assert!(
                            argv.windows(2)
                                .any(|w| w == ["--append-system-prompt", &delivery.sentence]),
                            "claude {level:?}: {argv:?}"
                        );
                        let plugin = scene.data.0.join("kit").to_string_lossy().into_owned();
                        assert!(argv.windows(2).any(|w| w == ["--plugin-dir", &plugin]));
                    }
                    "codex" => {
                        assert!(
                            argv.windows(2).any(|w| {
                                w[0] == "-c"
                                    && w[1].starts_with("developer_instructions=")
                                    && w[1].contains("End your turn and ask the person to choose")
                                    && w[1].contains("kit/skills/align52-board/SKILL.md")
                            }),
                            "codex {level:?}: {argv:?}"
                        );
                    }
                    "agy" => {
                        let prompt = argv
                            .iter()
                            .find_map(|a| a.strip_prefix("--prompt-interactive="))
                            .unwrap();
                        assert!(prompt.contains(&delivery.sentence));
                        assert!(prompt.contains("align52 --help"));
                        assert!(prompt.contains("align52 help board"));
                        assert!(!prompt.contains(".align52/guide"));
                        assert!(!project_dir.join(".align52/guide").exists());
                    }
                    "pi" => {
                        assert!(
                            argv.windows(2)
                                .any(|w| w == ["--append-system-prompt", &delivery.sentence])
                        );
                    }
                    "opencode" => {
                        assert_eq!(
                            row["env"]["ALIGN52_START_INSTRUCTIONS"].as_str(),
                            Some(delivery.sentence.as_str())
                        );
                        assert!(delivery.sentence.contains("align52 --help"));
                        assert!(delivery.sentence.contains("align52 help board"));
                        assert!(!delivery.sentence.contains(".align52/guide"));
                        assert!(!project_dir.join(".align52/guide").exists());
                    }
                    _ => unreachable!(),
                }
            }
            scene.w.until("agent session ended", |m| {
                m.session(sid).state == SessionState::Ended
            });
            // After EVERY start: zero files added OR modified outside `.align52/`.
            assert_eq!(
                snapshot_outside(&project_dir),
                bytes_before,
                "after {agent} at {level:?}, file outside .align52/ was created or modified"
            );
        }
    }

    // Verify kit files in `<data>/kit` are unpacked and readable.
    let skill_dir = align52_core::project_guide::kit_skill_dir(&scene.data.0);
    assert!(
        scene
            .data
            .0
            .join("kit/.claude-plugin/plugin.json")
            .is_file()
    );
    for (rel, expected) in align52_core::project_guide::kit_files() {
        assert_eq!(fs::read_to_string(skill_dir.join(rel)).unwrap(), expected);
    }
    scene.core.stop();
}

#[test]
fn no_agent_ever_unpacks_dot_align52_guide_in_project() {
    let data = Folder::new("no-project-guide-copy");
    let bin = data.0.join("standin-bin");
    let log = data.0.join("launches.jsonl");
    let mut commands = Vec::new();
    for agent in ["claude", "codex", "agy", "pi", "opencode"] {
        let exe = install_standin_agent(&bin, agent, &log);
        commands.push(AgentCommand {
            agent: agent.into(),
            command: format!("'{}'", exe.display()),
        });
    }
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut scene = Scene::on(core, data).running("claude");
    scene.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(commands)),
        if_rev: None,
    });
    let project_dir = scene.data.0.join("app");
    let mut count = 0;
    for agent in ["claude", "codex", "agy", "pi", "opencode"] {
        let thought = ThoughtId::mint();
        let mut capture = common::typed(thought, "Compare storage choices");
        capture.source = Source::Sheet;
        capture.project_id = Some(scene.project);
        capture.agent = Some(agent.into());
        scene.w.ok::<call::ThoughtCapture>(&capture);
        scene.tick(common::HOLD_MS);
        scene
            .w
            .until("started", |m| m.thought(thought).session_id.is_some());
        let sid = scene.w.model.thought(thought).session_id.unwrap();
        count += 1;
        wait_records(&log, count);
        scene
            .w
            .until("ended", |m| m.session(sid).state == SessionState::Ended);
    }
    assert!(
        !project_dir.join(".align52/guide").exists(),
        "no agent should unpack .align52/guide/ into the project"
    );
    assert!(
        scene
            .data
            .0
            .join("kit/skills/align52-board/SKILL.md")
            .is_file()
    );
    scene.core.stop();
}

#[test]
fn shim_delivers_per_run_instructions_on_start_and_resume_locally_and_remote_and_clears_env_on_off()
{
    if !Path::new("/bin/sh").is_file() {
        return;
    }
    for mode in ["local", "remote"] {
        let data = Folder::new(&format!("shim-{mode}"));
        let real_bin = data.0.join("real-bin");
        let log = data.0.join("shim-launches.jsonl");
        for prog in ["claude", "codex", "pi", "opencode"] {
            install_standin_agent(&real_bin, prog, &log);
        }
        let path = format!("{}:/usr/bin:/bin", real_bin.display());
        let mut env_pairs = vec![("PATH", path.as_str()), ("SHELL", "/bin/sh")];
        if mode == "remote" {
            env_pairs.push(("ALIGN52_REMOTE_SERVICE", "1"));
        }
        let core = Core::start_env(&data.0, &[], &env_pairs);
        let mut s = Scene::on(core, data);
        // Pin every shim explicitly to our stand-in binaries so login shell PATH
        // ordering never resolves any binary outside `real_bin`.
        s.w.ok::<call::Put>(&Put {
            target: PutTarget::Prefs(PrefPatch::AgentCommands(
                ["claude", "codex", "pi", "opencode"]
                    .into_iter()
                    .map(|agent| AgentCommand {
                        agent: agent.into(),
                        command: format!("'{}'", real_bin.join(agent).display()),
                    })
                    .collect(),
            )),
            if_rev: None,
        });
        let mut c = s.core.device();
        let (_term_id, stream) = project_shell(&mut c, Some(s.project));
        std::thread::sleep(Duration::from_millis(250));

        // Start AND resume for Claude, Codex, Pi and OpenCode through the shim in the project shell.
        let mut expected = 0usize;
        for (cmd_line, agent) in [
            ("claude\r", "claude"),
            ("claude --resume prev-1\r", "claude"),
            ("codex\r", "codex"),
            ("codex resume prev-2\r", "codex"),
            ("pi --session prev-3\r", "pi"),
            ("opencode --session prev-4\r", "opencode"),
        ] {
            c.write(stream, cmd_line.as_bytes()).unwrap();
            expected += 1;
            let rows = wait_records(&log, expected);
            let row = rows.last().unwrap();
            let argv: Vec<String> = row["argv"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            let delivery =
                align52_core::plan_runs::delivery_for(agent, BoardLevel::Mention, &s.data.0);
            match agent {
                "claude" => {
                    assert!(
                        argv.windows(2)
                            .any(|w| w == ["--append-system-prompt", &delivery.sentence]),
                        "{mode}: {argv:?}"
                    );
                    let plugin = s.data.0.join("kit").to_string_lossy().into_owned();
                    assert!(
                        argv.windows(2).any(|w| w == ["--plugin-dir", &plugin]),
                        "{mode}: {argv:?}"
                    );
                }
                "codex" => {
                    let dev_idx = argv
                        .windows(2)
                        .position(|w| w[0] == "-c" && w[1].starts_with("developer_instructions="))
                        .expect("codex shim developer_instructions");
                    if cmd_line.contains("resume") {
                        let res_idx = argv
                            .windows(2)
                            .position(|w| w == ["resume", "prev-2"])
                            .expect("codex shim resume");
                        assert!(dev_idx < res_idx, "{mode}: {argv:?}");
                    }
                }
                "pi" => {
                    assert!(
                        argv.windows(2)
                            .any(|w| w == ["--append-system-prompt", &delivery.sentence]),
                        "{mode}: {argv:?}"
                    );
                    assert!(
                        argv.windows(2).any(|w| w == ["--session", "prev-3"]),
                        "{mode}: {argv:?}"
                    );
                }
                "opencode" => {
                    assert_eq!(
                        row["env"]["ALIGN52_START_INSTRUCTIONS"].as_str(),
                        Some(delivery.sentence.as_str())
                    );
                    assert!(
                        argv.windows(2).any(|w| w == ["--session", "prev-4"]),
                        "{mode}: {argv:?}"
                    );
                }
                _ => unreachable!(),
            }
            // Wait for the adopted session to end so the next shim invocation is adopted.
            s.w.until("no live session", |m: &Model| {
                m.sessions
                    .values()
                    .all(|sess| sess.state == SessionState::Ended)
            });
        }

        // Switching to Off must explicitly CLEAR pre-existing board and legacy-hook
        // variables inherited from the parent shell.
        s.w.ok::<call::SettingsProject>(&ProjectOptions {
            project_id: s.project,
            set: Some(ProjectSettings {
                agents_md: false,
                board_level: Some(BoardLevel::Off),
                dev_command: None,
                preview_address: None,
            }),
        });
        c.write(
            stream,
            b"ALIGN52_PAGES_EXE=/old ALIGN52_AGY_HOOK=/old ALIGN52_BOARD_TEACH=1 ALIGN52_KIT_DIR=/tmp/stale ALIGN52_START_INSTRUCTIONS=stale opencode\r",
        )
        .unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let off_row = rows.last().unwrap();
        for var in [
            "ALIGN52_PAGES_EXE",
            "ALIGN52_AGY_HOOK",
            "ALIGN52_BOARD_TEACH",
            "ALIGN52_KIT_DIR",
            "ALIGN52_START_INSTRUCTIONS",
        ] {
            assert!(
                off_row["env"].get(var).is_none(),
                "mode={mode}: Off launch must clear inherited {var}, got {:?}",
                off_row["env"]
            );
        }
        assert!(off_row["env"].get("ALIGN52_RUN_PAGES_EXE").is_some());
        s.w.until("no live session after Off", |m: &Model| {
            m.sessions
                .values()
                .all(|sess| sess.state == SessionState::Ended)
        });

        // Passthrough launch (`claude --print check`) MUST also clear all board and
        // legacy-hook variables (review-3 R24 / Section 7).
        // Restrict PATH strictly to `[shims, real_bin, /usr/bin, /bin]` so passthrough
        // invokes ONLY our stand-in binary and never anything outside `real_bin`.
        let pass_cmd = format!(
            "PATH=\"${{PATH%%:*}}:{}:/usr/bin:/bin\" ALIGN52_PAGES_EXE=/old ALIGN52_AGY_HOOK=/old ALIGN52_RUN_PAGES_EXE=/old ALIGN52_BOARD_TEACH=1 ALIGN52_KIT_DIR=/tmp/stale ALIGN52_START_INSTRUCTIONS=stale claude --print check\r",
            real_bin.display()
        );
        c.write(stream, pass_cmd.as_bytes()).unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let pass_row = rows.last().unwrap();
        for var in [
            "ALIGN52_PAGES_EXE",
            "ALIGN52_AGY_HOOK",
            "ALIGN52_RUN_PAGES_EXE",
            "ALIGN52_BOARD_TEACH",
            "ALIGN52_KIT_DIR",
            "ALIGN52_START_INSTRUCTIONS",
        ] {
            assert!(
                pass_row["env"].get(var).is_none(),
                "mode={mode}: passthrough must clear {var}, got {:?}",
                pass_row["env"]
            );
        }

        // Zero standing files created outside `.align52/`.
        for entry in walk_relative(&s.data.0.join("app")) {
            assert!(
                entry == ".align52" || entry.starts_with(".align52/"),
                "mode={mode}: unexpected file {entry}"
            );
        }
        s.core.stop();
    }
}

#[test]
fn cli_teaching_lines_appear_on_stderr_in_agent_sessions_and_stay_quiet_for_users_and_pipes() {
    let mut s = Scene::new("teaching-lines");
    let dir = s.data.0.join("app");
    let kit_plugin = align52_core::project_guide::install_kit(&s.data.0)
        .unwrap()
        .unwrap();
    let kit_dir = kit_plugin.join("skills/align52-board");

    // Obtain an authorized session token from a fixture session in the project.
    let (_, _, token) = started(&mut s, "Show layout choices");

    // Agent session with board on (`ALIGN52_BOARD_TEACH=1` + verified `ALIGN52_KIT_DIR`).
    let agent_cli = |args: &[&str], stdin: &str| {
        let mut cmd = role(&s.data.0, &token, args);
        cmd.current_dir(&dir)
            .env("ALIGN52_RUN_PAGES_EXE", EXE)
            .env("ALIGN52_DATA", &s.data.0)
            .env("ALIGN52_BOARD_TEACH", "1")
            .env("ALIGN52_KIT_DIR", &kit_dir);
        run(cmd, stdin)
    };
    // Plain user shell inside Align52 (has token, NO `ALIGN52_BOARD_TEACH=1` — Finding 24).
    let user_shell_cli = |args: &[&str], stdin: &str| {
        let mut cmd = role(&s.data.0, &token, args);
        cmd.current_dir(&dir)
            .env("ALIGN52_RUN_PAGES_EXE", EXE)
            .env("ALIGN52_DATA", &s.data.0);
        run(cmd, stdin)
    };
    // Empty token EVEN WITH `ALIGN52_BOARD_TEACH=1` must stay quiet (non-vacuous test of nonempty-token check).
    let empty_token_with_teach_cli = |args: &[&str], stdin: &str| {
        let mut cmd = bare(Path::new(EXE), args);
        cmd.current_dir(&dir)
            .env("ALIGN52_TOKEN", "")
            .env("ALIGN52_BOARD_TEACH", "1")
            .env("ALIGN52_KIT_DIR", &kit_dir)
            .env("ALIGN52_DATA", &s.data.0);
        run(cmd, stdin)
    };
    let script_cli = |args: &[&str], stdin: &str| {
        let mut cmd = bare(Path::new(EXE), args);
        cmd.current_dir(&dir);
        run(cmd, stdin)
    };

    // 1. `--help`: teaches kit location on stderr in agent session; stdout stays pure; quiet in user shell / empty token / script.
    let help_agent = agent_cli(&["--help"], "");
    assert!(help_agent.status.success());
    let help_agent_out = text(&help_agent.stdout);
    let help_agent_err = text(&help_agent.stderr);
    assert!(!help_agent_out.contains("Forms and the board's look:"));
    assert!(!help_agent_out.contains(".align52/guide.md"));
    assert!(
        help_agent_err.contains("Forms and the board's look:")
            && help_agent_err.contains("references/forms.md")
            && help_agent_err.contains("references/kit.md"),
        "stderr={help_agent_err}"
    );
    for quiet_out in [
        user_shell_cli(&["--help"], ""),
        empty_token_with_teach_cli(&["--help"], ""),
        script_cli(&["--help"], ""),
    ] {
        assert!(quiet_out.status.success());
        assert!(!text(&quiet_out.stdout).contains("Forms and the board's look:"));
        assert!(!text(&quiet_out.stderr).contains("Forms and the board's look:"));
    }

    // 1b. New Finding 19: modified kit file in `ALIGN52_KIT_DIR` suppresses kit path in `--help`
    //     and NEVER falls back to an unverified `<data>/kit` path!
    let tampered_kit = s.data.0.join("tampered-kit");
    fs::create_dir_all(tampered_kit.join("references")).unwrap();
    fs::write(
        tampered_kit.join("references/forms.md"),
        "# tampered forms\n",
    )
    .unwrap();
    fs::write(
        tampered_kit.join("references/kit.md"),
        fs::read_to_string(kit_dir.join("references/kit.md")).unwrap(),
    )
    .unwrap();
    let mut bad_kit_cmd = role(&s.data.0, &token, &["--help"]);
    bad_kit_cmd
        .current_dir(&dir)
        .env("ALIGN52_DATA", &s.data.0)
        .env("ALIGN52_BOARD_TEACH", "1")
        .env("ALIGN52_KIT_DIR", &tampered_kit);
    let bad_kit_out = run(bad_kit_cmd, "");
    assert!(bad_kit_out.status.success());
    assert!(
        !text(&bad_kit_out.stderr).contains("Forms and the board's look:"),
        "tampered kit must suppress kit path without falling back to data dir: {}",
        text(&bad_kit_out.stderr)
    );

    // Decision 15: relative `ALIGN52_KIT_DIR` (even containing matching reference files)
    // must be rejected so teaching lines never advertise project-relative paths.
    let rel_kit = dir.join("rel-kit");
    fs::create_dir_all(rel_kit.join("references")).unwrap();
    fs::write(
        rel_kit.join("references/forms.md"),
        fs::read_to_string(kit_dir.join("references/forms.md")).unwrap(),
    )
    .unwrap();
    fs::write(
        rel_kit.join("references/kit.md"),
        fs::read_to_string(kit_dir.join("references/kit.md")).unwrap(),
    )
    .unwrap();
    let mut rel_kit_cmd = role(&s.data.0, &token, &["--help"]);
    rel_kit_cmd
        .current_dir(&dir)
        .env("ALIGN52_DATA", &s.data.0)
        .env("ALIGN52_BOARD_TEACH", "1")
        .env("ALIGN52_KIT_DIR", "rel-kit");
    let rel_kit_out = run(rel_kit_cmd, "");
    assert!(rel_kit_out.status.success());
    assert!(
        !text(&rel_kit_out.stderr).contains("Forms and the board's look:"),
        "relative ALIGN52_KIT_DIR must be rejected: {}",
        text(&rel_kit_out.stderr)
    );
    assert!(
        text(&rel_kit_out.stderr).contains("Board references: `align52 help <topic>`"),
        "rejected relative ALIGN52_KIT_DIR should fall back to CLI help: {}",
        text(&rel_kit_out.stderr)
    );

    // 2. `show` success: stdout keeps clean machine line, teaching goes ONLY to stderr.
    let show_ok = agent_cli(&["show", "-", "--as", "layout"], "# Layout\n");
    assert!(show_ok.status.success(), "{}", text(&show_ok.stderr));
    let show_ok_out = text(&show_ok.stdout);
    let show_ok_err = text(&show_ok.stderr);
    assert!(show_ok_out.contains("Showed layout as a draft."));
    assert!(!show_ok_out.contains(align52_core::roles::pages::TEACH_SHOW_OK));
    assert!(show_ok_err.contains(align52_core::roles::pages::TEACH_SHOW_OK));

    let show_user = user_shell_cli(&["show", "-", "--as", "user-page"], "# User\n");
    assert!(show_user.status.success(), "{}", text(&show_user.stderr));
    assert!(!text(&show_user.stderr).contains(align52_core::roles::pages::TEACH_SHOW_OK));

    let show_script = script_cli(&["show", "-", "--as", "script-page"], "# Script\n");
    assert!(
        show_script.status.success(),
        "{}",
        text(&show_script.stderr)
    );
    assert!(!text(&show_script.stderr).contains(align52_core::roles::pages::TEACH_SHOW_OK));

    // 3. `show` rejected: accurate runnable-page wording + forms.md on stderr (New Finding 26); quiet in script.
    let show_bad = agent_cli(&["show", "does-not-exist.html"], "");
    assert!(!show_bad.status.success());
    let show_bad_err = text(&show_bad.stderr);
    assert!(
        show_bad_err.contains("A page: HTML plus inline <svg>")
            && show_bad_err
                .contains("renders as a still (with a Run button for JS, or --run when the still cannot show it)")
            && !show_bad_err.contains("no scripts")
            && show_bad_err.contains("references/forms.md"),
        "{show_bad_err}"
    );
    let show_bad_script = script_cli(&["show", "does-not-exist.html"], "");
    assert!(!show_bad_script.status.success());
    assert!(!text(&show_bad_script.stderr).contains("A page: HTML plus inline <svg>"));

    // 4. `read`: silent when only drafts exist; prints chosen line on stderr once chosen (stdout pipe-safe!).
    let read_draft = agent_cli(&["read"], "");
    assert!(read_draft.status.success());
    assert!(!text(&read_draft.stdout).contains(align52_core::roles::pages::TEACH_READ_CHOSEN));
    assert!(!text(&read_draft.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN));

    let chosen = agent_cli(&["chosen", "layout", "Use compact layout"], "");
    assert!(chosen.status.success(), "{}", text(&chosen.stderr));
    let read_chosen = agent_cli(&["read", "layout"], "");
    assert!(read_chosen.status.success());
    assert!(
        !text(&read_chosen.stdout).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "stdout must stay pure for piped commands like `align52 read layout | tail -1`"
    );
    assert!(
        text(&read_chosen.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "stderr={}",
        text(&read_chosen.stderr)
    );

    // 5. Finding 25: area-qualified page (`interface/settings`) with a chosen piece triggers TEACH_READ_CHOSEN on stderr!
    let show_area = agent_cli(
        &[
            "show",
            "-",
            "--in",
            "interface",
            "--as",
            "settings",
            "--pieces",
            "header,footer",
        ],
        "<section data-piece=\"header\">H</section><section data-piece=\"footer\">F</section>",
    );
    assert!(show_area.status.success(), "{}", text(&show_area.stderr));
    let choose_piece = agent_cli(
        &["chosen", "interface/settings/header", "Keep compact header"],
        "",
    );
    assert!(
        choose_piece.status.success(),
        "{}",
        text(&choose_piece.stderr)
    );
    let read_area = agent_cli(&["read", "interface/settings"], "");
    assert!(read_area.status.success(), "{}", text(&read_area.stderr));
    assert!(
        text(&read_area.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "area-qualified page with chosen piece must emit TEACH_READ_CHOSEN: stderr={}",
        text(&read_area.stderr)
    );
    assert!(!text(&read_area.stdout).contains(align52_core::roles::pages::TEACH_READ_CHOSEN));

    // New Finding 22: when `interface/settings` has chosen piece `header` and draft sibling `footer`,
    // reading the parent or `header` emits TEACH_READ_CHOSEN, while reading the undecided draft
    // sibling `footer` must NOT emit TEACH_READ_CHOSEN!
    // The shared index is already all draft for 4.0.2. Model a mixed
    // decision in the companion file, where the modern reader finds it.
    let path = dir.join(".align52/project/pages/details.json");
    let mut details: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let page = &mut details["pages"]["interface/settings"];
    assert_eq!(page["pieces"]["header"][0], true);
    page["chosen"] = false.into();
    page["pieces"]["footer"][0] = false.into();
    fs::write(path, serde_json::to_vec(&details).unwrap()).unwrap();

    let read_area_parent = agent_cli(&["read", "interface/settings"], "");
    assert!(read_area_parent.status.success());
    assert!(
        text(&read_area_parent.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "parent page with a chosen piece must emit TEACH_READ_CHOSEN: stderr={}",
        text(&read_area_parent.stderr)
    );
    let read_chosen_piece = agent_cli(&["read", "interface/settings/header"], "");
    assert!(read_chosen_piece.status.success());
    assert!(
        text(&read_chosen_piece.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "reading chosen piece must emit TEACH_READ_CHOSEN: stderr={}",
        text(&read_chosen_piece.stderr)
    );
    let read_draft_piece = agent_cli(&["read", "interface/settings/footer"], "");
    assert!(read_draft_piece.status.success());
    assert!(
        !text(&read_draft_piece.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN),
        "reading undecided draft sibling piece must NOT emit TEACH_READ_CHOSEN: stderr={}",
        text(&read_draft_piece.stderr)
    );

    let read_script = script_cli(&["read"], "");
    assert!(read_script.status.success());
    assert!(!text(&read_script.stderr).contains(align52_core::roles::pages::TEACH_READ_CHOSEN));

    // Embedded read-only CLI help topics (`align52 help <topic>`).
    for topic in ["board", "forms", "answering", "kit", "commands"] {
        let out = script_cli(&["help", topic], "");
        assert!(
            out.status.success(),
            "align52 help {topic} failed: {}",
            text(&out.stderr)
        );
        assert_eq!(
            text(&out.stdout),
            align52_core::project_guide::help_topic(topic).unwrap(),
            "align52 help {topic} must match embedded kit"
        );
    }
    // Decision 15: unknown help topic is NEVER echoed back (even with control chars/secrets).
    let secret_topic = "SECRET-TOPIC-999\x1b[31m";
    let bad = script_cli(&["help", secret_topic], "");
    assert_eq!(bad.status.code(), Some(64));
    let bad_err = text(&bad.stderr);
    let bad_out = text(&bad.stdout);
    assert!(bad_err.contains("unknown help topic"));
    assert!(bad_err.contains("Choose one of:"));
    assert!(
        !bad_err.contains("SECRET-TOPIC-999") && !bad_out.contains("SECRET-TOPIC-999"),
        "unknown help topic must not be echoed: stdout={bad_out:?} stderr={bad_err:?}"
    );

    s.core.stop();
}

#[test]
fn remote_remove_removes_verified_data_kit_and_reports_project_entries_without_editing_them() {
    let home = Folder::new("remove-data-kit");
    let data = home.0.join(".local/share/align52");
    fs::create_dir_all(&data).unwrap();
    let project = home.0.join("repo");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("README.md"), "# Keep me\n").unwrap();
    let agents_md = "Keep my line.\n<!-- align52:project -->\nlegacy\n<!-- /align52:project -->\n";
    fs::write(project.join("AGENTS.md"), agents_md).unwrap();

    let core = Core::start_env(
        &data,
        &[],
        &[
            ("HOME", home.0.to_str().unwrap()),
            ("ALIGN52_REMOTE_SERVICE", "1"),
        ],
    );
    let mut w = core.watch();
    let pid = ProjectId::mint();
    w.ok::<call::ProjectAdd>(&AddProject {
        id: pid,
        folder: project.to_string_lossy().into_owned(),
        name: Some("Repo".into()),
        create: false,
    });
    assert!(data.join("kit/skills/align52-board/SKILL.md").is_file());
    assert!(!project.join(".align52/guide").exists());

    let preview = w.ok::<call::RemoteRemove>(&align52_proto::remote::Remove {
        apply: false,
        expected_terminal_set: None,
    });
    assert!(!preview.applied);
    assert!(preview.remove.iter().any(|p| p.ends_with("/kit")));
    assert_eq!(preview.projects.len(), 1);
    assert!(
        preview.projects[0]
            .kinds
            .contains(&"instructions".to_owned())
    );

    let removed = w.ok::<call::RemoteRemove>(&align52_proto::remote::Remove {
        apply: true,
        expected_terminal_set: preview.terminal_set,
    });
    assert!(removed.applied);
    assert!(!data.join("kit").exists());
    // Project files are NEVER edited or deleted during remote removal (frozen 8ad86978).
    assert_eq!(
        fs::read_to_string(project.join("AGENTS.md")).unwrap(),
        agents_md
    );
    assert_eq!(
        fs::read_to_string(project.join("README.md")).unwrap(),
        "# Keep me\n"
    );
    drop(w);
    let _ = Command::new("true").status();
}
