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
fn sandbox_agents_are_checked_before_any_sandbox_work() {
    let dir = common::Folder::new("unsupported-agent");
    let manager = Manager::new(dir.0.join("data"), env!("CARGO_BIN_EXE_align52").into()).unwrap();
    for (id, name) in [("agy", "Antigravity"), ("pi", "Pi"), ("other", "other")] {
        let why = manager
            .create(CreateRequest {
                project_id: ProjectId::mint(),
                project_name: "test".into(),
                repo: dir.0.join("absent"),
                image: "debian:bookworm".into(),
                network: SandboxNetwork::None,
                runtime: None,
                agent: Some(id.into()),
                artifacts_dir: None,
                expected_build: String::new(),
                proxy_options: ProxyStartOptions::default(),
            })
            .unwrap_err();
        if id == "agy" {
            assert_eq!(why, "The project folder is no longer available.");
        } else {
            assert_eq!(why, format!("{name} cannot run in a sandbox."));
        }
    }
    assert!(manager.running_records().is_empty());
}

/// Made-up `docker` and `podman` in `home`, which write down each time they are started and answer
/// unless a file says they are stopped. No real runtime is ever asked.
fn made_up_runtimes(home: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let bin = home.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    for name in ["docker", "podman"] {
        let path = bin.join(name);
        fs::write(
            &path,
            format!(
                r#"#!/bin/sh
echo "{name} $*" >> "$HOME/asked"
if [ -e "$HOME/{name}-stopped" ]; then echo "Cannot connect to the {name} daemon" >&2; exit 1; fi
case "$1 $2" in
  "version --format") echo 29.1.0 ;;
  "info --format") echo 8 ;;
  "volume ls") cat "$HOME/{name}-volumes" ;;
esac
"#
            ),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
}

