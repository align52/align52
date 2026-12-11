//! Inspect directory entries without asking Git to discover any repository.
use std::fs;
use std::path::Path;

pub(super) fn inspect(root: &Path) -> Result<(), String> {
    let mut pending = vec![root.to_owned()];
    while let Some(dir) = pending.pop() {
        // Use the filesystem's own name comparison (including HFS aliases).
        if dir != root && dir.join(".git").symlink_metadata().is_ok() {
            return Err(format!(
                "Keep refused the repository at {}.",
                dir.strip_prefix(root).unwrap().display()
            ));
        }
        let listing = match fs::read_dir(&dir) {
            Err(e) if dir == root && e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            other => other.map_err(|e| format!("The working copy cannot be inspected: {e}"))?,
        };
        for entry in listing {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            let name = entry.file_name();
            if name
                .to_string_lossy()
                .trim_end_matches(['.', ' '])
                .eq_ignore_ascii_case(".git")
                || name.to_string_lossy().eq_ignore_ascii_case("git~1")
            {
                if dir == root
                    && entry.file_type().is_ok_and(|t| t.is_file())
                    && (name == ".git"
                        || path.canonicalize().is_ok_and(|actual| {
                            root.join(".git")
                                .canonicalize()
                                .is_ok_and(|marker| marker == actual)
                        }))
                {
                    continue;
                }
                return Err(format!(
                    "Keep refused the repository at {}.",
                    path.strip_prefix(root).unwrap().display()
                ));
            }
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            #[cfg(windows)]
            if std::os::windows::fs::MetadataExt::file_attributes(
                &entry.metadata().map_err(|e| e.to_string())?,
            ) & 0x400
                != 0
                && !kind.is_symlink()
            {
                return Err("The working copy contains a directory junction.".into());
            }
            if kind.is_dir() {
                pending.push(path);
            } else if !kind.is_file() && !kind.is_symlink() {
                return Err("The working copy contains a special file.".into());
            }
        }
    }
    Ok(())
}

// Older Git cannot bind attributes to a tree. Ordinary isolates can still use
// their original drivers when the index and checkout carry the base attributes.
use super::{Git, LOOK, OUTPUT, Own, bytes_path, inside};
use std::collections::BTreeMap;
use std::path::PathBuf;

