//! The committed samples, every call through the codec, and the call table.

mod common;
#[path = "project/wire.rs"]
mod project;

use align52_proto::*;
use common::{decoded, encoded, id, question, result, rev, samples, thought, time};
use serde_json::json;
use std::fmt::Debug;
use std::path::Path;

/// The bootstrap contract: these samples may never change.
const FROZEN: [&str; 7] = [
    "hello.json",
    "welcome.json",
    "refuse.json",
    "call-core.status.json",
    "reply-core.status.json",
    "call-core.retire.json",
    "reply-core.retire.json",
];

/// The design's table of core calls (`docs/core-design.md` §1) names as
/// the built calls, future handlers, retired wire names and unregistered calls.
#[test]
fn the_designs_table_of_core_calls_agrees_with_the_calls_that_exist() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/core-design.md");
    let Ok(design) = std::fs::read_to_string(path) else {
        // Built from the crate alone, as in a container that mounts only `core`.
        eprintln!("skipped: the design is not beside this crate");
        return;
    };
    let mut lines = design.lines();
    let heading = lines
        .find(|line| line.starts_with("| Area | Core calls ("))
        .expect("the table of core calls");
    let (mut built, mut contract, mut retired, mut to_come) = (vec![], vec![], vec![], vec![]);
    for row in lines.skip(1).take_while(|line| line.starts_with('|')) {
        // A call is a name in backticks; what follows it up to the next says how it stands.
        let calls = row.split('|').nth(2).expect("the row's calls");
        let mut parts = calls.split('`').skip(1);
        while let (Some(name), Some(mark)) = (parts.next(), parts.next()) {
            match mark.contains("not built") {
                true => to_come.push(name),
                false if row.starts_with("| Rebuild contract |") => contract.push(name),
                false if row.starts_with("| Retired wire names |") => retired.push(name),
                false => built.push(name),
            }
        }
    }
    let mut exist: Vec<&str> = (Name::ALL.iter())
        .filter(|name| name.access() != Access::Ability)
        .map(|name| name.as_str())
        .filter(|name| !name.starts_with("fixture."))
        .collect();
    exist.sort_unstable();
    let mut registered = [built.as_slice(), contract.as_slice(), retired.as_slice()].concat();
    registered.sort_unstable();
    assert_eq!(
        registered, exist,
        "the calls the design lists as registered"
    );
    assert!(to_come.iter().all(|name| Name::parse(name).is_none()));
    let counted = format!(
        "({}: {} built, {} contract only, {} retired, {} not built)",
        registered.len() + to_come.len(),
        built.len(),
        contract.len(),
        retired.len(),
        to_come.len()
    );
    assert!(heading.contains(&counted), "{heading} should say {counted}");
}

/// A JSON sample is the exact payload plus one newline; `data.bin` is a whole
/// frame. `BLESS=1` writes a missing sample but never rewrites one: changing a
/// sample means deleting it on purpose.
#[test]
fn samples_match_byte_for_byte() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples");
    let bless = std::env::var_os("BLESS").is_some();
    let samples = samples();
    assert!(
        FROZEN
            .iter()
            .all(|name| samples.iter().any(|(sample, _)| sample == name))
    );
    for (name, frame) in samples {
        let path = dir.join(name);
        let frame_bytes = encoded(&frame);
        let file = match &frame {
            Frame::Control(_) => [&frame_bytes[HEADER..], b"\n"].concat(),
            Frame::Data(_) => frame_bytes.clone(),
        };
        if bless && !path.exists() {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(&path, &file).unwrap();
        }
        let committed =
            std::fs::read(&path).unwrap_or_else(|_| panic!("{name} is missing: run with BLESS=1"));
        assert!(committed == file, "{name} no longer matches its sample");
        let payload = committed.strip_suffix(b"\n").unwrap_or(&committed);
        let whole = match &frame {
            Frame::Control(_) => [
                &(payload.len() as u32 + 1).to_le_bytes()[..],
                &[KIND_CONTROL],
                payload,
            ]
            .concat(),
            Frame::Data(_) => committed.clone(),
        };
        assert_eq!(decoded(&whole), frame, "{name} decodes to its value");
    }
}

/// Sends the call and its reply through the codec and back to typed values.
fn round_trip<C: Call>(args: C::Args, result: C::Result, seen: &mut Vec<Name>)
where
    C::Args: PartialEq + Debug,
    C::Result: PartialEq + Debug + Clone,
{
    let Frame::Control(Control::Call(request)) =
        decoded(&encoded(&Frame::Control(C::request(CallId(5), &args))))
    else {
        panic!("not a call")
    };
    assert_eq!(Name::parse(&request.name), Some(C::NAME));
    assert_eq!(C::args(request.args).unwrap(), args);
    let Frame::Control(Control::Reply(reply)) = decoded(&encoded(&Frame::Control(C::reply(
        CallId(5),
        Ok(result.clone()),
    )))) else {
        panic!("not a reply")
    };
    assert_eq!(reply.id, CallId(5));
    assert_eq!(C::result(reply.outcome).unwrap(), result);
    seen.push(C::NAME);
}

