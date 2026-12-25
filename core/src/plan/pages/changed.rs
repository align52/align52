//! A command owns a time interval. Discover candidates from metadata on a
//! worker. Only a specific receipt can require a comparison with HEAD.
use super::*;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, SystemTime};

// Linux stamps inodes with the coarse real-time clock. Read that clock at
// the boundary itself so the allowance lasts only to the start of this tick.
pub(super) fn begin() -> SystemTime {
    #[cfg(target_os = "linux")]
    {
        let mut ts = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: ts is writable and clock_gettime initializes it on success.
        #[allow(unsafe_code)]
        let ok = unsafe { libc::clock_gettime(libc::CLOCK_REALTIME_COARSE, &mut ts) };
        if ok == 0 {
            return SystemTime::UNIX_EPOCH + Duration::new(ts.tv_sec as u64, ts.tv_nsec as u32);
        }
    }
    SystemTime::now()
}

fn inside_git(root: &Path) -> bool {
    root.ancestors().any(|p| p.join(".git").exists())
}

fn command(root: &Path, args: &[&str]) -> Command {
    let mut cmd = crate::terminal::command("git");
    cmd.current_dir(root)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null());
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        cmd.env_remove(name);
    }
    crate::sys::no_window(&mut cmd);
    cmd
}

pub(crate) fn git(root: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let output = command(root, args).output().ok()?;
    output.status.success().then_some(output.stdout)
}
#[cfg(test)]
thread_local! {
    pub(super) static IO: std::cell::Cell<(usize,u64,usize)> = const { std::cell::Cell::new((0,0,0)) };
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Stamp {
    pub time: SystemTime,
    len: u64,
    identity: Option<files::Stamp>,
}

impl Stamp {
    pub fn since(self, start: SystemTime) -> bool {
        let Ok(lag) = start.duration_since(self.time) else {
            return true;
        };
        if lag.is_zero() {
            return true;
        }
        // Windows file times can lag the precise wall clock by one tick.
        // Only widen further for stamps rounded to a whole second (two
        // seconds on FAT, whose timestamps always land on even seconds).
        if cfg!(windows) && lag <= Duration::from_millis(16) {
            return true;
        }
        self.time
            .duration_since(SystemTime::UNIX_EPOCH)
            .is_ok_and(|t| t.subsec_nanos() == 0 && lag < Duration::from_secs(2 - t.as_secs() % 2))
    }
}

// Put a test fixture deliberately outside the ambiguous tick. A file
// written in the same tick as Begin cannot prove either ordering.
#[cfg(test)]
pub(super) fn after_tick(time: SystemTime) -> SystemTime {
    let stamp = Stamp {
        time,
        len: 0,
        identity: None,
    };
    loop {
        let next = begin();
        if !stamp.since(next) {
            return next;
        }
        std::thread::yield_now();
    }
}

#[cfg(windows)]
fn change_time(path: &Path) -> Option<SystemTime> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_BASIC_INFO, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FileBasicInfo,
        GetFileInformationByHandleEx,
    };
    let file = fs::File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let mut info = FILE_BASIC_INFO::default();
    // SAFETY: the handle is live and the buffer matches FileBasicInfo.
    #[allow(unsafe_code)]
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&raw mut info).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if ok == 0 || info.ChangeTime <= 0 {
        return None;
    }
    let ticks = (info.ChangeTime as u64).checked_sub(116_444_736_000_000_000)?;
    SystemTime::UNIX_EPOCH.checked_add(Duration::new(
        ticks / 10_000_000,
        (ticks % 10_000_000) as u32 * 100,
    ))
}

fn stamp(_path: &Path, meta: &fs::Metadata) -> Option<Stamp> {
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    let time = {
        use std::os::unix::fs::MetadataExt;
        SystemTime::UNIX_EPOCH.checked_add(std::time::Duration::new(
            meta.ctime().try_into().ok()?,
            meta.ctime_nsec().try_into().ok()?,
        ))?
    };
    #[cfg(windows)]
    let time = change_time(_path).or_else(|| meta.modified().ok())?;
    Some(Stamp {
        time,
        len: meta.len(),
        identity: files::metadata_stamp(meta),
    })
}

