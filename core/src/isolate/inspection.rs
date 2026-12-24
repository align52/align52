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
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::ffi::OsStr;
use std::path::PathBuf;

const MAX_SYMLINK_TARGET: usize = 4096;
const MAX_SYMLINK_HOPS: usize = 64;
const MAX_PACKAGE_JSON: usize = 2 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LinkRefusal {
    Absolute,
    Escapes,
}

pub(super) struct LinkMap {
    exact: BTreeMap<Vec<u8>, Option<Vec<u8>>>,
    folded: BTreeMap<Vec<u8>, Option<Vec<u8>>>,
}

impl LinkMap {
    fn from_entries(
        entries: &[(Vec<u8>, String)],
        targets: &BTreeMap<String, Option<Vec<u8>>>,
    ) -> Self {
        let mut exact = BTreeMap::new();
        let mut folded = BTreeMap::new();
        for (path, oid) in entries {
            let target = targets.get(oid).and_then(Clone::clone);
            let lower = path.to_ascii_lowercase();
            folded
                .entry(lower)
                .and_modify(|existing: &mut Option<Vec<u8>>| {
                    if target.is_none() {
                        *existing = None;
                    }
                })
                .or_insert_with(|| target.clone());
            exact.insert(path.clone(), target);
        }
        Self { exact, folded }
    }

    pub(super) fn paths(&self) -> impl Iterator<Item = &[u8]> {
        self.exact.keys().map(Vec::as_slice)
    }

    pub(super) fn refusal(&self, link_path: &[u8]) -> Option<LinkRefusal> {
        let opt = self.exact.get(link_path)?;
        let Some(target) = opt else {
            return Some(LinkRefusal::Escapes);
        };
        self.target_refusal(link_path, target)
    }

    fn target_refusal(&self, link_path: &[u8], target: &[u8]) -> Option<LinkRefusal> {
        if target_is_absolute(target) {
            return Some(LinkRefusal::Absolute);
        }
        if target.is_empty() || target.contains(&0) {
            return Some(LinkRefusal::Escapes);
        }
        let mut stack: Vec<Vec<u8>> = match link_path.iter().rposition(|&b| b == b'/') {
            Some(pos) => link_path[..pos]
                .split(|&b| b == b'/')
                .filter(|c| !c.is_empty())
                .map(Vec::from)
                .collect(),
            None => Vec::new(),
        };
        let mut queue = split_target(target);
        let mut expansions = 0usize;
        while let Some(comp) = queue.pop_front() {
            if comp.is_empty() || comp == b"." {
                continue;
            }
            if comp == b".." {
                if stack.pop().is_none() {
                    return Some(LinkRefusal::Escapes);
                }
                continue;
            }
            stack.push(comp);
            if stack.len() == 1 && is_git_dir_name(&stack[0]) {
                return Some(LinkRefusal::Escapes);
            }
            let joined = join_components(&stack);
            let next = self
                .exact
                .get(&joined)
                .or_else(|| self.folded.get(&joined.to_ascii_lowercase()));
            if let Some(opt_target) = next {
                expansions += 1;
                if expansions > MAX_SYMLINK_HOPS {
                    return Some(LinkRefusal::Escapes);
                }
                let Some(next_target) = opt_target else {
                    return Some(LinkRefusal::Escapes);
                };
                if target_is_absolute(next_target) {
                    return Some(LinkRefusal::Absolute);
                }
                if next_target.is_empty() || next_target.contains(&0) {
                    return Some(LinkRefusal::Escapes);
                }
                stack.pop();
                let mut prepend = split_target(next_target);
                while let Some(part) = prepend.pop_back() {
                    queue.push_front(part);
                }
            }
        }
        None
    }
}

fn target_is_absolute(target: &[u8]) -> bool {
    target.starts_with(b"/")
        || target.starts_with(b"\\")
        || (target.len() >= 2 && target[0].is_ascii_alphabetic() && target[1] == b':')
}

fn split_target(target: &[u8]) -> VecDeque<Vec<u8>> {
    target
        .split(|&b| b == b'/' || b == b'\\')
        .map(Vec::from)
        .collect()
}

