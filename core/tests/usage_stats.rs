//! “Statistics”: turns named by the parts they wrote, waits on the person,
//! lines per part from git, the live sessions and a page check's own
//! figures, on a real socket in a temporary home.
mod common;

use align52_proto::{
    AgentLimits, Code, EditPage, Event as Said, FixtureCommit, FixtureFile, FixtureUsage,
    FixtureWait, FixtureWrite, Joined, Known, LimitKind, LimitSource, LimitState, LinesFrom,
    NowState, Offset, PageEdit, ProjectId, ReadUsage, Secret, SessionEvent, ShowPage, Time, Tokens,
    UploadPage, UsageLimit, UsageNow, UsageSession, UsageSpan, UsageTurn, UsageView, WaitSource,
    call,
};
use common::{EXE, Folder, Scene};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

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
    assert!(output.status.success(), "{agent}");
}

/// `usage.read` once `ready` says it is complete: files and git are read
/// on threads of their own.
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

fn agent_file(scene: &Scene, rel: &str, lines: &[Value]) -> std::path::PathBuf {
    let path = scene.data.0.join("home").join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(&path, text).unwrap();
    path
}

fn iso(ms: u64) -> String {
    let t = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000).unwrap();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        t.year(),
        t.month() as u8,
        t.day(),
        t.hour(),
        t.minute(),
        t.second(),
        t.millisecond()
    )
}

fn day(ms: u64) -> String {
    iso(ms)[..10].to_owned()
}

/// Moves the core's clock to the next noon in UTC, so that every time a
/// test makes falls on one day.
fn noon(s: &mut Scene) {
    const DAY: u64 = 86_400_000;
    let next = (s.now / DAY) * DAY + DAY / 2;
    let next = if next <= s.now { next + DAY } else { next };
    s.tick(next - s.now);
}

fn show_window(agent: &mut common::Agent) {
    agent
        .c
        .call::<call::PagesUpload>(&UploadPage {
            project_id: None,
            name: "layout.md".into(),
            offset: Offset::ZERO,
            bytes: b"# Layout".to_vec(),
        })
        .unwrap()
        .unwrap();
    agent
        .c
        .call::<call::PagesEdit>(&EditPage {
            project_id: None,
            edit: PageEdit::Show(ShowPage {
                run_reason: None,
                files: vec!["layout.md".into()],
                area: Some("window".into()),
                name: Some("layout".into()),
                title: Some("Layout".into()),
                pieces: vec![],
                threads: vec![],
                anchors: vec!["src/a.rs".into()],
                source_path: None,
                fresh_name: None,
                answer: None,
                marks: None,
                pick_one: None,
            }),
        })
        .unwrap()
        .unwrap();
}
fn turn(s: &Scene, root: &Path, start: u64, end: u64) -> std::path::PathBuf {
    let answer = |id: &str, ms: u64, input: u64| json!({"type":"assistant","timestamp":iso(ms),"cwd":root,"message":{"id":id,"model":"claude-o","usage":{"input_tokens":input,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}});
    let prompt = |ms: u64| json!({"type":"user","promptId":"p1","timestamp":iso(ms),"message":{"role":"user","content":"words"}});
    agent_file(
        s,
        ".claude/projects/-app/s7/subagents/agent-a1.meta.json",
        &[json!({"description": "Check the totals", "agentType": "Explore"})],
    );
    agent_file(
        s,
        ".claude/projects/-app/s7/subagents/agent-a1.jsonl",
        &[prompt(start + 600), answer("x1", start + 700, 49)],
    );
    agent_file(
        s,
        ".claude/projects/-app/s7.jsonl",
        &[
            prompt(start),
            answer("m1", start + 500, 99),
            answer("m2", end, 199),
        ],
    )
}

fn read_project(s: &Scene) -> ReadUsage {
    ReadUsage {
        day: None,
        zone: 0,
        refresh: true,
        project: Some(s.project),
        from: None,
        to: None,
    }
}

#[test]
fn a_turn_is_named_by_the_part_it_wrote_and_a_wait_by_when_it_began_and_ended() {
    let mut s = Scene::new("tt-st1");
    let root = s.data.0.join("app");
    let (_, sid, mut agent) = s.launch_as("Build the window", Some("claude"));
    let token = (s.log().launched.into_iter())
        .find(|r| r.session == sid)
        .unwrap()
        .token;
    // The record keeps the system's time, as the agent's file does.
    let start = common::wall_ms() - 2_000;
    show_window(&mut agent);
    let wrote = (fs::read_dir(root.join(".align52/project/record")).unwrap())
        .map(|e| fs::read_to_string(e.unwrap().path()).unwrap())
        .map(|t| serde_json::from_str::<Value>(t.lines().next().unwrap()).unwrap())
        .find(|v| v["place"] == "window/layout")
        .unwrap()["when"]
        .as_u64()
        .unwrap();
    // A live mark, a wait and its end are each a notice to a view that read.
    s.w.ok::<call::UsageRead>(&read_project(&s));
    s.w.sync();
    let notice = s.w.model.glance().usage;
    // The agent asks; the session waits on the person until the answer.
    s.tick(1_000);
    let asked = s.now;
    agent.ask("r1", "Keep the window?");
    let _question = s.shown();
    s.w.until("the wait is a notice", |m| m.glance().usage > notice);
    let args = read_project(&s);
    let view = view_when(&mut s, &args, |v| {
        v.now.iter().any(|n| n.state == NowState::Waiting)
    });
    let now = view.now.iter().find(|n| n.session == sid).unwrap();
    assert_eq!(now.state, NowState::Waiting);
    assert_eq!(now.since, Some(Time::new(asked).unwrap()));
    assert_eq!((now.agent.as_str(), now.project), ("claude", s.project));
    s.tick(4_000);
    let answered = s.now;
    agent.say(Said::Continued);
    s.w.sync();
    s.tick(1_000);

    // The turn's end names its file; the service reads it and joins it.
    let main = turn(&s, &root, start, common::wall_ms() + 1_000);
    hook(
        &s,
        "claude",
        &token,
        &json!({"hook_event_name":"Stop","session_id":"s7","transcript_path":main}),
    );
    let args = ReadUsage {
        day: Some(day(wrote)),
        ..read_project(&s)
    };
    let view = view_when(&mut s, &args, |v| {
        v.sessions
            .first()
            .is_some_and(|x| x.tokens.total == 350 && x.turns.iter().any(|t| !t.writes.is_empty()))
            && v.project.as_ref().is_some_and(|p| p.writes.writes == 1)
    });
    let session = &view.sessions[0];
    assert_eq!(session.session, "s7");
    let main_turn = session.turns.iter().find(|t| !t.sub_agent).unwrap();
    assert_eq!(main_turn.tokens.total, 300);
    assert_eq!(main_turn.writes.len(), 1);
    assert_eq!(main_turn.writes[0].time, Time::new(wrote).unwrap());
    assert_eq!(main_turn.writes[0].part.as_deref(), Some("window"));
    assert_eq!(main_turn.writes[0].joined, Joined::Session);
    let sub_turn = session.turns.iter().find(|t| t.sub_agent).unwrap();
    assert!(sub_turn.writes.is_empty());
    // The wait keeps the service's own clock, which this test holds.
    let args = ReadUsage {
        day: Some(day(asked)),
        ..read_project(&s)
    };
    let waited = s.w.ok::<call::UsageRead>(&args);
    let waits: Vec<_> = (waited.sessions[0].waits.iter())
        .map(|w| (w.start.get(), w.end.map(Time::get), w.source))
        .collect();
    assert_eq!(waits, [(asked, Some(answered), WaitSource::Question)]);

    let p = view.project.as_ref().unwrap();
    assert_eq!(
        (p.writes.writes, p.writes.by_session, p.writes.by_time),
        (1, 1, 0)
    );
    let window = p
        .parts
        .iter()
        .find(|x| x.part.as_deref() == Some("window"))
        .unwrap();
    // The sub-agent's tokens go with the turn whose prompt it answers.
    assert_eq!(
        (
            window.name.as_deref(),
            window.tokens,
            window.estimated,
            window.writes,
            window.turns
        ),
        (Some("window"), 350, 0, 1, 1)
    );
    let none = p.parts.last().unwrap();
    assert_eq!((none.part.as_deref(), none.tokens), (None, 0));
    let spent = &p.sessions[0];
    assert_eq!(
        (spent.session.as_str(), spent.tokens.total, spent.main.total),
        ("s7", 350, 300)
    );
    assert_eq!(spent.sub_agents.len(), 1);
    assert_eq!(
        spent.sub_agents[0].name.as_deref(),
        Some("Check the totals")
    );
    assert_eq!(spent.sub_agents[0].models, ["claude-o"]);
    assert_eq!(
        (spent.sub_agents[0].id.as_str(), spent.sub_agents[0].tokens),
        ("agent-a1", 50)
    );
    let share = view
        .projects
        .iter()
        .find(|x| x.project == Some(s.project))
        .unwrap();
    assert_eq!(
        (share.tokens.total, share.sub_agents.total, share.sessions),
        (350, 50, 1)
    );
    let now = view.now.iter().find(|n| n.session == sid).unwrap();
    assert_ne!(now.state, NowState::Waiting);
    assert_eq!(
        (now.tokens.total, now.agent_session.as_deref()),
        (350, Some("s7"))
    );
}

fn git(root: &Path, args: &[&str], at: u64) {
    let date = format!("@{} +0000", at / 1000);
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "-c",
            "user.name=Person",
            "-c",
            "user.email=person@example.com",
        ])
        .args(args)
        .env("GIT_AUTHOR_DATE", &date)
        .env("GIT_COMMITTER_DATE", &date)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn lines_per_area_come_from_git_through_page_anchors_and_a_commit_names_its_session() {
    let mut s = Scene::new("tt-st2");
    noon(&mut s);
    let root = s.data.0.join("app");
    let (_, sid, mut agent) = s.launch_as("Build the window", Some("claude"));
    let token = (s.log().launched.into_iter())
        .find(|r| r.session == sid)
        .unwrap()
        .token;
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("docs")).unwrap();
    fs::write(root.join("src/a.rs"), "one\ntwo\nthree\n").unwrap();
    fs::write(root.join("docs/b.md"), "four\nfive\n").unwrap();
    let start = s.now;
    s.tick(5_000);
    show_window(&mut agent);
    git(&root, &["init", "-q"], s.now);
    git(&root, &["add", "src", "docs"], s.now);
    let by_agent = "The window.\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>";
    git(&root, &["commit", "-q", "-m", by_agent], s.now);
    s.tick(5_000);
    fs::write(root.join("src/a.rs"), "one\n2\nthree\n").unwrap();
    git(
        &root,
        &["commit", "-q", "-am", "By hand."],
        start - 3_600_000,
    );
    let main = turn(&s, &root, start, s.now);
    hook(
        &s,
        "claude",
        &token,
        &json!({"hook_event_name":"Stop","session_id":"s7","transcript_path":main}),
    );
    let args = read_project(&s);
    let view = view_when(&mut s, &args, |v| {
        v.sessions.first().is_some_and(|x| x.tokens.total == 350)
            && v.project.as_ref().is_some_and(|p| p.lines.len() == 3)
    });
    let p = view.project.unwrap();
    assert!(p.registry, "the project's code registry maps a folder");
    assert_eq!(
        (p.lines_known, p.lines_note.as_deref()),
        (Known::Measured, None)
    );
    assert!(p.lines_read.is_some());
    let lines: Vec<_> = (p.lines.iter())
        .map(|l| {
            (
                l.part.as_deref(),
                l.from,
                l.agent.as_deref(),
                l.session.as_deref(),
                l.joined,
                l.added,
                l.removed,
                l.files,
                l.commits,
            )
        })
        .collect();
    assert_eq!(
        lines,
        [
            // A file no part holds.
            (
                None,
                LinesFrom::Commits,
                Some("claude"),
                Some("s7"),
                Some(Joined::Time),
                2,
                0,
                1,
                1
            ),
            // By hand, an hour before the turn: no session.
            (
                Some("window"),
                LinesFrom::Commits,
                None,
                None,
                None,
                1,
                1,
                1,
                1
            ),
            (
                Some("window"),
                LinesFrom::Commits,
                Some("claude"),
                Some("s7"),
                Some(Joined::Time),
                3,
                0,
                1,
                1
            ),
        ]
    );
}

