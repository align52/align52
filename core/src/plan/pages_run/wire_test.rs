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
