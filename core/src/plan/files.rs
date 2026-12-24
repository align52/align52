//! The Markdown in “The project's folder”. Keep the original blocks so a
//! change to one element leaves its neighbours, including their whitespace, alone.

use super::*;

#[cfg(target_os = "macos")]
mod bulk;

use std::io::{self, Write};

pub(crate) const DIR: &str = ".align52/project";

pub(super) fn read_err(e: impl std::fmt::Display) -> Error {
    Error::diagnostic(
        "Align52 could not read the page index. Read the pages again.",
        e,
    )
}
pub(super) fn write_err(e: impl std::fmt::Display) -> Error {
    Error::diagnostic(
        "Align52 could not save the project pages. Check the project folder and try again.",
        e,
    )
}

pub(crate) fn valid_relative(rel: &str) -> Result<(), Error> {
    if rel.is_empty()
        || rel.contains(['\\', '\0'])
        || rel
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == ".." || p.contains(':'))
    {
        return Err(invalid(format!("Invalid project path {rel}.")));
    }
    Ok(())
}

// A page file can name a project file. No file it names can take an operation
// through a link outside the project (including a link in a parent directory).
pub(crate) fn path(root: &Path, rel: &str) -> Result<PathBuf, Error> {
    valid_relative(rel)?;
    let mut path = root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
        match path.symlink_metadata() {
            #[cfg(windows)]
            Ok(m) if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 => {
                return Err(invalid(format!("{rel} goes through a reparse point.")));
            }
            Ok(m) if m.is_symlink() => {
                return Err(invalid(format!("{rel} goes through a symbolic link.")));
            }
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(read_err(e)),
        }
    }
    Ok(root.join(rel))
}

/// Compare equality, never recency. An inode catches a rename, and the
/// kernel change time also catches in-place writes with restored mtime.
/// Do not cache where we lack subsecond change times or file identity.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Stamp {
    #[cfg(unix)]
    identity: (u64, u64, u64, i64, i64, i64, i64),
}