fn join_components(stack: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for (i, part) in stack.iter().enumerate() {
        if i > 0 {
            out.push(b'/');
        }
        out.extend_from_slice(part);
    }
    out
}

fn is_git_dir_name(name: &[u8]) -> bool {
    let s = String::from_utf8_lossy(name);
    s.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git") || s.eq_ignore_ascii_case("git~1")
}

fn parse_symlink_rows(raw: &[u8], tree: bool) -> Result<Vec<(Vec<u8>, String)>, String> {
    let mut entries = Vec::new();
    for row in raw.split(|&b| b == 0).filter(|r| r.starts_with(b"120000 ")) {
        let tab = row
            .iter()
            .position(|&b| b == b'\t')
            .ok_or_else(|| "Invalid Git tree.".to_owned())?;
        let path = row[tab + 1..].to_vec();
        let fields: Vec<_> = row[..tab].split(|&b| b == b' ').collect();
        let oid = fields
            .get(if tree { 2 } else { 1 })
            .ok_or_else(|| "Invalid Git tree.".to_owned())?;
        if oid.is_empty() || !oid.iter().all(u8::is_ascii_hexdigit) {
            return Err("Invalid Git tree.".to_owned());
        }
        let oid = String::from_utf8_lossy(oid).into_owned();
        entries.push((path, oid));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(entries)
}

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
                "--no-literal-pathspecs",
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--",
                ".",
                ":(exclude).align52/project",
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

    fn tree_symlink_entries(
        &self,
        dir: &Path,
        rev: &str,
        env: &[(&str, &OsStr)],
    ) -> Result<Vec<(Vec<u8>, String)>, String> {
        let ran = self.run(dir, &["ls-tree", "-r", "-z", rev], LOOK, env, OUTPUT)?;
        if ran.code != Some(0) || ran.size > OUTPUT as u64 {
            return Err("The Git tree could not be inspected completely.".to_owned());
        }
        parse_symlink_rows(&ran.out, true)
    }

    fn index_symlink_entries(
        &self,
        dir: &Path,
        env: &[(&str, &OsStr)],
    ) -> Result<Vec<(Vec<u8>, String)>, String> {
        let ran = self.run(dir, &["ls-files", "--stage", "-z"], LOOK, env, OUTPUT)?;
        if ran.code != Some(0) || ran.size > OUTPUT as u64 {
            return Err("The Git index could not be inspected completely.".to_owned());
        }
        parse_symlink_rows(&ran.out, false)
    }

    fn read_symlink_targets(
        &self,
        dir: &Path,
        env: &[(&str, &OsStr)],
        entries: &[(Vec<u8>, String)],
    ) -> Result<BTreeMap<String, Option<Vec<u8>>>, String> {
        let unique: Vec<&str> = entries
            .iter()
            .map(|(_, oid)| oid.as_str())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if unique.is_empty() {
            return Ok(BTreeMap::new());
        }
        let mut out_map = BTreeMap::new();
        let mut check_input = String::new();
        for oid in &unique {
            check_input.push_str(oid);
            check_input.push('\n');
        }
        let checked = self.run_with_input(
            dir,
            &["cat-file", "--batch-check"],
            LOOK,
            env,
            check_input.as_bytes(),
            OUTPUT,
        )?;
        if checked.code != Some(0) || checked.size > OUTPUT as u64 {
            return Err("The symlink targets could not be inspected completely.".to_owned());
        }
        let mut to_read: Vec<(String, usize)> = Vec::new();
        let mut lines = checked.out.split(|&b| b == b'\n');
        for oid in &unique {
            let Some(line) = lines.next() else {
                return Err("The symlink targets could not be inspected completely.".to_owned());
            };
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            let mut parts = line.split(|&b| b == b' ');
            let got_oid = parts.next();
            let kind = parts.next();
            let size = parts
                .next()
                .and_then(|s| std::str::from_utf8(s).ok())
                .and_then(|s| s.parse::<usize>().ok());
            if got_oid == Some(oid.as_bytes())
                && kind == Some(b"blob")
                && let Some(size) = size
                && (1..=MAX_SYMLINK_TARGET).contains(&size)
            {
                to_read.push(((*oid).to_owned(), size));
            } else {
                out_map.insert((*oid).to_owned(), None);
            }
        }
        let mut batch: Vec<(String, usize)> = Vec::new();
        let mut batch_bytes = 0usize;
        let flush = |batch: &[(String, usize)],
                     out_map: &mut BTreeMap<String, Option<Vec<u8>>>|
         -> Result<(), String> {
            if batch.is_empty() {
                return Ok(());
            }
            let mut input = String::new();
            for (oid, _) in batch {
                input.push_str(oid);
                input.push('\n');
            }
            let ran = self.run_with_input(
                dir,
                &["cat-file", "--batch"],
                LOOK,
                env,
                input.as_bytes(),
                OUTPUT,
            )?;
            if ran.code != Some(0) || ran.size > OUTPUT as u64 {
                return Err("The symlink targets could not be read completely.".to_owned());
            }
            let mut rest = ran.out.as_slice();
            for (oid, expected_size) in batch {
                let Some(nl) = rest.iter().position(|&b| b == b'\n') else {
                    return Err("The symlink targets could not be read completely.".to_owned());
                };
                let header = rest[..nl].strip_suffix(b"\r").unwrap_or(&rest[..nl]);
                let mut parts = header.split(|&b| b == b' ');
                let got_oid = parts.next();
                let kind = parts.next();
                let size = parts
                    .next()
                    .and_then(|s| std::str::from_utf8(s).ok())
                    .and_then(|s| s.parse::<usize>().ok());
                if got_oid != Some(oid.as_bytes())
                    || kind != Some(b"blob")
                    || size != Some(*expected_size)
                {
                    return Err("The symlink targets could not be read completely.".to_owned());
                }
                rest = &rest[nl + 1..];
                if rest.len() <= *expected_size || rest[*expected_size] != b'\n' {
                    return Err("The symlink targets could not be read completely.".to_owned());
                }
                out_map.insert(oid.clone(), Some(rest[..*expected_size].to_vec()));
                rest = &rest[*expected_size + 1..];
            }
            Ok(())
        };
        for (oid, size) in to_read {
            let need = size + oid.len() + 32;
            if !batch.is_empty() && batch_bytes + need > OUTPUT / 2 {
                flush(&batch, &mut out_map)?;
                batch.clear();
                batch_bytes = 0;
            }
            batch_bytes += need;
            batch.push((oid, size));
        }
        flush(&batch, &mut out_map)?;
        Ok(out_map)
    }

    pub(super) fn link_map_tree(
        &self,
        dir: &Path,
        rev: &str,
        env: &[(&str, &OsStr)],
    ) -> Result<LinkMap, String> {
        let entries = self.tree_symlink_entries(dir, rev, env)?;
        let targets = self.read_symlink_targets(dir, env, &entries)?;
        Ok(LinkMap::from_entries(&entries, &targets))
    }

    pub(super) fn link_map_index(
        &self,
        dir: &Path,
        env: &[(&str, &OsStr)],
    ) -> Result<LinkMap, String> {
        let entries = self.index_symlink_entries(dir, env)?;
        let targets = self.read_symlink_targets(dir, env, &entries)?;
        Ok(LinkMap::from_entries(&entries, &targets))
    }

    pub(super) fn check_symlinks(&self, repo: &Path, base: &str, tree: &str) -> Result<(), String> {
        let after_entries = self.tree_symlink_entries(repo, tree, &[])?;
        if after_entries.is_empty() {
            return Ok(());
        }
        let before_entries = self.tree_symlink_entries(repo, base, &[])?;
        let before_set: BTreeSet<(&[u8], &str)> = before_entries
            .iter()
            .map(|(p, o)| (p.as_slice(), o.as_str()))
            .collect();
        if after_entries
            .iter()
            .all(|(p, o)| before_set.contains(&(p.as_slice(), o.as_str())))
        {
            return Ok(());
        }
        let after_targets = self.read_symlink_targets(repo, &[], &after_entries)?;
        let after_map = LinkMap::from_entries(&after_entries, &after_targets);
        let mut before_map: Option<LinkMap> = None;
        for (path, oid) in &after_entries {
            if let Some(reason) = after_map.refusal(path) {
                if before_set.contains(&(path.as_slice(), oid.as_str())) {
                    if before_map.is_none() {
                        let before_targets =
                            self.read_symlink_targets(repo, &[], &before_entries)?;
                        before_map = Some(LinkMap::from_entries(&before_entries, &before_targets));
                    }
                    if before_map.as_ref().unwrap().refusal(path).is_some() {
                        continue;
                    }
                }
                let why = match reason {
                    LinkRefusal::Absolute => "its target is absolute",
                    LinkRefusal::Escapes => "its target leaves the repository",
                };
                return Err(format!(
                    "Keep refused the link at {} because {why}.",
                    bytes_path(path).display()
                ));
            }
        }
        Ok(())
    }

    pub(super) fn read_package_blob(
        &self,
        dir: &Path,
        oid: &str,
        env: &[(&str, &OsStr)],
    ) -> Option<Vec<u8>> {
        let ran = self
            .run(dir, &["cat-file", "blob", oid], LOOK, env, MAX_PACKAGE_JSON)
            .ok()?;
        (ran.code == Some(0) && ran.size <= MAX_PACKAGE_JSON as u64).then_some(ran.out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn link_map_refuses_absolute_windows_git_loop_and_case_folded_escapes() {
        let map = LinkMap::from_entries(
            &[
                (b"abs".to_vec(), "1".into()),
                (b"win_drive".to_vec(), "2".into()),
                (b"win_unc".to_vec(), "3".into()),
                (b"sub/win_up".to_vec(), "4".into()),
                (b"git_cfg".to_vec(), "5".into()),
                (b"a/b/hop".to_vec(), "6".into()),
                (b"a/b/case_esc".to_vec(), "7".into()),
                (b"loop_a".to_vec(), "8".into()),
                (b"loop_b".to_vec(), "9".into()),
                (b"sub/ok".to_vec(), "10".into()),
                (b"gitignore_link".to_vec(), "11".into()),
            ],
            &BTreeMap::from([
                ("1".into(), Some(b"/etc/passwd".to_vec())),
                ("2".into(), Some(b"C:\\Windows\\win.ini".to_vec())),
                ("3".into(), Some(b"\\\\server\\share\\file".to_vec())),
                ("4".into(), Some(b"..\\..\\secret".to_vec())),
                ("5".into(), Some(b".GIT/config".to_vec())),
                ("6".into(), Some(b"../..".to_vec())),
                ("7".into(), Some(b"HOP/../outside".to_vec())),
                ("8".into(), Some(b"loop_b".to_vec())),
                ("9".into(), Some(b"loop_a".to_vec())),
                ("10".into(), Some(b"../src/lib.rs".to_vec())),
                ("11".into(), Some(b".gitignore".to_vec())),
            ]),
        );
        assert_eq!(map.refusal(b"abs"), Some(LinkRefusal::Absolute));
        assert_eq!(map.refusal(b"win_drive"), Some(LinkRefusal::Absolute));
        assert_eq!(map.refusal(b"win_unc"), Some(LinkRefusal::Absolute));
        assert_eq!(map.refusal(b"sub/win_up"), Some(LinkRefusal::Escapes));
        assert_eq!(map.refusal(b"git_cfg"), Some(LinkRefusal::Escapes));
        assert_eq!(map.refusal(b"a/b/hop"), None);
        assert_eq!(map.refusal(b"a/b/case_esc"), Some(LinkRefusal::Escapes));
        assert_eq!(map.refusal(b"loop_a"), Some(LinkRefusal::Escapes));
        assert_eq!(map.refusal(b"sub/ok"), None);
        assert_eq!(map.refusal(b"gitignore_link"), None);
    }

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

    #[test]
    fn review_notices_names_files_that_run_things_on_the_laptop() {
        let raw_row = |path: &str| {
            let mut out = format!(
                ":000000 100644 {} {} A\0{path}\0",
                "0".repeat(40),
                "1".repeat(40)
            );
            out.push_str("");
            out.into_bytes()
        };
        let mut raw = Vec::new();
        for path in [
            ".claude/settings.json",
            "apps/web/.claude/hooks/run.sh",
            ".mcp.json",
            ".codex/config.toml",
            ".opencode/config.json",
            ".envrc",
            ".vscode/tasks.json",
            ".vscode/settings.json",
            ".vscode/extensions.json",
            ".cargo/config.toml",
            ".npmrc",
            ".husky/pre-commit",
            "Makefile",
            "src/main.rs",
        ] {
            raw.extend(raw_row(path));
        }
        let notices = super::super::review_notices(&raw, true);
        for (path, expected) in [
            (".claude/settings.json", "Agent settings changed"),
            ("apps/web/.claude/hooks/run.sh", "Agent settings changed"),
            (".mcp.json", "Agent settings changed"),
            (".codex/config.toml", "Agent settings changed"),
            (".opencode/config.json", "Agent settings changed"),
            (".envrc", "Runs local commands"),
            (".vscode/tasks.json", "Runs local commands"),
            (".vscode/settings.json", "Runs local commands"),
            (".cargo/config.toml", "Runs local commands"),
            (".npmrc", "Runs local commands"),
            (".husky/pre-commit", "Hooks changed"),
            ("Makefile", "Runs local commands"),
        ] {
            assert!(
                notices.contains(&(path.into(), expected.into())),
                "missing notice ({path}, {expected}) in {notices:?}"
            );
        }
        assert!(
            !notices
                .iter()
                .any(|(p, _)| p == ".vscode/extensions.json" || p == "src/main.rs"),
            "unexpected notice in {notices:?}"
        );
    }

    #[test]
    fn sandbox_review_notices_cover_agent_tool_and_package_script_changes() {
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
        };
        git(&["init", "-qb", "main"]);
        fs::write(
            repo.join("package.json"),
            r#"{"name":"app","version":"1.0.0","scripts":{"test":"echo ok"}}"#,
        )
        .unwrap();
        git(&["add", "package.json"]);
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
        // Editing only non-script fields in package.json stays quiet.
        fs::write(
            dir.join("package.json"),
            r#"{"name":"app","version":"1.0.1","scripts":{"test":"echo ok"}}"#,
        )
        .unwrap();
        let quiet = work.list(&repo, &w, None).unwrap();
        assert!(
            !quiet.notices.iter().any(|(p, _)| p == "package.json"),
            "non-script package.json edit produced notice: {:?}",
            quiet.notices
        );
        // Adding a hook section (husky) in package.json also triggers a notice.
        fs::write(
            dir.join("package.json"),
            r#"{"name":"app","version":"1.0.1","scripts":{"test":"echo ok"},"husky":{"hooks":{"pre-commit":"id"}}}"#,
        )
        .unwrap();
        let hook_only = work.list(&repo, &w, None).unwrap();
        assert!(
            hook_only
                .notices
                .contains(&("package.json".into(), "Package scripts changed".into())),
            "husky section in package.json missed: {:?}",
            hook_only.notices
        );
        // Changing scripts in package.json and adding auto-run configs produces notices.
        fs::write(
            dir.join("package.json"),
            r#"{"name":"app","version":"1.0.1","scripts":{"test":"echo ok","postinstall":"id"}}"#,
        )
        .unwrap();
        for (rel, body) in [
            (".claude/settings.json", "{}"),
            (".mcp.json", "{}"),
            (".codex/config.toml", "model = \"x\"\n"),
            (".opencode/config.json", "{}"),
            (".envrc", "export X=1\n"),
            (".vscode/tasks.json", "{}"),
            (".vscode/settings.json", "{}"),
            (".cargo/config.toml", "[build]\n"),
            (".npmrc", "script-shell=/bin/sh\n"),
            (".githooks/pre-commit", "#!/bin/sh\n"),
            ("Makefile", "all:\n\t@true\n"),
        ] {
            let p = dir.join(rel);
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(p, body).unwrap();
        }
        let listed = work.list(&repo, &w, None).unwrap();
        for (path, label) in [
            ("package.json", "Package scripts changed"),
            (".claude/settings.json", "Agent settings changed"),
            (".mcp.json", "Agent settings changed"),
            (".codex/config.toml", "Agent settings changed"),
            (".opencode/config.json", "Agent settings changed"),
            (".envrc", "Runs local commands"),
            (".vscode/tasks.json", "Runs local commands"),
            (".vscode/settings.json", "Runs local commands"),
            (".cargo/config.toml", "Runs local commands"),
            (".npmrc", "Runs local commands"),
            (".githooks/pre-commit", "Hooks changed"),
            ("Makefile", "Runs local commands"),
        ] {
            assert!(
                listed.notices.contains(&(path.into(), label.into())),
                "missing notice ({path}, {label}) in {:?}",
                listed.notices
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn sandbox_keep_refuses_symlinks_that_are_absolute_or_leave_the_repository() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        let git_in = |dir: &Path, args: &[&str]| {
            let ran = Command::new("git")
                .arg("-C")
                .arg(dir)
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
        git_in(&repo, &["init", "-qb", "main"]);
        fs::write(repo.join(".gitignore"), ".venv/\n").unwrap();
        fs::write(repo.join("inside.txt"), "safe\n").unwrap();
        git_in(&repo, &["add", ".gitignore", "inside.txt"]);
        git_in(&repo, &["commit", "-qm", "base"]);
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

        // 1. Absolute symlink in worktree is noticed on review and refused on keep.
        symlink("/etc/passwd", dir.join("abs_link")).unwrap();
        let listed = work.list(&repo, &w, None).unwrap();
        assert!(
            listed
                .notices
                .contains(&("abs_link".into(), "External link refused".into())),
            "notices: {:?}",
            listed.notices
        );
        let err = work.keep(&repo, &w, "Keep").err().unwrap();
        assert!(err.message.contains("abs_link"), "err: {}", err.message);
        assert_eq!(git_in(&repo, &["rev-parse", "HEAD"]), w.base);
        fs::remove_file(dir.join("abs_link")).unwrap();

        // 2. Relative symlink leaving the repository is noticed on review and refused on keep.
        fs::create_dir_all(dir.join("sub")).unwrap();
        symlink("../../secret", dir.join("sub/escape")).unwrap();
        let listed = work.list(&repo, &w, None).unwrap();
        assert!(
            listed
                .notices
                .contains(&("sub/escape".into(), "External link refused".into())),
            "notices: {:?}",
            listed.notices
        );
        let err = work.keep(&repo, &w, "Keep").err().unwrap();
        assert!(err.message.contains("sub/escape"), "err: {}", err.message);
        assert_eq!(git_in(&repo, &["rev-parse", "HEAD"]), w.base);
        fs::remove_file(dir.join("sub/escape")).unwrap();

        // 3. Chained symlink committed on the sandbox branch is noticed and refused on keep.
        fs::create_dir_all(dir.join("a/b")).unwrap();
        symlink("../..", dir.join("a/b/hop")).unwrap();
        symlink("hop/../secret", dir.join("a/b/chain")).unwrap();
        git_in(dir, &["add", "a/b/hop", "a/b/chain"]);
        git_in(dir, &["commit", "-qm", "chained escape"]);
        let listed = work.list(&repo, &w, None).unwrap();
        assert!(
            listed
                .notices
                .contains(&("a/b/chain".into(), "External link refused".into())),
            "notices: {:?}",
            listed.notices
        );
        let err = work.keep(&repo, &w, "Keep").err().unwrap();
        assert!(err.message.contains("a/b/chain"), "err: {}", err.message);
        assert_eq!(git_in(&repo, &["rev-parse", "HEAD"]), w.base);
        git_in(dir, &["reset", "--hard", &w.base]);

        // 4. Valid in-repo relative symlink + ignored absolute symlink (like .venv) succeed.
        fs::create_dir_all(dir.join("sub")).unwrap();
        symlink("../inside.txt", dir.join("sub/ok")).unwrap();
        fs::create_dir_all(dir.join(".venv")).unwrap();
        symlink("/usr/bin/python3", dir.join(".venv/python")).unwrap();
        let listed = work.list(&repo, &w, None).unwrap();
        assert!(
            !listed
                .notices
                .iter()
                .any(|(_, l)| l == "External link refused"),
            "unexpected link notice: {:?}",
            listed.notices
        );
        assert!(matches!(
            work.keep(&repo, &w, "Keep").unwrap(),
            KeepOutcome::Removed
        ));
    }
}