/// What one New tab on this computer asks the runtime: whether it answers, and then which agents
/// keep a sign-in. Each is one process, however many agents there are; a stopped runtime is told
/// from a missing one, and says nothing about the sign-ins. The PATH is the short one of an app
/// opened from the Dock, which does not hold the runtime.
#[test]
fn a_new_tab_asks_the_runtime_in_two_processes_and_a_stopped_one_is_not_a_missing_sign_in() {
    const CHILD: &str = "A52RT_RUNTIME_SAID";
    if let Some(home) = std::env::var_os(CHILD).map(PathBuf::from) {
        let manager = Manager::new(home.join("data"), "/nowhere/align52".into()).unwrap();
        let asked = || {
            let all = fs::read_to_string(home.join("asked")).unwrap_or_default();
            let _ = fs::remove_file(home.join("asked"));
            all.lines().map(str::to_owned).collect::<Vec<_>>()
        };
        let said = || serde_json::to_value(container::runtime_said()).unwrap();
        let kept = |runtime| {
            manager
                .kept_signins(runtime)
                .map(|all| all.iter().map(|k| k.agent).collect::<Vec<_>>())
        };
        let docker = Some(Runtime::Docker);
        // Another app's place, and one whose name only begins like Claude Code's, are not ours.
        fs::write(
            home.join("docker-volumes"),
            "a52rt-sb-signin-claude\na52rt-sb-signin-codex-old\nother-signin-agy\n",
        )
        .unwrap();
        fs::write(home.join("podman-volumes"), "a52rt-sb-signin-agy\n").unwrap();

        assert_eq!(said(), json!({"runtime":"docker","running":true}));
        assert_eq!(kept(docker), Some(vec!["claude"]));
        assert_eq!(
            asked(),
            [
                "docker version --format {{.Server.Version}}",
                "docker volume ls --filter label=com.align52.sandbox.role=signin --format {{.Name}}"
            ],
            "one New tab starts two processes"
        );
        // Settings asks every runtime there is.
        assert_eq!(kept(None), Some(vec!["claude", "agy"]));
        assert_eq!(asked().len(), 2);

        // Installed and stopped: one process says so, and no sign-in is said to be missing.
        fs::write(home.join("docker-stopped"), "").unwrap();
        assert_eq!(said(), json!({"runtime":"docker","running":false}));
        assert_eq!(asked().len(), 1);
        assert_eq!(kept(docker), None);
        assert_eq!(kept(None), Some(vec!["agy"]), "the other one still answers");
        fs::write(home.join("podman-stopped"), "").unwrap();
        assert_eq!(kept(None), None);

        // It runs again: an answer without any place is an answer.
        fs::remove_file(home.join("docker-stopped")).unwrap();
        fs::write(home.join("docker-volumes"), "").unwrap();
        assert_eq!(said(), json!({"runtime":"docker","running":true}));
        assert_eq!(kept(docker), Some(vec![]));
        return;
    }
    let area = common::Folder::new("runtime-said");
    made_up_runtimes(&area.0);
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_new_tab_asks_the_runtime_in_two_processes_and_a_stopped_one_is_not_a_missing_sign_in",
            "--nocapture",
        ])
        .env(CHILD, &area.0)
        .env("HOME", &area.0)
        .env("PATH", "/usr/bin:/bin")
        .env("A52RT_SANDBOX_PREFIX", "a52rt-sb-")
        .status()
        .unwrap();
    assert!(status.success());
}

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

    // Invalid remembered image refused without modifying the project.
    for patch in [
        json!({ "sandbox_images": ["debian:bookworm", "--privileged"] }),
        json!({ "sandbox_images": ["  "] }),
    ] {
        let Outcome::Err(err) = dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": patch
            }),
        ) else {
            panic!("expected invalid sandbox patch to be rejected");
        };
        assert_eq!(err.code, Code::Invalid);
    }

    // Valid remembered images and network saved and reflected in project records.
    assert!(matches!(
        dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": {
                    "sandbox_images": ["  ghcr.io/tidepool/web:2  ", "ghcr.io/tidepool/api:1", "ghcr.io/tidepool/web:2"],
                    "sandbox_network": "none"
                }
            }),
        ),
        Outcome::Ok(_)
    ));
    dev.until("sandbox settings saved", |r| {
        r.projects.get(&pid).is_some_and(|p| {
            p.sandbox_images == vec!["ghcr.io/tidepool/web:2", "ghcr.io/tidepool/api:1"]
                && p.sandbox_network == Some(SandboxNetwork::None)
                && p.sandbox_image() == "ghcr.io/tidepool/web:2"
        })
    });

    // At most 8 remembered images are kept, oldest unused first out.
    let nine: Vec<String> = (1..=8)
        .map(|i| format!("ghcr.io/tidepool/img:{i}"))
        .chain(std::iter::once("ghcr.io/tidepool/api:1".to_owned()))
        .collect();
    assert!(matches!(
        dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": { "sandbox_images": nine }
            }),
        ),
        Outcome::Ok(_)
    ));
    dev.until("eight most recent images kept", |r| {
        r.projects
            .get(&pid)
            .is_some_and(|p| p.sandbox_images == nine[..8] && p.sandbox_image() == nine[0])
    });

    assert!(matches!(
        dev.raw(
            "put",
            json!({
                "c": "projects",
                "id": pid,
                "patch": { "sandbox_images": [], "sandbox_network": "providers" }
            }),
        ),
        Outcome::Ok(_)
    ));
    dev.until("remembered images cleared", |r| {
        r.projects.get(&pid).is_some_and(|p| {
            p.sandbox_images.is_empty()
                && p.sandbox_network == Some(SandboxNetwork::Providers)
                && p.sandbox_image() == "debian:bookworm"
        })
    });
}

fn cli_in_session(data: &Path, token: &Secret, cwd: &Path, args: &[&str]) -> std::process::Output {
    let hex = serde_json::to_value(token)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned();
    let mut cmd = Command::new(common::EXE);
    cmd.args(args).current_dir(cwd);
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("ALIGN52_") {
            cmd.env_remove(k);
        }
    }
    cmd.env(align52_core::roles::SOCKET, data.join("core.sock"))
        .env(align52_core::roles::TOKEN, hex)
        .output()
        .unwrap()
}

fn session_token_for_project(
    dev: &mut common::Watch,
    now_ms: &mut u64,
    project_id: ProjectId,
    prompt: &str,
) -> Secret {
    use align52_proto::{FixtureClock, FixtureLog, FixtureScript, Place, Route, ThoughtId, call};
    let thought = ThoughtId::mint();
    let mut capture = common::typed(thought, prompt);
    capture.project_id = Some(project_id);
    capture.agent = Some("fixture".into());
    let route = Route::Clear {
        to: Place::Project(project_id),
        brief: prompt.into(),
        said: None,
    };
    let script = FixtureScript {
        route: route.clone(),
        refuse: None,
        unrecordable: false,
        pause: false,
        agent: None,
        record_as: None,
    };
    dev.ok::<call::FixtureClock>(&FixtureClock {
        now: common::time(*now_ms),
    });
    dev.ok::<call::FixtureScript>(&script);
    dev.ok::<call::ThoughtCapture>(&capture);
    *now_ms += common::HOLD_MS;
    dev.ok::<call::FixtureClock>(&FixtureClock {
        now: common::time(*now_ms),
    });
    dev.until("session started", |m| {
        m.thoughts
            .get(&thought)
            .and_then(|t| t.session_id)
            .is_some()
    });
    let session = dev.model.thought(thought).session_id.unwrap();
    let log: FixtureLog = dev.ok::<call::FixtureScript>(&script);
    log.launched
        .iter()
        .find(|l| l.session == session)
        .expect("launched session token")
        .token
        .clone()
}

