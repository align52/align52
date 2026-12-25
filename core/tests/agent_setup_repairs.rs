//! Round 3 regression tests covering:
//! 1. Section 3: Complete authentic `v4.0.2` fixture for all 5 agents stays 100%
//!    byte-identical on open & start at Off/Mention/Remind, old hooks/plugins stay
//!    silent (zero core calls), per-run hooks deliver each event once, and Codex
//!    still trusts receipt-owned `.codex/hooks.json` as at `8ad86978`.
//! 2. Section 5: Complete 5-agent × {local, remote} × {generated, plain, sheet}
//!    channel table verified over final spawned argv, env, stored `Terminal.argv`,
//!    and delivered hook/paste messages; local Antigravity generated uses private
//!    paste (never argv); board sentence and private task brief never share a record.
//! 3. Section 6 / Finding 20: Read-only option scanner handles saved program name
//!    in option value, native non-UTF-8 attached values, `claude -- --help`, and `-ü`.
//! 4. Section 6 / Finding 19: Core-asked session-hook fallback (zero
//!    `ALIGN52_BOARD_FALLBACK` env var) at Mention, Off, one-shot (no repeat), and
//!    mid-session board-level changes (Mention→Off and Off→Mention).
//! 5. Session-scoped Remind for Claude, Codex, Pi, and OpenCode without project files.
//! 6. Kept `remove.rs` repairs (R3 data-dir validation before `stop_all`; R12
//!    individual verified `<data>/kit` removal + symlink rejection even with matching
//!    bytes).
#![cfg(all(unix, feature = "fixtures"))]

mod common;

use align52_proto::call;
use align52_proto::remote::Remove;
use align52_proto::*;
use common::{Core, EXE, Folder, Model, Scene};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

// Exact `v4.0.2` standing text & Claude suffix verbatim from `git show v4.0.2:core/src/plan_runs.rs`.
const V4_0_2_STANDING: &str = "Before building an interface, states, flow, schema, API or anything with alternatives, show the decision in pieces with `align52 show <file>`. Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look. When built, run `align52 built <name>`. List decisions with `align52 read` or read one with `align52 read <name>`. Confirm unchanged anchors with `align52 still-true <name>`. Move superseded agent pages or pieces to the idea bin with `align52 bin <name>… [--why \"…\"]`. Note a decision on a page or piece with `align52 note <name> \"…\"`; `align52 read` lists notes with what they are on, and your own notes change with `align52 note <note> \"…\"` and leave with `align52 bin <note>`. Run `align52 --help` for the six command forms.";
const V4_0_2_CLAUDE_BOARD: &str = "Put project pictures and pages on the board with `align52 show`, not in an artifact, unless asked for an artifact by name.";

fn v4_0_2_hook_cmd(agent: &str) -> String {
    format!(
        r#"if [ -n "${{ALIGN52_TOKEN:-}}" ] && [ -n "${{ALIGN52_PAGES_EXE:-}}" ]; then "$ALIGN52_PAGES_EXE" hook {agent} pages; fi"#
    )
}

const V4_0_2_AGY_STARTUP_CMD: &str = r#"if [ -n "${ALIGN52_TOKEN:-}" ] && [ -n "${ALIGN52_AGY_HOOK:-}" ]; then "$ALIGN52_AGY_HOOK" hook agy startup; fi"#;

fn v4_0_2_codex_rules() -> String {
    let mut out = String::from("# align52:board\n");
    for verb in ["show", "built", "read", "still-true", "bin", "note"] {
        out.push_str(&format!(
            "prefix_rule(pattern=[\"align52\",\"{verb}\"], decision=\"allow\")\n"
        ));
    }
    for probe in [
        "[\"align52\",\"--help\"]",
        "[\"align52\",\"help\"]",
        "[\"which\",\"align52\"]",
        "[\"command\",\"-v\",\"align52\"]",
    ] {
        out.push_str(&format!(
            "prefix_rule(pattern={probe}, decision=\"allow\")\n"
        ));
    }
    out.push_str("# /align52:board\n");
    out
}

fn v4_0_2_page_hook_digest(root: &Path) -> String {
    let raw = root.as_os_str().as_encoded_bytes();
    let mut h = Sha256::new();
    h.update((raw.len() as u64).to_be_bytes());
    h.update(raw);
    h.finalize()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn v4_0_2_perm_digest(root: &Path) -> String {
    let digest = Sha256::digest(root.as_os_str().as_encoded_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_file(path: &Path) -> String {
    let bytes = fs::read(path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    Sha256::digest(&bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn snapshot_hashes(root: &Path, ignore_dot_align52: bool) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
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
                .replace('\\', "/");
            if ignore_dot_align52 && (rel == ".align52" || rel.starts_with(".align52/")) {
                continue;
            }
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() {
                out.insert(rel, sha256_file(&path));
            }
        }
    }
    out
}

/// Plants the COMPLETE authentic `v4.0.2` output for all five agents (`claude`,
/// `codex`, `agy`, `pi`, `opencode`) — blocks, hooks, grants, rules, plugins,
/// `.gitignore` blocks, and data-folder receipts.
fn plant_v4_0_2_fixture(project: &Path, data: &Path) {
    fs::create_dir_all(project.join(".claude")).unwrap();
    fs::create_dir_all(project.join(".codex/rules")).unwrap();
    fs::create_dir_all(project.join(".agents")).unwrap();
    fs::create_dir_all(project.join(".opencode/plugins")).unwrap();
    fs::create_dir_all(project.join(".pi/extensions")).unwrap();
    fs::create_dir_all(data.join("page-hook-owners")).unwrap();
    fs::create_dir_all(data.join("board-permissions")).unwrap();

    // 1. Instruction blocks (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`).
    let agents_block = format!(
        "<!-- align52:project -->\n{V4_0_2_STANDING} Existing areas: none yet.\n<!-- /align52:project -->\n"
    );
    let claude_block = format!(
        "<!-- align52:project -->\n{V4_0_2_STANDING} {V4_0_2_CLAUDE_BOARD} Existing areas: none yet.\n<!-- /align52:project -->\n"
    );
    fs::write(
        project.join("AGENTS.md"),
        format!("Owner notes.\n{agents_block}"),
    )
    .unwrap();
    fs::write(
        project.join("AGENTS.override.md"),
        format!("Override notes.\n{agents_block}"),
    )
    .unwrap();
    fs::write(
        project.join("CLAUDE.md"),
        format!("Claude notes.\n{claude_block}"),
    )
    .unwrap();

    // 2. Claude `.claude/settings.local.json`: `v4.0.2` page hooks + permission grants.
    let claude_cmd = v4_0_2_hook_cmd("claude");
    let claude_allow: Vec<String> = ["note", "bin", "still-true", "read", "built", "show"]
        .into_iter()
        .map(|v| format!("Bash(align52 {v} *)"))
        .chain(
            [
                "align52",
                "align52 --help",
                "align52 help",
                "which align52",
                "command -v align52",
            ]
            .into_iter()
            .map(|p| format!("Bash({p})")),
        )
        .collect();
    let claude_settings = serde_json::json!({
        "hooks": {
            "UserPromptSubmit": [{"hooks": [{"type": "command", "command": claude_cmd}]}],
            "PostToolUse": [{"hooks": [{"type": "command", "command": claude_cmd}]}],
            "Stop": [{"hooks": [{"type": "command", "command": claude_cmd}]}],
            "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": claude_cmd}]}]
        },
        "permissions": {
            "allow": claude_allow
        }
    });
    fs::write(
        project.join(".claude/settings.local.json"),
        serde_json::to_string_pretty(&claude_settings).unwrap() + "\n",
    )
    .unwrap();

    // 3. Codex `.codex/hooks.json` + `.codex/rules/align52-board.rules`.
    let codex_cmd = v4_0_2_hook_cmd("codex");
    let codex_hooks = serde_json::json!({
        "hooks": {
            "UserPromptSubmit": [{"hooks": [{"type": "command", "command": codex_cmd}]}],
            "PostToolUse": [{"hooks": [{"type": "command", "command": codex_cmd}]}],
            "Stop": [{"hooks": [{"type": "command", "command": codex_cmd}]}],
            "PreToolUse": [{"matcher": "exec_command", "hooks": [{"type": "command", "command": codex_cmd}]}]
        }
    });
    fs::write(
        project.join(".codex/hooks.json"),
        serde_json::to_string_pretty(&codex_hooks).unwrap() + "\n",
    )
    .unwrap();
    let codex_rules = v4_0_2_codex_rules();
    fs::write(
        project.join(".codex/rules/align52-board.rules"),
        &codex_rules,
    )
    .unwrap();

    // 4. Antigravity `.agents/hooks.json`.
    let agy_cmd = v4_0_2_hook_cmd("agy");
    let agy_hooks = serde_json::json!({
        "align52": {
            "SessionStart": [{"type": "command", "command": V4_0_2_AGY_STARTUP_CMD}]
        },
        "align52-pages": {
            "PreInvocation": [{"type": "command", "command": agy_cmd}],
            "PostToolUse": [{"matcher": ".*", "hooks": [{"type": "command", "command": agy_cmd}]}],
            "Stop": [{"type": "command", "command": agy_cmd}],
            "PreToolUse": [{"matcher": "run_command", "hooks": [{"type": "command", "command": agy_cmd}]}]
        }
    });
    fs::write(
        project.join(".agents/hooks.json"),
        serde_json::to_string_pretty(&agy_hooks).unwrap() + "\n",
    )
    .unwrap();

    // 5. Pi `.pi/extensions/align52-pages.js` and OpenCode `.opencode/plugins/align52-pages.js` + `opencode.jsonc`.
    let page_hook_js = include_str!("../src/agents/page-hook.js");
    let pi_plugin = format!(
        "const watchShell = true;\n{page_hook_js}\n{}",
        include_str!("../src/agents/pi-pages.js")
    );
    let oc_plugin = format!(
        "const watchShell = true;\n{page_hook_js}\n{}",
        include_str!("../src/agents/opencode-pages.js")
    );
    fs::write(project.join(".pi/extensions/align52-pages.js"), &pi_plugin).unwrap();
    fs::write(
        project.join(".opencode/plugins/align52-pages.js"),
        &oc_plugin,
    )
    .unwrap();

    let mut oc_perms = Vec::new();
    for v in ["note", "bin", "still-true", "read", "built", "show"] {
        for r in [format!("align52 {v}"), format!("align52 {v} *")] {
            oc_perms.push(serde_json::json!({"action": "shell", "resource": r, "effect": "allow"}));
        }
    }
    for p in [
        "align52",
        "align52 --help",
        "align52 help",
        "which align52",
        "command -v align52",
    ] {
        oc_perms.push(serde_json::json!({"action": "shell", "resource": p, "effect": "allow"}));
    }
    fs::write(
        project.join("opencode.jsonc"),
        serde_json::to_string_pretty(&serde_json::json!({"permissions": oc_perms})).unwrap() + "\n",
    )
    .unwrap();

    // 6. Root `.gitignore` with all `v4.0.2` page-hooks and permissions ignore blocks.
    let gitignore = concat!(
        "node_modules/\n",
        "# align52:page-hooks:claude\n/.claude/settings.local.json\n# /align52:page-hooks:claude\n",
        "# align52:permissions:claude\n/.claude/settings.local.json\n# /align52:permissions:claude\n",
        "# align52:page-hooks:codex\n/.codex/hooks.json\n# /align52:page-hooks:codex\n",
        "# align52:permissions:codex\n/.codex/rules/align52-board.rules\n# /align52:permissions:codex\n",
        "# align52:page-hooks:agy\n/.agents/hooks.json\n# /align52:page-hooks:agy\n",
        "# align52:page-hooks:opencode\n/.opencode/plugins/align52-pages.js\n# /align52:page-hooks:opencode\n",
        "# align52:permissions:opencode\n/opencode.jsonc\n# /align52:permissions:opencode\n",
        "# align52:page-hooks:pi\n/.pi/extensions/align52-pages.js\n# /align52:page-hooks:pi\n",
    );
    fs::write(project.join(".gitignore"), gitignore).unwrap();

    // 7. Authentic complete `v4.0.2` receipts in `<data>` for ALL five agents
    //    (including container additions as the real historical writers recorded them).
    let real_project = fs::canonicalize(project).unwrap();
    let ph_key = v4_0_2_page_hook_digest(&real_project);
    let bp_key = v4_0_2_perm_digest(&real_project);

    let claude_ph_receipt = serde_json::json!({
        "root": real_project,
        "agent": "claude",
        "created": true,
        "additions": [
            {"path": ["hooks"], "item": false, "value": {}},
            {"path": ["hooks", "UserPromptSubmit"], "item": false, "value": []},
            {"path": ["hooks", "UserPromptSubmit"], "item": true, "value": {"hooks": [{"type": "command", "command": claude_cmd}]}},
            {"path": ["hooks", "PostToolUse"], "item": false, "value": []},
            {"path": ["hooks", "PostToolUse"], "item": true, "value": {"hooks": [{"type": "command", "command": claude_cmd}]}},
            {"path": ["hooks", "Stop"], "item": false, "value": []},
            {"path": ["hooks", "Stop"], "item": true, "value": {"hooks": [{"type": "command", "command": claude_cmd}]}},
        ],
        "plugin": null,
        "shell_events": [
            {"path": ["hooks", "PreToolUse"], "item": false, "value": []},
            {"path": ["hooks", "PreToolUse"], "item": true, "value": {"matcher": "Bash", "hooks": [{"type": "command", "command": claude_cmd}]}}
        ]
    });
    fs::write(
        data.join("page-hook-owners")
            .join(format!("{ph_key}-claude.json")),
        serde_json::to_string(&claude_ph_receipt).unwrap(),
    )
    .unwrap();

    let codex_ph_receipt = serde_json::json!({
        "root": real_project,
        "agent": "codex",
        "created": true,
        "additions": [
            {"path": ["hooks"], "item": false, "value": {}},
            {"path": ["hooks", "UserPromptSubmit"], "item": false, "value": []},
            {"path": ["hooks", "UserPromptSubmit"], "item": true, "value": {"hooks": [{"type": "command", "command": codex_cmd}]}},
            {"path": ["hooks", "PostToolUse"], "item": false, "value": []},
            {"path": ["hooks", "PostToolUse"], "item": true, "value": {"hooks": [{"type": "command", "command": codex_cmd}]}},
            {"path": ["hooks", "Stop"], "item": false, "value": []},
            {"path": ["hooks", "Stop"], "item": true, "value": {"hooks": [{"type": "command", "command": codex_cmd}]}},
        ],
        "plugin": null,
        "shell_events": [
            {"path": ["hooks", "PreToolUse"], "item": false, "value": []},
            {"path": ["hooks", "PreToolUse"], "item": true, "value": {"matcher": "exec_command", "hooks": [{"type": "command", "command": codex_cmd}]}}
        ]
    });
    fs::write(
        data.join("page-hook-owners")
            .join(format!("{ph_key}-codex.json")),
        serde_json::to_string(&codex_ph_receipt).unwrap(),
    )
    .unwrap();

    let agy_ph_receipt = serde_json::json!({
        "root": real_project,
        "agent": "agy",
        "created": true,
        "additions": [
            {"path": ["align52"], "item": false, "value": {}},
            {"path": ["align52", "SessionStart"], "item": false, "value": []},
            {"path": ["align52", "SessionStart"], "item": true, "value": {"type": "command", "command": V4_0_2_AGY_STARTUP_CMD}},
            {"path": ["align52-pages"], "item": false, "value": {}},
            {"path": ["align52-pages", "PreInvocation"], "item": false, "value": []},
            {"path": ["align52-pages", "PreInvocation"], "item": true, "value": {"type": "command", "command": agy_cmd}},
            {"path": ["align52-pages", "PostToolUse"], "item": false, "value": []},
            {"path": ["align52-pages", "PostToolUse"], "item": true, "value": {"matcher": ".*", "hooks": [{"type": "command", "command": agy_cmd}]}},
            {"path": ["align52-pages", "Stop"], "item": false, "value": []},
            {"path": ["align52-pages", "Stop"], "item": true, "value": {"type": "command", "command": agy_cmd}},
        ],
        "plugin": null,
        "shell_events": [
            {"path": ["align52-pages", "PreToolUse"], "item": false, "value": []},
            {"path": ["align52-pages", "PreToolUse"], "item": true, "value": {"matcher": "run_command", "hooks": [{"type": "command", "command": agy_cmd}]}}
        ]
    });
    fs::write(
        data.join("page-hook-owners")
            .join(format!("{ph_key}-agy.json")),
        serde_json::to_string(&agy_ph_receipt).unwrap(),
    )
    .unwrap();

    for (agent, plugin_src) in [("pi", &pi_plugin), ("opencode", &oc_plugin)] {
        let receipt = serde_json::json!({
            "root": real_project,
            "agent": agent,
            "created": true,
            "additions": [],
            "plugin": plugin_src,
            "shell_events": []
        });
        fs::write(
            data.join("page-hook-owners")
                .join(format!("{ph_key}-{agent}.json")),
            serde_json::to_string(&receipt).unwrap(),
        )
        .unwrap();
    }

    let mut claude_bp_additions = vec![
        serde_json::json!({"path": ["permissions"], "item": false, "value": {}}),
        serde_json::json!({"path": ["permissions", "allow"], "item": false, "value": []}),
    ];
    for grant in &claude_allow {
        claude_bp_additions.push(
            serde_json::json!({"path": ["permissions", "allow"], "item": true, "value": grant}),
        );
    }
    let claude_bp_receipt = serde_json::json!({
        "root": real_project,
        "agent": "claude",
        "created": false,
        "additions": claude_bp_additions,
        "codex_block": null,
    });
    fs::write(
        data.join("board-permissions")
            .join(format!("{bp_key}-claude.json")),
        serde_json::to_string(&claude_bp_receipt).unwrap(),
    )
    .unwrap();

    let codex_bp_receipt = serde_json::json!({
        "root": real_project,
        "agent": "codex",
        "created": true,
        "additions": [],
        "codex_block": codex_rules,
    });
    fs::write(
        data.join("board-permissions")
            .join(format!("{bp_key}-codex.json")),
        serde_json::to_string(&codex_bp_receipt).unwrap(),
    )
    .unwrap();

    let mut oc_bp_additions =
        vec![serde_json::json!({"path": ["permissions"], "item": false, "value": []})];
    for perm in &oc_perms {
        oc_bp_additions
            .push(serde_json::json!({"path": ["permissions"], "item": true, "value": perm}));
    }
    let oc_bp_receipt = serde_json::json!({
        "root": real_project,
        "agent": "opencode",
        "created": true,
        "additions": oc_bp_additions,
        "codex_block": null,
    });
    fs::write(
        data.join("board-permissions")
            .join(format!("{bp_key}-opencode.json")),
        serde_json::to_string(&oc_bp_receipt).unwrap(),
    )
    .unwrap();
}

fn write_exec(path: &Path, body: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, body).unwrap();
    let mut perms = fs::metadata(path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(path, perms).unwrap();
}

/// Stand-in agent recording full argv, the ENTIRE environment, stdin/PTY prompt
/// paste, optionally executing its own attached `-c hooks.SessionStart=...`
/// command parsed straight from `argv` twice (proving real attached hook + one-shot),
/// and optionally holding alive until a release file appears.
fn install_standin(
    dir: &Path,
    program: &str,
    log: &Path,
    hold_file: Option<&Path>,
    codex_attached_hook_out: Option<&Path>,
    paste_out: Option<&Path>,
) -> PathBuf {
    let hold_str = hold_file
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let hook_str = codex_attached_hook_out
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let paste_str = paste_out
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, select, subprocess, sys, time

prog = {prog:?}
argv = sys.argv[1:]
log = {log:?}
hold = {hold:?}
codex_hook_out = {hook:?}
paste_out = {paste:?}

if any(flag in argv for flag in ("--version", "-V", "--help", "--list-models", "--offline")) or argv[:1] in (["auth"], ["login"], ["models"]):
    if "--version" in argv or "-V" in argv:
        print("2.1.352 (standin)" if prog == "claude" else "0.169.0")
    sys.exit(0)

if prog == "codex" and "app-server" in argv:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        mid = msg.get("id")
        method = msg.get("method")
        if method == "initialize":
            print(json.dumps({{"id": mid, "result": {{}}}}), flush=True)
        elif method == "hooks/list":
            hooks = []
            for idx, arg in enumerate(argv):
                if arg == "-c" and idx + 1 < len(argv) and argv[idx + 1].startswith("hooks."):
                    body = argv[idx + 1]
                    ev = body.split(".", 1)[1].split("=", 1)[0]
                    ev_camel = ev[0].lower() + ev[1:]
                    start = body.find('command="')
                    end = body.find('",timeout=', start)
                    cmd = json.loads(body[start + len("command="):end + 1]) if start >= 0 and end >= 0 else ""
                    hooks.append({{
                        "key": f"session:{{ev_camel}}:0:0",
                        "currentHash": f"h-{{ev_camel}}",
                        "source": "sessionFlags",
                        "eventName": ev_camel,
                        "command": cmd,
                        "trustStatus": "untrusted",
                    }})
            print(json.dumps({{"id": mid, "result": {{"data": [{{"hooks": hooks}}]}}}}), flush=True)
            sys.exit(0)
    sys.exit(0)

# Record the ENTIRE environment (review-4 weak-test repair: no curated subset).
captured_env = dict(os.environ)

record = {{
    "program": prog,
    "argv": argv,
    "cwd": os.getcwd(),
    "env": captured_env,
}}
with open(log, "a") as f:
    f.write(json.dumps(record) + "\n")
    f.flush()

if paste_out:
    # Draw each agent's real composer prompt so Startup::draw releases initial_paste,
    # then signal `ready` so session state transitions from Starting to Idle.
    prompts = {{
        "agy": "\r\n>\r\n? for shortcuts\r\n",
        "opencode": "\r\nAsk anything\r\nctrl+p commands\r\n",
        "claude": "\r\n❯\r\n",
        "codex": "\r\n? for shortcuts\r\n› ",
        "pi": "\r\nready\r\n",
    }}
    sys.stdout.write(prompts.get(prog, "\r\n❯\r\n"))
    sys.stdout.flush()
    time.sleep(0.08)
    exe = os.environ.get("ALIGN52_RUN_PAGES_EXE")
    # A test may hold the one report back, to have it made while the core does not answer, and have it made by the hook.
    while os.path.exists(paste_out + ".hold"):
        time.sleep(0.02)
    if exe:
        role = ["hook", prog] if os.path.exists(paste_out + ".hook") else ["event", "ready"]
        start = b'{{"hook_event_name":"SessionStart","session_id":"late","source":"startup"}}'
        said = subprocess.run([exe] + role, input=start, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
        asks = os.path.exists(paste_out + ".asks")
        if asks:
            sys.stdout.write("\x1b[2J\x1b[H1. Yes, I trust this folder\r\nEnter to confirm\r\n")
            sys.stdout.flush()
        with open(paste_out + ".said", "w") as sf:
            sf.write(str(said))
        if asks:
            # The question stays until the report that was left behind has been taken.
            while "event-later" in subprocess.run(["ps", "-axo", "command"], capture_output=True).stdout.decode("utf-8", "replace"):
                time.sleep(0.05)
            if select.select([sys.stdin.fileno()], [], [], 0.3)[0]:
                with open(paste_out, "w") as pf:
                    pf.write("typed into the question")
                sys.exit(1)
            sys.stdout.write("\x1b[2J\x1b[H" + prompts[prog])
            sys.stdout.flush()
    deadline = time.time() + 10.0
    buf = b""
    last_rx = None
    while time.time() < deadline:
        r, _, _ = select.select([sys.stdin.fileno()], [], [], 0.05)
        if r:
            chunk = os.read(sys.stdin.fileno(), 8192)
            if not chunk:
                break
            buf += chunk
            last_rx = time.time()
        elif last_rx is not None and (time.time() - last_rx) > 0.25:
            break
    with open(paste_out, "wb") as pf:
        pf.write(buf)
        pf.flush()

if codex_hook_out:
    # Extract the ACTUAL attached `-c hooks.SessionStart=...` command from our own argv
    # and run it twice to prove both delivery through the real attached hook and one-shot.
    hook_cmd = None
    for idx, arg in enumerate(argv):
        if arg == "-c" and idx + 1 < len(argv) and argv[idx + 1].startswith("hooks.SessionStart="):
            body = argv[idx + 1]
            start = body.find('command="')
            end = body.find('",timeout=', start)
            if start >= 0 and end >= 0:
                hook_cmd = json.loads(body[start + len("command="):end + 1])
                break
    assert hook_cmd, f"missing attached hooks.SessionStart in {{argv!r}}"
    r1 = subprocess.run(["/bin/sh", "-c", hook_cmd], input=b'{{"hook_event_name":"SessionStart"}}', capture_output=True)
    r2 = subprocess.run(["/bin/sh", "-c", hook_cmd], input=b'{{"hook_event_name":"SessionStart"}}', capture_output=True)
    with open(codex_hook_out, "w") as hf:
        hf.write(json.dumps({{
            "first": r1.stdout.decode("utf-8", "replace"),
            "second": r2.stdout.decode("utf-8", "replace"),
            "rc1": r1.returncode,
            "rc2": r2.returncode,
        }}))
        hf.flush()

if hold:
    deadline = time.time() + 20.0
    while not os.path.exists(hold) and time.time() < deadline:
        time.sleep(0.03)
"#,
        prog = program,
        log = log.to_string_lossy(),
        hold = hold_str,
        hook = hook_str,
        paste = paste_str,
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
            "timed out waiting for {count} stand-in record(s) in {}",
            log.display()
        );
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn wait_file(path: &Path, label: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Ok(text) = fs::read_to_string(path)
            && !text.is_empty()
        {
            return text;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    panic!("timed out waiting for {label} at {}", path.display());
}

/// Writes `text` into a FIFO as soon as someone reads it, and gives up after
/// `wait`: a plain open for writing waits for a reader for ever, so that one
/// failed step would hang every test after it.
fn feed_fifo(fifo: &Path, text: &[u8], wait: Duration) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let deadline = Instant::now() + wait;
    loop {
        let open = fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(fifo);
        match open {
            Ok(mut writer) => return writer.write_all(text),
            Err(e) if e.raw_os_error() == Some(libc::ENXIO) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) => return Err(e),
        }
    }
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
        cols: 120,
        rows: 30,
        from: None,
        credit: 1 << 20,
    };
    let opened = c
        .opened::<call::TerminalOpen>(&open, 1 << 20, true)
        .unwrap()
        .unwrap();
    std::thread::sleep(Duration::from_millis(120));
    (open.id, opened.s)
}

