//! Moving a data folder whole to another place (`align52 move-data --from
//! <folder> --data <folder>`).
//!
//! Design §3, moving the data folder. Startup shares an external lock and a
//! move takes it exclusively. Before copying the database, the mover checks
//! the inner startup, core and Unix terminal locks. It closes the inner files
//! for rename. The external lock covers path rewriting and git repair too.
//! Each endpoint has a sibling journal so a killed move can be resumed by
//! the same command. The database copy travels as `core.before-move.db`.
//! A first rewrite that fails rolls its transaction back and returns the
//! folder to its source. A resumed rewrite keeps its journals for retry.

use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::path::{Path, PathBuf};

use rusqlite::Connection;

/// Why a move did not happen.
#[derive(Debug)]
pub enum Refused {
    /// A core runs in the folder, or one is starting: nothing was changed.
    Running,
    /// Anything else, said in a sentence; nothing was changed, or what was
    /// changed was put back.
    Failed(String),
}

/// What a move did.
#[derive(Debug, Default, serde::Serialize)]
pub struct Moved {
    /// Where the copy of the database made before the move is now.
    pub backup: Option<PathBuf>,
    /// Records rewritten to name the new folder.
    pub records: usize,
    /// Copies of projects in the folder, and of those, the ones git now
    /// finds at their new place.
    pub worktrees: usize,
    pub repaired: usize,
    /// A sentence for each copy git could not repair.
    pub unrepaired: Vec<String>,
}

const BACKUP: &str = "core.before-move.db";

fn exclusive() -> std::io::Result<File> {
    let file = crate::move_gate::lock_file()?;
    // A queued exclusive lock on Windows holds later readers behind it.
    // One of those readers may be the child of a host already holding start.lock.
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(10))
            }
            Err(std::fs::TryLockError::Error(e)) => return Err(e),
        }
    }
    Ok(file)
}