#[test]
fn every_call_round_trips() {
    let seen = &mut Vec::new();
    let at = Revision { rev: rev(42) };
    round_trip::<call::Sub>(
        Subscribe {
            collections: vec![Collection::Thoughts, Collection::Glance],
        },
        at,
        seen,
    );
    for target in [
        PutTarget::Prefs(PrefPatch::Hold(0)),
        PutTarget::Layouts {
            id: id(2),
            patch: LayoutPatch {
                tree: json!({"split": "column"}),
            },
        },
        PutTarget::Projects {
            id: id(2),
            patch: ProjectPatch {
                name: Some("Align52".into()),
                isolate: Some(Isolate::Always),
                ..Default::default()
            },
        },
        PutTarget::Thoughts {
            id: id(1),
            patch: NotePatch {
                text: Some("Buy milk".into()),
                strokes: None,
            },
        },
    ] {
        round_trip::<call::Put>(
            Put {
                target,
                if_rev: None,
            },
            at,
            seen,
        );
    }
    for target in [
        Delete::Prefs { id: PrefKey::Hold },
        Delete::Layouts { id: id(2) },
        Delete::Thoughts { id: id(1) },
        Delete::Terminals { id: id(4) },
    ] {
        round_trip::<call::Delete>(target, at, seen);
    }
    let after = Some(question().id.uuid());
    let page = HistoryPage {
        thoughts: vec![thought()],
        questions: vec![question()],
        results: vec![result()],
        after,
    };
    round_trip::<call::History>(
        History {
            before: Some(id(1)),
            after,
            limit: Limit::MAX,
        },
        page,
        seen,
    );
    let capture = Capture {
        id: id(1),
        text: "Note to self".into(),
        strokes: vec![vec![[1.5, 2.25]]],
        source: Source::Typed,
        mode: Some(Mode::Note),
        project_id: None,
        card_id: None,
        session_id: Some(id(3)),
        agent: None,
        model: Some("sonnet".into()),
        effort: Some("high".into()),
        current: Some(id(4)),
        view: None,
        auto: false,
        taken: None,
    };
    round_trip::<call::ThoughtCapture>(capture.clone(), (), seen);
    round_trip::<call::ThoughtStart>(
        Start {
            id: id(1),
            attempt: id(11),
        },
        (),
        seen,
    );
    round_trip::<call::ThoughtStop>(Ref { id: id(1) }, (), seen);
    round_trip::<call::ThoughtRetry>(Ref { id: id(1) }, (), seen);
    round_trip::<call::ThoughtSettle>(
        Settle {
            id: id(1),
            attempt: id(12),
        },
        (),
        seen,
    );
    round_trip::<call::ThoughtRead>(Ref { id: id(1) }, (), seen);
    let diff = Diff {
        stream: Opened {
            s: StreamId(4),
            credit: 0,
            from: None,
        },
        files: vec![ChangedFile {
            path: "src/login.ts".into(),
            change: FileChange::Modified,
            insertions: Some(14),
            deletions: Some(3),
        }],
        more: 0,
        size: 1200,
        cut: false,
    };
    for path in [None, Some("src/login.ts".to_owned())] {
        let read = ReadChanges {
            id: id(1),
            credit: 1 << 20,
            path,
        };
        round_trip::<call::ThoughtChanges>(read, diff.clone(), seen);
    }
    round_trip::<call::QuestionFocus>(Ref { id: id(5) }, (), seen);
    for event in [
        Event::Ready,
        Event::TurnStarted {
            prompt: Some("Also fix the logout".into()),
        },
        Event::Activity {
            text: "Editing src/login.ts".into(),
        },
        Event::Continued,
        Event::TurnFinished { answer: None },
        Event::TurnFailed {
            error: Some("rate limited".into()),
        },
        Event::TurnInterrupted,
        Event::Exited { code: Some(130) },
        Event::Question {
            question: Ask {
                request: "call-7".into(),
                prompt: "Allow rm?".into(),
                source: Some(QuestionSource::Permission),
            },
        },
    ] {
        round_trip::<call::SessionEvent>(
            SessionEvent {
                id: "e".into(),
                turn: Some(2),
                subagent: true,
                event,
                resume: None,
            },
            (),
            seen,
        );
    }
    let adopt = Adopt {
        project_command_on_path: None,
        board_via_hook: None,
        agent: "claude".into(),
        cwd: "/Users/someone/align52".into(),
    };
    round_trip::<call::SessionFullPermissions>(FullPermissions::default(), false, seen);
    assert_eq!(
        call::SessionFullPermissions::args(json!({})).unwrap(),
        FullPermissions::default()
    );
    assert_eq!(
        call::SessionFullPermissions::args(json!({
            "board_via_hook": true,
            "plugin_loaded": true
        }))
        .unwrap(),
        FullPermissions {
            board_via_hook: Some(true),
            plugin_loaded: Some(true),
        }
    );
    round_trip::<call::SessionWriteHint>(Empty {}, true, seen);
    round_trip::<call::SessionAdopt>(adopt, id(3), seen);
    // An agent outside a sandbox asks for one; without a network the project's setting is used.
    round_trip::<call::SessionSandbox>(
        AskSandbox {
            network: Some(SandboxNetwork::None),
        },
        SandboxAsked {
            project: "web-shop".into(),
            network: SandboxNetwork::None,
        },
        seen,
    );
    assert_eq!(
        call::SessionSandbox::args(json!({})).unwrap(),
        AskSandbox { network: None }
    );
    assert_eq!(
        call::SessionSandbox::args(json!({"network": "everything"}))
            .unwrap_err()
            .code,
        Code::Invalid
    );
    let review_item = SandboxReviewItem {
        name: "sandbox-a31c52".into(),
        image: "node:22-bookworm".into(),
        network: SandboxNetwork::Providers,
        files: 1,
        insertions: 1,
        deletions: 1,
    };
    round_trip::<call::SessionSandboxDiff>(
        ReadSandboxDiff {
            name: Some("sandbox-a31c52".into()),
            credit: 64 << 10,
        },
        SandboxDiffReply::Diff {
            sandbox: review_item.clone(),
            oversized: None,
            notices: vec![SandboxReviewNotice {
                path: "src/laps.ts".into(),
                label: "Made executable".into(),
            }],
            files: vec![ChangedFile {
                path: "src/laps.ts".into(),
                change: FileChange::Modified,
                insertions: Some(1),
                deletions: Some(1),
            }],
            more: 0,
            stream: Opened {
                s: StreamId(1),
                credit: 0,
                from: None,
            },
            size: 120,
            cut: false,
        },
        seen,
    );
    assert_eq!(
        call::SessionSandboxDiff::args(json!({})).unwrap(),
        ReadSandboxDiff {
            name: None,
            credit: 0,
        }
    );
    round_trip::<call::SessionSandboxDiff>(
        ReadSandboxDiff::default(),
        SandboxDiffReply::List {
            sandboxes: vec![review_item],
        },
        seen,
    );
    round_trip::<call::SessionResume>(Ref { id: id(3) }, id(4), seen);
    let hint = Hint {
        text: "fix the header in folio".into(),
        current: Some(id(3)),
        view: None,
    };
    let route = Route::Clear {
        to: Place::Project(id(2)),
        brief: "fix the header in folio".into(),
        said: None,
    };
    round_trip::<call::RouteHint>(hint.clone(), route, seen);
    round_trip::<call::RouteGuess>(
        hint,
        Guess {
            to: Some(Place::Project(id(2))),
        },
        seen,
    );
    let words = PreviewWords {
        task: id(4),
        text: "fix the header in folio".into(),
        current: None,
        view: None,
    };
    let places = vec![Place::Project(id(2)), Place::Session(id(3))];
    round_trip::<call::RoutePreview>(
        words,
        Previewed {
            choices: places,
            whole: true,
        },
        seen,
    );
    let terms = RouteTerms {
        instructions: "You are the router of Align52.".into(),
        sends: vec!["the task, as you said or typed it".into()],
        cuts: "How much of each text is sent at most: a name 100 characters.".into(),
        terms: 3,
        tools: vec![PlaceTool {
            agent: "claude".into(),
            model: "haiku".into(),
            pays: Pays::Plan,
            ms: Some(3700),
        }],
    };
    round_trip::<call::RouteTerms>(Empty {}, terms, seen);
    round_trip::<call::PlacingsCount>(Empty {}, 12, seen);
    round_trip::<call::PlacingsClear>(Empty {}, (), seen);
    let health = AgentHealth {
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
        rev: rev(7),
        checked: time(42),
        installed: true,
        version: Some("0.169.0".into()),
        signed_in: Some(true),
        identity: Some("ChatGPT".into()),
        limited: Some(time(3_600_042)),
        events: true,
        resume: true,
        choices: Some(AgentChoices {
            models: vec![
                ModelChoice {
                    id: "gpt-6.2-sol".into(),
                    label: "GPT-6.2-Sol".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gpt-5.6-luna".into(),
                    label: "GPT-5.6-Luna".into(),
                    efforts: vec!["low".into(), "medium".into()],
                    more: true,
                },
            ],
            efforts: Vec::new(),
            default_model: Some("gpt-6.2-sol".into()),
            default_effort: Some("high".into()),
            read: time(42),
        }),
        update: Some(AgentUpdate {
            command: "codex update".into(),
            keeps_sessions: false,
            run: Some(UpdateRun {
                state: UpdateState::Failed,
                from: Some("0.169.0".into()),
                why: Some("npm error code EACCES".into()),
            }),
        }),
    };
    let detect = DetectAgents {
        agents: Some(vec!["codex".into()]),
        unchecked: false,
    };
    let agents = Agents {
        agents: vec![health],
    };
    round_trip::<call::AgentsDetect>(detect, agents, seen);
    let update = UpdateAgent {
        agent: "codex".into(),
    };
    round_trip::<call::AgentsUpdate>(update, (), seen);
    {
        use align52_proto::setup::{BringPlan, Brought, Plan, PlanPage, PlanPart, Step, Write};
        let plan = Plan {
            files: vec![Write {
                path: "CLAUDE.md".into(),
                text: "Use plain words.\n".into(),
            }],
            settings: [("model".to_owned(), serde_json::Value::from("opus"))]
                .into_iter()
                .collect(),
            steps: vec![Step::Plugin {
                id: "review-checklist@team-tools".into(),
            }],
            needs_key: vec!["poc-http".into()],
            left: vec![
                "The marketplace local-dev is on this computer only, so it is not brought.".into(),
            ],
        };
        let page = PlanPage {
            plan: plan.clone(),
            part: 0,
            parts: 1,
        };
        round_trip::<call::SetupPlan>(PlanPart { part: 0 }, page, seen);
        let brought = Brought {
            files: vec!["CLAUDE.md".into()],
            kept: vec!["keybindings.json".into()],
            ..Brought::default()
        };
        let bring = BringPlan {
            plan,
            shared: false,
        };
        round_trip::<call::SetupBring>(bring, brought, seen);
    }
    for (start, from) in [
        (None, None),
        (
            Some(StartTerminal {
                project: Some(id(2)),
                argv: vec!["claude".into(), "--".into(), "Fix it".into()],
                title: Some("Fix it".into()),
                agent: Some("claude".into()),
            }),
            Some(Offset::new(1 << 40).unwrap()),
        ),
    ] {
        let open = OpenTerminal {
            id: id(4),
            start,
            cols: 80,
            rows: 24,
            from,
            credit: 1 << 20,
        };
        let opened = Opened {
            s: StreamId(2),
            credit: 4096,
            from: Some(Offset::new(7).unwrap()),
        };
        round_trip::<call::TerminalOpen>(open, opened, seen);
    }
    let resize = ResizeTerminal {
        id: id(4),
        cols: 132,
        rows: 50,
    };
    round_trip::<call::TerminalResize>(resize, (), seen);
    round_trip::<call::TerminalStop>(Ref { id: id(4) }, (), seen);
    let runs = Runs {
        state: RunState::Running,
        what: vec!["npm run dev".into(), "sleep 100".into()],
        session: None,
    };
    round_trip::<call::TerminalRuns>(Ref { id: id(4) }, runs, seen);
    let add = AddProject {
        id: id(2),
        folder: "/Users/someone/align52".into(),
        name: None,
        create: false,
    };
    round_trip::<call::ProjectAdd>(add, id(2), seen);
    round_trip::<call::ProjectScan>(Empty {}, (), seen);
    round_trip::<call::ProjectClose>(
        CloseProject {
            id: id(2),
            stop: true,
        },
        (),
        seen,
    );
    project::calls(seen);
    // What Align52 knows of the person's projects (docs/projects-design.md).
    let look = AddLook {
        id: id(9),
        folder: None,
        agent: Some("claude".into()),
        on: Some(true),
    };
    round_trip::<call::LookAdd>(look, id(9), seen);
    let offer = Offer {
        agents: vec![OfferedAgent {
            agent: "codex".into(),
            name: "Codex".into(),
        }],
        places: vec![OfferedPlace {
            folder: "/Users/someone/projects".into(),
            projects: 9,
        }],
    };
    round_trip::<call::ProjectsOffer>(Empty {}, offer, seen);
    let looked = Looked {
        projects: 14,
        ms: 47,
    };
    round_trip::<call::ProjectsLook>(Empty {}, looked, seen);
    let find = Find {
        text: "queue grid".into(),
        limit: Some(3),
        thought: true,
    };
    let found = Finds {
        found: vec![Found {
            to: Place::Card(id(7)),
            name: "cuegrid".into(),
            folder: "~/projects/cuegrid".into(),
            why: "said as “queue grid”".into(),
        }],
    };
    round_trip::<call::ProjectsFind>(find, found, seen);
    round_trip::<call::FsList>(
        remote::ListFolders::default(),
        remote::FolderPage {
            path: "/home".into(),
            entries: vec![],
            next: None,
        },
        seen,
    );
    round_trip::<call::FsMkdir>(
        remote::CreateFolder {
            path: "/home".into(),
            name: "Sam's $(work)".into(),
        },
        remote::FolderEntry {
            name: "Sam's $(work)".into(),
            path: "/home/Sam's $(work)".into(),
        },
        seen,
    );
    let link = Uuid::new_v4();
    let args = remote::KeyStream {
        link,
        input: "operation".into(),
        credit: 128,
    };
    let stream = Opened {
        s: StreamId(1),
        credit: 128,
        from: None,
    };
    use align52_proto::board::*;
    let board = ProjectBoard {
        project: link,
        owner: link,
        epoch: 1,
        members: vec![Member {
            target: link,
            project_id: id(2),
            checkout: "/project".into(),
        }],
    };
    let forward = BoardForward {
        approval: None,
        project: link,
        epoch: 1,
        request: link,
        member_project_id: id(2),
        actor: BoardActor::Device,
        samples: vec![],
        checkout: None,
        upload_group: None,
        name: "pages.list".into(),
        args: json!({}),
    };
    let value = BoardResult {
        result: json!(null),
    };
    let settings = FolderSettings {
        isolate: Isolate::Always,
        dev_command: Some("npm run dev".into()),
        preview_address: None,
    };
    round_trip::<call::SettingsFolder>(
        FolderOptions {
            project_id: id(2),
            set: Some(settings.clone()),
        },
        FolderInfo {
            settings,
            branch: Some("main".into()),
            ahead: Some(0),
            behind: Some(3),
        },
        seen,
    );
    round_trip::<call::SettingsShared>(
        SharedOptions {
            project_id: id(2),
            set: None,
        },
        SharedSettings::default(),
        seen,
    );
    round_trip::<call::RemotePlaceSandbox>(
        PlaceSandbox {
            start: None,
            manage: None,
        },
        PlaceRuntime {
            runtime: Some("docker".into()),
            running: Some(false),
            git: Some("2.39.5".into()),
            container: None,
            result: serde_json::Value::Null,
        },
        seen,
    );
    round_trip::<call::RemoteProjectUnbind>(
        ProjectUnbind {
            project: link,
            epoch: 1,
            folders: vec![id(2)],
            check_only: false,
        },
        (),
        seen,
    );
    round_trip::<call::RemoteProjectBind>(
        ProjectBind {
            discard_waiting: vec![],
            project_id: id(2),
            owner_project_id: id(2),
            member_target: link,
            board,
        },
        (),
        seen,
    );
    round_trip::<call::RemoteBoardApply>(
        BoardApply {
            validation: None,
            origin_target: link,
            forward: forward.clone(),
        },
        value.clone(),
        seen,
    );
    round_trip::<call::RemoteBoardAnchor>(
        AnchorCheck {
            project: link,
            project_id: id(2),
            epoch: 1,
            checkout: "/project".into(),
            anchors: vec![],
        },
        vec![],
        seen,
    );
    round_trip::<call::RemoteBoardTransfer>(
        BoardTransfer {
            movement: BoardMove {
                project: link,
                transfer: link,
                from: link,
                to: Uuid::nil(),
                epoch: 1,
            },
            step: MoveStep::Freeze,
        },
        value,
        seen,
    );
    round_trip::<call::RemoteBoardPending>(
        BoardPending {
            settle: false,
            project_id: id(2),
            project: link,
            epoch: 1,
            discard: None,
        },
        vec![],
        seen,
    );
    round_trip::<call::RemoteBoardGive>(
        BoardGive {
            project: link,
            epoch: 1,
            give: GivePage {
                target: Some(link.to_string()),
                project_id: id(2),
                session_id: id(3),
                page: Some("plan".into()),
                version: Some("1".into()),
                text: "plan".into(),
                bracketed: false,
            },
        },
        (),
        seen,
    );
    round_trip::<call::HostBoardForward>(forward, BoardReceipt::Queued { request: link }, seen);
    let commands = vec![remote::LaunchCommand {
        agent: "claude".into(),
        command: "claude".into(),
        omitted: true,
    }];
    round_trip::<call::RemoteAgentCapture>(
        remote::RemoteCapture {
            capture: capture.clone(),
            commands: commands.clone(),
        },
        (),
        seen,
    );
    round_trip::<call::RemoteCapture>(
        remote::RemoteCapture {
            capture,
            commands: commands.clone(),
        },
        (),
        seen,
    );
    round_trip::<call::RemoteTerminal>(
        remote::RemoteTerminal {
            terminal: OpenTerminal {
                id: id(4),
                start: None,
                cols: 80,
                rows: 24,
                from: None,
                credit: 1024,
            },
            commands,
        },
        stream,
        seen,
    );
    round_trip::<call::RemoteBind>(remote::Bind { link }, (), seen);
    round_trip::<call::RemoteKeyGrant>(
        remote::Grant {
            link,
            grant: Uuid::new_v4(),
            usage: mux::KeyUse::SpeechTranscription,
        },
        (),
        seen,
    );
    round_trip::<call::RemoteKeyInput>(args.clone(), stream, seen);
    round_trip::<call::RemoteKeyOutput>(args, stream, seen);
    round_trip::<call::RemoteRemove>(
        remote::Remove {
            apply: true,
            expected_terminal_set: Some("set".into()),
        },
        remote::Removal {
            applied: true,
            terminals: 2,
            terminal_set: Some("set".into()),
            remove: vec!["/home/dev/.local/share/align52/bin".into()],
            keep: vec!["/home/dev/.local/share/align52/worktrees/0123456789ab".into()],
            left: vec![],
            projects: vec![remote::ProjectLeft {
                folder: "/home/dev/project".into(),
                kinds: vec!["guide".into(), "hooks".into()],
            }],
            projects_unlisted: false,
        },
        seen,
    );
    round_trip::<call::RemoteOpen>(
        remote::OpenFolder {
            path: "/project".into(),
        },
        (),
        seen,
    );
    let page = remote::OpenPage {
        address: "https://example.com/login/device?code=made-up".into(),
        program: Some("gh".into()),
    };
    // The address carries one-time values: `Debug` never prints it.
    assert!(!format!("{page:?}").contains("example.com"));
    round_trip::<call::RemotePage>(page, (), seen);
    for (unless, stream) in [
        (None, Some(diff.stream)),
        (Some("18a9c2f0-4d2".to_owned()), None),
    ] {
        let read = ReadFile {
            path: "/work/app/report.html".into(),
            credit: 1 << 20,
            unless,
        };
        let file = FileRead {
            stream,
            size: 1234,
            kind: FileKind::Html,
            encoding: Some(Encoding::Utf8),
            cut: false,
            stamp: "18a9c2f0-4d2".into(),
        };
        round_trip::<call::FileRead>(read, file, seen);
    }
    for (terminal, target, cwd) in [
        (Some(id(3)), "http://localhost:5173/", None),
        (None, "out/report.html", Some("/work/app".to_owned())),
    ] {
        let open = OpenPreview {
            terminal,
            target: target.into(),
            cwd,
        };
        round_trip::<call::PreviewOpen>(open, id(9), seen);
    }
    let spoken = Capture {
        id: id(1),
        text: String::new(),
        strokes: vec![],
        source: Source::Voice,
        mode: None,
        project_id: Some(id(2)),
        card_id: None,
        session_id: None,
        agent: None,
        model: None,
        effort: None,
        current: None,
        view: None,
        auto: false,
        taken: None,
    };
    for (target, stream) in [
        (
            DictationTarget::Thought(Box::new(spoken)),
            Some(Opened {
                s: StreamId(3),
                credit: MAX_CREDIT,
                from: None,
            }),
        ),
        (DictationTarget::Text, None),
    ] {
        let start = StartDictation {
            id: id(6),
            target,
            local: stream.is_none(),
        };
        let listening = Listening {
            stream,
            seconds: 300,
        };
        round_trip::<call::DictationStart>(start, listening, seen);
    }
    for (text, level) in [(Some("Hallo".to_owned()), None), (None, Some(40))] {
        let report = ReportDictation {
            id: id(6),
            text,
            level,
        };
        round_trip::<call::DictationReport>(report, (), seen);
    }
    let finish = FinishDictation {
        id: id(6),
        words: Some(FinishAs::Text),
    };
    round_trip::<call::DictationFinish>(finish, (), seen);
    // As words only is said with `as`; without it a finish names its dictation alone.
    assert_eq!(
        serde_json::to_value(finish).unwrap(),
        json!({"id": "01930000-0000-7000-8000-000000000006", "as": "text"})
    );
    let plain = json!({"id": "01930000-0000-7000-8000-000000000006"});
    let plain: FinishDictation = serde_json::from_value(plain).unwrap();
    assert_eq!(plain.words, None);
    round_trip::<call::DictationCancel>(Ref { id: id(6) }, (), seen);
    let terms = SpeechTerms {
        sent: vec!["The recording".into()],
        path: "/v1/audio/transcriptions".into(),
        seconds: 300,
    };
    round_trip::<call::SpeechTerms>(Empty {}, terms, seen);
    let server = || "https://api.openai.com".to_owned();
    let set = SetKey {
        server: server(),
        key: "sk-not-a-key".into(),
    };
    // Printing the arguments never shows the key.
    assert!(!format!("{set:?}").contains("sk-not-a-key"));
    round_trip::<call::KeySet>(set, (), seen);
    round_trip::<call::KeyRemove>(Server { server: server() }, (), seen);
    round_trip::<call::DeviceRevoke>(Ref { id: id(9) }, (), seen);
    let status = CoreStatus {
        terminal_set: None,
        build: "2.0.0".into(),
        v: Versions(1, 1),
        terminals: 0,
    };
    round_trip::<call::CoreStatus>(Empty {}, status, seen);
    round_trip::<call::CoreRetire>(
        Retire {
            expected_terminal_set: None,
            when: When::Now,
            relaunch: false,
        },
        (),
        seen,
    );
    round_trip::<call::CoreRetire>(
        Retire {
            expected_terminal_set: None,
            when: When::Now,
            relaunch: true,
        },
        (),
        seen,
    );
    for (hold, stop) in [(true, false), (false, false), (false, true)] {
        round_trip::<call::ShimHold>(ShimHold { hold, stop }, (), seen);
    }
    for session in [Some(SessionId::mint()), None] {
        let notify = HostNotify {
            question: Some(QuestionId::mint()),
            thought: None,
            title: "Fixture agent asks".into(),
            body: "Go on?".into(),
            session,
            withdrawn: false,
            waiting: None,
        };
        round_trip::<call::HostNotify>(notify, (), seen);
    }
    // A thought that waits for the person's key, in place of a question.
    let waits = HostNotify {
        question: None,
        thought: Some(ThoughtId::mint()),
        title: "Which project is this task for?".into(),
        body: "make the header bigger".into(),
        session: None,
        withdrawn: false,
        waiting: None,
    };
    round_trip::<call::HostNotify>(waits.clone(), (), seen);
    // And taken back once it waits no more.
    let waited = HostNotify {
        withdrawn: true,
        ..waits
    };
    round_trip::<call::HostNotify>(waited, (), seen);
    let fixture = FixtureStream {
        credit: 7,
        send: Offset::new(1 << 40).unwrap(),
        receive: Offset::ZERO,
        chunk: 1,
        marks: vec![Offset::ZERO, Offset::new(9).unwrap()],
    };
    let opened = Opened {
        s: StreamId(3),
        credit: 0,
        from: None,
    };
    round_trip::<call::FixtureStream>(fixture, opened, seen);
    let to = Place::Project(id(2));
    for route in [
        Route::Clear {
            to,
            brief: "Fix it".into(),
            said: None,
        },
        Route::Ambiguous {
            prompt: "Where?".into(),
            candidates: vec![Candidate {
                label: "app".into(),
                to: Place::Session(id(3)),
                why: String::new(),
            }],
        },
        Route::Unknown,
    ] {
        let log = FixtureLog {
            launched: vec![FixtureLaunch {
                thought: id(1),
                session: id(3),
                prompt: "Fix it".into(),
                token: Secret([9; 32]),
            }],
            ..FixtureLog::default()
        };
        let script = FixtureScript {
            route,
            refuse: Some("no".into()),
            unrecordable: true,
            pause: true,
            agent: Some("fixture".into()),
            record_as: None,
        };
        round_trip::<call::FixtureScript>(script, log, seen);
    }
    round_trip::<call::FixtureCopyCompleted>(
        Settle {
            id: id(1),
            attempt: id(12),
        },
        (),
        seen,
    );
    round_trip::<call::FixtureClock>(FixtureClock { now: time(5) }, (), seen);
    let sets = vec![Set::Thoughts(Rows {
        put: vec![thought()],
        del: vec![],
    })];
    round_trip::<call::FixtureRecords>(FixtureRecords { sets }, Revision { rev: rev(8) }, seen);
    let usage = FixtureUsage {
        waits: vec![FixtureWait {
            agent: "claude".into(),
            session: "0c9e".into(),
            start: time(10),
            end: None,
            source: WaitSource::Question,
        }],
        writes: vec![FixtureWrite {
            project: id(2),
            agent: "claude".into(),
            session: Some("0c9e".into()),
            time: time(12),
            place: "part/core".into(),
        }],
        commits: vec![FixtureCommit {
            project: id(2),
            time: time(14),
            agent: Some("claude".into()),
            files: vec![FixtureFile {
                path: "core/src/a.rs".into(),
                part: Some("part/core".into()),
                added: Some(3),
                removed: Some(1),
            }],
        }],
        ..FixtureUsage::default()
    };
    round_trip::<call::FixtureUsage>(usage, (), seen);

    seen.dedup();
    assert_eq!(seen.as_slice(), Name::ALL, "every call in table order");
    assert_eq!(Name::ALL.len(), 106);
}

