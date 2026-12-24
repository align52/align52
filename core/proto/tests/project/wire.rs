//! One request and successful reply per contract call. Keep the exact frames
//! usable by another package as a stand-in (“Working in parallel”).

use super::{id, rev, round_trip, time};
use align52_proto::*;
use std::fmt::Debug;
use std::path::Path;

fn example<C: Call>(args: C::Args, result: C::Result, seen: &mut Vec<Name>)
where
    C::Args: PartialEq + Debug,
    C::Result: PartialEq + Debug + Clone,
{
    let name = C::NAME.as_str();
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples");
    for (side, frame) in [
        ("call", C::request(CallId(1), &args)),
        ("reply", C::reply(CallId(1), Ok(result.clone()))),
    ] {
        let path = dir.join(format!("{side}-{name}.json"));
        let bytes = super::encoded(&Frame::Control(frame));
        let sample = [&bytes[HEADER..], b"\n"].concat();
        if std::env::var_os("BLESS").is_some() && !path.exists() {
            std::fs::write(&path, &sample).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            String::from_utf8(sample).unwrap(),
            "{}",
            path.display()
        );
    }
    round_trip::<C>(args, result, seen);
}

pub fn calls(seen: &mut Vec<Name>) {
    example::<call::PagesList>(
        ListPages {
            canvas: None,
            cursor: None,
            project_id: Some(id(2)),
            since: None,
        },
        PageIndex {
            project: None,
            epoch: None,
            preview: None,
            areas: vec![],
            next: None,
            version: "first".into(),
            pages: vec![],
            notes: vec![],
            bin_disk: None,
            tidy: None,
        },
        seen,
    );
    example::<call::PagesUpload>(
        UploadPage {
            project_id: None,
            name: "card.md".into(),
            offset: Offset::ZERO,
            bytes: b"# Card".to_vec(),
        },
        (),
        seen,
    );
    example::<call::PagesEdit>(
        EditPage {
            project_id: None,
            edit: PageEdit::Built {
                name: "card".into(),
            },
        },
        "Built card.".into(),
        seen,
    );
    example::<call::PagesAnchorNotes>(
        PageAnchorNotes {
            project_id: Some(id(2)),
            name: "card".into(),
            version: "first".into(),
        },
        vec![],
        seen,
    );
    example::<call::PagesContent>(
        FetchPage {
            project_id: Some(id(2)),
            name: "card".into(),
            file: None,
            offset: Offset::ZERO,
            version: None,
        },
        PageContent {
            pieces: vec![],
            name: "card".into(),
            title: "Card".into(),
            state: PageState::Truth,
            form: "markdown".into(),
            file: "card.md".into(),
            version: "first".into(),
            bytes: b"# Card".to_vec(),
            next: None,
        },
        seen,
    );
    example::<call::PagesGive>(
        GivePage {
            target: None,
            page: None,
            version: None,
            project_id: id(2),
            session_id: id(3),
            text: "interface/poolside-timer".into(),
            bracketed: true,
        },
        (),
        seen,
    );
    example::<call::PagesAnswerRead>(
        ReadPageAnswer {
            project_id: Some(id(2)),
            name: "mail/weekly-digest".into(),
            version: Some("first".into()),
            since: None,
        },
        PageAnswer {
            name: "mail/weekly-digest".into(),
            page_version: "first".into(),
            version: "empty".into(),
            marks: std::collections::BTreeMap::new(),
            remarks: std::collections::BTreeMap::new(),
            page_remark: None,
            sketches: std::collections::BTreeMap::new(),
            page_sketch: None,
            prompt: String::new(),
        },
        seen,
    );
    example::<call::PagesAnswer>(
        EditPageAnswer {
            project_id: Some(id(2)),
            name: "mail/weekly-digest".into(),
            version: "first".into(),
            edit: AnswerEdit::Mark {
                piece: "delivery".into(),
                mark: Some("Want".into()),
            },
        },
        PageAnswer {
            name: "mail/weekly-digest".into(),
            page_version: "first".into(),
            version: "marked".into(),
            marks: std::collections::BTreeMap::from([("delivery".into(), "Want".into())]),
            remarks: std::collections::BTreeMap::new(),
            page_remark: None,
            sketches: std::collections::BTreeMap::new(),
            page_sketch: None,
            prompt: "Revise mail/weekly-digest and show me the next draft.\nKeep Delivery.".into(),
        },
        seen,
    );
    example::<call::PagesAnswerSketch>(
        FetchAnswerSketch {
            project_id: Some(id(2)),
            name: "mail/weekly-digest".into(),
            version: "first".into(),
            piece: Some("activity".into()),
            offset: Offset::ZERO,
        },
        AnswerSketchContent {
            file: "activity.svg".into(),
            path: ".align52/project/pages/answers/mail/weekly-digest/activity.svg".into(),
            digest: "0000000000000000000000000000000000000000000000000000000000000000".into(),
            bytes: b"<svg/>".to_vec(),
            next: None,
        },
        seen,
    );
    example::<call::PagePublication>(
        PagePublication {
            project_id: id(2),
            action: PublicationAction::Folder { set: None },
        },
        "docs/align52/".into(),
        seen,
    );
    example::<call::PagesRunReceipt>(
        PageRunReceipt {
            generation: "019bad06-74e3-741b-8c96-6291ce45dfb9".into(),
            record: true,
        },
        true,
        seen,
    );
    example::<call::PagesCell>(
        PageCell {
            project_id: id(2),
            name: "laps".into(),
            version: "first".into(),
            cell: None,
            action: CellAction::Read,
        },
        None,
        seen,
    );
    let project = id(2);
    example::<call::SessionPageHook>(PageHook::PageBegin, PageHookAnswer::default(), seen);
    example::<call::PagesRecord>(
        ReadRecord {
            project_id: Some(project),
            before: None,
            decisions: false,
        },
        RecordPage {
            lines: vec![ProjectRecord {
                target: None,
                blocks: None,
                id: "example".into(),
                when: time(10),
                who: "you".into(),
                tool: "Page".into(),
                action: "placed".into(),
                thing: "interface/timer".into(),
                place: "interface/timer".into(),
                decision: false,
                replaces: None,
                session: None,
                terminal: None,
                reason: None,
            }],
            next: None,
        },
        seen,
    );
    example::<call::SessionUsage>(
        PlanUsage {
            run: None,
            agent: "agy".into(),
            plan: "gemini-5h".into(),
            unit: "percent".into(),
            used: 25.,
            limit: Some(100.),
            resets: None,
        },
        (),
        seen,
    );
    example::<call::SessionTurnUsage>(
        TurnUsage {
            transcript: Some("/Users/a/.claude/projects/-w-p/0c9e.jsonl".into()),
            session: None,
            limits: vec![UsageLimit {
                kind: LimitKind::FiveHour,
                name: "five_hour".into(),
                state: LimitState::Absent,
                read: time(300),
                source: LimitSource::StatusLine,
                elsewhere: None,
            }],
        },
        (),
        seen,
    );
    example::<call::SettingsProject>(
        ProjectOptions {
            project_id: project,
            set: None,
        },
        ProjectSettings {
            agents_md: true,
            board_level: None,
            dev_command: None,
            preview_address: None,
        },
        seen,
    );
    example::<call::PagesTakeBack>(
        TakeBackWrite {
            project_id: Some(project),
            record: "example".into(),
        },
        WriteReceipt {
            rev: rev(11),
            record: "0000000000000011-undo".into(),
            at: "interface/timer".into(),
        },
        seen,
    );
    example::<call::AgentsUsage>(
        Empty {},
        vec![PlanUsage {
            run: None,
            agent: "codex".into(),
            plan: "Weekly".into(),
            unit: "percent".into(),
            used: 12.0,
            limit: Some(100.0),
            resets: Some(time(200)),
        }],
        seen,
    );
    let tokens = Tokens {
        input: Some(10),
        output: Some(4),
        cache_read: Some(900),
        cache_write: Some(40),
        reasoning: None,
        total: 954,
    };
    example::<call::UsageRead>(
        ReadUsage {
            day: Some("2026-12-01".into()),
            zone: 60,
            refresh: false,
            project: Some(project),
            from: Some("2026-11-25".into()),
            to: Some("2026-12-01".into()),
        },
        UsageView {
            instrument: None,
            more_sessions: None,
            read: Some(time(400)),
            reading: false,
            sources: vec![UsageSource {
                agent: "claude".into(),
                tokens: Known::Measured,
                turns: true,
                limits: Known::Measured,
                note: None,
                sub_agents: Known::Measured,
                short: false,
            }],
            limits: vec![AgentLimits {
                account: Some(UsageAccount {
                    key: "5e1b0c8a2f7d4936".into(),
                    name: "someone@example.com".into(),
                }),
                current: true,
                agent: "claude".into(),
                plan: Some("max".into()),
                limited: Some(true),
                windows: vec![UsageLimit {
                    kind: LimitKind::Weekly,
                    name: "seven_day".into(),
                    state: LimitState::Used {
                        percent: 21.0,
                        resets: Some(time(900)),
                    },
                    read: time(350),
                    source: LimitSource::GetUsage,
                    elsewhere: Some(4.5),
                }],
                reading: false,
                provider: Some(ProviderReading {
                    read: time(350),
                    window_started: Some(time(10)),
                    surfaces: vec![ProviderShare {
                        key: "claude_code".into(),
                        name: Some("Claude Code".into()),
                        percent: Some(100.0),
                        percent_of_limit: Some(21.0),
                    }],
                    models: vec![ProviderModelShare {
                        name: "Fable".into(),
                        used_percent_of_weekly: Some(8.0),
                        allowance_percent_of_weekly: Some(50.0),
                    }],
                    day: None,
                    week: Some(ProviderHabits {
                        requests: Some(9528),
                        sessions: Some(63),
                        habits: vec![ProviderHabit {
                            key: "subagent_heavy".into(),
                            percent: Some(100.0),
                            count: Some(3),
                        }],
                        advice: vec![ProviderAdvice {
                            key: "long_context".into(),
                            percent: Some(87.0),
                            title: "Start fresh when you switch tasks".into(),
                            detail: Some("run /clear".into()),
                        }],
                        agents: vec![ProviderNamed {
                            name: "general-purpose".into(),
                            percent: Some(74.0),
                        }],
                        skills: vec![],
                        plugins: vec![],
                        mcp_servers: vec![],
                    }),
                }),
            }],
            days: vec![UsageDay {
                day: "2026-12-01".into(),
                agent: "claude".into(),
                model: Some("claude-opus".into()),
                project: Some(project),
                tokens: tokens.clone(),
                sub_agents: Tokens::default(),
                known: Known::Measured,
                value_usd: Some(0.025),
            }],
            sessions: vec![UsageSession {
                agent: "claude".into(),
                session: "0c9e".into(),
                terminal: None,
                folder: Some("/w/p".into()),
                project: Some(project),
                models: vec!["claude-opus".into()],
                first: time(100),
                last: time(300),
                tokens: tokens.clone(),
                sub_agents: Tokens::default(),
                agent_cost_usd: Some(0.5),
                value_usd: Some(0.025),
                known: Known::Measured,
                note: None,
                unread: 0,
                read: time(310),
                turns: vec![UsageTurn {
                    time: time(100),
                    end: time(300),
                    model: Some("claude-opus".into()),
                    sub_agent: false,
                    tokens: tokens.clone(),
                    writes: vec![TurnWrite {
                        time: time(150),
                        part: Some("core".into()),
                        joined: Joined::Session,
                    }],
                }],
                more_turns: 0,
                waits: vec![UsageWait {
                    start: time(200),
                    end: Some(time(250)),
                    source: WaitSource::Permission,
                }],
                worker: false,
            }],
            period: UsagePeriod {
                from: "2026-11-25".into(),
                to: "2026-12-01".into(),
            },
            now: vec![UsageNow {
                session: id(6),
                agent: "claude".into(),
                agent_session: Some("0c9e".into()),
                project,
                terminal: Some(id(5)),
                state: NowState::Working,

                since: Some(time(270)),
                tokens: tokens.clone(),
                tokens_at: Some(time(300)),
                spans: vec![
                    UsageSpan {
                        start: time(100),
                        end: Some(time(250)),
                    },
                    UsageSpan {
                        start: time(270),
                        end: None,
                    },
                ],
                worker: false,
            }],
            projects: vec![UsageShare {
                project: Some(project),
                tokens: tokens.clone(),
                sub_agents: Tokens::default(),
                sessions: 1,
            }],
            project: Some(ProjectUsage {
                project,
                parts: vec![
                    UsagePart {
                        part: Some("core".into()),
                        name: Some("Core".into()),
                        tokens: 954,
                        estimated: 0,
                        writes: 1,
                        turns: 1,
                    },
                    UsagePart {
                        part: None,
                        name: None,
                        tokens: 0,
                        estimated: 0,
                        writes: 0,
                        turns: 0,
                    },
                ],
                writes: WriteCoverage {
                    writes: 1,
                    by_session: 1,
                    by_time: 0,
                },
                lines: vec![UsageLines {
                    part: Some("core".into()),
                    from: LinesFrom::Commits,
                    agent: Some("claude".into()),
                    session: Some("0c9e".into()),
                    joined: Some(Joined::Time),
                    added: 120,
                    removed: 14,
                    files: 3,
                    commits: 2,
                }],
                lines_known: Known::Measured,
                lines_note: None,
                lines_read: Some(time(320)),

                sessions: vec![UsageSpent {
                    agent: "claude".into(),
                    session: "0c9e".into(),
                    terminal: None,
                    worker: false,
                    first: time(100),
                    last: time(300),
                    tokens: tokens.clone(),
                    main: tokens,
                    sub_agents: vec![],
                    more_sub_agents: 0,
                }],
                more_sessions: 0,
                registry: true,
            }),
        },
        seen,
    );
    // What a sandbox's core gives up of its usage before its container goes, and what this computer's core keeps of it
    // under the sandbox's real project: figures only, the folder, terminal and project left out.
    let kept = UsageKept {
        session: UsageSession {
            agent: "claude".into(),
            session: "7f3a".into(),
            terminal: None,
            folder: None,
            project: None,
            models: vec!["claude-opus".into()],
            first: time(500),
            last: time(600),
            tokens: Tokens {
                input: Some(30),
                output: Some(12),
                cache_read: Some(400),
                cache_write: None,
                reasoning: None,
                total: 442,
            },
            sub_agents: Tokens::default(),
            agent_cost_usd: Some(0.2),
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: time(610),
            turns: vec![],
            more_turns: 0,
            waits: vec![],
            worker: false,
        },
        turns: vec![UsageKeptTurn {
            turn: "msg_01".into(),
            usage: UsageTurn {
                time: time(500),
                end: time(600),
                model: Some("claude-opus".into()),
                sub_agent: false,
                tokens: Tokens {
                    input: Some(30),
                    output: Some(12),
                    cache_read: Some(400),
                    cache_write: None,
                    reasoning: None,
                    total: 442,
                },
                writes: vec![],
            },
        }],
    };
    example::<call::UsageExport>(
        Empty {},
        UsageExport {
            sessions: vec![kept.clone()],
        },
        seen,
    );
    // A sandbox with no usage gives up none.
    round_trip::<call::UsageExport>(Empty {}, UsageExport::default(), seen);
    example::<call::UsageKeep>(
        KeepUsage {
            project,
            source: "019a8b6c-7d10-7000-8000-00000000a52a".into(),
            sessions: vec![kept],
        },
        (),
        seen,
    );
    round_trip::<call::UsageKeep>(
        KeepUsage {
            project,
            source: "019a8b6c-7d10-7000-8000-00000000a52b".into(),
            sessions: vec![],
        },
        (),
        seen,
    );
    example::<call::ProjectStartup>(
        StartupProject {
            last: Some(project),
        },
        Some(project),
        seen,
    );
}