#[test]
fn a_page_check_gives_the_service_turns_waits_writes_lines_and_live_sessions() {
    let mut s = Scene::new("tt-st3");
    noon(&mut s);
    let p = s.project;
    s.w.ok::<call::PagesUpload>(&UploadPage {
        project_id: None,
        name: "board.md".into(),
        offset: Offset::ZERO,
        bytes: b"# Board".to_vec(),
    });
    s.w.ok::<call::PagesEdit>(&EditPage {
        project_id: Some(p),
        edit: PageEdit::Show(ShowPage {
            run_reason: None,
            name: Some("board".into()),
            files: vec!["board.md".into()],
            area: Some("interface".into()),
            title: None,
            anchors: vec![],
            pieces: vec![],
            threads: vec![],
            source_path: None,
            fresh_name: None,
            answer: None,
            marks: None,
            pick_one: None,
        }),
    });
    let base = s.now - 3_600_000;
    let at = |min: u64| Time::new(base + min * 60_000).unwrap();
    let tokens = |total: u64| Tokens {
        input: Some(total),
        total,
        ..Tokens::default()
    };
    let turn = |from: u64, to: u64, total: u64, sub_agent: bool| UsageTurn {
        time: at(from),
        end: at(to),
        model: Some("claude-o".into()),
        sub_agent,
        tokens: tokens(total),
        writes: vec![],
    };
    let session = |id: &str, project, turns: Vec<UsageTurn>| UsageSession {
        agent: "claude".into(),
        session: id.into(),
        terminal: None,
        folder: None,
        project,
        models: vec!["claude-o".into()],
        first: turns.first().unwrap().time,
        last: turns.last().unwrap().end,
        tokens: tokens(turns.iter().map(|t| t.tokens.total).sum()),
        sub_agents: tokens(
            turns
                .iter()
                .filter(|t| t.sub_agent)
                .map(|t| t.tokens.total)
                .sum(),
        ),
        agent_cost_usd: None,
        value_usd: None,
        known: Known::Measured,
        note: None,
        unread: 0,
        read: at(40),
        turns,
        more_turns: 0,
        waits: vec![],
        worker: false,
    };
    let live = UsageNow {
        session: align52_proto::SessionId::mint(),
        agent: "codex".into(),
        agent_session: Some("c1".into()),
        project: p,
        terminal: None,
        state: NowState::Working,

        since: Some(at(30)),
        tokens: tokens(9),
        tokens_at: Some(at(30)),
        spans: vec![],
        worker: true,
    };
    // A fixture session keeps the worker it is given; the service's own
    // terminals set it for a real one.
    let mut f1 = session(
        "f1",
        Some(p),
        vec![turn(0, 30, 1000, false), turn(10, 12, 500, true)],
    );
    f1.worker = true;
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![
            f1,
            session(
                "f3",
                Some(p),
                std::iter::once(turn(7, 8, 100, false))
                    .chain((1..=30).map(|tokens| turn(7, 8, tokens, true)))
                    .collect(),
            ),
            session("f2", None, vec![turn(5, 6, 200, false)]),
        ],
        limits: vec![],
        waits: vec![FixtureWait {
            agent: "claude".into(),
            session: "f1".into(),
            start: at(15),
            end: Some(at(18)),
            source: WaitSource::Permission,
        }],
        writes: vec![FixtureWrite {
            project: p,
            agent: "claude".into(),
            session: Some("f1".into()),
            time: at(5),
            place: "interface/board".into(),
        }],
        commits: vec![FixtureCommit {
            project: p,
            time: at(20),
            agent: Some("claude".into()),
            files: vec![FixtureFile {
                path: "ui/board.ts".into(),
                part: Some("interface".into()),
                added: Some(10),
                removed: Some(2),
            }],
        }],
        now: vec![live.clone()],
    });
    let args = ReadUsage {
        day: Some(day(base)),
        zone: 0,
        refresh: false,
        project: Some(p),
        from: None,
        to: None,
    };
    let view = view_when(&mut s, &args, |v| {
        v.project.as_ref().is_some_and(|p| {
            p.parts
                .iter()
                .any(|a| a.part.as_deref() == Some("interface") && a.writes > 0)
        })
    });
    let instrument = view.instrument.as_ref().unwrap();
    assert_eq!(instrument.hours["claude"].iter().sum::<u64>(), 2065);
    assert_eq!(instrument.page_writes, 1);
    let date = time::OffsetDateTime::from_unix_timestamp((base / 1000) as i64)
        .unwrap()
        .date();
    let first = date.replace_day(1).unwrap();
    let last = date.replace_day(date.month().length(date.year())).unwrap();
    let month_args = ReadUsage {
        from: Some(first.to_string()),
        to: Some(last.to_string()),
        ..args.clone()
    };
    let month = s.w.ok::<call::UsageRead>(&month_args);
    let m = month.instrument.unwrap();
    assert!(m.hours.is_empty());
    assert_eq!(
        month.projects.iter().map(|p| p.tokens.total).sum::<u64>(),
        2265
    );
    let area = m
        .areas
        .iter()
        .find(|a| a.name.as_deref() == Some("interface"))
        .unwrap();
    assert_eq!(
        (
            area.by_agent["claude"],
            area.added,
            area.removed,
            area.commits
        ),
        (1500., 10, 2, 1)
    );
    let next = last.next_day().unwrap();
    let next_last = next.replace_day(next.month().length(next.year())).unwrap();
    s.tick(32 * 86_400_000);
    let historical = s.w.ok::<call::UsageRead>(&month_args);
    assert_eq!(historical.instrument.unwrap().areas, m.areas);
    let following = s.w.ok::<call::UsageRead>(&ReadUsage {
        from: Some(next.to_string()),
        to: Some(next_last.to_string()),
        ..args.clone()
    });
    assert_eq!(following.instrument.unwrap().previous, 2065);
    assert_eq!(view.sessions.len(), 2, "narrowed to the project");
    let f1 = view.sessions.iter().find(|x| x.session == "f1").unwrap();
    assert!(
        f1.worker,
        "a fixture session is a worker when it is given as one"
    );
    assert!(
        !view
            .sessions
            .iter()
            .find(|x| x.session == "f3")
            .unwrap()
            .worker
    );
    let main = f1.turns.iter().find(|t| !t.sub_agent).unwrap();
    assert_eq!(main.writes.len(), 1);
    assert_eq!(main.writes[0].part.as_deref(), Some("interface"));
    assert_eq!(f1.waits.len(), 1);
    assert_eq!(f1.waits[0].source, WaitSource::Permission);
    assert_eq!((f1.waits[0].start, f1.waits[0].end), (at(15), Some(at(18))));
    let proj = view.project.unwrap();
    let board = proj
        .parts
        .iter()
        .find(|x| x.part.as_deref() == Some("interface"))
        .unwrap();
    // A sub-agent tied to its turn by time is an estimate.
    assert_eq!(
        (board.tokens, board.estimated, board.writes, board.turns),
        (1500, 500, 1, 1)
    );
    let workers: Vec<_> = (proj.sessions.iter())
        .map(|x| (x.session.as_str(), x.worker))
        .collect();
    assert_eq!(workers, [("f1", true), ("f3", false)]);
    let subs = &proj.sessions[1].sub_agents;
    assert_eq!(
        subs.iter().map(|s| s.tokens).collect::<Vec<_>>(),
        (1..=30).rev().collect::<Vec<_>>()
    );
    assert!(
        subs.iter()
            .all(|s| s.name.is_none() && s.models == ["claude-o"])
    );
    assert!(!proj.registry, "no code registry in this project");
    assert_eq!(proj.lines.len(), 1);
    assert_eq!(
        (
            proj.lines[0].session.as_deref(),
            proj.lines[0].added,
            proj.lines[0].removed
        ),
        (Some("f1"), 10, 2)
    );
    assert_eq!(view.now, vec![live]);
    let shares: Vec<_> = (view.projects.iter())
        .map(|x| (x.project, x.tokens.total, x.sessions))
        .collect();
    assert_eq!(shares, [(Some(p), 2065, 2), (None, 200, 1)]);
    // An hourly bucket and its day/month total include turns beyond the session detail cap.
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![session(
            "busy",
            Some(p),
            (0..145).map(|_| turn(4, 5, 13, false)).collect(),
        )],
        ..Default::default()
    });
    let selected = s.w.ok::<call::UsageRead>(&ReadUsage {
        from: Some(day(base)),
        to: Some(day(base)),
        ..args.clone()
    });
    let busy = selected
        .sessions
        .iter()
        .find(|s| s.session == "busy")
        .unwrap();
    assert_eq!((busy.turns.len(), busy.more_turns), (120, 25));
    assert_eq!(
        selected.instrument.unwrap().hours["claude"]
            .iter()
            .sum::<u64>(),
        2065 + 145 * 13
    );
}

#[test]
fn the_service_states_which_sources_report_sub_agents_and_whose_count_can_run_short() {
    let mut s = Scene::new("tt-st4");
    noon(&mut s);
    let view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: None,
        zone: 0,
        refresh: false,
        project: None,
        from: None,
        to: None,
    });
    let of = |agent: &str| view.sources.iter().find(|x| x.agent == agent).unwrap();
    let words: Vec<_> = ["claude", "codex", "agy", "pi", "opencode"]
        .map(|a| (a, of(a).sub_agents, of(a).short))
        .into();
    assert_eq!(
        words,
        [
            ("claude", Known::Measured, false),
            ("codex", Known::Measured, false),
            ("agy", Known::Unknown, true),
            ("pi", Known::Unknown, false),
            ("opencode", Known::Measured, false),
        ]
    );
}

/// Minimal local HTTP server serving a LiteLLM-format JSON price fixture,
/// counting requests and verifying each is a plain GET with no auth or cookie.
struct PriceServer {
    url: String,
    hits: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl PriceServer {
    fn start(body: String) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (h, s) = (hits.clone(), stop.clone());
        let handle = std::thread::spawn(move || {
            while !s.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                        let mut buf = [0u8; 4096];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]);
                        assert!(req.starts_with("GET /prices.json HTTP/"), "{req}");
                        let lower = req.to_ascii_lowercase();
                        assert!(
                            !lower.contains("authorization:") && !lower.contains("cookie:"),
                            "price fetch must be a plain GET: {req}"
                        );
                        h.fetch_add(1, Ordering::SeqCst);
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            url: format!("http://{addr}/prices.json"),
            hits,
            stop,
            handle: Some(handle),
        }
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    fn stop(mut self) -> String {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        self.url.clone()
    }
}

impl Drop for PriceServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