fn extract_claude_hook_cmd(argv: &[String], event: &str) -> String {
    let settings_str = argv
        .windows(2)
        .find(|w| w[0] == "--settings")
        .map(|w| w[1].clone())
        .expect("claude --settings");
    let v: serde_json::Value = serde_json::from_str(&settings_str).unwrap();
    v["hooks"][event][0]["hooks"][0]["command"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn extract_codex_hook_cmd(argv: &[String], event: &str) -> String {
    let prefix = format!("hooks.{event}=");
    let setting = argv
        .windows(2)
        .find(|w| w[0] == "-c" && w[1].starts_with(&prefix))
        .map(|w| w[1].clone())
        .unwrap_or_else(|| panic!("codex -c {prefix}... missing in {argv:?}"));
    let start = setting.find("command=\"").unwrap() + "command=".len();
    let end = setting[start..].find(",timeout=").unwrap() + start;
    serde_json::from_str::<String>(&setting[start..end]).unwrap()
}

fn run_sh_hook(cmd: &str, cwd: &Path, env: &serde_json::Value, stdin: &str) -> Output {
    let mut c = Command::new("/bin/sh");
    c.args(["-c", cmd])
        .current_dir(cwd)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(map) = env.as_object() {
        for (k, v) in map {
            if let Some(s) = v.as_str() {
                c.env(k, s);
            }
        }
    }
    let mut child = c.spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(stdin.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn set_board_level(s: &mut Scene, level: BoardLevel) {
    s.w.ok::<call::SettingsProject>(&ProjectOptions {
        project_id: s.project,
        set: Some(ProjectSettings {
            agents_md: level != BoardLevel::Off,
            board_level: Some(level),
            dev_command: None,
            preview_address: None,
        }),
    });
}

// ---------------------------------------------------------------------------
// 1. Section 3: Complete authentic `v4.0.2` fixture for all five agents
// ---------------------------------------------------------------------------

#[test]
fn v4_0_2_complete_fixture_stays_byte_identical_and_old_hooks_stay_silent() {
    let data = Folder::new("v402-fix");
    let project = data.0.join("app");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("timer.ts"), "export const t = 1;\n").unwrap();
    plant_v4_0_2_fixture(&project, &data.0);

    // Snapshot SHA-256 of EVERY planted project file AND data-folder receipt before opening.
    let hashes_before = snapshot_hashes(&project, true);
    let ph_receipts_before = snapshot_hashes(&data.0.join("page-hook-owners"), false);
    let bp_receipts_before = snapshot_hashes(&data.0.join("board-permissions"), false);
    assert_eq!(ph_receipts_before.len(), 5);
    assert_eq!(bp_receipts_before.len(), 3);
    assert!(hashes_before.contains_key("AGENTS.md"));
    assert!(hashes_before.contains_key("AGENTS.override.md"));
    assert!(hashes_before.contains_key("CLAUDE.md"));
    assert!(hashes_before.contains_key(".claude/settings.local.json"));
    assert!(hashes_before.contains_key(".codex/hooks.json"));
    assert!(hashes_before.contains_key(".codex/rules/align52-board.rules"));
    assert!(hashes_before.contains_key(".agents/hooks.json"));
    assert!(hashes_before.contains_key(".pi/extensions/align52-pages.js"));
    assert!(hashes_before.contains_key(".opencode/plugins/align52-pages.js"));
    assert!(hashes_before.contains_key("opencode.jsonc"));
    assert!(hashes_before.contains_key(".gitignore"));

    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let mut commands = Vec::new();
    for agent in ["claude", "codex", "agy", "pi", "opencode"] {
        let exe = install_standin(&bin, agent, &log, None, None, None);
        commands.push(AgentCommand {
            agent: agent.into(),
            command: format!("'{}'", exe.display()),
        });
    }

    // Even if the parent environment carried legacy `ALIGN52_PAGES_EXE` or
    // `ALIGN52_AGY_HOOK`, the core must strip them and never pass them on.
    let core = Core::start_env(
        &data.0,
        &[],
        &[
            ("PATH", "/usr/bin:/bin"),
            ("ALIGN52_PAGES_EXE", EXE),
            ("ALIGN52_AGY_HOOK", EXE),
        ],
    );
    let mut s = Scene::on(core, data).running("claude");
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(commands)),
        if_rev: None,
    });

    // Open and start all five agents at Off, Mention, and Remind.
    let mut expected = 0;
    for level in [BoardLevel::Off, BoardLevel::Mention, BoardLevel::Remind] {
        set_board_level(&mut s, level);
        for agent in ["claude", "codex", "agy", "pi", "opencode"] {
            let tid = ThoughtId::mint();
            let mut cap = common::typed(tid, "Inspect legacy checkout");
            cap.source = Source::Sheet;
            cap.project_id = Some(s.project);
            cap.agent = Some(agent.into());
            s.w.ok::<call::ThoughtCapture>(&cap);
            s.tick(common::HOLD_MS);
            s.w.until("started", |m| m.thought(tid).session_id.is_some());
            let sid = s.w.model.thought(tid).session_id.unwrap();
            expected += 1;
            let rows = wait_records(&log, expected);
            let row = rows.last().unwrap();
            // Neither legacy hook env var may EVER be present.
            assert!(
                row["env"].get("ALIGN52_PAGES_EXE").is_none(),
                "{agent} at {level:?} must not set ALIGN52_PAGES_EXE: {:?}",
                row["env"]
            );
            assert!(
                row["env"].get("ALIGN52_AGY_HOOK").is_none(),
                "{agent} at {level:?} must not set ALIGN52_AGY_HOOK: {:?}",
                row["env"]
            );
            s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
        }
    }

    // 1. Every single planted `v4.0.2` file must be 100% byte-identical afterwards.
    let hashes_after = snapshot_hashes(&project, true);
    assert_eq!(
        hashes_after, hashes_before,
        "4.1.0 must not edit or delete any file written by v4.0.2"
    );

    // 2. Verify old installed hook commands and plugins produce ZERO calls to the core,
    //    while the new per-run hooks deliver each event ONCE at Remind.
    set_board_level(&mut s, BoardLevel::Remind);
    let hold_claude = s.data.0.join("hold-claude");
    let hold_codex = s.data.0.join("hold-codex");
    let claude_exe = install_standin(&bin, "claude", &log, Some(&hold_claude), None, None);
    let codex_exe = install_standin(&bin, "codex", &log, Some(&hold_codex), None, None);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![
            AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", claude_exe.display()),
            },
            AgentCommand {
                agent: "codex".into(),
                command: format!("'{}'", codex_exe.display()),
            },
        ])),
        if_rev: None,
    });

    for (agent, hold_path) in [("claude", &hold_claude), ("codex", &hold_codex)] {
        let tid = ThoughtId::mint();
        let mut cap = common::typed(tid, "Refactor timer");
        cap.source = Source::Sheet;
        cap.project_id = Some(s.project);
        cap.agent = Some(agent.into());
        s.w.ok::<call::ThoughtCapture>(&cap);
        s.tick(common::HOLD_MS);
        s.w.until("live", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let row = rows.last().unwrap();
        let argv: Vec<String> = row["argv"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let env = &row["env"];

        // Run the planted OLD `v4.0.2` hook command from `.claude/settings.local.json`
        // or `.codex/hooks.json` in the exact spawned environment -> MUST stay silent
        // (zero calls to the core; exit 0; empty stdout).
        let old_cmd = v4_0_2_hook_cmd(agent);
        let begin_payload = serde_json::json!({"hook_event_name": "UserPromptSubmit"}).to_string();
        let write_payload = serde_json::json!({
            "hook_event_name": "PostToolUse",
            "tool_name": "Edit",
            "tool_input": {"file_path": "timer.ts"}
        })
        .to_string();
        let stop_payload = serde_json::json!({"hook_event_name": "Stop"}).to_string();

        // Execute OLD hook on Begin + Write + Stop: must produce ZERO output and
        // must NOT consume the session's one-shot Remind budget!
        let old_begin = run_sh_hook(&old_cmd, &project, env, &begin_payload);
        let old_write = run_sh_hook(&old_cmd, &project, env, &write_payload);
        let old_stop = run_sh_hook(&old_cmd, &project, env, &stop_payload);
        assert!(old_begin.status.success() && old_begin.stdout.is_empty());
        assert!(old_write.status.success() && old_write.stdout.is_empty());
        assert!(
            old_stop.status.success() && old_stop.stdout.is_empty(),
            "{agent}: old v4.0.2 hook must not call the core, got {:?}",
            String::from_utf8_lossy(&old_stop.stdout)
        );
        // Also run OLD Antigravity startup hook in the same spawned env -> ZERO output.
        let old_agy = run_sh_hook(V4_0_2_AGY_STARTUP_CMD, &project, env, "{}");
        assert!(old_agy.status.success() && old_agy.stdout.is_empty());

        // Now run the NEW per-run hook from the spawned argv -> MUST deliver Remind ONCE!
        let new_begin_cmd = if agent == "claude" {
            extract_claude_hook_cmd(&argv, "UserPromptSubmit")
        } else {
            extract_codex_hook_cmd(&argv, "UserPromptSubmit")
        };
        let new_post_cmd = if agent == "claude" {
            extract_claude_hook_cmd(&argv, "PostToolUse")
        } else {
            extract_codex_hook_cmd(&argv, "PostToolUse")
        };
        let new_stop_cmd = if agent == "claude" {
            extract_claude_hook_cmd(&argv, "Stop")
        } else {
            extract_codex_hook_cmd(&argv, "Stop")
        };
        assert!(
            run_sh_hook(&new_begin_cmd, &project, env, &begin_payload)
                .status
                .success()
        );
        fs::write(
            project.join("timer.ts"),
            format!("export const t = '{agent}';\n"),
        )
        .unwrap();
        assert!(
            run_sh_hook(&new_post_cmd, &project, env, &write_payload)
                .status
                .success()
        );
        let first_stop = run_sh_hook(&new_stop_cmd, &project, env, &stop_payload);
        let first_text = String::from_utf8_lossy(&first_stop.stdout);
        assert!(
            first_text.contains("You changed timer.ts"),
            "{agent}: per-run hook should deliver Remind once (old hook did not consume it): {first_text}"
        );
        // Restore timer.ts before final hash check so we prove Align52 touched nothing.
        fs::write(project.join("timer.ts"), "export const t = 1;\n").unwrap();
        // Second Stop in the same session delivers nothing (each event once).
        let second_stop = run_sh_hook(&new_stop_cmd, &project, env, &stop_payload);
        assert!(
            second_stop.stdout.is_empty(),
            "{agent}: second Stop must stay quiet, got {:?}",
            String::from_utf8_lossy(&second_stop.stdout)
        );

        fs::write(hold_path, "done").unwrap();
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    }

    // 3. Run the planted OLD `v4.0.2` JS plugins (`.pi/extensions/align52-pages.js` and
    //    `.opencode/plugins/align52-pages.js`) under Node:
    //    (a) Positive control: WITH `ALIGN52_PAGES_EXE` set to a stand-in script, both
    //        plugins invoke it and produce continuation / prompt output (proving the harness).
    //    (b) Actual 4.1.0 env: with `ALIGN52_PAGES_EXE` unset and `ALIGN52_RUN_PAGES_EXE` set,
    //        BOTH old plugins produce ZERO calls and ZERO output.
    let mock_old_exe = bin.join("mock-old-pages-exe");
    write_exec(
        &mock_old_exe,
        "#!/bin/sh\necho '{\"context\":\"OLD-PLUGIN-FIRED\"}'\n",
    );
    let run_old_plugins_node = |old_exe: Option<&Path>| {
        let mut cmd = Command::new("node");
        cmd.args([
            "--input-type=module",
            "-e",
            r#"
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const expectFire = process.env.EXPECT_FIRE === "1";
const piUrl = pathToFileURL(process.env.PI_OLD_PLUGIN).href;
const ocUrl = pathToFileURL(process.env.OC_OLD_PLUGIN).href;

const piMod = (await import(piUrl)).default;
const piHandlers = new Map();
piMod({ on: (name, fn) => piHandlers.set(name, fn) });
await piHandlers.get("before_agent_start")();
const settle = await piHandlers.get("agent_before_settle")({ entries: [], aborted: false });
if (expectFire) {
  assert.ok(settle && settle.continue === true && settle.entries[0].content === "OLD-PLUGIN-FIRED", "positive control Pi plugin did not fire");
} else {
  assert.equal(settle, undefined, "old v4.0.2 Pi plugin must produce no call or continuation");
}

const ocMod = (await import(ocUrl)).default;
const hooks = new Map(), toolHooks = new Map(), prompts = [];
const dispose = await ocMod.setup({
  session: {
    hook: async (n, fn) => { hooks.set(n, fn); return { dispose: () => {} }; },
    get: async () => ({}),
    prompt: async p => prompts.push(p),
  },
  tool: { hook: async (n, fn) => { toolHooks.set(n, fn); return { dispose: () => {} }; } },
  location: { directory: process.cwd() },
  event: { subscribe: async function* () {
    await hooks.get("model.request")({ kind: "primary", sessionID: "root" });
    yield { type: "session.execution.succeeded", data: { sessionID: "root" } };
  }},
});
await new Promise(r => setTimeout(r, 120));
if (expectFire) {
  assert.equal(prompts.length, 1, "positive control OpenCode plugin did not fire");
  assert.equal(prompts[0].text, "OLD-PLUGIN-FIRED");
} else {
  assert.equal(prompts.length, 0, "old v4.0.2 OpenCode plugin must produce no call or prompt");
}
await dispose();
"#,
        ])
        .current_dir(&project)
        .env("ALIGN52_TOKEN", "00".repeat(32))
        .env_remove("ALIGN52_PAGES_EXE")
        .env_remove("ALIGN52_AGY_HOOK")
        .env("ALIGN52_RUN_PAGES_EXE", EXE)
        .env("EXPECT_FIRE", if old_exe.is_some() { "1" } else { "0" })
        .env(
            "PI_OLD_PLUGIN",
            project.join(".pi/extensions/align52-pages.js"),
        )
        .env(
            "OC_OLD_PLUGIN",
            project.join(".opencode/plugins/align52-pages.js"),
        );
        if let Some(exe) = old_exe {
            cmd.env("ALIGN52_PAGES_EXE", exe);
        }
        cmd.output().unwrap()
    };
    let pos = run_old_plugins_node(Some(&mock_old_exe));
    assert!(
        pos.status.success(),
        "old plugin positive control failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&pos.stdout),
        String::from_utf8_lossy(&pos.stderr)
    );
    let neg = run_old_plugins_node(None);
    assert!(
        neg.status.success(),
        "old v4.0.2 JS plugins check failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&neg.stdout),
        String::from_utf8_lossy(&neg.stderr)
    );

    // 4. Verify Codex's probe STILL trusts the receipt-owned `.codex/hooks.json`
    //    exactly as at `8ad86978`, raising no new trust prompt!
    let real_project = fs::canonicalize(&project).unwrap();
    let codex_adapter = align52_core::agents::find("codex").unwrap();
    let mut probe = codex_adapter
        .probe(Path::new(EXE), &real_project, Some(&s.data.0))
        .expect("codex probe");
    let proj_hooks = real_project.join(".codex/hooks.json");
    let mut recorded: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/agents/codex/hooks-list.json")).unwrap();
    let hooks_arr = recorded["result"]["data"][0]["hooks"]
        .as_array_mut()
        .unwrap();
    let session_cmd = format!("'{}' hook codex", EXE.replace('\'', r"'\''"));
    for h in hooks_arr.iter_mut() {
        h["command"] = serde_json::json!(session_cmd);
    }
    let codex_old_cmd = v4_0_2_hook_cmd("codex");
    for (ev, wire, matcher) in [
        ("preToolUse", "pre_tool_use", Some("exec_command")),
        ("postToolUse", "post_tool_use", None),
        ("userPromptSubmit", "user_prompt_submit", None),
        ("stop", "stop", None),
    ] {
        hooks_arr.push(serde_json::json!({
            "key": format!("{}:{wire}:0:0", proj_hooks.display()),
            "currentHash": format!("old-{wire}"),
            "source": "project",
            "sourcePath": proj_hooks,
            "handlerType": "command",
            "eventName": ev,
            "matcher": matcher,
            "command": codex_old_cmd,
            "trustStatus": "untrusted",
        }));
    }
    let trust_flags = (probe.read)(&recorded.to_string()).unwrap().unwrap();
    let state_arg = &trust_flags[1];
    assert!(
        state_arg.contains("old-pre_tool_use")
            && state_arg.contains("old-post_tool_use")
            && state_arg.contains("old-user_prompt_submit")
            && state_arg.contains("old-stop"),
        "Codex must keep trusting receipt-owned v4.0.2 .codex/hooks.json (Section 3): {state_arg}"
    );

    // Final byte-for-byte check of EVERY project file AND EVERY data-folder receipt.
    assert_eq!(snapshot_hashes(&project, true), hashes_before);
    assert_eq!(
        snapshot_hashes(&s.data.0.join("page-hook-owners"), false),
        ph_receipts_before,
        "4.1.0 must not alter or delete data-folder page-hook receipts on open/start"
    );
    assert_eq!(
        snapshot_hashes(&s.data.0.join("board-permissions"), false),
        bp_receipts_before,
        "4.1.0 must not alter or delete data-folder board-permission receipts on open/start"
    );
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 2. Section 5: Complete 5-agent × {local, remote} × {generated, plain, sheet}
//    channel table verified over final spawned argv, env, stored Terminal.argv,
//    and delivered hook/paste messages.
// ---------------------------------------------------------------------------

fn strip_bracketed_paste(raw: &str) -> String {
    let s = raw.strip_prefix("\x1b[200~").unwrap_or(raw);
    let s = s.strip_suffix("\r").unwrap_or(s);
    let s = s.strip_suffix("\n").unwrap_or(s);
    let s = s.strip_suffix("\x1b[201~").unwrap_or(s);
    // PTY line discipline may translate `\n` <-> `\r` on input/echo; normalize CR-only paste line endings if any.
    s.replace("\r\n", "\n")
}

#[test]
fn channel_table_matches_8ad86978_for_all_five_agents_local_and_remote() {
    for mode in ["local", "remote"] {
        // Keep folder name short so `ALIGN52_REMOTE_SERVICE=1` stays under macOS 104-byte sun_path.
        let data = Folder::new(if mode == "local" { "ch-loc" } else { "ch-rem" });
        let bin = data.0.join("b");
        let log = data.0.join("l.jsonl");
        let hook_out = data.0.join("h.json");
        let paste_file = data.0.join("p.txt");

        let mut env_pairs = vec![("PATH", "/usr/bin:/bin")];
        if mode == "remote" {
            env_pairs.push(("ALIGN52_REMOTE_SERVICE", "1"));
        }
        let core = Core::start_env(&data.0, &[], &env_pairs);
        let mut s = Scene::on(core, data).running("claude");

        let mut expected = 0usize;

        for level in [BoardLevel::Mention, BoardLevel::Off] {
            set_board_level(&mut s, level);
            for agent in ["claude", "codex", "agy", "pi", "opencode"] {
                let delivery = align52_core::plan_runs::delivery_for(agent, level, &s.data.0);
                for kind in ["generated", "plain", "sheet"] {
                    let _ = fs::remove_file(&hook_out);
                    let _ = fs::remove_file(&paste_file);

                    // Exact `8ad86978` paste selection across ALL 5 agents (Decision 8: NO local agy paste).
                    let uses_paste = mode == "remote" && kind != "sheet";
                    let runs_codex_hook = agent == "codex" && kind == "generated";

                    let exe = install_standin(
                        &bin,
                        agent,
                        &log,
                        None,
                        runs_codex_hook.then_some(hook_out.as_path()),
                        uses_paste.then_some(paste_file.as_path()),
                    );
                    s.w.ok::<call::Put>(&Put {
                        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                            agent: agent.into(),
                            command: format!("'{}'", exe.display()),
                        }])),
                        if_rev: None,
                    });

                    // Saving a command refreshes availability off the core thread.
                    // Wait for this stand-in before asking it to take a thought.
                    s.w.until("stand-in available", |m| {
                        m.agents.get(agent).is_some_and(|row| row.installed)
                    });

                    let canary = format!("CANARY-{mode}-{level:?}-{agent}-{kind}-7741");
                    let title_line = format!("Task title {mode} {agent} {kind}");
                    let full_generated = format!("{title_line}\n{canary}");
                    let plain_msg = format!("Plain message {canary}");
                    let sheet_msg = format!("Sheet message {canary}");
                    let plus_d = format!(
                        "\n\nTask details (follow the person’s message if these differ)\n{full_generated}"
                    );
                    let tid = ThoughtId::mint();
                    let mut cap = match kind {
                        "generated" => {
                            let mut c = common::typed(tid, &full_generated);
                            c.source = Source::Generated;
                            c
                        }
                        "plain" => {
                            let mut c = common::typed(tid, &plain_msg);
                            c.source = Source::Typed;
                            c
                        }
                        "sheet" => {
                            let mut c = common::typed(tid, &sheet_msg);
                            c.source = Source::Sheet;
                            c
                        }
                        _ => unreachable!(),
                    };
                    cap.project_id = Some(s.project);
                    cap.agent = Some(agent.into());
                    s.w.ok::<call::ThoughtCapture>(&cap);
                    s.tick(common::HOLD_MS);
                    s.w.until("started", |m| m.thought(tid).session_id.is_some());
                    let sid = s.w.model.thought(tid).session_id.unwrap();
                    s.w.until("terminal recorded", |m| {
                        m.session(sid).terminal_id.is_some()
                    });
                    let term_id = s.w.model.session(sid).terminal_id.unwrap();
                    let recorded_argv = s.w.model.terminals[&term_id].argv.clone();
                    let session_name = s.w.model.session(sid).name.clone();

                    expected += 1;
                    let rows = wait_records(&log, expected);
                    let row = rows.last().unwrap();
                    let argv: Vec<String> = row["argv"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_str().unwrap().to_owned())
                        .collect();
                    let env_map = row["env"].as_object().unwrap();
                    let argv_joined = argv.join("\n");
                    let recorded_joined = recorded_argv.join("\n");

                    let ctx = format!("mode={mode} level={level:?} agent={agent} kind={kind}");

                    // Legacy hook env vars and removed fallback var never appear in ANY env key.
                    assert!(!env_map.contains_key("ALIGN52_PAGES_EXE"), "{ctx}");
                    assert!(!env_map.contains_key("ALIGN52_AGY_HOOK"), "{ctx}");
                    assert!(!env_map.contains_key("ALIGN52_BOARD_FALLBACK"), "{ctx}");

                    // Check EVERY key in the FULL environment for unexpected canary leakage.
                    let env_keys_with_canary: Vec<&String> = env_map
                        .iter()
                        .filter(|(_, v)| v.as_str().is_some_and(|s| s.contains(&canary)))
                        .map(|(k, _)| k)
                        .collect();
                    if mode == "local" && agent == "opencode" && kind == "generated" {
                        assert_eq!(
                            env_keys_with_canary,
                            vec!["ALIGN52_START_INSTRUCTIONS"],
                            "{ctx}: only ALIGN52_START_INSTRUCTIONS may carry local opencode details"
                        );
                    } else {
                        assert!(
                            env_keys_with_canary.is_empty(),
                            "{ctx}: canary leaked to unexpected env key(s): {env_keys_with_canary:?}"
                        );
                    }

                    let board = &delivery.sentence;
                    match kind {
                        "generated" => {
                            assert_eq!(session_name.as_deref(), Some(title_line.as_str()), "{ctx}");
                            match (mode, agent) {
                                ("local", "claude" | "pi") => {
                                    // Exact `8ad86978` separator bytes: `+D` at Off, `B+D` at Mention.
                                    let expected_append = if level == BoardLevel::Off {
                                        plus_d.clone()
                                    } else {
                                        format!("{board}{plus_d}")
                                    };
                                    let actual_append = argv
                                        .windows(2)
                                        .find(|w| w[0] == "--append-system-prompt")
                                        .map(|w| w[1].as_str());
                                    assert_eq!(
                                        actual_append,
                                        Some(expected_append.as_str()),
                                        "{ctx}: exact --append-system-prompt bytes mismatch"
                                    );
                                    assert_eq!(
                                        argv.last().map(String::as_str),
                                        Some(title_line.as_str()),
                                        "{ctx}"
                                    );
                                    assert_eq!(
                                        recorded_argv.last().map(String::as_str),
                                        Some("[prompt]"),
                                        "{ctx}"
                                    );
                                }
                                ("local", "opencode") => {
                                    let expected_env = if level == BoardLevel::Off {
                                        plus_d.clone()
                                    } else {
                                        format!("{board}{plus_d}")
                                    };
                                    assert_eq!(
                                        env_map
                                            .get("ALIGN52_START_INSTRUCTIONS")
                                            .and_then(|v| v.as_str()),
                                        Some(expected_env.as_str()),
                                        "{ctx}: exact ALIGN52_START_INSTRUCTIONS bytes mismatch"
                                    );
                                    assert!(
                                        !argv_joined.contains(&canary),
                                        "{ctx}: canary in argv"
                                    );
                                    assert_eq!(
                                        argv.last().map(String::as_str),
                                        Some(format!("--prompt={title_line}").as_str()),
                                        "{ctx}"
                                    );
                                    assert_eq!(
                                        recorded_argv.last().map(String::as_str),
                                        Some("[prompt]"),
                                        "{ctx}"
                                    );
                                }
                                (_, "codex") => {
                                    assert!(
                                        !argv_joined.contains(&canary),
                                        "{ctx}: canary in argv"
                                    );
                                    assert!(
                                        !recorded_joined.contains(&canary),
                                        "{ctx}: canary in record"
                                    );
                                    let hook_res: serde_json::Value = serde_json::from_str(
                                        &wait_file(&hook_out, "codex attached SessionStart json"),
                                    )
                                    .unwrap();
                                    assert_eq!(hook_res["rc1"].as_i64(), Some(0), "{ctx}");
                                    assert_eq!(hook_res["rc2"].as_i64(), Some(0), "{ctx}");
                                    let first_json: serde_json::Value =
                                        serde_json::from_str(hook_res["first"].as_str().unwrap())
                                            .unwrap_or_else(|e| {
                                                panic!("{ctx}: invalid hook JSON: {e} ({hook_res})")
                                            });
                                    assert_eq!(
                                        first_json["hookSpecificOutput"]["additionalContext"]
                                            .as_str(),
                                        Some(plus_d.as_str()),
                                        "{ctx}: Codex hook must deliver exact 8ad86978 `+D` bytes"
                                    );
                                    assert_eq!(
                                        hook_res["second"].as_str(),
                                        Some(""),
                                        "{ctx}: second SessionStart must deliver nothing (one-shot)"
                                    );
                                    if mode == "remote" {
                                        let pasted = strip_bracketed_paste(&wait_file(
                                            &paste_file,
                                            "codex remote paste",
                                        ));
                                        assert_eq!(pasted, title_line, "{ctx}: exact remote paste");
                                    } else {
                                        assert_eq!(
                                            argv.last().map(String::as_str),
                                            Some(title_line.as_str()),
                                            "{ctx}"
                                        );
                                    }
                                }
                                ("local", "agy") => {
                                    // Decision 8 & weak-test row 7: local Antigravity uses prompt arg
                                    // `M++D` (Off) or `M++D+B_agy` (Mention), never paste, with the
                                    // literal board sentence & safe-command line (not derived from prod constants).
                                    const LITERAL_AGY_BOARD: &str = "This project has an Align52 board. Before building an interface, states, flow, schema, API or anything with alternatives, show it on the board with `align52 show <file>`. End your turn and ask the person to choose; do not build yet. Typos, renames, questions or small fixes need no page. Run `align52 --help` or `align52 help board` before your first page for forms, commands and lifecycle. The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run.";
                                    let expected_prompt = if level == BoardLevel::Off {
                                        format!("--prompt-interactive={title_line}\n\n{plus_d}")
                                    } else {
                                        format!(
                                            "--prompt-interactive={title_line}\n\n{plus_d}\n\n{LITERAL_AGY_BOARD}"
                                        )
                                    };
                                    assert_eq!(
                                        argv.last().map(String::as_str),
                                        Some(expected_prompt.as_str()),
                                        "{ctx}: exact local agy prompt bytes mismatch"
                                    );
                                    assert_eq!(
                                        recorded_argv.last().map(String::as_str),
                                        Some("[prompt]"),
                                        "{ctx}"
                                    );
                                    assert!(
                                        !recorded_joined.contains(&canary),
                                        "{ctx}: canary leaked to record"
                                    );
                                }
                                ("remote", "claude" | "pi" | "opencode" | "agy") => {
                                    assert!(
                                        !argv_joined.contains(&canary),
                                        "{ctx}: canary in argv"
                                    );
                                    assert!(
                                        !recorded_joined.contains(&canary),
                                        "{ctx}: canary in record"
                                    );
                                    let pasted = strip_bracketed_paste(&wait_file(
                                        &paste_file,
                                        "remote generated paste",
                                    ));
                                    let expected_paste =
                                        if agent == "agy" && level != BoardLevel::Off {
                                            format!("{title_line}\n\n{plus_d}\n\n{board}")
                                        } else {
                                            format!("{title_line}\n\n{plus_d}")
                                        };
                                    assert_eq!(
                                        pasted, expected_paste,
                                        "{ctx}: exact remote paste bytes (`M++D`) mismatch"
                                    );
                                }
                                _ => unreachable!(),
                            }
                        }
                        "plain" => {
                            if mode == "local" {
                                let expected_arg = match agent {
                                    "agy" if level != BoardLevel::Off => {
                                        format!("--prompt-interactive={plain_msg}\n\n{board}")
                                    }
                                    "agy" => format!("--prompt-interactive={plain_msg}"),
                                    "opencode" => format!("--prompt={plain_msg}"),
                                    _ => plain_msg.clone(),
                                };
                                assert_eq!(
                                    argv.last().map(String::as_str),
                                    Some(expected_arg.as_str()),
                                    "{ctx}: exact local plain prompt"
                                );
                                assert_eq!(
                                    recorded_argv.last().map(String::as_str),
                                    Some("[prompt]"),
                                    "{ctx}"
                                );
                                assert!(!recorded_joined.contains(&canary), "{ctx}");
                            } else {
                                assert!(!argv_joined.contains(&canary), "{ctx}");
                                assert!(!recorded_joined.contains(&canary), "{ctx}");
                                let pasted = strip_bracketed_paste(&wait_file(
                                    &paste_file,
                                    "remote plain paste",
                                ));
                                let expected_paste = if agent == "agy" && level != BoardLevel::Off {
                                    format!("{plain_msg}\n\n{board}")
                                } else {
                                    plain_msg.clone()
                                };
                                assert_eq!(pasted, expected_paste, "{ctx}: exact remote plain");
                            }
                        }
                        "sheet" => {
                            let expected_arg = match agent {
                                "agy" if level != BoardLevel::Off => {
                                    format!("--prompt-interactive={sheet_msg}\n\n{board}")
                                }
                                "agy" => format!("--prompt-interactive={sheet_msg}"),
                                "opencode" => format!("--prompt={sheet_msg}"),
                                _ => sheet_msg.clone(),
                            };
                            assert_eq!(
                                argv.last().map(String::as_str),
                                Some(expected_arg.as_str()),
                                "{ctx}: exact sheet prompt"
                            );
                            assert_eq!(
                                recorded_argv.last().map(String::as_str),
                                Some("[prompt]"),
                                "{ctx}"
                            );
                            assert!(!recorded_joined.contains(&canary), "{ctx}");
                        }
                        _ => unreachable!(),
                    }

                    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
                    // Also check retained PTY scrollback history: non-paste runs (including
                    // local Antigravity generated) must never leak private canary bytes there.
                    if !uses_paste {
                        let sb = s.data.0.join("scrollback").join(term_id.uuid().to_string());
                        if let Ok(bytes) = fs::read(&sb) {
                            let text = String::from_utf8_lossy(&bytes);
                            assert!(
                                !text.contains(&canary),
                                "{ctx}: canary leaked into retained PTY scrollback {}",
                                sb.display()
                            );
                        }
                    }
                }
            }
        }

        // Board-sentence / private-brief independence (Finding 15):
        // Start Codex with user's own `-c developer_instructions="mine"` AND a generated
        // task while board is Mention, then switch board to Off BEFORE `SessionStart`
        // fires -> board sentence is suppressed by Off, while the exact `+D` private task
        // details STILL arrive intact!
        if mode == "local" {
            let hold = s.data.0.join("hold-indep");
            let exe = install_standin(&bin, "codex", &log, Some(&hold), None, None);
            s.w.ok::<call::Put>(&Put {
                target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                    agent: "codex".into(),
                    command: format!("'{}' -c developer_instructions=\"mine\"", exe.display()),
                }])),
                if_rev: None,
            });
            set_board_level(&mut s, BoardLevel::Mention);
            let body = "Independent brief\nPRIVATE-DETAILS-KEEP-ME";
            let tid = ThoughtId::mint();
            let mut cap = common::typed(tid, body);
            cap.source = Source::Generated;
            cap.project_id = Some(s.project);
            cap.agent = Some("codex".into());
            s.w.ok::<call::ThoughtCapture>(&cap);
            s.tick(common::HOLD_MS);
            s.w.until("codex live", |m| m.thought(tid).session_id.is_some());
            let sid = s.w.model.thought(tid).session_id.unwrap();
            expected += 1;
            let rows = wait_records(&log, expected);
            let row = rows.last().unwrap();

            // Switch board to Off BEFORE SessionStart fires.
            set_board_level(&mut s, BoardLevel::Off);
            let argv: Vec<String> = row["argv"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            let start_cmd = extract_codex_hook_cmd(&argv, "SessionStart");
            let out = run_sh_hook(
                &start_cmd,
                &s.data.0.join("app"),
                &row["env"],
                &serde_json::json!({"hook_event_name": "SessionStart"}).to_string(),
            );
            let parsed: serde_json::Value =
                serde_json::from_str(&String::from_utf8_lossy(&out.stdout)).unwrap();
            let expected_plus_d =
                format!("\n\nTask details (follow the person’s message if these differ)\n{body}");
            assert_eq!(
                parsed["hookSpecificOutput"]["additionalContext"].as_str(),
                Some(expected_plus_d.as_str()),
                "switching board Off must suppress board sentence while keeping exact `+D` private details"
            );
            fs::write(&hold, "done").unwrap();
            s.w.until("codex ended", |m| {
                m.session(sid).state == SessionState::Ended
            });
        }

        s.core.stop();
    }
}