#[test]
fn names_parse_back_and_unknown_names_do_not() {
    for &name in Name::ALL {
        assert_eq!(Name::parse(name.as_str()), Some(name));
    }
    assert_eq!(Name::parse("result.export"), None);
    assert_eq!(Name::parse(""), None);
}

#[test]
fn access_follows_the_authorization_table() {
    let by = |access| {
        Name::ALL
            .iter()
            .filter(|name| name.access() == access)
            .map(|name| name.as_str())
            .collect::<Vec<_>>()
    };
    // With no shared version both bootstrap calls are anyone's (the core's
    // calls.rs); with one, retiring the core is a device's.
    assert_eq!(by(Access::Anyone), ["remote.open", "core.status"]);
    assert_eq!(
        by(Access::Device),
        [
            "sub",
            "put",
            "delete",
            "history",
            "thought.capture",
            "thought.start",
            "thought.stop",
            "thought.retry",
            "thought.settle",
            "thought.read",
            "thought.changes",
            "question.focus",
            "session.resume",
            "route.hint",
            "route.guess",
            "route.preview",
            "route.terms",
            "placings.count",
            "placings.clear",
            "agents.detect",
            "agents.update",
            "setup.plan",
            "setup.bring",
            "terminal.open",
            "terminal.resize",
            "terminal.stop",
            "terminal.runs",
            "project.add",
            "project.scan",
            "project.close",
            "pages.give",
            "pages.answer_read",
            "pages.answer",
            "pages.answer_sketch",
            "device.publication",
            "device.page_run",
            "pages.cell",
            "pages.record",
            "settings.project",
            "pages.take_back",
            "agents.usage",
            "usage.read",
            "usage.export",
            "usage.keep",
            "project.startup",
            "look.add",
            "projects.offer",
            "projects.look",
            "projects.find",
            "fs.list",
            "fs.mkdir",
            "settings.folder",
            "settings.shared",
            "remote.place_sandbox",
            "remote.project_unbind",
            "remote.project_bind",
            "remote.board_apply",
            "remote.board_anchor",
            "remote.board_transfer",
            "remote.board_pending",
            "remote.board_give",
            "remote.agent_capture",
            "remote.capture",
            "remote.terminal",
            "remote.bind",
            "remote.key_grant",
            "remote.key_input",
            "remote.key_output",
            "remote.remove",
            "file.read",
            "dictation.start",
            "dictation.report",
            "dictation.finish",
            "dictation.cancel",
            "speech.terms",
            "key.set",
            "key.remove",
            "device.revoke",
            "core.retire",
            "fixture.stream",
            "fixture.script",
            "fixture.copy_completed",
            "fixture.clock",
            "fixture.records",
            "fixture.usage"
        ]
    );
    assert_eq!(
        by(Access::Session),
        [
            "session.event",
            "session.full_permissions",
            "session.write_hint",
            "session.adopt",
            "session.sandbox",
            "session.sandbox_diff",
            "session.page_hook",
            "session.usage",
            "session.turn_usage",
            "remote.page",
        ]
    );
    assert_eq!(
        by(Access::Either),
        [
            "pages.list",
            "pages.upload",
            "pages.edit",
            "pages.anchor_notes",
            "pages.content",
            "preview.open"
        ]
    );
    assert_eq!(
        by(Access::Ability),
        ["host.board_forward", "shim.hold", "host.notify"]
    );
    for (access, allowed) in [
        (Access::Anyone, [true, true, true]),
        (Access::Device, [true, false, false]),
        (Access::Session, [false, true, false]),
        (Access::Either, [true, true, false]),
        (Access::Ability, [false, false, false]),
    ] {
        let who = [Identity::Device, Identity::Session, Identity::Anonymous];
        assert_eq!(who.map(|who| access.permits(who)), allowed, "{access:?}");
    }
}