struct SandboxSeed<'a> {
    short: &'a str,
    project_id: ProjectId,
    project_name: &'a str,
    name: &'a str,
    image: &'a str,
    state: &'a str,
    created: u64,
}

fn make_sandbox_worktree(data: &Path, repo: &Path, seed: SandboxSeed<'_>) -> (PathBuf, Value) {
    let base = git(repo, &["rev-parse", "HEAD"]);
    let branch = format!("align52/{}", seed.short);
    let worktrees = data.join("worktrees");
    fs::create_dir_all(&worktrees).unwrap();
    let worktree = worktrees.join(seed.short);
    git(
        repo,
        &[
            "worktree",
            "add",
            "-b",
            &branch,
            worktree.to_str().unwrap(),
            "HEAD",
        ],
    );
    let canonical_repo = fs::canonicalize(repo).unwrap();
    let canonical_wt = fs::canonicalize(&worktree).unwrap();
    let record = json!({
        "id": Uuid::new_v4(),
        "name": seed.name,
        "project_id": seed.project_id,
        "project_name": seed.project_name,
        "repo": canonical_repo,
        "workdir": {
            "path": canonical_wt,
            "branch": branch,
            "destination": "main",
            "base": base,
            "left_out": false,
            "changes": "pending",
            "files": 3,
            "insertions": 5,
            "deletions": 1
        },
        "image": seed.image,
        "runtime": "docker",
        "network": "providers",
        "container": format!("a52rt-{}", seed.short),
        "checks_each_address": true,
        "proxy_container": null,
        "internal_network": null,
        "agent": "claude",
        "state": seed.state,
        "created": seed.created
    });
    (canonical_wt, record)
}