fn attribute_file(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case(".gitattributes"))
}
fn attribute_map(raw: &[u8], tree: bool) -> BTreeMap<PathBuf, Vec<u8>> {
    raw.split(|&b| b == 0)
        .filter_map(|row| {
            let tab = row.iter().position(|&b| b == b'\t')?;
            let path = bytes_path(&row[tab + 1..]);
            let fields: Vec<_> = row[..tab].split(|&b| b == b' ').collect();
            (attribute_file(&path) && fields.len() == 3)
                .then(|| (path, fields[if tree { 2 } else { 1 }].to_vec()))
        })
        .collect()
}
impl Git {
    /// The container has ended. Ask the same Git, index and exclude rules as
    /// add --all. Porcelain -z preserves even newline and non-UTF-8 names.
    pub(super) fn oversized_change(
        &self,
        work: &Path,
        record: &Path,
    ) -> Result<Option<String>, String> {
        use std::io::{BufRead, BufReader};
        if !self.sandbox {
            return Ok(None);
        }
        let tmp = tempfile::tempdir_in(&self.root).map_err(|e| e.to_string())?;
        let out = tmp.path().join("paths");
        let err = tmp.path().join("stderr");
        let status = self.spawn(
            work,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=all",
            ],
            LOOK,
            &inside(record, &super::folder(work)),
            &out,
            &err,
        )?;
        if status != Some(0) {
            return Err("Git could not list the files to keep.".into());
        }
        let file = fs::File::open(out).map_err(|e| e.to_string())?;
        let mut total = 0u64;
        let mut largest = (0, PathBuf::new());
        for row in BufReader::new(file).split(0) {
            let row = row.map_err(|e| e.to_string())?;
            if row.len() < 4 || row[2] != b' ' {
                return Err("Git returned an incomplete change list.".into());
            }
            if row[1] == b'D' || row[..2] == *b"D " {
                continue;
            }
            let path = bytes_path(&row[3..]);
            let meta = work
                .join(&path)
                .symlink_metadata()
                .map_err(|e| e.to_string())?;
            if meta.is_dir() {
                continue;
            }
            let size = meta.len();
            total = total.saturating_add(size);
            if size > largest.0 {
                largest = (size, path);
            }
        }
        Ok((total > super::KEEP_BYTES).then(|| largest.1.to_string_lossy().into_owned()))
    }

    pub(super) fn tree_attributes(
        &self,
        repo: &Path,
        rev: &str,
    ) -> Result<BTreeMap<PathBuf, Vec<u8>>, String> {
        let value = self.run(repo, &["ls-tree", "-r", "-z", rev], LOOK, &[], OUTPUT)?;
        if value.code != Some(0) || value.size > OUTPUT as u64 {
            return Err("The base attributes could not be inspected.".into());
        }
        Ok(attribute_map(&value.out, true))
    }

    pub(super) fn legacy_attributes(
        &self,
        repo: &Path,
        own: &Own,
        record: &Path,
    ) -> Result<(), String> {
        let Some(base) = &self.attrs else {
            return Ok(());
        };
        let expected = self.tree_attributes(repo, base)?;
        let error =
            || "Reviewing a change to Git attributes requires Git 2.41 or newer.".to_owned();
        let index = self.run(
            &own.path,
            &["ls-files", "--stage", "-z"],
            LOOK,
            &inside(&super::folder(record), &super::folder(&own.path)),
            OUTPUT,
        )?;
        if index.code != Some(0)
            || index.size > OUTPUT as u64
            || expected != attribute_map(&index.out, false)
        {
            return Err(error());
        }
        let mut files = expected;
        let mut dirs = vec![own.path.clone()];
        while let Some(dir) = dirs.pop() {
            for entry in dir.read_dir().map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                let path = entry.path();
                let ty = entry.file_type().map_err(|e| e.to_string())?;
                if attribute_file(&path) {
                    if !ty.is_file() {
                        return Err(error());
                    }
                    let blob = self.ok(
                        repo,
                        &super::os(&["hash-object", "--no-filters", "--"], &path, &[]),
                        LOOK,
                    )?;
                    if files
                        .remove(path.strip_prefix(&own.path).unwrap())
                        .as_deref()
                        != Some(blob.trim_ascii())
                    {
                        return Err(error());
                    }
                } else if ty.is_dir() {
                    dirs.push(path);
                }
            }
        }
        if files.is_empty() {
            Ok(())
        } else {
            Err(error())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_nested_metadata_even_inside_an_ignored_directory() {
        let root = tempfile::tempdir().unwrap();
        let marker = root.path().join("vendor/sub/.git");
        fs::create_dir_all(&marker).unwrap();
        assert!(inspect(root.path()).unwrap_err().contains("vendor"));
        fs::remove_dir(&marker).unwrap();
        fs::write(&marker, "inert").unwrap();
        assert!(inspect(root.path()).is_err());
    }
    #[test]
    #[ignore = "measures a populated build directory"]
    fn measure_complete_inspection() {
        let root = tempfile::tempdir().unwrap();
        for group in 0..300 {
            let dir = root.path().join(group.to_string());
            fs::create_dir(&dir).unwrap();
            for index in 0..1000 {
                fs::File::create(dir.join(index.to_string())).unwrap();
            }
        }
        let start = std::time::Instant::now();
        inspect(root.path()).unwrap();
        crate::serve::say(format_args!(
            "300,300 entries inspected in {:?}",
            start.elapsed()
        ));
    }
}

#[cfg(test)]
mod git_tests {
    use super::super::{Git, KeepOutcome};
    use crate::state::Worktree;
    use std::{fs, path::Path, process::Command};

    #[test]
    fn sandbox_review_recovers_the_marker_from_the_registration() {
        for relative in ["false", "true"] {
            check_registration(relative);
        }
    }