#[test]
fn api_value_uses_local_price_fixture_normalizes_names_skips_unpriced_and_uses_cache_offline() {
    let fixture_prices = json!({
        "sample_spec": {
            "input_cost_per_token": 0.0,
            "output_cost_per_token": 0.0
        },
        "claude-opus-4-6": {
            "input_cost_per_token": 5e-6,
            "output_cost_per_token": 25e-6,
            "cache_read_input_token_cost": 0.5e-6,
            "cache_creation_input_token_cost": 6.25e-6
        },
        "openai/gpt-6.2-astra": {
            "input_cost_per_token": 2e-6,
            "output_cost_per_token": 10e-6,
            "cache_read_input_token_cost": 0.2e-6
        }
    })
    .to_string();
    let server = PriceServer::start(fixture_prices);
    let data = Folder::new("tt-st-prices");
    let core = common::Core::start_env(&data.0, &[], &[("ALIGN52_PRICES_URL", &server.url)]);
    let mut s = Scene::on(core, data);
    noon(&mut s);
    let p = s.project;
    let at = |offset_ms: u64| Time::new(s.now - 3_600_000 + offset_ms).unwrap();

    let claude_tokens = Tokens {
        input: Some(1_000_000),
        output: Some(100_000),
        cache_read: Some(2_000_000),
        cache_write: Some(400_000),
        reasoning: None,
        total: 3_500_000,
    };
    let codex_tokens = Tokens {
        input: Some(500_000),
        output: Some(200_000),
        reasoning: Some(150_000),
        cache_read: Some(1_000_000),
        cache_write: Some(0),
        total: 1_700_000,
    };
    let make_session = |agent: &str, id: &str, turns: Vec<UsageTurn>| {
        let mut total = Tokens::default();
        let mut models = vec![];
        for t in &turns {
            total.add(&t.tokens);
            if let Some(m) = &t.model
                && !models.contains(m)
            {
                models.push(m.clone());
            }
        }
        UsageSession {
            agent: agent.into(),
            session: id.into(),
            terminal: None,
            folder: None,
            project: Some(p),
            models,
            first: turns.first().unwrap().time,
            last: turns.last().unwrap().end,
            tokens: total,
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: at(60_000),
            turns,
            more_turns: 0,
            waits: vec![],
            worker: false,
        }
    };
    let make_turn = |start: u64, end: u64, model: &str, tokens: Tokens| UsageTurn {
        time: at(start),
        end: at(end),
        model: Some(model.into()),
        sub_agent: false,
        tokens,
        writes: vec![],
    };

    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![
            // Priced with `[1m]` suffix: $5 + $2.5 + $1 + $2.5 = $11.00.
            make_session(
                "claude",
                "s-claude",
                vec![make_turn(
                    0,
                    1_000,
                    "claude-opus-4-6[1m]",
                    claude_tokens.clone(),
                )],
            ),
            // Priced with reasoning inside output (not double-counted): $1 + $2 + $0.2 = $3.20.
            make_session(
                "codex",
                "s-codex",
                vec![make_turn(
                    2_000,
                    3_000,
                    "gpt-6.2-astra",
                    codex_tokens.clone(),
                )],
            ),
            // Multi-model priced session: $11.00 + $3.20 = $14.20.
            make_session(
                "claude",
                "s-multi",
                vec![
                    make_turn(4_000, 5_000, "claude-opus-4-6[1m]", claude_tokens.clone()),
                    make_turn(6_000, 7_000, "gpt-6.2-astra", codex_tokens.clone()),
                ],
            ),
            // Unpriced model: None on both UsageDay and UsageSession.
            make_session(
                "claude",
                "s-unpriced",
                vec![make_turn(
                    8_000,
                    9_000,
                    "custom-unpriced-model[1m]",
                    claude_tokens.clone(),
                )],
            ),
            // Mixed priced + unpriced turns in one session: session value_usd is None.
            make_session(
                "claude",
                "s-mixed",
                vec![
                    make_turn(10_000, 11_000, "claude-opus-4-6", claude_tokens),
                    make_turn(12_000, 13_000, "custom-unpriced-model", codex_tokens),
                ],
            ),
        ],
        ..Default::default()
    });

    let args = ReadUsage {
        day: Some(day(s.now)),
        zone: 0,
        refresh: false,
        project: None,
        from: None,
        to: None,
    };
    let view = view_when(&mut s, &args, |v| {
        v.days
            .iter()
            .any(|d| d.model.as_deref() == Some("claude-opus-4-6[1m]") && d.value_usd.is_some())
    });

    let day_val = |agent: &str, model: &str| {
        view.days
            .iter()
            .find(|d| d.agent == agent && d.model.as_deref() == Some(model))
            .unwrap()
            .value_usd
    };
    // Two claude-opus-4-6[1m] turns (s-claude + s-multi) = $22.00; one claude-opus-4-6 (s-mixed) = $11.00.
    assert!((day_val("claude", "claude-opus-4-6[1m]").unwrap() - 22.0).abs() < 1e-9);
    assert!((day_val("claude", "claude-opus-4-6").unwrap() - 11.0).abs() < 1e-9);
    assert!((day_val("codex", "gpt-6.2-astra").unwrap() - 3.2).abs() < 1e-9);
    assert_eq!(day_val("claude", "custom-unpriced-model[1m]"), None);
    assert_eq!(day_val("claude", "custom-unpriced-model"), None);

    let sess_val = |id: &str| {
        view.sessions
            .iter()
            .find(|x| x.session == id)
            .unwrap()
            .value_usd
    };
    assert!((sess_val("s-claude").unwrap() - 11.0).abs() < 1e-9);
    assert!((sess_val("s-codex").unwrap() - 3.2).abs() < 1e-9);
    assert!((sess_val("s-multi").unwrap() - 14.2).abs() < 1e-9);
    assert_eq!(sess_val("s-unpriced"), None);
    assert_eq!(sess_val("s-mixed"), None);

    // Refreshed at most daily: another read with refresh=true within 24 hours makes no second GET.
    let _ = s.w.ok::<call::UsageRead>(&ReadUsage {
        refresh: true,
        ..args.clone()
    });
    std::thread::sleep(std::time::Duration::from_millis(150));
    assert_eq!(server.hits(), 1);
    assert!(s.data.0.join("model-prices.json").is_file());

    // Stop the server and restart the core pointed at the dead URL: cached prices still work offline.
    let dead_url = server.stop();
    let dir = s.data;
    let day_str = day(s.now);
    let saved_now = s.now;
    drop(s.w);
    s.core.stop();

    let restarted = common::Core::start_env(&dir.0, &[], &[("ALIGN52_PRICES_URL", &dead_url)]);
    let mut c = restarted.device();
    // Advance past 24 hours while offline so refresh is attempted and fails; cache must still serve prices.
    c.call::<call::FixtureClock>(&align52_proto::FixtureClock {
        now: Time::new(saved_now + 25 * 3_600_000).unwrap(),
    })
    .unwrap()
    .unwrap();
    let offline = c
        .call::<call::UsageRead>(&ReadUsage {
            day: Some(day_str),
            zone: 0,
            refresh: true,
            project: None,
            from: None,
            to: None,
        })
        .unwrap()
        .unwrap();
    let offline_claude = offline
        .sessions
        .iter()
        .find(|x| x.session == "s-claude")
        .unwrap();
    assert!((offline_claude.value_usd.unwrap() - 11.0).abs() < 1e-9);
    let offline_unpriced = offline
        .sessions
        .iter()
        .find(|x| x.session == "s-unpriced")
        .unwrap();
    assert_eq!(offline_unpriced.value_usd, None);
    restarted.stop();
}

#[test]
fn limit_elsewhere_accumulates_without_local_turns_skips_local_turns_persists_and_resets() {
    let mut s = Scene::new("tt-st-else");
    noon(&mut s);
    let t0 = s.now;
    let reset1 = Time::new(t0 + 600_000).unwrap();
    let reset2 = Time::new(t0 + 1_200_000).unwrap();

    let push_limit = |s: &mut Scene, read_ms: u64, percent: f64, resets: Time| {
        s.w.ok::<call::FixtureUsage>(&FixtureUsage {
            limits: vec![AgentLimits {
                account: None,
                current: false,
                agent: "claude".into(),
                plan: Some("max".into()),
                limited: Some(true),
                windows: vec![UsageLimit {
                    kind: LimitKind::Weekly,
                    name: "seven_day".into(),
                    state: LimitState::Used {
                        percent,
                        resets: Some(resets),
                    },
                    read: Time::new(read_ms).unwrap(),
                    source: LimitSource::GetUsage,
                    elsewhere: None,
                }],
                reading: false,
                provider: None,
            }],
            ..Default::default()
        });
    };
    let read_weekly = |s: &mut Scene| -> UsageLimit {
        let view = s.w.ok::<call::UsageRead>(&ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from: None,
            to: None,
        });
        view.limits
            .into_iter()
            .find(|l| l.agent == "claude")
            .unwrap()
            .windows
            .into_iter()
            .find(|w| w.kind == LimitKind::Weekly && w.name == "seven_day")
            .unwrap()
    };
    let add_turn = |s: &mut Scene, agent: &str, session_id: &str, start_ms: u64, end_ms: u64| {
        let tokens = Tokens {
            input: Some(100),
            output: Some(50),
            total: 150,
            ..Tokens::default()
        };
        s.w.ok::<call::FixtureUsage>(&FixtureUsage {
            sessions: vec![UsageSession {
                agent: agent.into(),
                session: session_id.into(),
                terminal: None,
                folder: None,
                project: Some(s.project),
                models: vec!["claude-o".into()],
                first: Time::new(start_ms).unwrap(),
                last: Time::new(end_ms).unwrap(),
                tokens: tokens.clone(),
                sub_agents: Tokens::default(),
                agent_cost_usd: None,
                value_usd: None,
                known: Known::Measured,
                note: None,
                unread: 0,
                read: Time::new(end_ms).unwrap(),
                turns: vec![UsageTurn {
                    time: Time::new(start_ms).unwrap(),
                    end: Time::new(end_ms).unwrap(),
                    model: Some("claude-o".into()),
                    sub_agent: false,
                    tokens,
                    writes: vec![],
                }],
                more_turns: 0,
                waits: vec![],
                worker: false,
            }],
            ..Default::default()
        });
    };

    // Reading 1: only one reading in the window -> elsewhere is None.
    push_limit(&mut s, t0, 10.0, reset1);
    assert_eq!(read_weekly(&mut s).elsewhere, None);

    // Reading 2 (+12%, no local claude turn between readings) -> elsewhere = 12.0.
    s.tick(60_000);
    push_limit(&mut s, t0 + 60_000, 22.0, reset1);
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 12.0).abs() < 1e-9);

    // Another agent's local turn does NOT explain claude's jump (+5%) -> elsewhere = 17.0.
    add_turn(&mut s, "codex", "c-other", t0 + 70_000, t0 + 80_000);
    s.tick(60_000);
    push_limit(&mut s, t0 + 120_000, 27.0, reset1);
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 17.0).abs() < 1e-9);

    // A local claude turn between readings explains the next +8% jump -> elsewhere stays 17.0.
    add_turn(&mut s, "claude", "cl-local", t0 + 140_000, t0 + 150_000);
    s.tick(60_000);
    push_limit(&mut s, t0 + 180_000, 35.0, reset1);
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 17.0).abs() < 1e-9);

    // Another jump without a local claude turn (+3%) accumulates -> elsewhere = 20.0.
    s.tick(60_000);
    push_limit(&mut s, t0 + 240_000, 38.0, reset1);
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 20.0).abs() < 1e-9);

    // Restart the core: persisted history still computes elsewhere = 20.0.
    let dir = s.data;
    let saved_now = s.now;
    drop(s.w);
    s.core.stop();
    let restarted = common::Core::start(&dir.0);
    let mut s = Scene::on(restarted, dir);
    s.now = saved_now;
    s.w.ok::<call::FixtureClock>(&align52_proto::FixtureClock {
        now: Time::new(saved_now).unwrap(),
    });
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 20.0).abs() < 1e-9);

    // Past window reset: expired window turns Unknown with elsewhere None.
    s.tick(400_000); // now = t0 + 640_000 > reset1 (t0 + 600_000)
    let expired = read_weekly(&mut s);
    assert!(matches!(expired.state, LimitState::Unknown { .. }));
    assert_eq!(expired.elsewhere, None);

    // First reading in the new window -> elsewhere is None again.
    push_limit(&mut s, t0 + 650_000, 4.0, reset2);
    assert_eq!(read_weekly(&mut s).elsewhere, None);

    // Second reading in the new window without a local turn -> accumulates fresh (+5.5%).
    s.tick(60_000);
    push_limit(&mut s, t0 + 710_000, 9.5, reset2);
    assert!((read_weekly(&mut s).elsewhere.unwrap() - 5.5).abs() < 1e-9);
}

