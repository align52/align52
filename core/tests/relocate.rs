//! Moving a data folder whole (`align52 move-data`, `relocate`): on a
//! fixture folder made by the store, never a person's.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::Command;

use align52_core::relocate::{self, Refused};
use align52_core::store::Store;
use align52_proto::Time;
use rusqlite::Connection;

/// A fresh folder under the system's temporary folder, removed afterwards.
struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Dir {
        let path =
            align52_test_folder::root().join(format!("align52-move-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        // Canonical, as the core names the copies of projects; on Windows as a person writes it, without `\\?\`.
        Dir(align52_core::working_folder(
            fs::canonicalize(path).unwrap(),
        ))
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A data folder at `data` with a database the store made, and records that
/// name places inside the folder and one place outside it.
fn fixture(data: &Path) {
    fs::create_dir_all(data.join("worktrees")).unwrap();
    let (store, _) = Store::open(&data.join("core.db"), Time::new(1).unwrap()).unwrap();
    drop(store);
    let db = Connection::open(data.join("core.db")).unwrap();
    let inside = data.join("worktrees").join("0123456789abcdef");
    let doc = serde_json::json!({
        "workdir": { "path": inside.to_str().unwrap(), "branch": "align52/0123456789abcdef" },
        "phase": "done", "read": true,
        "text": data.to_str().unwrap(),
        "brief": inside.to_str().unwrap(),
        "elsewhere": format!("{} Older/x", data.to_str().unwrap()),
        "outside": "/somewhere/else",
    });
    db.execute(
        "INSERT INTO thoughts (id, rev, data) VALUES ('fixture', 1, ?1)",
        [doc.to_string()],
    )
    .unwrap();
}

fn read(data: &Path) -> serde_json::Value {
    let db = Connection::open(data.join("core.db")).unwrap();
    let text: String = db
        .query_row("SELECT data FROM thoughts WHERE id = 'fixture'", [], |r| {
            r.get(0)
        })
        .unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
fn a_folder_moves_whole_with_its_records_rewritten_and_a_copy_of_its_database_kept() {
    let dir = Dir::new("whole");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    fs::write(from.join("host-device.json"), "{}").unwrap();
    {
        let db = Connection::open(from.join("core.db")).unwrap();
        db.execute(
            "INSERT INTO seeds VALUES ('fixture', ?1, 1, ?1)",
            [from.to_str().unwrap()],
        )
        .unwrap();
    }
    let moved = relocate::run(&from, &to).unwrap();
    assert!(!from.exists(), "the old folder is gone");
    assert!(
        to.join("host-device.json").is_file(),
        "everything in it came along"
    );
    assert_eq!(
        moved.backup.as_deref(),
        Some(to.join("core.before-move.db").as_path())
    );
    // The task, scratch project, and seed all move.
    assert_eq!(moved.records, 3);
    let db = Connection::open(to.join("core.db")).unwrap();
    let seed: (String, String) = db
        .query_row("SELECT folder,text FROM seeds", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(
        seed,
        (to.to_str().unwrap().into(), from.to_str().unwrap().into())
    );
    let scratch: String = db
        .query_row(
            "SELECT folder FROM projects WHERE data ->> 'kind' = 'scratch'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(Path::new(&scratch), to.join("scratch"));
    let doc = read(&to);
    let path = |v: &serde_json::Value| PathBuf::from(v.as_str().unwrap());
    assert_eq!(
        path(&doc["workdir"]["path"]),
        to.join("worktrees").join("0123456789abcdef")
    );
    assert_eq!(path(&doc["text"]), from);
    assert_eq!(path(&doc["brief"]), from.join("worktrees/0123456789abcdef"));
    // A path that only begins with the folder's name is another place.
    assert_eq!(
        doc["elsewhere"],
        format!("{} Older/x", from.to_str().unwrap())
    );
    assert_eq!(doc["outside"], "/somewhere/else");
    // The copy is the database as it was before the move.
    let before = Connection::open(to.join("core.before-move.db")).unwrap();
    let text: String = before
        .query_row("SELECT data FROM thoughts WHERE id = 'fixture'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(text.contains("Old"), "{text}");
    // The store opens what was moved.
    Store::open(&to.join("core.db"), Time::new(1).unwrap()).unwrap();
}

/// Windows takes a folder's name in any case and the records name it as the
/// system does: a folder given in another case moves with them rewritten.
/// Only there: Linux keeps such names apart.
#[cfg(windows)]
#[test]
fn a_folder_named_in_another_case_moves_with_its_records_rewritten() {
    let dir = Dir::new("case");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    let named = PathBuf::from(from.to_str().unwrap().to_uppercase());
    let moved = relocate::run(&named, &to).unwrap();
    assert_eq!(moved.records, 2);
    let db = Connection::open(to.join("core.db")).unwrap();
    let scratch: String = db
        .query_row(
            "SELECT folder FROM projects WHERE data ->> 'kind' = 'scratch'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(Path::new(&scratch), to.join("scratch"));
    let doc = read(&to);
    assert_eq!(
        PathBuf::from(doc["workdir"]["path"].as_str().unwrap()),
        to.join("worktrees/0123456789abcdef")
    );
    assert_eq!(PathBuf::from(doc["text"].as_str().unwrap()), from);
}

#[test]
fn nothing_moves_while_a_core_holds_the_folder_or_is_starting_there() {
    let dir = Dir::new("held");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    for lock in ["core.lock", "start.lock"] {
        let held = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(from.join(lock))
            .unwrap();
        held.lock().unwrap();
        assert!(
            matches!(relocate::run(&from, &to), Err(Refused::Running)),
            "{lock}"
        );
        assert!(
            from.join("core.db").is_file() && !to.exists(),
            "{lock}: nothing changed"
        );
        assert!(
            !from.join("core.before-move.db").exists(),
            "{lock}: not even the copy"
        );
        drop(held);
    }
    // Let go, the folder moves. (A process another test starts at that moment may hold a copy of the lock until it
    // has started its program: a lock belongs to the open file, which a child shares until then.)
    let mut tries = 0;
    let moved = loop {
        match relocate::run(&from, &to) {
            Err(Refused::Running) if tries < 50 => tries += 1,
            other => break other,
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    moved.unwrap();
}

#[test]
fn nothing_moves_onto_a_folder_that_exists_or_from_one_that_does_not() {
    let dir = Dir::new("there");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    fs::create_dir_all(&to).unwrap();
    assert!(matches!(relocate::run(&from, &to), Err(Refused::Failed(_))));
    assert!(from.join("core.db").is_file());
    fs::remove_dir(&to).unwrap();
    assert!(matches!(
        relocate::run(&dir.0.join("nothing"), &to),
        Err(Refused::Failed(_))
    ));
    assert!(!to.exists());
}

#[test]
fn a_folder_without_a_database_moves_too() {
    let dir = Dir::new("empty");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fs::create_dir_all(from.join("models")).unwrap();
    // An older backup moves as a regular file. This move took no database copy.
    fs::write(from.join("core.before-move.db"), "old backup").unwrap();
    let moved = relocate::run(&from, &to).unwrap();
    assert!(to.join("models").is_dir() && moved.backup.is_none() && moved.records == 0);
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[test]
fn the_copies_of_projects_are_found_by_their_projects_at_their_new_place() {
    let dir = Dir::new("worktrees");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    let repo = dir.0.join("project");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("a.txt"), "a").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "a",
        ],
    );
    let copy = from.join("worktrees").join("0123456789abcdef");
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "align52/0123456789abcdef",
            copy.to_str().unwrap(),
        ],
    );
    let db = Connection::open(from.join("core.db")).unwrap();
    db.execute(
        "INSERT INTO projects(id,rev,data) VALUES ('project',1,json_object('folder',?1))",
        [repo.to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "UPDATE thoughts SET data=json_set(data,'$.project_id','project') WHERE id='fixture'",
        [],
    )
    .unwrap();
    drop(db);
    fs::remove_file(copy.join(".git")).unwrap();
    let moved = relocate::run(&from, &to).unwrap();
    assert_eq!(
        (moved.worktrees, moved.repaired),
        (1, 1),
        "{:?}",
        moved.unrepaired
    );
    let list = git(&repo, &["worktree", "list", "--porcelain"]);
    let at = to.join("worktrees").join("0123456789abcdef");
    let shown = list.lines().any(|l| {
        l.strip_prefix("worktree ")
            .is_some_and(|p| Path::new(p) == at)
    });
    assert!(shown, "{list}");
    assert!(!list.contains("prunable"), "{list}");
    assert_eq!(git(&at, &["status", "--porcelain"]), "");

    // Compare the repair with Git writing the same registration at the same path.
    let admin = repo.join(".git/worktrees/0123456789abcdef");
    let records = || {
        [
            at.join(".git"),
            admin.join("gitdir"),
            admin.join("commondir"),
        ]
        .map(|p| fs::read(p).unwrap())
    };
    let repaired = records();
    let aside = dir.0.join("aside");
    let at = at.to_str().unwrap();
    let aside = aside.to_str().unwrap();
    git(&repo, &["worktree", "move", at, aside]);
    git(&repo, &["worktree", "move", aside, at]);
    assert_eq!(repaired, records());
}

#[test]
fn a_sandbox_moves_from_its_record_only_after_teardown() {
    let dir = Dir::new("sandbox-move");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    let repo = from.join("project");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-qm",
            "base",
            "--allow-empty",
        ],
    );
    let workdir = align52_core::FixtureGit::new(&from, vec![])
        .unwrap()
        .prepare(
            &repo,
            &align52_core::state::Worktree::New {
                name: "123456789abc".into(),
            },
        )
        .unwrap();
    let mut store = serde_json::json!({"v":1, "sandboxes":[{
        "id":align52_proto::Uuid::new_v4(), "name":"sandbox", "project_id":align52_proto::ProjectId::mint(),
        "project_name":"project", "repo":repo, "workdir":workdir, "image":"fixture", "network":"none",
        "runtime":"docker", "container":"fixture", "state":"running", "created":1
    }]});
    let save = |value: &serde_json::Value| {
        fs::write(from.join("sandboxes.json"), value.to_string()).unwrap()
    };
    save(&store);
    assert!(
        matches!(relocate::run(&from, &to), Err(Refused::Failed(why)) if why.contains("End the running sandboxes"))
    );
    assert!(!to.exists());
    store["sandboxes"][0]["state"] = "awaiting_settle".into();
    save(&store);
    fs::write(Path::new(&workdir.path).join(".git"), "incomplete fixture").unwrap();
    let moved = relocate::run(&from, &to).unwrap();
    assert_eq!(
        (moved.worktrees, moved.repaired),
        (1, 1),
        "{:?}",
        moved.unrepaired
    );
    let state: serde_json::Value =
        serde_json::from_slice(&fs::read(to.join("sandboxes.json")).unwrap()).unwrap();
    let record = &state["sandboxes"][0];
    assert_eq!(
        Path::new(record["repo"].as_str().unwrap()),
        to.join("project")
    );
    let work = Path::new(record["workdir"]["path"].as_str().unwrap());
    assert_eq!(
        work.canonicalize().unwrap(),
        to.join("worktrees/123456789abc").canonicalize().unwrap()
    );
    assert_eq!(
        git(work, &["branch", "--show-current"]).trim(),
        workdir.branch
    );
    assert!(!git(&to.join("project"), &["worktree", "list", "--porcelain"]).contains("prunable"));
}

#[test]
fn the_move_reports_a_worktrees_directory_it_cannot_read() {
    let dir = Dir::new("broken-copies");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fs::create_dir(&from).unwrap();
    fs::write(from.join("worktrees"), "not a directory").unwrap();
    let moved = relocate::run(&from, &to).unwrap();
    assert_eq!(moved.unrepaired.len(), 1);
    assert!(moved.unrepaired[0].contains(to.join("worktrees").to_str().unwrap()));
}

#[test]
fn neither_endpoint_opens_during_a_move_and_a_killed_move_can_be_finished() {
    use std::process::{Child, Stdio};
    use std::time::{Duration, Instant};
    struct Running(Child);
    impl Drop for Running {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    for phase in ["before-rename", "after-rename", "after-rewrite"] {
        let dir = Dir::new(phase);
        let from = dir.0.join("Old");
        let to = dir.0.join("New");
        fixture(&from);
        let gate = dir.0.join("gate");
        let hold = File::create(&gate).unwrap();
        hold.lock().unwrap();
        let align52 = || Command::new(env!("CARGO_BIN_EXE_align52"));
        let mut cmd = align52();
        cmd.arg("move-data")
            .arg("--from")
            .arg(&from)
            .arg("--data")
            .arg(&to)
            .env("ALIGN52_FIXTURE_MOVE_PHASE", phase)
            .env("ALIGN52_FIXTURE_MOVE_GATE", &gate);
        let mut mover = Running(cmd.spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(15);
        while !gate.with_extension("ready").exists() {
            assert!(
                mover.0.try_wait().unwrap().is_none() && Instant::now() < deadline,
                "{phase}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        let serve = |path: &Path| {
            let mut c = align52();
            c.arg("serve")
                .arg("--data")
                .arg(path)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            c
        };
        let starters = [&from, &to].map(|p| Running(serve(p).spawn().unwrap()));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(from.exists(), phase == "before-rename");
        assert_eq!(to.exists(), phase != "before-rename");
        drop(mover);
        // Kernel unlock wakes both starts. The journals still keep them out.
        for mut starter in starters {
            while starter.0.try_wait().unwrap().is_none() {
                assert!(Instant::now() < deadline, "startup used an unfinished move");
                std::thread::sleep(Duration::from_millis(10));
            }
            use std::io::Read;
            let mut why = String::new();
            starter
                .0
                .stderr
                .take()
                .unwrap()
                .read_to_string(&mut why)
                .unwrap();
            assert!(
                why.contains("Finish the interrupted data move"),
                "{phase}: {why}"
            );
        }
        #[cfg(unix)]
        {
            let alias = dir.0.join("alias");
            std::os::unix::fs::symlink(if from.exists() { &from } else { &to }, &alias).unwrap();
            assert!(
                String::from_utf8_lossy(&serve(&alias).output().unwrap().stderr)
                    .contains("Finish the interrupted data move")
            );
        }
        let moved = relocate::run(&from, &to).unwrap();
        assert!(moved.backup.unwrap().exists());
        assert_eq!(
            Path::new(read(&to)["workdir"]["path"].as_str().unwrap()),
            to.join("worktrees/0123456789abcdef")
        );
        assert!(!from.exists());
    }
}

#[test]
fn a_move_into_its_own_folder_leaves_the_database_and_backup_alone() {
    let dir = Dir::new("nested");
    let from = dir.0.join("Old");
    fixture(&from);
    assert!(matches!(
        relocate::run(&from, &from.join("New")),
        Err(Refused::Failed(_))
    ));
    assert!(!from.join("core.before-move.db").exists());
    assert!(!from.join(".New.align52-moving").exists());
}

#[cfg(unix)]
#[test]
fn replacing_a_partial_move_journal_preserves_the_file_a_link_points_to() {
    let dir = Dir::new("partial");
    let from = dir.0.join("old");
    let to = dir.0.join("new");
    fixture(&from);
    let personal = dir.0.join("notes");
    fs::write(&personal, "keep").unwrap();
    std::os::unix::fs::symlink(&personal, dir.0.join(".new.align52-moving.partial")).unwrap();
    relocate::run(&from, &to).unwrap();
    assert_eq!(fs::read_to_string(personal).unwrap(), "keep");
}

#[test]
fn move_clears_generated_runtime_files_and_keeps_user_data() {
    let dir = Dir::new("generated");
    let (from, to) = (dir.0.join("Old"), dir.0.join("New"));
    fixture(&from);
    for folder in ["bin", "shims", "shell", "agents"] {
        fs::create_dir_all(from.join(folder)).unwrap();
        fs::write(from.join(folder).join("stale"), "old").unwrap();
    }
    fs::write(from.join("core.sock"), "").unwrap();
    fs::create_dir_all(from.join("models")).unwrap();
    fs::write(from.join("models/ggml.bin"), "weights").unwrap();
    relocate::run(&from, &to).unwrap();
    for folder in ["bin", "shims", "shell", "agents"] {
        assert!(!to.join(folder).exists(), "{folder} should be cleared");
    }
    assert!(!to.join("core.sock").exists());
    assert_eq!(
        fs::read_to_string(to.join("models/ggml.bin")).unwrap(),
        "weights"
    );
}