#[test]
fn arguments_of_the_wrong_shape_are_invalid() {
    let err = call::ThoughtStart::args(json!({"id": "not an id"})).unwrap_err();
    assert_eq!(err.code, Code::Invalid);
    assert_eq!(
        call::History::args(json!({"limit": 0})).unwrap_err().code,
        Code::Invalid
    );
    assert_eq!(
        call::History::args(json!({"limit": 101})).unwrap_err().code,
        Code::Invalid
    );
    assert_eq!(
        call::History::args(json!({"limit": 100})).unwrap().limit,
        Limit::MAX
    );
    // A patch names only fields it has: the others belong to the state machine.
    let id: ProjectId = id(1);
    for (c, patch) in [
        ("projects", json!({"name": "ok", "open": false})),
        ("thoughts", json!({"text": "ok", "phase": "done"})),
        ("layouts", json!({"tree": {}, "rev": 1})),
    ] {
        let put = call::Put::args(json!({"c": c, "id": id, "patch": patch}));
        assert_eq!(put.unwrap_err().code, Code::Invalid, "{c}");
    }
}

#[test]
fn optional_arguments_may_be_left_out() {
    let capture = call::ThoughtCapture::args(
        json!({"id": id::<ThoughtId>(1), "text": "x", "source": "typed"}),
    )
    .unwrap();
    assert_eq!(
        (capture.mode, capture.project_id, capture.strokes.len()),
        (None, None, 0)
    );
    let put =
        call::Put::args(json!({"c": "projects", "id": id::<ProjectId>(2), "patch": {}})).unwrap();
    assert_eq!(put.if_rev, None);
    let fixture = call::FixtureStream::args(json!({"credit": 1, "chunk": 1})).unwrap();
    assert_eq!(
        (fixture.send, fixture.receive, fixture.marks.len()),
        (Offset::ZERO, Offset::ZERO, 0)
    );
}