fn private(part: &str) -> bool {
    [".align52", ".git", ".tasktap"]
        .iter()
        .any(|d| part.eq_ignore_ascii_case(d))
}

pub(super) fn name(root: &Path, path: &Path) -> Option<String> {
    let name = path
        .strip_prefix(root)
        .ok()?
        .to_str()?
        .replace(std::path::MAIN_SEPARATOR, "/");
    files::valid_relative(&name).ok()?;
    (!name.split('/').any(private)).then_some(name)
}

pub(super) fn current(root: &Path, name: &str) -> Option<Stamp> {
    let path = files::path(root, name).ok()?;
    stamp(&path, &path.symlink_metadata().ok()?)
}

// A clean tracked file can differ from its blob (filters, CRLF). Let Git
// compare it, with literal pathspecs even when a name contains '*' or '['.
pub(super) fn changed(root: &Path, path: &Path, since: SystemTime) -> Option<String> {
    let name = name(root, path)?;
    if !current(root, &name)?.since(since) {
        return None;
    }
    if inside_git(root) {
        let status = git(
            root,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--ignore-submodules=all",
                "--",
                &name,
            ],
        )?;
        if status.is_empty() {
            return None;
        }
        // Both index and worktree can differ, yet the worktree equals HEAD.
        if status[0] != b' '
            && status.get(1) != Some(&b' ')
            && !status.starts_with(b"??")
            && git(
                root,
                &[
                    "--literal-pathspecs",
                    "diff",
                    "--quiet",
                    "--no-ext-diff",
                    "HEAD",
                    "--",
                    &name,
                ],
            )
            .is_some()
        {
            return None;
        }
    }
    Some(name)
}

pub(super) const ENTRIES: usize = 8192;
pub(super) const PATHS: usize = 256;
pub(super) const PATH_BYTES: usize = 64 * 1024;
pub(super) type Found = Vec<(PathBuf, Stamp)>;

#[derive(Default)]
pub(super) struct Cancel {
    stopped: AtomicBool,
    git: Mutex<Option<(Child, crate::sys::Tree)>>,
}
impl Cancel {
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Ok(mut slot) = self.git.try_lock()
            && let Some((child, tree)) = slot.as_mut()
        {
            tree.kill();
            let _ = child.kill();
        }
    }
    fn register(&self, child: Child, tree: crate::sys::Tree) {
        *self.git.lock().unwrap() = Some((child, tree));
        // stop never blocks the service. It may have missed the child
        // while this worker was publishing it.
        if self.stopped.load(Ordering::SeqCst) {
            self.stop();
        }
    }
}

