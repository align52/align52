use super::*;
#[cfg(unix)]
use std::time::Instant;

fn target(root: &Path, name: &str, data: &[u8]) -> Target {
    let digest = agreement::digest(data);
    let blob = PageFile {
        name: name.into(),
        digest: digest.clone(),
    };
    files::atomic(&root.join(format!("{DIR}/pages/files/{digest}")), data).unwrap();
    Target {
        root: root.into(),
        blob,
        form: "cell".into(),
        ordinal: None,
        sidecar: format!("{DIR}/pages/output/test.json"),
    }
}

#[cfg(unix)]
fn job() -> Job {
    Job {
        stop: AtomicBool::new(false),
        changed: tokio::sync::watch::channel(0).0,
        out: Mutex::new(output(CellState::Running, String::new())),
    }
}

#[test]
fn sessions_cannot_call_any_cell_action() {
    let call = Name::parse("pages.cell").unwrap();
    assert!(call.access().permits(Identity::Device));
    assert!(!call.access().permits(Identity::Session));
    assert!(!call.access().permits(Identity::Anonymous));
    assert!(crate::calls::supported(VERSION).contains(&call.as_str().to_string()));
}

#[test]
fn notebook_projection_preserves_the_kernel_and_stored_outputs() {
    let bytes = br##"{"metadata":{"kernelspec":{"name":"tidepool"}},"cells":[{"cell_type":"markdown","source":"# Pools"},{"cell_type":"code","source":["2+2"],"outputs":[{"text":"4"}]}]}"##;
    assert_eq!(
        notebook_pieces(std::str::from_utf8(bytes).unwrap()),
        ["cell-1", "cell-2"]
    );
    let projected: Value =
        serde_json::from_slice(&notebook_piece(bytes, "cell-2").unwrap()).unwrap();
    assert_eq!(projected["cells"].as_array().unwrap().len(), 1);
    assert_eq!(projected["cells"][0]["outputs"][0]["text"], "4");
    assert_eq!(projected["metadata"]["kernelspec"]["name"], "tidepool");
    assert!(notebook_piece(bytes, "cell-0").is_none());
}

#[cfg(unix)]
fn shell(source: &str) -> process::Program {
    let root = align52_test_folder::root();
    process::prepare(&target(&root, "example.sh", source.as_bytes()), None).unwrap()
}

#[cfg(unix)]
#[test]
fn output_and_time_limits_end_the_process_group() {
    let root = align52_test_folder::root();
    let job = job();
    let (state, _) = process::execute(
        &root,
        shell("while :; do printf 12345678; done"),
        &job,
        TIME_LIMIT,
        17,
    )
    .unwrap();
    assert_eq!(state, CellState::OutputLimit);
    assert_eq!(job.out.lock().unwrap().text, "12345678123456781");
    let (state, _) = process::execute(
        &root,
        shell("sleep 10 & wait"),
        &job,
        Duration::from_millis(30),
        17,
    )
    .unwrap();
    assert_eq!(state, CellState::TimedOut);
}

#[cfg(unix)]
#[test]
fn stop_keeps_streamed_output_and_a_fresh_reader_recovers_it() {
    let root = align52_test_folder::root();
    let source = b"printf ready; sleep 10";
    let t = target(&root, "pulse.sh", source);
    let make = || t.clone();
    let runs = RunningCells::default();
    let start = runs
        .apply(make(), CellAction::Run { database: None })
        .unwrap()
        .unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    let read = || runs.apply(make(), CellAction::Read).unwrap().unwrap();
    while read().text != "ready" {
        assert!(Instant::now() < until);
        std::thread::yield_now();
    }
    assert!(
        runs.apply(
            make(),
            CellAction::Stop {
                run: "older-run".into()
            }
        )
        .is_err()
    );
    runs.apply(
        make(),
        CellAction::Stop {
            run: start.run.clone(),
        },
    )
    .unwrap();
    while read().state == CellState::Running {
        assert!(Instant::now() < until);
        std::thread::yield_now();
    }
    let stored = RunningCells::default()
        .apply(make(), CellAction::Read)
        .unwrap()
        .unwrap();
    assert_eq!(stored.state, CellState::Stopped);
    assert_eq!(stored.text, "ready");
    assert_eq!(stored.run, start.run);
}