#[test]
fn running_fixture_session_reports_full_tokens_and_todays_working_spans() {
    let mut s = Scene::new("tt-st-live");
    noon(&mut s);
    let (_, sid, mut agent) = s.launch_as("Build statistics lanes", Some("claude"));

    // Attach the agent's own session id via a SessionEvent and record turns:
    // one from yesterday (counts in session tokens, excluded from today's spans)
    // and one completed turn today.
    let yesterday_start = Time::new(s.now - 26 * 3_600_000).unwrap();
    let yesterday_end = Time::new(s.now - 25 * 3_600_000).unwrap();
    let t1_start = Time::new(s.now - 600_000).unwrap();
    let t1_end = Time::new(s.now - 300_000).unwrap();
    let t_y = Tokens {
        input: Some(1_000),
        output: Some(100),
        cache_read: Some(0),
        cache_write: Some(0),
        reasoning: None,
        total: 1_100,
    };
    let t_1 = Tokens {
        input: Some(200),
        output: Some(50),
        cache_read: Some(400),
        cache_write: Some(30),
        reasoning: None,
        total: 680,
    };
    let mut total = t_y.clone();
    total.add(&t_1);
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![UsageSession {
            agent: "claude".into(),
            session: "s-live".into(),
            terminal: None,
            folder: None,
            project: Some(s.project),
            models: vec!["claude-opus-4-6".into()],
            first: yesterday_start,
            last: t1_end,
            tokens: total.clone(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: t1_end,
            turns: vec![
                UsageTurn {
                    time: yesterday_start,
                    end: yesterday_end,
                    model: Some("claude-opus-4-6".into()),
                    sub_agent: false,
                    tokens: t_y,
                    writes: vec![],
                },
                UsageTurn {
                    time: t1_start,
                    end: t1_end,
                    model: Some("claude-opus-4-6".into()),
                    sub_agent: false,
                    tokens: t_1,
                    writes: vec![],
                },
            ],
            more_turns: 0,
            waits: vec![],
            worker: false,
        }],
        ..Default::default()
    });

    // Finish turn 1 while naming resume = "s-live" so the live session links to its usage.
    agent
        .c
        .call::<call::SessionEvent>(&SessionEvent {
            id: "ev-finish-1".into(),
            turn: None,
            subagent: false,
            event: Said::TurnFinished {
                answer: Some("First turn done.".into()),
            },
            resume: Some("s-live".into()),
        })
        .unwrap()
        .unwrap();
    s.w.sync();

    let read_now = |s: &mut Scene| -> UsageNow {
        let view = s.w.ok::<call::UsageRead>(&ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from: None,
            to: None,
        });
        view.now.into_iter().find(|n| n.session == sid).unwrap()
    };

    // At prompt: full session Tokens (including yesterday) and only today's closed span.
    let at_prompt = read_now(&mut s);
    assert_eq!(at_prompt.state, NowState::Prompt);
    assert_eq!(at_prompt.tokens, total);
    assert_eq!(
        at_prompt.spans,
        vec![UsageSpan {
            start: t1_start,
            end: Some(t1_end),
        }]
    );

    // Start turn 2: now Working with an open span (`end: None`) appended after turn 1.
    s.tick(120_000);
    let t2_start = Time::new(s.now).unwrap();
    agent.begin();
    s.w.sync();

    let working = read_now(&mut s);
    assert_eq!(working.state, NowState::Working);
    assert_eq!(working.tokens, total);
    assert_eq!(
        working.spans,
        vec![
            UsageSpan {
                start: t1_start,
                end: Some(t1_end),
            },
            UsageSpan {
                start: t2_start,
                end: None,
            },
        ]
    );
}

#[test]
fn usage_read_honours_day_week_month_and_custom_from_to_ranges() {
    let mut s = Scene::new("tt-st-range");
    noon(&mut s);
    const DAY_MS: u64 = 86_400_000;
    let p = s.project;

    let now = s.now;
    let make_day_session = |id: &str, days_ago: u64, total: u64| {
        let t = Time::new(now - days_ago * DAY_MS).unwrap();
        let tokens = Tokens {
            input: Some(total),
            output: Some(0),
            total,
            ..Tokens::default()
        };
        UsageSession {
            agent: "claude".into(),
            session: id.into(),
            terminal: None,
            folder: None,
            project: Some(p),
            models: vec!["claude-o".into()],
            first: t,
            last: t,
            tokens: tokens.clone(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: t,
            turns: vec![UsageTurn {
                time: t,
                end: t,
                model: Some("claude-o".into()),
                sub_agent: false,
                tokens,
                writes: vec![],
            }],
            more_turns: 0,
            waits: vec![],
            worker: false,
        }
    };

    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![
            make_day_session("s0", 0, 100),
            make_day_session("s3", 3, 200),
            make_day_session("s20", 20, 300),
            make_day_session("s42", 42, 400),
        ],
        ..Default::default()
    });

    let base_now = s.now;
    let d = |ago: i64| {
        let ms = (base_now as i64 + ago * DAY_MS as i64) as u64;
        day(ms)
    };
    let read_range = |s: &mut Scene, from: Option<String>, to: Option<String>| {
        s.w.ok::<call::UsageRead>(&ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from,
            to,
        })
    };

    // Default read (no from/to): last 30 days in `days` (excludes 42 days ago).
    let default = read_range(&mut s, None, None);
    let default_days: Vec<&str> = default.days.iter().map(|x| x.day.as_str()).collect();
    assert_eq!(default_days, vec![d(-20), d(-3), d(0)]);

    // Single Day slice: returns only that day and its session.
    let one_day = read_range(&mut s, Some(d(-3)), Some(d(-3)));
    assert_eq!(one_day.period.from, d(-3));
    assert_eq!(one_day.period.to, d(-3));
    assert_eq!(one_day.days.len(), 1);
    assert_eq!(one_day.days[0].day, d(-3));
    assert_eq!(one_day.days[0].tokens.total, 200);
    assert_eq!(
        one_day
            .sessions
            .iter()
            .map(|x| x.session.as_str())
            .collect::<Vec<_>>(),
        vec!["s3"]
    );

    // Current Week extending past today (e.g. Mon..Sun when today is Wed): accepted without error.
    let this_week = read_range(&mut s, Some(d(-2)), Some(d(4)));
    assert_eq!(this_week.period.from, d(-2));
    assert_eq!(this_week.period.to, d(4));
    assert_eq!(
        this_week
            .days
            .iter()
            .map(|x| x.day.as_str())
            .collect::<Vec<_>>(),
        vec![d(0)]
    );

    // Custom multi-month range longer than 31 days (43 days): returns all 4 days and sessions.
    let wide = read_range(&mut s, Some(d(-42)), Some(d(0)));
    assert_eq!(wide.period.from, d(-42));
    assert_eq!(wide.period.to, d(0));
    assert_eq!(
        wide.days.iter().map(|x| x.day.as_str()).collect::<Vec<_>>(),
        vec![d(-42), d(-20), d(-3), d(0)]
    );
    assert_eq!(
        wide.sessions
            .iter()
            .map(|x| x.session.as_str())
            .collect::<Vec<_>>(),
        vec!["s42", "s20", "s3", "s0"]
    );

    // Historical custom sub-range: returns only the sliced days and sessions.
    let mid = read_range(&mut s, Some(d(-42)), Some(d(-20)));
    assert_eq!(
        mid.days.iter().map(|x| x.day.as_str()).collect::<Vec<_>>(),
        vec![d(-42), d(-20)]
    );
    assert_eq!(
        mid.sessions
            .iter()
            .map(|x| x.session.as_str())
            .collect::<Vec<_>>(),
        vec!["s42", "s20"]
    );

    assert_eq!(wide.more_sessions, None);
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: (0..502)
            .map(|i| make_day_session(&format!("range-{i}"), i % 43, 1))
            .collect(),
        ..Default::default()
    });
    // The four original sessions remain in the store alongside these 502.
    let limited = read_range(&mut s, Some(d(-42)), Some(d(0)));
    assert_eq!(limited.sessions.len(), 500);
    assert_eq!(limited.more_sessions, Some(6));
    assert_eq!(limited.projects[0].sessions, 506);
    assert_eq!(
        limited.days.iter().map(|d| d.tokens.total).sum::<u64>(),
        1502
    );

    // Invalid ranges are refused cleanly.
    for bad in [
        (Some(d(0)), Some(d(-3))),
        (Some("not-a-date".into()), Some(d(0))),
        (Some("2020-01-01".into()), Some("2020-01-31".into())),
    ] {
        let err = s.w.refused::<call::UsageRead>(&ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from: bad.0,
            to: bad.1,
        });
        assert_eq!(err.code, Code::Invalid);
    }
}

fn write_real_price_cache(data_dir: &Path, fetched_at: u64) {
    let cache = json!({
        "fetched_at": fetched_at,
        "models": {
            "gemini/gemini-4-neon": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_read_input_token_cost": 0.1e-6
            },
            "vertex_ai/gemini-4-neon": {
                "input_cost_per_token": 9e-6,
                "output_cost_per_token": 9e-6
            },
            "vertex_ai/gemini-4-hydrogen": {
                "input_cost_per_token": 1.5e-6,
                "output_cost_per_token": 6e-6
            },
            "claude-opus-5-5": {
                "input_cost_per_token": 5e-6,
                "output_cost_per_token": 25e-6
            },
            "gpt-6.2-astra": {
                "input_cost_per_token": 2e-6,
                "output_cost_per_token": 10e-6
            }
        }
    });
    fs::write(
        data_dir.join("model-prices.json"),
        serde_json::to_vec(&cache).unwrap(),
    )
    .unwrap();
}