pub(super) type Window = (SystemTime, SystemTime);
struct Search<'a> {
    root: &'a Path,
    windows: &'a [Window],
    cancel: &'a Cancel,
    left: usize,
    bytes: usize,
    found: Found,
}
impl Search<'_> {
    fn visit(&mut self) -> Option<()> {
        self.left = self.left.checked_sub(1)?;
        (!self.cancel.stopped.load(Ordering::Relaxed)).then_some(())
    }
    fn consider(&mut self, path: PathBuf, stamp: Stamp) -> Option<()> {
        if self
            .windows
            .iter()
            .any(|&(first, last)| stamp.since(first) && stamp.time <= last)
        {
            let path = turns::receipt_path(path);
            self.bytes = self.bytes.checked_sub(path.as_os_str().len())?;
            if self.found.len() >= PATHS {
                return None;
            }
            self.found.push((path, stamp));
        }
        Some(())
    }

    // Stream names, never a diff of the checkout. Stop the producer as soon
    // as the budget runs out, including when a turn is cancelled mid-read.
    fn index(&mut self) -> Option<()> {
        let (mut child, tree) = crate::sys::Tree::spawn(
            command(
                self.root,
                &[
                    "ls-files",
                    "-z",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                    "--exclude=node_modules/",
                    "--exclude=.align52/",
                    "--exclude=.tasktap/",
                ],
            )
            .stdout(Stdio::piped())
            .stderr(Stdio::null()),
        )
        .ok()?;
        let mut out = BufReader::new(child.stdout.take()?);
        self.cancel.register(child, tree);
        let result = (|| {
            let mut raw = Vec::new();
            while !self.cancel.stopped.load(Ordering::Relaxed) {
                raw.clear();
                if out.by_ref().take(16384).read_until(0, &mut raw).ok()? == 0 {
                    return Some(());
                }
                self.visit()?;
                if raw.pop() != Some(0) {
                    return None;
                }
                let Ok(name) = std::str::from_utf8(&raw) else {
                    continue;
                };
                if name.split('/').any(skip) {
                    continue;
                }
                if let Some(stamp) = current(self.root, name) {
                    self.consider(self.root.join(name), stamp)?;
                }
            }
            None
        })();
        let (mut child, tree) = self.cancel.git.lock().unwrap().take()?;
        if result.is_none() {
            tree.kill();
            let _ = child.kill();
        }
        drop(out);
        child.wait().ok()?.success().then_some(())?;
        result
    }

    fn folder(&mut self, dir: &Path, rules: &mut Vec<Rule>, depth: usize) -> Option<()> {
        if depth > 64 || self.cancel.stopped.load(Ordering::Relaxed) {
            return None;
        }
        let start = rules.len();
        let ignore = dir.join(".gitignore");
        if ignore.symlink_metadata().is_ok_and(|m| m.is_file()) {
            let mut text = String::new();
            fs::File::open(ignore)
                .ok()?
                .take(65537)
                .read_to_string(&mut text)
                .ok()?;
            #[cfg(test)]
            {
                let (n, b, d) = IO.get();
                IO.set((n + 1, b + text.len() as u64, d));
            }
            if text.len() > 65536 {
                return None;
            }
            for line in text.lines() {
                if let Some(rule) = Rule::new(dir, line) {
                    self.visit()?;
                    if rules.len() >= 512 {
                        return None;
                    }
                    rules.push(rule);
                }
            }
        }
        #[cfg(test)]
        {
            let (n, b, d) = IO.get();
            IO.set((n, b, d + 1));
        }
        for entry in fs::read_dir(dir).ok()? {
            self.visit()?;
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            let Some(part) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if skip(part) {
                continue;
            }
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            #[cfg(windows)]
            if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
                continue;
            }
            if meta.is_symlink()
                || rules
                    .iter()
                    .rev()
                    .find(|r| r.matches(&path, meta.is_dir()))
                    .is_some_and(|r| !r.include)
            {
                continue;
            }
            if meta.is_dir() {
                self.folder(&path, rules, depth + 1)?;
            } else if let Some(stamp) = stamp(&path, &meta) {
                self.consider(path, stamp)?;
            }
        }
        rules.truncate(start);
        Some(())
    }
}
fn skip(part: &str) -> bool {
    private(part) || part.eq_ignore_ascii_case("node_modules")
}