    fn check_registration(relative: &str) {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        let run = |args: &[&str]| {
            assert!(
                Command::new("git")
                    .current_dir(repo)
                    .env("HOME", repo)
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .args(["-c", "user.name=Test", "-c", "user.email=t@example.invalid"])
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        };
        run(&["init", "-qb", "main"]);
        run(&["commit", "--allow-empty", "-qm", "base"]);
        run(&["config", "worktree.useRelativePaths", relative]);
        let work = Git::sandbox(&repo.join("data"), repo, "HEAD").unwrap();
        let w = work
            .prepare(
                repo,
                &Worktree::New {
                    name: "123456789abc".into(),
                },
            )
            .unwrap();
        let marker = Path::new(&w.path).join(".git");
        let good = fs::read(&marker).unwrap();
        let admin = super::super::record(Path::new(&w.path)).unwrap();
        let backlink = admin.join("gitdir");
        let good_back = fs::read(&backlink).unwrap();
        let stamp = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1234567890);
        for file in [&marker, &backlink] {
            fs::File::options()
                .write(true)
                .open(file)
                .unwrap()
                .set_modified(stamp)
                .unwrap();
        }
        work.list(repo, &w, None).unwrap();
        for file in [&marker, &backlink] {
            assert_eq!(fs::metadata(file).unwrap().modified().unwrap(), stamp);
        }
        assert_eq!(
            Git::worker_project(Path::new(&w.path)).unwrap(),
            super::super::folder(&repo.canonicalize().unwrap())
        );
        // A previous Windows repair could leave a native-spelled backlink to
        // the right file. Git still listed that worktree with a trailing .git.
        #[cfg(windows)]
        fs::write(
            &backlink,
            good_back
                .iter()
                .map(|&b| if b == b'/' { b'\\' } else { b })
                .collect::<Vec<_>>(),
        )
        .unwrap();
        fs::write(&marker, "incomplete fixture").unwrap();
        assert!(work.list(repo, &w, None).is_ok());
        assert_eq!(fs::read(&marker).unwrap(), good);
        assert_eq!(fs::read(&backlink).unwrap(), good_back);
        fs::remove_file(&marker).unwrap();
        assert!(work.list(repo, &w, None).is_ok());
        assert_eq!(fs::read(&marker).unwrap(), good);
        fs::remove_file(&marker).unwrap();
        fs::create_dir(&marker).unwrap();
        fs::write(marker.join("inert"), b"fixture").unwrap();
        work.list(repo, &w, None).unwrap();
        assert_eq!(fs::read(&marker).unwrap(), good);
    }

    #[test]
    fn oversized_changes_leave_the_index_and_object_store_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| {
            let ran = Command::new("git")
                .current_dir(&repo)
                .env("HOME", temp.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(["-c", "user.name=Test", "-c", "user.email=t@example.invalid"])
                .args(args)
                .output()
                .unwrap();
            assert!(ran.status.success());
            ran.stdout
        };
        git(&["init", "-qb", "main"]);
        fs::write(repo.join(".gitignore"), "build/\n*.bin\n!deliver.bin\n").unwrap();
        fs::write(repo.join("tracked.bin"), "tracked and ignored").unwrap();
        git(&["add", "-f", ".gitignore", "tracked.bin"]);
        git(&["commit", "-qm", "base"]);
        let work = Git::sandbox(&temp.path().join("data"), &repo, "HEAD").unwrap();
        let w = work
            .prepare(
                &repo,
                &Worktree::New {
                    name: "123456789abc".into(),
                },
            )
            .unwrap();
        let dir = Path::new(&w.path);
        let sized = |path, size| {
            let path = dir.join(path);
            let file = fs::File::create(&path).unwrap();
            #[cfg(windows)]
            assert!(
                Command::new("fsutil")
                    .args(["sparse", "setflag"])
                    .arg(path)
                    .status()
                    .unwrap()
                    .success()
            );
            file.set_len(size).unwrap();
        };
        fs::create_dir(dir.join("build")).unwrap();
        sized("build/ignored", 3 << 30);
        assert!(work.list(&repo, &w, None).unwrap().oversized.is_none());
        sized("deliver.bin", 1 << 30);
        sized("tracked.bin", (1 << 30) + 1);
        let objects = git(&["count-objects", "-v"]);
        let index = super::super::record(dir).unwrap().join("index");
        let before = fs::read(&index).unwrap();
        assert_eq!(
            work.list(&repo, &w, None).unwrap().oversized.as_deref(),
            Some("tracked.bin")
        );
        assert!(
            work.keep(&repo, &w, "Keep")
                .err()
                .unwrap()
                .message
                .contains("tracked.bin")
        );
        assert_eq!(git(&["count-objects", "-v"]), objects);
        assert_eq!(fs::read(index).unwrap(), before);
    }