#[test]
fn consolidates_effort_and_tiered_model_variants_and_prices_from_real_cache_shape() {
    let data = Folder::new("tt-st-consolidate");
    let now_seed = common::wall_ms();
    write_real_price_cache(&data.0, now_seed);
    let core = common::Core::start(&data.0);
    let mut s = Scene::on(core, data);
    noon(&mut s);
    let p1 = s.project;
    let p2 = s.project("second");
    let at = |offset_ms: u64| Time::new(s.now - 3_600_000 + offset_ms).unwrap();

    let tok = |input: u64, output: u64, cache_read: u64| Tokens {
        input: Some(input),
        output: Some(output),
        cache_read: Some(cache_read),
        cache_write: None,
        reasoning: None,
        total: input + output + cache_read,
    };
    let make_turn = |off: u64, model: Option<&str>, sub_agent: bool, tokens: Tokens| UsageTurn {
        time: at(off),
        end: at(off + 1_000),
        model: model.map(str::to_owned),
        sub_agent,
        tokens,
        writes: vec![],
    };
    let make_session = |agent: &str, id: &str, project: ProjectId, turns: Vec<UsageTurn>| {
        let mut total = Tokens::default();
        let mut sub_agents = Tokens::default();
        let mut models = Vec::new();
        for t in &turns {
            total.add(&t.tokens);
            if t.sub_agent {
                sub_agents.add(&t.tokens);
            }
            if let Some(m) = &t.model
                && !models.contains(m)
            {
                models.push(m.clone());
            }
        }
        UsageSession {
            agent: agent.into(),
            session: id.into(),
            terminal: None,
            folder: None,
            project: Some(project),
            models,
            first: turns.first().map_or(at(0), |t| t.time),
            last: turns.last().map_or(at(0), |t| t.end),
            tokens: total,
            sub_agents,
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: at(0),
            turns,
            more_turns: 0,
            waits: vec![],
            worker: false,
        }
    };

    // gemini-4-neon at gemini/gemini-4-neon: $1/M in, $4/M out, $0.1/M cache_read.
    // 3 variants in p1 (medium + xhigh + high sub-agent):
    //   1_000_000 + 2_000_000 + 500_000 = 3_500_000 in ($3.50)
    //   100_000 + 200_000 + 50_000      =   350_000 out ($1.40)
    //   1_000_000 + 0 + 0               = 1_000_000 cr  ($0.10) => $5.00 total.
    // gemini-4-hydrogen-tiered-high -> gemini-4-hydrogen via vertex_ai/gemini-4-hydrogen:
    //   1_000_000 in ($1.50) + 100_000 out ($0.60) => $2.10.
    // Session agy-1 total value = $7.10.
    let agy_p1 = make_session(
        "agy",
        "agy-1",
        p1,
        vec![
            make_turn(
                0,
                Some("gemini-4-neon-medium"),
                false,
                tok(1_000_000, 100_000, 1_000_000),
            ),
            make_turn(
                2_000,
                Some("gemini-4-neon-xhigh"),
                true,
                tok(2_000_000, 200_000, 0),
            ),
            make_turn(
                4_000,
                Some("gemini-4-neon-high"),
                true,
                tok(500_000, 50_000, 0),
            ),
            make_turn(
                6_000,
                Some("gemini-4-hydrogen-tiered-high"),
                false,
                tok(1_000_000, 100_000, 0),
            ),
        ],
    );
    // p2 has gemini-4-neon-high ($1.40), unpriced gemini-4-carbon-high, and a model-less turn.
    let agy_p2 = make_session(
        "agy",
        "agy-2",
        p2,
        vec![
            make_turn(
                8_000,
                Some("gemini-4-neon-high"),
                false,
                tok(1_000_000, 100_000, 0),
            ),
            make_turn(
                10_000,
                Some("gemini-4-carbon-high"),
                false,
                tok(200_000, 50_000, 0),
            ),
            make_turn(12_000, None, false, tok(100_000, 10_000, 0)),
        ],
    );
    // Non-effort ids stay untouched and price via bare keys.
    let claude_p1 = make_session(
        "claude",
        "cl-1",
        p1,
        vec![make_turn(
            14_000,
            Some("claude-opus-5-5"),
            false,
            tok(1_000_000, 100_000, 0),
        )],
    );
    let codex_p1 = make_session(
        "codex",
        "cx-1",
        p1,
        vec![make_turn(
            16_000,
            Some("gpt-6.2-astra"),
            false,
            tok(1_000_000, 100_000, 0),
        )],
    );

    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![agy_p1, agy_p2, claude_p1, codex_p1],
        ..Default::default()
    });

    let today = day(s.now);
    let overview = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: None,
        from: Some(today.clone()),
        to: Some(today.clone()),
    });

    // No effort-suffixed or tiered Antigravity model ids appear in days.
    let agy_p1_days: Vec<_> = overview
        .days
        .iter()
        .filter(|d| d.agent == "agy" && d.project == Some(p1))
        .collect();
    assert_eq!(agy_p1_days.len(), 2, "{agy_p1_days:?}");
    let neon_p1 = agy_p1_days
        .iter()
        .find(|d| d.model.as_deref() == Some("gemini-4-neon"))
        .unwrap();
    assert_eq!(neon_p1.tokens.total, 4_850_000);
    assert_eq!(neon_p1.sub_agents.total, 2_750_000);
    // Uses `gemini/gemini-4-neon` ($5.00), not `vertex_ai/gemini-4-neon`.
    assert!((neon_p1.value_usd.unwrap() - 5.0).abs() < 1e-9);

    let hydro_p1 = agy_p1_days
        .iter()
        .find(|d| d.model.as_deref() == Some("gemini-4-hydrogen"))
        .unwrap();
    assert_eq!(hydro_p1.tokens.total, 1_100_000);
    // Falls back to `vertex_ai/gemini-4-hydrogen` ($2.10).
    assert!((hydro_p1.value_usd.unwrap() - 2.1).abs() < 1e-9);

    // Project 2 rows: gemini-4-neon priced, gemini-4-carbon consolidated & unpriced, None unpriced.
    let agy_p2_days: Vec<_> = overview
        .days
        .iter()
        .filter(|d| d.agent == "agy" && d.project == Some(p2))
        .collect();
    assert_eq!(agy_p2_days.len(), 3, "{agy_p2_days:?}");
    let neon_p2 = agy_p2_days
        .iter()
        .find(|d| d.model.as_deref() == Some("gemini-4-neon"))
        .unwrap();
    assert!((neon_p2.value_usd.unwrap() - 1.4).abs() < 1e-9);
    let carbon_p2 = agy_p2_days
        .iter()
        .find(|d| d.model.as_deref() == Some("gemini-4-carbon"))
        .unwrap();
    assert_eq!(carbon_p2.tokens.total, 250_000);
    assert_eq!(carbon_p2.value_usd, None);
    let none_p2 = agy_p2_days.iter().find(|d| d.model.is_none()).unwrap();
    assert_eq!(none_p2.value_usd, None);

    // Claude and Codex non-effort ids remain untouched and price via bare keys.
    let cl_day = overview
        .days
        .iter()
        .find(|d| d.agent == "claude" && d.model.as_deref() == Some("claude-opus-5-5"))
        .unwrap();
    assert!((cl_day.value_usd.unwrap() - 7.5).abs() < 1e-9);
    let cx_day = overview
        .days
        .iter()
        .find(|d| d.agent == "codex" && d.model.as_deref() == Some("gpt-6.2-astra"))
        .unwrap();
    assert!((cx_day.value_usd.unwrap() - 3.0).abs() < 1e-9);

    // Sessions consolidate `models`, `turns[*].model`, and `value_usd`.
    let s1 = overview
        .sessions
        .iter()
        .find(|x| x.session == "agy-1")
        .unwrap();
    assert_eq!(s1.models, vec!["gemini-4-neon", "gemini-4-hydrogen"]);
    assert!(s1.turns.iter().all(|t| matches!(
        t.model.as_deref(),
        Some("gemini-4-neon" | "gemini-4-hydrogen")
    )));
    assert!((s1.value_usd.unwrap() - 7.1).abs() < 1e-9);

    let s2 = overview
        .sessions
        .iter()
        .find(|x| x.session == "agy-2")
        .unwrap();
    assert_eq!(s2.models, vec!["gemini-4-neon", "gemini-4-carbon"]);
    assert_eq!(s2.value_usd, None);

    // Project view consolidates sub-agent models too.
    let proj_view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: Some(p1),
        from: Some(today.clone()),
        to: Some(today),
    });
    let spent = proj_view
        .project
        .as_ref()
        .unwrap()
        .sessions
        .iter()
        .find(|x| x.session == "agy-1")
        .unwrap();
    assert!(!spent.sub_agents.is_empty());
    assert!(
        spent
            .sub_agents
            .iter()
            .all(|sub| sub.models == vec!["gemini-4-neon"])
    );

    // Stored SQLite rows stay untouched (merge happens at read time).
    let db_path = s.data.0.join("core.db");
    drop(s.w);
    s.core.stop();
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let stored_json: String = conn
        .query_row(
            "SELECT data FROM usage_sessions WHERE agent='agy' AND session='agy-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let stored: UsageSession = serde_json::from_str(&stored_json).unwrap();
    assert_eq!(
        stored.models,
        vec![
            "gemini-4-neon-medium",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-high",
            "gemini-4-hydrogen-tiered-high",
        ]
    );
}

#[cfg(unix)]
#[test]
fn live_choices_consolidate_single_effort_and_tiered_ids_without_prices() {
    use align52_proto::DetectAgents;
    use std::os::unix::fs::PermissionsExt;

    let data = Folder::new("tt-st-live-choices");
    let home = data.0.join("home");
    let bin = home.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    let fixtures_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/choices");
    let agy_bin = bin.join("agy");
    fs::write(
        &agy_bin,
        format!(
            "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"1.5.11\" ;;\n  models) cat '{}' ;;\n  --help) cat '{}' ;;\n  *) exit 0 ;;\nesac\n",
            fixtures_dir.join("agy-models.txt").display(),
            fixtures_dir.join("agy-help.txt").display()
        ),
    )
    .unwrap();
    let mut perms = fs::metadata(&agy_bin).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&agy_bin, perms).unwrap();

    let path_env = bin.to_string_lossy().into_owned();
    let core = common::Core::start_env(&data.0, &[], &[("PATH", &path_env)]);
    let mut s = Scene::on(core, data);
    noon(&mut s);

    s.w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["agy".into()]),
        unchecked: false,
    });
    s.w.until("agy live choices loaded", |m| {
        m.agents
            .get("agy")
            .and_then(|a| a.choices.as_ref())
            .is_some()
    });

    let p = s.project;
    let t = Time::new(s.now - 60_000).unwrap();
    let tok = Tokens {
        input: Some(100),
        output: Some(50),
        total: 150,
        ..Tokens::default()
    };
    let turn = |off: u64, model: &str| UsageTurn {
        time: Time::new(t.get() + off).unwrap(),
        end: Time::new(t.get() + off + 500).unwrap(),
        model: Some(model.into()),
        sub_agent: false,
        tokens: tok.clone(),
        writes: vec![],
    };
    // No price cache and no sibling variants for carbon or hydrogen: live choices
    // alone must strip `-high` and reduce `-tiered-high` -> `gemini-4-hydrogen`,
    // while leaving `gemini-pro-orchestrator-neon` untouched.
    let turns = vec![
        turn(0, "gemini-4-carbon-high"),
        turn(1_000, "gemini-4-hydrogen-tiered-high"),
        turn(2_000, "gemini-pro-orchestrator-neon"),
    ];
    let mut total = Tokens::default();
    for x in &turns {
        total.add(&x.tokens);
    }
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![UsageSession {
            agent: "agy".into(),
            session: "agy-live".into(),
            terminal: None,
            folder: None,
            project: Some(p),
            models: vec![
                "gemini-4-carbon-high".into(),
                "gemini-4-hydrogen-tiered-high".into(),
                "gemini-pro-orchestrator-neon".into(),
            ],
            first: t,
            last: Time::new(t.get() + 2_500).unwrap(),
            tokens: total,
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: t,
            turns,
            more_turns: 0,
            waits: vec![],
            worker: false,
        }],
        ..Default::default()
    });

    let today = day(s.now);
    let view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: None,
        from: Some(today.clone()),
        to: Some(today),
    });
    let mut models: Vec<String> = view
        .days
        .iter()
        .filter(|d| d.agent == "agy")
        .filter_map(|d| d.model.clone())
        .collect();
    models.sort();
    assert_eq!(
        models,
        vec![
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-pro-orchestrator-neon",
        ]
    );
    assert_eq!(
        view.sessions[0].models,
        vec![
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-pro-orchestrator-neon",
        ]
    );
}

