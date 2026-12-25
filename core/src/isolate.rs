//! Isolated runs (design §7, "Isolation"): the git work, and nothing else.
//! The state machine decides when a run gets a worktree, what a look at one
//! means and when one may go (`state.rs`); this module makes, reads, keeps
//! and removes worktrees as `effects.rs` asks, on threads of their own.
//!
//! What it promises is the design's, in three tiers. Nothing outside
//! `<data>/worktrees` and the `align52/` branches is deleted or rewritten.
//! The person's folder and branches are written by nothing but a Keep, by
//! the fast-forward the person would run and as safe as that: every
//! command that writes outside `<data>/worktrees` is listed there. Nothing
//! is undone, and that fast-forward is never ended part way: what git did
//! is reported as it is. A worktree of the core's goes on the person's
//! Discard, after a Keep that brought all of it into its destination, or
//! on the core's own account only by commands of git's that refuse when
//! anything is in it.
//! Ordinary isolates use the person's drivers with attributes from their base.
//! Sandboxes disable filters and external merge drivers. Both disable hooks
//! and prompts and set a deadline on every command,
//! whose output goes to files of the core's so that one that outlives a
//! core that stopped finishes what it began.

mod inspection;
mod registration;

use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Condvar, Mutex, PoisonError, mpsc};
use std::time::Duration;

use align52_proto::{ChangedFile, Changes, FileChange, MAX_DIFF, ThoughtId, Workdir};

use crate::state::{Found, Worktree};

/// Longest a command that only reads runs.
const LOOK: Duration = Duration::from_secs(60);
/// Longest a command that writes a whole tree runs: making, updating or
/// removing a worktree, or adding all of one, which in a large repository
/// takes long.
const WRITE: Duration = Duration::from_secs(600);
/// Most bytes kept of what a command prints; it is counted beyond that.
const OUTPUT: usize = 16 << 20;
pub(crate) const KEEP_BYTES: u64 = 2 << 30;
/// Most bytes kept of what a command says went wrong.
const ERRORS: usize = 16 << 10;
/// The prefix of every branch this module makes.
pub const PREFIX: &str = "align52/";
/// The folder of the data folder that holds the worktrees.
pub const FOLDER: &str = "worktrees";
/// Hex digits of a worktree's name.
pub const NAME: usize = 12;
/// Who Align52 commits as where the person configured nobody.
const AUTHOR: &str = "Align52";
const EMAIL: &str = "align52@localhost";
const NO_COMMITS: &str = "the repository has no commits yet, so the run cannot start from one \
     in its own copy of the project: commit once, or set the project to never isolate";

/// Set on every command: no program that could wait on the person or run
/// for long, the answers in the form this module reads, and untracked
/// files seen wherever git itself decides whether a worktree is clean.
/// Hooks go to a folder that never exists, added in [`Git::command`].
const SETTINGS: [&str; 12] = [
    "core.fsmonitor=false",
    "core.safecrlf=false",
    "color.ui=false",
    "commit.gpgSign=false",
    "gc.auto=0",
    "maintenance.auto=false",
    "submodule.recurse=false",
    "diff.ignoreSubmodules=all",
    "status.showUntrackedFiles=normal",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
    "diff.relative=false",
];