#[test]
fn secrets_are_64_hex_digits_and_stay_out_of_logs() {
    let secret: Secret = serde_json::from_value(json!("AB".repeat(32))).unwrap();
    assert_eq!(secret, Secret([0xab; 32]));
    assert_eq!(
        serde_json::to_value(&secret).unwrap(),
        json!("ab".repeat(32))
    );
    assert!(serde_json::from_value::<Secret>(json!("ab".repeat(31))).is_err());
    assert!(serde_json::from_value::<Secret>(json!("zz".repeat(32))).is_err());
    assert_eq!(format!("{secret:?}"), "Secret(..)");
}

#[test]
fn the_shared_version_is_the_highest_in_both_ranges() {
    assert_eq!(Versions(1, 3).shared(Versions(2, 5)), 3);
    assert_eq!(Versions(1, 1).shared(Versions(1, 1)), 1);
    assert_eq!(Versions(1, 1).shared(Versions(2, 4)), NO_SHARED_VERSION);
}

/// An old core still reads a newer app's `hello`, and an old app a newer
/// core's `welcome` and `refuse`, whatever words they added (design §2).
#[test]
fn bootstrap_frames_from_a_newer_peer_still_decode() {
    let hello = |auth: serde_json::Value| {
        let frame = json!({"t": "hello", "v": [1, 9], "role": "watch", "client": "Align52 9",
            "auth": auth, "abilities": ["host.hologram"], "added": {"x": 1}});
        match serde_json::from_value(frame).unwrap() {
            Control::Hello(hello) => hello,
            other => panic!("{other:?}"),
        }
    };
    let future = json!({"pubkey": "ed25519:0f", "proof": "9a"});
    let h = hello(future.clone());
    assert_eq!((h.v, h.role), (Versions(1, 9), Role::Unknown));
    assert_eq!(h.auth, Some(Auth::Unknown(future)));
    // A known scheme that does not parse costs the identity, not the connection.
    for unreadable in [
        json!({"device": id::<DeviceId>(1), "key": "short"}),
        json!({"token": 7}),
        json!("bearer x"),
    ] {
        assert_eq!(
            hello(unreadable.clone()).auth,
            Some(Auth::Unknown(unreadable))
        );
    }
    let token = Auth::Session {
        token: Secret([0xab; 32]),
    };
    assert_eq!(hello(json!({"token": "ab".repeat(32)})).auth, Some(token));
    assert_eq!(hello(json!(null)).auth, None);

    let welcome = json!({"t": "welcome", "v": 0, "core": id::<CoreId>(0), "build": "9.0.0",
        "as": "remote", "calls": ["core.status", "core.retire"], "added": 1});
    match serde_json::from_value(welcome).unwrap() {
        Control::Welcome(w) => assert_eq!((w.v, w.identity), (0, Identity::Unknown)),
        other => panic!("{other:?}"),
    }
    let refuse: Control = serde_json::from_value(json!({"t": "refuse", "why": "paused"})).unwrap();
    assert_eq!(
        refuse,
        Control::Refuse(Refuse {
            why: RefuseWhy::Unknown
        })
    );
}

#[test]
fn every_preference_default_is_in_the_typescript() {
    let ts = include_str!("../protocol.ts");
    let line = ts
        .lines()
        .find(|l| l.starts_with("export const PREF_DEFAULTS"));
    let (_, json) = line.unwrap().split_once(" = ").unwrap();
    let defaults: serde_json::Value = serde_json::from_str(json.trim_end_matches(';')).unwrap();
    assert_eq!(defaults.as_object().unwrap().len(), PrefKey::ALL.len());
    for key in PrefKey::ALL {
        let pref = serde_json::to_value(key.default()).unwrap();
        assert_eq!(
            defaults[pref["id"].as_str().unwrap()],
            pref["value"],
            "{key:?}"
        );
    }
}

#[test]
fn status_follows_phase_and_prefs_name_their_key() {
    assert_eq!(Status::from(Phase::Routed), Status::Routed);
    assert_eq!(PrefValue::from(PrefPatch::Hold(3)), PrefValue::Hold(3));
    assert_eq!(PrefValue::Hold(3).key(), PrefKey::Hold);
    assert_eq!(
        serde_json::to_value(time(0)).unwrap(),
        json!(1_794_873_600_000u64)
    );
}

#[test]
fn motion_preferences_put_as_the_wire_says() {
    for bad in [
        json!({"c": "prefs", "id": "motion_style", "patch": "glyphs"}),
        json!({"c": "prefs", "id": "motion_hue", "patch": -1}),
    ] {
        assert!(serde_json::from_value::<PutTarget>(bad).is_err());
    }
}

/// The rule of which web addresses a preview loads (design §12), as the
/// table every side shares: `tests/addresses.json`, each address with what
/// it is. A page that mirrors the rule runs the same table.
#[test]
fn only_this_machines_own_addresses_are_local_by_the_shared_table() {
    let table: Vec<(String, Web)> = serde_json::from_str(include_str!("addresses.json")).unwrap();
    assert!(table.len() > 60);
    for (address, is) in &table {
        assert_eq!(web(address), *is, "{address:?}");
    }
    // Every kind is in the table, and local only where the host is this machine.
    for kind in [Web::Local, Web::Remote, Web::Broken, Web::No] {
        assert!(table.iter().any(|(_, is)| *is == kind), "{kind:?}");
    }
    let long = format!("http://localhost/{}", "a".repeat(MAX_ADDRESS));
    assert_eq!(web(&long), Web::Broken);
    let fits = format!("http://localhost/{}", "a".repeat(MAX_ADDRESS - 17));
    assert_eq!((fits.len(), web(&fits)), (MAX_ADDRESS, Web::Local));
}

