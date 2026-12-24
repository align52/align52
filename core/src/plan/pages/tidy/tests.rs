use super::*;

const NOW_DAY: u64 = DAY;

fn maker(agent: &str) -> PageMaker {
    PageMaker {
        target: None,
        agent: agent.into(),
        session: (agent != "you").then(SessionId::mint),
    }
}
fn show(name: &str, text: &str) -> (PageEdit, Vec<Vec<u8>>) {
    (
        PageEdit::Show(ShowPage {
            run_reason: None,
            fresh_name: None,
            source_path: None,
            files: vec!["page.md".into()],
            area: Some("app".into()),
            name: Some(name.into()),
            title: None,
            threads: vec![],
            anchors: vec![],
            pieces: vec![],
            answer: None,
            marks: None,
            pick_one: None,
        }),
        vec![text.as_bytes().to_vec()],
    )
}
fn edit(root: &Path, edit: PageEdit, input: Vec<Vec<u8>>, by: &PageMaker) -> String {
    locked(root, |p| p.edit_pages(edit, input, by.clone())).unwrap()
}
fn put(root: &Path, name: &str, text: &str, by: &PageMaker) {
    let (e, input) = show(name, text);
    edit(root, e, input, by);
}
fn days_ago(n: u64) -> Time {
    Time::new(crate::effects::wall().get() - n * NOW_DAY).unwrap()
}
fn days_on(n: u64) -> Time {
    Time::new(crate::effects::wall().get() + n * NOW_DAY).unwrap()
}
fn pages(root: &Path) -> Index {
    decode(files::document(root, INDEX).unwrap().as_deref()).unwrap()
}
fn page(root: &Path, name: &str) -> BoardPage {
    pages(root).remove(name).unwrap()
}
/// Drives time: rewrites the stored index as if the change had happened earlier.
fn rewrite(root: &Path, change: impl FnOnce(&mut Index)) {
    let mut index = pages(root);
    change(&mut index);
    let path = files::path(root, &format!("{DIR}/{INDEX}")).unwrap();
    fs::write(path, encode(&index).unwrap().unwrap()).unwrap();
}
fn idle(root: &Path, name: &str, days: u64) {
    rewrite(root, |index| {
        let page = index.get_mut(name).unwrap();
        page.time = days_ago(days);
        page.touched = None;
    });
}
fn sweep(root: &Path, since: Time, now: Time) -> Tidied {
    locked(root, |p| p.tidy(since, now)).unwrap()
}
const EARLY: Time = Time::ZERO;

#[test]
fn a_session_end_leaves_drafts_free_and_another_session_takes_one_over() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    put(root, "plan", "# Plan", &claude);
    let shown: Vec<_> = pages(root).values().cloned().collect();
    let running = BTreeSet::from([claude.session.unwrap()]);
    // While the session runs its draft is its own; once it ends the draft is free.
    assert!(free(&shown, &running, None).is_empty());
    assert_eq!(free(&shown, &BTreeSet::new(), None), ["app/plan"]);
    // A draft made on another device may still be worked on there.
    let mut elsewhere = shown.clone();
    elsewhere[0].maker.target = Some("devbox".into());
    assert!(free(&elsewhere, &BTreeSet::new(), None).is_empty());
    assert_eq!(
        free(&elsewhere, &BTreeSet::new(), Some("devbox")),
        ["app/plan"]
    );
    // The person's own drafts and chosen pages are no free drafts.
    let mut own = shown.clone();
    own[0].maker = maker("you");
    assert!(free(&own, &BTreeSet::new(), None).is_empty());
    let mut chosen = shown.clone();
    chosen[0].state = PageState::Chosen;
    assert!(free(&chosen, &BTreeSet::new(), None).is_empty());

    // Another session shows the draft again under the same name and owns it.
    let codex = maker("codex");
    let reply = {
        let (e, input) = show("plan", "# Plan, finished");
        edit(root, e, input, &codex)
    };
    assert!(reply.starts_with("Renewed app/plan"), "{reply}");
    let taken = page(root, "app/plan");
    assert_eq!(taken.maker, codex);
    assert_eq!(taken.state, PageState::Draft);
    let running = BTreeSet::from([codex.session.unwrap()]);
    assert!(free(&[taken], &running, None).is_empty());
}

