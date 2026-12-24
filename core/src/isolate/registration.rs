//! Repair linked checkouts from Git's administrative records in the recorded project.
//! The checkout marker is an output. It never selects an administrative directory.
use super::{Git, folder, git_path};
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};

fn normalized(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                result.pop();
            }
            Component::CurDir => {}
            _ => result.push(component),
        }
    }
    folder(&result)
}

fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

// Keep Git's relative registration format when the administrative record uses it.
fn reference(from: &Path, to: &Path, relative: bool) -> PathBuf {
    if relative && let Some(base) = from.ancestors().find(|p| to.starts_with(p)) {
        let mut path = PathBuf::new();
        for _ in from.strip_prefix(base).unwrap().components() {
            path.push("..");
        }
        return path.join(to.strip_prefix(base).unwrap());
    }
    to.to_owned()
}

// Git stores slash-separated paths and a single LF, even on Windows.
// On Unix a backslash can be part of the filename.
fn reference_line(prefix: &[u8], from: &Path, to: &Path, relative: bool) -> Vec<u8> {
    let path = reference(from, to, relative);
    let mut line = prefix.to_vec();
    line.extend_from_slice(path.as_os_str().as_encoded_bytes());
    #[cfg(windows)]
    for byte in &mut line[prefix.len()..] {
        if *byte == b'\\' {
            *byte = b'/';
        }
    }
    line.push(b'\n');
    line
}

impl Git {
    pub(crate) fn repair_registration(
        &self,
        repo: &Path,
        path: &Path,
        branch: &str,
        moved: &[(PathBuf, PathBuf)],
    ) -> Result<(), String> {
        let why = || {
            format!(
                "The Git registration for {} could not be verified.",
                path.display()
            )
        };
        if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(why());
        }
        let path = path.canonicalize().map_err(|_| why())?;
        if path.parent() != Some(self.root.as_path())
            || repo
                .canonicalize()
                .map_err(|_| why())?
                .starts_with(&self.root)
        {
            return Err(why());
        }
        let common = self.run(
            repo,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            super::LOOK,
            &[
                ("GIT_CONFIG_NOSYSTEM", "1".as_ref()),
                (
                    "GIT_CONFIG_GLOBAL",
                    if cfg!(windows) { "NUL" } else { "/dev/null" }.as_ref(),
                ),
            ],
            super::OUTPUT,
        )?;
        if common.code != Some(0) {
            return Err(why());
        }
        let records = git_path(&common.out)
            .map_err(|_| why())?
            .canonicalize()
            .map_err(|_| why())?
            .join("worktrees");
        if !records.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(why());
        }
        let marker = folder(&path.join(".git"));
        let head = format!("ref: refs/heads/{branch}");
        let mut matched = None;
        for entry in fs::read_dir(records).map_err(|_| why())? {
            let entry = entry.map_err(|_| why())?;
            if !entry.file_type().map_err(|_| why())?.is_dir() {
                continue;
            }
            let admin = folder(&entry.path());
            if !fs::read_to_string(admin.join("HEAD")).is_ok_and(|s| s.trim_end() == head) {
                continue;
            }
            let contents = fs::read(admin.join("gitdir")).map_err(|_| why())?;
            let back = git_path(&contents).map_err(|_| why())?;
            let current = normalized(&admin.join(&back));
            let matches = current == marker
                || moved.iter().any(|(old, new)| {
                    let previous_admin = admin
                        .strip_prefix(folder(new))
                        .map(|p| folder(old).join(p))
                        .unwrap_or_else(|_| admin.clone());
                    let previous = normalized(&previous_admin.join(&back));
                    previous
                        .strip_prefix(folder(old))
                        .is_ok_and(|p| folder(new).join(p) == marker)
                });
            if matches
                && matched
                    .replace((admin, contents, back.is_relative()))
                    .is_some()
            {
                return Err(why());
            }
        }
        let (admin, back, relative) = matched.ok_or_else(why)?;
        // Compare only bounded, regular bytes. Replacing a symlink or hard link
        // changes the directory entry without opening its target for writing.
        let expected = reference_line(b"gitdir: ", &folder(&path), &admin, relative);
        if marker.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            // A directory cannot be replaced by a file in one rename. Move it
            // outside the checkout first; interruption leaves a recoverable missing marker.
            let quarantine = tempfile::tempdir_in(&self.root).map_err(|e| e.to_string())?;
            fs::rename(&marker, quarantine.path().join("marker")).map_err(|e| e.to_string())?;
        }
        if !marker
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 32768)
            || fs::read(&marker).map_err(|_| why())? != expected
        {
            replace(&marker, &expected).map_err(|e| e.to_string())?;
        }
        let expected = reference_line(b"", &admin, &marker, relative);
        if back != expected {
            replace(&admin.join("gitdir"), &expected).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