/// Moves the folder `from` to `to`, which must not exist yet.
pub fn run(from: &Path, to: &Path) -> Result<Moved, Refused> {
    let failed = |what: &str, e: &dyn std::fmt::Display| Refused::Failed(format!("{what}: {e}"));
    let _moving = exclusive().map_err(|e| failed("the move cannot be locked", &e))?;
    let mark = |path: &Path| {
        crate::move_gate::journal(path).map_err(|e| failed("invalid data folder", &e))
    };
    let journals = [mark(to)?, mark(from)?];
    let from_abs = std::path::absolute(from).map_err(|e| failed("invalid source", &e))?;
    let to_abs = std::path::absolute(to).map_err(|e| failed("invalid destination", &e))?;
    let endpoints = (from_abs, to_abs);
    let mut saved = None;
    for path in &journals {
        match fs::read(path) {
            Ok(bytes) => {
                let pairs: Vec<(PathBuf, PathBuf)> = serde_json::from_slice(&bytes)
                    .map_err(|e| failed("the move journal cannot be read", &e))?;
                if pairs.first() != Some(&endpoints) || saved.as_ref().is_some_and(|p| p != &pairs)
                {
                    return Err(Refused::Failed(format!(
                        "Finish the move recorded in {} first.",
                        path.display()
                    )));
                }
                saved = Some(pairs);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(failed("the move journal cannot be read", &e)),
        }
    }
    let resumed = saved.is_some()
        && !from
            .try_exists()
            .map_err(|e| failed("cannot read the source", &e))?;
    if !resumed
        && let (Ok(source), Some(parent)) = (from.canonicalize(), to.parent())
        && let Ok(target_parent) = parent.canonicalize()
        && target_parent.starts_with(&source)
    {
        return Err(Refused::Failed(
            "The destination is inside the folder being moved.".into(),
        ));
    }
    let current = if resumed { to } else { from };
    if (!resumed && to.symlink_metadata().is_ok())
        || !current.symlink_metadata().is_ok_and(|m| m.is_dir())
    {
        return Err(Refused::Failed(format!(
            "Check the source {} and destination {} before moving the folder.",
            from.display(),
            to.display()
        )));
    }
    let lock = crate::move_gate::lock_path()
        .and_then(fs::canonicalize)
        .map_err(|e| failed("cannot locate the move lock", &e))?;
    if lock.starts_with(
        current
            .canonicalize()
            .map_err(|e| failed("cannot locate the data folder", &e))?,
    ) {
        return Err(Refused::Failed(
            "The data folder contains the user's move lock.".into(),
        ));
    }
    // As a core takes them: `start.lock` first, so none starts meanwhile,
    // then `core.lock`, which a running core holds for life.
    let mut held = Vec::new();
    for name in ["start.lock", "core.lock"]
        .into_iter()
        .chain(cfg!(unix).then_some("terminals.lock"))
    {
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(current.join(name))
            .map_err(|e| failed("the folder cannot be locked", &e))?;
        match file.try_lock() {
            Ok(()) => held.push(file),
            Err(TryLockError::WouldBlock) => return Err(Refused::Running),
            Err(TryLockError::Error(e)) => return Err(failed("the folder cannot be locked", &e)),
        }
    }
    crate::sandbox::check_move(current).map_err(Refused::Failed)?;
    let db = current.join("core.db");
    let mut moved = Moved::default();
    let has_db = db
        .try_exists()
        .map_err(|e| failed("cannot check the database", &e))?;
    if has_db && !resumed {
        let conn =
            Connection::open(&db).map_err(|e| failed("the database cannot be opened", &e))?;
        crate::store::copy(&conn, &from.join(BACKUP))
            .map_err(|e| failed("the database cannot be copied", &e))?;
    }
    // The places as the records may name them: as given, and canonical (the
    // copies of projects are named canonically), each with its new name. On
    // Windows canonical twice: with the `\\?\` the system gives (the copies),
    // and without it, as the scratch project and the projects are kept,
    // which differs from a folder given in another case or by a short name.
    // The folder's own name as it is on disk, which Windows finds in any case;
    // a link keeps the name it was given, the new folder too.
    let canonical = |p: &Path| -> Option<PathBuf> {
        let own = (fs::symlink_metadata(p).ok())
            .filter(|m| !m.is_symlink())
            .and_then(|_| fs::canonicalize(p).ok());
        let name = own.as_deref().and_then(Path::file_name).or(p.file_name())?;
        Some(fs::canonicalize(p.parent()?).ok()?.join(name))
    };
    let mut pairs = vec![endpoints, (from.to_path_buf(), to.to_path_buf())];
    if let (Some(a), Some(b)) = (canonical(from), canonical(to)) {
        let plain = |p: &Path| crate::terminal::folder(p.to_path_buf());
        let (c, d) = (plain(&a), plain(&b));
        for pair in [(a, b), (c, d)] {
            if !pairs.iter().any(|(old, _)| *old == pair.0) {
                pairs.push(pair);
            }
        }
    }
    let pairs = saved.unwrap_or(pairs);
    let bytes = serde_json::to_vec(&pairs).map_err(|e| failed("cannot record the move", &e))?;
    for journal in &journals {
        if !journal.exists() {
            let partial = journal.with_extension("align52-moving.partial");
            // A crash can leave a partial journal. Unlink it before creating
            // the new file so a sibling symlink can never redirect this write.
            match fs::remove_file(&partial) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    return Err(failed("cannot replace the partial move journal", &e));
                }
                _ => {}
            }
            let mut file =
                File::create_new(&partial).map_err(|e| failed("cannot record the move", &e))?;
            use std::io::Write;
            file.write_all(&bytes)
                .and_then(|_| file.sync_all())
                .map_err(|e| failed("cannot record the move", &e))?;
            drop(file);
            fs::rename(partial, journal).map_err(|e| failed("cannot record the move", &e))?;
        }
    }
    let clear = || -> std::io::Result<()> {
        for path in &journals {
            fs::remove_file(path)?;
        }
        Ok(())
    };
    // Windows needs every handle inside the directory closed for rename.
    // The external move lock stays held through the SQLite commit and git repair.
    drop(held);
    #[cfg(feature = "fixtures")]
    pause_move("before-rename");
    if !resumed && let Err(e) = fs::rename(from, to) {
        clear().map_err(|e| failed("cannot clear the move journal", &e))?;
        return Err(failed("the folder cannot be moved", &e));
    }
    #[cfg(feature = "fixtures")]
    pause_move("after-rename");
    if has_db {
        moved.backup = Some(to.join(BACKUP));
        match rewrite(&to.join("core.db"), &pairs) {
            Ok(n) => moved.records = n,
            Err(e) => {
                let why = format!("the records cannot be rewritten: {e}");
                // A resumed transaction may already have committed in the
                // previous process. Keep its journals and finish forward.
                if resumed {
                    return Err(Refused::Failed(why));
                }
                let back = fs::rename(to, from);
                return Err(Refused::Failed(match back {
                    Ok(()) => {
                        clear().map_err(|e| failed("cannot clear the move journal", &e))?;
                        why
                    }
                    Err(b) => format!("{why}; and the folder could not be put back: {b}"),
                }));
            }
        }
    }
    #[cfg(feature = "fixtures")]
    pause_move("after-rewrite");
    let sandboxes = crate::sandbox::move_records(to, &pairs).map_err(Refused::Failed)?;
    repair(to, &pairs, &sandboxes, &mut moved);
    clean_generated(to);
    clear().map_err(|e| failed("cannot clear the move journal", &e))?;
    Ok(moved)
}