/// The rule of what is read, shown and opened on disk (design §12): the
/// whole path a target names, and whether it is inside a folder the person
/// opened once every link is followed.
#[test]
fn a_path_is_inside_a_folder_the_person_opened_only_with_its_links_followed() {
    use std::fs;
    let base = align52_test_folder::root().join(format!("align52-rules-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let (project, other) = (base.join("my project"), base.join("other"));
    fs::create_dir_all(project.join("src")).unwrap();
    fs::create_dir_all(&other).unwrap();
    fs::write(project.join("src/größe.md"), "# Größe\n").unwrap();
    fs::write(other.join("secret.txt"), "no").unwrap();
    let real = project.canonicalize().unwrap();
    let roots = [project.clone()];

    let file = real.join("src/größe.md");
    assert_eq!(
        inside(&project.join("src/größe.md"), &roots),
        Ok(file.clone())
    );
    assert_eq!(
        inside(&project.join("src/../src/größe.md"), &roots),
        Ok(file.clone())
    );
    assert_eq!(inside(&project, &roots), Ok(real.clone()));
    assert_eq!(
        inside(&project.join("src/none.md"), &roots),
        Err(Outside::Missing)
    );
    let secret = other.join("secret.txt");
    let out = Outside::Outside(secret.canonicalize().unwrap());
    assert_eq!(inside(&secret, &roots), Err(out.clone()));
    assert_eq!(
        inside(&project.join("../other/secret.txt"), &roots),
        Err(out.clone())
    );
    // A folder whose name only begins like the person's is another folder.
    fs::create_dir_all(base.join("my project too")).unwrap();
    assert!(inside(&base.join("my project too"), &roots).is_err());
    // With no folder opened nothing is inside, and a root that is gone is none.
    assert!(inside(&file, &[]).is_err());
    assert!(inside(&file, &[base.join("gone")]).is_err());
    #[cfg(unix)]
    {
        // A link out of the folder is followed first; one into it from outside is fine.
        std::os::unix::fs::symlink(&secret, project.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(&other, project.join("away")).unwrap();
        std::os::unix::fs::symlink(&project, other.join("back")).unwrap();
        assert_eq!(inside(&project.join("link.txt"), &roots), Err(out.clone()));
        assert_eq!(inside(&project.join("away/secret.txt"), &roots), Err(out));
        assert_eq!(
            inside(&other.join("back/src/größe.md"), &roots),
            Ok(file.clone())
        );
        // A root given through a link is the folder it leads to.
        assert_eq!(inside(&file, &[other.join("back")]), Ok(file.clone()));
    }
    assert!(Outside::Missing.sentence(&file).ends_with("does not exist"));
    let said = Outside::Outside(secret.clone()).sentence(&file);
    assert!(
        said.ends_with("is outside the folders you opened in Align52"),
        "{said}"
    );

    // The whole path a target names.
    let home = Some(base.as_path());
    let cwd = project.to_str();
    assert_eq!(
        whole(file.to_str().unwrap(), None, None),
        Some(file.clone())
    );
    assert_eq!(
        whole("src/größe.md", cwd, None),
        Some(project.join("src/größe.md"))
    );
    assert_eq!(whole("~/other/secret.txt", None, home), Some(secret));
    assert_eq!(whole("src/größe.md", None, home), None);
    assert_eq!(whole("src/größe.md", Some("my project"), home), None);
    // Without a home folder `~` is a folder's name like any other.
    assert_eq!(whole("~/x", cwd, None), Some(project.join("~/x")));
    let _ = fs::remove_dir_all(base);
}

/// The settings the redesigned Settings sheet lacked a preference for.
#[test]
fn the_keys_the_history_and_the_text_preferences_put_as_the_wire_says() {
    let key = |control, alt, shift, meta, code: &str| Shortcut {
        control,
        alt,
        shift,
        meta,
        code: code.into(),
    };
    let wire_key =
        json!({"control": false, "alt": true, "shift": true, "meta": false, "code": "KeyK"});
    let cases = [
        (
            json!({"c": "prefs", "id": "capture_key", "patch": wire_key}),
            PrefPatch::CaptureKey(Some(key(false, true, true, false, "KeyK"))),
            PrefKey::CaptureKey,
        ),
        (
            json!({"c": "prefs", "id": "capture_key", "patch": null}),
            PrefPatch::CaptureKey(None),
            PrefKey::CaptureKey,
        ),
        (
            json!({"c": "prefs", "id": "talk_key", "patch": wire_key}),
            PrefPatch::TalkKey(Some(key(false, true, true, false, "KeyK"))),
            PrefKey::TalkKey,
        ),
        (
            json!({"c": "prefs", "id": "keep_days", "patch": 30}),
            PrefPatch::KeepDays(30),
            PrefKey::KeepDays,
        ),
        (
            json!({"c": "prefs", "id": "terminal_bold_bright", "patch": false}),
            PrefPatch::TerminalBoldBright(false),
            PrefKey::TerminalBoldBright,
        ),
        (
            json!({"c": "prefs", "id": "terminal_contrast", "patch": false}),
            PrefPatch::TerminalContrast(false),
            PrefKey::TerminalContrast,
        ),
        (
            json!({"c": "prefs", "id": "text_size", "patch": "large"}),
            PrefPatch::TextSize(TextSize::Large),
            PrefKey::TextSize,
        ),
        (
            json!({"c": "prefs", "id": "session_rows", "patch": "one_line"}),
            PrefPatch::SessionRows(SessionRows::OneLine),
            PrefKey::SessionRows,
        ),
        (
            json!({"c": "prefs", "id": "session_defaults", "patch": [{"agent": "codex", "effort": "high"}]}),
            PrefPatch::SessionDefaults(vec![SessionDefault {
                agent: "codex".into(),
                model: None,
                effort: Some("high".into()),
            }]),
            PrefKey::SessionDefaults,
        ),
    ];
    for (wire, patch, key) in cases {
        let target: PutTarget = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(target, PutTarget::Prefs(patch.clone()));
        assert_eq!(serde_json::to_value(&target).unwrap(), wire);
        assert_eq!(PrefValue::from(patch).key(), key);
    }
    // Each default keeps what the app did before the preference existed.
    for (key, default) in [
        (PrefKey::CaptureKey, json!(null)),
        (PrefKey::TalkKey, json!(null)),
        (PrefKey::KeepDays, json!(0)),
        (PrefKey::TerminalBoldBright, json!(true)),
        (PrefKey::TerminalContrast, json!(true)),
        (PrefKey::TextSize, json!("default")),
        (PrefKey::SessionRows, json!("two_lines")),
        (PrefKey::SessionDefaults, json!([])),
    ] {
        assert_eq!(
            serde_json::to_value(key.default()).unwrap()["value"],
            default
        );
    }
    for bad in [
        json!({"c": "prefs", "id": "capture_key", "patch": "Control+Space"}),
        json!({"c": "prefs", "id": "capture_key", "patch": {"alt": true, "code": "Space"}}),
        json!({"c": "prefs", "id": "talk_key", "patch":
            {"control": true, "alt": false, "shift": false, "meta": false, "code": "Space", "hyper": true}}),
        json!({"c": "prefs", "id": "talk_key", "patch":
            {"control": true, "alt": false, "shift": false, "meta": false, "code": "x".repeat(40)}}),
        json!({"c": "prefs", "id": "keep_days", "patch": 3651}),
        json!({"c": "prefs", "id": "keep_days", "patch": -1}),
        json!({"c": "prefs", "id": "keep_days", "patch": "forever"}),
        json!({"c": "prefs", "id": "terminal_bold_bright", "patch": 1}),
        json!({"c": "prefs", "id": "text_size", "patch": "huge"}),
        json!({"c": "prefs", "id": "session_rows", "patch": "compact"}),
        json!({"c": "prefs", "id": "session_defaults", "patch": [{"agent": "codex", "speed": "fast"}]}),
    ] {
        assert!(
            serde_json::from_value::<PutTarget>(bad.clone()).is_err(),
            "{bad}"
        );
    }
    let days = json!({"c": "prefs", "id": "keep_days", "patch": 4000});
    let why = serde_json::from_value::<PutTarget>(days).unwrap_err();
    assert_eq!(
        why.to_string(),
        "Finished tasks are kept for 1 to 3650 days, or for ever with 0"
    );

    // The rule of a shortcut, as a table: the modifiers held, the key, and why not.
    let rule = [
        // Today's keys, and each system's default for capture.
        ((true, true, false, false, "Space"), None),
        ((false, true, true, false, "Space"), None),
        ((false, true, false, false, "Space"), None),
        ((false, false, false, true, "KeyE"), None),
        ((true, false, true, false, "F5"), None),
        ((true, false, false, false, "Digit1"), None),
        ((true, true, true, true, "Slash"), None),
        ((false, true, false, false, "F12"), None),
        // Not a bare key, and Shift alone does not make one a shortcut.
        ((false, false, false, false, "Space"), Some(Shortcut::BARE)),
        ((false, false, true, false, "KeyA"), Some(Shortcut::BARE)),
        ((false, false, false, false, "F5"), Some(Shortcut::BARE)),
        // A key by its code, of the keys every host registers.
        ((true, false, false, false, "space"), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, " "), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, ""), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, "KeyÄ"), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, "Keya"), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, "KeyAB"), Some(Shortcut::NO_KEY)),
        (
            (true, false, false, false, "Digit10"),
            Some(Shortcut::NO_KEY),
        ),
        ((true, false, false, false, "F0"), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, "F01"), Some(Shortcut::NO_KEY)),
        ((true, false, false, false, "F13"), Some(Shortcut::NO_KEY)),
        (
            (true, false, false, false, "ControlLeft"),
            Some(Shortcut::NO_KEY),
        ),
        (
            (true, false, false, false, "⌃Space"),
            Some(Shortcut::NO_KEY),
        ),
        // What a system keeps, whichever system this is.
        (
            (false, false, false, true, "Space"),
            Some(Shortcut::RESERVED),
        ),
        ((false, false, false, true, "Tab"), Some(Shortcut::RESERVED)),
        ((false, true, false, false, "Tab"), Some(Shortcut::RESERVED)),
        (
            (false, false, false, true, "KeyQ"),
            Some(Shortcut::RESERVED),
        ),
        ((false, true, false, false, "F4"), Some(Shortcut::RESERVED)),
        (
            (true, true, false, false, "Delete"),
            Some(Shortcut::RESERVED),
        ),
        (
            (true, false, true, false, "Escape"),
            Some(Shortcut::RESERVED),
        ),
        (
            (false, false, true, true, "Digit4"),
            Some(Shortcut::RESERVED),
        ),
        // With one more modifier it is another combination.
        ((true, false, false, true, "Space"), None),
        // What Align52's own window keeps is `own_key`'s, by system: not this rule's.
        ((false, false, false, true, "KeyJ"), None),
        ((true, false, true, false, "KeyK"), None),
        ((false, true, false, true, "KeyJ"), None),
        // The keys that answer a waiting question are keys like any other:
        // that no two of Align52's keys are one is `clash`.
        ((true, true, false, false, "KeyY"), None),
        ((true, true, true, false, "KeyJ"), None),
    ];
    for ((control, alt, shift, meta, code), why) in rule {
        let shortcut = key(control, alt, shift, meta, code);
        assert_eq!(shortcut.refused(), why, "{shortcut:?}");
    }
    // The default is a shortcut by its own rule on each system, and never
    // Control-Alt off the Mac, which is AltGr on many keyboards.
    assert_eq!(
        Shortcut::capture(true),
        key(true, true, false, false, "Space")
    );
    assert_eq!(
        Shortcut::capture(false),
        key(false, true, true, false, "Space")
    );
    for mac in [true, false] {
        assert_eq!(Shortcut::capture(mac).refused(), None);
    }
}