#[test]
fn the_listing_names_free_drafts_in_a_part_of_their_own() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    put(root, "plan", "# Plan", &claude);
    put(root, "older", "# Older", &claude);
    let mut listed = index(root).unwrap();
    assert_eq!(
        summary(&listed),
        "Areas: app.\napp/older (draft), app/plan (draft)"
    );
    listed.tidy = Some(BoardTidy {
        free: vec!["app/plan".into(), "app/gone".into()],
        due: BTreeMap::new(),
    });
    assert_eq!(
        summary(&listed),
        "Areas: app.\napp/older (draft), app/plan (draft)\n\
         Free drafts: app/plan. Show one again to take it over, or bin it with a reason."
    );
    // The next session may bin a free draft another agent made, with a reason.
    let codex = maker("codex");
    edit(
        root,
        PageEdit::Bin {
            names: vec!["app/plan".into()],
            reason: Some("Superseded by app/older".into()),
        },
        vec![],
        &codex,
    );
    assert_eq!(page(root, "app/plan").state, PageState::IdeaBin);
}

#[test]
fn untouched_drafts_go_to_the_idea_bin_after_the_draft_span() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    let person = maker("you");
    for name in ["old", "fresh", "kept", "chosen", "built"] {
        put(root, name, &format!("# {name}"), &claude);
    }
    put(root, "mine", "# Mine", &person);
    edit(
        root,
        PageEdit::Chosen {
            name: "app/chosen".into(),
            text: "Take the chosen one".into(),
        },
        vec![],
        &claude,
    );
    edit(
        root,
        PageEdit::Built {
            name: "app/built".into(),
        },
        vec![],
        &claude,
    );
    for name in ["app/old", "app/kept", "app/chosen", "app/built", "app/mine"] {
        idle(root, name, 15);
    }
    idle(root, "app/fresh", 13);
    rewrite(root, |index| {
        index.get_mut("app/kept").unwrap().kept_on_board = Some(true);
    });
    let now = crate::effects::wall();

    let swept = sweep(root, EARLY, now);
    assert_eq!(swept.binned, ["app/old"]);
    let old = page(root, "app/old");
    assert_eq!(old.state, PageState::IdeaBin);
    let info = old.binned.unwrap();
    assert_eq!(info.reason.as_deref(), Some("Untouched 14 days"));
    assert_eq!(info.automatic, Some(true));
    assert_eq!(info.by, claude);
    assert_eq!(info.at, now);
    let record = Plan::load(root)
        .unwrap()
        .record_page(&ReadRecord {
            project_id: None,
            before: None,
            decisions: false,
        })
        .unwrap();
    assert!(
        record
            .lines
            .iter()
            .any(|r| r.action == "moved to the idea bin"
                && r.thing == "app/old"
                && r.reason.as_deref() == Some("Untouched 14 days"))
    );
    for name in ["app/fresh", "app/kept", "app/mine"] {
        assert_eq!(page(root, name).state, PageState::Draft, "{name}");
    }
    assert_eq!(page(root, "app/chosen").state, PageState::Chosen);
    assert_eq!(page(root, "app/built").state, PageState::Truth);
}

