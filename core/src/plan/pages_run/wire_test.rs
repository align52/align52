use super::*;

#[test]
fn the_window_can_read_cell_output_but_an_agent_and_the_command_cannot_run_it() {
    let folder = Folder::new("cell-wire");
    let core = Core::start_with(&folder, &["--fixture-token", &"19".repeat(32)]);
    let mut device = core.device();
    let mut session = core
        .hello_with(
            Versions(VERSION, VERSION),
            Some(Auth::Session {
                token: Secret([0x19; 32]),
            }),
        )
        .unwrap();
    // An authenticated session gets denied even with an invalid project:
    // access is checked before argument decoding or looking up the page.
    for action in [
        json!({"kind":"run","database":null}),
        json!({"kind":"stop","run":"old"}),
        json!({"kind":"read"}),
        json!({"kind":"run_notebook","view":"pane"}),
        json!({"kind":"close_notebook","view":"pane"}),
        json!({"kind":"watch","run":"old","after":0}),
        json!({"kind":"save_preview","markup":"text"}),
    ] {
        assert!(
            matches!(raw(&mut session, "pages.cell", json!({"action":action})),
            Outcome::Err(e) if e.code == Code::Denied)
        );
    }
    assert!(
        matches!(raw(&mut device, "pages.cell", json!({})), Outcome::Err(e) if e.code == Code::Invalid)
    );
    for args in [["run", "laps"], ["pages.cell", "laps"]] {
        let reply = Command::new(EXE)
            .args(args)
            .current_dir(&folder.0)
            .env("HOME", &folder.0)
            .env_remove("ALIGN52_SOCKET")
            .env_remove("ALIGN52_TOKEN")
            .output()
            .unwrap();
        assert_eq!(reply.status.code(), Some(64));
    }
}

#[cfg(unix)]
#[test]
#[ignore = "requires Node with TypeScript support, sqlite3 and a disposable Jupyter environment"]
fn a_device_runs_each_interpreter_in_the_shown_project() {
    use align52_proto::*;
    use std::{
        fs,
        time::{Duration, Instant},
    };
    let folder = Folder::new("cell-project");
    let core = Core::start(&folder);
    let mut device = core.device();
    let project = folder.0.join("tidepool");
    fs::create_dir(&project).unwrap();
    let venv = std::env::var("ALIGN52_TEST_JUPYTER").expect("give the test's Jupyter environment");
    std::os::unix::fs::symlink(venv, project.join(".venv")).unwrap();
    fs::write(project.join("marker.txt"), "tidepool").unwrap();
    fs::write(project.join("training.sqlite"), []).unwrap();
    let project_id = device
        .call::<call::ProjectAdd>(&AddProject {
            id: ProjectId::mint(),
            name: None,
            folder: project.to_string_lossy().into(),
            create: false,
        })
        .unwrap()
        .unwrap();
    let nb = r#"{"metadata":{"kernelspec":{"name":"python3"}},"cells":[{"cell_type":"markdown","source":"Splits"},{"cell_type":"code","source":["print(open('marker.txt').read(), flush=True)"],"outputs":[]}]}"#;
    for (file, source, expected) in [
        ("laps.py", "print(open('marker.txt').read())", "tidepool"),
        (
            "laps.js",
            "console.log(require('node:fs').readFileSync('marker.txt','utf8'))",
            "tidepool",
        ),
        ("laps.ts", "const n: number = 42; console.log(n)", "42"),
        ("laps.sh", "cat marker.txt", "tidepool"),
        ("laps.sql", "SELECT 42 AS laps;", "42"),
        ("laps.ipynb", nb, "tidepool"),
    ] {
        device
            .call::<call::PagesUpload>(&UploadPage {
                project_id: None,
                name: file.into(),
                offset: Offset::ZERO,
                bytes: source.as_bytes().into(),
            })
            .unwrap()
            .unwrap();
        device
            .call::<call::PagesEdit>(&EditPage {
                project_id: Some(project_id),
                edit: PageEdit::Show(ShowPage {
                    run_reason: None,
                    fresh_name: None,
                    source_path: None,
                    name: Some("laps".into()),
                    title: None,
                    area: None,
                    files: vec![file.into()],
                    threads: vec![],
                    anchors: vec![],
                    pieces: vec![],
                    answer: None,
                    marks: None,
                    pick_one: None,
                }),
            })
            .unwrap()
            .unwrap();
        let content = device
            .call::<call::PagesContent>(&FetchPage {
                name: "laps".into(),
                project_id: Some(project_id),
                file: None,
                offset: Offset::ZERO,
                version: None,
            })
            .unwrap()
            .unwrap();
        let is_book = file.ends_with("ipynb");
        assert_eq!(content.form, if is_book { "notebook" } else { "cell" });
        let mut args = PageCell {
            project_id,
            name: "laps".into(),
            version: content.version,
            cell: is_book.then_some(1),
            action: CellAction::Read,
        };
        assert_eq!(
            device.call::<call::PagesCell>(&args).unwrap().unwrap(),
            None
        );
        args.action = CellAction::Run {
            database: file.ends_with("sql").then(|| "training.sqlite".into()),
        };
        let started = device
            .call::<call::PagesCell>(&args)
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(started.state, CellState::Running);
        if is_book {
            assert_eq!(content.pieces, ["cell-1", "cell-2"]);
            args.name = "laps/cell-2".into();
            args.cell = Some(0);
        }
        args.action = CellAction::Watch {
            run: started.run.clone(),
            after: started.sequence,
        };
        let until = Instant::now() + Duration::from_secs(35);
        loop {
            let out = device
                .call::<call::PagesCell>(&args)
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(out.run, started.run);
            if out.state != CellState::Running {
                assert_eq!(out.state, CellState::Finished, "{file}: {out:?}");
                assert!(out.text.contains(expected), "{file}: {out:?}");
                break;
            }
            assert!(Instant::now() < until);
            args.action = CellAction::Watch {
                run: out.run,
                after: out.sequence,
            };
        }
        args.action = CellAction::Read;
        args.version = "a stale revision".into();
        assert_eq!(
            device
                .call::<call::PagesCell>(&args)
                .unwrap()
                .unwrap_err()
                .code,
            Code::Conflict
        );
    }
}

