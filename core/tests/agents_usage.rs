//! “Home”: the normal hooks and device calls, on a real socket in a temporary home.
mod common;

use align52_proto::{
    Empty, Known, LimitKind, LimitState, PlanUsage, ReadUsage, Secret, UsageView, call,
};
use common::{EXE, Scene, clear};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    process::{Command, Stdio},
};

fn usage(scene: &mut Scene) -> Vec<PlanUsage> {
    scene.w.ok::<call::AgentsUsage>(&Empty {})
}

/// Settings' usage once `ready` says it is complete: the core reads an
/// agent's files after the hook's answer, on a thread of its own.
fn usage_when(scene: &mut Scene, ready: impl Fn(&[PlanUsage]) -> bool) -> Vec<PlanUsage> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let got = usage(scene);
        if ready(&got) || std::time::Instant::now() > until {
            return got;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// `usage.read` once `ready` says it is complete.
fn view_when(scene: &mut Scene, args: &ReadUsage, ready: impl Fn(&UsageView) -> bool) -> UsageView {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let got = scene.w.ok::<call::UsageRead>(args);
        if ready(&got) || std::time::Instant::now() > until {
            return got;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// A file of an agent's own in the test's home, made with its folders.
fn agent_file(scene: &Scene, rel: &str, lines: &[Value]) -> std::path::PathBuf {
    let path = scene.data.0.join("home").join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(&path, text).unwrap();
    path
}

fn waiting(scene: &mut Scene) -> usize {
    scene.w.sync();
    scene
        .w
        .model
        .questions
        .values()
        .filter(|q| q.state == align52_proto::QuestionState::Open)
        .filter_map(|q| q.session_id)
        .collect::<std::collections::HashSet<_>>()
        .len()
}
fn hook(scene: &Scene, agent: &str, token: &Secret, payload: &Value) {
    let mut child = Command::new(EXE)
        .args(["hook", agent])
        .env_clear()
        .env("HOME", &scene.data.0)
        .env("USERPROFILE", &scene.data.0)
        .env("ALIGN52_SOCKET", scene.data.0.join("core.sock"))
        .env(
            "ALIGN52_TOKEN",
            serde_json::to_value(token).unwrap().as_str().unwrap(),
        )
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    serde_json::to_writer(child.stdin.as_mut().unwrap(), payload).unwrap();
    child.stdin.take();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{agent}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn waiting_counts_sessions_across_projects_and_a_saved_thought_starts_once() {
    let mut s = Scene::new("p8waiting");
    assert!(usage(&mut s).is_empty());
    let (_, _, mut a) = s.launch("First project");
    a.ask("first", "Which colour?");
    a.ask("second", "Which size?");
    a.sync();
    assert_eq!(waiting(&mut s), 1);
    let project = s.project("second");
    s.script(clear(project), None);
    let (_, _, mut b) = s.launch("Other project");
    b.ask("other", "May I build?");
    b.sync();
    assert_eq!(waiting(&mut s), 2);
}

#[test]
fn reports_survive_retries_and_restart_and_expire_at_the_supplied_reset() {
    let mut s = Scene::new("p8usage");
    for (agent, event) in [
        ("claude", include_str!("fixtures/agents/claude/stop.json")),
        ("codex", include_str!("fixtures/agents/codex/stop.json")),
        ("agy", include_str!("fixtures/agents/agy/state-idle.json")),
        ("pi", include_str!("fixtures/agents/pi/agent-settled.json")),
        (
            "opencode",
            r#"{"type":"session.step.ended","id":"step","data":{"tokens":{"input":12,"output":2,"reasoning":3,"cache":{"read":4,"write":5}}}}"#,
        ),
    ] {
        let (_, sid, _) = s.launch_as("Read usage", Some(agent));
        assert_eq!(s.w.model.session(sid).agent, agent);
        let token = s
            .log()
            .launched
            .into_iter()
            .find(|r| r.session == sid)
            .unwrap()
            .token;
        let mut event: Value = serde_json::from_str(event).unwrap();
        let transcript = match agent {
            "claude" => Some(agent_file(
                &s,
                ".claude/projects/-w-p/s1.jsonl",
                &[
                    json!({"type":"assistant","message":{"id":"m1","role":"assistant","usage":{"input_tokens":10,"output_tokens":4,"cache_read_input_tokens":6}}}),
                ],
            )),
            "codex" => {
                let snapshot = |used: f64| json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":30,"output_tokens":7,"total_tokens":37}},"rate_limits":{"primary":{"window_minutes":300,"used_percent":used,"resets_at":s.now/1000+60},"secondary":{"window_minutes":10080,"used_percent":0.,"resets_at":s.now/1000+3600}}}});
                Some(agent_file(
                    &s,
                    ".codex/sessions/2026/12/01/rollout-t1.jsonl",
                    &[
                        json!({"type":"session_meta","payload":{"id":"t1","session_id":"t1"}}),
                        snapshot(5.),
                        snapshot(12.5),
                    ],
                ))
            }
            "agy" => {
                event["quota"]["gemini-5h"]["remaining_fraction"] = json!(0.75);
                event["quota"]["gemini-5h"]["reset_time"] = json!("2099-01-01T00:00:00Z");
                Some(agent_file(
                    &s,
                    ".gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript.jsonl",
                    &[
                        json!({"type":"PLANNER_RESPONSE","step_index":1,"model":"gemini-x","input_tokens":9,"output_tokens":1,"cache_read_tokens":0}),
                    ],
                ))
            }
            "pi" => {
                event["totalTokens"] = 123.into();
                None
            }
            _ => None,
        };
        if let Some(transcript) = transcript {
            event["transcript_path"] = json!(transcript);
        }
        hook(&s, agent, &token, &event);
        hook(&s, agent, &token, &event);
    }
    let got = usage_when(&mut s, |rows| rows.len() >= 9);
    for (agent, plan, value, limit) in [
        ("agy", "gemini-5h", 25., Some(100.)),
        // The conversation's context as it stands, not what it used.
        ("agy", "Context in use", 13526., None),
        ("agy", "Last session", 10., None),
        ("codex", "5 hours", 12.5, Some(100.)),
        ("codex", "Weekly", 0., Some(100.)),
        ("codex", "Last session", 37., None),
        // What the session used, not the size of its last request.
        ("claude", "Last session", 20., None),
        ("opencode", "Last step", 26., None),
        ("pi", "Last request", 123., None),
    ] {
        let row = got
            .iter()
            .find(|r| r.agent == agent && r.plan == plan)
            .unwrap_or_else(|| panic!("missing {agent}/{plan} in {got:?}"));
        assert_eq!((row.used, row.limit), (value, limit));
    }
    assert_eq!(got.len(), 9);
    s.tick(61_000);
    assert!(!usage(&mut s).iter().any(|r| r.plan == "5 hours"));
    let dir = s.data;
    drop(s.w);
    s.core.stop();
    let restarted = common::Core::start(&dir);
    assert!(
        restarted
            .device()
            .call::<call::AgentsUsage>(&Empty {})
            .unwrap()
            .unwrap()
            .iter()
            .any(|r| r.agent == "agy" && r.used == 25.)
    );
}

#[test]
fn a_turns_end_reads_its_session_on_with_its_sub_agents_and_the_view_draws_it() {
    let mut s = Scene::new("p8turn");
    let (_, sid, _) = s.launch_as("Count the tokens", Some("claude"));
    let token = (s.log().launched.into_iter())
        .find(|r| r.session == sid)
        .unwrap()
        .token;
    let message = |id: &str, model: &str, input: u64| json!({"type":"assistant","cwd":"/w/p","message":{"id":id,"model":model,"content":[{"type":"text","text":"words"}],"usage":{"input_tokens":input,"output_tokens":1,"cache_read_input_tokens":100,"cache_creation_input_tokens":10}}});
    let prompt = json!({"type":"user","promptId":"p1","message":{"role":"user","content":"words"}});
    let main = agent_file(
        &s,
        ".claude/projects/-w-p/s9.jsonl",
        &[
            prompt.clone(),
            message("m1", "claude-o", 5),
            // Claude Code writes the message again later with zero usage.
            json!({"type":"assistant","message":{"id":"m1","model":"claude-o","usage":{"input_tokens":0,"output_tokens":0}}}),
        ],
    );
    agent_file(
        &s,
        ".claude/projects/-w-p/s9/subagents/agent-a1.jsonl",
        &[message("x1", "claude-h", 3)],
    );
    let stop = json!({"hook_event_name":"Stop","session_id":"s9","transcript_path":main});
    hook(&s, "claude", &token, &stop);
    let args = ReadUsage {
        day: None,
        zone: 0,
        refresh: false,
        project: None,
        from: None,
        to: None,
    };
    let view = view_when(&mut s, &args, |v| {
        v.sessions.first().is_some_and(|s| s.tokens.total == 230)
    });
    let session = &view.sessions[0];
    assert_eq!(
        (session.agent.as_str(), session.session.as_str()),
        ("claude", "s9")
    );
    assert_eq!(session.tokens.total, 116 + 114);
    assert_eq!(session.sub_agents.total, 114);
    assert_eq!(session.tokens.input, Some(8));
    assert!(session.terminal.is_some() && session.project.is_some());
    assert_eq!(session.folder.as_deref(), Some("/w/p"));
    assert_eq!(session.known, Known::Measured);
    assert_eq!(session.turns.len(), 2);
    assert_eq!(view.days.iter().map(|d| d.tokens.total).sum::<u64>(), 230);
    assert_eq!(
        view.days.iter().map(|d| d.sub_agents.total).sum::<u64>(),
        114
    );
    assert!(s.w.model.glance().usage.get() > 0);
    // The next turn adds only what was written since.
    let mut file = fs::OpenOptions::new().append(true).open(&main).unwrap();
    writeln!(file, "{}", message("m1", "claude-o", 5)).unwrap();
    writeln!(
        file,
        "{}",
        json!({"type":"user","promptId":"p2","message":{"content":"more"}})
    )
    .unwrap();
    writeln!(file, "{}", message("m2", "claude-o", 1000)).unwrap();
    drop(file);
    hook(&s, "claude", &token, &stop);
    let view = view_when(&mut s, &args, |v| {
        v.sessions.first().is_some_and(|s| s.tokens.total > 230)
    });
    assert_eq!(view.sessions[0].tokens.total, 230 + 1111);
    assert_eq!(view.sessions[0].turns.len(), 3);
    assert!(
        usage(&mut s)
            .iter()
            .any(|r| r.agent == "claude" && r.plan == "Last session" && r.used == 1341.)
    );
    // A file outside the agent's own folders is not read.
    let elsewhere = s.data.0.join("elsewhere.jsonl");
    fs::write(&elsewhere, format!("{}\n", message("z", "claude-o", 1))).unwrap();
    hook(
        &s,
        "claude",
        &token,
        &json!({"hook_event_name":"Stop","transcript_path":elsewhere}),
    );
    std::thread::sleep(std::time::Duration::from_millis(300));
    let view = s.w.ok::<call::UsageRead>(&args);
    assert_eq!(view.sessions.len(), 1);
}

// Request exactly one refresh. Polling with refresh set would mask a
// missing automatic retry. The fixture clock lets us compare timestamps.
fn completed(
    scene: &mut Scene,
    refresh: bool,
    newer_than: Option<align52_proto::Time>,
) -> UsageView {
    let mut args = ReadUsage {
        day: None,
        zone: 0,
        refresh,
        project: None,
        from: None,
        to: None,
    };
    let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let v = scene.w.ok::<call::UsageRead>(&args);
        args.refresh = false;
        if !v.reading && newer_than.is_none_or(|t| v.read > Some(t)) {
            return v;
        }
        assert!(std::time::Instant::now() < until, "usage pass hung");
        std::thread::yield_now();
    }
}

#[test]
fn a_failed_history_snapshot_keeps_the_last_success_and_retries() {
    let mut s = Scene::new("usage-history");
    let last = completed(&mut s, true, None).read.unwrap();
    s.tick(10_000);
    let db = rusqlite::Connection::open(s.data.0.join("core.db")).unwrap();
    // Only the history snapshot decodes this row.
    db.execute(
        "INSERT INTO usage_seen VALUES ('opencode-db','fault','broken')",
        [],
    )
    .unwrap();
    assert_eq!(completed(&mut s, true, None).read, Some(last));
    db.execute("DELETE FROM usage_seen WHERE id='fault'", [])
        .unwrap();
    let recovered = completed(&mut s, false, Some(last));
    assert_eq!(recovered.read.unwrap().get(), s.now);
}

#[test]
fn an_unreadable_agent_database_cannot_advance_its_cursor() {
    let mut s = Scene::new("usage-db");
    let last = completed(&mut s, true, None).read.unwrap();
    s.tick(10_000);
    let path = agent_file(&s, ".local/share/opencode/opencode.db", &[]);
    fs::write(&path, b"incomplete database").unwrap();
    let partial = completed(&mut s, true, None);
    assert_eq!(partial.read, Some(last));
    let db = rusqlite::Connection::open(s.data.0.join("core.db")).unwrap();
    let rows: u32 = db
        .query_row(
            "SELECT count(*) FROM usage_files WHERE key='opencode-db'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(rows, 0);
    fs::remove_file(path).unwrap();
    assert_eq!(
        completed(&mut s, false, Some(last)).read.unwrap().get(),
        s.now
    );
}

#[test]
fn a_skipped_transcript_retries_without_counting_its_neighbor_twice() {
    let mut s = Scene::new("usage-partial");
    let message = |id: &str| json!({"type":"assistant","message":{"id":id,"model":"claude-o","usage":{"input_tokens":10,"output_tokens":1}}});
    let file = agent_file(&s, ".claude/projects/p/first.jsonl", &[message("a")]);
    let first = completed(&mut s, true, None);
    assert_eq!(first.sessions[0].tokens.total, 11);
    s.tick(10_000);
    let db = rusqlite::Connection::open(s.data.0.join("core.db")).unwrap();
    let changed = db.execute(
        "INSERT INTO usage_seen SELECT key,'fault','broken' FROM usage_files WHERE key LIKE 'claude:%'",
        [],
    ).unwrap();
    assert_eq!(changed, 1);
    writeln!(
        fs::OpenOptions::new().append(true).open(file).unwrap(),
        "{}",
        message("b")
    )
    .unwrap();
    agent_file(&s, ".claude/projects/p/other.jsonl", &[message("c")]);
    let partial = completed(&mut s, true, None);
    assert_eq!(
        partial.sessions.iter().map(|r| r.tokens.total).sum::<u64>(),
        22
    );
    assert_eq!(partial.read, first.read);
    db.execute("DELETE FROM usage_seen WHERE id='fault'", [])
        .unwrap();
    let retried = completed(&mut s, false, first.read);
    assert_eq!(
        retried.sessions.iter().map(|r| r.tokens.total).sum::<u64>(),
        33
    );
    assert_eq!(retried.sessions.len(), 2);
}

fn reject_transcript(s: &Scene) -> (rusqlite::Connection, std::path::PathBuf) {
    let db = rusqlite::Connection::open(s.data.0.join("core.db")).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_batch BEFORE INSERT ON usage_files
        BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;",
    )
    .unwrap();
    let file = agent_file(
        s,
        ".claude/projects/p/turn.jsonl",
        &[
            json!({"type":"assistant","message":{"id":"a","model":"claude-o","usage":{"input_tokens":3,"output_tokens":1}}}),
        ],
    );
    (db, file)
}

#[test]
fn a_rolled_back_batch_cannot_make_usage_fresh() {
    let mut s = Scene::new("usage-rollback");
    let last = completed(&mut s, true, None).read.unwrap();
    s.tick(10_000);
    let (db, _) = reject_transcript(&s);
    let failed = completed(&mut s, true, None);
    assert!(failed.sessions.is_empty());
    assert_eq!(failed.read, Some(last));
    db.execute_batch("DROP TRIGGER reject_batch").unwrap();
    let retried = completed(&mut s, false, Some(last));
    assert_eq!(retried.sessions[0].tokens.total, 4);
}

#[test]
fn a_failed_turn_retries_with_its_terminal() {
    let mut s = Scene::new("usage-hook-retry");
    let (_, sid, _) = s.launch_as("Retry a turn", Some("claude"));
    let token = s
        .log()
        .launched
        .into_iter()
        .find(|r| r.session == sid)
        .unwrap()
        .token;
    let last = completed(&mut s, true, None).read;
    s.tick(10_000);
    let (db, file) = reject_transcript(&s);
    hook(
        &s,
        "claude",
        &token,
        &json!({"hook_event_name":"Stop","session_id":"turn","transcript_path":file}),
    );
    assert!(completed(&mut s, false, None).sessions.is_empty());
    db.execute_batch("DROP TRIGGER reject_batch").unwrap();
    let view = view_when(
        &mut s,
        &ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from: None,
            to: None,
        },
        |v| !v.sessions.is_empty(),
    );
    assert_eq!(view.read, last);
    assert_eq!(view.sessions.len(), 1);
    assert_eq!(view.sessions[0].tokens.total, 4);
    assert!(view.sessions[0].terminal.is_some());
    assert_eq!(view.sessions[0].project, Some(s.project));
}

#[test]
fn an_unreadable_transcript_directory_keeps_the_last_success() {
    let mut s = Scene::new("usage-directory");
    let last = completed(&mut s, true, None).read.unwrap();
    s.tick(10_000);
    // read_dir must distinguish a missing optional root from an error.
    let projects = agent_file(&s, ".claude/projects", &[]);
    assert_eq!(completed(&mut s, true, None).read, Some(last));
    fs::remove_file(projects).unwrap();
    assert_eq!(
        completed(&mut s, false, Some(last)).read.unwrap().get(),
        s.now
    );
}

#[test]
fn sessions_run_outside_align52_are_found_by_the_background_pass() {
    let mut s = Scene::new("p8outside");
    let meta = |id: &str, root: &str| json!({"type":"session_meta","payload":{"id":id,"session_id":root,"parent_thread_id":(id != root).then_some(root),"cwd":"/w/q"}});
    let count = |i: u64, total: u64| json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":i,"cached_input_tokens":0,"output_tokens":total - i,"reasoning_output_tokens":0,"total_tokens":total}},"rate_limits":{"limit_id":"codex","plan_type":"pro","primary":{"used_percent":3.5,"window_minutes":10080,"resets_at":s.now / 1000 + 86_400},"secondary":null}}});
    agent_file(
        &s,
        ".codex/sessions/2026/12/01/rollout-a-t1.jsonl",
        &[
            meta("t1", "t1"),
            json!({"type":"turn_context","payload":{"turn_id":"u1","model":"gpt-x"}}),
            count(40, 50),
        ],
    );
    agent_file(
        &s,
        ".codex/sessions/2026/12/01/rollout-b-t2.jsonl",
        &[meta("t2", "t1"), meta("t1", "t1"), count(5, 7)],
    );
    agent_file(
        &s,
        ".gemini/antigravity-cli/brain/g1/.system_generated/logs/transcript.jsonl",
        &[
            json!({"type":"PLANNER_RESPONSE","step_index":1,"model":"gemini-x","input_tokens":4,"output_tokens":1,"cache_read_tokens":5,"unknown":{"a":1}}),
        ],
    );
    let args = ReadUsage {
        day: None,
        zone: 0,
        refresh: true,
        project: None,
        from: None,
        to: None,
    };
    let view = view_when(&mut s, &args, |v| {
        v.read.is_some() && !v.reading && v.sessions.len() == 2
    });
    let find = |agent: &str| view.sessions.iter().find(|s| s.agent == agent).unwrap();
    let codex = find("codex");
    assert_eq!(
        (
            codex.session.as_str(),
            codex.tokens.total,
            codex.sub_agents.total
        ),
        ("t1", 57, 7)
    );
    assert_eq!(codex.terminal, None);
    assert_eq!(codex.models, ["gpt-x"]);
    let agy = find("agy");
    assert_eq!((agy.tokens.total, agy.tokens.cache_write), (10, None));
    assert!(
        agy.note
            .as_deref()
            .is_some_and(|n| n.contains("can miss a generation"))
    );
    let limits = view.limits.iter().find(|l| l.agent == "codex").unwrap();
    assert_eq!(limits.plan.as_deref(), Some("pro"));
    let five = limits
        .windows
        .iter()
        .find(|w| w.kind == LimitKind::FiveHour)
        .unwrap();
    assert_eq!(five.state, LimitState::Absent);
    assert!(view.sources.iter().any(|s| s.agent == "pi" && !s.turns));
}

#[test]
fn only_its_own_session_can_report_an_allowance_and_an_older_window_cannot_replace_it() {
    let mut s = Scene::new("p8scope");
    let (_, id, mut agent) = s.launch("Which allowance?");
    let mut row = align52_proto::PlanUsage {
        run: None,
        agent: s.w.model.session(id).agent.clone(),
        plan: "Weekly".into(),
        unit: "percent".into(),
        used: 12.5,
        limit: Some(100.),
        resets: align52_proto::Time::new(s.now + 200_000),
    };
    agent.c.call::<call::SessionUsage>(&row).unwrap().unwrap();
    row.resets = align52_proto::Time::new(s.now + 100_000);
    row.used = 99.;
    agent.c.call::<call::SessionUsage>(&row).unwrap().unwrap();
    row.agent = "another-agent".into();
    assert!(agent.c.call::<call::SessionUsage>(&row).unwrap().is_err());
    assert!(s.w.call::<call::SessionUsage>(&row).is_err());
    let usage = usage(&mut s);
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].used, 12.5);
}