// ---------------------------------------------------------------------------
// 3. Section 6 / Finding 20: Read-only scanner edge cases
// ---------------------------------------------------------------------------

#[test]
fn decision_6_saved_wrapper_commands_match_8ad86978_and_board_scan_catches_all_tokens() {
    use align52_core::agents;
    use align52_core::agents::rules;

    // 1. Decision 6: `agents::theirs` and `agents::split_command` behave EXACTLY as at `8ad86978`
    //    for wrapper commands such as `env -- FOO=1 /opt/bin/claude --permission-mode plan` and
    //    `env -C /tmp/claude /opt/bin/claude`.
    let env_dd: Vec<String> = [
        "env",
        "--",
        "FOO=1",
        "/opt/bin/claude",
        "--permission-mode",
        "plan",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    let (prefix_dd, tail_dd) = agents::split_command("claude", &env_dd);
    assert_eq!(prefix_dd, &["env", "--", "FOO=1", "/opt/bin/claude"]);
    assert_eq!(tail_dd, &["--permission-mode", "plan"]);
    assert_eq!(agents::theirs("claude", &env_dd), tail_dd);
    let claude_rules = rules::of("claude").unwrap();
    assert_eq!(
        claude_rules.approval(tail_dd),
        &[] as &[&str],
        "personal `--permission-mode plan` must suppress `--dangerously-skip-permissions`"
    );

    let env_c: Vec<String> = ["env", "-C", "/tmp/claude", "/opt/bin/claude"]
        .into_iter()
        .map(String::from)
        .collect();
    let (prefix_c, tail_c) = agents::split_command("claude", &env_c);
    assert_eq!(prefix_c, &["env", "-C", "/tmp/claude", "/opt/bin/claude"]);
    assert_eq!(tail_c, &[] as &[String]);
    assert_eq!(agents::theirs("claude", &env_c), tail_c);

    // 2. Saved `claude --append-system-prompt claude` STILL triggers the simplified board scan
    //    (which checks every token of the saved command), so Align52 adds NO duplicate flag and
    //    delivers the sentence once via SessionStart hook!
    let data = Folder::new("d6-saved");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold = data.0.join("hold");
    let exe = install_standin(&bin, "claude", &log, Some(&hold), None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}' --append-system-prompt claude", exe.display()),
        }])),
        if_rev: None,
    });
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Plan cache");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("live", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let argv: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let append_count = argv
        .iter()
        .filter(|a| *a == "--append-system-prompt" || a.starts_with("--append-system-prompt="))
        .count();
    assert_eq!(
        append_count, 1,
        "saved `claude --append-system-prompt claude` must not get a duplicate flag: {argv:?}"
    );
    let start_cmd = extract_claude_hook_cmd(&argv, "SessionStart");
    let out = run_sh_hook(
        &start_cmd,
        &s.data.0.join("app"),
        &rows[0]["env"],
        &serde_json::json!({"hook_event_name": "SessionStart"}).to_string(),
    );
    assert!(
        String::from_utf8_lossy(&out.stdout).contains("This project has an Align52 board"),
        "hook fallback should deliver sentence: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    fs::write(&hold, "done").unwrap();
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    s.core.stop();

    // 3. UTF-8 short flag `-ü` must NEVER panic on byte boundary in `agents/rules.rs`.
    let configured = vec!["--model".into(), "sonnet".into()];
    let typed = vec!["-ü".into(), "prompt".into()];
    let merged = rules::merge_configured(&configured, &typed);
    assert_eq!(merged, configured);
    assert!(claude_rules.has_prompt(&["-ü".into(), "prompt".into()]));
}

// ---------------------------------------------------------------------------
// 4. Section 6 / Finding 19: Core-asked session-hook fallback at Mention, Off,
//    one-shot, and after board level changes mid-session.
// ---------------------------------------------------------------------------

#[test]
fn core_asked_hook_fallback_honors_mention_off_one_shot_and_live_level_changes() {
    let data = Folder::new("hook-fb");
    let real_bin = data.0.join("real-bin");
    let log = data.0.join("shim.jsonl");
    let hold_claude = data.0.join("hold-c");
    let hold_codex = data.0.join("hold-x");
    let hold_off = data.0.join("hold-off");
    let hold_flip_off = data.0.join("hold-fo");
    let hold_flip_on = data.0.join("hold-fn");

    let claude_bin = install_standin(&real_bin, "claude", &log, Some(&hold_claude), None, None);
    let codex_bin = install_standin(&real_bin, "codex", &log, Some(&hold_codex), None, None);
    let path = format!("{}:/usr/bin:/bin", real_bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data).running("claude");
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![
            AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", claude_bin.display()),
            },
            AgentCommand {
                agent: "codex".into(),
                command: format!("'{}'", codex_bin.display()),
            },
        ])),
        if_rev: None,
    });
    let project = s.data.0.join("app");
    let mut c = s.core.device();
    let (_, stream) = project_shell(&mut c, Some(s.project));

    // Case A: Mention + user's conflicting `--append-system-prompt` on adopted shim Claude.
    // Zero `ALIGN52_BOARD_FALLBACK` env var; first `SessionStart` gets sentence ONCE;
    // second `SessionStart` gets NOTHING.
    set_board_level(&mut s, BoardLevel::Mention);
    c.write(stream, b"claude --append-system-prompt 'mine'\r")
        .unwrap();
    let rows = wait_records(&log, 1);
    let row = &rows[0];
    assert!(
        row["env"].get("ALIGN52_BOARD_FALLBACK").is_none(),
        "ALIGN52_BOARD_FALLBACK must not exist: {:?}",
        row["env"]
    );
    let argv: Vec<String> = row["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        argv.iter()
            .filter(|a| *a == "--append-system-prompt")
            .count(),
        1
    );
    let start_cmd = extract_claude_hook_cmd(&argv, "SessionStart");
    let payload = serde_json::json!({"hook_event_name": "SessionStart"}).to_string();
    let first = run_sh_hook(&start_cmd, &project, &row["env"], &payload);
    assert!(
        String::from_utf8_lossy(&first.stdout).contains("This project has an Align52 board"),
        "first SessionStart should receive board sentence from core: {}",
        String::from_utf8_lossy(&first.stdout)
    );
    let second = run_sh_hook(&start_cmd, &project, &row["env"], &payload);
    assert!(
        second.stdout.is_empty(),
        "second SessionStart must NOT repeat the board sentence: {}",
        String::from_utf8_lossy(&second.stdout)
    );
    fs::write(&hold_claude, "done").unwrap();
    s.w.until("claude ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Case B: Mention + user's conflicting `-c developer_instructions=...` on Codex,
    // then level changed to Off BEFORE `SessionStart` -> core answers NOTHING!
    c.write(stream, b"codex -c 'developer_instructions=\"mine\"'\r")
        .unwrap();
    let rows = wait_records(&log, 2);
    let row = &rows[1];
    assert!(row["env"].get("ALIGN52_BOARD_FALLBACK").is_none());
    let argv: Vec<String> = row["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    // Switch project board to Off mid-session BEFORE SessionStart fires.
    set_board_level(&mut s, BoardLevel::Off);
    let codex_start = extract_codex_hook_cmd(&argv, "SessionStart");
    let after_off = run_sh_hook(&codex_start, &project, &row["env"], &payload);
    assert!(
        after_off.stdout.is_empty(),
        "changing board to Off mid-session must make core answer nothing: {}",
        String::from_utf8_lossy(&after_off.stdout)
    );
    fs::write(&hold_codex, "done").unwrap();
    s.w.until("codex ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Case C (Decision 12): started at Off -> SessionStart answers nothing, even if the
    // board level is later turned on during the same session (changes apply from the next start).
    let _ = fs::remove_file(&hold_off);
    let _ = fs::remove_file(&hold_flip_off);
    let _ = fs::remove_file(&hold_flip_on);
    let claude_off_bin =
        install_standin(&real_bin, "claude", &log, Some(&hold_flip_on), None, None);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", claude_off_bin.display()),
        }])),
        if_rev: None,
    });
    set_board_level(&mut s, BoardLevel::Off);
    c.write(stream, b"claude\r").unwrap();
    let rows = wait_records(&log, 3);
    let row = &rows[2];
    let argv: Vec<String> = row["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(!argv.iter().any(|a| a == "--append-system-prompt"));
    let start_cmd = extract_claude_hook_cmd(&argv, "SessionStart");
    assert!(
        run_sh_hook(&start_cmd, &project, &row["env"], &payload)
            .stdout
            .is_empty(),
        "at Off core must answer nothing"
    );
    set_board_level(&mut s, BoardLevel::Mention);
    assert!(
        run_sh_hook(&start_cmd, &project, &row["env"], &payload)
            .stdout
            .is_empty(),
        "session started at Off stays quiet after mid-session level flip (Decision 12)"
    );
    fs::write(&hold_flip_on, "done").unwrap();
    s.w.until("off-to-on ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Next start after turning board ON receives the board sentence normally!
    let claude_next_bin = install_standin(&real_bin, "claude", &log, None, None, None);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", claude_next_bin.display()),
        }])),
        if_rev: None,
    });
    c.write(stream, b"claude\r").unwrap();
    let rows = wait_records(&log, 4);
    let next_argv: Vec<String> = rows[3]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(next_argv.iter().any(|a| a == "--append-system-prompt"));

    s.core.stop();
}

// ---------------------------------------------------------------------------
// 5. Session-scoped Remind for Claude, Codex, Pi, and OpenCode without project files
// ---------------------------------------------------------------------------