// Exercise the owner side of the remote protocol on a private local socket.
// A second CLI process writes via the normal journal without signalling this
// core. Both a parked list and the next content request must see its edit.
#[test]
fn linked_owner_observes_an_independent_show_and_rejects_the_old_revision() {
    use align52_core::client;
    use align52_proto::{board::*, *};
    use std::fs;

    let data = Folder::new("linked-data");
    let folder = Folder::new("linked-folder");
    let root = common::known_folder(&folder.0);
    fs::create_dir_all(root.join(".align52/project")).unwrap();
    let show = |text: &str| {
        fs::write(root.join("draft.md"), text).unwrap();
        let out = Command::new(EXE)
            .current_dir(&root)
            .args(["show", "draft.md", "--in", "app", "--as", "draft"])
            .env("HOME", &root)
            .env_remove("ALIGN52_DATA")
            .env_remove("ALIGN52_TOKEN")
            .env_remove("ALIGN52_SOCKET")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    show("First");
    let core = Core::start(&data);
    let id = core
        .device()
        .call::<call::ProjectAdd>(&AddProject {
            id: ProjectId::mint(),
            folder: root.to_string_lossy().into(),
            name: None,
            create: false,
        })
        .unwrap()
        .unwrap();
    let stream = client::connect(&core.data).unwrap();
    #[cfg(unix)]
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(20)))
        .unwrap();
    let mut host = client::Client::hello(
        stream,
        Hello {
            v: Versions(VERSION, VERSION),
            role: Role::Host,
            client: "linked-owner".into(),
            auth: Some(Auth::Device {
                device: DeviceId::mint(),
                key: Secret([9; 32]),
                register: Some(Register {
                    name: "host".into(),
                }),
            }),
            abilities: vec![call::HostBoardForward::NAME.as_str().into()],
        },
    )
    .unwrap()
    .unwrap();
    let owner = Uuid::now_v7();
    let origin = Uuid::now_v7();
    let project = Uuid::now_v7();
    let member = ProjectId::mint();
    host.call::<call::RemoteProjectBind>(&ProjectBind {
        discard_waiting: vec![],
        project_id: id,
        owner_project_id: id,
        member_target: owner,
        board: ProjectBoard {
            owner,
            epoch: 7,
            project,
            members: vec![
                Member {
                    target: owner,
                    project_id: id,
                    checkout: root.to_string_lossy().into(),
                },
                Member {
                    target: origin,
                    project_id: member,
                    checkout: "other".into(),
                },
            ],
        },
    })
    .unwrap()
    .unwrap();
    let apply = |name: &str, args| BoardApply {
        origin_target: origin,
        validation: None,
        forward: BoardForward {
            project,
            epoch: 7,
            request: Uuid::now_v7(),
            member_project_id: member,
            actor: BoardActor::Device,
            approval: None,
            samples: vec![],
            checkout: None,
            upload_group: None,
            name: name.into(),
            args,
        },
    };
    let before = host
        .call::<call::RemoteBoardApply>(&apply("pages.list", json!({})))
        .unwrap()
        .unwrap()
        .result;
    assert_eq!(before["epoch"], 7);
    assert_eq!(before["project"], json!(project));
    let wait = CallId(9123);
    host.send(&call::RemoteBoardApply::request(
        wait,
        &apply("pages.list", json!({"since":before["version"]})),
    ))
    .unwrap();
    common::status(&mut host);
    show("Later");
    let after = loop {
        if let Frame::Control(Control::Reply(reply)) = host.recv().unwrap()
            && reply.id == wait
        {
            break call::RemoteBoardApply::result(reply.outcome)
                .unwrap()
                .result;
        }
    };
    assert_ne!(before["version"], after["version"]);
    let fetch = |index: &serde_json::Value| {
        apply(
            "pages.content",
            json!({"name":"app/draft","version":index["pages"][0]["version"],"offset":0}),
        )
    };
    assert_eq!(
        host.call::<call::RemoteBoardApply>(&fetch(&before))
            .unwrap()
            .unwrap_err()
            .code,
        Code::Conflict
    );
    let content = host
        .call::<call::RemoteBoardApply>(&fetch(&after))
        .unwrap()
        .unwrap()
        .result;
    assert_eq!(content["bytes"], json!(b"Later"));
    #[cfg(unix)]
    {
        let mut other = core.device();
        other
            .stream()
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        for inspect in [false, true] {
            let held = fs::File::open(&root).unwrap();
            held.lock().unwrap();
            let notes = apply(
                "pages.anchor_notes",
                json!({
                    "name":"app/draft","version":after["pages"][0]["version"],
                    "_board_inspect":inspect,
                }),
            );
            host.send(&call::RemoteBoardApply::request(CallId(9125), &notes))
                .unwrap();
            common::status(&mut other);
            drop(held);
            loop {
                if let Frame::Control(Control::Reply(reply)) = host.recv().unwrap() {
                    assert_eq!(reply.id, CallId(9125));
                    call::RemoteBoardApply::result(reply.outcome).unwrap();
                    break;
                }
            }
        }
    }
    // All ten sessions use one owner connection. Even with the folder
    // locked, hook replies must arrive in request order without refusals.
    #[cfg(unix)]
    {
        let held = fs::File::open(&root).unwrap();
        held.lock().unwrap();
        for n in 1..=10 {
            let mut begin = apply("session.page_hook", json!(PageHook::PageBegin));
            begin.forward.actor = BoardActor::Session {
                session: SessionId::try_from(Uuid::now_v7()).unwrap(),
                terminal: TerminalId::mint(),
                agent: "claude".into(),
            };
            host.send(&call::RemoteBoardApply::request(CallId(9200 + n), &begin))
                .unwrap();
        }
        for n in 1..=10 {
            loop {
                if let Frame::Control(Control::Reply(reply)) = host.recv().unwrap() {
                    assert_eq!(reply.id, CallId(9200 + n));
                    call::RemoteBoardApply::result(reply.outcome).unwrap();
                    break;
                }
            }
        }
    }
    // The host can still receive a status reply on the very same socket
    // while content is blocked on another process's folder lock.
    #[cfg(unix)]
    {
        let held = fs::File::open(&root).unwrap();
        held.lock().unwrap();
        let request = CallId(9124);
        host.send(&call::RemoteBoardApply::request(request, &fetch(&after)))
            .unwrap();
        common::status(&mut host);
        drop(held);
        loop {
            if let Frame::Control(Control::Reply(reply)) = host.recv().unwrap()
                && reply.id == request
            {
                let read = call::RemoteBoardApply::result(reply.outcome).unwrap();
                assert_eq!(read.result["bytes"], json!(b"Later"));
                break;
            }
        }
    }
    let mut stale = fetch(&after);
    stale.forward.epoch = 6;
    assert_eq!(
        host.call::<call::RemoteBoardApply>(&stale)
            .unwrap()
            .unwrap_err()
            .code,
        Code::Denied
    );
    #[cfg(unix)]
    {
        let mut editor = core.device();
        let held = fs::File::open(&root).unwrap();
        held.lock().unwrap();
        editor
            .send(&call::PagesEdit::request(
                CallId(9126),
                &EditPage {
                    project_id: Some(id),
                    edit: PageEdit::Built {
                        name: "app/draft".into(),
                    },
                },
            ))
            .unwrap();
        editor
            .send(&call::CoreStatus::request(CallId(9127), &Empty {}))
            .unwrap();
        host.stream()
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        common::status(&mut host);
        drop(held);
        let mut expected = 9126;
        while expected <= 9127 {
            if let Frame::Control(Control::Reply(reply)) = editor.recv().unwrap() {
                assert_eq!(reply.id, CallId(expected));
                assert!(matches!(reply.outcome, Outcome::Ok(_)), "{reply:?}");
                expected += 1;
            }
        }
    }
    // Losing the first reply and retrying an edit must reuse its receipt.
    let edit = apply(
        "pages.edit",
        json!({"edit":{"kind":"built","name":"app/draft"}}),
    );
    let mut revision = None;
    for _ in 0..2 {
        host.call::<call::RemoteBoardApply>(&edit).unwrap().unwrap();
        let listed = host
            .call::<call::RemoteBoardApply>(&apply("pages.list", json!({})))
            .unwrap()
            .unwrap()
            .result;
        let current = &listed["pages"][0]["version"];
        assert_ne!(current, &after["pages"][0]["version"]);
        assert_eq!(revision.get_or_insert_with(|| current.clone()), current);
    }
}