/// Git as the core runs it.
pub enum KeepOutcome {
    Removed,
    CopyRemains,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct KeptResult {
    before: String,
    after: String,
    record: Option<String>,
    #[serde(default)]
    reverted: Option<String>,
}

fn kept_result(path: &Path) -> Result<KeptResult, String> {
    let bytes = std::fs::read(path)
        .map_err(|e| format!("The receipt for this kept result is unavailable: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn merge_conflict(files: Vec<String>) -> align52_proto::Error {
    let mut error = align52_proto::Error::new(
        align52_proto::Code::Conflict,
        format!("The result conflicts in {}.", shown(&files)),
    );
    error.details = serde_json::to_string(&files).ok();
    error
}

#[derive(Clone)]
pub struct Git {
    program: PathBuf,
    sandbox: bool,
    attr_source: bool,
    settings: Vec<String>,
    attrs: Option<String>,
    /// `<data>/worktrees`, canonical.
    root: PathBuf,
    env: Vec<(String, OsString)>,
    /// The sessions of the core's running terminals (`sys::in_use`).
    sessions: Vec<u32>,
}

/// What a command did.
struct Ran {
    code: Option<i32>,
    /// What it printed, up to the bound asked for.
    out: Vec<u8>,
    /// Bytes it printed in all.
    size: u64,
    err: String,
}

struct SpawnIo<'a> {
    stdin: Option<&'a Path>,
    out: &'a Path,
    err: &'a Path,
}

/// A worktree's changes: the files, and the diff when one was asked for.
#[derive(Default)]
pub struct Listed {
    pub oversized: Option<String>,
    pub notices: Vec<(String, String)>,
    pub files: Vec<ChangedFile>,
    pub diff: Vec<u8>,
    pub size: u64,
}

/// A worktree the start sweep looks at, with what records it.
pub struct Owner {
    pub thought: ThoughtId,
    pub repo: PathBuf,
    pub workdir: Workdir,
}

/// A worktree proven to be one this core made ([`Git::own`]), for the job
/// whose turn on it this is.
struct Own {
    path: PathBuf,
    branch: String,
    _turn: Turn,
}

/// A job's turn on a worktree. The jobs of this core on one worktree take
/// turns, a look and a removal too, so that no git command of the core's
/// own is at work in a folder another job asks whether anything works in,
/// or removes. A job ends, since each of its commands does.
struct Turn(PathBuf);

static TURNS: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
static NEXT: Condvar = Condvar::new();

impl Turn {
    fn take(path: &Path) -> Turn {
        let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
        while turns.contains(path) {
            turns = NEXT.wait(turns).unwrap_or_else(PoisonError::into_inner);
        }
        turns.insert(path.to_owned());
        Turn(path.to_owned())
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
        turns.remove(&self.0);
        NEXT.notify_all();
    }
}

/// What a worktree's folder holds beside the commit its HEAD is at.
struct Status {
    /// Git's record of the worktree, which holds its index and HEAD.
    record: PathBuf,
    /// The branch its HEAD is on, as git names a branch for short.
    on: String,
    /// The commit its HEAD is at.
    at: String,
    /// Something staged, changed or untracked.
    changed: bool,
    /// Ignored files beside the tracked ones.
    ignored: bool,
}

/// Whether `name` is one this module makes: [`NAME`] lowercase hex digits.
pub fn named(name: &str) -> bool {
    name.len() == NAME && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The version of this machine's Git where [`Git::sandbox`] refuses it, empty where there is none:
/// asked before a sandbox is, so that nobody learns it from the start. None where Git will do, and
/// where it does not answer, since the start asks it again.
pub(crate) fn unfit_for_sandboxes() -> Option<String> {
    if crate::terminal::find("git").is_none() {
        return Some(String::new());
    }
    let said = |args: &[&str]| {
        let mut git = crate::terminal::command("git");
        git.env_clear()
            .envs(crate::terminal::environment_of_checks())
            .args(args);
        let limit = Duration::from_secs(5);
        let ran = crate::command::run(git, vec![], limit, 4096, std::sync::mpsc::channel());
        ran.ok()
            .filter(|ran| ran.code == Some(0))
            .map(|ran| text(&ran.out))
    };
    if said(&ATTRIBUTES_ASKED).is_some() {
        return None;
    }
    // `git version 2.39.5 (Apple Git-154)`, `git version 2.39.2.windows.1`.
    let words = said(&["--version"])?;
    let version = words.split_whitespace().nth(2)?;
    let numbers = version
        .split('.')
        .take_while(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    Some(numbers.collect::<Vec<_>>().join(".")).filter(|numbers| !numbers.is_empty())
}

/// What a Git of 2.41 or newer answers and an older one refuses.
const ATTRIBUTES_ASKED: [&str; 2] = ["--attr-source=HEAD", "--version"];

impl Git {
    /// Git found on the terminals' PATH, for the data folder `data`.
    /// `sessions` are those of the core's running terminals, a process of
    /// which holds a worktree it may be working in.
    pub fn new(data: &Path, sessions: Vec<u32>) -> Result<Git, String> {
        let program = crate::terminal::find("git")
            .ok_or("git is not installed: no folder of the PATH has it")?;
        let root = data.join(FOLDER);
        let made = std::fs::create_dir_all(&root).and_then(|()| {
            let real = root.symlink_metadata()?.is_dir();
            Ok((
                real,
                std::fs::canonicalize(&root)?,
                std::fs::canonicalize(data)?,
            ))
        });
        let (real, root, data) =
            made.map_err(|e| format!("the folder for the copies cannot be made: {e}"))?;
        // A real folder of the data folder's own, not a link to elsewhere:
        // files are made and removed in it by name.
        if !real || root != data.join(FOLDER) {
            return Err(format!(
                "{} is a link, or is not in Align52's data folder, so nothing is done there",
                root.display()
            ));
        }
        let mut git = Git {
            program,
            sandbox: false,
            attr_source: false,
            settings: vec![],
            attrs: None,
            env: environment(&root),
            root,
            sessions,
        };
        git.attr_source = git
            .run(&git.root, &ATTRIBUTES_ASKED, LOOK, &[], ERRORS)?
            .code
            == Some(0);
        Ok(git)
    }

    pub(crate) fn sandbox(data: &Path, repo: &Path, base: &str) -> Result<Self, String> {
        let mut git = Self::new(data, Vec::new())?;
        if !git.attr_source {
            return Err(
                "Sandbox review requires Git 2.41 or newer to read the base attributes.".into(),
            );
        }
        git.sandbox = true;
        git.env.push(("GIT_ALLOW_PROTOCOL".into(), "".into()));
        git.env.push(("GIT_LFS_SKIP_SMUDGE".into(), "1".into()));
        git.attrs = Some(base.to_owned());
        git.env.push(("GIT_CONFIG_NOSYSTEM".into(), "1".into()));
        git.env.push((
            "GIT_CONFIG_GLOBAL".into(),
            if cfg!(windows) { "NUL" } else { "/dev/null" }.into(),
        ));
        // Read names only, from the person's repository. Refuse includes before
        // another command could resolve one relative to a linked checkout.
        let config = git.run(
            repo,
            &["config", "--no-includes", "--null", "--name-only", "--list"],
            LOOK,
            &[],
            OUTPUT,
        )?;
        if config.code != Some(0) || config.size > OUTPUT as u64 {
            return Err("Git could not read the sandbox configuration completely.".into());
        }
        let names =
            std::str::from_utf8(&config.out).map_err(|_| "The Git configuration is unreadable.")?;
        for key in names.split('\0') {
            if key.starts_with("include.")
                || key.starts_with("includeif.")
                || key == "extensions.worktreeconfig"
            {
                return Err("Sandbox review requires a repository without Git configuration includes or per-worktree configuration.".into());
            }
            if key.starts_with("filter.") {
                if let Some((_, field)) = key.rsplit_once('.') {
                    match field {
                        "clean" | "process" | "smudge" => git.settings.push(format!("{key}=")),
                        "required" => git.settings.push(format!("{key}=false")),
                        _ => (),
                    }
                }
            } else if key.starts_with("merge.") && key.ends_with(".driver") {
                // Refuse an external merge driver instead of executing it.
                return Err(
                    "Sandbox review requires a repository without external merge drivers.".into(),
                );
            }
        }
        git.settings.push("core.filemode=true".into());
        Ok(git)
    }

    /// Bind attributes to the recorded start even for ordinary isolated runs.
    fn at_base(&self, base: &str) -> Self {
        let mut git = self.clone();
        git.attrs = Some(base.to_owned());
        git
    }

    /// The worktree a record names, proven to be one this core made: a
    /// folder whose name is one the core gives, exactly one level inside
    /// the canonical `<data>/worktrees`, reached through no link, and the
    /// branch of that name. Anything else is refused before git runs.
    fn own(&self, w: &Workdir) -> Result<Own, String> {
        let path = PathBuf::from(&w.path);
        let bad = || format!("{} is not a copy Align52 made, so it is left alone", w.path);
        let name = path
            .file_name()
            .and_then(OsStr::to_str)
            .filter(|n| named(n));
        let name = name.ok_or_else(bad)?;
        if path != self.root.join(name) || w.branch != format!("{PREFIX}{name}") {
            return Err(bad());
        }
        // The worktrees' folder is canonical: only the worktree could be a link.
        if path.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err(bad());
        }
        Ok(self.mine(name))
    }

    /// The folder of the worktree a record names, when it is one this core
    /// made ([`Git::own`]).
    pub(crate) fn own_path(&self, w: &Workdir) -> Option<PathBuf> {
        self.own(w).ok().map(|own| own.path.clone())
    }

    /// The worktree of the name `name`, one the core gives, once it is this
    /// job's turn on it.
    fn mine(&self, name: &str) -> Own {
        let path = self.root.join(name);
        Own {
            _turn: Turn::take(&path),
            path,
            branch: format!("{PREFIX}{name}"),
        }
    }

    // Making and finding.

    /// Makes the worktree a run works in, or finds it again (design §7): a
    /// new one on a new branch from the project folder's HEAD, or the
    /// thought's own, made again where it is gone.
    pub fn prepare(&self, repo: &Path, worktree: &Worktree) -> Result<Workdir, String> {
        match worktree {
            Worktree::New { name } if named(name) => self.make(repo, &self.mine(name)),
            Worktree::New { name } => Err(format!("{name} is no name Align52 gives a copy")),
            Worktree::Again { workdir, .. } => self.at_base(&workdir.base).again(repo, workdir),
        }
    }

    fn make(&self, repo: &Path, own: &Own) -> Result<Workdir, String> {
        // Made here and now by this attempt alone: another that came to the
        // same name finds it there and stops, touching nothing.
        std::fs::create_dir(&own.path).map_err(|e| {
            format!(
                "{} exists already, or cannot be made: {e}",
                own.path.display()
            )
        })?;
        let mut branched = None;
        let made = self.fill(repo, own, &mut branched);
        if made.is_err() {
            // What this attempt made a moment ago, and only that: nothing
            // has run in it.
            let _ = std::fs::remove_dir_all(&own.path);
            self.forget(repo, own);
            if let Some(base) = branched {
                let at = format!("refs/heads/{}", own.branch);
                let delete = ["update-ref", "--no-deref", "-d", &at, &base];
                let _ = self.run(repo, &delete, LOOK, &[], 0);
            }
        }
        made
    }

    /// Fills a folder just made with a worktree on a new branch from the
    /// project folder's HEAD; `branched` says when the branch was made.
    fn fill(
        &self,
        repo: &Path,
        own: &Own,
        branched: &mut Option<String>,
    ) -> Result<Workdir, String> {
        // The branch the project folder is on is where Keep brings the
        // changes; on none (a detached HEAD) Keep has nowhere to.
        let head = self.run(repo, &["symbolic-ref", "-q", "HEAD"], LOOK, &[], ERRORS)?;
        let destination = match head.code {
            Some(0) => text(&head.out).strip_prefix("refs/heads/").map(Into::into),
            Some(1) => None,
            _ => return Err(failed("symbolic-ref", &head)),
        };
        let base = self
            .line(repo, &["rev-parse", "-q", "--verify", "HEAD^{commit}"])
            .map_err(|_| NO_COMMITS.to_owned())?;
        // The person's own uncommitted work stays in the project folder; the
        // run starts from what is committed, and its record says so.
        // “Package 28. Record”. Starting a run writes its receipt in the main
        // folder. That receipt alone never means the person left work behind.
        let status = [
            "--no-literal-pathspecs", // This fixed exclusion is a Git pathspec.
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
            ":(exclude).align52/project/record",
        ];
        let left_out = !self.ok(repo, &status, LOOK)?.is_empty();
        // Made only where no branch of that name is, nor a symbolic ref
        // that names another: one of the person's is never taken over, nor
        // removed when this attempt fails.
        self.tip(repo, own)?;
        let at = format!("refs/heads/{}", own.branch);
        let note = "align52: new worktree";
        let create = ["update-ref", "--no-deref", "-m", note, &at, &base, ""];
        self.ok(repo, &create, LOOK).map_err(|e| {
            format!("a branch {} exists already, and Align52 does not take over a branch it did not make: {e}", own.branch)
        })?;
        *branched = Some(base.clone());
        let add = os(&["worktree", "add", "--quiet"], &own.path, &[&own.branch]);
        self.ok(repo, &add, WRITE)
            .map_err(|e| format!("the copy could not be made: {e}"))?;
        Ok(Workdir {
            conflict_files: None,
            path: own.path.to_string_lossy().into_owned(),
            branch: own.branch.clone(),
            destination,
            base,
            left_out,
            changes: Changes::Clean,
            files: 0,
            insertions: 0,
            deletions: 0,
        })
    }

    /// The thought's own worktree: as it is, put back on its branch where
    /// its folder is gone, or begun anew at the same place where its branch
    /// is gone too, which leaves nothing of it to lose.
    fn again(&self, repo: &Path, w: &Workdir) -> Result<Workdir, String> {
        let own = self.own(w)?;
        if own.path.symlink_metadata().is_ok() {
            if self.on_branch(repo, &own).is_some() {
                return Ok(w.clone());
            }
            return Err(format!(
                "{} is there but is no longer its working copy. The remaining files are at that path",
                own.path.display()
            ));
        }
        // What git still knows of the folder that is gone.
        self.forget(repo, &own);
        if self.tip(repo, &own)?.is_none() {
            return self.make(repo, &own);
        }
        std::fs::create_dir(&own.path).map_err(|e| e.to_string())?;
        let add = os(&["worktree", "add", "--quiet"], &own.path, &[&own.branch]);
        if let Err(e) = self.ok(repo, &add, WRITE) {
            let _ = std::fs::remove_dir_all(&own.path);
            self.forget(repo, &own);
            return Err(format!("the copy could not be made again: {e}"));
        }
        Ok(w.clone())
    }

    // Looking.

    /// Only Git's untracked paths, including ignored output. The private
    /// admin directory and both committed trees protect tracked work even
    /// when its index entry was removed.
    pub(crate) fn reclaimable(
        &self,
        repo: &Path,
        w: &Workdir,
        mut visit: impl FnMut(PathBuf),
    ) -> Result<(), String> {
        use std::io::{BufRead, BufReader};
        let own = self.own(w)?;
        let record = self
            .registered_record(repo, &own)
            .ok_or("The sandbox checkout could not be verified.")?;
        let env = inside(&record, &own.path);
        let head = self.run(&own.path, &["symbolic-ref", "HEAD"], LOOK, &env, ERRORS)?;
        if head.code != Some(0) || text(&head.out) != format!("refs/heads/{}", own.branch) {
            return Err("The sandbox branch changed.".into());
        }
        let deadline = std::time::Instant::now() + LOOK;
        let names = |args: &[&str], visit: &mut dyn FnMut(PathBuf)| -> Result<bool, String> {
            let mut child = self
                .command(&own.path)
                .args(args)
                .envs(env.iter().copied())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let mut stdout = BufReader::new(child.stdout.take().unwrap());
            let (done, reading) = mpsc::channel();
            let waiter = std::thread::spawn(move || {
                if reading
                    .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                    .is_err()
                {
                    let _ = child.kill();
                }
                child.wait()
            });
            let mut row = Vec::new();
            let mut complete = false;
            while std::time::Instant::now() < deadline {
                row.clear();
                match stdout.read_until(0, &mut row) {
                    Ok(0) => {
                        complete = true;
                        break;
                    }
                    Ok(_) if row.pop() == Some(0) => visit(bytes_path(&row)),
                    _ => break,
                }
            }
            drop(stdout);
            if complete {
                let _ = done.send(());
            }
            drop(done);
            let status = waiter
                .join()
                .map_err(|_| "Git listing stopped.")?
                .map_err(|e| e.to_string())?;
            Ok(complete && status.success())
        };
        let mut protected = BTreeSet::new();
        for args in [
            vec!["ls-files", "--cached", "-z"],
            vec!["ls-tree", "-rz", "--name-only", &w.base],
            vec!["ls-tree", "-rz", "--name-only", "HEAD"],
        ] {
            if !names(&args, &mut |p| {
                protected.insert(p);
            })? {
                // Keep tracked paths safe if a protection list was interrupted.
                // The caller can still reclaim oversized files in this verified checkout.
                return Ok(());
            }
        }
        // A partial untracked list is safe once all three protection lists
        // are complete. Keep candidates delivered before the deadline.
        names(&["ls-files", "--others", "-z"], &mut |p| {
            if !p.ancestors().any(|a| protected.contains(a))
                && !protected
                    .range(p.clone()..)
                    .next()
                    .is_some_and(|tracked| tracked.starts_with(&p))
            {
                visit(p);
            }
        })?;
        Ok(())
    }

    /// The sandbox core writes its own board in the copy. Restore only that
    /// reserved directory, including tracked board data, before Git checks
    /// whether the copy is clean enough to remove without forcing it.
    pub(crate) fn restore_sandbox_board(&self, repo: &Path, w: &Workdir) -> Result<(), String> {
        let own = self.own(w)?;
        let dir = crate::plan::files::DIR;
        let board = crate::plan::files::path(&own.path, dir).map_err(|e| e.message)?;
        let tracked = !self
            .ok(repo, &["ls-tree", "-z", &w.base, "--", dir], LOOK)?
            .is_empty();
        if !board.exists() && !tracked {
            return Ok(());
        }
        let status = self
            .on_branch(repo, &own)
            .ok_or("The sandbox checkout could not be verified.")?;
        let work = folder(&own.path);
        let env = inside(&status.record, &work);
        let run = |args: &[&str]| {
            let ran = self.run(&own.path, args, WRITE, &env, ERRORS)?;
            if ran.code != Some(0) {
                return Err(failed(args[0], &ran));
            }
            Ok(())
        };
        run(&["clean", "-fdx", "--", dir])?;
        if tracked {
            run(&["restore", "--source", &w.base, "--worktree", "--", dir])?;
        }
        Ok(())
    }

    /// The text the file `rel` has in the commit `rev` of the person's
    /// repository, as git keeps it; `None` when that commit has no such file,
    /// or it is no text git can give whole.
    pub(crate) fn committed(&self, repo: &Path, rev: &str, rel: &str) -> Option<String> {
        let spec = format!("{rev}:{rel}");
        let ran = self
            .run(
                repo,
                &["cat-file", "blob", spec.as_str()],
                LOOK,
                &[],
                OUTPUT,
            )
            .ok()?;
        if ran.code != Some(0) || ran.size > OUTPUT as u64 {
            return None;
        }
        String::from_utf8(ran.out).ok()
    }

    /// What a worktree holds against the commit it started from: its files
    /// and lines; whether removing it would lose nothing; and whether the
    /// folder and the branch are both gone.
    pub fn survey(&self, repo: &Path, w: &Workdir) -> Result<Found, String> {
        let own = self.own(w)?;
        self.at_base(&w.base).look(repo, w, &own)
    }

    fn look(&self, repo: &Path, w: &Workdir, own: &Own) -> Result<Found, String> {
        let here = own.path.symlink_metadata().is_ok();
        if !repo.is_dir() {
            return Err(format!("the folder {} is not there", repo.display()));
        }
        let tip = self.tip(repo, own)?;
        if !here && tip.is_none() {
            return Ok(Found {
                gone: true,
                ..Found::default()
            });
        }
        self.inspect(repo, own)?;
        let status = self.registered_status(repo, own);
        let listed = self.listed(repo, w, own, status.as_ref(), None)?;
        let bare =
            !here || (listed.files.is_empty() && status.is_some_and(|s| !s.changed && !s.ignored));
        let lines = |f: fn(&ChangedFile) -> Option<u32>| listed.files.iter().filter_map(f).sum();
        Ok(Found {
            files: listed.files.len() as u32,
            insertions: lines(|f| f.insertions),
            deletions: lines(|f| f.deletions),
            gone: false,
            spare: bare && tip.as_deref() == Some(w.base.as_str()),
        })
    }

    /// What a worktree's folder holds, when it is there and still the
    /// worktree git knows, on its branch: its `.git` names git's record of
    /// it, which names it back. That record is then named to every command
    /// that reads or writes the worktree's index and HEAD ([`inside`]), so
    /// a `.git` changed afterwards sends none of them anywhere else.
    fn on_branch(&self, repo: &Path, own: &Own) -> Option<Status> {
        self.inspect(repo, own).ok()?;
        self.registered_status(repo, own)
    }

    fn registered_record(&self, repo: &Path, own: &Own) -> Option<PathBuf> {
        // Relative paths are git's too, from the folder of the file.
        let record = record(&own.path)?;
        let common = self
            .ok(
                repo,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                LOOK,
            )
            .ok()?;
        if record.parent()?
            != git_path(&common)
                .ok()?
                .canonicalize()
                .ok()?
                .join("worktrees")
        {
            return None;
        }
        let back = linked_path(&record, "gitdir").ok()?;
        if back != std::fs::canonicalize(own.path.join(".git")).ok()? {
            return None;
        }
        if !self.attr_source {
            self.legacy_attributes(repo, own, &record).ok()?;
        }
        Some(record)
    }

    fn registered_status(&self, repo: &Path, own: &Own) -> Option<Status> {
        let record = self.registered_record(repo, own)?;
        let status = self.status(&own.path, folder(&record)).ok()?;
        (status.on == own.branch).then_some(status)
    }

    /// What the worktree at `dir`, whose record with git is `record`, holds
    /// beside its HEAD, and where that is: one command, which the removal
    /// of a worktree nothing asked for reads again.
    fn status(&self, dir: &Path, record: PathBuf) -> Result<Status, String> {
        let args = [
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
            "--ignored",
            "--no-renames",
            "--ignore-submodules=all",
        ];
        let ran = self.run(dir, &args, LOOK, &inside(&record, &folder(dir)), OUTPUT)?;
        if ran.code != Some(0) {
            return Err(failed("status", &ran));
        }
        let mut status = Status {
            record,
            on: String::new(),
            at: String::new(),
            changed: false,
            ignored: false,
        };
        for entry in ran.out.split(|&b| b == 0).filter(|e| !e.is_empty()) {
            let entry = String::from_utf8_lossy(entry);
            if let Some(on) = entry.strip_prefix("# branch.head ") {
                status.on = on.to_owned();
            } else if let Some(at) = entry.strip_prefix("# branch.oid ") {
                status.at = at.to_owned();
            } else if let Some(path) = entry.strip_prefix("! ") {
                status.ignored |= !crate::project_guide::generated(dir, path);
            } else if !entry.starts_with("# ") {
                status.changed = true;
            }
        }
        Ok(status)
    }

    /// The worktree's changes against its base: the files, and with `diff`
    /// the patch, of everything or of the one path named. Untracked files
    /// count: they are read through an index of this look's own, so the
    /// worktree's index, which its agent may be using, stays as it is.
    /// With the folder gone or no longer tied to it, what its branch holds.
    pub fn list(
        &self,
        repo: &Path,
        w: &Workdir,
        diff: Option<Option<&str>>,
    ) -> Result<Listed, String> {
        self.at_base(&w.base).list_at_base(repo, w, diff)
    }

    fn list_at_base(
        &self,
        repo: &Path,
        w: &Workdir,
        diff: Option<Option<&str>>,
    ) -> Result<Listed, String> {
        let own = self.own(w)?;
        // “Packages and workers”. The working copy goes after a clean keep.
        // Review precisely the recorded change, even if the destination moves again.
        if w.changes == Changes::Kept {
            let receipt = own.path.with_extension("kept-result");
            if !receipt.is_file() {
                return Err("Align52 has no saved commit for this result.".into());
            }
            let saved = kept_result(&receipt)?;
            return self.diffs(repo, &[&saved.before, &saved.after], diff, &[]);
        }
        self.inspect(repo, &own)?;
        let tied = self.registered_status(repo, &own);
        self.listed(repo, w, &own, tied.as_ref(), diff)
    }

    /// [`Git::list`], for a worktree known to be tied to its folder or not.
    fn listed(
        &self,
        repo: &Path,
        w: &Workdir,
        own: &Own,
        tied: Option<&Status>,
        diff: Option<Option<&str>>,
    ) -> Result<Listed, String> {
        if (self.sandbox || !self.attr_source) && tied.is_none() && own.path.exists() {
            return Err("The Git working copy could not be verified. Reviewing changed attributes requires Git 2.41 or newer.".into());
        }
        if let Some(status) = tied {
            if let Some(path) = self.oversized_change(&own.path, &status.record)? {
                return Ok(Listed {
                    oversized: Some(path),
                    ..Listed::default()
                });
            }
            let revs = ["--cached", w.base.as_str()];
            return self.with_index(&own.path, &status.record, |env| {
                self.diffs(&own.path, &revs, diff, env)
            });
        }
        if !repo.is_dir() || self.tip(repo, own)?.is_none() {
            return Ok(Listed::default());
        }
        let tip = format!("refs/heads/{}", own.branch);
        self.diffs(repo, &[w.base.as_str(), tip.as_str()], diff, &[])
    }

    fn diffs(
        &self,
        dir: &Path,
        revs: &[&str],
        diff: Option<Option<&str>>,
        env: &[(&str, &OsStr)],
    ) -> Result<Listed, String> {
        let args = |more: &[&'static str]| {
            let mut args = vec!["diff", "--no-renames", "--no-ext-diff", "--no-textconv"];
            if self.sandbox {
                args.extend(["--text", "--ignore-submodules=none", "--submodule=short"]);
            }
            args.extend(more);
            args.extend(revs);
            args
        };
        let ran = self.run(
            dir,
            &args(&["--raw", "--numstat", "--no-abbrev", "-z"]),
            LOOK,
            env,
            OUTPUT,
        )?;
        if ran.code != Some(0) {
            return Err(failed("diff", &ran));
        }
        if ran.size > OUTPUT as u64 {
            return Err("The change list is too large to review completely.".into());
        }
        let mut listed = Listed {
            notices: self.collect_review_notices(dir, revs, env, &ran.out),
            files: files(&ran.out),
            ..Listed::default()
        };
        if let Some(only) = diff {
            let mut patch = args(&["--no-color"]);
            if let Some(only) = only {
                patch.extend(["--", only]);
            }
            let ran = self.run(dir, &patch, LOOK, env, MAX_DIFF)?;
            if ran.code != Some(0) {
                return Err(failed("diff", &ran));
            }
            (listed.diff, listed.size) = (ran.out, ran.size);
        }
        Ok(listed)
    }

    // Also cover copies awaiting review from before board cleanup. Use the
    // same selection for the preview index and the actual Keep commit.
    fn add_all(&self) -> &'static [&'static str] {
        if self.sandbox {
            &[
                "--no-literal-pathspecs",
                "add",
                "--all",
                "--",
                ".",
                ":(exclude).align52/project",
            ]
        } else {
            &["add", "--all"]
        }
    }

    /// Runs `f` with an index of its own holding all of the worktree at
    /// `path`, untracked files too, and removes it afterwards. It starts as
    /// a copy of the worktree's, so only what changed is read again.
    fn with_index<T>(
        &self,
        path: &Path,
        record: &Path,
        f: impl FnOnce(&[(&str, &OsStr)]) -> Result<T, String>,
    ) -> Result<T, String> {
        let index = folder(&self.temporary("index"));
        // Without the copy, adding reads every file instead of what changed.
        if let Err(e) = std::fs::copy(record.join("index"), &index)
            && self.sandbox
        {
            return Err(format!("The review index could not be copied: {e}"));
        }
        let work = folder(path);
        let mut env = inside(record, &work).to_vec();
        env.push(("GIT_INDEX_FILE", index.as_os_str()));
        let added = self.run(path, self.add_all(), WRITE, &env, ERRORS);
        let result = match added {
            Ok(ran) if ran.code == Some(0) => f(&env),
            Ok(ran) => Err(failed("add", &ran)),
            Err(e) => Err(e),
        };
        let _ = std::fs::remove_file(&index);
        result
    }

    // Keeping and discarding.

    /// Keep (design §7): commits what is uncommitted in the worktree on its
    /// branch, brings the branch into its destination, then removes the
    /// worktree and the branch. The destination moves by a fast-forward
    /// when it has not moved since, and otherwise by a merge commit made
    /// without a working tree, only when it merges cleanly; nothing is
    /// rebased or forced. Nothing is ever undone: where git did something
    /// else than was asked, because the folder changed at that moment, the
    /// reply says what is where, and the next Keep or Discard goes on from
    /// there.
    pub(crate) fn keep(
        &self,
        repo: &Path,
        w: &Workdir,
        title: &str,
    ) -> Result<KeepOutcome, align52_proto::Error> {
        self.at_base(&w.base).keep_at_base(repo, w, title)
    }

    fn keep_at_base(
        &self,
        repo: &Path,
        w: &Workdir,
        title: &str,
    ) -> Result<KeepOutcome, align52_proto::Error> {
        let own = self.own(w)?;
        if !repo.is_dir() {
            return Err(format!(
                "the folder {} is not there, so nothing can be kept into it",
                repo.display()
            )
            .into());
        }
        let by_hand = format!(
            "Branch {} still holds this task’s changes. The session can resolve the branch and finish its turn again.",
            own.branch
        );
        let Some(to) = &w.destination else {
            return Err(format!(
                "the folder was on no branch (a detached HEAD) when this run started, so there is no branch to keep it into. {by_hand}"
            ).into());
        };
        self.inspect(repo, &own)?;
        self.tip(repo, &own)?;
        if own.path.symlink_metadata().is_ok() {
            let Some(status) = self.registered_status(repo, &own) else {
                return Err(format!(
                    "{} is no longer the copy on the branch {}: its link to git is gone or changed. Discard it, or take what is in it yourself",
                    own.path.display(),
                    own.branch
                ).into());
            };
            let status = if !self.sandbox
                && crate::board_permissions::finish_worker(
                    self.root.parent().expect("worktrees has a data folder"),
                    &own.path,
                )? {
                self.on_branch(repo, &own).ok_or_else(|| {
                    "The worktree changed while its launch settings were being removed.".to_owned()
                })?
            } else {
                status
            };
            pause("commit");
            if self.sandbox {
                if let Some(path) = self.oversized_change(&own.path, &status.record)? {
                    return Err(
                        format!("The changes exceed 2 GiB. The largest file is {path}.").into(),
                    );
                }
                self.with_index(&own.path, &status.record, |env| {
                    let tree = self.run(&own.path, &["write-tree"], LOOK, env, ERRORS)?;
                    if tree.code != Some(0) {
                        return Err(failed("write-tree", &tree));
                    }
                    let tree = text(&tree.out);
                    self.check_gitlinks(repo, &w.base, &tree)?;
                    self.check_symlinks(repo, &w.base, &tree)
                })?;
            }
            if status.changed {
                self.commit_all(&own, &status.record, &w.base, title)?;
            }
        }
        let Some(tip) = self.tip(repo, &own)? else {
            return Err(format!(
                "the branch {} is gone, so nothing is left to keep",
                own.branch
            )
            .into());
        };
        if !self.attr_source
            && self.tree_attributes(repo, &w.base)? != self.tree_attributes(repo, &tip)?
        {
            return Err(
                "Keeping a change to Git attributes requires Git 2.41 or newer."
                    .to_owned()
                    .into(),
            );
        }
        self.check_gitlinks(repo, &w.base, &tip)?;
        self.check_symlinks(repo, &w.base, &tip)?;
        let destination = format!("refs/heads/{to}");
        let Some(head) = self.commit_of(repo, to)? else {
            return Err(format!("the branch {to} is gone. {by_hand}").into());
        };
        let target = if self.contains(repo, &destination, &tip)? {
            head.clone()
        } else if self.contains(repo, &tip, &head)? {
            tip.clone()
        } else {
            let merged = format!("Merge branch '{}' into {to}\n\n{title}\n", own.branch);
            self.merged(repo, &head, &tip, &merged)?
        };
        // “Keeping work”. Retain both ends so Discard can undo exactly this
        // merge while keeping independently committed changes to the destination.
        let receipt = own.path.with_extension("kept-result");
        let mut saved = KeptResult {
            before: head.clone(),
            after: target.clone(),
            record: None,
            reverted: None,
        };
        if receipt.is_file() {
            let prior = kept_result(&receipt)?;
            if self.contains(repo, &destination, &prior.after)? {
                saved = prior;
            }
        }
        let mut advance = |record: Option<&str>| {
            if let Some(record) = record {
                saved.record = Some(record.to_owned());
            }
            crate::plan::files::atomic(
                &receipt,
                &serde_json::to_vec(&saved).map_err(|e| e.to_string())?,
            )?;
            if target == head {
                Ok(())
            } else {
                self.advance(repo, to, &head, &target, &by_hand)
            }
        };
        advance(None)?;
        // Kept. The worktree goes only as git lets it: with something new
        // in it, or a process working there, it stays and is said to.
        let removed = self.free(&own, true).map_err(|e| e.message);
        let removed = removed.and_then(|()| self.remove(repo, &own, false, &tip));
        Ok(match removed {
            Ok(()) => KeepOutcome::Removed,
            Err(_) => KeepOutcome::CopyRemains,
        })
    }

    fn gitlinks(&self, repo: &Path, rev: &str) -> Result<BTreeSet<Vec<u8>>, String> {
        let ran = self.run(repo, &["ls-tree", "-r", "-z", rev], LOOK, &[], OUTPUT)?;
        if ran.code != Some(0) || ran.size > OUTPUT as u64 {
            return Err("The Git tree could not be inspected completely.".to_owned());
        }
        Ok(ran
            .out
            .split(|&b| b == 0)
            .filter(|row| row.starts_with(b"160000 "))
            .map(Vec::from)
            .collect())
    }

    fn inspect(&self, repo: &Path, own: &Own) -> Result<(), String> {
        if self.sandbox && own.path.try_exists().map_err(|e| e.to_string())? {
            self.repair_registration(repo, &own.path, &own.branch, &[])?;
        }
        inspection::inspect(&own.path)?;
        if let Some(base) = &self.attrs
            && own.path.exists()
        {
            for link in self.gitlinks(repo, base)? {
                let (_, name) = link.split_at(
                    link.iter()
                        .position(|&b| b == b'\t')
                        .ok_or("Invalid Git tree.")?
                        + 1,
                );
                let name = bytes_path(name);
                let mut dir = own.path.clone();
                for part in name.components() {
                    dir.push(part);
                    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                        break;
                    }
                    if dir == own.path.join(&name)
                        && dir.read_dir().map_err(|e| e.to_string())?.next().is_some()
                    {
                        return Err(format!(
                            "Keep refused the nonempty submodule folder {}.",
                            name.display()
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    fn check_gitlinks(&self, repo: &Path, base: &str, tree: &str) -> Result<(), String> {
        let before = self.gitlinks(repo, base)?;
        let after = self.gitlinks(repo, tree)?;
        let difference = after.difference(&before).next().or_else(|| {
            self.sandbox
                .then(|| before.difference(&after).next())
                .flatten()
        });
        if let Some(row) = difference {
            let path = row
                .splitn(2, |&b| b == b'\t')
                .nth(1)
                .ok_or("Invalid Git tree.")?;
            return Err(format!(
                "Keep refused the changed submodule at {}.",
                bytes_path(path).display()
            ));
        }
        Ok(())
    }

    /// Commits everything uncommitted in the worktree on its branch, once
    /// it is clear the worktree is in the middle of nothing. Both commands
    /// are told the record of the worktree that was just proven its own.
    fn commit_all(&self, own: &Own, record: &Path, base: &str, title: &str) -> Result<(), String> {
        if let Some(what) = midway(record) {
            return Err(format!(
                "the copy is in the middle of {what}; finish or abort it in {} first",
                own.path.display()
            ));
        }
        let work = folder(&own.path);
        let mut env = inside(record, &work).to_vec();
        let added = self.run(&own.path, self.add_all(), WRITE, &env, ERRORS)?;
        if added.code != Some(0) {
            return Err(failed("add", &added));
        }
        let tree = self.run(&own.path, &["write-tree"], LOOK, &env, ERRORS)?;
        if tree.code != Some(0) {
            return Err(failed("write-tree", &tree));
        }
        let tree = text(&tree.out);
        self.check_gitlinks(record, base, &tree)?;
        self.check_symlinks(record, base, &tree)?;
        let message = format!("{title}\n\nCommitted by Align52 when its changes were kept.\n");
        env.extend(self.identity(record));
        let commit = ["commit", "--quiet", "--no-verify", "-m", &message];
        let ran = self.run(&own.path, &commit, WRITE, &env, ERRORS)?;
        match ran.code {
            Some(0) => Ok(()),
            _ => Err(format!(
                "the copy's changes could not be committed: {}",
                failed("commit", &ran)
            )),
        }
    }

    /// A merge commit of `head` and `tip`, made without a working tree, or
    /// the files that conflict.
    fn merged(
        &self,
        repo: &Path,
        head: &str,
        tip: &str,
        message: &str,
    ) -> Result<String, align52_proto::Error> {
        let check = [
            "merge-tree",
            "--write-tree",
            "--no-messages",
            "--name-only",
            "-z",
            head,
            tip,
        ];
        let ran = self.run(repo, &check, WRITE, &[], OUTPUT)?;
        let mut parts = ran.out.split(|&b| b == 0);
        let tree = text(parts.next().unwrap_or_default());
        match ran.code {
            Some(0) => {}
            Some(1) => {
                let files: Vec<_> = (parts.take_while(|p| !p.is_empty()))
                    .map(|p| String::from_utf8_lossy(p).into_owned())
                    .collect();
                return Err(merge_conflict(files));
            }
            _ => {
                return Err(format!(
                    "this git cannot check a merge without a working tree (it needs 2.38 or newer): {}",
                    failed("merge-tree", &ran)
                ).into());
            }
        }
        let identity = self.identity(repo);
        let commit = [
            "commit-tree",
            tree.as_str(),
            "-p",
            head,
            "-p",
            tip,
            "-m",
            message,
        ];
        let ran = self.run(repo, &commit, LOOK, &identity, ERRORS)?;
        match ran.code {
            Some(0) => Ok(text(&ran.out)),
            _ => Err(format!(
                "the merge could not be made: {}",
                failed("commit-tree", &ran)
            )
            .into()),
        }
    }

    /// Moves the branch `to` from `head` to `target`, which descends from
    /// it. Checked out nowhere, only the branch moves, and only from where
    /// it was. Checked out in a folder, that folder follows by git's own
    /// fast-forward, which refuses before it writes when it would touch an
    /// uncommitted change or an untracked or ignored file; every option
    /// that decides what it does is on the command. Afterwards `to` holds
    /// `target`, or the reply says what happened instead.
    fn advance(
        &self,
        repo: &Path,
        to: &str,
        head: &str,
        target: &str,
        by_hand: &str,
    ) -> Result<(), align52_proto::Error> {
        let branch = format!("refs/heads/{to}");
        let folder = match &self.holding(repo, &branch)?[..] {
            [] => None,
            [folder] => Some(folder.clone()),
            _ => return Err(format!("{to} is checked out in more than one folder").into()),
        };
        pause("keep");
        let Some(folder) = folder else {
            let note = format!("align52: keep into {to}");
            let update = ["update-ref", "-m", &note, &branch, target, head];
            self.ok(repo, &update, LOOK).map_err(|e| {
                format!("{to} moved at that moment and was left alone ({e}). The work stays in the session for its next turn.")
            })?;
            // A folder that took the branch at that moment holds the files
            // from before.
            for folder in self.holding(repo, &branch)? {
                let index = ["diff-index", "--cached", "--quiet", head, "--"];
                if self.run(&folder, &index, LOOK, &[], 0)?.code == Some(0) {
                    return Err(align52_proto::Error::new(
                        align52_proto::Code::KeptCheckoutChanged,
                        format!(
                            "The changes are in {to}, but {} checked {to} out at that moment and still holds the files from before: `git read-tree -m -u {head} {target}` there brings them in and touches nothing you changed. The session cleans up the copy at the end of its next turn",
                            folder.display()
                        ),
                    ));
                }
            }
            return Ok(());
        };
        let merge = [
            "merge",
            "--ff-only",
            "--no-squash",
            "--commit",
            "--no-edit",
            "--no-overwrite-ignore",
            "--no-autostash",
            "--no-verify",
            "--no-stat",
            "--no-log",
            "--no-signoff",
            "--no-gpg-sign",
            "--no-verify-signatures",
            "--no-rerere-autoupdate",
            "--strategy=ort",
            "--quiet",
            target,
        ];
        // A strategy the person prefers for this branch, or for every
        // merge, would have git merge where it was asked to fast-forward,
        // and not spare ignored files: the branch's options are emptied
        // and the strategy named, which leaves it only the fast-forward.
        let options = format!("branch.{to}.mergeOptions");
        let plain = [
            ("GIT_CONFIG_COUNT", OsStr::new("1")),
            ("GIT_CONFIG_KEY_0", OsStr::new(&options)),
            ("GIT_CONFIG_VALUE_0", OsStr::new("")),
        ];
        let ran = self.run(&folder, &merge, WRITE, &plain, ERRORS)?;
        if ran.code != Some(0) {
            let paths: Vec<_> = ran
                .err
                .lines()
                .filter_map(|line| line.strip_prefix('\t'))
                .map(str::to_owned)
                .collect();
            if !paths.is_empty() {
                return Err(merge_conflict(paths));
            }
            let said: Vec<_> = (ran.err.lines().map(str::trim))
                .filter(|l| !l.is_empty())
                .take(12)
                .collect();
            return Err(format!(
                "git did not bring the changes into {}: {}. {by_hand}",
                folder.display(),
                said.join(" ")
            )
            .into());
        }
        if self.contains(repo, &branch, target)? {
            return Ok(());
        }
        // The folder went to another branch at that moment. Nothing is undone.
        let on = self.line(&folder, &["rev-parse", "--abbrev-ref", "HEAD"]);
        let on = on.unwrap_or_else(|_| "another branch".into());
        Err(align52_proto::Error::new(
            align52_proto::Code::KeptOtherBranch,
            format!(
                "{} was no longer on {to} when git merged there: it merged into {on}, which the folder had switched to, and {to} is as it was. Nothing was undone: `git reset --keep ORIG_HEAD` there takes the changes out of {on} again, if it gained them. {by_hand}",
                folder.display()
            ),
        ))
    }

    /// Explicit sandbox Discard needs no working-tree inspection, even after a refusal.
    pub(crate) fn discard_sandbox(
        &self,
        repo: &Path,
        w: &Workdir,
    ) -> Result<(), align52_proto::Error> {
        let own = self.own(w)?;
        let tip = self.tip(repo, &own)?;
        self.free(&own, true)?;
        Ok(self.remove(repo, &own, true, tip.as_deref().unwrap_or(&w.base))?)
    }

    /// Discard (design §7): removes the worktree, its uncommitted changes
    /// and its branch, commits that are nowhere else too. The project
    /// folder's files are never touched. Returns whether all of it was in
    /// its destination already, which is then a Keep that only tidied up.
    pub fn discard(&self, repo: &Path, w: &Workdir) -> Result<bool, align52_proto::Error> {
        self.at_base(&w.base).discard_at_base(repo, w)
    }

    fn discard_at_base(&self, repo: &Path, w: &Workdir) -> Result<bool, align52_proto::Error> {
        let own = self.own(w)?;
        if w.changes == Changes::Kept {
            self.reverse_kept(repo, w, &own)?;
            return Ok(false);
        }
        let tip = match repo.is_dir() {
            true => self.tip(repo, &own)?,
            false => None,
        };
        let kept = match (&tip, &w.destination) {
            (Some(tip), Some(to)) if *tip != w.base => {
                let here = own.path.symlink_metadata().is_ok();
                let whole = !here || self.on_branch(repo, &own).is_some_and(|s| !s.changed);
                let to = format!("refs/heads/{to}");
                // A destination that is gone holds nothing.
                whole && self.contains(repo, &to, tip).unwrap_or(false)
            }
            _ => false,
        };
        self.free(&own, true)?;
        self.remove(repo, &own, true, tip.as_deref().unwrap_or(&w.base))?;
        Ok(kept)
    }

    /// A clean copy held open at automatic keep can go when its session exits.
    pub(crate) fn clean_kept(&self, repo: &Path, w: &Workdir) -> Result<(), String> {
        self.at_base(&w.base).clean_kept_at_base(repo, w)
    }

    fn clean_kept_at_base(&self, repo: &Path, w: &Workdir) -> Result<(), String> {
        let own = self.own(w)?;
        if own.path.is_dir()
            && let Some(tip) = self.tip(repo, &own)?
            && let Some(to) = &w.destination
            && self.contains(repo, &format!("refs/heads/{to}"), &tip)?
            && self.on_branch(repo, &own).is_some_and(|s| !s.changed)
            && self.free(&own, false).is_ok()
        {
            self.remove(repo, &own, false, &tip)?;
        }
        Ok(())
    }

    /// “Keeping work”. Replay the inverse tree as a new commit on the current
    /// destination. Git refuses overlapping edits and preserves unrelated ones.
    fn reverse_kept(
        &self,
        repo: &Path,
        w: &Workdir,
        own: &Own,
    ) -> Result<(), align52_proto::Error> {
        let receipt = own.path.with_extension("kept-result");
        let mut kept = kept_result(&receipt)?;
        let to = w
            .destination
            .as_ref()
            .ok_or("The destination branch is missing.".to_owned())?;
        let head = self
            .commit_of(repo, to)?
            .ok_or("The destination branch is missing.".to_owned())?;
        if let Some(reverted) = &kept.reverted
            && self.contains(repo, &head, reverted)?
        {
            return Ok(());
        }
        if !self.contains(repo, &head, &kept.after)? {
            return Err("The kept commit left the destination branch."
                .to_owned()
                .into());
        }
        let target = if kept.before == kept.after {
            head.clone()
        } else {
            let tree = self.line(repo, &["rev-parse", &format!("{}^{{tree}}", kept.before)])?;
            let identity = self.identity(repo);
            let ran = self.run(
                repo,
                &[
                    "commit-tree",
                    &tree,
                    "-p",
                    &kept.after,
                    "-m",
                    "Discard Align52 result",
                ],
                LOOK,
                &identity,
                ERRORS,
            )?;
            if ran.code != Some(0) {
                return Err(failed("commit-tree", &ran).into());
            }
            let inverse = text(&ran.out);
            if head == kept.after {
                inverse
            } else {
                self.merged(repo, &head, &inverse, "Discard Align52 result")?
            }
        };
        let mut advance = || {
            kept.reverted = Some(target.clone());
            crate::plan::files::atomic(
                &receipt,
                &serde_json::to_vec(&kept).map_err(|e| e.to_string())?,
            )?;
            if target == head {
                Ok(())
            } else {
                self.advance(
                    repo,
                    to,
                    &head,
                    &target,
                    "The kept result is still recorded.",
                )
            }
        };
        advance()?;
        Ok(())
    }

    /// Removes a worktree and its branch on the core's own account, when
    /// git itself agrees nothing is in it. Otherwise returns what is there
    /// and removes nothing more.
    pub fn tidy(&self, repo: &Path, w: &Workdir) -> Result<Option<Found>, String> {
        self.at_base(&w.base).tidy_at_base(repo, w)
    }

    fn tidy_at_base(&self, repo: &Path, w: &Workdir) -> Result<Option<Found>, String> {
        let own = self.own(w)?;
        pause("tidy");
        // In use: it stays as it is, for a later look.
        self.free(&own, false).map_err(|e| e.message)?;
        if self.spare(repo, &own, &w.base).is_ok() {
            return Ok(None);
        }
        // Something is in it, or git will not remove it: the person's to
        // keep or discard.
        let found = self.look(repo, w, &own)?;
        Ok(Some(Found {
            spare: false,
            ..found
        }))
    }

    // Parts.

    /// Refuses while a process works in the worktree or below it. Where the
    /// system does not say, a removal the person asked for goes on, and one
    /// they did not ask for does not.
    fn free(&self, own: &Own, asked: bool) -> Result<(), align52_proto::Error> {
        if own.path.symlink_metadata().is_err() {
            return Ok(());
        }
        match crate::sys::in_use(&own.path, &self.sessions) {
            Some(false) => Ok(()),
            None if asked => Ok(()),
            _ => Err(align52_proto::Error::new(
                align52_proto::Code::CopyInUse,
                format!(
                    "{} is in use by a process working there",
                    own.path.display()
                ),
            )),
        }
    }

    /// Removes a worktree nothing asked to be removed, and its branch from
    /// `at`: only one still on its branch at that commit with nothing
    /// staged, changed, untracked or ignored in it, and then only by the
    /// commands of [`Git::remove`], which refuse what came since.
    fn spare(&self, repo: &Path, own: &Own, at: &str) -> Result<(), String> {
        self.tip(repo, own)?;
        if own.path.symlink_metadata().is_ok() {
            let bare = |s: Status| s.at == at && !s.changed && !s.ignored;
            if !self.on_branch(repo, own).is_some_and(bare) {
                return Err(format!("{} holds something", own.path.display()));
            }
        }
        self.remove(repo, own, false, at)
    }

    /// Removes a worktree of this core's, then its branch where that is
    /// still at `at`: a commit made since stays on it (`git update-ref -d`
    /// with the old value). With `force`, on the person's Discard, the
    /// folder goes whatever is in it. Otherwise git removes it (`git
    /// worktree remove`), which refuses a folder that is not its worktree
    /// any more or that holds a change or an untracked file.
    fn remove(&self, repo: &Path, own: &Own, force: bool, at: &str) -> Result<(), String> {
        pause("remove");
        if own.path.symlink_metadata().is_ok() {
            if force {
                patiently(|| std::fs::remove_dir_all(&own.path))
                    .map_err(|e| format!("{} could not be removed: {e}", own.path.display()))?;
            } else {
                inspection::inspect(&own.path)?;
                let remove = os(&["worktree", "remove"], &own.path, &[]);
                self.ok(repo, &remove, WRITE)?;
            }
        }
        pause("branch");
        self.forget(repo, own);
        if repo.is_dir() && self.tip(repo, own)?.is_some() {
            let branch = format!("refs/heads/{}", own.branch);
            let delete = ["update-ref", "--no-deref", "-d", &branch, at];
            self.ok(repo, &delete, LOOK)
                .map_err(|e| format!("the branch {} was left: {e}", own.branch))?;
        }
        pause("done");
        Ok(())
    }

    /// Drops git's record of a worktree whose folder is gone, a locked one too.
    fn forget(&self, repo: &Path, own: &Own) {
        if repo.is_dir() && own.path.symlink_metadata().is_err() {
            let forget = os(&["worktree", "remove", "-f", "-f"], &own.path, &[]);
            let _ = self.run(repo, &forget, LOOK, &[], 0);
        }
    }

    /// The commit a run's branch is at, if the branch exists. Refused where
    /// its name was made a symbolic ref, another name for some other
    /// branch: nothing is read, moved or deleted through one, and every
    /// `update-ref` on a run's branch is told not to follow one either.
    fn tip(&self, repo: &Path, own: &Own) -> Result<Option<String>, String> {
        let name = format!("refs/heads/{}", own.branch);
        let ran = self.run(repo, &["symbolic-ref", "-q", &name], LOOK, &[], ERRORS)?;
        match ran.code {
            Some(1) => self.commit_of(repo, &own.branch),
            Some(0) => Err(format!(
                "{} is a symbolic ref to {}, no branch of Align52's, and is left alone: remove it yourself",
                own.branch,
                text(&ran.out)
            )),
            _ => Err(failed("symbolic-ref", &ran)),
        }
    }

    /// The commit a branch points at, if it exists.
    fn commit_of(&self, dir: &Path, branch: &str) -> Result<Option<String>, String> {
        let name = format!("refs/heads/{branch}^{{commit}}");
        let ran = self.run(
            dir,
            &["rev-parse", "-q", "--verify", &name],
            LOOK,
            &[],
            ERRORS,
        )?;
        match ran.code {
            Some(0) => Ok(Some(text(&ran.out))),
            Some(1) => Ok(None),
            _ => Err(failed("rev-parse", &ran)),
        }
    }

    /// Whether `commit` is in the history of `of` (both names git takes).
    fn contains(&self, dir: &Path, of: &str, commit: &str) -> Result<bool, String> {
        let check = ["merge-base", "--is-ancestor", commit, of];
        let ran = self.run(dir, &check, LOOK, &[], ERRORS)?;
        match ran.code {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            _ => Err(failed("merge-base", &ran)),
        }
    }

    /// The folders of the repository that have `branch` checked out.
    fn holding(&self, repo: &Path, branch: &str) -> Result<Vec<PathBuf>, String> {
        let out = self.ok(repo, &["worktree", "list", "--porcelain", "-z"], LOOK)?;
        let (mut all, mut path) = (Vec::new(), None);
        for field in out.split(|&b| b == 0) {
            if let Some(folder) = field.strip_prefix(b"worktree ") {
                path = Some(bytes_path(folder));
            } else if field.strip_prefix(b"branch ") == Some(branch.as_bytes()) {
                all.extend(path.take());
            }
        }
        Ok(all)
    }

    /// The identity a commit of Align52's is made with: none to add when
    /// the person configured one, Align52's otherwise.
    fn identity(&self, dir: &Path) -> Vec<(&'static str, &'static OsStr)> {
        let ask = [
            "-c",
            "user.useConfigOnly=true",
            "var",
            "GIT_COMMITTER_IDENT",
        ];
        if self
            .run(dir, &ask, LOOK, &[], ERRORS)
            .is_ok_and(|r| r.code == Some(0))
        {
            return Vec::new();
        }
        let (name, email) = (OsStr::new(AUTHOR), OsStr::new(EMAIL));
        vec![
            ("GIT_AUTHOR_NAME", name),
            ("GIT_AUTHOR_EMAIL", email),
            ("GIT_COMMITTER_NAME", name),
            ("GIT_COMMITTER_EMAIL", email),
        ]
    }

    /// What a command printed, when it succeeded.
    fn ok(
        &self,
        dir: &Path,
        args: &[impl AsRef<OsStr>],
        limit: Duration,
    ) -> Result<Vec<u8>, String> {
        let ran = self.run(dir, args, limit, &[], OUTPUT)?;
        match ran.code {
            Some(0) => Ok(ran.out),
            _ => Err(failed(&verb(args), &ran)),
        }
    }

    /// “The project's folder”: resolve an outside command in a worker
    /// using git's worktree backlink and the project's existing run record.
    pub fn worker_project(dir: &Path) -> Option<PathBuf> {
        let name = dir.file_name()?.to_str()?;
        if !named(name) || dir.parent()?.file_name()? != FOLDER {
            return None;
        }
        let admin = record(dir)?;
        let common = admin.parent()?.parent()?;
        if admin.parent()?.file_name()? != "worktrees"
            || common.starts_with(dir.parent()?.canonicalize().ok()?)
        {
            return None;
        }
        if linked_path(&admin, "gitdir").ok()? != dir.join(".git").canonicalize().ok()? {
            return None;
        }
        if std::fs::read_to_string(admin.join("HEAD")).ok()?.trim()
            != format!("ref: refs/heads/{PREFIX}{name}")
        {
            return None;
        }
        let data = dir.parent()?.parent()?;
        let db = data.join("core.db");
        if db.is_file()
            && let Ok(Some(folder)) = crate::store::Store::worker_project(&db, dir)
        {
            return Some(crate::terminal::folder(folder));
        }
        // Git also identifies a copy made from a primary checkout when a
        // local run record is unavailable (for example after moving it).
        if linked_path(&admin, "commondir").ok()? != common || common.file_name()? != ".git" {
            return None;
        }
        Some(crate::terminal::folder(common.parent()?.to_owned()))
    }

    /// The one line a command printed, when it succeeded.
    fn line(&self, dir: &Path, args: &[&str]) -> Result<String, String> {
        self.ok(dir, args, LOOK).map(|out| text(&out))
    }

    /// A file of this core's for a moment: a look's index, a command's output.
    fn temporary(&self, kind: &str) -> PathBuf {
        let tag: String = (align52_proto::Secret::mint().0[..6].iter())
            .map(|b| format!("{b:02x}"))
            .collect();
        self.root.join(format!(".tmp-{tag}.{kind}"))
    }

    fn command(&self, dir: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command.arg("-C").arg(folder(dir));
        let mut hooks = OsString::from("core.hooksPath=");
        hooks.push(folder(&self.root.join(".no-hooks")));
        command.arg("-c").arg(hooks);
        if self.attr_source
            && let Some(base) = &self.attrs
        {
            command.arg(format!("--attr-source={base}"));
        }
        for setting in &self.settings {
            command.arg("-c").arg(setting);
        }
        for setting in SETTINGS {
            command.arg("-c").arg(setting);
        }
        command
            .env_clear()
            .envs(self.env.iter().map(|(k, v)| (k, v)));
        crate::sys::no_window(&mut command);
        command
    }

    /// Runs git in `dir` within `limit`, which ends it when it is up, and
    /// keeps the first `keep` bytes of what it printed. Its output goes to
    /// files, so a command that outlives a core that stopped is never
    /// ended by writing to nobody.
    fn run(
        &self,
        dir: &Path,
        args: &[impl AsRef<OsStr>],
        limit: Duration,
        env: &[(&str, &OsStr)],
        keep: usize,
    ) -> Result<Ran, String> {
        let (out, err) = (self.temporary("out"), self.temporary("err"));
        let ran = self.spawn(dir, args, limit, env, &out, &err);
        let ran = ran.map(|code| Ran {
            code,
            out: kept(&out, keep),
            size: std::fs::metadata(&out).map_or(0, |m| m.len()),
            err: String::from_utf8_lossy(&kept(&err, ERRORS)).into_owned(),
        });
        let _ = std::fs::remove_file(&out);
        let _ = std::fs::remove_file(&err);
        ran
    }

    fn run_with_input(
        &self,
        dir: &Path,
        args: &[impl AsRef<OsStr>],
        limit: Duration,
        env: &[(&str, &OsStr)],
        input: &[u8],
        keep: usize,
    ) -> Result<Ran, String> {
        let (inp, out, err) = (
            self.temporary("in"),
            self.temporary("out"),
            self.temporary("err"),
        );
        let write = std::fs::write(&inp, input).map_err(|e| e.to_string());
        let ran = write.and_then(|()| {
            self.spawn_with_io(
                dir,
                args,
                limit,
                env,
                SpawnIo {
                    stdin: Some(&inp),
                    out: &out,
                    err: &err,
                },
            )
        });
        let ran = ran.map(|code| Ran {
            code,
            out: kept(&out, keep),
            size: std::fs::metadata(&out).map_or(0, |m| m.len()),
            err: String::from_utf8_lossy(&kept(&err, ERRORS)).into_owned(),
        });
        let _ = std::fs::remove_file(&inp);
        let _ = std::fs::remove_file(&out);
        let _ = std::fs::remove_file(&err);
        ran
    }

    fn spawn(
        &self,
        dir: &Path,
        args: &[impl AsRef<OsStr>],
        limit: Duration,
        env: &[(&str, &OsStr)],
        out: &Path,
        err: &Path,
    ) -> Result<Option<i32>, String> {
        self.spawn_with_io(
            dir,
            args,
            limit,
            env,
            SpawnIo {
                stdin: None,
                out,
                err,
            },
        )
    }

    fn spawn_with_io(
        &self,
        dir: &Path,
        args: &[impl AsRef<OsStr>],
        limit: Duration,
        env: &[(&str, &OsStr)],
        io: SpawnIo<'_>,
    ) -> Result<Option<i32>, String> {
        let file = |path: &Path| File::create(path).map_err(|e| e.to_string());
        let input = match io.stdin {
            Some(path) => Stdio::from(File::open(path).map_err(|e| e.to_string())?),
            None => Stdio::null(),
        };
        let mut child = self
            .command(dir)
            .args(args)
            .envs(env.iter().copied())
            .stdin(input)
            .stdout(file(io.out)?)
            .stderr(file(io.err)?)
            .spawn()
            .map_err(|e| format!("git could not run: {e}"))?;
        let pid = child.id();
        let (done, ended) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = done.send(child.wait());
        });
        match ended.recv_timeout(limit) {
            Ok(status) => Ok(status.map_err(|e| e.to_string())?.code()),
            // The fast-forward in the person's folder, this module's one
            // `merge`, is never ended part way through writing their files:
            // it goes on by itself, and the reply says so.
            Err(_) if verb(args) == "merge" => Err(format!(
                "git is still updating {}; nothing was stopped",
                dir.display()
            )),
            Err(_) => {
                #[cfg(unix)]
                crate::sys::signal_process(pid, true);
                #[cfg(windows)]
                crate::sys::end_process(pid);
                let _ = ended.recv();
                Err(format!(
                    "git {} did not finish within {} s",
                    verb(args),
                    limit.as_secs()
                ))
            }
        }
    }
}

/// At start (design §3), off the core's thread: looks at the worktree of
/// every thought not settled and returns what it found, which decides a
/// settle the core stopped during and what is tidied; removes a worktree
/// no thought records that a launch recorded in `launched` made and
/// stopped before recording, when git agrees nothing is in it; and removes
/// the files of looks and commands that stopped. `there` is what the
/// worktrees' folder held before any job of this run began. No folder is
/// removed for its name.
pub fn sweep(
    data: &Path,
    owners: &[Owner],
    there: &[PathBuf],
    launched: &BTreeSet<String>,
) -> Vec<(ThoughtId, String, Found)> {
    let Ok(git) = Git::new(data, Vec::new()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    let mut known = BTreeSet::new();
    for o in owners {
        let path = PathBuf::from(&o.workdir.path);
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
        known.extend(name);
        // A folder that is gone and holds nothing pending needs nothing.
        if o.workdir.changes != Changes::Pending && path.symlink_metadata().is_err() {
            continue;
        }
        if matches!(o.workdir.changes, Changes::Kept | Changes::Discarded) {
            let _ = git.clean_kept(&o.repo, &o.workdir);
            continue;
        }
        if let Ok(f) = git.survey(&o.repo, &o.workdir) {
            found.push((o.thought, o.workdir.path.clone(), f));
        }
    }
    for path in there {
        let Some(name) = path.file_name().and_then(OsStr::to_str) else {
            continue;
        };
        if name.starts_with(".tmp-") {
            let _ = std::fs::remove_file(path);
        } else if let Some(name) = name.strip_suffix(crate::sys::PROBE) {
            // What looking whether a worktree is in use moved aside on
            // Windows, when the core stopped at that moment, goes back.
            let back = git.root.join(name);
            if named(name) && back.symlink_metadata().is_err() {
                let _ = std::fs::rename(path, back);
            }
        } else if named(name) && !known.contains(name) && launched.contains(name) {
            git.stray(name);
        }
    }
    found
}

impl Git {
    /// A worktree no thought records, which a launch of this core made and
    /// stopped before recording, so no run began in it: removed as a tidy
    /// removes one, its branch from the commit it is at only when the
    /// project folder's HEAD holds that commit too.
    fn stray(&self, name: &str) {
        let own = self.mine(name);
        if inspection::inspect(&own.path).is_err() {
            return;
        }
        let Some(admin) = record(&own.path) else {
            return;
        };
        if admin.starts_with(&self.root) {
            return;
        }
        let Some(common) = admin
            .parent()
            .filter(|p| p.file_name() == Some(OsStr::new("worktrees")))
            .and_then(Path::parent)
        else {
            return;
        };
        if let Ok(Some(tip)) = self.tip(common, &own)
            && self.contains(common, "HEAD", &tip).unwrap_or(false)
            && self.free(&own, false).is_ok()
        {
            let _ = self.at_base(&tip).spare(common, &own, &tip);
        }
    }
}

/// The core's checks' environment, never asking anyone anything, never
/// taking a lock a look does not need, never fetching what a partial clone
/// left out, never reading a commit as the one a replacement ref puts in
/// its place, never looking for a repository above the worktrees' folder,
/// and with how a person keeps git from their configuration where they did.
pub(crate) fn environment(root: &Path) -> Vec<(String, OsString)> {
    let mut env = crate::terminal::environment_of_checks();
    for (key, value) in [
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_OPTIONAL_LOCKS", "0"),
        ("GIT_LITERAL_PATHSPECS", "1"),
        ("GIT_NO_LAZY_FETCH", "1"),
        ("GIT_NO_REPLACE_OBJECTS", "1"),
    ] {
        env.push((key.into(), value.into()));
    }
    env.push(("GIT_CEILING_DIRECTORIES".into(), folder(root).into()));
    for key in ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] {
        if let Some(value) = std::env::var_os(key) {
            env.push((key.into(), value));
        }
    }
    env
}

/// What tells a git command run in the worktree at `dir` which record is
/// that worktree's, whatever its `.git` says by then. Both as git takes a
/// path ([`folder`]).
fn inside<'a>(record: &'a Path, dir: &'a Path) -> [(&'static str, &'a OsStr); 2] {
    [
        ("GIT_DIR", record.as_os_str()),
        ("GIT_WORK_TREE", dir.as_os_str()),
    ]
}

// Git path files contain unquoted filesystem bytes followed by a line ending.
fn git_path(line: &[u8]) -> std::io::Result<PathBuf> {
    let bytes = line
        .strip_suffix(b"\r\n")
        .or_else(|| line.strip_suffix(b"\n"))
        .unwrap_or(line);
    #[cfg(unix)]
    return Ok(bytes_path(bytes));
    #[cfg(not(unix))]
    std::str::from_utf8(bytes)
        .map(PathBuf::from)
        .map_err(std::io::Error::other)
}

fn linked_path(admin: &Path, file: &str) -> std::io::Result<PathBuf> {
    folder(admin)
        .join(git_path(&std::fs::read(admin.join(file))?)?)
        .canonicalize()
}

/// Git's record of the worktree at `path`: the folder its `.git` file names.
pub(crate) fn record(path: &Path) -> Option<PathBuf> {
    checked_record(path).ok().flatten()
}

// A plan writer must distinguish an ordinary folder from a linked checkout
// whose Git pointer it temporarily cannot read (“The project's folder”).
pub(crate) fn checked_record(path: &Path) -> std::io::Result<Option<PathBuf>> {
    let marker = path.join(".git");
    match std::fs::symlink_metadata(&marker) {
        Ok(m) if m.is_file() && m.len() <= 32768 => (),
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    let link = std::fs::read(marker)?;
    let Some(dir) = link.strip_prefix(b"gitdir: ") else {
        return Ok(None);
    };
    std::fs::canonicalize(folder(path).join(git_path(dir)?)).map(Some)
}

/// What a git folder is in the middle of, if anything.
fn midway(git_dir: &Path) -> Option<&'static str> {
    let marks = [
        ("MERGE_HEAD", "a merge"),
        ("rebase-merge", "a rebase"),
        ("rebase-apply", "a rebase"),
        ("CHERRY_PICK_HEAD", "a cherry-pick"),
        ("REVERT_HEAD", "a revert"),
        ("BISECT_LOG", "a bisect"),
    ];
    let found = marks
        .into_iter()
        .find(|(mark, _)| git_dir.join(mark).exists());
    found.map(|(_, what)| what)
}

/// In a build with the test fixtures, waits where a test asked it to:
/// `ALIGN52_FIXTURE_PAUSE` names a folder; with `<step>.wait` there, it
/// writes `<step>.ready` and goes on once `<step>.go` is there, or after 30 s.
#[cfg(feature = "fixtures")]
fn pause(step: &str) {
    let Some(dir) = std::env::var_os("ALIGN52_FIXTURE_PAUSE").map(PathBuf::from) else {
        return;
    };
    if !dir.join(format!("{step}.wait")).exists() {
        return;
    }
    let _ = std::fs::write(dir.join(format!("{step}.ready")), "");
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !dir.join(format!("{step}.go")).exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(not(feature = "fixtures"))]
fn pause(_: &str) {}

/// A change to a folder, tried again for a few seconds on Windows, where
/// what only looks at a file for a moment, such as a virus scanner, refuses
/// it meanwhile.
fn patiently(mut change: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match change() {
            Err(_) if cfg!(windows) && std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            done => return done,
        }
    }
}

/// The first `keep` bytes of a file.
fn kept(path: &Path, keep: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    if let Ok(file) = File::open(path) {
        let _ = file.take(keep as u64).read_to_end(&mut bytes);
    }
    bytes
}

impl Git {
    fn collect_review_notices(
        &self,
        dir: &Path,
        revs: &[&str],
        env: &[(&str, &OsStr)],
        out: &[u8],
    ) -> Vec<(String, String)> {
        let mut after_links: Option<Result<inspection::LinkMap, String>> = None;
        let mut noticed_links: BTreeSet<Vec<u8>> = BTreeSet::new();
        let mut notices = review_notices_with(
            out,
            self.sandbox,
            &mut |oid| self.read_package_blob(dir, oid, env),
            &mut |path_bytes| {
                let loaded = after_links.get_or_insert_with(|| {
                    if revs.first() == Some(&"--cached") {
                        self.link_map_index(dir, env)
                    } else if let Some(after) = revs.last() {
                        self.link_map_tree(dir, after, env)
                    } else {
                        Err("Missing revision.".into())
                    }
                });
                let refused = match loaded {
                    Ok(map) => map.refusal(path_bytes).is_some(),
                    Err(_) => true,
                };
                if refused {
                    noticed_links.insert(path_bytes.to_vec());
                }
                refused
            },
        );
        if let Some(Ok(after_map)) = &after_links {
            let mut before_links: Option<Result<inspection::LinkMap, String>> = None;
            let before_rev = if revs.first() == Some(&"--cached") {
                revs.get(1).copied()
            } else {
                revs.first().copied()
            };
            for path in after_map.paths() {
                if noticed_links.contains(path) || after_map.refusal(path).is_none() {
                    continue;
                }
                let previously_bad = match before_rev {
                    Some(rev) => {
                        let loaded =
                            before_links.get_or_insert_with(|| self.link_map_tree(dir, rev, env));
                        match loaded {
                            Ok(map) => map.refusal(path).is_some(),
                            Err(_) => false,
                        }
                    }
                    None => false,
                };
                if !previously_bad {
                    notices.push((
                        String::from_utf8_lossy(path).into_owned(),
                        "External link refused".into(),
                    ));
                }
            }
        }
        notices
    }
}

const PACKAGE_RUN_KEYS: [&str; 7] = [
    "scripts",
    "husky",
    "simple-git-hooks",
    "gitHooks",
    "lint-staged",
    "pre-commit",
    "bin",
];

fn extract_package_runs(
    bytes: &[u8],
) -> Option<std::collections::BTreeMap<&'static str, serde_json::Value>> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let object = value.as_object()?;
    let mut out = std::collections::BTreeMap::new();
    for &key in &PACKAGE_RUN_KEYS {
        if let Some(entry) = object.get(key) {
            let empty = match entry {
                serde_json::Value::Null => true,
                serde_json::Value::Object(map) => map.is_empty(),
                serde_json::Value::Array(items) => items.is_empty(),
                _ => false,
            };
            if !empty {
                out.insert(key, entry.clone());
            }
        }
    }
    Some(out)
}

fn is_zero_oid(oid: Option<&[u8]>) -> bool {
    oid.is_none_or(|b| b.is_empty() || b.iter().all(|&c| c == b'0'))
}

fn package_json_runs_changed(
    before_mode: Option<&[u8]>,
    before_oid: Option<&[u8]>,
    after_mode: Option<&[u8]>,
    after_oid: Option<&[u8]>,
    read_blob: &mut impl FnMut(&str) -> Option<Vec<u8>>,
) -> bool {
    if after_mode == Some(b"120000") {
        return true;
    }
    let mut load = |mode: Option<&[u8]>, oid: Option<&[u8]>| {
        if mode == Some(b"000000") || is_zero_oid(oid) {
            return Ok(std::collections::BTreeMap::new());
        }
        if mode == Some(b"120000") {
            return Err(());
        }
        let oid = oid.and_then(|b| std::str::from_utf8(b).ok()).ok_or(())?;
        let bytes = read_blob(oid).ok_or(())?;
        extract_package_runs(&bytes).ok_or(())
    };
    let after = load(after_mode, after_oid);
    let before = load(before_mode, before_oid);
    match (before, after) {
        (Ok(before), Ok(after)) => before != after,
        _ => true,
    }
}

#[cfg(test)]
fn review_notices(out: &[u8], sandbox: bool) -> Vec<(String, String)> {
    review_notices_with(out, sandbox, &mut |_| None, &mut |_| false)
}

fn review_notices_with(
    out: &[u8],
    sandbox: bool,
    read_package: &mut impl FnMut(&str) -> Option<Vec<u8>>,
    link_refused: &mut impl FnMut(&[u8]) -> bool,
) -> Vec<(String, String)> {
    let mut notices = Vec::new();
    let mut rows = out.split(|&b| b == 0);
    while let Some(raw) = rows.next() {
        if !raw.starts_with(b":") {
            break;
        }
        let Some(path_bytes) = rows.next() else { break };
        let path = String::from_utf8_lossy(path_bytes).into_owned();
        let segments: Vec<String> = path.split('/').map(|s| s.to_ascii_lowercase()).collect();
        let name = segments.last().map(String::as_str).unwrap_or("");
        let parent = (segments.len() >= 2).then(|| segments[segments.len() - 2].as_str());
        if matches!(name, ".gitattributes" | ".gitmodules" | ".lfsconfig")
            || name.starts_with(".gitconfig")
            || name == "gitconfig"
            || path.to_ascii_lowercase().ends_with(".config/git/config")
        {
            notices.push((path.clone(), "Git settings changed".into()));
        }
        if segments
            .iter()
            .any(|s| matches!(s.as_str(), ".claude" | ".codex" | ".opencode"))
            || matches!(name, ".mcp.json" | "opencode.json" | "opencode.jsonc")
        {
            notices.push((path.clone(), "Agent settings changed".into()));
        }
        if segments
            .iter()
            .any(|s| matches!(s.as_str(), ".githooks" | ".husky"))
            || matches!(
                name,
                "lefthook.yml"
                    | "lefthook.yaml"
                    | ".lefthook.yml"
                    | ".lefthook.yaml"
                    | "lefthook-local.yml"
                    | "lefthook-local.yaml"
                    | ".pre-commit-config.yaml"
                    | ".pre-commit-config.yml"
                    | ".pnpmfile.cjs"
                    | "pnpmfile.cjs"
            )
        {
            notices.push((path.clone(), "Hooks changed".into()));
        }
        if matches!(name, ".envrc" | ".npmrc" | "makefile" | "gnumakefile")
            || (parent == Some(".vscode") && matches!(name, "tasks.json" | "settings.json"))
            || (parent == Some(".cargo") && matches!(name, "config.toml" | "config"))
        {
            notices.push((path.clone(), "Runs local commands".into()));
        }
        let mut fields = raw[1..].split(|&b| b == b' ');
        let before = fields.next();
        let after = fields.next();
        let before_oid = fields.next();
        let after_oid = fields.next();
        if name == "package.json"
            && package_json_runs_changed(before, before_oid, after, after_oid, read_package)
        {
            notices.push((path.clone(), "Package scripts changed".into()));
        }
        if sandbox && (before == Some(b"160000") || after == Some(b"160000")) {
            notices.push((path.clone(), "Submodule change refused".into()));
        }
        if after == Some(b"120000") && link_refused(path_bytes) {
            notices.push((path.clone(), "External link refused".into()));
        }
        let after_exec = after == Some(b"100755");
        if (before == Some(b"100755")) != after_exec {
            notices.push((
                path,
                if after_exec {
                    "Made executable"
                } else {
                    "Executable bit removed"
                }
                .into(),
            ));
        }
    }
    notices
}

/// The files `git diff --raw --numstat -z` lists, by path.
fn files(out: &[u8]) -> Vec<ChangedFile> {
    let mut files = std::collections::BTreeMap::<String, ChangedFile>::new();
    let mut parts = out.split(|&b| b == 0).filter(|p| !p.is_empty());
    while let Some(part) = parts.next() {
        if part.starts_with(b":") {
            let Some(path) = parts.next() else { break };
            let change = match part.last() {
                Some(b'A') => FileChange::Added,
                Some(b'D') => FileChange::Deleted,
                Some(b'T') => FileChange::Type,
                _ => FileChange::Modified,
            };
            let path = String::from_utf8_lossy(path).into_owned();
            let file = ChangedFile {
                path: path.clone(),
                change,
                insertions: None,
                deletions: None,
            };
            files.insert(path, file);
        } else {
            let mut fields = part.splitn(3, |&b| b == b'\t');
            let (Some(add), Some(del), Some(path)) = (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            let count = |n: &[u8]| std::str::from_utf8(n).ok()?.parse().ok();
            if let Some(f) = files.get_mut(String::from_utf8_lossy(path).as_ref()) {
                (f.insertions, f.deletions) = (count(add), count(del));
            }
        }
    }
    files.into_values().collect()
}

/// Some files, by name, for a message.
fn shown(files: &[String]) -> String {
    let mut shown = files.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
    if files.len() > 5 {
        shown += &format!(" and {} more", files.len() - 5);
    }
    shown
}

fn text(out: &[u8]) -> String {
    String::from_utf8_lossy(out).trim_end().to_owned()
}

/// The subcommand of a command line, for a message.
fn verb(args: &[impl AsRef<OsStr>]) -> String {
    let words = args.iter().map(|a| a.as_ref().to_string_lossy());
    let mut words = words.skip_while(|w| w == "-c" || w.contains('='));
    words.next().map(|w| w.into_owned()).unwrap_or_default()
}

fn failed(what: &str, ran: &Ran) -> String {
    let why = ran.err.lines().map(str::trim).find(|l| !l.is_empty());
    match (why, ran.code) {
        (Some(why), _) => format!("git {what}: {why}"),
        (None, Some(code)) => format!("git {what} ended with {code}"),
        (None, None) => format!("git {what} was ended"),
    }
}

/// Arguments, then a path, then more arguments.
fn os(args: &[&str], path: &Path, more: &[&str]) -> Vec<OsString> {
    let mut all: Vec<OsString> = args.iter().map(OsString::from).collect();
    all.push(folder(path).into_os_string());
    all.extend(more.iter().map(OsString::from));
    all
}

/// A path as git printed it.
fn bytes_path(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    return PathBuf::from(<OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(bytes));
    #[cfg(not(unix))]
    return PathBuf::from(String::from_utf8_lossy(bytes).into_owned());
}

/// A path as git takes it: on Windows without the `\\?\` of a canonical one.
fn folder(path: &Path) -> PathBuf {
    crate::terminal::folder(path.to_owned())
}