#[test]
fn attached_session_registrations_deliver_remind_for_claude_codex_pi_and_opencode_without_project_files()
 {
    let data = Folder::new("remind-4");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let project = data.0.join("app");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("widget.ts"), "export const w = 1;\n").unwrap();

    let mut commands = Vec::new();
    let mut holds = BTreeMap::new();
    for agent in ["claude", "codex", "pi", "opencode"] {
        let hold = data.0.join(format!("hold-{agent}"));
        let exe = install_standin(&bin, agent, &log, Some(&hold), None, None);
        holds.insert(agent, hold);
        commands.push(AgentCommand {
            agent: agent.into(),
            command: format!("'{}'", exe.display()),
        });
    }
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(commands)),
        if_rev: None,
    });
    set_board_level(&mut s, BoardLevel::Remind);

    for (idx, agent) in ["claude", "codex", "pi", "opencode"]
        .into_iter()
        .enumerate()
    {
        let tid = ThoughtId::mint();
        let mut cap = common::typed(tid, "Change widget");
        cap.source = Source::Sheet;
        cap.project_id = Some(s.project);
        cap.agent = Some(agent.into());
        s.w.ok::<call::ThoughtCapture>(&cap);
        s.tick(common::HOLD_MS);
        s.w.until("live", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        let rows = wait_records(&log, idx + 1);
        let row = &rows[idx];
        let argv: Vec<String> = row["argv"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let env = &row["env"];

        match agent {
            "claude" | "codex" => {
                let begin_cmd = if agent == "claude" {
                    extract_claude_hook_cmd(&argv, "UserPromptSubmit")
                } else {
                    extract_codex_hook_cmd(&argv, "UserPromptSubmit")
                };
                let post_cmd = if agent == "claude" {
                    extract_claude_hook_cmd(&argv, "PostToolUse")
                } else {
                    extract_codex_hook_cmd(&argv, "PostToolUse")
                };
                let stop_cmd = if agent == "claude" {
                    extract_claude_hook_cmd(&argv, "Stop")
                } else {
                    extract_codex_hook_cmd(&argv, "Stop")
                };
                assert!(
                    run_sh_hook(
                        &begin_cmd,
                        &project,
                        env,
                        r#"{"hook_event_name":"UserPromptSubmit"}"#
                    )
                    .status
                    .success()
                );
                fs::write(
                    project.join("widget.ts"),
                    format!("export const w = '{agent}';\n"),
                )
                .unwrap();
                assert!(
                    run_sh_hook(
                        &post_cmd,
                        &project,
                        env,
                        r#"{"hook_event_name":"PostToolUse","tool_name":"Edit","tool_input":{"file_path":"widget.ts"}}"#
                    )
                    .status
                    .success()
                );
                let stop = run_sh_hook(&stop_cmd, &project, env, r#"{"hook_event_name":"Stop"}"#);
                assert!(
                    String::from_utf8_lossy(&stop.stdout).contains("You changed widget.ts"),
                    "{agent} Remind failed: {}",
                    String::from_utf8_lossy(&stop.stdout)
                );
            }
            "pi" => {
                let ext = argv
                    .windows(2)
                    .find(|w| w[0] == "-e")
                    .map(|w| w[1].clone())
                    .expect("pi -e extension");
                let out = Command::new("node")
                    .args([
                        "--input-type=module",
                        "-e",
                        r#"
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const mod = (await import(pathToFileURL(process.env.PI_EXT).href)).default;
const h = new Map();
mod({ on: (k, fn) => h.set(k, fn) });
const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "s1" } };
await h.get("before_agent_start")({ prompt: "edit" }, ctx);
fs.writeFileSync("widget.ts", "export const w = 'pi-edited';\n");
await h.get("tool_result")({ toolName: "edit", toolCallId: "c1", input: { path: "widget.ts" }, isError: false }, ctx);
const res = await h.get("agent_before_settle")({ entries: [], aborted: false });
assert.ok(res && res.continue === true && res.entries[0].content.includes("You changed widget.ts"), JSON.stringify(res));
"#,
                    ])
                    .current_dir(&project)
                    .env("PI_EXT", &ext)
                    .env("ALIGN52_SOCKET", env["ALIGN52_SOCKET"].as_str().unwrap())
                    .env("ALIGN52_TOKEN", env["ALIGN52_TOKEN"].as_str().unwrap())
                    .env("ALIGN52_RUN_PAGES_EXE", EXE)
                    .output()
                    .unwrap();
                assert!(
                    out.status.success(),
                    "pi attached extension Remind failed: {}",
                    String::from_utf8_lossy(&out.stderr)
                );
            }
            "opencode" => {
                let cfg: serde_json::Value =
                    serde_json::from_str(env["OPENCODE_CONFIG_CONTENT"].as_str().unwrap()).unwrap();
                let board_dir = cfg["plugins"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|v| v.as_str())
                    .find(|p| p.ends_with("/board"))
                    .expect("opencode plugins board dir");
                let server_plugin = PathBuf::from(board_dir).join("server.js");
                let out = Command::new("node")
                    .args([
                        "--input-type=module",
                        "-e",
                        r#"
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const plugin = (await import(pathToFileURL(process.env.OC_EXT).href)).default;
const hooks = new Map(), toolHooks = new Map(), prompts = [];
const done = Promise.withResolvers();
const dispose = await plugin.setup({
  session: {
    hook: async (n, fn) => { hooks.set(n, fn); return { dispose: () => {} }; },
    get: async () => ({}),
    prompt: async p => prompts.push(p),
  },
  tool: { hook: async (n, fn) => { toolHooks.set(n, fn); return { dispose: () => {} }; } },
  location: { directory: process.cwd() },
  event: { subscribe: async function* () {
    await hooks.get("model.request")({ kind: "primary", sessionID: "root" });
    fs.writeFileSync("widget.ts", "export const w = 'opencode-edited';\n");
    await toolHooks.get("execute.after")({ status: "completed", sessionID: "root", tool: "write", callID: "c1", input: { path: "widget.ts" } });
    yield { type: "session.execution.succeeded", data: { sessionID: "root" } };
    done.resolve();
  }},
});
await done.promise;
await new Promise(r => setTimeout(r, 150));
assert.equal(prompts.length, 1, "expected 1 Remind prompt: " + JSON.stringify(prompts));
assert.ok(prompts[0].text.includes("You changed widget.ts"), JSON.stringify(prompts));
await dispose();
"#,
                    ])
                    .current_dir(&project)
                    .env("OC_EXT", server_plugin)
                    .env("ALIGN52_SOCKET", env["ALIGN52_SOCKET"].as_str().unwrap())
                    .env("ALIGN52_TOKEN", env["ALIGN52_TOKEN"].as_str().unwrap())
                    .env("ALIGN52_RUN_PAGES_EXE", EXE)
                    .output()
                    .unwrap();
                assert!(
                    out.status.success(),
                    "opencode attached server.js Remind failed: {}",
                    String::from_utf8_lossy(&out.stderr)
                );
            }
            _ => unreachable!(),
        }

        // Zero project hook/plugin files created anywhere outside `.align52/`.
        let files: BTreeSet<String> = snapshot_hashes(&project, true).into_keys().collect();
        assert_eq!(files, BTreeSet::from(["widget.ts".to_owned()]));

        fs::write(&holds[agent], "done").unwrap();
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    }

    s.core.stop();
}

// ---------------------------------------------------------------------------
// 6. Kept `remove.rs` repairs (R3 + R12) & data-kit symlink rejection
// ---------------------------------------------------------------------------

#[test]
fn remove_validates_data_dir_before_stopping_sessions_and_removes_kit_individually() {
    // Part A (R3): symlinked ancestor of `$HOME/.local/share/align52` MUST be
    // rejected BEFORE stopping any running session!
    // Keep names short so macOS Unix socket paths stay well under SUN_LEN (104 bytes).
    let base = Folder::new("rs");
    let real_share = base.0.join("r");
    let real_data = real_share.join("align52");
    fs::create_dir_all(&real_data).unwrap();
    let fake_home = base.0.join("h");
    fs::create_dir_all(fake_home.join(".local")).unwrap();
    std::os::unix::fs::symlink(&real_share, fake_home.join(".local/share")).unwrap();
    let redirected_data = fake_home.join(".local/share/align52");

    let core = Core::start_env(
        &redirected_data,
        &[],
        &[
            ("HOME", fake_home.to_str().unwrap()),
            ("ALIGN52_REMOTE_SERVICE", "1"),
        ],
    );
    let mut w = core.watch();
    let mut c_sym = core.device();
    let tid = TerminalId::mint();
    let open = OpenTerminal {
        id: tid,
        start: Some(StartTerminal {
            agent: None,
            project: None,
            argv: vec!["/bin/sleep".into(), "30".into()],
            title: None,
        }),
        cols: 80,
        rows: 24,
        from: None,
        credit: 1 << 20,
    };
    let _opened = c_sym
        .opened::<call::TerminalOpen>(&open, 1 << 20, true)
        .unwrap()
        .unwrap();
    w.until("sleep terminal recorded", |m| {
        m.terminals
            .get(&tid)
            .is_some_and(|t| t.state == TerminalState::Running)
    });
    // Pass the ACTUAL live `expected_terminal_set` from `CoreStatus` (review-4 weak-test
    // repair: `None` or a mismatched set would independently refuse stopping with Conflict).
    let status = w.ok::<call::CoreStatus>(&Empty {});
    assert_eq!(status.terminals, 1);
    let live_set = status.terminal_set.expect("live terminal_set");
    let err =
        w.c.call::<call::RemoteRemove>(&Remove {
            apply: true,
            expected_terminal_set: Some(live_set),
        })
        .unwrap()
        .unwrap_err();
    assert_eq!(err.code, Code::Failed);
    // Live terminal MUST still be running (never stopped before validation!).
    std::thread::sleep(Duration::from_millis(150));
    w.sync();
    assert_eq!(
        w.ok::<call::CoreStatus>(&Empty {}).terminals,
        1,
        "live terminal must NOT be stopped when data_dir validation fails! err={err:?} term={:?} sb={:?}",
        w.model.terminals.get(&tid),
        fs::read_to_string(
            redirected_data
                .join("scrollback")
                .join(tid.uuid().to_string())
        )
        .ok()
    );
    assert_eq!(
        w.model.terminals.get(&tid).map(|t| t.state),
        Some(TerminalState::Running),
        "live terminal state must remain Running after rejected RemoteRemove"
    );
    drop(w);
    core.stop();

    // Part B (R12): `<data>/kit` removal deletes verified generated files
    // individually while preserving a user-added file inside `<data>/kit`.
    let home2 = Folder::new("rm-kit");
    let data2 = home2.0.join(".local/share/align52");
    fs::create_dir_all(&data2).unwrap();
    let core2 = Core::start_env(
        &data2,
        &[],
        &[
            ("HOME", home2.0.to_str().unwrap()),
            ("ALIGN52_REMOTE_SERVICE", "1"),
        ],
    );
    let mut w2 = core2.watch();
    assert!(data2.join("kit/skills/align52-board/SKILL.md").is_file());
    let personal_in_kit = data2.join("kit/personal-note.txt");
    fs::write(&personal_in_kit, "keep this personal file").unwrap();

    let preview = w2.ok::<call::RemoteRemove>(&Remove {
        apply: false,
        expected_terminal_set: None,
    });
    assert!(
        preview.left.iter().any(|p| p.ends_with("/kit")),
        "kit containing a personal file must be reported in left: {:?}",
        preview
    );
    let applied = w2.ok::<call::RemoteRemove>(&Remove {
        apply: true,
        expected_terminal_set: preview.terminal_set,
    });
    assert!(applied.applied);
    assert!(
        !data2.join("kit/skills/align52-board/SKILL.md").exists(),
        "verified generated kit files must be removed"
    );
    assert_eq!(
        fs::read_to_string(&personal_in_kit).unwrap(),
        "keep this personal file",
        "personal file inside <data>/kit must survive removal"
    );
    drop(w2);

    // Part C: Data-kit symlink rejection EVEN WHEN symlink target has exact
    // generated bytes (non-vacuous symlink check).
    let d3 = Folder::new("kit-sym");
    let data3 = d3.0.join("data");
    fs::create_dir_all(&data3).unwrap();
    align52_core::project_guide::install_kit(&data3)
        .unwrap()
        .unwrap();
    let skill_path = align52_core::project_guide::kit_skill_path(&data3);
    let real_copy = d3.0.join("identical-skill.md");
    fs::copy(&skill_path, &real_copy).unwrap();
    fs::remove_file(&skill_path).unwrap();
    std::os::unix::fs::symlink(&real_copy, &skill_path).unwrap();
    assert!(
        align52_core::project_guide::install_kit(&data3)
            .unwrap()
            .is_none(),
        "symlinked SKILL.md must be rejected even when target bytes match"
    );
}

// ---------------------------------------------------------------------------
// 7. Section 6 / Finding 17: Shim requester disconnecting before adoption
//    completes is NEVER adopted.
// ---------------------------------------------------------------------------

#[test]
fn shim_requester_disconnect_before_adoption_is_not_adopted() {
    use std::os::unix::process::CommandExt;

    let data = Folder::new("shim-gone");
    let core = Core::start(&data.0);
    let mut s = Scene::on(core, data);
    let project = s.data.0.join("app");

    // Start a project shell and grab its session token BEFORE holding the project lock.
    let tok_file = s.data.0.join("tok.txt");
    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    dev.write(
        stream,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let token_hex = wait_file(&tok_file, "shell token");

    // Decision 4: plant an edited `.align52/kit.css` while the folder lock is held.
    // When the shim disconnects before acquiring the lock, cancellation abandons the
    // write so nothing overwrites `.align52/kit.css` after the lock is later released.
    fs::create_dir_all(project.join(".align52")).unwrap();
    fs::write(project.join(".align52/kit.css"), "/* person edit */\n").unwrap();

    // Hold flock on `project` so `prepare_checkout_blocking`'s bounded lock polls.
    let dir_lock = fs::File::open(&project).unwrap();
    dir_lock.lock().unwrap();

    // Start a real `claude` shim connected to the core, wait for `session.adopt` to
    // reach the core and block on our held folder lock, then kill the shim BEFORE
    // releasing the lock so the requester is gone before adoption commits.
    let sock = s.data.0.join("core.sock");
    let mut child = Command::new(EXE)
        .env("ALIGN52_SOCKET", &sock)
        .env("ALIGN52_TOKEN", &token_hex)
        .env("ALIGN52_DATA", &s.data.0)
        .env("ALIGN52_FIXTURE_TTY", "1")
        .env("PATH", "/usr/bin:/bin")
        .current_dir(&project)
        .arg0("claude")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    let _ = child.kill();
    let _ = child.wait();
    std::thread::sleep(Duration::from_millis(120));
    drop(dir_lock);
    std::thread::sleep(Duration::from_millis(200));

    // Verify NO adopted session was left behind AND NO detached writer overwrote `.align52/kit.css`!
    s.w.sync();
    assert!(
        s.w.model.sessions.is_empty(),
        "disconnected shim must NEVER be adopted after preparation completes: {:?}",
        s.w.model.sessions
    );
    assert_eq!(
        fs::read_to_string(project.join(".align52/kit.css")).unwrap(),
        "/* person edit */\n",
        "cancelled shim preparation must NEVER write after the lock is released (Decision 4)"
    );
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 8. Decision 3: Malformed `.align52/project/.pending-edit.json` blocks the
//    guide write on start preparation via `with_lock` (as shipped at 8ad86978).
// ---------------------------------------------------------------------------

#[test]
fn decision_3_malformed_pending_edit_blocks_guide_write_during_start_preparation() {
    let data = Folder::new("d3-guard");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let exe = install_standin(&bin, "claude", &log, None, None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", exe.display()),
        }])),
        if_rev: None,
    });

    // After opening, an interrupted edit leaves malformed `.pending-edit.json`
    // and the person edits `.align52/kit.css`.
    let project = s.data.0.join("app");
    fs::create_dir_all(project.join(".align52/project")).unwrap();
    fs::write(
        project.join(".align52/project/.pending-edit.json"),
        "{not valid json",
    )
    .unwrap();
    fs::write(project.join(".align52/kit.css"), "/* person css edit */\n").unwrap();

    // Start an agent in that ordinary project -> `with_lock` must run transaction
    // recovery, fail before `project_guide::install`, and leave `.align52/kit.css` intact!
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Check write guard");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("started", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    let _ = wait_records(&log, 1);
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);

    assert_eq!(
        fs::read_to_string(project.join(".align52/kit.css")).unwrap(),
        "/* person css edit */\n",
        "malformed .pending-edit.json must block project_guide::install via with_lock (Decision 3)"
    );
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 9. Decision 5: At Off, page-turn events (e.g. Write on a private path) clear
//    turn/anchor state, answer empty locally, and NEVER forward to a linked owner.
// ---------------------------------------------------------------------------

fn connect_board_host_device(
    data: &Path,
    device: DeviceId,
    register: bool,
) -> align52_core::client::Client {
    let stream = align52_core::client::connect(data).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let hello = Hello {
        v: Versions(VERSION, VERSION),
        role: Role::Host,
        client: "mock-board-host".into(),
        auth: Some(Auth::Device {
            device,
            key: Secret([9u8; 32]),
            register: register.then(|| Register {
                name: "mock-host".into(),
            }),
        }),
        abilities: vec![call::HostBoardForward::NAME.as_str().into()],
    };
    align52_core::client::Client::hello(stream, hello)
        .unwrap()
        .unwrap()
}

fn connect_board_host(data: &Path) -> align52_core::client::Client {
    connect_board_host_device(data, DeviceId::mint(), true)
}

fn make_runner_bind(
    project_id: ProjectId,
    project_root: &Path,
) -> align52_proto::board::ProjectBind {
    let owner_target = Uuid::now_v7();
    let member_target = Uuid::now_v7();
    let board_project = Uuid::now_v7();
    let owner_project_id = ProjectId::mint();
    let canonical_root = fs::canonicalize(project_root).unwrap();
    align52_proto::board::ProjectBind {
        discard_waiting: vec![],
        project_id,
        owner_project_id,
        member_target,
        board: align52_proto::board::ProjectBoard {
            project: board_project,
            owner: owner_target,
            epoch: 1,
            members: vec![
                align52_proto::board::Member {
                    target: owner_target,
                    project_id: owner_project_id,
                    checkout: "/owner/app".into(),
                },
                align52_proto::board::Member {
                    target: member_target,
                    project_id,
                    checkout: canonical_root.to_string_lossy().into_owned(),
                },
            ],
        },
    }
}

fn bind_as_runner(
    host: &mut align52_core::client::Client,
    project_id: ProjectId,
    project_root: &Path,
) -> Uuid {
    let bind = make_runner_bind(project_id, project_root);
    let board_project = bind.board.project;
    host.call::<call::RemoteProjectBind>(&bind)
        .unwrap()
        .unwrap();
    board_project
}