#[test]
fn sandbox_diff_cli_lists_reads_scopes_by_project_refuses_running_and_changes_nothing() {
    use std::os::unix::fs::PermissionsExt;

    let area = common::Folder::new("sb-cli-diff");
    let data = area.0.join("data");
    fs::create_dir_all(&data).unwrap();
    let repo_a = area.0.join("tidepool");
    let repo_b = area.0.join("scratch");
    let repo_c = area.0.join("empty");
    init_git_repo(&repo_a);
    init_git_repo(&repo_b);
    init_git_repo(&repo_c);

    let core = common::Core::start(&data);
    let mut dev = common::Watch::new(core.device());
    let pid_a = ProjectId::mint();
    let pid_b = ProjectId::mint();
    let pid_c = ProjectId::mint();
    for (pid, repo) in [(pid_a, &repo_a), (pid_b, &repo_b), (pid_c, &repo_c)] {
        assert!(matches!(
            dev.raw("project.add", json!({ "id": pid, "folder": repo })),
            Outcome::Ok(_)
        ));
    }

    let mut now_ms = 1_700_000_000_000u64;
    let token_a = session_token_for_project(&mut dev, &mut now_ms, pid_a, "review tidepool");
    let token_b = session_token_for_project(&mut dev, &mut now_ms, pid_b, "review scratch");
    let token_c = session_token_for_project(&mut dev, &mut now_ms, pid_c, "review empty");

    // Ended sandbox in Tidepool (project A) with modified, added, executable, and binary files.
    let (wt_a, rec_a) = make_sandbox_worktree(
        &data,
        &repo_a,
        SandboxSeed {
            short: "a31c52000001",
            project_id: pid_a,
            project_name: "tidepool",
            name: "sandbox-a31c52",
            image: "node:22-bookworm",
            state: "awaiting_settle",
            created: 200,
        },
    );
    fs::write(wt_a.join("hello.txt"), "fixed line\n").unwrap();
    fs::create_dir_all(wt_a.join("src")).unwrap();
    fs::write(wt_a.join("src/laps.ts"), "export const laps = 0;\n").unwrap();
    let script = wt_a.join("run.sh");
    fs::write(&script, "#!/bin/sh\necho ok\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(wt_a.join("logo.bin"), [0u8, 1, 2, 3, 255]).unwrap();

    // Still-running sandbox in Tidepool (project A).
    let (wt_run, rec_run) = make_sandbox_worktree(
        &data,
        &repo_a,
        SandboxSeed {
            short: "b12345000002",
            project_id: pid_a,
            project_name: "tidepool",
            name: "sandbox-b12345",
            image: "debian:bookworm",
            state: "running",
            created: 300,
        },
    );
    fs::write(wt_run.join("hello.txt"), "still running\n").unwrap();

    // Ended sandbox in Scratch (project B) with a secret that project A must never see.
    let (wt_b, rec_b) = make_sandbox_worktree(
        &data,
        &repo_b,
        SandboxSeed {
            short: "c99999000003",
            project_id: pid_b,
            project_name: "scratch",
            name: "sandbox-c99999",
            image: "rust:bookworm",
            state: "awaiting_settle",
            created: 400,
        },
    );
    fs::write(wt_b.join("secret.txt"), "TOP_SECRET_FROM_PROJECT_B\n").unwrap();

    let id_a: Uuid = serde_json::from_value(rec_a["id"].clone()).unwrap();
    let state_path = data.join("sandboxes.json");
    let state_bytes = json!({ "v": 1, "sandboxes": [rec_a, rec_run, rec_b] }).to_string();
    fs::write(&state_path, &state_bytes).unwrap();
    let head_a_before = git(&repo_a, &["rev-parse", "HEAD"]);
    let head_b_before = git(&repo_b, &["rev-parse", "HEAD"]);
    let status_a_before = git(&repo_a, &["status", "--porcelain"]);
    let status_wt_before = git(&wt_a, &["status", "--porcelain"]);

    // 1. Listing in project A shows only project A's ended sandboxes with name, image and counts.
    let list_a = cli_in_session(&data, &token_a, &repo_a, &["sandbox", "diff"]);
    assert!(
        list_a.status.success(),
        "{}",
        String::from_utf8_lossy(&list_a.stderr)
    );
    let list_a_out = String::from_utf8(list_a.stdout).unwrap();
    assert_eq!(
        list_a_out.trim(),
        "sandbox-a31c52\tnode:22-bookworm\t3 files +5 -1"
    );
    assert!(!list_a_out.contains("sandbox-b12345"));
    assert!(!list_a_out.contains("sandbox-c99999"));

    // 2. Listing in project C (no sandboxes) prints a clean empty message.
    let list_c = cli_in_session(&data, &token_c, &repo_c, &["sandbox", "diff"]);
    assert!(list_c.status.success());
    assert_eq!(
        String::from_utf8(list_c.stdout).unwrap().trim(),
        "No sandboxes waiting for review."
    );

    // 3. Reading project A's ended sandbox prints changed files first (status + counts), notices, then unified diff.
    let diff_a = cli_in_session(
        &data,
        &token_a,
        &repo_a,
        &["sandbox", "diff", "sandbox-a31c52"],
    );
    assert!(
        diff_a.status.success(),
        "{}",
        String::from_utf8_lossy(&diff_a.stderr)
    );
    let diff_a_out = String::from_utf8(diff_a.stdout).unwrap();
    let (head_part, patch_part) = diff_a_out
        .split_once("\n\n")
        .expect("files header followed by blank line and unified diff");
    assert!(head_part.contains("M\thello.txt\t+1 -1"), "{head_part}");
    assert!(head_part.contains("A\tsrc/laps.ts\t+1 -0"), "{head_part}");
    assert!(head_part.contains("A\trun.sh\t+2 -0"), "{head_part}");
    assert!(head_part.contains("A\tlogo.bin\tbinary"), "{head_part}");
    assert!(
        head_part.contains("Notice: Made executable: run.sh"),
        "{head_part}"
    );
    assert!(patch_part.contains("diff --git a/hello.txt b/hello.txt"));
    assert!(patch_part.contains("-initial line"));
    assert!(patch_part.contains("+fixed line"));
    assert!(patch_part.contains("+export const laps = 0;"));
    // Verify it matches the review tab's own Manager::diff() output verbatim.
    let manager = Manager::new(data.clone(), PathBuf::from(common::EXE)).unwrap();
    let review_diff = manager.diff(id_a, None).unwrap();
    assert_eq!(patch_part, review_diff.diff);

    // 4. Cross-project isolation: project A cannot read project B's sandbox (even when cwd is repo_b),
    //    and gets the exact same "missing" answer as for a nonexistent name.
    for cwd in [&repo_a, &repo_b] {
        let other = cli_in_session(&data, &token_a, cwd, &["sandbox", "diff", "sandbox-c99999"]);
        assert_eq!(other.status.code(), Some(1));
        assert!(other.stdout.is_empty());
        assert_eq!(
            String::from_utf8_lossy(&other.stderr),
            "align52: No sandbox named sandbox-c99999.\n"
        );
    }
    let missing = cli_in_session(
        &data,
        &token_a,
        &repo_a,
        &["sandbox", "diff", "sandbox-000000"],
    );
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&missing.stderr),
        "align52: No sandbox named sandbox-000000.\n"
    );
    // Project B cannot tell that project A's running sandbox even exists.
    let other_running = cli_in_session(
        &data,
        &token_b,
        &repo_b,
        &["sandbox", "diff", "sandbox-b12345"],
    );
    assert_eq!(other_running.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&other_running.stderr),
        "align52: No sandbox named sandbox-b12345.\n"
    );

    // 5. Running sandbox in the caller's own project answers with the core's exact sentence.
    let running = cli_in_session(
        &data,
        &token_a,
        &repo_a,
        &["sandbox", "diff", "sandbox-b12345"],
    );
    assert_eq!(running.status.code(), Some(1));
    assert!(running.stdout.is_empty());
    assert_eq!(
        String::from_utf8_lossy(&running.stderr),
        "align52: End the sandbox before reviewing its changes.\n"
    );

    // 6. Reading changes nothing, and keep/discard are refused.
    for bad in [
        &["sandbox", "keep", "sandbox-a31c52"][..],
        &["sandbox", "discard", "sandbox-a31c52"][..],
        &["sandbox", "diff", "--keep", "sandbox-a31c52"][..],
    ] {
        let out = cli_in_session(&data, &token_a, &repo_a, bad);
        assert_eq!(out.status.code(), Some(align52_core::roles::USAGE.into()));
    }
    assert_eq!(fs::read_to_string(&state_path).unwrap(), state_bytes);
    assert_eq!(git(&repo_a, &["rev-parse", "HEAD"]), head_a_before);
    assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]), head_b_before);
    assert_eq!(git(&repo_a, &["status", "--porcelain"]), status_a_before);
    assert_eq!(git(&wt_a, &["status", "--porcelain"]), status_wt_before);
    assert!(wt_a.join("src/laps.ts").is_file());

    drop(dev);
    core.stop();
}