#[test]
fn excludes_codex_auto_review_from_all_statistics_while_keeping_limits_and_stored_rows() {
    let data = Folder::new("tt-st-auto-review");
    let now_seed = common::wall_ms();
    write_real_price_cache(&data.0, now_seed);
    let core = common::Core::start(&data.0);
    let mut s = Scene::on(core, data);
    noon(&mut s);
    let p1 = s.project;
    let p2 = s.project("review-only");
    const DAY_MS: u64 = 86_400_000;
    let at_today = |off: u64| Time::new(s.now - 3_600_000 + off).unwrap();
    let at_yesterday = |off: u64| Time::new(s.now - DAY_MS - 3_600_000 + off).unwrap();

    let tok = |input: u64, output: u64| Tokens {
        input: Some(input),
        output: Some(output),
        cache_read: Some(0),
        cache_write: Some(0),
        reasoning: Some(0),
        total: input + output,
    };
    let real_tokens = tok(1_000_000, 100_000); // 1_100_000 total, $3.00 at gpt-6.2-astra
    let review_tokens = tok(500_000, 50_000); // 550_000 total, excluded everywhere
    let mut mixed_total = real_tokens.clone();
    mixed_total.add(&review_tokens);

    let mixed_session = UsageSession {
        agent: "codex".into(),
        session: "cx-mixed".into(),
        terminal: None,
        folder: None,
        project: Some(p1),
        models: vec!["gpt-6.2-astra".into(), "codex-auto-review".into()],
        first: at_today(0),
        last: at_today(5_000),
        tokens: mixed_total,
        sub_agents: review_tokens.clone(),
        agent_cost_usd: None,
        value_usd: None,
        known: Known::Measured,
        note: None,
        unread: 0,
        read: at_today(5_000),
        turns: vec![
            UsageTurn {
                time: at_today(0),
                end: at_today(2_000),
                model: Some("gpt-6.2-astra".into()),
                sub_agent: false,
                tokens: real_tokens.clone(),
                writes: vec![],
            },
            UsageTurn {
                time: at_today(3_000),
                end: at_today(5_000),
                model: Some("codex-auto-review".into()),
                sub_agent: true,
                tokens: review_tokens.clone(),
                writes: vec![],
            },
        ],
        more_turns: 0,
        waits: vec![],
        worker: false,
    };

    let review_only_today = UsageSession {
        agent: "codex".into(),
        session: "cx-review-today".into(),
        terminal: None,
        folder: None,
        project: Some(p2),
        models: vec!["codex-auto-review".into()],
        first: at_today(6_000),
        last: at_today(7_000),
        tokens: review_tokens.clone(),
        sub_agents: review_tokens.clone(),
        agent_cost_usd: None,
        value_usd: None,
        known: Known::Measured,
        note: None,
        unread: 0,
        read: at_today(7_000),
        turns: vec![UsageTurn {
            time: at_today(6_000),
            end: at_today(7_000),
            model: Some("codex-auto-review".into()),
            sub_agent: true,
            tokens: review_tokens.clone(),
            writes: vec![],
        }],
        more_turns: 0,
        waits: vec![],
        worker: false,
    };

    // Yesterday's auto-review turn must not appear in `instrument.previous`.
    let review_only_yesterday = UsageSession {
        agent: "codex".into(),
        session: "cx-review-prev".into(),
        terminal: None,
        folder: None,
        project: Some(p1),
        models: vec!["codex-auto-review".into()],
        first: at_yesterday(0),
        last: at_yesterday(1_000),
        tokens: review_tokens.clone(),
        sub_agents: review_tokens.clone(),
        agent_cost_usd: None,
        value_usd: None,
        known: Known::Measured,
        note: None,
        unread: 0,
        read: at_yesterday(1_000),
        turns: vec![UsageTurn {
            time: at_yesterday(0),
            end: at_yesterday(1_000),
            model: Some("codex-auto-review".into()),
            sub_agent: true,
            tokens: review_tokens,
            writes: vec![],
        }],
        more_turns: 0,
        waits: vec![],
        worker: false,
    };

    let limit_read = Time::new(s.now - 10_000).unwrap();
    let limit_resets = Time::new(s.now + 3_600_000).unwrap();
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![mixed_session, review_only_today, review_only_yesterday],
        limits: vec![AgentLimits {
            account: None,
            current: false,
            agent: "codex".into(),
            plan: Some("pro".into()),
            limited: Some(false),
            windows: vec![UsageLimit {
                kind: LimitKind::FiveHour,
                name: "codex".into(),
                state: LimitState::Used {
                    percent: 42.0,
                    resets: Some(limit_resets),
                },
                read: limit_read,
                source: LimitSource::Rollout,
                elsewhere: None,
            }],
            reading: false,
            provider: None,
        }],
        ..Default::default()
    });

    let today = day(s.now);
    let view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: None,
        from: Some(today.clone()),
        to: Some(today.clone()),
    });

    // Days: only `gpt-6.2-astra` in p1, zero sub_agents, full API value ($3.00).
    assert_eq!(view.days.len(), 1, "{:?}", view.days);
    assert_eq!(view.days[0].model.as_deref(), Some("gpt-6.2-astra"));
    assert_eq!(view.days[0].tokens.total, 1_100_000);
    assert_eq!(view.days[0].sub_agents.total, 0);
    assert!((view.days[0].value_usd.unwrap() - 3.0).abs() < 1e-9);

    // Sessions: only `cx-mixed`, with auto-review tokens/models/turns stripped and priced ($3.00).
    assert_eq!(view.sessions.len(), 1, "{:?}", view.sessions);
    let sess = &view.sessions[0];
    assert_eq!(sess.session, "cx-mixed");
    assert_eq!(sess.tokens, real_tokens);
    assert_eq!(sess.sub_agents.total, 0);
    assert_eq!(sess.models, vec!["gpt-6.2-astra"]);
    assert_eq!(sess.turns.len(), 1);
    assert_eq!(sess.turns[0].model.as_deref(), Some("gpt-6.2-astra"));
    assert!((sess.value_usd.unwrap() - 3.0).abs() < 1e-9);

    // Projects: only p1 counted; p2 (auto-review only) absent.
    assert_eq!(view.projects.len(), 1, "{:?}", view.projects);
    assert_eq!(view.projects[0].project, Some(p1));
    assert_eq!(view.projects[0].tokens.total, 1_100_000);
    assert_eq!(view.projects[0].sub_agents.total, 0);
    assert_eq!(view.projects[0].sessions, 1);

    // Instrument: yesterday's auto-review excluded from `previous`; `hours` and `areas` exclude it.
    let inst = view.instrument.as_ref().unwrap();
    assert_eq!(inst.previous, 0);
    let hours_sum: u64 = inst.hours.get("codex").map(|h| h.iter().sum()).unwrap_or(0);
    assert_eq!(hours_sum, 1_100_000);
    let areas_sum: f64 = inst
        .areas
        .iter()
        .filter_map(|a| a.by_agent.get("codex"))
        .sum();
    assert!((areas_sum - 1_100_000.0).abs() < 1e-6);

    // Project view for p1 excludes auto-review sub-agent too.
    let proj_view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: Some(p1),
        from: Some(today.clone()),
        to: Some(today),
    });
    let spent = &proj_view.project.as_ref().unwrap().sessions[0];
    assert_eq!(spent.tokens.total, 1_100_000);
    assert_eq!(spent.main.total, 1_100_000);
    assert!(spent.sub_agents.is_empty());

    // Limits stay untouched.
    let codex_limits = view.limits.iter().find(|l| l.agent == "codex").unwrap();
    assert_eq!(
        codex_limits.windows[0].state,
        LimitState::Used {
            percent: 42.0,
            resets: Some(limit_resets),
        }
    );

    // Stored SQLite rows remain intact (exclusion is read-time only).
    let db_path = s.data.0.join("core.db");
    drop(s.w);
    s.core.stop();
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let stored_json: String = conn
        .query_row(
            "SELECT data FROM usage_sessions WHERE agent='codex' AND session='cx-mixed'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let stored: UsageSession = serde_json::from_str(&stored_json).unwrap();
    assert_eq!(stored.tokens.total, 1_650_000);
    assert_eq!(stored.models, vec!["gpt-6.2-astra", "codex-auto-review"]);
    let stored_review_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM usage_sessions WHERE agent='codex' AND session='cx-review-today'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored_review_count, 1);
}

#[cfg(unix)]
#[test]
fn keeps_known_third_party_models_whole_under_claude_and_prices_cross_provider_only_on_agreement() {
    use align52_proto::DetectAgents;
    use std::os::unix::fs::PermissionsExt;

    let data = Folder::new("tt-st-third-party");
    let home = data.0.join("home");
    let bin = home.join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    let fixtures_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/choices");
    let catalog_dir = home.join(".claude/cache/model-catalog");
    fs::create_dir_all(&catalog_dir).unwrap();
    fs::copy(
        fixtures_dir.join("claude-model-catalog-cc.json"),
        catalog_dir.join("acct-cc.json"),
    )
    .unwrap();
    let claude_bin = bin.join("claude");
    fs::write(
        &claude_bin,
        format!(
            "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"2.1.340 (Claude Code)\" ;;\n  auth) echo '{{\"loggedIn\":true,\"email\":\"test@example.com\"}}' ;;\n  --help) cat '{}' ;;\n  *) exit 0 ;;\nesac\n",
            fixtures_dir.join("claude-help.txt").display()
        ),
    )
    .unwrap();
    let mut perms = fs::metadata(&claude_bin).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&claude_bin, perms).unwrap();

    // Real-cache-shaped `model-prices.json` with Qwen and DeepSeek entries
    // outside Claude's own `anthropic/` prefix, including disagreeing entries.
    let cache = json!({
        "fetched_at": common::wall_ms(),
        "models": {
            "dashscope/qwen3-max": {
                "input_cost_per_token": 1.2e-6,
                "output_cost_per_token": 6.0e-6
            },
            "deepseek/deepseek-chat": {
                "input_cost_per_token": 0.28e-6,
                "output_cost_per_token": 0.42e-6,
                "cache_read_input_token_cost": 0.028e-6
            },
            "openrouter/deepseek/deepseek-chat": {
                "input_cost_per_token": 0.28e-6,
                "output_cost_per_token": 0.42e-6,
                "cache_read_input_token_cost": 0.028e-6
            },
            "deepseek/deepseek-disagree": {
                "input_cost_per_token": 0.5e-6,
                "output_cost_per_token": 2.0e-6
            },
            "azure_ai/deepseek-disagree": {
                "input_cost_per_token": 0.9e-6,
                "output_cost_per_token": 2.0e-6
            }
        }
    });
    fs::write(
        data.0.join("model-prices.json"),
        serde_json::to_vec(&cache).unwrap(),
    )
    .unwrap();

    let path_env = bin.to_string_lossy().into_owned();
    let core = common::Core::start_env(&data.0, &[], &[("PATH", &path_env)]);
    let mut s = Scene::on(core, data);
    noon(&mut s);

    s.w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["claude".into()]),
        unchecked: false,
    });
    s.w.until("claude live choices loaded with max effort", |m| {
        m.agents
            .get("claude")
            .and_then(|a| a.choices.as_ref())
            .is_some()
    });

    let p = s.project;
    let at = |off: u64| Time::new(s.now - 60_000 + off).unwrap();
    let make = |id: &str, off: u64, model: &str, input: u64, output: u64, cache_read: u64| {
        let tokens = Tokens {
            input: Some(input),
            output: Some(output),
            cache_read: Some(cache_read),
            cache_write: None,
            reasoning: None,
            total: input + output + cache_read,
        };
        UsageSession {
            agent: "claude".into(),
            session: id.into(),
            terminal: None,
            folder: None,
            project: Some(p),
            models: vec![model.into()],
            first: at(off),
            last: at(off + 1_000),
            tokens: tokens.clone(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: at(off + 1_000),
            turns: vec![UsageTurn {
                time: at(off),
                end: at(off + 1_000),
                model: Some(model.into()),
                sub_agent: false,
                tokens,
                writes: vec![],
            }],
            more_turns: 0,
            waits: vec![],
            worker: false,
        }
    };

    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![
            // qwen3-max: ends in Claude's effort level "max", must stay whole & price ($1.20 + $0.60 = $1.80).
            make("s-qwen", 0, "qwen3-max", 1_000_000, 100_000, 0),
            // deepseek-chat: agreeing cross-provider entries ($0.28 + $0.42 + $0.028 = $0.728).
            make(
                "s-ds",
                2_000,
                "deepseek-chat",
                1_000_000,
                1_000_000,
                1_000_000,
            ),
            // deepseek-disagree: disagreeing provider entries -> stays whole, value_usd is None.
            make("s-dis", 4_000, "deepseek-disagree", 1_000_000, 100_000, 0),
        ],
        ..Default::default()
    });

    let today = day(s.now);
    let view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: Some(today.clone()),
        zone: 0,
        refresh: false,
        project: None,
        from: Some(today.clone()),
        to: Some(today),
    });

    let day_of = |model: &str| {
        view.days
            .iter()
            .find(|d| d.agent == "claude" && d.model.as_deref() == Some(model))
            .unwrap_or_else(|| panic!("missing day row for {model} in {:?}", view.days))
    };
    assert!((day_of("qwen3-max").value_usd.unwrap() - 1.8).abs() < 1e-9);
    assert!((day_of("deepseek-chat").value_usd.unwrap() - 0.728).abs() < 1e-9);
    assert_eq!(day_of("deepseek-disagree").value_usd, None);

    let sess_of = |id: &str| view.sessions.iter().find(|x| x.session == id).unwrap();
    assert_eq!(sess_of("s-qwen").models, vec!["qwen3-max"]);
    assert!((sess_of("s-qwen").value_usd.unwrap() - 1.8).abs() < 1e-9);
    assert_eq!(sess_of("s-ds").models, vec!["deepseek-chat"]);
    assert!((sess_of("s-ds").value_usd.unwrap() - 0.728).abs() < 1e-9);
    assert_eq!(sess_of("s-dis").models, vec!["deepseek-disagree"]);
    assert_eq!(sess_of("s-dis").value_usd, None);
}