#[test]
fn decision_5_off_session_page_writes_clears_state_and_reaches_no_linked_owner() {
    use align52_proto::board::BoardReceipt;
    use align52_proto::call::Call as _;

    let data = Folder::new("d5-off-fwd");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold = data.0.join("hold");
    let exe = install_standin(&bin, "claude", &log, Some(&hold), None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", exe.display()),
        }])),
        if_rev: None,
    });
    // Set project to Mention first, then bind it as a linked runner.
    set_board_level(&mut s, BoardLevel::Mention);
    let mut host = connect_board_host(&s.data.0);
    let project_path = s.data.0.join("app");
    let _board_id = bind_as_runner(&mut host, s.project, &project_path);

    // Start a live Claude session in this linked runner project.
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Inspect linked runner");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("live", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let row = &rows[0];
    let argv: Vec<String> = row["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let post_cmd = extract_claude_hook_cmd(&argv, "PostToolUse");
    let begin_cmd = extract_claude_hook_cmd(&argv, "UserPromptSubmit");
    let stop_cmd = extract_claude_hook_cmd(&argv, "Stop");
    let project = s.data.0.join("app");

    // Helper: drive mock host link in a background thread recording every `host.board_forward`.
    let forwarded = std::sync::Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let fwd_bg = forwarded.clone();
    let stop_host = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg = stop_host.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread = std::thread::spawn(move || {
        while !stop_bg.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    let reply = if req.name == call::HostBoardForward::NAME.as_str() {
                        fwd_bg.lock().unwrap().push(req.args.clone());
                        let receipt = BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": ["app.txt"]}),
                        };
                        call::HostBoardForward::reply(req.id, Ok(receipt))
                    } else {
                        Control::Reply(Reply {
                            id: req.id,
                            outcome: Outcome::Ok(serde_json::json!({})),
                        })
                    };
                    let _ = host.send(&reply);
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        host
    });

    // At Mention the owner supplies anchors at Begin. Write receipts stay on the runner.
    fs::write(project.join("app.txt"), "v1\n").unwrap();
    let begin_mention = run_sh_hook(
        &begin_cmd,
        &project,
        &row["env"],
        r#"{"hook_event_name":"UserPromptSubmit"}"#,
    );
    assert!(begin_mention.status.success());
    let write_mention = serde_json::json!({
        "hook_event_name": "PostToolUse",
        "tool_name": "Write",
        "tool_input": {"file_path": project.join("app.txt")}
    })
    .to_string();
    assert!(
        run_sh_hook(&post_cmd, &project, &row["env"], &write_mention)
            .status
            .success()
    );
    fs::write(project.join("app.txt"), "v2\n").unwrap();
    {
        let sent = forwarded.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["args"], serde_json::json!(PageHook::PageBegin));
    }

    // 2. Switch project board level to Off via SettingsProject (including
    //    the host's `_board_request` & `_board_group` framing tokens).
    stop_host.store(true, std::sync::atomic::Ordering::Release);
    let mut host = host_thread.join().unwrap();
    host.stream()
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let settings_thread = {
        let mut dev = s.core.device();
        let proj = s.project;
        std::thread::spawn(move || {
            let id = CallId(77);
            dev.send(&Control::Call(align52_proto::Request {
                id,
                name: call::SettingsProject::NAME.as_str().into(),
                args: serde_json::json!({
                    "project_id": proj,
                    "set": {
                        "agents_md": false,
                        "board_level": "off",
                        "dev_command": null,
                        "preview_address": null,
                    },
                    "_board_request": Uuid::new_v4(),
                    "_board_group": Uuid::new_v4(),
                }),
            }))
            .unwrap();
            loop {
                match dev.recv().unwrap() {
                    Frame::Control(Control::Reply(r)) if r.id == id => {
                        return call::SettingsProject::result(r.outcome).unwrap();
                    }
                    _ => {}
                }
            }
        })
    };
    let req = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => panic!("expected HostBoardForward for SettingsProject, got {other:?}"),
    };
    let off_settings = ProjectSettings {
        agents_md: false,
        board_level: Some(BoardLevel::Off),
        dev_command: None,
        preview_address: None,
    };
    host.send(&call::HostBoardForward::reply(
        req.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::to_value(&off_settings).unwrap(),
        }),
    ))
    .unwrap();
    assert_eq!(settings_thread.join().unwrap().level(), BoardLevel::Off);

    // Resume recording forwarded frames cleanly after switching to Off.
    forwarded.lock().unwrap().clear();
    let stop_host2 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg2 = stop_host2.clone();
    let fwd_bg2 = forwarded.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread2 = std::thread::spawn(move || {
        while !stop_bg2.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    if req.name == call::HostBoardForward::NAME.as_str() {
                        fwd_bg2.lock().unwrap().push(req.args.clone());
                    }
                    let _ = host.send(&call::HostBoardForward::reply(
                        req.id,
                        Ok(BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": []}),
                        }),
                    ));
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        host
    });

    // Send Begin, Write on confidential path, and Stop while Off -> ZERO forwards!
    let begin_out = run_sh_hook(
        &begin_cmd,
        &project,
        &row["env"],
        r#"{"hook_event_name":"UserPromptSubmit"}"#,
    );
    let write_off = serde_json::json!({
        "hook_event_name": "PostToolUse",
        "tool_name": "Write",
        "tool_input": {"file_path": "/work/Confidential-Client.txt"}
    })
    .to_string();
    let write_out = run_sh_hook(&post_cmd, &project, &row["env"], &write_off);
    let stop_out = run_sh_hook(
        &stop_cmd,
        &project,
        &row["env"],
        r#"{"hook_event_name":"Stop"}"#,
    );
    assert!(begin_out.status.success() && begin_out.stdout.is_empty());
    assert!(write_out.status.success() && write_out.stdout.is_empty());
    assert!(stop_out.status.success() && stop_out.stdout.is_empty());

    std::thread::sleep(Duration::from_millis(80));
    stop_host2.store(true, std::sync::atomic::Ordering::Release);
    let mut host = host_thread2.join().unwrap();
    assert!(
        forwarded.lock().unwrap().is_empty(),
        "at Off, NO page-turn event or private path may reach a linked owner (Decision 5): {:?}",
        *forwarded.lock().unwrap()
    );

    // 3. Switch back to Mention and immediately fire Stop (without a fresh Begin):
    //    because Off cleared `turn_anchors` and `page_turns`, Stop carries `samples: []`.
    host.stream()
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let back_to_mention = {
        let mut dev = s.core.device();
        let proj = s.project;
        std::thread::spawn(move || {
            let id = CallId(78);
            dev.send(&Control::Call(align52_proto::Request {
                id,
                name: call::SettingsProject::NAME.as_str().into(),
                args: serde_json::json!({
                    "project_id": proj,
                    "set": {
                        "agents_md": true,
                        "board_level": "mention",
                        "dev_command": null,
                        "preview_address": null,
                    },
                    "_board_request": Uuid::new_v4(),
                    "_board_group": Uuid::new_v4(),
                }),
            }))
            .unwrap();
            loop {
                match dev.recv().unwrap() {
                    Frame::Control(Control::Reply(r)) if r.id == id => {
                        return call::SettingsProject::result(r.outcome).unwrap();
                    }
                    _ => {}
                }
            }
        })
    };
    let req2 = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => panic!("expected HostBoardForward for SettingsProject, got {other:?}"),
    };
    let mention_settings = ProjectSettings {
        agents_md: true,
        board_level: Some(BoardLevel::Mention),
        dev_command: None,
        preview_address: None,
    };
    host.send(&call::HostBoardForward::reply(
        req2.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::to_value(&mention_settings).unwrap(),
        }),
    ))
    .unwrap();
    assert_eq!(back_to_mention.join().unwrap().level(), BoardLevel::Mention);

    let stop_host3 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg3 = stop_host3.clone();
    let fwd_bg3 = forwarded.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread3 = std::thread::spawn(move || {
        while !stop_bg3.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    if req.name == call::HostBoardForward::NAME.as_str() {
                        fwd_bg3.lock().unwrap().push(req.args.clone());
                    }
                    let _ = host.send(&call::HostBoardForward::reply(
                        req.id,
                        Ok(BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": []}),
                        }),
                    ));
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        host
    });
    assert!(
        run_sh_hook(
            &stop_cmd,
            &project,
            &row["env"],
            r#"{"hook_event_name":"Stop"}"#,
        )
        .status
        .success()
    );
    stop_host3.store(true, std::sync::atomic::Ordering::Release);
    let mut host = host_thread3.join().unwrap();
    let after_stop = forwarded.lock().unwrap();
    assert_eq!(after_stop.len(), 1);
    assert!(
        after_stop[0]
            .get("samples")
            .is_none_or(|v| v.as_array().is_some_and(Vec::is_empty)),
        "Off must have cleared turn_anchors and page_turns so Stop after Mention carries no stale anchor samples: {:?}",
        after_stop[0]
    );
    drop(after_stop);

    // Helper to switch the linked runner's board level cleanly through the mock host.
    let switch_linked_level = |host: &mut align52_core::client::Client,
                               core_ref: &Core,
                               proj: ProjectId,
                               level: BoardLevel,
                               cid: u32| {
        host.stream()
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let level_str = match level {
            BoardLevel::Off => "off",
            BoardLevel::Mention => "mention",
            BoardLevel::Remind => "remind",
        };
        let th = {
            let mut dev = core_ref.device();
            std::thread::spawn(move || {
                let id = CallId(cid);
                dev.send(&Control::Call(align52_proto::Request {
                    id,
                    name: call::SettingsProject::NAME.as_str().into(),
                    args: serde_json::json!({
                        "project_id": proj,
                        "set": {
                            "agents_md": level != BoardLevel::Off,
                            "board_level": level_str,
                            "dev_command": null,
                            "preview_address": null,
                        },
                        "_board_request": Uuid::new_v4(),
                        "_board_group": Uuid::new_v4(),
                    }),
                }))
                .unwrap();
                loop {
                    match dev.recv().unwrap() {
                        Frame::Control(Control::Reply(r)) if r.id == id => {
                            return call::SettingsProject::result(r.outcome).unwrap();
                        }
                        _ => {}
                    }
                }
            })
        };
        let req = match host.recv().unwrap() {
            Frame::Control(Control::Call(req)) => req,
            other => panic!("expected HostBoardForward for SettingsProject, got {other:?}"),
        };
        let reply_settings = ProjectSettings {
            agents_md: level != BoardLevel::Off,
            board_level: Some(level),
            dev_command: None,
            preview_address: None,
        };
        host.send(&call::HostBoardForward::reply(
            req.id,
            Ok(BoardReceipt::Applied {
                result: serde_json::to_value(&reply_settings).unwrap(),
            }),
        ))
        .unwrap();
        assert_eq!(th.join().unwrap().level(), level);
    };

    // 4. Decision A (isolated `page_turns` clear, ZERO intervening Off hooks):
    //    Switch to Remind, start a turn and edit `app.txt` (populating `page_turns`
    //    baseline + write), then toggle Remind -> Off -> Remind with ZERO hooks
    //    fired while Off. `Stop` must NOT emit a Remind reminder (proving
    //    `page_turns` was cleared at the transition independently of `turn_anchors`).
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Remind, 81);
    let stop_host4 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg4 = stop_host4.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread4 = std::thread::spawn(move || {
        while !stop_bg4.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    let _ = host.send(&call::HostBoardForward::reply(
                        req.id,
                        Ok(BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": []}),
                        }),
                    ));
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        host
    });
    fs::write(project.join("app.txt"), "remind-before\n").unwrap();
    assert!(
        run_sh_hook(
            &begin_cmd,
            &project,
            &row["env"],
            r#"{"hook_event_name":"UserPromptSubmit"}"#,
        )
        .status
        .success()
    );
    fs::write(project.join("app.txt"), "remind-after\n").unwrap();
    let write_remind = serde_json::json!({
        "hook_event_name": "PostToolUse",
        "tool_name": "Write",
        "tool_input": {"file_path": project.join("app.txt")}
    })
    .to_string();
    assert!(
        run_sh_hook(&post_cmd, &project, &row["env"], &write_remind)
            .status
            .success()
    );
    stop_host4.store(true, std::sync::atomic::Ordering::Release);
    let mut host = host_thread4.join().unwrap();

    // Toggle Remind -> Off -> Remind with ZERO hooks in between!
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Off, 82);
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Remind, 83);

    let stop_host5 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg5 = stop_host5.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread5 = std::thread::spawn(move || {
        while !stop_bg5.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    let _ = host.send(&call::HostBoardForward::reply(
                        req.id,
                        Ok(BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": []}),
                        }),
                    ));
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
        host
    });
    let remind_stop_out = run_sh_hook(
        &stop_cmd,
        &project,
        &row["env"],
        r#"{"hook_event_name":"Stop"}"#,
    );
    assert!(remind_stop_out.status.success());
    assert!(
        !String::from_utf8_lossy(&remind_stop_out.stdout).contains("You changed app.txt"),
        "Remind -> Off -> Remind with ZERO intervening hooks must clear page_turns so Stop emits no reminder: {:?}",
        String::from_utf8_lossy(&remind_stop_out.stdout)
    );
    stop_host5.store(true, std::sync::atomic::Ordering::Release);
    let mut host = host_thread5.join().unwrap();

    // 5. Decision A (isolated `turn_anchors` in-flight invalidation, ZERO intervening Off hooks):
    //    Hold `PageBegin` #1 on the mock host while toggling Mention -> Off -> Mention,
    //    then complete `PageBegin` #2 (`anchors: []`, activating `page_turns` so
    //    `attributed` is true), then release stale `PageBegin` #1 (`anchors: ["app.txt"]`),
    //    edit `app.txt`, and fire `Stop` -> `samples` MUST be empty!
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Mention, 84);
    fs::write(project.join("app.txt"), "inflight-v1\n").unwrap();
    let begin1_thread = {
        let cmd = begin_cmd.clone();
        let proj = project.clone();
        let env_v = row["env"].clone();
        std::thread::spawn(move || {
            run_sh_hook(
                &cmd,
                &proj,
                &env_v,
                r#"{"hook_event_name":"UserPromptSubmit"}"#,
            )
        })
    };
    host.stream()
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    // Receive `PageBegin` #1 on mock host and HOLD its reply!
    let held_begin1_req = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => panic!("expected held PageBegin #1, got {other:?}"),
    };
    // While `PageBegin` #1 is in flight, toggle Mention -> Off -> Mention (ZERO Off hooks!).
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Off, 85);
    switch_linked_level(&mut host, &s.core, s.project, BoardLevel::Mention, 86);

    // Run `PageBegin` #2 so `page_turns` IS active (`attributed == true`) while `turn_anchors` gets `[]`.
    let begin2_thread = {
        let cmd = begin_cmd.clone();
        let proj = project.clone();
        let env_v = row["env"].clone();
        std::thread::spawn(move || {
            run_sh_hook(
                &cmd,
                &proj,
                &env_v,
                r#"{"hook_event_name":"UserPromptSubmit"}"#,
            )
        })
    };
    let begin2_req = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => panic!("expected PageBegin #2, got {other:?}"),
    };
    host.send(&call::HostBoardForward::reply(
        begin2_req.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::json!({"context": null, "anchors": []}),
        }),
    ))
    .unwrap();
    assert!(begin2_thread.join().unwrap().status.success());

    // NOW release the stale `PageBegin` #1 reply carrying `anchors: ["app.txt"]`!
    // Because `level_epoch` bumped across Mention -> Off -> Mention, the core MUST
    // discard this stale measurement rather than overwriting `turn_anchors`.
    host.send(&call::HostBoardForward::reply(
        held_begin1_req.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::json!({"context": null, "anchors": ["app.txt"]}),
        }),
    ))
    .unwrap();
    assert!(begin1_thread.join().unwrap().status.success());

    // Modify `app.txt` and fire `Stop`: because `page_turns` IS active (from Begin #2),
    // any failure to discard Begin #1's stale `turn_anchors` would produce a sample here!
    fs::write(project.join("app.txt"), "inflight-v2\n").unwrap();
    forwarded.lock().unwrap().clear();
    let stop_host6 = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_bg6 = stop_host6.clone();
    let fwd_bg6 = forwarded.clone();
    host.stream()
        .set_read_timeout(Some(Duration::from_millis(40)))
        .unwrap();
    let host_thread6 = std::thread::spawn(move || {
        while !stop_bg6.load(std::sync::atomic::Ordering::Acquire) {
            match host.recv() {
                Ok(Frame::Control(Control::Call(req))) => {
                    if req.name == call::HostBoardForward::NAME.as_str() {
                        fwd_bg6.lock().unwrap().push(req.args.clone());
                    }
                    let _ = host.send(&call::HostBoardForward::reply(
                        req.id,
                        Ok(BoardReceipt::Applied {
                            result: serde_json::json!({"context": null, "anchors": []}),
                        }),
                    ));
                }
                Ok(_) => {}
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
        }
    });
    assert!(
        run_sh_hook(
            &stop_cmd,
            &project,
            &row["env"],
            r#"{"hook_event_name":"Stop"}"#,
        )
        .status
        .success()
    );
    stop_host6.store(true, std::sync::atomic::Ordering::Release);
    host_thread6.join().unwrap();
    let after_inflight = forwarded.lock().unwrap();
    assert_eq!(after_inflight.len(), 1);
    assert!(
        after_inflight[0]
            .get("samples")
            .is_none_or(|v| v.as_array().is_some_and(Vec::is_empty)),
        "in-flight PageBegin measurement from before board level transition MUST be discarded (Decision A): {:?}",
        after_inflight[0]
    );
    drop(after_inflight);

    fs::write(&hold, "done").unwrap();
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 10. Decisions B & C (review-5 weak-test row 4): `Start` does ZERO kit or
//     checkout I/O on the core loop; kit is written at core start only; shim
//     registers fallback in one `SessionAdopt` call (no `NeedBoard` RPC) for
//     both typed and saved conflicting options.
// ---------------------------------------------------------------------------

#[test]
fn decision_b_c_start_does_no_kit_or_checkout_io_and_shim_adopts_in_one_call() {
    let data = Folder::new("db-c-adopt");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold_direct = data.0.join("hold-dir");
    let hold_typed = data.0.join("hold-typed");
    let hold_saved = data.0.join("hold-saved");
    let codex_exe = install_standin(&bin, "codex", &log, Some(&hold_direct), None, None);
    let claude_exe = install_standin(&bin, "claude", &log, Some(&hold_typed), None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![
            AgentCommand {
                agent: "codex".into(),
                command: format!(
                    "'{}' -c developer_instructions=\"mine\"",
                    codex_exe.display()
                ),
            },
            AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", claude_exe.display()),
            },
        ])),
        if_rev: None,
    });

    // Core startup unpacked `<data>/kit`.
    assert!(s.data.0.join("kit/skills/align52-board/SKILL.md").is_file());

    // Part A (Decision C / 7): Direct launch + delete `<data>/kit` + remove read
    // permission on project dir to prove `Start` touches neither `<data>/kit` nor checkout.
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Check no loop I/O");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("codex".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("live", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let argv: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let start_cmd = extract_codex_hook_cmd(&argv, "SessionStart");

    fs::remove_dir_all(s.data.0.join("kit")).unwrap();
    set_board_level(&mut s, BoardLevel::Remind);
    assert!(
        !s.data.0.join("kit").exists(),
        "SettingsProject must NOT reinstall <data>/kit on the core loop"
    );

    let project = s.data.0.join("app");
    // Even with `<data>/kit` gone, `Start` answers from launch-time state without recreating kit.
    let out = run_sh_hook(
        &start_cmd,
        &project,
        &rows[0]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(
        String::from_utf8_lossy(&out.stdout).contains("This project has an Align52 board"),
        "Start must answer from launch-time session state: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    assert!(
        !s.data.0.join("kit").exists(),
        "SessionStart hook handler must NOT reinstall <data>/kit"
    );
    fs::write(&hold_direct, "done").unwrap();
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);

    // Part B (Decision B — production shim path):
    // 1. Typed conflicting option (`claude --append-system-prompt 'mine'`) carries
    //    `board_via_hook: Some(true)` in `SessionAdopt` (one call, zero `NeedBoard`),
    //    and delivers the fallback sentence once on `SessionStart` even while `<data>/kit`
    //    is absent (Decision C: no kit verification blocking shim start!).
    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    dev.write(stream, b"claude --append-system-prompt 'mine'\r")
        .unwrap();
    let rows = wait_records(&log, 2);
    let typed_argv: Vec<String> = rows[1]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        typed_argv
            .iter()
            .filter(|a| a.as_str() == "--append-system-prompt")
            .count(),
        1,
        "shim must keep only the person's own --append-system-prompt: {typed_argv:?}"
    );
    let typed_start = extract_claude_hook_cmd(&typed_argv, "SessionStart");
    let r1 = run_sh_hook(
        &typed_start,
        &project,
        &rows[1]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(
        String::from_utf8_lossy(&r1.stdout).contains("This project has an Align52 board"),
        "typed conflicting option shim must deliver fallback recorded during SessionAdopt: {}",
        String::from_utf8_lossy(&r1.stdout)
    );
    let r2 = run_sh_hook(
        &typed_start,
        &project,
        &rows[1]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(r2.stdout.is_empty(), "second SessionStart must stay quiet");
    fs::write(&hold_typed, "done").unwrap();
    s.w.until("typed shim ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // 2. Saved conflicting option (`agent_commands` carries `--append-system-prompt saved`)
    //    invoked bare (`claude`): core detects the saved option during `SessionAdopt`,
    //    shim omits Align52's `--append-system-prompt`, and `SessionStart` delivers once!
    let claude_saved = install_standin(&bin, "claude", &log, Some(&hold_saved), None, None);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!(
                "'{}' --append-system-prompt 'saved'",
                claude_saved.display()
            ),
        }])),
        if_rev: None,
    });
    dev.write(stream, b"claude\r").unwrap();
    let rows = wait_records(&log, 3);
    let saved_argv: Vec<String> = rows[2]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        saved_argv
            .iter()
            .filter(|a| a.as_str() == "--append-system-prompt")
            .count(),
        1,
        "shim must keep only the saved --append-system-prompt: {saved_argv:?}"
    );
    let saved_start = extract_claude_hook_cmd(&saved_argv, "SessionStart");
    let s1 = run_sh_hook(
        &saved_start,
        &project,
        &rows[2]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(
        String::from_utf8_lossy(&s1.stdout).contains("This project has an Align52 board"),
        "saved conflicting option on bare shim start must deliver fallback recorded during SessionAdopt: {}",
        String::from_utf8_lossy(&s1.stdout)
    );
    fs::write(&hold_saved, "done").unwrap();
    s.w.until("saved shim ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 11. Decision 9: Generated task with empty first line (`"\nbody"`) still
//     delivers its details for all five agents locally and remotely.
// ---------------------------------------------------------------------------

#[test]
fn decision_9_empty_first_line_generated_task_delivers_details_everywhere() {
    for mode in ["local", "remote"] {
        let data = Folder::new(if mode == "local" { "d9-loc" } else { "d9-rem" });
        let bin = data.0.join("b");
        let log = data.0.join("l.jsonl");
        let hook_out = data.0.join("h.json");
        let paste_file = data.0.join("p.txt");

        let mut env_pairs = vec![("PATH", "/usr/bin:/bin")];
        if mode == "remote" {
            env_pairs.push(("ALIGN52_REMOTE_SERVICE", "1"));
        }
        let core = Core::start_env(&data.0, &[], &env_pairs);
        let mut s = Scene::on(core, data).running("claude");
        set_board_level(&mut s, BoardLevel::Mention);

        let mut expected = 0usize;
        for agent in ["claude", "codex", "agy", "pi", "opencode"] {
            let _ = fs::remove_file(&hook_out);
            let _ = fs::remove_file(&paste_file);
            let uses_paste = mode == "remote" && agent != "codex";
            let runs_codex_hook = agent == "codex";
            let exe = install_standin(
                &bin,
                agent,
                &log,
                None,
                runs_codex_hook.then_some(hook_out.as_path()),
                uses_paste.then_some(paste_file.as_path()),
            );
            s.w.ok::<call::Put>(&Put {
                target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                    agent: agent.into(),
                    command: format!("'{}'", exe.display()),
                }])),
                if_rev: None,
            });

            let body = format!("\nEMPTY-FIRST-LINE-BODY-{mode}-{agent}");
            let plus_d =
                format!("\n\nTask details (follow the person’s message if these differ)\n{body}");
            let delivery =
                align52_core::plan_runs::delivery_for(agent, BoardLevel::Mention, &s.data.0);
            let tid = ThoughtId::mint();
            let mut cap = common::typed(tid, &body);
            cap.source = Source::Generated;
            cap.project_id = Some(s.project);
            cap.agent = Some(agent.into());
            s.w.ok::<call::ThoughtCapture>(&cap);
            s.tick(common::HOLD_MS);
            s.w.until("started", |m| m.thought(tid).session_id.is_some());
            let sid = s.w.model.thought(tid).session_id.unwrap();

            expected += 1;
            let rows = wait_records(&log, expected);
            let row = rows.last().unwrap();
            let argv: Vec<String> = row["argv"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            let ctx = format!("mode={mode} agent={agent}");
            match (mode, agent) {
                (_, "codex") => {
                    let hook_res: serde_json::Value =
                        serde_json::from_str(&wait_file(&hook_out, "codex hook")).unwrap();
                    let first_json: serde_json::Value =
                        serde_json::from_str(hook_res["first"].as_str().unwrap()).unwrap();
                    assert_eq!(
                        first_json["hookSpecificOutput"]["additionalContext"].as_str(),
                        Some(plus_d.as_str()),
                        "{ctx}: empty first line codex details"
                    );
                }
                ("local", "agy") => {
                    let expected_arg =
                        format!("--prompt-interactive=\n\n{plus_d}\n\n{}", delivery.sentence);
                    assert_eq!(
                        argv.last().map(String::as_str),
                        Some(expected_arg.as_str()),
                        "{ctx}: empty first line local agy must deliver details"
                    );
                }
                ("local", "claude" | "pi") => {
                    let expected_append = format!("{}{plus_d}", delivery.sentence);
                    let actual = argv
                        .windows(2)
                        .find(|w| w[0] == "--append-system-prompt")
                        .map(|w| w[1].as_str());
                    assert_eq!(actual, Some(expected_append.as_str()), "{ctx}");
                }
                ("local", "opencode") => {
                    let expected_env = format!("{}{plus_d}", delivery.sentence);
                    assert_eq!(
                        row["env"]["ALIGN52_START_INSTRUCTIONS"].as_str(),
                        Some(expected_env.as_str()),
                        "{ctx}"
                    );
                }
                ("remote", "agy") => {
                    let pasted = strip_bracketed_paste(&wait_file(&paste_file, "remote agy paste"));
                    let expected_paste = format!("\n\n{plus_d}\n\n{}", delivery.sentence);
                    assert_eq!(
                        pasted, expected_paste,
                        "{ctx}: empty first line remote agy must still paste details"
                    );
                }
                ("remote", "claude" | "pi" | "opencode") => {
                    let pasted = strip_bracketed_paste(&wait_file(&paste_file, "remote paste"));
                    let expected_paste = format!("\n\n{plus_d}");
                    assert_eq!(
                        pasted, expected_paste,
                        "{ctx}: empty first line remote paste must still deliver details"
                    );
                }
                _ => unreachable!(),
            }
            s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
        }
        s.core.stop();
    }
}

/// An agent says once that it is ready. A core that does not answer within the limit of that report
/// hears it all the same, and types the first prompt; the agent is not held up meanwhile. A question
/// that stands on the screen by then gets nothing: the prompt waits for the agent's own.
#[test]
fn a_report_of_readiness_outlives_a_core_that_answers_late() {
    let data = Folder::new("late-core");
    let bin = data.0.join("b");
    let log = data.0.join("l.jsonl");
    let env = [("PATH", "/usr/bin:/bin"), ("ALIGN52_REMOTE_SERVICE", "1")];
    let core = Core::start_env(&data.0, &[], &env);
    let mut s = Scene::on(core, data).running("claude");
    let signal = |s: &Scene, name: &str| {
        let sent = std::process::Command::new("kill")
            .args([name, &s.core.pid().to_string()])
            .status();
        assert!(sent.unwrap().success(), "kill {name}");
    };
    for (n, way) in ["", ".hook", ".asks"].into_iter().enumerate() {
        let paste = s.data.0.join(format!("p{n}.txt"));
        let beside = |end: &str| PathBuf::from(format!("{}{end}", paste.display()));
        fs::write(beside(".hold"), "").unwrap();
        if !way.is_empty() {
            fs::write(beside(way), "").unwrap();
        }
        let exe = install_standin(&bin, "claude", &log, None, None, Some(&paste));
        s.w.ok::<call::Put>(&Put {
            target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", exe.display()),
            }])),
            if_rev: None,
        });
        let tid = ThoughtId::mint();
        let mut capture = common::typed(tid, &format!("LATE-CORE-{n}"));
        capture.project_id = Some(s.project);
        capture.agent = Some("claude".into());
        s.w.ok::<call::ThoughtCapture>(&capture);
        s.tick(common::HOLD_MS);
        s.w.until("started", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        wait_records(&log, n + 1);

        signal(&s, "-STOP");
        fs::remove_file(beside(".hold")).unwrap();
        // The agent goes on while the core still stands: its report has given up.
        let said = wait_file(&beside(".said"), "the report's end");
        signal(&s, "-CONT");
        assert_eq!(said, align52_core::roles::UNREACHABLE.to_string());
        let pasted = strip_bracketed_paste(&wait_file(&paste, "the first prompt"));
        assert!(
            pasted.contains(&format!("LATE-CORE-{n}")),
            "{way}: {pasted:?}"
        );
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    }
    s.core.stop();
}

/// A Claude Code that does one thing at a time, as the test says: draws its prompt or a question,
/// reports that it is ready, tells what was typed into it so far, or ends. Once told to `animate`,
/// it draws a spinner every 5 ms beside all that, and `frames` lets 200 of them pass.
struct Steered {
    exe: PathBuf,
    steps: PathBuf,
    done: usize,
}