#[test]
fn sandbox_diff_cli_refuses_inside_a_sandbox_and_on_another_environment() {
    let token = Secret([9; 32]);
    let hex = serde_json::to_value(&token)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned();

    // Core running inside a sandbox container (`ALIGN52_SANDBOX=1` + remote service).
    let sb_dir = common::Folder::new("sb-cli-inside");
    let sb_core = common::Core::start_env(
        &sb_dir.0,
        &["--fixture-token", &hex],
        &[("ALIGN52_SANDBOX", "1"), ("ALIGN52_REMOTE_SERVICE", "1")],
    );
    for args in [
        &["sandbox", "diff"][..],
        &["sandbox", "diff", "sandbox-a31c52"][..],
    ] {
        let out = cli_in_session(&sb_dir.0, &token, &sb_dir.0, args);
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
        assert_eq!(
            String::from_utf8_lossy(&out.stderr),
            "align52: Sandbox diffs are read from outside a sandbox.\n"
        );
    }
    sb_core.stop();

    // Core running on another environment (SSH/WSL, `ALIGN52_REMOTE_SERVICE=1` without `ALIGN52_SANDBOX`).
    let env_dir = common::Folder::new("sb-cli-env");
    let env_core = common::Core::start_env(
        &env_dir.0,
        &["--fixture-token", &hex],
        &[("ALIGN52_REMOTE_SERVICE", "1")],
    );
    for args in [
        &["sandbox", "diff"][..],
        &["sandbox", "diff", "sandbox-a31c52"][..],
    ] {
        let out = cli_in_session(&env_dir.0, &token, &env_dir.0, args);
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
        assert_eq!(
            String::from_utf8_lossy(&out.stderr),
            "align52: Sandbox diffs are read from a session on the computer Align52 runs on, not from an environment.\n"
        );
    }
    env_core.stop();
}

