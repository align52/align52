//! Portable page contents, shared placement and reversible edits.
mod agreement;
pub(crate) mod board;
pub(crate) mod files;
mod outbox;
pub(crate) mod pages;
pub(crate) mod record;
mod service;
mod transaction;
pub(crate) mod watch;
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
    pub(crate) fn sync_block(root: &Path, on: bool) -> Result<(), Error> {
        let areas = if on {
            Some(pages::index(root)?.areas)
        } else {
            None
        };
        Self::write_block(root, areas.as_deref())
    }

    pub(crate) const INSTRUCTIONS: [&'static str; 3] =
        ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md"];

    pub(crate) fn write_block(root: &Path, areas: Option<&[String]>) -> Result<(), Error> {
        let mut edits = Vec::new();
        for file in Self::INSTRUCTIONS {
            if file != "AGENTS.override.md" || root.join(file).is_file() {
                let text = areas.map(|a| crate::plan_runs::standing_for(file, a));
                edits.push(files::managed_edit(
                    root,
                    file,
                    "<!-- align52:project -->",
                    "<!-- /align52:project -->",
                    text,
                )?);
            }
        }
        files::commit(&edits)
    }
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
pub(crate) fn folder_lock<T>(
    root: &Path,
    f: impl FnOnce(&Path) -> Result<T, Error>,
) -> Result<T, Error> {
    let root = crate::terminal::folder(fs::canonicalize(root).map_err(files::read_err)?);
    // A directory has the same identity in shells with different temporary folders.
    #[cfg(unix)]
    let lock = fs::File::open(&root).map_err(files::read_err)?;
    #[cfg(not(unix))]
    let lock = {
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
            .map_err(files::write_err)?
    };
    lock.lock().map_err(files::write_err)?;
    f(&root)
}