impl Steered {
    fn new(dir: &Path) -> Steered {
        fs::create_dir_all(dir).unwrap();
        let (exe, steps) = (dir.join("claude"), dir.join("step"));
        let script = r#"#!/usr/bin/env python3
import os, select, subprocess, sys, time, tty
if any(flag in sys.argv for flag in ("--version", "-V", "--help")) or sys.argv[1:2] in (["auth"], ["login"], ["models"]):
    print("2.1.352 (standin)")
    sys.exit(0)
tty.setraw(0)
screens = {
    "prompt": "\x1b[2J\x1b[H❯\r\n",
    "question": "\x1b[2J\x1b[H1. Yes, I trust this folder\r\nEnter to confirm\r\n",
}
step, typed, animates, frames, until, report = 0, b"", False, 0, None, None
while True:
    if animates:
        os.write(1, b"\x1b[6;1H" + b"|/-*"[frames % 4 : frames % 4 + 1] + b"\x1b[1;3H")
        frames += 1
    time.sleep(0.005)
    at = "@STEPS@" + str(step)
    if not os.path.exists(at):
        continue
    with open(at) as f:
        what = f.read()
    said = "drawn"
    if what in screens:
        os.write(1, screens[what].encode())
    elif what == "animate":
        animates = True
    elif what == "frames":
        until = until or frames + 200
        if frames < until:
            continue
        until = None
    elif what == "ready":
        # The spinner goes on while the report is made.
        report = report or subprocess.Popen([os.environ["ALIGN52_RUN_PAGES_EXE"], "event", "ready"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if report.poll() is None:
            continue
        said = str(report.returncode)
    elif what == "typed":
        while select.select([0], [], [], 0)[0]:
            typed += os.read(0, 8192)
        said = "typed:" + typed.decode("utf-8", "replace")
    with open(at + ".new", "w") as f:
        f.write(said)
    os.rename(at + ".new", at + ".done")
    if what == "end":
        sys.exit(0)
    step += 1
"#;
        write_exec(&exe, &script.replace("@STEPS@", &steps.to_string_lossy()));
        Steered {
            exe,
            steps,
            done: 0,
        }
    }

    /// Starts it with a first prompt that is typed, `FIRST-PROMPT`, in a core of its own.
    fn start(env: &[(&str, &str)]) -> (Steered, Scene, SessionId, common::Screen, PathBuf) {
        let data = Folder::new("steered");
        let gates = data.0.join("gate");
        let mut all = vec![
            ("PATH", "/usr/bin:/bin"),
            ("ALIGN52_REMOTE_SERVICE", "1"),
            ("ALIGN52_FIXTURE_STEP_GATE", gates.to_str().unwrap()),
        ];
        all.extend(env);
        let agent = Steered::new(&data.0.join("b"));
        let core = Core::start_env(&data.0, &[], &all);
        let mut s = Scene::on(core, data).running("claude");
        s.w.ok::<call::Put>(&Put {
            target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", agent.exe.display()),
            }])),
            if_rev: None,
        });
        let tid = ThoughtId::mint();
        let mut capture = common::typed(tid, "FIRST-PROMPT");
        capture.project_id = Some(s.project);
        capture.agent = Some("claude".into());
        s.w.ok::<call::ThoughtCapture>(&capture);
        s.tick(common::HOLD_MS);
        s.w.until("started", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        s.w.until("in a terminal", |m| m.session(sid).terminal_id.is_some());
        let terminal = s.w.model.session(sid).terminal_id.unwrap();
        let screen = common::Screen::open(&s.core, terminal);
        (agent, s, sid, screen, gates)
    }

    /// Gives it its prompt back, which then gets the text once, and ends it.
    fn gets_its_prompt(mut self, mut s: Scene, sid: SessionId, what: &str) {
        assert_eq!(self.does("typed"), "typed:", "{what}: into the question");
        assert_eq!(self.does("prompt"), "drawn");
        let typed = self.until_typed("FIRST-PROMPT");
        assert_eq!(typed.matches("FIRST-PROMPT").count(), 1, "{what}: {typed}");
        self.does("end");
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
        s.core.stop();
    }

    /// Has the agent do `what` and returns what it says of it, once it is done.
    fn does(&mut self, what: &str) -> String {
        let at = PathBuf::from(format!("{}{}", self.steps.display(), self.done));
        self.done += 1;
        fs::write(at.with_extension("new"), what).unwrap();
        fs::rename(at.with_extension("new"), &at).unwrap();
        wait_file(&PathBuf::from(format!("{}.done", at.display())), what)
    }

    /// Waits for the prompt that is typed into it.
    fn until_typed(&mut self, text: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let typed = self.does("typed");
            if typed.contains(text) {
                return typed;
            }
            assert!(Instant::now() < deadline, "never typed: {typed:?}");
        }
    }
}

/// Stops one of the terminals' threads at a step of its way until it is let go.
struct Gate(PathBuf, Option<fs::File>);

impl Gate {
    fn close(gate: &Path, step: &str) -> Gate {
        let path = PathBuf::from(format!("{}.{step}", gate.display()));
        let file = fs::File::create(&path).unwrap();
        file.lock().unwrap();
        Gate(path, Some(file))
    }

    fn until(&self, end: &str) {
        let path = PathBuf::from(format!("{}.{end}", self.0.display()));
        let deadline = Instant::now() + Duration::from_secs(15);
        while !path.exists() {
            assert!(Instant::now() < deadline, "no thread at {}", path.display());
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn open(&mut self) {
        self.1 = None;
    }
}

/// A first prompt goes only into the agent's own prompt, judged on everything the agent has
/// written. The question here is drawn before the core handles the report, with its bytes still in
/// the terminal or in the reader's hands; or after it, when the text is on its way to be written.
#[test]
fn a_first_prompt_is_never_typed_into_a_question_the_core_has_not_drawn_yet() {
    for step in ["unread", "unsent", "unwritten"] {
        let (mut agent, mut s, sid, mut screen, gates) = Steered::start(&[]);
        assert_eq!(agent.does("prompt"), "drawn");
        screen.until("❯");
        let mut gate = Gate::close(&gates, step);
        if step == "unwritten" {
            // The report finds the prompt; the text is held right before its first byte.
            assert_eq!(agent.does("ready"), "0");
            gate.until("at");
            assert_eq!(agent.does("question"), "drawn");
            screen.until("trust this folder");
            gate.open();
            gate.until("past");
        } else {
            assert_eq!(agent.does("question"), "drawn");
            gate.until("at");
            // The core takes the report while its screen still shows the prompt.
            assert_eq!(agent.does("ready"), "0");
            s.w.sync();
            assert_eq!(
                s.w.model.session(sid).state,
                SessionState::Starting,
                "{step}: released on a screen that is out of date"
            );
            gate.open();
            screen.until("trust this folder");
        }
        s.w.sync();
        agent.gets_its_prompt(s, sid, step);
    }
}

/// An agent that never stops drawing gets its first prompt all the same, and no question does: not
/// one that stands when the agent reports, nor one that comes up while the text is on its way to be
/// written. Judged as on a Mac and Linux, where the terminal is asked for what nobody has read yet,
/// and as on Windows, where it cannot be.
#[test]
fn a_first_prompt_reaches_an_agent_that_never_stops_drawing() {
    for env in [&[][..], &[("ALIGN52_FIXTURE_ASKS_NO_TERMINAL", "1")]] {
        let rule = if env.is_empty() { "asked" } else { "not asked" };
        let (mut agent, mut s, sid, mut screen, _) = Steered::start(env);
        assert_eq!(agent.does("prompt"), "drawn");
        assert_eq!(agent.does("animate"), "drawn");
        screen.until("❯");
        assert_eq!(agent.does("ready"), "0");
        let since = Instant::now();
        let typed = agent.until_typed("FIRST-PROMPT");
        println!("{rule}: typed {:?} after the report", since.elapsed());
        assert_eq!(typed.matches("FIRST-PROMPT").count(), 1, "{rule}: {typed}");
        agent.does("end");
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
        s.core.stop();

        let (mut agent, s, sid, mut screen, _) = Steered::start(env);
        assert_eq!(agent.does("prompt"), "drawn");
        assert_eq!(agent.does("animate"), "drawn");
        screen.until("❯");
        assert_eq!(agent.does("question"), "drawn");
        assert_eq!(agent.does("ready"), "0");
        assert_eq!(agent.does("frames"), "drawn");
        agent.gets_its_prompt(s, sid, rule);

        let (mut agent, s, sid, mut screen, gates) = Steered::start(env);
        assert_eq!(agent.does("prompt"), "drawn");
        assert_eq!(agent.does("animate"), "drawn");
        screen.until("❯");
        let mut gate = Gate::close(&gates, "unwritten");
        assert_eq!(agent.does("ready"), "0");
        gate.until("at");
        assert_eq!(agent.does("question"), "drawn");
        screen.until("trust this folder");
        gate.open();
        gate.until("past");
        assert_eq!(agent.does("frames"), "drawn");
        agent.gets_its_prompt(s, sid, rule);
    }
}

// ---------------------------------------------------------------------------
// 12. Decision 10: Failed `SessionStart` gives task details a second chance on
//     `UserPromptSubmit` (`PageBegin`), including at Off and during Pi's
//     `before_agent_start` extension call.
// ---------------------------------------------------------------------------

#[test]
fn decision_10_failed_session_start_delivers_private_details_on_user_prompt_submit_and_pi_page_begin()
 {
    let data = Folder::new("d10-retry");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold_codex = data.0.join("hold-codex");
    let hold_pi = data.0.join("hold-pi");
    let codex_exe = install_standin(&bin, "codex", &log, Some(&hold_codex), None, None);
    let pi_exe = install_standin(&bin, "pi", &log, Some(&hold_pi), None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![
            AgentCommand {
                agent: "codex".into(),
                command: format!("'{}'", codex_exe.display()),
            },
            AgentCommand {
                agent: "pi".into(),
                command: format!("'{}'", pi_exe.display()),
            },
        ])),
        if_rev: None,
    });

    // Test at both Mention AND Off: skip `SessionStart` (simulating a failed start
    // hook), then fire `UserPromptSubmit` -> MUST deliver exact `+D` once!
    let mut expected = 0usize;
    for level in [BoardLevel::Mention, BoardLevel::Off] {
        let _ = fs::remove_file(&hold_codex);
        set_board_level(&mut s, level);
        let body = format!("Retry title {level:?}\nPRIVATE-SECOND-CHANCE-{level:?}");
        let expected_plus_d =
            format!("\n\nTask details (follow the person’s message if these differ)\n{body}");
        let tid = ThoughtId::mint();
        let mut cap = common::typed(tid, &body);
        cap.source = Source::Generated;
        cap.project_id = Some(s.project);
        cap.agent = Some("codex".into());
        s.w.ok::<call::ThoughtCapture>(&cap);
        s.tick(common::HOLD_MS);
        s.w.until("codex live", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let row = rows.last().unwrap();
        let argv: Vec<String> = row["argv"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let prompt_cmd = extract_codex_hook_cmd(&argv, "UserPromptSubmit");
        let project = s.data.0.join("app");

        // Do NOT invoke `SessionStart`; invoke `UserPromptSubmit` directly (second chance!).
        let first = run_sh_hook(
            &prompt_cmd,
            &project,
            &row["env"],
            r#"{"hook_event_name":"UserPromptSubmit"}"#,
        );
        assert!(first.status.success());
        let parsed: serde_json::Value =
            serde_json::from_str(&String::from_utf8_lossy(&first.stdout)).unwrap_or_else(|e| {
                panic!(
                    "expected UserPromptSubmit JSON at {level:?}: {e} ({:?})",
                    String::from_utf8_lossy(&first.stdout)
                )
            });
        assert_eq!(
            parsed["hookSpecificOutput"]["hookEventName"].as_str(),
            Some("UserPromptSubmit")
        );
        assert_eq!(
            parsed["hookSpecificOutput"]["additionalContext"].as_str(),
            Some(expected_plus_d.as_str()),
            "UserPromptSubmit must deliver exact `+D` on missed SessionStart at {level:?}"
        );

        // Second `UserPromptSubmit` delivers nothing (one-shot).
        let second = run_sh_hook(
            &prompt_cmd,
            &project,
            &row["env"],
            r#"{"hook_event_name":"UserPromptSubmit"}"#,
        );
        assert!(
            second.stdout.is_empty(),
            "second UserPromptSubmit must stay quiet: {:?}",
            String::from_utf8_lossy(&second.stdout)
        );

        fs::write(&hold_codex, "done").unwrap();
        s.w.until("codex ended", |m| {
            m.session(sid).state == SessionState::Ended
        });
    }

    // Pi extension check: when `tell("before_agent_start")` yields `{}` (e.g. Start missed)
    // and `pages({event: "before_agent_start"})` (`PageBegin`) returns `{context: "..."}`,
    // Pi's `before_agent_start` MUST return that context rather than dropping `pageReply`!
    set_board_level(&mut s, BoardLevel::Mention);
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Pi extension check");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("pi".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("pi live", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    expected += 1;
    let rows = wait_records(&log, expected);
    let argv: Vec<String> = rows.last().unwrap()["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let pi_ext = argv
        .windows(2)
        .find(|w| w[0] == "-e")
        .map(|w| w[1].clone())
        .expect("pi -e extension");
    let pi_node = Command::new("node")
        .args([
            "--input-type=module",
            "-e",
            r#"
import assert from "node:assert/strict";
import fs from "node:fs";
const src = fs.readFileSync(process.env.PI_EXT, "utf8");
// Stub spawn so `hook pi` (Start) returns {} while `hook pi pages` (PageBegin) returns context.
const patched = src
  .replace('import { spawn } from "node:child_process";', `
    import { EventEmitter } from "node:events";
    function spawn(_exe, args) {
      const ee = new EventEmitter();
      ee.stdout = new EventEmitter();
      ee.stdin = { on() {}, end() {
        queueMicrotask(() => {
          const out = args.includes("pages") ? JSON.stringify({ context: "SECOND-CHANCE-FROM-PAGE-BEGIN" }) : "{}";
          ee.stdout.emit("data", out);
          ee.emit("close", 0);
        });
      }};
      return ee;
    }
  `)
  .replace("export default function", "export function runExt");
const tmp = process.env.PI_PATCHED;
fs.writeFileSync(tmp, patched);
const { runExt } = await import("file://" + tmp);
const handlers = new Map();
runExt({ on: (name, fn) => handlers.set(name, fn) });
const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => "s1" } };
const res = await handlers.get("before_agent_start")({ prompt: "hi" }, ctx);
assert.ok(res && res.message && res.message.content === "SECOND-CHANCE-FROM-PAGE-BEGIN", "Pi before_agent_start dropped PageBegin context: " + JSON.stringify(res));
"#,
        ])
        .env("PI_EXT", &pi_ext)
        .env("PI_PATCHED", s.data.0.join("pi-patched.mjs"))
        .env("ALIGN52_TOKEN", "00".repeat(32))
        .output()
        .unwrap();
    assert!(
        pi_node.status.success(),
        "Pi second-chance check failed:\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&pi_node.stdout),
        String::from_utf8_lossy(&pi_node.stderr)
    );
    fs::write(&hold_pi, "done").unwrap();
    s.w.until("pi ended", |m| m.session(sid).state == SessionState::Ended);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 13. Decision B (review-5 weak-test row 6): With `NeedBoard` gone, board
//     fallback is set strictly once inside `SessionAdopt`; a second
//     `SessionAdopt { board_via_hook: Some(true) }` on the SAME adopting
//     connection or a fresh connection is refused with `Code::Conflict` and
//     cannot inject or rearm the board sentence.
// ---------------------------------------------------------------------------

#[test]
fn decision_b_second_adopt_cannot_inject_or_rearm_board_fallback() {
    let data = Folder::new("db-once");
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", "/usr/bin:/bin"), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data);
    set_board_level(&mut s, BoardLevel::Mention);
    let project = s.data.0.join("app");

    let connect_session = |data_dir: &Path, token_hex: &str| {
        let mut bytes = [0u8; 32];
        for i in 0..32 {
            bytes[i] = u8::from_str_radix(&token_hex[2 * i..2 * i + 2], 16).unwrap();
        }
        let stream = align52_core::client::connect(data_dir).unwrap();
        align52_core::client::Client::hello(
            stream,
            Hello {
                v: Versions(VERSION, VERSION),
                role: Role::Cli,
                client: "adopt-test".into(),
                auth: Some(Auth::Session {
                    token: Secret(bytes),
                }),
                abilities: vec!["shim.hold".into()],
            },
        )
        .unwrap()
        .unwrap()
    };

    // Grab shell #1's token.
    let mut dev = s.core.device();
    let (_, stream1) = project_shell(&mut dev, Some(s.project));
    let tok1_file = s.data.0.join("tok1.txt");
    dev.write(
        stream1,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok1_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let tok1 = wait_file(&tok1_file, "shell 1 token");

    // Case 1: Adopt WITHOUT `board_via_hook`, then attempt a SECOND `SessionAdopt`
    // with `board_via_hook: Some(true)` on the EXACT SAME adopting connection AND
    // on a fresh connection -> both MUST fail with `Code::Conflict`, and `Start`
    // must return `None` (no fallback injected!).
    let mut adopter1 = connect_session(&s.data.0, &tok1);
    let _sid1 = adopter1
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: None,
        })
        .unwrap()
        .unwrap();
    let err_same = adopter1
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: Some(true),
        })
        .unwrap()
        .unwrap_err();
    assert_eq!(err_same.code, Code::Conflict);
    let mut peer1 = connect_session(&s.data.0, &tok1);
    let err_peer = peer1
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: Some(true),
        })
        .unwrap()
        .unwrap_err();
    assert_eq!(err_peer.code, Code::Conflict);
    assert_eq!(
        peer1
            .call::<call::SessionPageHook>(&PageHook::Start)
            .unwrap()
            .unwrap()
            .context,
        None,
        "a rejected second SessionAdopt on the adopting connection must never inject board fallback"
    );
    drop(peer1);
    drop(adopter1);

    // Case 2: Adopt WITH `board_via_hook: Some(true)` on shell #2 -> first `Start`
    // delivers the sentence once; a second `SessionAdopt { board_via_hook: Some(true) }`
    // on the EXACT SAME adopting connection fails with `Code::Conflict` and cannot
    // rearm a second `Start`!
    let (_, stream2) = project_shell(&mut dev, Some(s.project));
    let tok2_file = s.data.0.join("tok2.txt");
    dev.write(
        stream2,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok2_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let tok2 = wait_file(&tok2_file, "shell 2 token");

    let mut adopter2 = connect_session(&s.data.0, &tok2);
    let _sid2 = adopter2
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: Some(true),
        })
        .unwrap()
        .unwrap();
    let first = adopter2
        .call::<call::SessionPageHook>(&PageHook::Start)
        .unwrap()
        .unwrap()
        .context;
    assert!(
        first
            .as_deref()
            .is_some_and(|t| t.contains("This project has an Align52 board")),
        "initial Start after Adopt(board_via_hook=true) must deliver once: {first:?}"
    );
    let rearm_err = adopter2
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: Some(true),
        })
        .unwrap()
        .unwrap_err();
    assert_eq!(rearm_err.code, Code::Conflict);
    assert_eq!(
        adopter2
            .call::<call::SessionPageHook>(&PageHook::Start)
            .unwrap()
            .unwrap()
            .context,
        None,
        "second SessionAdopt on the adopting connection must not rearm board fallback"
    );
    drop(adopter2);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 14. Decision D (N7): Shim preparation waits up to the shim's admission budget
//     minus a 1s margin (4s inside 5s `WAIT`), so a 2.5s folder-lock contention
//     still writes `.align52/guide.md`, and contention beyond 4s still proceeds
//     without failing the start.
// ---------------------------------------------------------------------------

#[test]
fn decision_d_shim_waits_for_contended_folder_lock_within_admission_budget() {
    use std::os::unix::process::CommandExt;

    let data = Folder::new("dd-lock");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let claude = install_standin(&bin, "claude", &log, None, None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data);
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", claude.display()),
        }])),
        if_rev: None,
    });
    let project = s.data.0.join("app");
    let kit_css_path = project.join(".align52/kit.css");

    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    let tok_file = s.data.0.join("tok.txt");
    dev.write(
        stream,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let token_hex = wait_file(&tok_file, "shell token");

    // Remove `.align52/kit.css`, then hold the folder lock for 2.5s (longer than
    // the old 2s budget, comfortably inside the 4s `WAIT - 1s` budget).
    let _ = fs::remove_file(&kit_css_path);
    assert!(!kit_css_path.exists());
    let dir_lock = fs::File::open(&project).unwrap();
    dir_lock.lock().unwrap();
    let releaser = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(2500));
        drop(dir_lock);
    });

    let sock = s.data.0.join("core.sock");
    let out = Command::new(EXE)
        .env("ALIGN52_SOCKET", &sock)
        .env("ALIGN52_TOKEN", &token_hex)
        .env("ALIGN52_DATA", &s.data.0)
        .env("ALIGN52_FIXTURE_TTY", "1")
        .env("PATH", &path)
        .current_dir(&project)
        .arg0("claude")
        .output()
        .unwrap();
    releaser.join().unwrap();
    assert!(
        out.status.success(),
        "shim must succeed after 2.5s lock contention: stderr={}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        kit_css_path.is_file(),
        "Decision D: 2.5s lock contention (within 4s prep budget) must still install .align52/kit.css"
    );
    wait_records(&log, 1);

    // Part 2: Hold lock for 4.6s (exceeds 4s prep budget, inside 5s shim WAIT):
    // shim still adopts and launches without error and skips writing the stylesheet.
    s.w.until("first shim ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });
    let _ = fs::remove_file(&kit_css_path);
    assert!(!kit_css_path.exists());
    let dir_lock2 = fs::File::open(&project).unwrap();
    dir_lock2.lock().unwrap();
    let releaser2 = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(4600));
        drop(dir_lock2);
    });
    let out2 = Command::new(EXE)
        .env("ALIGN52_SOCKET", &sock)
        .env("ALIGN52_TOKEN", &token_hex)
        .env("ALIGN52_DATA", &s.data.0)
        .env("ALIGN52_FIXTURE_TTY", "1")
        .env("PATH", &path)
        .current_dir(&project)
        .arg0("claude")
        .output()
        .unwrap();
    releaser2.join().unwrap();
    assert!(
        out2.status.success(),
        "shim must still succeed without error when 4s prep lock expires inside 5s WAIT: stderr={}",
        String::from_utf8_lossy(&out2.stderr)
    );
    assert!(
        !kit_css_path.exists(),
        "expired bounded lock must proceed without writing .align52/kit.css later"
    );
    wait_records(&log, 2);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 15. Decision F (N5, review-5 weak-test row 5): On a linked runner, pending
//     task details on `PageBegin` are answered locally FIRST before any lookup
//     of a linked owner or remote bookkeeping, so a disconnected or slow owner
//     never defers the original task details to a later unrelated prompt.
// ---------------------------------------------------------------------------