#[test]
fn backfills_older_antigravity_opencode_and_codex_histories_without_double_counting() {
    fn pb_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }
    fn pb_field_varint(out: &mut Vec<u8>, field: u32, v: u64) {
        pb_varint(out, u64::from(field) << 3);
        pb_varint(out, v);
    }
    fn pb_field_bytes(out: &mut Vec<u8>, field: u32, data: &[u8]) {
        pb_varint(out, ((field as u64) << 3) | 2);
        pb_varint(out, data.len() as u64);
        out.extend_from_slice(data);
    }
    fn pb_ts(secs: u64) -> Vec<u8> {
        let mut out = Vec::new();
        pb_field_varint(&mut out, 1, secs);
        out
    }
    fn agy_step_meta(
        created_s: u64,
        completed_s: u64,
        model_enum: u64,
        input: u64,
        output: u64,
        cache_read: u64,
        reasoning: u64,
    ) -> Vec<u8> {
        let mut usage = Vec::new();
        pb_field_varint(&mut usage, 1, model_enum);
        pb_field_varint(&mut usage, 2, input);
        pb_field_varint(&mut usage, 3, output);
        pb_field_varint(&mut usage, 5, cache_read);
        pb_field_varint(&mut usage, 9, reasoning);
        pb_field_varint(&mut usage, 10, output.saturating_sub(reasoning));
        let mut meta = Vec::new();
        pb_field_bytes(&mut meta, 1, &pb_ts(created_s));
        pb_field_bytes(&mut meta, 7, &pb_ts(completed_s));
        pb_field_bytes(&mut meta, 9, &usage);
        pb_field_varint(&mut meta, 11, model_enum);
        meta
    }
    fn agy_gen_meta(model_enum: u64, model: &str) -> Vec<u8> {
        let mut inner = Vec::new();
        pb_field_varint(&mut inner, 3, model_enum);
        pb_field_bytes(&mut inner, 19, model.as_bytes());
        let mut outer = Vec::new();
        pb_field_bytes(&mut outer, 1, &inner);
        outer
    }

    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/usage");
    let data = Folder::new("tt-st-history");
    let home = data.0.join("home");
    let project_dir = data.0.join("app");
    fs::create_dir_all(&project_dir).unwrap();
    let project_str = project_dir.to_string_lossy().into_owned();

    // Fix clock to 2026-12-09T12:00:00Z so June..Dec 2026 all sit cleanly inside retained months.
    let dec9_noon = 1_796_817_600_000u64; // 2026-12-09T12:00:00Z

    // Price cache with Gemini, DeepSeek, and GPT-6.2-Astra rates.
    let cache = json!({
        "fetched_at": dec9_noon,
        "models": {
            "gemini/gemini-3.8-flash": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_read_input_token_cost": 0.1e-6
            },
            "gemini/gemini-4-neon": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_read_input_token_cost": 0.1e-6
            },
            "deepseek/deepseek-chat": {
                "input_cost_per_token": 0.5e-6,
                "output_cost_per_token": 2.0e-6,
                "cache_read_input_token_cost": 0.1e-6,
                "cache_creation_input_token_cost": 0.5e-6
            },
            "gpt-6.2-astra": {
                "input_cost_per_token": 2e-6,
                "output_cost_per_token": 10e-6,
                "cache_read_input_token_cost": 0.2e-6
            }
        }
    });
    fs::write(
        data.0.join("model-prices.json"),
        serde_json::to_vec(&cache).unwrap(),
    )
    .unwrap();

    // --- 1. Antigravity: old pre-token transcript (2026-08-26) + DB, AND newer tokenized transcript (2026-12-08) + DB ---
    let agy_root = home.join(".gemini/antigravity-cli");
    let agy_conv = agy_root.join("conversations");
    let agy_brain = agy_root.join("brain");
    fs::create_dir_all(&agy_conv).unwrap();

    let project_uri = format!("file://{}", project_str.replace('\\', "/"));
    let sum_db = rusqlite::Connection::open(agy_root.join("conversation_summaries.db")).unwrap();
    sum_db
        .execute_batch(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT PRIMARY KEY,
                workspace_uris TEXT NOT NULL DEFAULT '',
                parent_conversation_id TEXT NOT NULL DEFAULT ''
            );",
        )
        .unwrap();
    sum_db
        .execute(
            "INSERT INTO conversation_summaries VALUES ('conv-old-aug', ?1, '')",
            [serde_json::to_string(&vec![project_uri]).unwrap()],
        )
        .unwrap();
    drop(sum_db);

    let old_tr = agy_brain.join("conv-old-aug/.system_generated/logs/transcript.jsonl");
    fs::create_dir_all(old_tr.parent().unwrap()).unwrap();
    fs::copy(fixtures.join("agy-old-transcript.jsonl"), &old_tr).unwrap();
    let old_ts_s = 1_787_738_402u64; // 2026-08-26T10:00:02Z
    let old_db = rusqlite::Connection::open(agy_conv.join("conv-old-aug.db")).unwrap();
    old_db
        .execute_batch(
            "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
             CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);",
        )
        .unwrap();
    old_db
        .execute("INSERT INTO steps VALUES (0, 14, NULL)", [])
        .unwrap();
    old_db
        .execute(
            "INSERT INTO steps VALUES (1, 15, ?1)",
            [agy_step_meta(
                old_ts_s,
                old_ts_s + 4,
                1318,
                6_000,
                1_000,
                8_000,
                700,
            )],
        )
        .unwrap();
    old_db
        .execute(
            "INSERT INTO gen_metadata VALUES (0, ?1)",
            [agy_gen_meta(1318, "gemini-3.8-flash")],
        )
        .unwrap();
    drop(old_db);

    // Newer tokenized Antigravity conversation on 2026-12-08: transcript owns it, DB must NOT double count.
    let new_tr = agy_brain.join("conv-new-dec/.system_generated/logs/transcript.jsonl");
    fs::create_dir_all(new_tr.parent().unwrap()).unwrap();
    fs::write(
        &new_tr,
        "{\"type\":\"USER_INPUT\",\"step_index\":0}\n{\"type\":\"PLANNER_RESPONSE\",\"step_index\":1,\"created_at\":\"2026-12-08T10:00:00Z\",\"model\":\"gemini-4-neon-xhigh\",\"input_tokens\":5000,\"output_tokens\":500,\"cache_read_tokens\":1000}\n",
    )
    .unwrap();
    let new_ts_s = 1_796_724_000u64; // 2026-12-08T10:00:00Z
    let new_db = rusqlite::Connection::open(agy_conv.join("conv-new-dec.db")).unwrap();
    new_db
        .execute_batch(
            "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
             CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);",
        )
        .unwrap();
    new_db
        .execute(
            "INSERT INTO steps VALUES (1, 15, ?1)",
            [agy_step_meta(
                new_ts_s,
                new_ts_s + 2,
                1535,
                5_000,
                500,
                1_000,
                0,
            )],
        )
        .unwrap();
    new_db
        .execute(
            "INSERT INTO gen_metadata VALUES (0, ?1)",
            [agy_gen_meta(1535, "gemini-4-neon-s")],
        )
        .unwrap();
    drop(new_db);

    // --- 2. OpenCode: both legacy `session`/`message` (2026-06-04) and newer `session_v2`/`session_message` (2026-08-05) ---
    let oc_db_path = home.join(".local/share/opencode/opencode.db");
    fs::create_dir_all(oc_db_path.parent().unwrap()).unwrap();
    let oc_db = rusqlite::Connection::open(&oc_db_path).unwrap();
    oc_db
        .execute_batch(
            "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
             CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();
    let legacy_msg = fs::read_to_string(fixtures.join("opencode-legacy-message.json")).unwrap();
    let v2_msg = fs::read_to_string(fixtures.join("opencode-v2-message.json")).unwrap();
    oc_db
        .execute(
            "INSERT INTO session VALUES ('oc-legacy', NULL, ?1)",
            [&project_str],
        )
        .unwrap();
    oc_db
        .execute(
            "INSERT INTO message VALUES ('msg-legacy-1', 'oc-legacy', 1780566758000, 1780566761000, ?1)",
            [&legacy_msg],
        )
        .unwrap();
    oc_db
        .execute(
            "INSERT INTO session_v2 VALUES ('oc-v2-root', NULL, ?1)",
            [&project_str],
        )
        .unwrap();
    oc_db
        .execute(
            "INSERT INTO session_v2 VALUES ('oc-v2-child', 'oc-v2-root', ?1)",
            [&project_str],
        )
        .unwrap();
    oc_db
        .execute(
            "INSERT INTO session_message VALUES ('u-1', 'oc-v2-root', 'user', 1, 1785919999000, 1785919999000, '{}')",
            [],
        )
        .unwrap();
    oc_db
        .execute(
            "INSERT INTO session_message VALUES ('msg-v2-1', 'oc-v2-root', 'assistant', 2, 1785920000000, 1785920005000, ?1)",
            [&v2_msg],
        )
        .unwrap();
    // Duplicate of `msg-v2-1` in legacy `message` table must not double count.
    oc_db
        .execute(
            "INSERT INTO message VALUES ('msg-v2-1', 'oc-v2-root', 1785920000000, 1785920005000, ?1)",
            [&legacy_msg],
        )
        .unwrap();
    // Child sub-agent message rolls up into `oc-v2-root`.
    oc_db
        .execute(
            "INSERT INTO session_message VALUES ('msg-v2-child', 'oc-v2-child', 'assistant', 1, 1785920002000, 1785920004000, ?1)",
            [r#"{"model":{"providerID":"deepseek","id":"deepseek-chat"},"tokens":{"input":100,"output":50,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1785920002000,"completed":1785920004000}}"#],
        )
        .unwrap();
    drop(oc_db);

    // --- 3. Codex: pruned threads in `state_5.sqlite` (2026-06-05) + one live rollout `.jsonl` (2026-12-08) ---
    let codex_dir = home.join(".codex");
    let live_rollout = codex_dir
        .join("sessions/2026/12/08/rollout-2026-12-08T10-00-00-01a20000-0000-7000-8000-000000000099.jsonl");
    fs::create_dir_all(live_rollout.parent().unwrap()).unwrap();
    let live_id = "01a20000-0000-7000-8000-000000000099";
    let live_lines = [
        json!({"type":"session_meta","payload":{"id":live_id,"session_id":live_id,"cwd":project_str}}),
        json!({"type":"turn_context","payload":{"model":"gpt-6.2-astra","turn_id":"t-live"}}),
        json!({"type":"token_usage_record","timestamp":"2026-12-08T10:00:01Z","payload":{"turn_id":"t-live","usage":{"input_tokens":10000,"cached_input_tokens":2000,"output_tokens":1000,"reasoning_output_tokens":400,"total_tokens":11000}}}),
    ];
    fs::write(
        &live_rollout,
        live_lines
            .iter()
            .map(|l| format!("{l}\n"))
            .collect::<String>(),
    )
    .unwrap();

    let codex_db = rusqlite::Connection::open(codex_dir.join("state_5.sqlite")).unwrap();
    codex_db
        .execute_batch(
            "CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                rollout_path TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                created_at_ms INTEGER,
                updated_at_ms INTEGER,
                cwd TEXT NOT NULL,
                tokens_used INTEGER NOT NULL,
                model TEXT,
                source TEXT NOT NULL
            );
            CREATE TABLE thread_spawn_edges (
                parent_thread_id TEXT NOT NULL,
                child_thread_id TEXT NOT NULL PRIMARY KEY,
                status TEXT NOT NULL
            );",
        )
        .unwrap();
    let rows: Vec<Value> = serde_json::from_str(
        &fs::read_to_string(fixtures.join("codex-state-threads.json")).unwrap(),
    )
    .unwrap();
    for r in &rows {
        let id = r["id"].as_str().unwrap();
        let rp = codex_dir
            .join("sessions/2026/06/05")
            .join(r["rollout_file"].as_str().unwrap());
        let c_ms = r["created_at_ms"].as_i64().unwrap();
        let u_ms = r["updated_at_ms"].as_i64().unwrap();
        codex_db
            .execute(
                "INSERT INTO threads VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                rusqlite::params![
                    id,
                    rp.to_string_lossy().as_ref(),
                    c_ms / 1000,
                    u_ms / 1000,
                    c_ms,
                    u_ms,
                    &project_str,
                    r["tokens_used"].as_i64().unwrap(),
                    r["model"].as_str().unwrap(),
                    r["source"].as_str().unwrap(),
                ],
            )
            .unwrap();
        if let Some(parent) = r["parent_id"].as_str() {
            codex_db
                .execute(
                    "INSERT INTO thread_spawn_edges VALUES (?1, ?2, 'closed')",
                    [parent, id],
                )
                .unwrap();
        }
    }
    // Live thread is ALSO in `state_5.sqlite`; must be skipped so rollout is not double counted.
    codex_db
        .execute(
            "INSERT INTO threads VALUES (?1, ?2, 1796724000, 1796724005, 1796724000000, 1796724005000, ?3, 11000, 'gpt-6.2-astra', 'cli')",
            rusqlite::params![live_id, live_rollout.to_string_lossy().as_ref(), &project_str],
        )
        .unwrap();
    drop(codex_db);

    let core = common::Core::start(&data.0);
    let mut s = Scene::on(core, data);
    s.w.ok::<call::FixtureClock>(&align52_proto::FixtureClock {
        now: Time::new(dec9_noon).unwrap(),
    });
    s.now = dec9_noon;
    let p = s.project;

    let range = ReadUsage {
        day: None,
        zone: 0,
        refresh: false,
        project: None,
        from: Some("2026-06-01".into()),
        to: Some("2026-12-09".into()),
    };
    let view = view_when(&mut s, &range, |v| {
        !v.reading
            && v.read.is_some()
            && v.days
                .iter()
                .any(|d| d.agent == "agy" && d.day == "2026-08-26")
            && v.days
                .iter()
                .any(|d| d.agent == "opencode" && d.day == "2026-06-04")
            && v.days
                .iter()
                .any(|d| d.agent == "codex" && d.day == "2026-06-05")
    });

    fn find_day<'a>(
        v: &'a UsageView,
        agent: &str,
        d: &str,
        model: &str,
    ) -> &'a align52_proto::UsageDay {
        v.days
            .iter()
            .find(|x| x.agent == agent && x.day == d && x.model.as_deref() == Some(model))
            .unwrap_or_else(|| panic!("missing ({agent}, {d}, {model}) in {:?}", v.days))
    }

    // 1. Antigravity Aug backfill: exact breakdown, model, project, and value; Dec tokenized transcript counted once.
    let agy_old = find_day(&view, "agy", "2026-08-26", "gemini-3.8-flash");
    assert_eq!(agy_old.project, Some(p));
    assert_eq!(agy_old.tokens.input, Some(6_000));
    assert_eq!(agy_old.tokens.output, Some(1_000));
    assert_eq!(agy_old.tokens.cache_read, Some(8_000));
    assert_eq!(agy_old.tokens.reasoning, Some(700));
    assert_eq!(agy_old.tokens.total, 15_000);
    // 6000*1e-6 + 1000*4e-6 + 8000*0.1e-6 = 0.0108
    assert!((agy_old.value_usd.unwrap() - 0.0108).abs() < 1e-9);

    let agy_new = find_day(&view, "agy", "2026-12-08", "gemini-4-neon");
    assert_eq!(agy_new.tokens.total, 6_500); // NOT 13_000!

    // 2. OpenCode legacy (2026-06-04) + v2 + child sub-agent (2026-08-05), zero double counting.
    let oc_legacy = find_day(&view, "opencode", "2026-06-04", "deepseek/deepseek-chat");
    assert_eq!(oc_legacy.project, Some(p));
    assert_eq!(oc_legacy.tokens.input, Some(200));
    assert_eq!(oc_legacy.tokens.output, Some(100)); // 40 output + 60 reasoning
    assert_eq!(oc_legacy.tokens.reasoning, Some(60));
    assert_eq!(oc_legacy.tokens.cache_read, Some(850));
    assert_eq!(oc_legacy.tokens.cache_write, Some(50));
    assert_eq!(oc_legacy.tokens.total, 1_200);
    assert!(oc_legacy.value_usd.is_some());

    let oc_v2 = find_day(&view, "opencode", "2026-08-05", "deepseek/deepseek-chat");
    assert_eq!(oc_v2.project, Some(p));
    // Root msg: 300 in + (70+30) out + 1000 cr = 1400; child msg: 100 in + 50 out = 150 => 1550 total (dup in `message` ignored!).
    assert_eq!(oc_v2.tokens.total, 1_550);
    assert_eq!(oc_v2.sub_agents.total, 150);
    assert!(oc_v2.value_usd.is_some());

    // 3. Codex pruned threads (2026-06-05): parent 45_000 + child 15_000 = 60_000; codex-auto-review excluded; value_usd None (total-only).
    let cx_old = find_day(&view, "codex", "2026-06-05", "gpt-5.5");
    assert_eq!(cx_old.project, Some(p));
    assert_eq!(cx_old.tokens.total, 60_000);
    assert_eq!(cx_old.sub_agents.total, 15_000);
    assert_eq!(cx_old.tokens.input, None);
    assert_eq!(cx_old.value_usd, None);
    assert!(
        !view
            .days
            .iter()
            .any(|d| d.model.as_deref() == Some("codex-auto-review"))
    );

    // Codex live rollout (2026-12-08): counted once with full breakdown and price.
    let cx_live = find_day(&view, "codex", "2026-12-08", "gpt-6.2-astra");
    assert_eq!(cx_live.tokens.total, 11_000);
    assert_eq!(cx_live.tokens.input, Some(8_000));
    assert!(cx_live.value_usd.is_some());

    // Simulate Codex later pruning the live rollout `.jsonl` file AND refreshing `state_5.sqlite` mtime:
    // the already-read thread must NEVER be double counted from `state_5.sqlite`.
    fs::remove_file(&live_rollout).unwrap();
    let codex_db = rusqlite::Connection::open(s.data.0.join("home/.codex/state_5.sqlite")).unwrap();
    codex_db
        .execute(
            "UPDATE threads SET updated_at_ms = updated_at_ms + 1000 WHERE id = ?1",
            [live_id],
        )
        .unwrap();
    drop(codex_db);

    let first_read = view.read;
    s.tick(1_000);
    let _ = s.w.ok::<call::UsageRead>(&ReadUsage {
        refresh: true,
        ..range.clone()
    });
    let after_refresh = view_when(&mut s, &range, |v| !v.reading && v.read != first_read);
    assert_eq!(
        find_day(&after_refresh, "agy", "2026-08-26", "gemini-3.8-flash")
            .tokens
            .total,
        15_000
    );
    assert_eq!(
        find_day(&after_refresh, "agy", "2026-12-08", "gemini-4-neon")
            .tokens
            .total,
        6_500
    );
    assert_eq!(
        find_day(
            &after_refresh,
            "opencode",
            "2026-06-04",
            "deepseek/deepseek-chat"
        )
        .tokens
        .total,
        1_200
    );
    assert_eq!(
        find_day(
            &after_refresh,
            "opencode",
            "2026-08-05",
            "deepseek/deepseek-chat"
        )
        .tokens
        .total,
        1_550
    );
    assert_eq!(
        find_day(&after_refresh, "codex", "2026-06-05", "gpt-5.5")
            .tokens
            .total,
        60_000
    );
    assert_eq!(
        find_day(&after_refresh, "codex", "2026-12-08", "gpt-6.2-astra")
            .tokens
            .total,
        11_000
    );
}