#[test]
fn a_touch_starts_the_idle_time_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    let person = maker("you");
    for name in ["noted", "changed", "placed", "renewed", "back", "untouched"] {
        put(root, name, &format!("# {name}"), &claude);
    }
    let note = |target: &str, text: &str| {
        edit(
            root,
            PageEdit::Note {
                target: target.into(),
                text: text.into(),
            },
            vec![],
            &person,
        );
    };
    let notes_now =
        || notes::decode(files::document(root, notes::NOTES).unwrap().as_deref()).unwrap();
    note("app/changed", "First thought");
    let first = notes_now().into_values().next().unwrap();
    edit(
        root,
        PageEdit::SaveNote {
            id: None,
            version: None,
            text: "Loose".into(),
            place: Some(PagePlace { x: 0, y: 0 }),
            on: None,
        },
        vec![],
        &person,
    );
    let loose = notes_now()
        .into_values()
        .find(|n| n.text == "Loose")
        .unwrap();
    edit(
        root,
        PageEdit::Bin {
            names: vec!["app/back".into()],
            reason: None,
        },
        vec![],
        &claude,
    );
    for name in pages(root).keys() {
        idle(root, name, 15);
    }
    // A note put on a draft, a note on a draft changed, a note placed onto a draft.
    note("app/noted", "Keep this one");
    edit(
        root,
        PageEdit::SaveNote {
            id: Some(first.id),
            version: Some(first.version),
            text: "Second thought".into(),
            place: None,
            on: None,
        },
        vec![],
        &person,
    );
    edit(
        root,
        PageEdit::PlaceNote {
            id: loose.id,
            place: PagePlace { x: 0, y: 0 },
            on: Some("app/placed".into()),
        },
        vec![],
        &person,
    );
    // Shown again, and brought back from the idea bin.
    put(root, "renewed", "# Renewed", &claude);
    let back = page(root, "app/back");
    edit(
        root,
        PageEdit::RestorePage {
            name: "app/back".into(),
            version: back.version,
        },
        vec![],
        &person,
    );
    let back = page(root, "app/back");
    assert_eq!(back.state, PageState::Draft);
    assert_eq!(back.kept_on_board, None);

    let now = crate::effects::wall();
    let swept = sweep(root, EARLY, now);
    assert_eq!(swept.binned, ["app/untouched"]);
    // Fourteen days after the touches, the touched drafts go too.
    let later = sweep(root, EARLY, days_on(15));
    assert_eq!(later.binned.len(), 5, "{later:?}");

    // The person moves cards in their bucket.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for name in ["first", "second", "third"] {
        put(root, name, &format!("# {name}"), &claude);
        idle(root, &format!("app/{name}"), 15);
    }
    edit(
        root,
        PageEdit::Order {
            names: vec!["app/first".into(), "app/second".into(), "app/third".into()],
        },
        vec![],
        &person,
    );
    let moved: Vec<String> = pages(root)
        .into_iter()
        .filter(|(_, p)| p.touched.is_some())
        .map(|(k, _)| k)
        .collect();
    assert!(!moved.is_empty());
    let swept = sweep(root, EARLY, now);
    assert!(swept.binned.iter().all(|k| !moved.contains(k)), "{swept:?}");

    // Moving the whole area touches its pages.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "moved", "# Moved", &claude);
    idle(root, "app/moved", 15);
    edit(
        root,
        PageEdit::PlaceArea {
            area: "app".into(),
            places: BTreeMap::from([("app/moved".into(), PagePlace { x: 40, y: 40 })]),
        },
        vec![],
        &person,
    );
    assert!(sweep(root, EARLY, now).binned.is_empty());
}