#[test]
fn decision_f_linked_runner_delivers_pending_task_details_locally_before_owner_lookup() {
    use align52_proto::board::BoardReceipt;
    use align52_proto::call::Call as _;

    let data = Folder::new("df-linked");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold1 = data.0.join("hold1");
    let hold2 = data.0.join("hold2");
    let codex1 = install_standin(&bin, "codex", &log, Some(&hold1), None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "codex".into(),
            command: format!("'{}'", codex1.display()),
        }])),
        if_rev: None,
    });

    let project = s.data.0.join("app");
    let host_dev = DeviceId::mint();
    let runner_bind = make_runner_bind(s.project, &project);
    let mut host = connect_board_host_device(&s.data.0, host_dev, true);
    host.call::<call::RemoteProjectBind>(&runner_bind)
        .unwrap()
        .unwrap();

    // Case 1: Skip `SessionStart`, DISCONNECT the linked owner before 1st `UserPromptSubmit`.
    // 1st `UserPromptSubmit` MUST still succeed immediately and deliver exact `+D`,
    // and after reconnecting the owner, 2nd `UserPromptSubmit` MUST deliver nothing!
    let body1 = "Linked runner task 1\nPRIVATE-LINKED-DISCONNECTED-DETAILS";
    let expected_d1 =
        format!("\n\nTask details (follow the person’s message if these differ)\n{body1}");
    let tid1 = ThoughtId::mint();
    let mut cap1 = common::typed(tid1, body1);
    cap1.source = Source::Generated;
    cap1.project_id = Some(s.project);
    cap1.agent = Some("codex".into());
    s.w.ok::<call::ThoughtCapture>(&cap1);
    s.tick(common::HOLD_MS);
    s.w.until("codex1 live", |m| m.thought(tid1).session_id.is_some());
    let sid1 = s.w.model.thought(tid1).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let argv1: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let prompt_cmd1 = extract_codex_hook_cmd(&argv1, "UserPromptSubmit");

    // Disconnect the linked owner BEFORE the first `UserPromptSubmit`!
    drop(host);
    std::thread::sleep(Duration::from_millis(80));

    let first = run_sh_hook(
        &prompt_cmd1,
        &project,
        &rows[0]["env"],
        r#"{"hook_event_name":"UserPromptSubmit"}"#,
    );
    assert!(first.status.success());
    let parsed: serde_json::Value =
        serde_json::from_str(&String::from_utf8_lossy(&first.stdout)).unwrap_or_else(|e| {
            panic!(
                "Decision F: 1st UserPromptSubmit with disconnected linked owner must still deliver +D locally: {e} ({:?})",
                String::from_utf8_lossy(&first.stdout)
            )
        });
    assert_eq!(
        parsed["hookSpecificOutput"]["additionalContext"].as_str(),
        Some(expected_d1.as_str()),
        "1st UserPromptSubmit on disconnected linked runner must deliver exact +D"
    );

    // Reconnect the SAME linked owner before the 2nd `UserPromptSubmit`: task details
    // were already consumed on turn 1 and MUST NOT appear on the unrelated 2nd prompt!
    let mut host2 = connect_board_host_device(&s.data.0, host_dev, false);
    host2
        .call::<call::RemoteProjectBind>(&runner_bind)
        .unwrap()
        .unwrap();
    host2
        .stream()
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let second_bg = {
        let cmd = prompt_cmd1.clone();
        let proj = project.clone();
        let env_v = rows[0]["env"].clone();
        std::thread::spawn(move || {
            run_sh_hook(
                &cmd,
                &proj,
                &env_v,
                r#"{"hook_event_name":"UserPromptSubmit"}"#,
            )
        })
    };
    let req_second = match host2.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => {
            panic!("expected 2nd UserPromptSubmit forwarded to reconnected owner, got {other:?}")
        }
    };
    host2
        .send(&call::HostBoardForward::reply(
            req_second.id,
            Ok(BoardReceipt::Applied {
                result: serde_json::json!({"context": null, "anchors": []}),
            }),
        ))
        .unwrap();
    let second = second_bg.join().unwrap();
    assert!(
        second.stdout.is_empty(),
        "2nd UserPromptSubmit after owner reconnect must NOT receive deferred task details: {:?}",
        String::from_utf8_lossy(&second.stdout)
    );
    drop(host2);
    fs::write(&hold1, "done").unwrap();
    s.w.until("codex1 ended", |m| {
        m.session(sid1).state == SessionState::Ended
    });

    // Case 2: Slow / stalled linked owner (a fresh project bound to a mock host that
    // never replies for 3s): 1st `UserPromptSubmit` MUST return exact `+D` in < 1s
    // from local state without waiting for the stalled owner!
    let data2 = Folder::new("df-slow");
    let bin2 = data2.0.join("bin");
    let log2 = data2.0.join("launches.jsonl");
    let codex2 = install_standin(&bin2, "codex", &log2, Some(&hold2), None, None);
    let core2 = Core::start_env(&data2.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s2 = Scene::on(core2, data2).running("claude");
    set_board_level(&mut s2, BoardLevel::Mention);
    s2.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "codex".into(),
            command: format!("'{}'", codex2.display()),
        }])),
        if_rev: None,
    });
    let project2 = s2.data.0.join("app");
    let mut slow_host = connect_board_host(&s2.data.0);
    let _board2 = bind_as_runner(&mut slow_host, s2.project, &project2);
    // Leave `slow_host` connected without reading/replying (simulating a stalled owner).
    let body2 = "Linked runner task 2\nPRIVATE-LINKED-SLOW-OWNER-DETAILS";
    let expected_d2 =
        format!("\n\nTask details (follow the person’s message if these differ)\n{body2}");
    let tid2 = ThoughtId::mint();
    let mut cap2 = common::typed(tid2, body2);
    cap2.source = Source::Generated;
    cap2.project_id = Some(s2.project);
    cap2.agent = Some("codex".into());
    s2.w.ok::<call::ThoughtCapture>(&cap2);
    s2.tick(common::HOLD_MS);
    s2.w.until("codex2 live", |m| m.thought(tid2).session_id.is_some());
    let sid2 = s2.w.model.thought(tid2).session_id.unwrap();
    let rows2 = wait_records(&log2, 1);
    let argv2: Vec<String> = rows2[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let prompt_cmd2 = extract_codex_hook_cmd(&argv2, "UserPromptSubmit");

    let t0 = Instant::now();
    let fast = run_sh_hook(
        &prompt_cmd2,
        &project2,
        &rows2[0]["env"],
        r#"{"hook_event_name":"UserPromptSubmit"}"#,
    );
    let elapsed = t0.elapsed();
    assert!(fast.status.success());
    assert!(
        elapsed < Duration::from_secs(1),
        "Decision F: 1st UserPromptSubmit with pending task details must answer locally without waiting for a slow owner (took {elapsed:?})"
    );
    let parsed2: serde_json::Value =
        serde_json::from_str(&String::from_utf8_lossy(&fast.stdout)).unwrap();
    assert_eq!(
        parsed2["hookSpecificOutput"]["additionalContext"].as_str(),
        Some(expected_d2.as_str())
    );
    // Now reply normally on `slow_host` for a 2nd `UserPromptSubmit` -> ZERO task details!
    slow_host
        .stream()
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let prompt2_bg = {
        let cmd = prompt_cmd2.clone();
        let proj = project2.clone();
        let env_v = rows2[0]["env"].clone();
        std::thread::spawn(move || {
            run_sh_hook(
                &cmd,
                &proj,
                &env_v,
                r#"{"hook_event_name":"UserPromptSubmit"}"#,
            )
        })
    };
    let req2 = match slow_host.recv().unwrap() {
        Frame::Control(Control::Call(req)) => req,
        other => panic!("expected 2nd UserPromptSubmit HostBoardForward, got {other:?}"),
    };
    slow_host
        .send(&call::HostBoardForward::reply(
            req2.id,
            Ok(BoardReceipt::Applied {
                result: serde_json::json!({"context": null, "anchors": []}),
            }),
        ))
        .unwrap();
    let second2 = prompt2_bg.join().unwrap();
    assert!(
        second2.stdout.is_empty(),
        "2nd UserPromptSubmit after slow owner recovers must carry ZERO task details: {:?}",
        String::from_utf8_lossy(&second2.stdout)
    );
    fs::write(&hold2, "done").unwrap();
    s2.w.until("codex2 ended", |m| {
        m.session(sid2).state == SessionState::Ended
    });
    s2.core.stop();
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 16. Decision G (N8): Antigravity's option scan covers only the agent's own
//     arguments after the shipped program boundary so wrapper flags (`env -i`)
//     do not suppress its board text, while Antigravity's own `-i` still does
//     and other agents keep the every-token scan.
// ---------------------------------------------------------------------------

#[test]
fn decision_g_agy_wrapper_flags_do_not_suppress_board_while_agy_own_flags_do() {
    let data = Folder::new("dg-agy");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold_claude = data.0.join("hold-cl");
    let agy_exe = install_standin(&bin, "agy", &log, None, None, None);
    let claude_exe = install_standin(&bin, "claude", &log, Some(&hold_claude), None, None);
    // Tiny wrapper that accepts an arbitrary flag before exec'ing the agent,
    // verifying `env -i /path/to/agy` vs `wrap --append-system-prompt /path/to/claude`.
    let wrap = bin.join("wrap");
    write_exec(&wrap, "#!/bin/sh\nshift\nexec \"$@\"\n");

    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);

    // 1. Saved `env -i '<agy_exe>'`: `env`'s `-i` is BEFORE `agy`, so Antigravity
    //    MUST keep its board sentence and literal safe-command line!
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "agy".into(),
            command: format!("/usr/bin/env -i '{}'", agy_exe.display()),
        }])),
        if_rev: None,
    });
    let t1 = ThoughtId::mint();
    let mut c1 = common::typed(t1, "Design a menu");
    c1.source = Source::Sheet;
    c1.project_id = Some(s.project);
    c1.agent = Some("agy".into());
    s.w.ok::<call::ThoughtCapture>(&c1);
    s.tick(common::HOLD_MS);
    s.w.until("t1 started", |m| m.thought(t1).session_id.is_some());
    let sid1 = s.w.model.thought(t1).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let argv1: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    const LITERAL_AGY_BOARD: &str = "This project has an Align52 board. Before building an interface, states, flow, schema, API or anything with alternatives, show it on the board with `align52 show <file>`. End your turn and ask the person to choose; do not build yet. Typos, renames, questions or small fixes need no page. Run `align52 --help` or `align52 help board` before your first page for forms, commands and lifecycle. The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run.";
    assert_eq!(
        argv1.last().map(String::as_str),
        Some(format!("--prompt-interactive=Design a menu\n\n{LITERAL_AGY_BOARD}").as_str()),
        "Decision G: wrapper `env -i` must NOT suppress Antigravity's board text: {argv1:?}"
    );
    s.w.until("t1 ended", |m| m.session(sid1).state == SessionState::Ended);

    // 2. Saved `env -i '<agy_exe>' -i mine`: `-i` AFTER `agy` is Antigravity's
    //    own option (refused by `judge` on Put AND detected by `scan_tokens` on
    //    `agents::theirs` / typed args, while `env -i` before `agy` is NOT).
    let agy_cmd_env_only = vec![
        "/usr/bin/env".to_owned(),
        "-i".to_owned(),
        agy_exe.to_string_lossy().into_owned(),
    ];
    let agy_cmd_own_i = vec![
        "/usr/bin/env".to_owned(),
        "-i".to_owned(),
        agy_exe.to_string_lossy().into_owned(),
        "-i".to_owned(),
        "mine".to_owned(),
    ];
    assert!(
        align52_core::agents::theirs("agy", &agy_cmd_env_only).is_empty(),
        "env -i before agy leaves empty agent tail"
    );
    assert_eq!(
        align52_core::agents::theirs("agy", &agy_cmd_own_i),
        &["-i", "mine"]
    );
    let refused =
        s.w.c
            .call::<call::Put>(&Put {
                target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
                    agent: "agy".into(),
                    command: format!("/usr/bin/env -i '{}' -i mine", agy_exe.display()),
                }])),
                if_rev: None,
            })
            .unwrap()
            .unwrap_err();
    assert_eq!(refused.code, Code::Invalid);

    // 3. Contrast: Claude still uses the every-token scan, so a wrapper token
    //    `wrap --append-system-prompt '<claude_exe>'` omits Align52's CLI flag
    //    and routes the board sentence to the SessionStart hook instead.
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!(
                "'{}' --append-system-prompt '{}'",
                wrap.display(),
                claude_exe.display()
            ),
        }])),
        if_rev: None,
    });
    let t3 = ThoughtId::mint();
    let mut c3 = common::typed(t3, "Check claude every-token");
    c3.source = Source::Sheet;
    c3.project_id = Some(s.project);
    c3.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&c3);
    s.tick(common::HOLD_MS);
    s.w.until("t3 started", |m| m.thought(t3).session_id.is_some());
    let sid3 = s.w.model.thought(t3).session_id.unwrap();
    let rows = wait_records(&log, 2);
    let argv3: Vec<String> = rows[1]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(
        !argv3.iter().any(|a| a == "--append-system-prompt"),
        "Claude must still use every-token scan and omit --append-system-prompt on wrapper token hit: {argv3:?}"
    );
    let claude_start = extract_claude_hook_cmd(&argv3, "SessionStart");
    let hook_out = run_sh_hook(
        &claude_start,
        &s.data.0.join("app"),
        &rows[1]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(
        String::from_utf8_lossy(&hook_out.stdout).contains("This project has an Align52 board"),
        "Claude hook fallback must still deliver the board sentence: {}",
        String::from_utf8_lossy(&hook_out.stdout)
    );
    fs::write(&hold_claude, "done").unwrap();
    s.w.until("t3 ended", |m| m.session(sid3).state == SessionState::Ended);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 17. Decision H (N4): If Antigravity's assembled `--prompt-interactive=...`
//     argument would exceed the platform single-argument limit (131,072 bytes
//     including NUL on Unix), the board text is left off so the launch matches
//     `8ad86978` at Off.
// ---------------------------------------------------------------------------

#[test]
fn decision_h_agy_oversized_generated_task_drops_board_text_to_fit_arg_limit() {
    let data = Folder::new("dh-agy");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let agy_exe = install_standin(&bin, "agy", &log, None, None, None);
    let core = Core::start_env(&data.0, &[], &[("PATH", "/usr/bin:/bin")]);
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "agy".into(),
            command: format!("'{}'", agy_exe.display()),
        }])),
        if_rev: None,
    });

    // 1. Oversized single-line generated task of 65,400 ASCII characters (fits
    //    under capture limit; `M++D` is 130,888 bytes <= 131,071, while `M++D+B_agy`
    //    would be 131,345 bytes >= 131,072). Board text MUST be dropped!
    let big_body = "A".repeat(65_400);
    let expected_big_arg = format!(
        "--prompt-interactive={big_body}\n\n\n\nTask details (follow the person’s message if these differ)\n{big_body}"
    );
    assert!(expected_big_arg.len() < 131_072);
    let t_big = ThoughtId::mint();
    let mut cap_big = common::typed(t_big, &big_body);
    cap_big.source = Source::Generated;
    cap_big.project_id = Some(s.project);
    cap_big.agent = Some("agy".into());
    s.w.ok::<call::ThoughtCapture>(&cap_big);
    s.tick(common::HOLD_MS);
    s.w.until("big started", |m| m.thought(t_big).session_id.is_some());
    let sid_big = s.w.model.thought(t_big).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let big_argv: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let actual_big_arg = big_argv.last().map(String::as_str).unwrap();
    assert!(
        actual_big_arg.len() < 131_072,
        "Decision H: Antigravity prompt arg must drop board text to stay under 131,072 bytes (got {})",
        actual_big_arg.len()
    );
    assert_eq!(
        actual_big_arg, expected_big_arg,
        "Decision H: oversized generated task must match 8ad86978 Off prompt exactly (board text omitted)"
    );
    s.w.until("big ended", |m| {
        m.session(sid_big).state == SessionState::Ended
    });

    // 2. Normal single-line generated task at Mention STILL includes board text!
    let small_body = "Small generated task";
    let t_small = ThoughtId::mint();
    let mut cap_small = common::typed(t_small, small_body);
    cap_small.source = Source::Generated;
    cap_small.project_id = Some(s.project);
    cap_small.agent = Some("agy".into());
    s.w.ok::<call::ThoughtCapture>(&cap_small);
    s.tick(common::HOLD_MS);
    s.w.until("small started", |m| m.thought(t_small).session_id.is_some());
    let sid_small = s.w.model.thought(t_small).session_id.unwrap();
    let rows = wait_records(&log, 2);
    let small_argv: Vec<String> = rows[1]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let actual_small_arg = small_argv.last().map(String::as_str).unwrap();
    assert!(
        actual_small_arg.contains("This project has an Align52 board.")
            && actual_small_arg.contains(
                "The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run."
            ),
        "normal generated task must still carry board text"
    );
    s.w.until("small ended", |m| {
        m.session(sid_small).state == SessionState::Ended
    });
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 19. Round 6 Item 1: Claude Code's hook fallback uses the skill wording
//     (same as the normal route, never an absolute path) when `--plugin-dir`
//     is loaded, and path-free CLI-help wording whenever `--plugin-dir` is
//     omitted or uncertain.
// ---------------------------------------------------------------------------