#[test]
fn ambient_and_terminal_preferences_put_as_the_wire_says_within_their_bounds() {
    let cases = [
        (
            json!({"c": "prefs", "id": "motion_ambient", "patch": "still"}),
            PrefPatch::MotionAmbient(MotionAmbient::Still),
            PrefKey::MotionAmbient,
        ),
        (
            json!({"c": "prefs", "id": "terminal_font", "patch": "JetBrains Mono"}),
            PrefPatch::TerminalFont("JetBrains Mono".into()),
            PrefKey::TerminalFont,
        ),
        (
            json!({"c": "prefs", "id": "terminal_size", "patch": 16}),
            PrefPatch::TerminalSize(16),
            PrefKey::TerminalSize,
        ),
        (
            json!({"c": "prefs", "id": "terminal_line_height", "patch": 120}),
            PrefPatch::TerminalLineHeight(120),
            PrefKey::TerminalLineHeight,
        ),
        (
            json!({"c": "prefs", "id": "speech_by", "patch":
                {"server": "https://api.groq.com/openai", "model": "whisper-large-v3-turbo"}}),
            PrefPatch::SpeechBy(Some(SpeechBy {
                server: "https://api.groq.com/openai".into(),
                model: "whisper-large-v3-turbo".into(),
            })),
            PrefKey::SpeechBy,
        ),
        (
            json!({"c": "prefs", "id": "speech_languages", "patch": ["de", "en"]}),
            PrefPatch::SpeechLanguages(vec!["de".into(), "en".into()]),
            PrefKey::SpeechLanguages,
        ),
    ];
    // The servers a key is stored for are the core's to write: no patch names them.
    let keys = json!({"c": "prefs", "id": "keys", "patch": ["https://api.openai.com"]});
    assert!(serde_json::from_value::<PutTarget>(keys).is_err());
    for (wire, patch, key) in cases {
        let target: PutTarget = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(target, PutTarget::Prefs(patch.clone()));
        assert_eq!(serde_json::to_value(&target).unwrap(), wire);
        assert_eq!(PrefValue::from(patch).key(), key);
    }
    for (key, default) in [
        (PrefKey::MotionAmbient, json!("breathing")),
        (PrefKey::TerminalFont, json!("")),
        (PrefKey::TerminalSize, json!(14)),
        (PrefKey::TerminalLineHeight, json!(100)),
    ] {
        assert_eq!(
            serde_json::to_value(key.default()).unwrap()["value"],
            default
        );
    }
    for bad in [
        json!({"c": "prefs", "id": "motion_ambient", "patch": "strong"}),
        json!({"c": "prefs", "id": "terminal_font", "patch": "x".repeat(200)}),
        json!({"c": "prefs", "id": "terminal_size", "patch": 7}),
        json!({"c": "prefs", "id": "terminal_size", "patch": 33}),
        json!({"c": "prefs", "id": "terminal_line_height", "patch": 99}),
        json!({"c": "prefs", "id": "terminal_line_height", "patch": 201}),
    ] {
        assert!(serde_json::from_value::<PutTarget>(bad).is_err());
    }
}

#[test]
fn retired_preferences_have_no_key_default_or_write() {
    for (id, patch) in [
        ("route_by", json!(null)),
        ("show_target", json!(false)),
        ("return_sends", json!(true)),
        ("agent", json!("claude")),
        ("yes_key", json!(null)),
        ("no_key", json!(null)),
        ("chatgpt", json!(null)),
        ("own_model", json!(null)),
        ("model_choices", json!(null)),
    ] {
        assert!(serde_json::from_value::<PrefKey>(json!(id)).is_err());
        assert!(
            serde_json::from_value::<PutTarget>(json!({"c":"prefs","id":id,"patch":patch}))
                .is_err()
        );
    }
}

#[test]
fn a_thought_keeps_its_historical_route() {
    // How a thought was routed; one stored before there was such a record has none.
    let route = Routing {
        by: "claude".into(),
        model: Some("haiku".into()),
        pending: false,
        fallback: None,
        quote: Some("that thing from before".into()),
        title: Some("Login redirect".into()),
        lead: None,
        ms: Some(2300),
        others: Vec::new(),
        decided: None,
        lost: false,
    };
    let routed = Thought {
        route: Some(route),
        ..thought()
    };
    let mut wire = serde_json::to_value(&routed).unwrap();
    assert_eq!(
        wire["route"],
        json!({"by": "claude", "model": "haiku", "pending": false, "fallback": null,
               "quote": "that thing from before", "title": "Login redirect", "lead": null,
               "ms": 2300, "others": [], "decided": null})
    );
    // A route stored before a model gave titles reads with none.
    let mut untitled = wire["route"].clone();
    untitled.as_object_mut().unwrap().remove("title");
    let untitled: Routing = serde_json::from_value(untitled).unwrap();
    assert_eq!(untitled.title, None);
    // And one stored before a clear leader started thoughts, with no lead.
    let mut unled = wire["route"].clone();
    unled.as_object_mut().unwrap().remove("lead");
    let unled: Routing = serde_json::from_value(unled).unwrap();
    assert_eq!(unled.lead, None);
    assert_eq!(
        serde_json::from_value::<Thought>(wire.clone()).unwrap(),
        routed
    );
    wire.as_object_mut().unwrap().remove("route");
    assert_eq!(
        serde_json::from_value::<Thought>(wire.clone()).unwrap(),
        thought()
    );

    // How a thought's place came about is one word of a closed set; a
    // thought stored before it was recorded reads with none.
    let words: Vec<_> = (Placed::ALL.iter())
        .map(|p| serde_json::to_value(p).unwrap())
        .collect();
    assert_eq!(
        json!(words),
        json!([
            "picked",
            "name",
            "model",
            "follow_up",
            "answer",
            "kept",
            "kept_answer",
            "kept_name",
            "kept_model"
        ])
    );
    let placed = Thought {
        placed: Some(Placed::FollowUp),
        ..thought()
    };
    assert_eq!(
        serde_json::to_value(&placed).unwrap()["placed"],
        "follow_up"
    );
    assert_eq!(wire["placed"], json!(null));
    wire.as_object_mut().unwrap().remove("placed");
    assert_eq!(serde_json::from_value::<Thought>(wire).unwrap(), thought());

    // `route.terms` is a device's call with no arguments.
    assert_eq!(call::RouteTerms::NAME.as_str(), "route.terms");
    assert_eq!(call::RouteTerms::NAME.access(), Access::Device);
}

#[test]
fn the_answer_keys_are_each_systems_own_and_no_two_of_align52s_keys_are_one() {
    let key = |control: bool, alt: bool, shift: bool, code: &str| Shortcut {
        control,
        alt,
        shift,
        meta: false,
        code: code.into(),
    };
    // Control-Option on a Mac, as in 1.2; Alt-Shift elsewhere, never Control-Alt, which is AltGr there.
    for (which, code) in [(AnswerKey::Question, "KeyJ")] {
        assert_eq!(Shortcut::answer(true, which), key(true, true, false, code));
        assert_eq!(Shortcut::answer(false, which), key(false, true, true, code));
        for mac in [true, false] {
            assert_eq!(Shortcut::answer(mac, which).refused(), None, "{which:?}");
            assert_eq!(
                Shortcut::usual(which.pref(), mac),
                Some(Shortcut::answer(mac, which))
            );
        }
        assert_eq!(AnswerKey::of(which.pref()), Some(which));
    }
    assert_eq!(
        Shortcut::usual(PrefKey::CaptureKey, false),
        Some(Shortcut::capture(false))
    );
    // The talk key with none chosen is the pages' own: Option-Space on a Mac, Control-Space elsewhere.
    assert_eq!(
        Shortcut::usual(PrefKey::TalkKey, true),
        Some(key(false, true, false, "Space"))
    );
    assert_eq!(
        Shortcut::usual(PrefKey::TalkKey, false),
        Some(key(true, false, false, "Space"))
    );
    // As stored, or each system's own: all five keys a person records.
    let mine = key(true, false, true, "KeyK");
    let talk = key(true, false, true, "KeyT");
    for mac in [true, false] {
        let stored = |id: PrefKey| match id {
            PrefKey::QuestionKey => Some(mine.clone()),
            PrefKey::TalkKey => Some(talk.clone()),
            _ => None,
        };
        let used = keys_in_use(mac, stored);
        assert_eq!(
            used,
            vec![
                (PrefKey::CaptureKey, Shortcut::capture(mac)),
                (PrefKey::QuestionKey, mine.clone()),
                (PrefKey::TalkKey, talk.clone()),
            ]
        );
        // No two of the five are one, whichever is recorded, and the sentence names the key that has it already.
        let says = |id: PrefKey| Shortcut::taken(id);
        for id in KEY_PREFS {
            for (other, k) in &used {
                let refused = clash(id, k, &used);
                if *other == id {
                    assert_eq!(refused, None, "{id:?} may stay itself");
                } else {
                    assert_eq!(refused, says(*other), "{id:?} as {other:?}'s key");
                }
            }
        }
        assert_eq!(
            clash(PrefKey::TalkKey, &key(true, true, true, "F7"), &used),
            None
        );
    }
    assert_eq!(Shortcut::taken(PrefKey::Hold), None);
}