#[test]
fn bin_entries_leave_for_good_after_the_bin_span() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    let person = maker("you");
    put(root, "old", "# Old\nonly here", &claude);
    put(root, "recent", "# Recent", &claude);
    put(root, "shared", "# Shared twin", &claude);
    put(root, "twin", "# Shared twin", &claude);
    put(root, "split", "# Split\n## Keep\nA\n## Drop\nB", &claude);
    edit(
        root,
        PageEdit::Note {
            target: "app/old".into(),
            text: "On the old page".into(),
        },
        vec![],
        &person,
    );
    edit(
        root,
        PageEdit::SaveNote {
            id: None,
            version: None,
            text: "Binned thought".into(),
            place: Some(PagePlace { x: 0, y: 0 }),
            on: None,
        },
        vec![],
        &person,
    );
    let notes_now =
        || notes::decode(files::document(root, notes::NOTES).unwrap().as_deref()).unwrap();
    let thought = notes_now()
        .into_values()
        .find(|n| n.text == "Binned thought")
        .unwrap();
    edit(
        root,
        PageEdit::BinNote {
            id: thought.id.clone(),
            version: thought.version.clone(),
        },
        vec![],
        &person,
    );
    edit(
        root,
        PageEdit::Bin {
            names: vec![
                "app/old".into(),
                "app/recent".into(),
                "app/shared".into(),
                "app/split/drop".into(),
            ],
            reason: Some("Superseded".into()),
        },
        vec![],
        &claude,
    );
    let old_file = page(root, "app/old").files[0].digest.clone();
    let shared_file = page(root, "app/shared").files[0].digest.clone();
    let file = |digest: &str| root.join(DIR).join("pages/files").join(digest);
    assert!(file(&old_file).is_file());
    // The entries rested 31 days in the idea bin, except app/recent.
    rewrite(root, |index| {
        for name in ["app/old", "app/shared"] {
            index.get_mut(name).unwrap().binned.as_mut().unwrap().at = days_ago(31);
        }
        let split = index.get_mut("app/split").unwrap();
        let drop = split.pieces.iter_mut().find(|p| p.name == "drop").unwrap();
        drop.binned.as_mut().unwrap().at = days_ago(31);
    });
    let mut notes = notes_now();
    notes
        .get_mut(&thought.id)
        .unwrap()
        .binned
        .as_mut()
        .unwrap()
        .at = days_ago(31);
    fs::write(
        files::path(root, &format!("{DIR}/{}", notes::NOTES)).unwrap(),
        notes::encode(&notes).unwrap().unwrap(),
    )
    .unwrap();
    let now = crate::effects::wall();

    let swept = sweep(root, EARLY, now);
    assert_eq!(
        swept.deleted,
        [
            "app/old".to_owned(),
            "app/shared".into(),
            "app/split/drop".into(),
            format!("note:{}", thought.id),
        ]
    );
    let left = pages(root);
    assert!(!left.contains_key("app/old") && !left.contains_key("app/shared"));
    assert_eq!(left["app/recent"].state, PageState::IdeaBin);
    assert!(left["app/split"].pieces.iter().all(|p| p.name != "drop"));
    assert_eq!(left["app/twin"].state, PageState::Draft);
    // Version files go with their entry unless another page keeps them.
    assert!(!file(&old_file).exists());
    assert!(file(&shared_file).is_file());
    // The note in the bin and the note on the deleted page are gone.
    assert!(notes_now().is_empty());
    let record = Plan::load(root)
        .unwrap()
        .record_page(&ReadRecord {
            project_id: None,
            before: None,
            decisions: false,
        })
        .unwrap();
    for thing in ["app/old", "app/shared", "app/split/drop"] {
        assert!(
            record.lines.iter().any(|r| r.action == "deleted for good"
                && r.thing == thing
                && r.reason.as_deref() == Some("30 days in the idea bin")),
            "{thing}"
        );
    }
    assert!(
        record
            .lines
            .iter()
            .any(|r| r.action == "deleted note for good" && r.thing == thought.id)
    );
    // A day before its span ends an entry stays.
    assert!(sweep(root, EARLY, days_on(29)).deleted.is_empty());
    assert_eq!(sweep(root, EARLY, days_on(31)).deleted, ["app/recent"]);
}

#[test]
fn nothing_leaves_unannounced_after_the_update() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    put(root, "ancient", "# Ancient", &claude);
    put(root, "binned", "# Binned", &claude);
    edit(
        root,
        PageEdit::Bin {
            names: vec!["app/binned".into()],
            reason: None,
        },
        vec![],
        &claude,
    );
    idle(root, "app/ancient", 100);
    rewrite(root, |index| {
        index
            .get_mut("app/binned")
            .unwrap()
            .binned
            .as_mut()
            .unwrap()
            .at = days_ago(100);
    });
    // Time first ran yesterday: both count from then.
    let since = days_ago(1);
    let due = due(pages(root).values(), std::iter::empty(), since);
    let day = |n: u64| Time::new(since.get() + n * NOW_DAY).unwrap();
    assert_eq!(due["app/ancient"], day(14));
    assert_eq!(due["app/binned"], day(30));
    assert_eq!(
        sweep(root, since, crate::effects::wall()),
        Tidied::default()
    );
    let swept = sweep(root, since, day(14));
    assert_eq!(swept.binned, ["app/ancient"]);
    assert!(swept.deleted.is_empty());
    assert_eq!(sweep(root, since, day(30)).deleted, ["app/binned"]);
}