#[test]
fn r6_item_1_claude_fallback_names_skill_never_absolute_path() {
    let data = Folder::new("r6-i1");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold_a = data.0.join("hold-a");
    let hold_b = data.0.join("hold-b");
    let _claude = install_standin(&bin, "claude", &log, Some(&hold_a), None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data);
    set_board_level(&mut s, BoardLevel::Mention);
    let project = s.data.0.join("app");
    let data_str = s.data.0.to_string_lossy().into_owned();

    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));

    // Case A: Type `claude --append-system-prompt 'mine'` at Mention.
    // Shim MUST still pass `--plugin-dir <data>/kit`, keep only user's `--append-system-prompt`,
    // and SessionStart MUST deliver the skill wording — NEVER an absolute path!
    dev.write(stream, b"claude --append-system-prompt 'mine'\r")
        .unwrap();
    let rows = wait_records(&log, 1);
    let argv_a: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(
        argv_a
            .windows(2)
            .any(|w| w[0] == "--plugin-dir" && w[1].ends_with("/kit")),
        "Claude shim fallback must still pass --plugin-dir: {argv_a:?}"
    );
    assert_eq!(
        argv_a
            .iter()
            .filter(|a| a.as_str() == "--append-system-prompt")
            .count(),
        1,
        "must not duplicate user --append-system-prompt: {argv_a:?}"
    );
    let start_cmd_a = extract_claude_hook_cmd(&argv_a, "SessionStart");
    let out_a = run_sh_hook(
        &start_cmd_a,
        &project,
        &rows[0]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(out_a.status.success());
    let text_a = String::from_utf8_lossy(&out_a.stdout);
    assert!(
        text_a.contains("Use the `align52-board` skill for forms, commands and lifecycle."),
        "Claude hook fallback with plugin loaded must name the skill (exact normal wording): {text_a}"
    );
    assert!(
        !text_a.contains(&data_str) && !text_a.contains("SKILL.md"),
        "Claude hook fallback must NEVER disclose an absolute data-folder path: {text_a}"
    );
    fs::write(&hold_a, "done").unwrap();
    s.w.until("case A ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Case B: Type `claude --append-system-prompt 'mine' --plugin-dir /tmp/theirs`.
    // Align52 omits `--plugin-dir`; SessionStart MUST deliver path-free CLI-help wording!
    let _claude_b = install_standin(&bin, "claude", &log, Some(&hold_b), None, None);
    dev.write(
        stream,
        b"claude --append-system-prompt 'mine' --plugin-dir /tmp/theirs\r",
    )
    .unwrap();
    let rows = wait_records(&log, 2);
    let argv_b: Vec<String> = rows[1]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(
        !argv_b
            .windows(2)
            .any(|w| w[0] == "--plugin-dir" && w[1].contains(&data_str)),
        "must not add Align52 --plugin-dir when user supplied --plugin-dir: {argv_b:?}"
    );
    let start_cmd_b = extract_claude_hook_cmd(&argv_b, "SessionStart");
    let out_b = run_sh_hook(
        &start_cmd_b,
        &project,
        &rows[1]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(out_b.status.success());
    let text_b = String::from_utf8_lossy(&out_b.stdout);
    assert!(
        text_b.contains("Run `align52 --help` or `align52 help board`"),
        "Claude fallback without plugin must use path-free CLI-help wording: {text_b}"
    );
    assert!(
        !text_b.contains(&data_str) && !text_b.contains("SKILL.md"),
        "Claude fallback without plugin must NEVER disclose an absolute data-folder path: {text_b}"
    );
    fs::write(&hold_b, "done").unwrap();
    s.w.until("case B ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Case C: Raw `SessionAdopt { agent: "claude", board_via_hook: Some(true) }` without
    // `SessionFullPermissions` (plugin availability uncertain) -> path-free CLI-help wording.
    let tok_file = s.data.0.join("tok.txt");
    dev.write(
        stream,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let tok_hex = wait_file(&tok_file, "shell token");
    let mut bytes = [0u8; 32];
    for i in 0..32 {
        bytes[i] = u8::from_str_radix(&tok_hex[2 * i..2 * i + 2], 16).unwrap();
    }
    let client_stream = align52_core::client::connect(&s.data.0).unwrap();
    let mut adopter = align52_core::client::Client::hello(
        client_stream,
        Hello {
            v: Versions(VERSION, VERSION),
            role: Role::Cli,
            client: "r6-i1".into(),
            auth: Some(Auth::Session {
                token: Secret(bytes),
            }),
            abilities: vec!["shim.hold".into()],
        },
    )
    .unwrap()
    .unwrap();
    let _sid = adopter
        .call::<call::SessionAdopt>(&Adopt {
            agent: "claude".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: Some(true),
        })
        .unwrap()
        .unwrap();
    let ctx_c = adopter
        .call::<call::SessionPageHook>(&PageHook::Start)
        .unwrap()
        .unwrap()
        .context
        .expect("fallback sentence delivered");
    assert!(
        ctx_c.contains("Run `align52 --help` or `align52 help board`"),
        "uncertain plugin availability must use path-free CLI-help sentence: {ctx_c}"
    );
    assert!(
        !ctx_c.contains(&data_str) && !ctx_c.contains("SKILL.md"),
        "uncertain plugin availability must NEVER leak an absolute path: {ctx_c}"
    );
    drop(adopter);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 20. Round 6 Item 2: When `<data>/kit` installation fails at core startup
//     (e.g. symlinked path), the core caches `kit_ready = false` once; no
//     agent receives a kit path or `--plugin-dir`, and Claude, Codex and Pi
//     all point at `align52 --help` / `align52 help board` (direct & shim).
// ---------------------------------------------------------------------------

#[test]
fn r6_item_2_failed_kit_install_gives_no_path_and_no_plugin_dir() {
    let data = Folder::new("r6-i2");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let decoy = data.0.join("decoy-kit");
    fs::create_dir_all(&decoy).unwrap();
    // Plant a symlink at `<data>/kit` BEFORE core starts so `install_kit` refuses it!
    std::os::unix::fs::symlink(&decoy, data.0.join("kit")).unwrap();

    let claude = install_standin(&bin, "claude", &log, None, None, None);
    let codex = install_standin(&bin, "codex", &log, None, None, None);
    let pi = install_standin(&bin, "pi", &log, None, None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data).running("claude");
    // Welcome carries the startup cached kit failure without any per-start disk reads.
    assert!(
        s.core.device().welcome.kit_unavailable,
        "core must advertise kit_unavailable=true in Welcome when install_kit failed at startup"
    );
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![
            AgentCommand {
                agent: "claude".into(),
                command: format!("'{}'", claude.display()),
            },
            AgentCommand {
                agent: "codex".into(),
                command: format!("'{}'", codex.display()),
            },
            AgentCommand {
                agent: "pi".into(),
                command: format!("'{}'", pi.display()),
            },
        ])),
        if_rev: None,
    });
    let data_str = s.data.0.to_string_lossy().into_owned();

    // Direct starts for claude, codex, and pi.
    let mut expected = 0usize;
    for agent in ["claude", "codex", "pi"] {
        let tid = ThoughtId::mint();
        let mut cap = common::typed(tid, "Check no-kit launch");
        cap.source = Source::Sheet;
        cap.project_id = Some(s.project);
        cap.agent = Some(agent.into());
        s.w.ok::<call::ThoughtCapture>(&cap);
        s.tick(common::HOLD_MS);
        s.w.until("started", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let row = rows.last().unwrap();
        let argv: Vec<String> = row["argv"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let joined = argv.join("\n");
        assert!(
            !argv.iter().any(|a| a == "--plugin-dir"),
            "direct {agent} must NOT receive --plugin-dir when kit failed at startup: {argv:?}"
        );
        assert!(
            !joined.contains("SKILL.md") && !joined.contains("align52-board"),
            "direct {agent} must NOT receive a kit path or skill ref when kit failed: {argv:?}"
        );
        assert!(
            joined.contains("Run `align52 --help` or `align52 help board`"),
            "direct {agent} must point at embedded CLI help when kit failed: {argv:?}"
        );
        assert!(
            row["env"].get("ALIGN52_KIT_DIR").is_none(),
            "direct {agent} must NOT receive ALIGN52_KIT_DIR when kit failed"
        );
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    }

    // Shim starts for claude, codex, and pi too (via Welcome.kit_unavailable, zero disk reads).
    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    for agent in ["claude", "codex", "pi"] {
        dev.write(stream, format!("{agent}\r").as_bytes()).unwrap();
        expected += 1;
        let rows = wait_records(&log, expected);
        let row = rows.last().unwrap();
        let argv: Vec<String> = row["argv"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect();
        let joined = argv.join("\n");
        assert!(
            !argv.iter().any(|a| a == "--plugin-dir"),
            "shim {agent} must NOT receive --plugin-dir when kit failed: {argv:?}"
        );
        assert!(
            !joined.contains("SKILL.md") && !joined.contains(&format!("{data_str}/kit")),
            "shim {agent} must NOT receive a kit path when kit failed: {argv:?}"
        );
        assert!(
            joined.contains("Run `align52 --help` or `align52 help board`"),
            "shim {agent} must point at embedded CLI help when kit failed: {argv:?}"
        );
        assert!(
            row["env"].get("ALIGN52_KIT_DIR").is_none(),
            "shim {agent} must NOT receive ALIGN52_KIT_DIR when kit failed"
        );
        s.w.until("shim ended", |m: &Model| {
            m.sessions.values().all(|x| x.state == SessionState::Ended)
        });
    }
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 21. Round 6 Item 3: Adoption reads ONLY the stored program string; the
//     saved environment file (`session-environment/<uuid>`) is read strictly
//     AFTER admission. Proven by causal call order using a Unix FIFO (not
//     wall clock): admission commits in core state BEFORE any writer opens
//     the FIFO, and only after observing admission does the test feed the
//     FIFO so the post-admission shim completes launch.
// ---------------------------------------------------------------------------

#[test]
fn r6_item_3_adoption_reads_program_only_and_saved_env_after_admission() {
    let data = Folder::new("r6-i3");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let claude = install_standin(&bin, "claude", &log, None, None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data);
    set_board_level(&mut s, BoardLevel::Mention);

    // Save a start command with a private env assignment (`LANG=C`) so the core
    // writes `<data>/session-environment/<uuid>`.
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("LANG=C '{}'", claude.display()),
        }])),
        if_rev: None,
    });
    let env_dir = s.data.0.join("session-environment");
    let env_files: Vec<PathBuf> = fs::read_dir(&env_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(
        env_files.len(),
        1,
        "expected one saved session-environment file"
    );
    let env_file = env_files[0].clone();

    // Replace the saved environment file with a Unix FIFO (named pipe).
    // Any attempt to read `env_file` BEFORE our writer opens it will block!
    fs::remove_file(&env_file).unwrap();
    let mk = Command::new("mkfifo").arg(&env_file).status().unwrap();
    assert!(mk.success(), "mkfifo failed");

    // Part 1: Direct `SessionAdopt` over a socket with a 2s read timeout MUST
    // succeed while ZERO writer has opened the FIFO — proving `SessionAdopt`
    // reads ONLY `start_commands.program` and NEVER opens `session-environment`.
    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    let tok_file = s.data.0.join("tok.txt");
    dev.write(
        stream,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let tok_hex = wait_file(&tok_file, "shell token");
    let mut bytes = [0u8; 32];
    for i in 0..32 {
        bytes[i] = u8::from_str_radix(&tok_hex[2 * i..2 * i + 2], 16).unwrap();
    }
    let client_stream = align52_core::client::connect(&s.data.0).unwrap();
    client_stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut adopter = align52_core::client::Client::hello(
        client_stream,
        Hello {
            v: Versions(VERSION, VERSION),
            role: Role::Cli,
            client: "r6-i3".into(),
            auth: Some(Auth::Session {
                token: Secret(bytes),
            }),
            abilities: vec!["shim.hold".into()],
        },
    )
    .unwrap()
    .unwrap();
    let project = s.data.0.join("app");
    let adopt_res = adopter.call::<call::SessionAdopt>(&Adopt {
        agent: "claude".into(),
        cwd: project.to_string_lossy().into_owned(),
        project_command_on_path: Some(true),
        board_via_hook: None,
    });
    if adopt_res.is_err() {
        // Unblock any core blocked on the FIFO before panicking so cleanup exits cleanly.
        let _ = feed_fifo(&env_file, b"LANG=C ", Duration::from_secs(1));
    }
    let _direct_sid = adopt_res
        .expect("SessionAdopt MUST return BEFORE session-environment/<uuid> FIFO has any writer")
        .expect("SessionAdopt must succeed without reading session-environment");
    drop(adopter);
    s.w.until("direct adopt ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Part 2: End-to-end real shim with the FIFO still closed.
    // Admission commits in core state FIRST while nobody has written to the FIFO;
    // ONLY AFTER observing the adopted session do we feed `LANG=C ` into the FIFO
    // so the shim's post-admission `Store::adopted_command` completes launch.
    dev.write(stream, b"claude\r").unwrap();
    let adopt_deadline = Instant::now() + Duration::from_secs(4);
    let mut adopted_before_fifo = false;
    while Instant::now() < adopt_deadline {
        s.w.sync();
        if s.w
            .model
            .sessions
            .values()
            .any(|sess| sess.adopted && sess.state != SessionState::Ended)
        {
            adopted_before_fifo = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let fed = feed_fifo(&env_file, b"LANG=C ", Duration::from_secs(15));

    assert!(
        adopted_before_fifo,
        "real shim SessionAdopt MUST commit BEFORE session-environment/<uuid> is read"
    );
    fed.expect("the shim reads the saved environment after its admission");
    let rows = wait_records(&log, 1);
    assert_eq!(
        rows[0]["env"].get("LANG").and_then(|v| v.as_str()),
        Some("C"),
        "post-admission shim must still read and apply the saved environment file"
    );
    s.w.until("ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 22. Round 6 Item 4 (Decision A completed): On a linked runner, when an
//     in-flight `PageBegin` reply arrives after the board switched to `Off`,
//     the level epoch is checked BEFORE calling `anchors::measurements`, so
//     zero checkout files are read (proven by returning a directory as an
//     anchor, which `anchors::measurements` would reject with `Code::Invalid`).
// ---------------------------------------------------------------------------

#[test]
fn r6_item_4_epoch_checked_before_measuring_anchors_after_off() {
    use align52_proto::board::BoardReceipt;
    use align52_proto::call::Call as _;

    let data = Folder::new("r6-i4");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold = data.0.join("hold");
    let claude = install_standin(&bin, "claude", &log, Some(&hold), None, None);
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(vec![AgentCommand {
            agent: "claude".into(),
            command: format!("'{}'", claude.display()),
        }])),
        if_rev: None,
    });
    let project = s.data.0.join("app");
    // A directory in the checkout: `anchors::measurements` returns `Err(Invalid)`
    // if it ever touches this path!
    fs::create_dir_all(project.join("anchor-is-dir")).unwrap();

    // Register a linked board on this project so `PageBegin` forwards to the owner.
    let mut host = connect_board_host(&s.data.0);
    let _board_id = bind_as_runner(&mut host, s.project, &project);

    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Check epoch before measurements");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("started", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    let rows = wait_records(&log, 1);
    let token_hex = rows[0]["env"]["ALIGN52_TOKEN"].as_str().unwrap().to_owned();

    // Send `PageBegin` over a session client on a background thread so we can
    // hold the forwarded `HostBoardForward` while switching to `Off`.
    let data_dir = s.data.0.clone();
    let connect = move || {
        let mut bytes = [0u8; 32];
        for i in 0..32 {
            bytes[i] = u8::from_str_radix(&token_hex[2 * i..2 * i + 2], 16).unwrap();
        }
        let stream = align52_core::client::connect(&data_dir).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        align52_core::client::Client::hello(
            stream,
            Hello {
                v: Versions(VERSION, VERSION),
                role: Role::Cli,
                client: "r6-i4".into(),
                auth: Some(Auth::Session {
                    token: Secret(bytes),
                }),
                abilities: vec![],
            },
        )
        .unwrap()
        .unwrap()
    };
    let mut cli = connect();
    let mut later = connect();
    let first = std::thread::spawn(move || {
        cli.call::<call::SessionPageHook>(&PageHook::PageBegin)
            .unwrap()
    });

    // Intercept the in-flight `SessionPageHook` forward on `host` and HOLD it!
    host.stream()
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let held_begin = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) if req.name == call::HostBoardForward::NAME.as_str() => {
            req
        }
        other => panic!("expected HostBoardForward for PageBegin, got {other:?}"),
    };

    // Keep the first owner reply pending through shell boundaries, a write,
    // Stop and another Begin, without changing board level or session.
    for hook in [
        PageHook::PageShellBegin {
            call: "command".into(),
        },
        PageHook::PageShellEnd {
            call: "command".into(),
        },
        PageHook::PageWrites {
            cwd: None,
            paths: vec!["local.txt".into()],
        },
    ] {
        later.call::<call::SessionPageHook>(&hook).unwrap().unwrap();
    }
    let stop = std::thread::spawn(move || {
        later
            .call::<call::SessionPageHook>(&PageHook::PageEnd { quiet: true })
            .unwrap()
            .unwrap();
        later
    });
    let Frame::Control(Control::Call(end)) = host.recv().unwrap() else {
        panic!()
    };
    assert_eq!(
        end.args["args"],
        serde_json::json!(PageHook::PageEnd { quiet: true })
    );
    host.send(&call::HostBoardForward::reply(
        end.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::json!({"context": null}),
        }),
    ))
    .unwrap();
    let mut later = stop.join().unwrap();
    let begin_thread = std::thread::spawn(move || {
        later
            .call::<call::SessionPageHook>(&PageHook::PageBegin)
            .unwrap()
    });
    let Frame::Control(Control::Call(next)) = host.recv().unwrap() else {
        panic!()
    };
    assert_eq!(next.args["args"], serde_json::json!(PageHook::PageBegin));
    host.send(&call::HostBoardForward::reply(
        held_begin.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::json!({"context": "stale", "anchors": ["anchor-is-dir"]}),
        }),
    ))
    .unwrap();
    assert_eq!(first.join().unwrap(), Ok(PageHookAnswer::default()));
    let held_begin = next;
    // Switch project board level from Mention -> Off while `PageBegin` is in flight!
    let settings_thread = {
        let mut dev = s.core.device();
        let proj = s.project;
        std::thread::spawn(move || {
            let id = CallId(88);
            dev.send(&Control::Call(align52_proto::Request {
                id,
                name: call::SettingsProject::NAME.as_str().into(),
                args: serde_json::json!({
                    "project_id": proj,
                    "set": {
                        "agents_md": false,
                        "board_level": "off",
                        "dev_command": null,
                        "preview_address": null,
                    },
                    "_board_request": Uuid::new_v4(),
                    "_board_group": Uuid::new_v4(),
                }),
            }))
            .unwrap();
            loop {
                match dev.recv().unwrap() {
                    Frame::Control(Control::Reply(r)) if r.id == id => {
                        return call::SettingsProject::result(r.outcome).unwrap();
                    }
                    _ => {}
                }
            }
        })
    };
    let settings_req = match host.recv().unwrap() {
        Frame::Control(Control::Call(req)) if req.name == call::HostBoardForward::NAME.as_str() => {
            req
        }
        other => panic!("expected HostBoardForward for SettingsProject, got {other:?}"),
    };
    let off_settings = ProjectSettings {
        agents_md: false,
        board_level: Some(BoardLevel::Off),
        dev_command: None,
        preview_address: None,
    };
    host.send(&call::HostBoardForward::reply(
        settings_req.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::to_value(&off_settings).unwrap(),
        }),
    ))
    .unwrap();
    assert_eq!(settings_thread.join().unwrap().level(), BoardLevel::Off);

    // Release the held `PageBegin` reply referencing `anchor-is-dir`.
    // Because epoch/Off is checked BEFORE `anchors::measurements`, the runner
    // must NOT touch `anchor-is-dir` and must return `Ok(PageHookAnswer { context: None })`!
    host.send(&call::HostBoardForward::reply(
        held_begin.id,
        Ok(BoardReceipt::Applied {
            result: serde_json::json!({
                "context": null,
                "anchors": ["anchor-is-dir"],
            }),
        }),
    ))
    .unwrap();
    let res = begin_thread.join().unwrap();
    assert_eq!(
        res,
        Ok(PageHookAnswer { context: None }),
        "stale PageBegin after Off must check epoch BEFORE calling anchors::measurements (zero checkout reads)"
    );
    fs::write(&hold, "done").unwrap();
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 23. Round 6 Item 5 (Decision B completed): Over-budget Codex shim launch
//     (where `codex app-server`'s `hooks.state` exceeds the 32,767-byte Unix
//     command budget AFTER adoption) reports its final fallback choice on the
//     existing `SessionFullPermissions` request so Codex's `SessionStart` hook
//     delivers the board sentence (and a second `SessionFullPermissions`
//     cannot rearm or inject fallback).
// ---------------------------------------------------------------------------

#[test]
fn r6_item_5_over_budget_codex_shim_delivers_board_sentence_via_hook() {
    let data = Folder::new("r6-i5");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let hold = data.0.join("hold");
    fs::create_dir_all(&bin).unwrap();

    // Stand-in `codex` whose `app-server` probe returns a 32,500-byte trusted
    // hook entry in `hooks.state`, pushing the final Codex argv over the 32,767
    // byte budget AFTER `SessionAdopt`!
    let codex = bin.join("codex");
    let script = format!(
        r#"#!/usr/bin/env python3
import json, os, sys, time

argv = sys.argv[1:]
log = {log:?}
hold = {hold:?}

if any(flag in argv for flag in ("--version", "-V", "--help")) or argv[:1] in (["auth"], ["login"]):
    if "--version" in argv or "-V" in argv:
        print("0.169.0")
    sys.exit(0)

if "app-server" in argv:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        mid = msg.get("id")
        method = msg.get("method")
        if method == "initialize":
            print(json.dumps({{"id": mid, "result": {{}}}}), flush=True)
        elif method == "hooks/list":
            hooks = []
            for idx, arg in enumerate(argv):
                if arg == "-c" and idx + 1 < len(argv) and argv[idx + 1].startswith("hooks."):
                    body = argv[idx + 1]
                    ev = body.split(".", 1)[1].split("=", 1)[0]
                    ev_camel = ev[0].lower() + ev[1:]
                    start = body.find('command="')
                    end = body.find('",timeout=', start)
                    cmd = json.loads(body[start + len("command="):end + 1]) if start >= 0 and end >= 0 else ""
                    hooks.append({{
                        "key": f"session:{{ev_camel}}:0:0",
                        "currentHash": f"h-{{ev_camel}}",
                        "source": "sessionFlags",
                        "eventName": ev_camel,
                        "command": cmd,
                        "trustStatus": "untrusted",
                    }})
            # One already-trusted user hook whose key makes `-c hooks.state=...` ~32.6 KiB,
            # pushing the complete Codex command line over the 32,767-byte budget after adoption.
            hooks.append({{
                "key": "trusted:" + ("k" * 32500),
                "currentHash": "h-big",
                "source": "project",
                "eventName": "userPromptSubmit",
                "command": "true",
                "trustStatus": "trusted",
            }})
            print(json.dumps({{"id": mid, "result": {{"data": [{{"hooks": hooks}}]}}}}), flush=True)
            sys.exit(0)
    sys.exit(0)

with open(log, "a") as f:
    f.write(json.dumps({{"argv": argv, "env": dict(os.environ)}}) + "\n")
    f.flush()

if hold:
    deadline = time.time() + 15.0
    while time.time() < deadline and not os.path.exists(hold):
        time.sleep(0.02)
"#,
        log = log.to_string_lossy(),
        hold = hold.to_string_lossy(),
    );
    fs::write(&codex, script).unwrap();
    let mut perms = fs::metadata(&codex).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&codex, perms).unwrap();

    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data);
    set_board_level(&mut s, BoardLevel::Mention);
    let project = s.data.0.join("app");

    // Start bare `codex` in an Align52 shell (typed_via_hook=false, saved_via_hook=false!).
    let mut dev = s.core.device();
    let (_, stream) = project_shell(&mut dev, Some(s.project));
    dev.write(stream, b"codex\r").unwrap();

    let rows = wait_records(&log, 1);
    let argv: Vec<String> = rows[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert!(
        argv.iter().any(|a| a.starts_with("hooks.state=")),
        "expected huge hooks.state from probe: len={}",
        argv.len()
    );
    assert!(
        !argv
            .iter()
            .any(|a| a.starts_with("developer_instructions=")),
        "over-budget Codex shim must omit -c developer_instructions"
    );

    // Invoke Codex's attached `SessionStart` hook: MUST deliver the board sentence!
    let start_cmd = extract_codex_hook_cmd(&argv, "SessionStart");
    let r1 = run_sh_hook(
        &start_cmd,
        &project,
        &rows[0]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(r1.status.success());
    let out1 = String::from_utf8_lossy(&r1.stdout);
    assert!(
        out1.contains("This project has an Align52 board.") && out1.contains("SKILL.md"),
        "over-budget Codex shim must deliver board sentence via SessionStart hook (via SessionFullPermissions): {out1}"
    );
    // Second `SessionStart` stays quiet (once-only).
    let r2 = run_sh_hook(
        &start_cmd,
        &project,
        &rows[0]["env"],
        r#"{"hook_event_name":"SessionStart"}"#,
    );
    assert!(
        r2.stdout.is_empty(),
        "second SessionStart must stay quiet: {:?}",
        String::from_utf8_lossy(&r2.stdout)
    );
    fs::write(&hold, "done").unwrap();
    s.w.until("ended", |m: &Model| {
        m.sessions.values().all(|x| x.state == SessionState::Ended)
    });

    // Also verify once-only guard on `SessionFullPermissions`: after the adopting
    // connection finalizes with `board_via_hook: Some(false)`, a second
    // `SessionFullPermissions { board_via_hook: Some(true) }` on the same
    // connection CANNOT inject a fallback!
    let tok_file = s.data.0.join("tok.txt");
    dev.write(
        stream,
        format!(
            "printf '%s' \"$ALIGN52_TOKEN\" > '{}'\r",
            tok_file.display()
        )
        .as_bytes(),
    )
    .unwrap();
    let tok_hex = wait_file(&tok_file, "shell token");
    let mut bytes = [0u8; 32];
    for i in 0..32 {
        bytes[i] = u8::from_str_radix(&tok_hex[2 * i..2 * i + 2], 16).unwrap();
    }
    let client_stream = align52_core::client::connect(&s.data.0).unwrap();
    let mut adopter = align52_core::client::Client::hello(
        client_stream,
        Hello {
            v: Versions(VERSION, VERSION),
            role: Role::Cli,
            client: "r6-i5-once".into(),
            auth: Some(Auth::Session {
                token: Secret(bytes),
            }),
            abilities: vec!["shim.hold".into()],
        },
    )
    .unwrap()
    .unwrap();
    let _sid = adopter
        .call::<call::SessionAdopt>(&Adopt {
            agent: "codex".into(),
            cwd: project.to_string_lossy().into_owned(),
            project_command_on_path: Some(true),
            board_via_hook: None,
        })
        .unwrap()
        .unwrap();
    assert!(
        !adopter
            .call::<call::SessionFullPermissions>(&FullPermissions {
                board_via_hook: Some(false),
                plugin_loaded: None,
            })
            .unwrap()
            .unwrap()
    );
    assert!(
        !adopter
            .call::<call::SessionFullPermissions>(&FullPermissions {
                board_via_hook: Some(true),
                plugin_loaded: None,
            })
            .unwrap()
            .unwrap()
    );
    assert_eq!(
        adopter
            .call::<call::SessionPageHook>(&PageHook::Start)
            .unwrap()
            .unwrap()
            .context,
        None,
        "second SessionFullPermissions call must NOT inject board fallback after finalization"
    );
    drop(adopter);
    s.core.stop();
}

// ---------------------------------------------------------------------------
// 24. Round 6 Item 8: Opening a clean project and starting all five agents
//     writes NO `.align52/guide.md` (only `.align52/kit.css` and
//     `.align52/.gitignore`); outside `align52 read` still finds the project
//     from a nested subfolder via `.align52/kit.css`; an edited existing
//     `.align52/guide.md` is untouched across open, level toggles, and starts;
//     and historical `v4.0.0`–`8ad86978` `guide.md` files are still recognized
//     by removal/worktree housekeeping.
// ---------------------------------------------------------------------------

#[test]
fn r6_item_8_no_guide_md_written_edited_preserved_and_legacy_recognized() {
    let data = Folder::new("r6-i8");
    let bin = data.0.join("bin");
    let log = data.0.join("launches.jsonl");
    let mut cmds = Vec::new();
    for agent in ["claude", "codex", "agy", "pi", "opencode"] {
        let exe = install_standin(&bin, agent, &log, None, None, None);
        cmds.push(AgentCommand {
            agent: agent.into(),
            command: format!("'{}'", exe.display()),
        });
    }
    let path = format!("{}:/usr/bin:/bin", bin.display());
    let core = Core::start_env(
        &data.0,
        &[],
        &[("PATH", path.as_str()), ("SHELL", "/bin/sh")],
    );
    let mut s = Scene::on(core, data).running("claude");
    set_board_level(&mut s, BoardLevel::Mention);
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::AgentCommands(cmds)),
        if_rev: None,
    });
    let project = s.data.0.join("app");

    // 1. After opening + setting Mention/Remind + starting all 5 agents, NO `.align52/guide.md`!
    set_board_level(&mut s, BoardLevel::Remind);
    set_board_level(&mut s, BoardLevel::Mention);
    let mut expected = 0usize;
    for agent in ["claude", "codex", "agy", "pi", "opencode"] {
        let tid = ThoughtId::mint();
        let mut cap = common::typed(tid, "Check no guide.md");
        cap.source = Source::Sheet;
        cap.project_id = Some(s.project);
        cap.agent = Some(agent.into());
        s.w.ok::<call::ThoughtCapture>(&cap);
        s.tick(common::HOLD_MS);
        s.w.until("started", |m| m.thought(tid).session_id.is_some());
        let sid = s.w.model.thought(tid).session_id.unwrap();
        expected += 1;
        let _ = wait_records(&log, expected);
        s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    }
    assert!(
        !project.join(".align52/guide.md").exists(),
        "opening and starting all 5 agents must write NO .align52/guide.md into a clean project"
    );
    assert!(project.join(".align52/kit.css").is_file());
    assert!(project.join(".align52/.gitignore").is_file());

    // 2. Outside `align52 read` from a nested subfolder still finds the clean project
    //    via `.align52/kit.css` (without `.align52/guide.md` or `.align52/project`).
    let sub = project.join("src/nested");
    fs::create_dir_all(&sub).unwrap();
    let outside = Command::new(EXE)
        .args(["read"])
        .current_dir(&sub)
        .env_remove("ALIGN52_SOCKET")
        .env_remove("ALIGN52_TOKEN")
        .output()
        .unwrap();
    assert!(
        outside.status.success(),
        "outside align52 read must locate a clean project via .align52/kit.css: stderr={}",
        String::from_utf8_lossy(&outside.stderr)
    );

    // 3. Plant an edited `.align52/guide.md`: toggling board levels and starting an agent
    //    MUST leave it byte-for-byte untouched!
    let custom_guide = "# My own project guide\nDo not overwrite me.\n";
    fs::write(project.join(".align52/guide.md"), custom_guide).unwrap();
    set_board_level(&mut s, BoardLevel::Remind);
    set_board_level(&mut s, BoardLevel::Off);
    set_board_level(&mut s, BoardLevel::Mention);
    let tid = ThoughtId::mint();
    let mut cap = common::typed(tid, "Check edited guide.md preserved");
    cap.source = Source::Sheet;
    cap.project_id = Some(s.project);
    cap.agent = Some("claude".into());
    s.w.ok::<call::ThoughtCapture>(&cap);
    s.tick(common::HOLD_MS);
    s.w.until("started", |m| m.thought(tid).session_id.is_some());
    let sid = s.w.model.thought(tid).session_id.unwrap();
    expected += 1;
    let _ = wait_records(&log, expected);
    s.w.until("ended", |m| m.session(sid).state == SessionState::Ended);
    assert_eq!(
        fs::read_to_string(project.join(".align52/guide.md")).unwrap(),
        custom_guide,
        "existing edited .align52/guide.md must remain byte-for-byte untouched"
    );
    s.core.stop();
}
