//! “Statistics”: turns named by the parts they wrote, waits on the person,
//! lines per part from git, the live sessions and a page check's own
//! figures, on a real socket in a temporary home.
mod common;

use align52_proto::{
    AnswerQuestion, EditPage, FixtureCommit, FixtureFile, FixtureUsage, FixtureWait, FixtureWrite,
    Joined, Known, LinesFrom, NowState, Offset, PageEdit, PrefPatch, Put, PutTarget, ReadUsage,
    Response, Secret, ShowPage, Time, Tokens, UploadPage, UsageNow, UsageSession, UsageTurn,
    UsageView, WaitSource, call,
};
use common::{EXE, Scene};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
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

fn claude(s: &mut Scene) {
    s.w.ok::<call::Put>(&Put {
        target: PutTarget::Prefs(PrefPatch::Agent(Some("claude".into()))),
        if_rev: None,
    });
}

fn show_window(agent: &mut common::Agent) {
    agent
        .c
        .call::<call::PagesUpload>(&UploadPage {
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
                files: vec!["layout.md".into()],
                area: Some("window".into()),
                name: Some("layout".into()),
                title: Some("Layout".into()),
                pieces: vec![],
                threads: vec![],
                anchors: vec!["src/a.rs".into()],
                source_path: None,
                fresh_name: None,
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
    claude(&mut s);
    let root = s.data.0.join("app");
    let (_, sid, mut agent) = s.launch("Build the window");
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
    let question = s.shown();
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
    s.w.ok::<call::QuestionAnswer>(&AnswerQuestion {
        id: question,
        response: Response::Affirm,
    });
    agent.reply("r1").unwrap();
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
        (now.tokens, now.agent_session.as_deref()),
        (Some(350), Some("s7"))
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
    claude(&mut s);
    let root = s.data.0.join("app");
    let (_, sid, mut agent) = s.launch("Build the window");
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
        name: "board.md".into(),
        offset: Offset::ZERO,
        bytes: b"# Board".to_vec(),
    });
    s.w.ok::<call::PagesEdit>(&EditPage {
        project_id: Some(p),
        edit: PageEdit::Show(ShowPage {
            name: Some("board".into()),
            files: vec!["board.md".into()],
            area: Some("interface".into()),
            title: None,
            anchors: vec![],
            pieces: vec![],
            threads: vec![],
            source_path: None,
            fresh_name: None,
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
        tokens: Some(9),
        tokens_at: Some(at(30)),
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
            ("opencode", Known::Unknown, false),
        ]
    );
}