#[test]
fn no_recorded_key_is_a_key_of_align52s_own_window_nor_one_every_app_has() {
    let k = |control: bool, alt: bool, shift: bool, meta: bool, code: &str| Shortcut {
        control,
        alt,
        shift,
        meta,
        code: code.into(),
    };
    for mac in [true, false] {
        // Every command in the table, as this system has its key, is refused for every key a person records, in a
        // sentence that names it.
        let mut seen = Vec::new();
        for c in APP_KEYS {
            let key =
                keys::shortcut(c.key, mac).unwrap_or_else(|| panic!("{} has no place", c.key));
            assert!(
                !seen.contains(&key),
                "{} shares its key on {}",
                c.key,
                if mac { "a Mac" } else { "Windows" }
            );
            seen.push(key.clone());
            let says = format!("Align52 uses {} for {}", keys::spell(c.key, mac), c.name);
            for id in KEY_PREFS {
                assert_eq!(
                    own_key(id, &key, mac).as_deref(),
                    Some(says.as_str()),
                    "{id:?} {}",
                    c.key
                );
            }
        }
        // A text field's own keys, for the key held to talk; the others take them from other apps only.
        for f in FIELD_KEYS {
            let written = if mac { f.mac } else { f.windows };
            let key = keys::shortcut(written, true).unwrap();
            if APP_KEYS
                .iter()
                .any(|c| keys::shortcut(c.key, mac).as_ref() == Some(&key))
            {
                continue;
            }
            let says = format!(
                "A text field uses {} for {}",
                keys::spell(written, mac),
                f.name
            );
            assert_eq!(
                own_key(PrefKey::TalkKey, &key, mac),
                Some(says),
                "{written}"
            );
        }
        // The system's command modifier alone with one key belongs to every app: refused for a key taken from other
        // apps, not for the key held to talk; with another modifier, or another modifier alone, it is a key.
        let alone = k(!mac, false, false, mac, "KeyB");
        let other_apps = if mac {
            "Other apps use ⌘ with a single key: hold Control or Option as well"
        } else {
            "Other apps use Ctrl with a single key: hold Alt or Shift as well"
        };
        for id in [PrefKey::CaptureKey, PrefKey::QuestionKey] {
            assert_eq!(every_app(id, &alone, mac), Some(other_apps), "{id:?}");
            assert_eq!(
                every_app(id, &k(!mac, true, false, mac, "KeyB"), mac),
                None,
                "{id:?}"
            );
            assert_eq!(
                every_app(id, &k(!mac, false, true, mac, "KeyB"), mac),
                None,
                "{id:?}"
            );
            assert_eq!(
                every_app(id, &k(mac, false, false, !mac, "KeyB"), mac),
                None,
                "{id:?}"
            );
        }
        assert_eq!(every_app(PrefKey::TalkKey, &alone, mac), None);
        // Each key's own default is a key.
        for id in KEY_PREFS {
            let usual = Shortcut::usual(id, mac).unwrap();
            assert_eq!(own_key(id, &usual, mac), None, "{id:?}");
            assert_eq!(every_app(id, &usual, mac), None, "{id:?}");
        }
    }
    // As the pages write them (ui/src/keys.ts `spell`, whose own test holds the same words).
    for (key, mac, says) in [
        ("⌘N", true, "⌘N"),
        ("⌘N", false, "Ctrl+N"),
        ("⇧⌘D", false, "Ctrl+Shift+E"),
        ("⌘[", false, "Alt+←"),
        ("⌘↓", false, "Ctrl+End"),
        ("⌘Z", false, "Ctrl+Z"),
        ("⌘,", false, "Ctrl+,"),
        ("⌘1", false, "Ctrl+1"),
        ("⌘⌫", false, "Ctrl+Backspace"),
        ("⌘⌫", true, "⌘⌫"),
        ("⌃⌘S", true, "⌃⌘S"),
        ("⌃⌘S", false, "Ctrl+Shift+S"),
    ] {
        assert_eq!(keys::spell(key, mac), says, "{key}");
    }
    let tasks = keys::shortcut("⌘1", true).unwrap();
    assert_eq!(tasks, k(false, false, false, true, "Digit1"));
    assert_eq!(
        own_key(PrefKey::CaptureKey, &tasks, true).as_deref(),
        Some("Align52 uses ⌘1 for General in Settings")
    );
    assert_eq!(
        keys::shortcut("⌘1", false).unwrap(),
        k(true, false, false, false, "Digit1")
    );
    // J now steps between machines. K stays free after the Composer retired.
    let key = keys::shortcut("⌘K", true).unwrap();
    assert_eq!(own_key(PrefKey::CaptureKey, &key, true), None);
    assert_eq!(keys::spell("⌘J", false), "Ctrl+Shift+J");
    assert_eq!(keys::spell("⇧⌘J", false), "Ctrl+Shift+H");
}

/// A page of this build is connected to a core of 2.0.0 while the terminals it keeps run on (an update). What that
/// core sends, without the fields that came after it, is read: an agent names no program (and takes no command of
/// the person's), and the terms say nothing of what is cut.
#[test]
fn what_a_core_of_2_0_0_answers_is_read_without_the_fields_that_came_after_it() {
    let agent = json!({
        "id": "claude", "name": "Claude Code", "supported": true, "rev": 4, "checked": 1_790_000_000_000u64,
        "own": false, "note": null, "checks": true,
        "options": [{"id": "web", "name": "Web search", "allows": "Searches the web"}],
        "installed": true, "version": "2.4.1", "signed_in": true, "identity": null, "stale": false,
        "limited": null, "events": true, "resume": true, "permissions": "core", "questions": "core"
    });
    let read: AgentHealth = serde_json::from_value(agent).unwrap();
    assert_eq!((read.program.as_str(), read.command_fails), ("", None));
    let terms = json!({
        "instructions": "You are the router of Align52.", "sends": ["the task, as you said or typed it"],
        "terms": 3, "tools": [{"agent": "claude", "model": "haiku", "pays": "plan", "ms": 3700}]
    });
    let read: RouteTerms = serde_json::from_value(terms).unwrap();
    assert_eq!((read.cuts.as_str(), read.terms), ("", 3));
}

#[test]
fn model_choice_more_flag_omits_when_false_and_round_trips_when_true() {
    let main = ModelChoice {
        id: "claude-opus-5-5".into(),
        label: "Opus 5.5".into(),
        efforts: vec!["low".into(), "high".into()],
        more: false,
    };
    let main_val = serde_json::to_value(&main).unwrap();
    assert!(main_val.get("more").is_none(), "{main_val}");
    assert_eq!(
        serde_json::from_value::<ModelChoice>(main_val).unwrap(),
        main
    );

    let overflow = ModelChoice {
        id: "claude-mythos-5-2".into(),
        label: "Mythos 5.2".into(),
        efforts: vec!["medium".into(), "high".into()],
        more: true,
    };
    let overflow_val = serde_json::to_value(&overflow).unwrap();
    assert_eq!(overflow_val.get("more"), Some(&json!(true)));
    assert_eq!(
        serde_json::from_value::<ModelChoice>(overflow_val).unwrap(),
        overflow
    );
}

#[test]
fn optional_usage_additions_omit_when_none_and_read_when_absent() {
    let day = UsageDay {
        day: "2026-12-09".into(),
        agent: "claude".into(),
        model: Some("unknown".into()),
        project: None,
        tokens: Tokens::default(),
        sub_agents: Tokens::default(),
        known: Known::Measured,
        value_usd: None,
    };
    let day_json = serde_json::to_value(&day).unwrap();
    assert!(day_json.get("value_usd").is_none());
    assert_eq!(serde_json::from_value::<UsageDay>(day_json).unwrap(), day);

    let limit = UsageLimit {
        kind: LimitKind::Weekly,
        name: "seven_day".into(),
        state: LimitState::Used {
            percent: 20.0,
            resets: None,
        },
        read: time(10),
        source: LimitSource::GetUsage,
        elsewhere: None,
    };
    let limit_json = serde_json::to_value(&limit).unwrap();
    assert!(limit_json.get("elsewhere").is_none());
    assert_eq!(
        serde_json::from_value::<UsageLimit>(limit_json).unwrap(),
        limit
    );
}

#[test]
fn each_board_entry_point_has_a_route_and_an_access_decision() {
    use align52_proto::board::BoardRoute::*;
    let expected = [
        ("pages.list", Read, Access::Either),
        ("pages.content", Read, Access::Either),
        ("pages.anchor_notes", Read, Access::Either),
        ("pages.record", Journal, Access::Device),
        ("pages.upload", Upload, Access::Either),
        ("pages.edit", Edit, Access::Either),
        ("pages.take_back", Journal, Access::Device),
        ("pages.cell", Cell, Access::Device),
        ("pages.give", Give, Access::Device),
        ("pages.answer_read", Read, Access::Device),
        ("pages.answer", Edit, Access::Device),
        ("pages.answer_sketch", Read, Access::Device),
        ("session.page_hook", Hook, Access::Session),
        ("settings.project", Settings, Access::Device),
    ];
    for &name in Name::ALL {
        let wire = name.as_str();
        let wanted = expected.iter().find(|row| row.0 == wire);
        assert_eq!(
            wanted.is_some(),
            wire.starts_with("pages.") || matches!(wire, "session.page_hook" | "settings.project")
        );
        assert_eq!(
            align52_proto::board::BoardRoute::for_name(name),
            wanted.map(|row| row.1)
        );
        if let Some(row) = wanted {
            assert_eq!(name.access(), row.2);
        }
    }
}

#[test]
fn page_state_chosen_wire_word_and_edit_round_trip() {
    let words: Vec<_> = PageState::ALL
        .iter()
        .map(|s| serde_json::to_value(s).unwrap())
        .collect();
    assert_eq!(
        json!(words),
        json!(["draft", "chosen", "truth", "idea_bin"])
    );
    assert_eq!(
        serde_json::from_value::<PageState>(json!("chosen")).unwrap(),
        PageState::Chosen
    );

    let edit = PageEdit::Chosen {
        name: "app/board".into(),
        text: "Buckets by state".into(),
    };
    let wire = serde_json::to_value(&edit).unwrap();
    assert_eq!(
        wire,
        json!({
            "kind": "chosen",
            "name": "app/board",
            "text": "Buckets by state"
        })
    );
    assert_eq!(serde_json::from_value::<PageEdit>(wire).unwrap(), edit);
}