#[test]
fn due_names_drafts_pieces_and_notes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let claude = maker("claude");
    put(root, "plan", "# Plan\n## A\nx\n## B\ny", &claude);
    put(root, "mine", "# Mine", &maker("you"));
    edit(
        root,
        PageEdit::Bin {
            names: vec!["app/plan/b".into()],
            reason: None,
        },
        vec![],
        &claude,
    );
    rewrite(root, |index| {
        let plan = index.get_mut("app/plan").unwrap();
        plan.time = days_ago(20);
        plan.touched = Some(days_ago(3));
    });
    let note = BoardNote {
        id: "thought".into(),
        text: "Thought".into(),
        maker: maker("you"),
        time: days_ago(9),
        version: "v".into(),
        place: None,
        on: None,
        binned: Some(BinInfo {
            by: maker("you"),
            reason: None,
            at: days_ago(2),
            automatic: None,
        }),
    };
    let index = pages(root);
    let due = due(index.values(), [&note], EARLY);
    let after = |t: Time, n: u64| Time::new(t.get() + n * NOW_DAY).unwrap();
    let plan = &index["app/plan"];
    assert_eq!(due["app/plan"], after(plan.touched.unwrap(), 14));
    let piece = plan.pieces.iter().find(|p| p.name == "b").unwrap();
    assert_eq!(
        due["app/plan/b"],
        after(piece.binned.as_ref().unwrap().at, 30)
    );
    assert_eq!(
        due["note:thought"],
        after(note.binned.as_ref().unwrap().at, 30)
    );
    assert!(!due.contains_key("app/mine"));
}

#[test]
fn time_first_ran_is_remembered_once() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) =
        crate::store::Store::open(&dir.path().join("core.db"), Time::ZERO).unwrap();
    let project = ProjectId::mint();
    let tx = store.begin().unwrap();
    assert_eq!(tx.tidy_since(project).unwrap(), None);
    let first = days_ago(3);
    tx.start_tidy(project, first).unwrap();
    tx.start_tidy(project, crate::effects::wall()).unwrap();
    assert_eq!(tx.tidy_since(project).unwrap(), Some(first));
}

#[test]
fn warmed_reads_notice_equal_length_edits_replacement_deletion_and_invalid_json() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "one", "First", &maker("claude"));
    let file = root.join(DIR).join(INDEX);
    let list = || locked(root, |plan| plan.current_pages());
    let first = list().unwrap();
    // Change the 4.0.2-readable disk row, without expanding it with the companion details.
    let mut changed = decode(Some(&fs::read_to_string(&file).unwrap())).unwrap();
    let original = changed["app/one"].title.clone();
    changed.get_mut("app/one").unwrap().title = "X".repeat(original.len());
    let raw = encode(&changed).unwrap().unwrap();
    let previous = fs::read(&file).unwrap();
    assert_eq!(previous.len(), raw.len());
    let modified = file.metadata().unwrap().modified().unwrap();
    fs::write(&file, raw).unwrap();
    fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let second = list().unwrap();
    assert_ne!(first.version, second.version);
    assert_ne!(first.pages[0].title, second.pages[0].title);
    let other = root.join("new");
    fs::write(&other, previous).unwrap();
    fs::File::options()
        .write(true)
        .open(&other)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH)
        .unwrap();
    fs::rename(other, &file).unwrap();
    assert_eq!(list().unwrap(), first);
    fs::write(&file, b"{").unwrap();
    assert!(list().is_err());
    fs::remove_file(file).unwrap();
    assert!(list().unwrap().pages.is_empty());
}

#[test]
fn recovery_precedes_reuse_after_the_index_was_published_without_its_record() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let agent = maker("claude");
    put(root, "one", "First", &agent);
    let list = || locked(root, |plan| plan.current_pages()).unwrap();
    let before = list();
    let stopped = std::panic::catch_unwind(|| {
        files::STOP_AFTER.set(Some(1));
        put(root, "one", "Second", &agent);
    });
    assert!(stopped.is_err());
    assert!(root.join(DIR).join(".pending-edit.json").exists());
    assert_eq!(before, list());
    assert_eq!(text_for_test(root), "First");
}

fn text_for_test(root: &Path) -> String {
    let content = locked(root, |plan| {
        plan.current_page_content(FetchPage {
            project_id: None,
            name: "app/one".into(),
            file: None,
            offset: Offset::ZERO,
            version: None,
        })
    })
    .unwrap();
    String::from_utf8(content.bytes).unwrap()
}