/// The regression can stop the mover before or after rename, or after SQL commits.
#[cfg(feature = "fixtures")]
fn pause_move(phase: &str) {
    if std::env::var("ALIGN52_FIXTURE_MOVE_PHASE").as_deref() == Ok(phase)
        && let Some(gate) = std::env::var_os("ALIGN52_FIXTURE_MOVE_GATE")
    {
        let gate = PathBuf::from(gate);
        fs::write(gate.with_extension("ready"), []).unwrap();
        File::open(gate).unwrap().lock().unwrap();
    }
}

/// Removes generated runtime files that embed the old folder path and are
/// recreated on next start.
fn clean_generated(to: &Path) {
    for dir in ["bin", "shims", "shell", "agents"] {
        let _ = fs::remove_dir_all(to.join(dir));
    }
    let _ = fs::remove_file(to.join("core.sock"));
}

/// Move the locations the core uses to find things, including the ones kept
/// outside JSON. A task, report or command can quote the same path verbatim.
fn rewrite(db: &Path, pairs: &[(PathBuf, PathBuf)]) -> Result<usize, String> {
    let mut conn = Connection::open(db).map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut changed = std::collections::BTreeSet::new();
    for (table, field) in [
        ("projects", "$.folder"),
        ("cards", "$.folder"),
        ("looks", "$.folder"),
        ("thoughts", "$.workdir.path"),
        ("sessions", "$.cwd"),
        ("terminals", "$.cwd"),
        ("previews", "$.target"),
        ("questions", "$.create.place"),
        ("questions", "$.create.folder"),
        ("seeds", "folder"),
    ] {
        // A folder from a previous release need not have all these tables yet.
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            continue;
        }
        let json = field.starts_with('$');
        let value = if json {
            format!("json_extract(data, '{field}')")
        } else {
            field.to_owned()
        };
        let moved = format!("?2 || substr({value}, length(?1)+1)");
        let set = if json {
            format!("data=json_replace(data, '{field}', {moved})")
        } else {
            format!("{field}={moved}")
        };
        let sql = format!(
            "UPDATE {table} SET {set} WHERE {value}=?1 OR instr({value}, ?3)=1 RETURNING rowid"
        );
        let mut update = tx.prepare(&sql).map_err(|e| e.to_string())?;
        for (old, new) in pairs {
            let old = old.to_str().ok_or("a path is not UTF-8")?;
            let new = new.to_str().ok_or("a path is not UTF-8")?;
            let prefix = format!("{old}{}", std::path::MAIN_SEPARATOR);
            let rows = update
                .query_map([old, new, &prefix], |r| r.get::<_, i64>(0))
                .map_err(|e| format!("{table}: {e}"))?;
            for row in rows {
                changed.insert((table, row.map_err(|e| format!("{table}: {e}"))?));
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(changed.len())
}

/// The data folder records the project separately from the worker-writable tree.
fn repair(
    data: &Path,
    pairs: &[(PathBuf, PathBuf)],
    sandboxes: &HashMap<PathBuf, PathBuf>,
    moved: &mut Moved,
) {
    let worktrees = data.join(crate::isolate::FOLDER);
    if !worktrees.exists() {
        return;
    }
    let git = match crate::isolate::Git::new(data, Vec::new()) {
        Ok(git) => git,
        Err(e) => {
            moved
                .unrepaired
                .push(format!("Cannot inspect {}: {e}", worktrees.display()));
            return;
        }
    };
    let entries = match fs::read_dir(&worktrees) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => {
            moved
                .unrepaired
                .push(format!("Cannot read {}: {e}", worktrees.display()));
            return;
        }
    };
    for entry in entries {
        let fix = || -> Result<bool, String> {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                return Ok(false);
            }
            let path = entry.path().canonicalize().map_err(|e| e.to_string())?;
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("Invalid worktree name.")?;
            let db = data.join("core.db");
            let repo = match sandboxes
                .get(&path)
                .or_else(|| sandboxes.get(&crate::terminal::folder(path.clone())))
            {
                Some(repo) => Some(repo.clone()),
                None if db.is_file() => {
                    crate::store::Store::worker_project(&db, &path).map_err(|e| e.to_string())?
                }
                None => None,
            };
            let repo = repo
                .ok_or_else(|| format!("No project record identifies the working copy {name}."))?;
            git.repair_registration(
                &repo,
                &path,
                &format!("{}{name}", crate::isolate::PREFIX),
                pairs,
            )?;
            Ok(true)
        };
        match fix() {
            Ok(false) => continue,
            Ok(true) => moved.repaired += 1,
            Err(e) => moved.unrepaired.push(e),
        }
        moved.worktrees += 1;
    }
}