pub(crate) fn stamp(path: &Path) -> Result<Option<Stamp>, Error> {
    let meta = match path.symlink_metadata() {
        Ok(meta) if meta.is_file() || meta.is_dir() => meta,
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(read_err(e)),
    };
    Ok(metadata_stamp(&meta))
}
pub(crate) fn metadata_stamp(meta: &fs::Metadata) -> Option<Stamp> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (meta.ctime_nsec() != 0 && meta.ino() != 0).then_some(Stamp {
            identity: (
                meta.dev(),
                meta.ino(),
                meta.len(),
                meta.ctime(),
                meta.ctime_nsec(),
                meta.mtime(),
                meta.mtime_nsec(),
            ),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

pub(super) fn document(root: &Path, file: &str) -> Result<Option<String>, Error> {
    if file == pages::INDEX {
        return Ok(pages::snapshot::load(root)?.raw.clone());
    }
    let raw = optional(&path(root, &format!("{DIR}/{file}"))?)?;
    if file == pages::notes::NOTES && raw.is_some() {
        return pages::compat::restore_notes(raw, pages::snapshot::load(root)?.details.as_deref());
    }
    Ok(raw)
}

pub(crate) fn optional(path: &Path) -> Result<Option<String>, Error> {
    match fs::metadata(path) {
        Ok(m) if !m.is_file() => Err(read_err(format!("{} is not a file", path.display()))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(read_err(e)),
        _ => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| read_err(format!("{}: {e}", path.display()))),
    }
}

// Prepare every new file before publishing the first one. A full disk while
// writing the last pin or receipt then leaves all the old files in place.
struct Prepared(PathBuf, std::cell::Cell<bool>);

#[derive(Clone, Copy)]
pub(super) enum Publication<'a> {
    Files,
    PlanEdit(&'a str),
}

impl Prepared {
    fn new(path: &Path, bytes: &[u8], publication: Publication) -> Result<Self, Error> {
        let parent = path.parent().ok_or_else(|| write_err("missing folder"))?;
        directories(parent)?;
        let tmp = match publication {
            Publication::PlanEdit(receipt) => staged_name(path, receipt),
            _ => parent.join(format!(".align52-{}.tmp", BoardId::mint().uuid())),
        };
        let mut file = fs::File::create_new(&tmp).map_err(write_err)?;
        let prepared = Self(tmp, std::cell::Cell::new(true));
        #[cfg(test)]
        if FULL_RECORD.get() && parent.ends_with("record") {
            return Err(write_err(io::Error::from(io::ErrorKind::StorageFull)));
        }
        file.write_all(bytes).map_err(write_err)?;
        if let Ok(meta) = fs::metadata(path) {
            file.set_permissions(meta.permissions())
                .map_err(write_err)?;
        }
        file.sync_all().map_err(write_err)?;
        Ok(prepared)
    }

    fn publish(&self, path: &Path) -> Result<(), Error> {
        fs::rename(&self.0, path).map_err(write_err)?;
        sync_parent(path)
    }
}

// Sync the directory entry as well as the file it names. Windows does not
// expose a flushable directory handle through std.
pub(super) fn sync_parent(path: &Path) -> Result<(), Error> {
    #[cfg(unix)]
    fs::File::open(
        path.parent()
            .ok_or_else(|| write_err("missing parent directory"))?,
    )
    .and_then(|dir| dir.sync_all())
    .map_err(write_err)?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub(super) fn remove_synced(path: &Path) -> Result<(), Error> {
    fs::remove_file(path).map_err(write_err)?;
    sync_parent(path)
}

// Publish a new name only if it is still absent. An editor creating the file
// during preparation wins even when it ignores Align52's project lock.
pub(super) fn directories(path: &Path) -> Result<(), Error> {
    if path.is_dir() {
        return Ok(());
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        directories(parent)?;
    }
    match fs::create_dir(path) {
        Ok(()) => sync_parent(path),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => Ok(()),
        Err(e) => Err(write_err(e)),
    }
}

fn link_new(from: &Path, to: &Path) -> Result<(), Error> {
    fs::hard_link(from, to).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            conflict()
        } else {
            write_err(e)
        }
    })?;
    sync_parent(to)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn exchanged(saved: &Path, path: &Path) -> Result<bool, Error> {
    match crate::sys::exchange(saved, path) {
        Ok(()) => Ok(true),
        Err(e)
            if e.kind() == io::ErrorKind::Unsupported
                || e.raw_os_error().is_some_and(|c| {
                    c == libc::ENOSYS || c == libc::EINVAL || c == libc::EOPNOTSUPP
                }) =>
        {
            Ok(false)
        }
        Err(e) => Err(write_err(e)),
    }
}

pub(super) fn restore_displaced(saved: &Path, edit: &Replacement) -> Result<(), Error> {
    if !saved.exists() {
        return Ok(());
    }
    let recovery = edit
        .path
        .with_file_name(format!(".align52-recovered-{}", BoardId::mint().uuid()));
    // Keep a second outside save too, should an editor replace the name again
    // while its first save is being restored.
    fs::hard_link(saved, &recovery).map_err(write_err)?;
    sync_parent(&recovery)?;
    if !edit.path.exists() {
        link_new(saved, &edit.path)?;
    } else if optional(&edit.path).ok().flatten() == edit.after {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            if !exchanged(saved, &edit.path)? {
                return Err(Error::new(
                    Code::Failed,
                    format!("Recover the outside edit from {}.", recovery.display()),
                ));
            }
            if fs::read(saved).ok().as_deref() != edit.after.as_deref().map(str::as_bytes) {
                fs::rename(saved, recovery.with_extension("later")).map_err(write_err)?;
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            return Err(Error::new(
                Code::Failed,
                format!(
                    "The file changed again. Recover the outside edit from {}.",
                    recovery.display()
                ),
            ));
        }
    } else {
        return Err(Error::new(
            Code::Failed,
            format!(
                "The file changed again. Recover the outside edit from {}.",
                recovery.display()
            ),
        ));
    }
    remove_synced(&recovery)
}

fn publish_checked(
    edit: &Replacement,
    staged: Option<&Prepared>,
    publication: Publication,
) -> Result<(), Error> {
    if edit.before.is_none() {
        return link_new(&staged.ok_or_else(conflict)?.0, &edit.path);
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if let Some(file) = staged
        && exchanged(&file.0, &edit.path)?
    {
        // The staged name now holds the actual displaced inode. Retain it on
        // an I/O error until journal recovery can identify its contents.
        file.1.set(false);
        if fs::read(&file.0).map_err(read_err)?.as_slice()
            != edit.before.as_deref().unwrap().as_bytes()
        {
            restore_displaced(&file.0, edit)?;
            file.1.set(true);
            return Err(conflict());
        }
        sync_parent(&edit.path)?;
        file.1.set(true);
        return Ok(());
    }
    // Removing a file (and replacing one without exchange support) first
    // captures the actual name. No unchecked unlink can erase an editor's save.
    let saved = match publication {
        Publication::PlanEdit(id) => staged_name(&edit.path, id).with_extension("previous"),
        _ => edit
            .path
            .with_file_name(format!(".align52-{}.previous", BoardId::mint().uuid())),
    };
    fs::rename(&edit.path, &saved).map_err(write_err)?;
    if fs::read(&saved).map_err(read_err)?.as_slice() != edit.before.as_deref().unwrap().as_bytes()
    {
        restore_displaced(&saved, edit)?;
        remove_synced(&saved)?;
        return Err(conflict());
    }
    if let Some(file) = staged
        && let Err(e) = link_new(&file.0, &edit.path)
    {
        restore_displaced(&saved, edit)?;
        remove_synced(&saved)?;
        return Err(e);
    }
    remove_synced(&saved)
}

impl Drop for Prepared {
    fn drop(&mut self) {
        if self.1.get() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

pub(crate) fn atomic(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    Prepared::new(path, bytes, Publication::Files)?.publish(path)
}

/// A Take can touch a Markdown file, a seal and a proposal. On a failed
/// write, restore the files already changed, provided the editor has not
/// changed them again in the meantime.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct Replacement {
    pub path: PathBuf,
    pub before: Option<String>,
    pub after: Option<String>,
}
#[cfg(test)]
std::thread_local! {
    pub(super) static STOP_AFTER: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
    pub(super) static FULL_RECORD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

// A journal identifies only the staging files belonging to that action.
pub(super) fn staged_name(path: &Path, receipt: &str) -> PathBuf {
    let name = path.file_name().unwrap().as_encoded_bytes();
    let id = agreement::digest(receipt.as_bytes());
    path.with_file_name(format!(".align52-{id}-{}.tmp", agreement::digest(name)))
}

pub(crate) fn commit(edits: &[Replacement]) -> Result<(), Error> {
    commit_for(edits, Publication::Files)
}

pub(super) fn commit_for(edits: &[Replacement], publication: Publication) -> Result<(), Error> {
    let mut prepared = Vec::new();
    for edit in edits {
        if optional(&edit.path)? != edit.before {
            return Err(conflict());
        }
        if edit.before != edit.after {
            let file = edit
                .after
                .as_ref()
                .map(|s| Prepared::new(&edit.path, s.as_bytes(), publication))
                .transpose()?;
            prepared.push((edit, file));
        }
    }
    for (i, (edit, file)) in prepared.iter().enumerate() {
        let result = (|| {
            if optional(&edit.path)? != edit.before {
                return Err(conflict());
            }
            publish_checked(edit, file.as_ref(), publication)
        })();
        #[cfg(test)]
        if result.is_ok() && STOP_AFTER.get() == Some(i + 1) {
            STOP_AFTER.set(None);
            if std::env::var_os("ALIGN52_TEST_EXIT_IN_PLAN_EDIT").is_some() {
                std::process::exit(57);
            }
            panic!("stop after publishing a file");
        }
        if let Err(error) = result {
            for (prev, _) in prepared[..i].iter().rev() {
                if optional(&prev.path)? == prev.after {
                    let undo = Replacement {
                        path: prev.path.clone(),
                        before: prev.after.clone(),
                        after: prev.before.clone(),
                    };
                    let file = undo
                        .after
                        .as_ref()
                        .map(|s| Prepared::new(&undo.path, s.as_bytes(), Publication::Files))
                        .transpose()?;
                    publish_checked(&undo, file.as_ref(), Publication::Files)?;
                }
            }
            return Err(error);
        }
    }
    Ok(())
}
/// A video can be larger than memory. Hash exactly the bytes staged, then
pub(super) fn listed(root: &Path, dir: &str, ext: &str) -> Result<Vec<String>, Error> {
    let folder = path(root, &format!("{DIR}/{dir}"))?;
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(read_err(e)),
    };
    let mut paths = vec![];
    for entry in entries {
        let entry = entry.map_err(read_err)?;
        if entry.path().extension().and_then(|v| v.to_str()) == Some(ext) {
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| read_err("non-text filename"))?;
            // macOS puts AppleDouble metadata beside a copied document on some volumes.
            if !name.starts_with("._") {
                paths.push(format!("{dir}/{name}"));
            }
        }
    }
    paths.sort();
    Ok(paths)
}
pub(super) fn slug(name: &str) -> String {
    let words: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let slug = words
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if slug.is_empty() {
        "element".into()
    } else {
        slug
    }
}
pub(crate) fn managed(
    root: &Path,
    file: &str,
    start: &str,
    end: &str,
    content: Option<String>,
) -> Result<(), Error> {
    commit(&[managed_edit(root, file, start, end, content)?])
}

pub(crate) fn managed_edit(
    root: &Path,
    file: &str,
    start: &str,
    end: &str,
    content: Option<String>,
) -> Result<Replacement, Error> {
    let dest = path(root, file)?;
    let before = optional(&dest)?;
    let original = before.as_deref().unwrap_or_default();
    let nl = if original.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut pos = 0;
    let mut begin = None;
    let mut finish = None;
    for line in original.split_inclusive('\n') {
        let mark = line.trim_end_matches(['\n', '\r']);
        if mark == start && begin.replace(pos).is_some()
            || mark == end && finish.replace(pos + line.len()).is_some()
        {
            return Err(invalid(format!(
                "Remove duplicate Align52 markers in {file}."
            )));
        }
        pos += line.len();
    }
    let block = content
        .map(|s| format!("{start}\n{s}\n{end}\n").replace('\n', nl))
        .unwrap_or_default();
    let mut out = original.to_owned();
    match (begin, finish) {
        (Some(a), Some(b)) if b > a => out.replace_range(a..b, &block),
        (None, None) if !block.is_empty() => {
            if !out.is_empty() && !out.ends_with('\n') {
                out.insert_str(0, &block);
            } else {
                out.push_str(&block);
            }
        }
        (None, None) => (),
        _ => return Err(invalid(format!("Complete the Align52 block in {file}."))),
    }
    let after = if out == original {
        before.clone()
    } else {
        (!out.is_empty()).then_some(out)
    };
    Ok(Replacement {
        path: dest,
        before,
        after,
    })
}

/// Records are normally published by rename. The directory identity tells
/// when to enumerate names again, but cannot detect writes to existing files.
/// Validate those separately, and never cache failures or follow a link.
pub(crate) struct Records<T> {
    directory: Option<Stamp>,
    rows: BTreeMap<String, Row<T>>,
}

struct Row<T> {
    path: PathBuf,
    value: Option<(Option<Stamp>, T)>,
}

impl<T> Default for Records<T> {
    fn default() -> Self {
        Self {
            directory: None,
            rows: BTreeMap::new(),
        }
    }
}

impl<T> Records<T> {
    pub(crate) fn refresh(
        &mut self,
        root: &Path,
        parse: impl Fn(&str, &str) -> T,
    ) -> Result<bool, Error> {
        let dir = path(root, &format!("{DIR}/record"))?;
        let current = stamp(&dir)?;
        let mut changed = current.is_none() || current != self.directory;
        #[cfg(target_os = "macos")]
        if !changed
            && self.rows.len() > 64
            && bulk::unchanged(&dir, &self.rows).is_some()
            && current == stamp(&dir)?
        {
            return Ok(false);
        }
        if changed {
            self.directory = None;
            let names = listed(root, "record", "jsonl")?;
            self.rows = names
                .into_iter()
                .map(|name| {
                    let row = self
                        .rows
                        .remove(&name)
                        .filter(|r| r.path == root.join(DIR).join(&name))
                        .unwrap_or_else(|| Row {
                            path: root.join(DIR).join(&name),
                            value: None,
                        });
                    (name, row)
                })
                .collect();
        }
        for (name, row) in &mut self.rows {
            let mark = stamp(&row.path)?;
            if mark.is_some() && row.value.as_ref().is_some_and(|(prev, _)| *prev == mark) {
                continue;
            }
            changed = true;
            let raw = document(root, name)?.ok_or_else(conflict)?;
            if stamp(&row.path)? != mark {
                return Err(conflict());
            }
            row.value = Some((mark, parse(name, &raw)));
        }
        if current != stamp(&dir)? {
            return Err(conflict());
        }
        self.directory = current;
        Ok(changed)
    }

    pub(crate) fn iter(&self) -> impl DoubleEndedIterator<Item = &T> {
        self.rows
            .values()
            .filter_map(|row| row.value.as_ref().map(|(_, value)| value))
    }
}

#[cfg(test)]
mod publication_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn only_a_changed_or_added_record_needs_another_read() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        let dir = root.join(DIR).join("record");
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("1.jsonl");
        let second = dir.join("2.jsonl");
        fs::write(&first, "one").unwrap();
        fs::write(&second, "two").unwrap();
        if [&dir, &first, &second]
            .into_iter()
            .any(|p| stamp(p).unwrap().is_none())
        {
            return; // On coarse filesystems we deliberately read again.
        }
        let mut records = Records::default();
        let reads = std::cell::Cell::new(0);
        let parse = |_: &str, data: &str| {
            reads.set(reads.get() + 1);
            data.to_owned()
        };
        assert!(records.refresh(root, parse).unwrap());
        assert_eq!(reads.replace(0), 2);
        assert!(!records.refresh(root, parse).unwrap());
        assert_eq!(reads.get(), 0);
        fs::write(dir.join("3.jsonl"), "three").unwrap();
        assert!(records.refresh(root, parse).unwrap());
        assert_eq!(reads.replace(0), 1);
        fs::write(&first, "two").unwrap();
        assert!(records.refresh(root, parse).unwrap());
        assert_eq!(reads.replace(0), 1);
        fs::remove_file(second).unwrap();
        assert!(records.refresh(root, parse).unwrap());
        assert_eq!(reads.get(), 0);
        assert_eq!(
            records.iter().map(String::as_str).collect::<Vec<_>>(),
            ["two", "three"]
        );
    }

    #[test]
    fn an_editor_saving_after_the_final_comparison_keeps_its_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("race.md");
        for (before, after) in [
            (None, Some("new")),
            (Some("old"), Some("new")),
            (Some("old"), None),
        ] {
            let edit = Replacement {
                path: path.clone(),
                before: before.map(str::to_owned),
                after: after.map(str::to_owned),
            };
            let staged = after
                .map(|text| Prepared::new(&path, text.as_bytes(), Publication::Files).unwrap());
            fs::write(&path, b"outside").unwrap();
            assert!(publish_checked(&edit, staged.as_ref(), Publication::Files).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"outside");
        }
    }
}