#[test]
fn bin_accounting_updates_histories_and_preserves_the_restore_path() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let agent = maker("claude");
    let person = maker("you");
    put(root, "one", "First", &agent);
    put(root, "one", "Second", &agent);
    let bin = || {
        edit(
            root,
            PageEdit::Bin {
                names: vec!["app/one".into()],
                reason: None,
            },
            vec![],
            &person,
        )
    };
    bin();
    let list = || locked(root, |plan| plan.current_pages()).unwrap();
    let priced = || list().bin_disk.unwrap();
    let before = priced();
    assert_eq!(before.file_count, 2);
    assert_eq!(before.total_bytes, 11);
    assert_eq!(before, priced());
    // Change only a historical reference, preserving file size and
    // mtime. A stats pass may observe the edit before a board reader.
    let first = agreement::digest(b"First");
    let other = agreement::digest(b"Second");
    let record = files::listed(root, "record", "jsonl")
        .unwrap()
        .into_iter()
        .map(|path| root.join(DIR).join(path))
        .find(|path| fs::read_to_string(path).unwrap().contains(&first))
        .unwrap();
    let original = fs::read_to_string(&record).unwrap();
    let mtime = record.metadata().unwrap().modified().unwrap();
    fs::write(&record, original.replace(&first, &other)).unwrap();
    fs::File::options()
        .write(true)
        .open(&record)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
    with_lock(root, statistics).unwrap();
    assert_eq!(priced().total_bytes, 6);
    files::atomic(&record, original.as_bytes()).unwrap();
    assert_eq!(priced(), before);
    put(root, "two", "First", &agent);
    assert_eq!(priced().total_bytes, 6);
    edit(
        root,
        PageEdit::RestorePage {
            name: "app/one".into(),
            version: page(root, "app/one").version,
        },
        vec![],
        &person,
    );
    assert!(list().bin_disk.is_none());
    assert_eq!(text_for_test(root), "Second");
}

#[test]
fn a_replacement_during_a_watch_scan_restarts_with_one_coherent_version() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "one", "First", &maker("claude"));
    let file = root.join(DIR).join(INDEX);
    let mut next = pages(root);
    next.get_mut("app/one").unwrap().title = "Later".into();
    let staged = root.join("staged");
    fs::write(&staged, encode(&next).unwrap().unwrap()).unwrap();
    let mut reads = 0;
    let title = watch::stable_scan(|| {
        with_lock(root, |root| {
            let generation = snapshot::load(root)?;
            let notes = generation.notes(root)?;
            reads += 1;
            if reads == 1 {
                fs::rename(&staged, &file).unwrap();
            }
            generation.validate(root, &notes)?;
            Ok(generation.pages["app/one"].title.clone())
        })
    })
    .unwrap();
    assert_eq!(title, "Later");
    assert_eq!(reads, 2);
}

#[test]
fn rereading_neither_sweeps_due_drafts_nor_repairs_bad_data() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "plan", "# Plan", &maker("fixture"));
    rewrite(root, |index| {
        let page = index.get_mut("app/plan").unwrap();
        page.time = Time::new(1).unwrap();
        page.touched = None;
    });
    let path = root.join(DIR).join(INDEX);
    let bytes = fs::read(&path).unwrap();
    for bin in [false, true] {
        let index = read_index(root, bin).unwrap();
        assert_eq!(index.pages.len(), 1);
        assert_eq!(index.pages[0].state, PageState::Draft);
        assert_eq!(due(&index.pages, [], EARLY)["app/plan"].get(), 1 + 14 * DAY);
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    let pending = root.join(DIR).join(".pending-edit.json");
    fs::write(&pending, "interrupted").unwrap();
    assert_eq!(read_index(root, false).unwrap_err().code, Code::Busy);
    assert_eq!(fs::read(&pending).unwrap(), b"interrupted");
    assert_eq!(fs::read(&path).unwrap(), bytes);
    fs::remove_file(pending).unwrap();
    fs::write(&path, "broken").unwrap();
    assert!(read_index(root, true).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"broken");
    fs::write(&path, bytes).unwrap();
    let result = sweep(root, EARLY, Time::new(1 + 14 * DAY).unwrap());
    assert_eq!(result.binned, ["app/plan"]);
}