// Outside a repository there may not even be a Git executable. Keep rules
// scoped to their directory, with last match winning (including negation).
struct Rule {
    dir: PathBuf,
    pattern: regex::Regex,
    directory: bool,
    include: bool,
}
impl Rule {
    fn new(dir: &Path, line: &str) -> Option<Self> {
        let line = line.trim_end_matches(' ');
        if line.starts_with('#') {
            return None;
        }
        let include = line.starts_with('!');
        let directory = line.ends_with('/');
        let glob = line.strip_prefix('!').unwrap_or(line).trim_end_matches('/');
        if glob.is_empty() {
            return None;
        }
        let mut pattern = String::from(if glob.contains('/') { "^" } else { "(?:^|/)" });
        let mut chars = glob.trim_start_matches('/').chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '*' if chars.next_if_eq(&'*').is_some() => {
                    pattern.push_str(if chars.next_if_eq(&'/').is_some() {
                        "(?:.*/)?"
                    } else {
                        ".*"
                    });
                }
                '*' => pattern.push_str("[^/]*"),
                '?' => pattern.push_str("[^/]"),
                '[' => {
                    pattern.push('[');
                    if chars.next_if_eq(&'!').is_some() {
                        pattern.push('^');
                    }
                    for c in chars.by_ref() {
                        pattern.push(c);
                        if c == ']' {
                            break;
                        }
                    }
                }
                '\\' => pattern.push_str(&regex::escape(&chars.next()?.to_string())),
                _ => pattern.push_str(&regex::escape(&c.to_string())),
            }
        }
        pattern.push('$');
        let pattern = regex::RegexBuilder::new(&pattern)
            .size_limit(65536)
            .build()
            .ok()?;
        Some(Self {
            dir: dir.into(),
            pattern,
            directory,
            include,
        })
    }
    fn matches(&self, path: &Path, directory: bool) -> bool {
        (!self.directory || directory)
            && path
                .strip_prefix(&self.dir)
                .ok()
                .and_then(Path::to_str)
                .is_some_and(|s| {
                    #[cfg(windows)]
                    let s = &s.replace('\\', "/");
                    self.pattern.is_match(s)
                })
    }
}