#[test]
fn sqlite_requires_an_existing_file_in_the_project() {
    let root = align52_test_folder::root();
    let sql = target(&root, "laps.sql", b"select 1;");
    for path in ["../outside.sqlite", "missing.sqlite"] {
        assert!(process::prepare(&sql, Some(path.into())).is_err());
    }
    assert!(!root.join("missing.sqlite").exists());
    fs::write(root.join("laps.sqlite"), []).unwrap();
    assert!(process::prepare(&sql, Some("laps.sqlite".into())).is_ok());
}

#[test]
fn wave_one_notebook_cells_get_addresses_without_changing_the_index_on_read() {
    let root = align52_test_folder::root();
    let t = target(
        &root,
        "laps.ipynb",
        br#"{"cells":[{"source":"one"},{"source":"two"}]}"#,
    );
    let p = BoardPage {
        publication: None,
        publish_folder: None,
        run_reason: None,
        runnable: None,
        kept_on_board: None,
        place: None,
        generation: None,
        anchor_watch: None,
        followed_file: None,
        area: None,
        name: "laps".into(),
        title: "Laps".into(),
        form: "notebook".into(),
        files: vec![t.blob],
        maker: PageMaker {
            target: None,
            agent: "you".into(),
            session: None,
        },
        time: crate::effects::wall(),
        version: "old".into(),
        state: PageState::Draft,
        selected: None,
        pieces: vec![],
        threads: vec![],
        anchors: vec![],
        described_files_changed: false,
        binned: None,
        chosen_note: None,
        rank: None,
        touched: None,
        answers: None,
    };
    let raw = encode(&BTreeMap::from([("laps".into(), p)]))
        .unwrap()
        .unwrap();
    files::atomic(&root.join(DIR).join(INDEX), raw.as_bytes()).unwrap();
    assert_eq!(super::index(&root).unwrap().pages[0].pieces.len(), 2);
    let fetch = super::fetch(
        &root,
        FetchPage {
            name: "laps/cell-2".into(),
            version: None,
            project_id: None,
            file: None,
            offset: Offset::ZERO,
        },
    )
    .unwrap();
    assert!(String::from_utf8(fetch.bytes).unwrap().contains("two"));
    assert_eq!(files::document(&root, INDEX).unwrap().unwrap(), raw);
}

#[test]
fn a_selected_react_piece_still_reads_its_attached_picture() {
    let root = align52_test_folder::root();
    let maker = PageMaker {
        target: None,
        agent: "you".into(),
        session: None,
    };
    let show = PageEdit::Show(ShowPage {
        run_reason: None,
        fresh_name: None,
        source_path: None,
        name: Some("laps".into()),
        title: None,
        area: None,
        files: vec!["laps.jsx".into(), "frame.png".into()],
        threads: vec![],
        anchors: vec![],
        pieces: vec![],
        answer: None,
        marks: None,
        pick_one: None,
    });
    locked(&root, |p| {
        p.edit_pages(
            show,
            vec![br#"<b data-piece="split">Lap</b>"#.to_vec(), vec![1, 2, 3]],
            maker.clone(),
        )
    })
    .unwrap();
    locked(&root, |p| {
        p.edit_pages(
            PageEdit::Built {
                name: "laps/split".into(),
            },
            vec![],
            maker,
        )
    })
    .unwrap();
    for name in ["laps", "laps/split"] {
        let reply = super::fetch(
            &root,
            FetchPage {
                name: name.into(),
                version: None,
                project_id: None,
                file: Some("frame.png".into()),
                offset: Offset::ZERO,
            },
        )
        .unwrap();
        assert_eq!(reply.file, "frame.png");
        assert_eq!(reply.bytes, [1, 2, 3]);
    }
}
