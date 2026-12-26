//! Portable page contents, shared placement and reversible edits.
mod agreement;
pub(crate) mod board;
pub(crate) mod files;
mod outbox;
pub(crate) mod pages;
pub(crate) mod places;
pub(crate) mod record;
mod service;
mod transaction;
pub(crate) mod watch;
#[cfg(any(test, target_os = "macos"))]
pub(crate) use agreement::file_digest;
use align52_proto::*;
use files::DIR;
pub(crate) use service::*;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::{fs, io};
pub(crate) const NO_PROJECT: &str =
    "Open a project folder or run this command in its Align52 terminal.";
fn invalid(s: impl Into<String>) -> Error {
    Error::new(Code::Invalid, s)
}
fn conflict() -> Error {
    Error::new(Code::Conflict, "The page changed. Read it again.")
}
#[derive(Clone, Copy)]
pub(crate) struct Writer {
    pub session: SessionId,
    pub terminal: TerminalId,
}
pub(crate) struct Plan {
    root: PathBuf,
    writer: Option<Writer>,
    remote_edit: Option<board::RemoteEdit>,
    member_quota: Option<PathBuf>,
}
impl Plan {
    pub(crate) fn writing(mut self, writer: Option<Writer>) -> Self {
        self.writer = writer;
        self
    }
    fn document(&self, file: &str) -> Result<PathBuf, Error> {
        files::path(&self.root, &format!("{DIR}/{file}"))
    }
    #[cfg(test)]
    pub(crate) fn load(root: &Path) -> Result<Self, Error> {
        locked(root, Ok)
    }
    pub(crate) const INSTRUCTIONS: [&'static str; 3] =
        ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md"];
}
pub(crate) fn locked<T>(root: &Path, f: impl FnOnce(Plan) -> Result<T, Error>) -> Result<T, Error> {
    with_lock(root, |root| {
        f(Plan {
            root: root.into(),
            writer: None,
            remote_edit: None,
            member_quota: None,
        })
    })
}
pub(crate) fn with_lock<T>(
    root: &Path,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<T, Error> {
    folder_lock(root, |root| {
        board::guard(root)?;
        transaction::recover(root, root)?;
        f(root)
    })
}

/// Like [`with_lock`], but acquires the lock with an explicit deadline and
/// cancellation flag so no detached writer can outlive a timed-out or cancelled
/// caller. Returns `Ok(None)` without running `f` when expired, cancelled, or
/// if the checkout path changed while waiting for the lock.
pub(crate) fn with_lock_until<T>(
    root: &Path,
    deadline: std::time::Instant,
    cancel: &std::sync::atomic::AtomicBool,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<Option<T>, Error> {
    folder_lock_until(root, deadline, cancel, |root| {
        board::guard(root)?;
        transaction::recover(root, root)?;
        f(root)
    })
}

pub(crate) fn folder_lock<T>(
    root: &Path,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<T, Error> {
    let root = crate::terminal::folder(fs::canonicalize(root).map_err(files::read_err)?);
    let lock = open_folder_lock(&root)?;
    lock.lock().map_err(files::write_err)?;
    f(&root)
}

/// Like [`folder_lock`], polling `try_lock` until `deadline` or `cancel`.
/// Never invokes `f` after expiry, cancellation, or checkout replacement.
pub(crate) fn folder_lock_until<T>(
    root: &Path,
    deadline: std::time::Instant,
    cancel: &std::sync::atomic::AtomicBool,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<Option<T>, Error> {
    use std::sync::atomic::Ordering;
    folder_lock_while(root, Some(deadline), &|| cancel.load(Ordering::Acquire), f)
}

/// Worker requests can wait for the writer without imposing a new timeout.
/// Abandon a cancelled wait before recovery or any mutation begins.
fn folder_lock_while<T>(
    root: &Path,
    deadline: Option<std::time::Instant>,
    cancelled: &dyn Fn() -> bool,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<Option<T>, Error> {
    use std::time::{Duration, Instant};

    if cancelled() || deadline.is_some_and(|end| Instant::now() >= end) {
        return Ok(None);
    }
    let locked_root = crate::terminal::folder(fs::canonicalize(root).map_err(files::read_err)?);
    let lock = open_folder_lock(&locked_root)?;
    loop {
        if cancelled() {
            return Ok(None);
        }
        match lock.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) => {
                let poll = Duration::from_millis(10);
                let wait = deadline.map_or(poll, |end| {
                    end.saturating_duration_since(Instant::now()).min(poll)
                });
                if wait.is_zero() {
                    return Ok(None);
                }
                std::thread::sleep(wait);
            }
            Err(fs::TryLockError::Error(e)) => return Err(files::write_err(e)),
        }
    }
    if cancelled() || deadline.is_some_and(|end| Instant::now() >= end) {
        return Ok(None);
    }
    let current = crate::terminal::folder(fs::canonicalize(root).map_err(files::read_err)?);
    if current != locked_root {
        return Ok(None);
    }
    f(&locked_root).map(Some)
}

pub(crate) fn open_folder_lock(root: &Path) -> Result<fs::File, Error> {
    // A directory has the same identity in shells with different temporary folders.
    #[cfg(unix)]
    {
        fs::File::open(root).map_err(files::read_err)
    }
    #[cfg(not(unix))]
    {
        let name = agreement::digest(root.as_os_str().as_encoded_bytes());
        let directory = crate::move_gate::lock_path()
            .map_err(files::write_err)?
            .with_file_name(".align52-plan-locks");
        fs::create_dir_all(&directory).map_err(files::write_err)?;
        fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(format!("{name}.lock")))
            .map_err(files::write_err)
    }
}

#[cfg(test)]
mod lock_tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    /// Decision 4: when the deadline expires or cancellation fires while the
    /// project folder lock is held, `with_lock_until` returns `Ok(None)` and
    /// never writes after the lock is later released.
    #[test]
    fn bounded_lock_abandons_write_on_expiry_and_on_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::terminal::folder(fs::canonicalize(dir.path()).unwrap());
        fs::create_dir_all(root.join(".align52")).unwrap();
        fs::write(root.join(".align52/kit.css"), "/* person edit */\n").unwrap();

        // Hold the exclusive folder lock from this thread.
        let held = open_folder_lock(&root).unwrap();
        held.lock().unwrap();

        // 1. Deadline expires while lock is held -> returns Ok(None) without writing.
        let cancel_exp = AtomicBool::new(false);
        let root_exp = root.clone();
        let expired = std::thread::spawn(move || {
            with_lock_until(
                &root_exp,
                Instant::now() + Duration::from_millis(80),
                &cancel_exp,
                crate::project_guide::install,
            )
        })
        .join()
        .unwrap()
        .unwrap();
        assert!(expired.is_none());

        // 2. Cancellation fires while lock is held -> returns Ok(None) promptly
        //    (well before the 5-second deadline, proving cancellation rather than expiry).
        let cancel_sig = Arc::new(AtomicBool::new(false));
        let cancel_bg = cancel_sig.clone();
        let root_can = root.clone();
        let cancel_start = Instant::now();
        let handle = std::thread::spawn(move || {
            with_lock_until(
                &root_can,
                Instant::now() + Duration::from_secs(5),
                &cancel_bg,
                crate::project_guide::install,
            )
        });
        std::thread::sleep(Duration::from_millis(40));
        cancel_sig.store(true, Ordering::Release);
        let cancelled = handle.join().unwrap().unwrap();
        let cancel_elapsed = cancel_start.elapsed();
        assert!(cancelled.is_none());
        assert!(
            cancel_elapsed < Duration::from_secs(1),
            "cancellation must return promptly rather than waiting for the 5s deadline (took {cancel_elapsed:?})"
        );

        // Release the lock and verify nothing was written afterwards.
        drop(held);
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(
            fs::read_to_string(root.join(".align52/kit.css")).unwrap(),
            "/* person edit */\n"
        );
    }
}