pub(super) fn search(root: &Path, windows: &[Window], cancel: &Cancel) -> Option<Found> {
    if cancel.stopped.load(Ordering::Relaxed) {
        return None;
    }
    let mut scan = Search {
        root,
        windows,
        cancel,
        left: ENTRIES,
        bytes: PATH_BYTES,
        found: Vec::new(),
    };
    if inside_git(root) {
        scan.index()?;
    } else {
        scan.folder(root, &mut vec![], 0)?;
    }
    Some(scan.found)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_registration_ends_the_child() {
        let dir = tempfile::tempdir().unwrap();
        let (mut child, tree) = crate::sys::Tree::spawn(
            command(dir.path(), &["hash-object", "--stdin"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null()),
        )
        .unwrap();
        let input = child.stdin.take().unwrap();
        let cancel = Cancel::default();
        cancel.stop();
        cancel.register(child, tree);
        let (mut child, _tree) = cancel.git.lock().unwrap().take().unwrap();
        drop(input);
        assert!(!child.wait().unwrap().success());
    }

    #[test]
    fn a_rounded_file_time_can_overlap_the_begin_but_not_the_previous_tick() {
        let tick = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(100);
        let start = tick + std::time::Duration::from_millis(12);
        let cancel = Cancel::default();
        let mut scan = Search {
            root: Path::new("."),
            windows: &[(start, start)],
            cancel: &cancel,
            left: ENTRIES,
            bytes: PATH_BYTES,
            found: vec![],
        };
        for (path, time) in [
            ("before", tick - std::time::Duration::from_secs(2)),
            ("now", tick),
            ("after", start + std::time::Duration::from_millis(1)),
        ] {
            scan.consider(
                path.into(),
                Stamp {
                    time,
                    len: 1,
                    identity: None,
                },
            )
            .unwrap();
        }
        assert_eq!(scan.found.len(), 1);
        assert_eq!(scan.found[0].0, Path::new("now"));
    }

    #[cfg(unix)]
    #[test]
    fn shell_and_write_receipts_use_the_same_checkout_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("checkout");
        let alias = dir.path().join("alias");
        fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        fs::write(root.join("file"), "new").unwrap();
        for repo in [false, true] {
            if repo {
                git(&root, &["init", "-q"]).unwrap();
            }
            let found = search(
                &alias,
                &[(SystemTime::UNIX_EPOCH, SystemTime::now())],
                &Cancel::default(),
            )
            .unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].0, root.join("file").canonicalize().unwrap());
        }
    }

    #[test]
    fn exhausted_entry_budget_discards_the_search() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for name in ["a", "b", "c"] {
            fs::write(root.join(name), "a").unwrap();
        }
        let cancel = Cancel::default();
        let mut scan = Search {
            root,
            windows: &[(SystemTime::UNIX_EPOCH, SystemTime::now())],
            cancel: &cancel,
            left: 2,
            bytes: PATH_BYTES,
            found: vec![],
        };
        assert_eq!(scan.folder(root, &mut vec![], 0), None);
        assert_eq!(scan.found.len(), 2);
        assert_eq!(scan.left, 0);
    }

    #[test]
    fn a_plain_rewrite_is_observable_even_when_the_bytes_match() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = root.join("timer.ts");
        fs::write(&file, "same").unwrap();
        let since = after_tick(current(root, "timer.ts").unwrap().time);
        assert_eq!(changed(root, &file, since), None);
        fs::write(&file, "same").unwrap();
        assert_eq!(changed(root, &file, since).as_deref(), Some("timer.ts"));
    }

    #[test]
    fn search_honors_nested_ignores_negation_and_command_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in [
            "src",
            "src/node_modules",
            ".align52",
            ".tasktap",
            "out",
            "src/generated",
        ] {
            fs::create_dir(root.join(folder)).unwrap();
        }
        let ignore = "/out/\n**/generated/\n*.tmp\n";
        let nested = "!keep.tmp\n/old.rs\n";
        fs::write(root.join(".gitignore"), ignore).unwrap();
        fs::write(root.join("src/.gitignore"), nested).unwrap();
        fs::write(root.join("earlier"), "earlier").unwrap();
        let start = after_tick(current(root, "earlier").unwrap().time);
        for file in [
            "out/build",
            "src/generated/a",
            "src/data.tmp",
            "src/keep.tmp",
            "src/main.rs",
            "src/old.rs",
            ".tasktap/a",
            ".align52/a",
            "src/node_modules/code.js",
        ] {
            fs::write(root.join(file), "test").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, root.join("link")).unwrap();
        let end = SystemTime::now();
        after_tick(end);
        fs::write(root.join("later"), "later").unwrap();
        IO.set((0, 0, 0));
        let found = search(root, &[(start, end)], &Cancel::default()).unwrap();
        let checkout = turns::receipt_path(root.into());
        let paths: BTreeSet<_> = found
            .iter()
            .map(|(p, _)| name(&checkout, p).unwrap())
            .collect();
        assert_eq!(
            paths,
            BTreeSet::from(["src/main.rs".into(), "src/keep.tmp".into()])
        );
        assert_eq!(IO.get(), (2, (ignore.len() + nested.len()) as u64, 2));
    }

    #[test]
    fn restoring_old_mtime_does_not_hide_a_write() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let since = begin();
        let path = root.join("old");
        fs::write(&path, "content").unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH)
            .unwrap();
        assert_eq!(changed(root, &path, since).as_deref(), Some("old"));
    }

    #[test]
    fn git_search_finds_tracked_and_untracked_but_confirmation_rejects_clean_head_and_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-q"]).unwrap();
        let file = root.join("timer[1].rs");
        fs::write(&file, "before").unwrap();
        fs::write(root.join(".gitignore"), "*.tmp\n").unwrap();
        git(root, &["add", "."]).unwrap();
        git(
            root,
            &[
                "-c",
                "user.name=Proof",
                "-c",
                "user.email=proof@example.invalid",
                "commit",
                "-qm",
                "base",
            ],
        )
        .unwrap();
        let since = after_tick(current(root, ".gitignore").unwrap().time);
        fs::write(&file, "after").unwrap();
        fs::write(root.join("extra"), "new").unwrap();
        fs::write(root.join("skip.tmp"), "ignored").unwrap();
        let found = search(root, &[(since, SystemTime::now())], &Cancel::default()).unwrap();
        let checkout = turns::receipt_path(root.into());
        let paths: BTreeSet<_> = found
            .iter()
            .map(|(p, _)| name(&checkout, p).unwrap())
            .collect();
        assert_eq!(
            paths,
            BTreeSet::from(["timer[1].rs".into(), "extra".into()])
        );
        assert!(changed(root, &file, since).is_some());
        assert!(changed(root, &root.join("extra"), since).is_some());
        assert!(changed(root, &root.join("skip.tmp"), since).is_none());
        git(root, &["add", "-u"]).unwrap();
        fs::write(&file, "before").unwrap();
        assert_eq!(changed(root, &file, since), None);
        git(root, &["add", "-u"]).unwrap();
        assert_eq!(changed(root, &file, since), None);
    }

    #[test]
    fn inside_git_finds_only_real_git_markers_and_plain_folders_stay_local() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("plain");
        let nested = plain.join("sub");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("timer.ts"), "one\r\n").unwrap();
        assert!(!inside_git(&nested));
        let baseline = after_tick(current(&plain, "sub/timer.ts").unwrap().time);
        assert_eq!(changed(&plain, &nested.join("timer.ts"), baseline), None);
        fs::write(nested.join("timer.ts"), "two\r\n").unwrap();
        assert_eq!(
            changed(&plain, &nested.join("timer.ts"), baseline).as_deref(),
            Some("sub/timer.ts")
        );

        let repo = dir.path().join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        assert!(inside_git(&repo.join("src")));

        let worktree = dir.path().join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), "gitdir: ../repo/.git/worktrees/w\n").unwrap();
        assert!(inside_git(&worktree));
    }

    /// Git starts a repository's own filters by name (Git LFS is one). An app opened from the Dock
    /// has a PATH without the folders they are installed in: Git then fails, and what a session
    /// changed was not known.
    #[cfg(unix)]
    #[test]
    fn a_filter_the_terminals_find_is_found_by_the_git_that_looks_for_changes() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        const CHILD: &str = "A52RT_FILTERED_REPOSITORY";
        if let Some(repo) = std::env::var_os(CHILD).map(PathBuf::from) {
            assert!(changed(&repo, &repo.join("a.packed"), SystemTime::UNIX_EPOCH).is_some());
            return;
        }
        let home = tempfile::tempdir().unwrap();
        let (bin, repo) = (home.path().join(".local/bin"), home.path().join("repo"));
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&repo).unwrap();
        fs::write(bin.join("a52-pack"), "#!/bin/sh\nexec /bin/cat\n").unwrap();
        fs::set_permissions(bin.join("a52-pack"), fs::Permissions::from_mode(0o700)).unwrap();
        let ran = |cmd: &mut Command, path: &str| {
            cmd.env("HOME", home.path())
                .env("PATH", path)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1");
            assert!(cmd.status().unwrap().success(), "{cmd:?}");
        };
        let git = |args: &[&str]| {
            let who = [
                "-c",
                "user.name=Proof",
                "-c",
                "user.email=proof@example.invalid",
            ];
            let path = format!("{}:/usr/bin:/bin", bin.display());
            ran(
                Command::new("git")
                    .arg("-C")
                    .arg(&repo)
                    .args(who)
                    .args(args),
                &path,
            );
        };
        git(&["init", "-q"]);
        git(&["config", "filter.a52.clean", "a52-pack"]);
        git(&["config", "filter.a52.required", "true"]);
        fs::write(repo.join(".gitattributes"), "*.packed filter=a52\n").unwrap();
        fs::write(repo.join("a.packed"), "one\n").unwrap();
        git(&["add", "."]);
        git(&["commit", "-qm", "base"]);
        fs::write(repo.join("a.packed"), "another\n").unwrap();
        ran(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "--nocapture"])
                .arg("plan::pages::changed::tests::a_filter_the_terminals_find_is_found_by_the_git_that_looks_for_changes")
                .env(CHILD, &repo),
            "/usr/bin:/bin",
        );
    }
}