#[test]
fn sandbox_diff_cli_cuts_large_diffs_at_the_review_limit_and_reports_total_size() {
    let area = common::Folder::new("sb-cli-cut");
    let data = area.0.join("data");
    fs::create_dir_all(&data).unwrap();
    let repo = area.0.join("big");
    init_git_repo(&repo);

    let core = common::Core::start(&data);
    let mut dev = common::Watch::new(core.device());
    let pid = ProjectId::mint();
    assert!(matches!(
        dev.raw("project.add", json!({ "id": pid, "folder": repo })),
        Outcome::Ok(_)
    ));
    let mut now_ms = 1_700_000_000_000u64;
    let token = session_token_for_project(&mut dev, &mut now_ms, pid, "review large diff");

    let (wt, rec) = make_sandbox_worktree(
        &data,
        &repo,
        SandboxSeed {
            short: "d44444000004",
            project_id: pid,
            project_name: "big",
            name: "sandbox-d44444",
            image: "node:22-bookworm",
            state: "awaiting_settle",
            created: 500,
        },
    );
    // Write ~4.6 MiB of text so the unified diff exceeds MAX_DIFF (4 MiB).
    let line = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde\n";
    let payload = line.repeat(75_000);
    fs::write(wt.join("large.txt"), &payload).unwrap();
    let id: Uuid = serde_json::from_value(rec["id"].clone()).unwrap();
    fs::write(
        data.join("sandboxes.json"),
        json!({ "v": 1, "sandboxes": [rec] }).to_string(),
    )
    .unwrap();

    let manager = Manager::new(data.clone(), PathBuf::from(common::EXE)).unwrap();
    let review = manager.diff(id, None).unwrap();
    assert!(review.cut, "expected review diff to be cut at MAX_DIFF");
    assert_eq!(review.diff.len(), align52_proto::MAX_DIFF);
    assert!(review.size > align52_proto::MAX_DIFF as u64);

    let out = cli_in_session(&data, &token, &repo, &["sandbox", "diff", "sandbox-d44444"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).unwrap();
    let (header, rest) = stdout.split_once("\n\n").unwrap();
    assert_eq!(header, "A\tlarge.txt\t+75000 -0");
    let last_line = rest.lines().last().unwrap();
    assert!(
        last_line.contains("Diff cut at 4.0 MiB (4194304 bytes)"),
        "{last_line}"
    );
    assert!(
        last_line.contains(&format!("({} bytes).", review.size)),
        "{last_line}"
    );
    // The diff prefix before the cut notice matches the review tab's truncated diff.
    let body = rest
        .strip_suffix(&format!("{last_line}\n"))
        .unwrap()
        .strip_suffix('\n')
        .unwrap_or_else(|| rest.strip_suffix(&format!("{last_line}\n")).unwrap());
    assert!(review.diff.starts_with(body) || body == review.diff);

    drop(dev);
    core.stop();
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
            let ended = manager.end(rec.id).unwrap().unwrap();
            if file == "providers.txt" {
                assert!(
                    ended
                        .refused_hosts
                        .iter()
                        .any(|name| name == "example.com:443")
                );
            }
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

        assert!(
            sb_prov
                .summary()
                .refused_hosts
                .iter()
                .any(|name| name == "example.com:443")
        );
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
        assert!(calls.lines().any(|line| line == "rm -f -v -- a52rt-first"));
        assert!(
            calls
                .lines()
                .any(|line| line == "rm -f -v -- a52rt-second-proxy")
        );
        assert!(
            calls
                .lines()
                .any(|line| line == format!("watch {}", survivor.id))
        );
        return;
    }
    let area = common::Folder::new("sweep");
    // A runtime is looked for in the home before anywhere else, so no real one is ever asked.
    fs::create_dir_all(area.0.join(".local/bin")).unwrap();
    let script = |name, source| {
        let path = area.0.join(name);
        fs::write(&path, source).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    };
    script(
        ".local/bin/docker",
        r#"#!/bin/sh
echo "$*" >> "$A52RT_SWEEP_FIXTURE/calls"
case "$1" in
  inspect) [ "$3" != '{{.State.Running}}' ] || echo true ;;
  rm) if [ "$5" = a52rt-first-proxy ] && mkdir "$A52RT_SWEEP_FIXTURE/once" 2>/dev/null; then exit 1; fi ;;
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
        .env("HOME", &area.0)
        .env("PATH", "/usr/bin:/bin")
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
    let data = common::Folder::new("sandbox-agent-env");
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