#[test]
fn two_accounts_list_each_with_the_one_signed_in_now_marked_and_settings_shows_only_its_limits() {
    let mut s = Scene::new("tt-st-acct");
    noon(&mut s);
    let t0 = s.now;
    // Made-up accounts. The one signed in now was read first, so that the
    // account read last does not decide which is current.
    let account = |key: &str, name: &str| align52_proto::UsageAccount {
        key: key.into(),
        name: name.into(),
    };
    let first = account("1111111111111111", "first@example.com");
    let second = account("2222222222222222", "second@example.com");
    let limits =
        |who: &align52_proto::UsageAccount, current: bool, read: u64, percent: f64| AgentLimits {
            account: Some(who.clone()),
            current,
            agent: "claude".into(),
            plan: Some("max".into()),
            limited: Some(true),
            windows: vec![UsageLimit {
                kind: LimitKind::Weekly,
                name: "seven_day".into(),
                state: LimitState::Used {
                    percent,
                    resets: Some(Time::new(t0 + 600_000).unwrap()),
                },
                read: Time::new(read).unwrap(),
                source: LimitSource::GetUsage,
                elsewhere: None,
            }],
            reading: false,
            provider: None,
        };
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        limits: vec![
            limits(&first, true, t0 - 2_000, 21.),
            limits(&second, false, t0 - 1_000, 64.),
        ],
        ..Default::default()
    });
    let view = s.w.ok::<call::UsageRead>(&ReadUsage {
        day: None,
        zone: 0,
        refresh: false,
        project: None,
        from: None,
        to: None,
    });
    let claude: Vec<_> = view.limits.iter().filter(|l| l.agent == "claude").collect();
    let shown: Vec<_> = (claude.iter())
        .map(|l| (l.account.as_ref().map(|a| a.name.as_str()), l.current))
        .collect();
    assert_eq!(
        shown,
        [
            (Some("first@example.com"), true),
            (Some("second@example.com"), false)
        ]
    );
    let settings = s.w.ok::<call::AgentsUsage>(&align52_proto::Empty {});
    let used: Vec<f64> = (settings.iter())
        .filter(|r| r.agent == "claude" && r.unit == "percent")
        .map(|r| r.used)
        .collect();
    assert_eq!(used, [21.]);
}

#[test]
fn an_opencode_turn_on_a_key_never_explains_a_rise_of_codexs_limit() {
    let mut s = Scene::new("tt-st-paid");
    noon(&mut s);
    let t0 = s.now;
    let resets = Time::new(t0 + 600_000).unwrap();
    let push_limit = |s: &mut Scene, read_ms: u64, percent: f64| {
        s.w.ok::<call::FixtureUsage>(&FixtureUsage {
            limits: vec![AgentLimits {
                account: None,
                current: false,
                agent: "codex".into(),
                plan: Some("pro".into()),
                limited: Some(false),
                windows: vec![UsageLimit {
                    kind: LimitKind::Weekly,
                    name: "codex".into(),
                    state: LimitState::Used {
                        percent,
                        resets: Some(resets),
                    },
                    read: Time::new(read_ms).unwrap(),
                    source: LimitSource::Rollout,
                    elsewhere: None,
                }],
                reading: false,
                provider: None,
            }],
            ..Default::default()
        });
    };
    let elsewhere = |s: &mut Scene| {
        let view = s.w.ok::<call::UsageRead>(&ReadUsage {
            day: None,
            zone: 0,
            refresh: false,
            project: None,
            from: None,
            to: None,
        });
        let codex = view
            .limits
            .into_iter()
            .find(|l| l.agent == "codex")
            .unwrap();
        codex.windows[0].elsewhere
    };
    // A made-up OpenCode session on OpenAI's provider, which a key or a plan
    // can pay for; nothing here says a plan did.
    let tokens = Tokens {
        input: Some(100),
        output: Some(50),
        total: 150,
        ..Tokens::default()
    };
    let (start, end) = (t0 + 20_000, t0 + 30_000);
    s.w.ok::<call::FixtureUsage>(&FixtureUsage {
        sessions: vec![UsageSession {
            agent: "opencode".into(),
            session: "oc-key".into(),
            terminal: None,
            folder: None,
            project: Some(s.project),
            models: vec!["openai/gpt-made-up".into()],
            first: Time::new(start).unwrap(),
            last: Time::new(end).unwrap(),
            tokens: tokens.clone(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: Time::new(end).unwrap(),
            turns: vec![UsageTurn {
                time: Time::new(start).unwrap(),
                end: Time::new(end).unwrap(),
                model: Some("openai/gpt-made-up".into()),
                sub_agent: false,
                tokens,
                writes: vec![],
            }],
            more_turns: 0,
            waits: vec![],
            worker: false,
        }],
        ..Default::default()
    });
    push_limit(&mut s, t0, 10.0);
    s.tick(60_000);
    push_limit(&mut s, t0 + 60_000, 16.0);
    // The rise spans the OpenCode turn, yet counts as elsewhere: a key paid
    // as far as the app can tell.
    assert_eq!(elsewhere(&mut s), Some(6.0));
}