    #[test]
    fn deleted_sandbox_gitlink_has_a_review_row_and_refuses_keep() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = Command::new("git")
                .current_dir(&repo)
                .env("HOME", temp.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(["-c", "user.name=Test", "-c", "user.email=t@example.invalid"])
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        git(&["init", "-qb", "main"]);
        git(&["commit", "--allow-empty", "-qm", "first"]);
        let oid = git(&["rev-parse", "HEAD"]);
        git(&[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{oid},vendor/lib"),
        ]);
        git(&["commit", "-qm", "submodule"]);
        let work = Git::sandbox(&temp.path().join("data"), &repo, "HEAD").unwrap();
        let w = work
            .prepare(
                &repo,
                &Worktree::New {
                    name: "123456789abc".into(),
                },
            )
            .unwrap();
        fs::remove_dir(Path::new(&w.path).join("vendor/lib")).unwrap();
        let listed = work.list(&repo, &w, Some(None)).unwrap();
        assert!(listed.files.iter().any(|f| f.path == "vendor/lib"));
        assert!(
            listed
                .notices
                .contains(&("vendor/lib".into(), "Submodule change refused".into()))
        );
        assert!(!work.survey(&repo, &w).unwrap().spare);
        assert!(
            work.keep(&repo, &w, "Keep")
                .err()
                .unwrap()
                .message
                .contains("vendor/lib")
        );
        assert_eq!(git(&["rev-parse", "HEAD"]), w.base);
    }

    #[test]
    fn sandbox_review_and_keep_use_the_base_attributes_and_never_enter_a_nested_repository() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| {
            let ran = Command::new("git")
                .arg("-C")
                .arg(&repo)
                .env("HOME", temp.path())
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .args(["-c", "user.name=Test", "-c", "user.email=t@example.invalid"])
                .args(args)
                .output()
                .unwrap();
            assert!(
                ran.status.success(),
                "{}",
                String::from_utf8_lossy(&ran.stderr)
            );
            String::from_utf8(ran.stdout).unwrap().trim().to_owned()
        };
        git(&["init", "-qb", "main"]);
        fs::write(
            repo.join(".gitattributes"),
            "*.raw -text -diff filter=absent\n",
        )
        .unwrap();
        git(&["add", ".gitattributes"]);
        git(&["commit", "-qm", "base"]);
        // A required but unavailable driver in trusted repository configuration.
        git(&["config", "filter.absent.required", "true"]);
        let work = Git::sandbox(&temp.path().join("data"), &repo, "HEAD").unwrap();
        let w = work
            .prepare(
                &repo,
                &Worktree::New {
                    name: "123456789abc".into(),
                },
            )
            .unwrap();
        let work = Git::sandbox(&temp.path().join("data"), &repo, &w.base).unwrap();
        let dir = Path::new(&w.path);
        let mut legacy = Git::new(&temp.path().join("data"), Vec::new()).unwrap();
        legacy.attr_source = false;
        assert!(legacy.list(&repo, &w, None).is_ok());
        fs::write(dir.join(".gitattributes"), "*.raw text\n").unwrap();
        assert!(legacy.list(&repo, &w, None).is_err());
        fs::copy(repo.join(".gitattributes"), dir.join(".gitattributes")).unwrap();
        let sub = dir.join("ignored/inner/.git");
        fs::create_dir_all(&sub).unwrap();
        let refusal = work.list(&repo, &w, Some(None)).err().unwrap();
        let nested = Path::new("ignored").join("inner");
        assert_eq!(
            refusal,
            format!("Keep refused the repository at {}.", nested.display())
        );
        assert!(work.keep(&repo, &w, "Keep").is_err());
        assert_eq!(git(&["rev-parse", "HEAD"]), w.base);
        fs::remove_dir_all(&sub).unwrap();
        fs::write(
            dir.join(".gitattributes"),
            "*.raw text -diff filter=absent\n",
        )
        .unwrap();
        fs::write(dir.join("data.raw"), b"visible\r\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir.join("data.raw"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        let listing = work.list(&repo, &w, Some(None)).unwrap();
        assert!(String::from_utf8_lossy(&listing.diff).contains("+visible"));
        assert!(
            listing
                .notices
                .contains(&(".gitattributes".into(), "Git settings changed".into()))
        );
        #[cfg(unix)]
        assert!(
            listing
                .notices
                .contains(&("data.raw".into(), "Made executable".into()))
        );
        // A tree object with an extra gitlink has no nested working directory to scan.
        let fake = format!("160000,{},extra", w.base);
        git(&["update-index", "--add", "--cacheinfo", &fake]);
        let tree = git(&["write-tree"]);
        assert!(
            work.check_gitlinks(&repo, &w.base, &tree)
                .unwrap_err()
                .contains("submodule")
        );
        git(&["reset", "-q", "HEAD", "--", "extra"]);
        assert!(matches!(
            work.keep(&repo, &w, "Keep").unwrap(),
            KeepOutcome::Removed
        ));
        assert_eq!(fs::read(repo.join("data.raw")).unwrap(), b"visible\r\n");
    }
}
