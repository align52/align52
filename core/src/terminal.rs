//! Terminals (design §9): real processes the core owns, their output always
//! drained into a ring whether or not anyone watches, clients attached over
//! streams at positions of their own, and history kept across exits and
//! restarts.
//!
//! A terminal's row is committed before its process starts, so an id the
//! store knows is never started again (design §3): a terminal that exited,
//! or was lost with a core that crashed, is replayed from its history.
//! Closing a tab closes its stream and nothing else.

pub(crate) mod dev_server;
#[cfg(feature = "fixtures")]
pub mod fixture;
pub(crate) mod login;
pub(crate) mod process;
mod queries;

pub(crate) use process::folder;
mod relaunch;
mod ring;
#[cfg(unix)]
mod shell_init;
mod startup;

use crate::calls::Cx;
use crate::effects::{self, stored};
use crate::serve::{self, Core};
use crate::state::{self, Error as Refused};
use crate::store::AttemptKind;
use crate::stream;
use align52_proto::{
    CloseProject, Code, Error, MAX_TERMINAL_CLIENTS, MAX_TERMINAL_SIZE, Offset, OpenTerminal,
    Opened, ProjectId, Ref, ResizeTerminal, Rev, RunState, Runs, Secret, SessionId, SessionState,
    Size, StartTerminal, Terminal, TerminalId, TerminalKind, TerminalState,
};
use process::{Plan, Process, Report};
use relaunch::{Manifest, PendingResume, Remembered, RememberedSession};
use ring::{Attachment, Feed, Saved, Term};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use std::time::Duration;
use tokio::sync::mpsc;

/// How long a stopped process tree has after hang-up before it is killed.
pub const KILL: Duration = Duration::from_secs(2);
/// How long output may go on after the child exited, from processes it
/// left holding the terminal, before the terminal ends without it.
const LINGER: Duration = Duration::from_secs(1);
/// Brief pause after a reopened shell produces its first output before typing
/// a resumed agent command, so multi-chunk prompts finish drawing.
const TYPE_SETTLE: Duration = Duration::from_millis(50);
/// Fallback delay after a reopened shell starts if it prints no prompt.
const TYPE_FALLBACK: Duration = Duration::from_millis(500);
/// Coalescing window for resize-only updates to `<data>/relaunch.json`.
const RELAUNCH_RESIZE_COALESCE: Duration = Duration::from_millis(100);

enum RelaunchTask {
    /// Flushes on the next turn (or at the end of the current frame batch).
    Immediate(tokio::task::AbortHandle),
    /// Debounced flush for resize bursts.
    Delayed(tokio::task::AbortHandle),
}

/// The terminals running in this core.
pub struct Terminals {
    live: HashMap<TerminalId, Live>,
    data: PathBuf,
    #[cfg(unix)]
    lifetime: std::sync::Arc<std::fs::File>,
    /// The shim folder a shell puts first on its PATH, installed when the
    /// first shell starts.
    shims: std::cell::OnceCell<Option<PathBuf>>,
    /// The stand-in openers' folder, which only a core on an environment has
    /// (`roles::opener`), installed when its first terminal starts.
    openers: std::cell::OnceCell<Option<PathBuf>>,
    /// The core is shutting down: nothing new starts.
    closing: bool,
    /// Align52 is being removed from this environment (`remote.remove`): no history and no relaunch list is written
    /// to the data folder any more, which would otherwise make it again after the removal.
    removed: bool,
    /// True while boot relaunch is reopening remembered terminals, so it does
    /// not overwrite the in-flight attempt marker on disk.
    relaunching: bool,
    /// A structural terminal or session change is waiting to flush to
    /// `<data>/relaunch.json`.
    relaunch_dirty: bool,
    /// Scheduled task coalescing bursts of relaunch manifest writes.
    relaunch_task: Option<RelaunchTask>,
    /// Last remembered terminal list written to disk, to skip no-op writes.
    relaunch_saved: Option<Vec<Remembered>>,
    kills: Kills,
    /// Terminals that ended and whose history is being written, off the
    /// core's thread: a client attaching meanwhile replays it from memory.
    saving: HashMap<TerminalId, Rc<RefCell<Term>>>,
    /// Shell terminals waiting for their resumed agent's shim to call
    /// `session.adopt` so it continues the existing session record.
    resuming: HashMap<TerminalId, PendingResume>,
}

/// The kills that stops armed, each due at its deadline: a stop's kill
/// outlives its terminal, and shutdown carries out the ones still armed
/// before the core exits, so that what ignored hang-up never outlives it.
#[derive(Clone, Default)]
struct Kills(Rc<RefCell<Armed>>);

#[derive(Default)]
struct Armed {
    next: u64,
    due: HashMap<u64, (tokio::time::Instant, process::Doomed)>,
}

impl Kills {
    /// Kills what `doomed` names [`KILL`] from now: one timer, which fires once.
    fn arm(&self, doomed: process::Doomed) {
        let at = tokio::time::Instant::now() + KILL;
        let id = {
            let mut armed = self.0.borrow_mut();
            armed.next += 1;
            let id = armed.next;
            armed.due.insert(id, (at, doomed));
            id
        };
        let kills = self.clone();
        crate::serve::slow::spawn("terminal.kill", async move {
            tokio::time::sleep_until(at).await;
            let due = kills.0.borrow_mut().due.remove(&id);
            if let Some((_, doomed)) = due {
                doomed.kill();
            }
        });
    }

    /// Carries out every kill still armed, each at its deadline, unless
    /// what it names has ended by itself.
    async fn finish(&self) {
        let mut due: Vec<_> = self.0.borrow_mut().due.drain().map(|(_, d)| d).collect();
        due.sort_by_key(|&(at, _)| at);
        for (at, doomed) in due {
            if doomed.alive() {
                tokio::time::sleep_until(at).await;
                doomed.kill();
            }
        }
    }
}

struct Live {
    /// A link or code printed for the sign-in menu belongs only to the live stream.
    private_signin: bool,
    detector: dev_server::Detector,
    term: Rc<RefCell<Term>>,
    process: Process,
    kills: Kills,
    project: Option<ProjectId>,
    stopping: bool,
    /// The child exited with this code.
    exited: Option<Option<u32>>,
    /// The output ended.
    closed: bool,
    /// Reads the output for what its agent waits on before it is ready.
    watch: Option<startup::Startup>,
    /// An agent's terminal: its token, which the shell that follows the
    /// agent's end gets ([`shell_after`]).
    shell_after: Option<Secret>,
    /// A resume command queued to be typed into a reopened shell once it starts.
    pending_command: Option<String>,
}

impl Terminals {
    /// The core's data folder.
    pub fn data(&self) -> &Path {
        &self.data
    }

    pub fn new(data: &Path) -> std::io::Result<Terminals> {
        // Taken at start, from the environment the core was started with.
        process::declared();
        #[cfg(unix)]
        let lifetime = {
            // Design §9, crash recovery: every terminal owner inherits this lock.
            // A replacement waits here until the last old session has been ended.
            let file = std::fs::File::options()
                .create(true)
                .truncate(false)
                .write(true)
                .open(data.join("terminals.lock"))?;
            file.lock()?;
            std::sync::Arc::new(file)
        };
        Ok(Terminals {
            #[cfg(unix)]
            lifetime,
            live: HashMap::new(),
            data: data.to_owned(),
            shims: Default::default(),
            openers: Default::default(),
            closing: false,
            removed: false,
            relaunching: false,
            relaunch_dirty: false,
            relaunch_task: None,
            relaunch_saved: Some(Vec::new()),
            kills: Kills::default(),
            saving: HashMap::new(),
            resuming: HashMap::new(),
        })
    }

    /// The ended session awaiting shim adoption in `terminal` for `agent`, if any.
    pub(crate) fn peek_resume(&self, terminal: TerminalId, agent: &str) -> Option<SessionId> {
        self.resuming
            .get(&terminal)
            .filter(|pending| pending.agent == agent)
            .map(|pending| pending.session)
    }

    /// Clears any pending resume record for `terminal`.
    pub(crate) fn clear_resume(&mut self, terminal: TerminalId) {
        self.resuming.remove(&terminal);
    }

    /// Session ids currently awaiting shim adoption (restart relaunch or `session.resume`).
    pub(crate) fn resuming_sessions(&self) -> Vec<SessionId> {
        self.resuming.values().map(|p| p.session).collect()
    }

    pub(crate) fn is_closing(&self) -> bool {
        self.closing
    }

    /// Where an ended terminal's history is written, or nowhere once Align52 is being removed.
    pub(crate) fn history_to_write(&self, id: TerminalId) -> Option<PathBuf> {
        (!self.removed).then(|| self.history(id))
    }

    /// The shim folder, filled from this program. Where it cannot be, as on
    /// Windows while one of the shims runs, the folder an earlier core
    /// filled serves.
    fn shims(&self) -> Option<&Path> {
        let shims = self.shims.get_or_init(|| {
            let exe = std::env::current_exe();
            let installed = exe.and_then(|exe| crate::roles::shim::install(&self.data, &exe));
            let folder = self.data.join(crate::roles::shim::SHIMS);
            installed
                .ok()
                .or_else(|| (cfg!(windows) && folder.is_dir()).then_some(folder))
        });
        shims.as_deref()
    }

    /// The folder of stand-in openers, on an environment only: a program
    /// there that asks for a browser gets the page opened on the person's
    /// computer. A terminal on that computer itself keeps the real opener.
    fn openers(&self) -> Option<&Path> {
        let openers = self.openers.get_or_init(|| {
            if !crate::secrets::remote() {
                return None;
            }
            let shims = self.shims()?;
            let exe = crate::roles::program().ok()?;
            crate::roles::opener::install(shims, &exe).ok()
        });
        openers.as_deref()
    }

    /// Live terminals, which keep the core running (design §3).
    pub(crate) fn identity(&self) -> String {
        use sha2::{Digest, Sha256};
        let mut ids: Vec<_> = self.live.keys().chain(self.saving.keys()).collect();
        ids.sort_unstable();
        let mut hash = Sha256::new();
        for id in ids {
            hash.update(id.uuid().as_bytes());
        }
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn count(&self) -> u32 {
        (self.live.len() + self.saving.len()) as u32
    }

    /// The sessions of the running terminals (`sys::in_use`).
    pub fn sessions(&self) -> Vec<u32> {
        let live = self.live.values();
        live.filter_map(|live| live.process.session()).collect()
    }

    /// Running, or ended with its history still on its way to disk: its
    /// record says running until then, and a delete before would leave the
    /// history behind with no record to delete it by.
    pub fn running(&self, id: TerminalId) -> bool {
        self.live.contains_key(&id) || self.saving.contains_key(&id)
    }

    /// Where a terminal's history is kept once it is not running.
    fn history(&self, id: TerminalId) -> PathBuf {
        self.data.join("scrollback").join(id.uuid().to_string())
    }
}

impl Live {
    /// Hang-up now, the kill after [`KILL`]: one timer, which fires once.
    /// Before the child has started this waits for it.
    fn stop(&mut self) {
        if !self.stopping {
            self.stopping = true;
            self.hang_up();
        }
    }

    fn hang_up(&mut self) {
        if let Some(doomed) = self.process.hang_up() {
            self.kills.arm(doomed);
        }
    }
}

/// `terminal.open`: starts the terminal if asked and new, then attaches.
pub fn open(
    cx: &mut Cx,
    args: OpenTerminal,
    commands: &[crate::store::LaunchCommand],
) -> Result<Opened, Error> {
    let size = size(args.cols, args.rows)?;
    stream::next_stream(cx.link, args.credit)?;
    let row = match args.start {
        Some(start) => start_once(cx.core, args.id, start, size, commands)?,
        None => effects::read(cx.core, |tx| tx.terminal(args.id))?.ok_or_else(|| gone(args.id))?,
    };
    attach(cx, &row, size, args.from, args.credit)
}

/// The terminal `start` describes, started now unless the id was started
/// with it before; with something else it is `conflict`.
fn start_once(
    core: &mut Core,
    id: TerminalId,
    start: StartTerminal,
    size: Size,
    commands: &[crate::store::LaunchCommand],
) -> Result<Terminal, Error> {
    let (now, token) = (core.seams.now(), Secret::mint());
    let closing = core.terminals.closing;
    let (row, new) = effects::write(core, |tx| {
        let record = match state::create(tx, now, AttemptKind::Terminal(id), &start) {
            Ok(record) => record,
            Err(Refused::Store(e)) => return Err(stored(e)),
            Err(e) => return Err(Error::new(Code::Conflict, e.to_string())),
        };
        let record = match (record, tx.terminal(id).map_err(stored)?) {
            (None, Some(row)) => return Ok((row, false)),
            (None, None) => return Err(gone(id)),
            (Some(_), Some(_)) => {
                let why = "the terminal id was used for another terminal";
                return Err(Error::new(Code::Conflict, why));
            }
            (Some(record), None) => record,
        };
        if closing {
            return Err(Error::new(Code::Failed, "Align52 is shutting down"));
        }
        let (project_id, cwd) = match start.project {
            Some(p) => {
                let p = tx.project(p).map_err(stored)?;
                let p = p.ok_or_else(|| Error::new(Code::Gone, "no such folder"))?;
                if !p.open {
                    return Err(Error::new(Code::Conflict, "the folder is closed"));
                }
                (Some(p.id), p.folder)
            }
            None => (None, process::home().to_string_lossy().into_owned()),
        };
        let (kind, argv) = match start.argv {
            argv if argv.is_empty() => (TerminalKind::Shell, vec![process::shell()]),
            argv => (TerminalKind::Task, argv),
        };
        let row = Terminal {
            agent: start.agent.clone(),
            id,
            rev: Rev::ZERO,
            project_id,
            kind,
            title: start.title.clone().unwrap_or_else(|| name(&argv[0])),
            cwd,
            argv,
            cols: size.0,
            rows: size.1,
            state: TerminalState::Running,
            exit: None,
            offset: Offset::ZERO,
        };
        tx.insert_attempt(&record).map_err(stored)?;
        let hash = crate::handshake::hash(&token);
        tx.insert_terminal(&row, Some(&hash)).map_err(stored)?;
        tx.save_launch_commands("terminal", id.uuid(), commands)
            .map_err(stored)?;
        Ok((row, true))
    })?;
    if new && let Err(e) = spawn(core, &row, &token) {
        effects::ended(core, id, None, Some(Offset::ZERO));
        return Err(Error::new(
            Code::Failed,
            format!("cannot open a terminal: {e}"),
        ));
    }
    Ok(row)
}

/// Starts the process of `t`, a row its caller stores, with `token` in its
/// environment. The seam for the launcher (design §14 C), which starts an
/// agent as the direct child of its terminal: `t.kind` `agent` or `task`
/// runs `t.argv` directly, `shell` the person's login shell. Fails only when
/// no pseudo-terminal could be opened; a child that cannot be started ends
/// the terminal at once, with the reason as its output.
pub fn spawn(core: &mut Core, t: &Terminal, token: &Secret) -> std::io::Result<()> {
    spawn_with(core, t, token, Vec::new(), t.argv.clone())
}

/// The same with `more` variables beside the fixed list: those an agent's
/// adapter gives its runs ([`crate::agents::Agent::environment`]).
pub fn spawn_with(
    core: &mut Core,
    t: &Terminal,
    token: &Secret,
    more: Vec<(String, std::ffi::OsString)>,
    argv: Vec<String>,
) -> std::io::Result<()> {
    // Keep the gitignored `.align52/` guide and kit stylesheet ready for project tools.
    if t.kind == TerminalKind::Shell
        && let Some(id) = t.project_id
        && !core.boards.runner(id)
    {
        let project = effects::read(core, |tx| tx.project(id))
            .map_err(|e| std::io::Error::other(e.message))?;
        if let Some(p) = project.filter(|p| p.kind == align52_proto::ProjectKind::Folder) {
            let root = Path::new(&p.folder);
            crate::plan::with_lock(root, crate::project_guide::install)
                .map_err(|e| std::io::Error::other(e.message))?;
        }
    }
    let terminals = &mut core.terminals;
    if terminals.closing {
        return Err(std::io::Error::other("Align52 is shutting down"));
    }
    let size = Size(t.cols, t.rows);
    let plan = terminals.plan(t, token, more, size, argv)?;
    let (process, input, reports) = Process::start(plan)?;
    let live = Live {
        private_signin: t.project_id.is_none()
            && t.argv.last().is_some_and(|s| {
                s.ends_with("exec codex login --device-auth")
                    || s.ends_with("exec agy login --no-browser")
            }),
        detector: Default::default(),
        term: Rc::new(RefCell::new(Term::new(size, input))),
        process,
        kills: terminals.kills.clone(),
        project: t.project_id,
        stopping: false,
        exited: None,
        closed: false,
        watch: None,
        shell_after: (t.kind == TerminalKind::Agent).then(|| token.clone()),
        pending_command: None,
    };
    terminals.live.insert(t.id, live);
    crate::serve::slow::spawn("terminal.report", run(core.me.clone(), t.id, reports));
    core.events.notify_one();
    schedule_relaunch(core);
    Ok(())
}

pub(crate) fn run_note(core: &Core, id: TerminalId, note: &str) {
    if let Some(live) = core.terminals.live.get(&id) {
        live.term.borrow_mut().push(note.as_bytes());
    }
}

impl Terminals {
    /// What `t`'s child runs, with `token` and `more` in its environment.
    fn plan(
        &self,
        t: &Terminal,
        token: &Secret,
        more: Vec<(String, std::ffi::OsString)>,
        size: Size,
        argv: Vec<String>,
    ) -> std::io::Result<Plan> {
        let login = login::snapshot()?;
        let shell = t.kind == TerminalKind::Shell;
        // A shell finds the shims first, so that an agent typed there is
        // adopted. Managed runs get the service executable's directory.
        // On macOS it comes first so no protected older install wins the lookup.
        let own = crate::roles::program().ok();
        let own = own.as_deref().and_then(Path::parent);
        let path = match shell {
            true => process::path(self.shims(), None),
            false if cfg!(target_os = "macos") => process::path(own, None),
            false => process::path(None, own),
        };
        let path = if let Some(vars) = login {
            login::path(vars, self.shims(), own)
        } else {
            path
        };
        // On an environment the stand-in openers come first, for a shell and
        // an agent alike, and `BROWSER` names one: tools ask either way.
        let browser = self
            .openers()
            .map(|openers| openers.join(crate::roles::opener::BROWSER));
        let path = match self.openers() {
            Some(openers) => {
                let dirs = std::iter::once(openers.to_owned()).chain(std::env::split_paths(&path));
                std::env::join_paths(dirs).unwrap_or(path)
            }
            None => path,
        };
        let mut env = process::environment(&self.data, token, path);
        if let Some(browser) = &browser {
            env.push(("BROWSER".into(), browser.into()));
        }
        #[cfg(unix)]
        if shell {
            let shell_path = t
                .argv
                .first()
                .filter(|s| !s.is_empty())
                .cloned()
                .unwrap_or_else(process::shell);
            env.push(("SHELL".into(), shell_path.clone().into()));
            if let Some(shims) = self.shims() {
                env.extend(shell_init::env(&self.data, shims, &shell_path));
            }
        }
        #[cfg(windows)]
        {
            env.extend(more);
            env.retain(|(key, _)| {
                !crate::agents::instructions::LEGACY_HOOK_ENV_VARS.contains(&key.as_str())
            });
        }
        #[cfg(unix)]
        let more = {
            env.retain(|(key, _)| {
                !crate::agents::instructions::LEGACY_HOOK_ENV_VARS.contains(&key.as_str())
            });
            let mut child = if let Some(vars) = login {
                env.push(("ALIGN52_LOGIN_READY".into(), "1".into()));
                let wraps_zsh = env.iter().any(|(key, _)| key == "ZDOTDIR");
                let wraps_sh = env.iter().any(|(key, _)| key == "ENV");
                env.retain(|(key, _)| {
                    !matches!(key.as_str(), "ALIGN52_ZDOTDIR" | "ALIGN52_ORIG_ENV")
                });
                let mut child = vars
                    .iter()
                    .filter_map(|(key, value)| {
                        let name = match key.as_str() {
                            "PATH" | "TERM" | "TERM_PROGRAM" | "COLORTERM" => return None,
                            "ZDOTDIR" if wraps_zsh => "ALIGN52_ZDOTDIR",
                            "ENV" if wraps_sh => "ALIGN52_ORIG_ENV",
                            name => name,
                        };
                        Some((name.to_owned(), value.clone()))
                    })
                    .collect::<Vec<_>>();
                child.extend(more);
                // The person's own `BROWSER` names a program of a desktop this terminal does not have.
                if browser.is_some() {
                    child.retain(|(key, _)| key != "BROWSER");
                }
                child
            } else {
                more
            };
            child.retain(|(key, _)| {
                !crate::agents::instructions::LEGACY_HOOK_ENV_VARS.contains(&key.as_str())
            });
            child
        };
        Ok(Plan {
            #[cfg(unix)]
            lifetime: self.lifetime.clone(),
            #[cfg(unix)]
            child_env: more,
            argv: if shell { Vec::new() } else { argv },
            cwd: PathBuf::from(&t.cwd),
            env,
            size,
        })
    }
}

/// What the shell after an agent turns off beside what a shim does
/// ([`crate::roles::shim::RELEASE`]): two modes OpenCode sets, one of which
/// it leaves on, and the cursor's shape.
const MORE: &[u8] = b"\x1b[?2027;2031l\x1b[0 q";

/// An agent's terminal goes on as the person's shell once its agent has
/// ended by itself (design §7), as a terminal does when an agent typed into
/// a shell ends: the agent's leftovers are hung up on, the modes it left on
/// in the clients' terminals are turned off ([`Term::switch`]), and the shell
/// starts in a pseudo-terminal of its own, whose modes are fresh and which
/// holds nothing typed for the agent, so no follow-up can reach it. It runs
/// in the agent's folder, or for a run in a worktree of the core's in the
/// project's own, so it never keeps a worktree from going; its row becomes
/// a shell's, in which an agent typed is adopted with the terminal's token.
/// Not after a stop, before the agent ran, or while the core shuts down:
/// then the terminal ends. False when it did not go on.
fn shell_after(core: &mut Core, id: TerminalId) -> bool {
    let closing = core.terminals.closing;
    let Some(live) = core.terminals.live.get_mut(&id) else {
        return false;
    };
    if live.stopping || closing || live.exited.is_none() {
        return false;
    }
    let Some(token) = live.shell_after.take() else {
        return false;
    };
    let found = effects::read(core, |tx| {
        let Some(t) = tx.terminal(id)? else {
            return Ok(None);
        };
        let project = t.project_id.map(|p| tx.project(p)).transpose()?.flatten();
        Ok(Some((t, project.map(|p| p.folder))))
    });
    let Ok(Some((mut t, folder))) = found else {
        return false;
    };
    // Each side as the system names it: a temporary folder may be reached
    // through a link (`/var` and `/private/var` on a Mac).
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let worktrees = real(&core.terminals.data.join(crate::isolate::FOLDER));
    let cwd = match (real(Path::new(&t.cwd)).starts_with(&worktrees), folder) {
        (true, Some(folder)) => folder,
        (true, None) => process::home().to_string_lossy().into_owned(),
        (false, _) => t.cwd.clone(),
    };
    let shell = process::shell();
    t.title = name(&shell);
    (t.kind, t.argv, t.cwd, t.agent) = (TerminalKind::Shell, vec![shell], cwd, None);
    let live = core.terminals.live.get_mut(&id).expect("looked up above");
    let size = live.term.borrow().size();
    let plan = core
        .terminals
        .plan(&t, &token, Vec::new(), size, t.argv.clone());
    let Ok((process, input, reports)) = plan.and_then(Process::start) else {
        return false;
    };
    let live = core.terminals.live.get_mut(&id).expect("looked up above");
    live.hang_up();
    std::mem::replace(&mut live.process, process).end();
    (live.exited, live.closed, live.watch) = (None, false, None);
    live.term
        .borrow_mut()
        .switch(input, &[crate::roles::shim::RELEASE, MORE].concat());
    let written = effects::write(core, |tx| tx.update_terminal(&t).map_err(stored));
    if written.is_err() {
        stop(core, id);
    }
    crate::serve::slow::spawn("terminal.report", run(core.me.clone(), id, reports));
    core.events.notify_one();
    schedule_relaunch(core);
    true
}

/// Takes in what a terminal's threads report until the terminal ends.
async fn run(core: Weak<RefCell<Core>>, id: TerminalId, mut reports: mpsc::Receiver<Report>) {
    enum Wake {
        Report(Option<Report>),
        Type,
    }
    let mut linger = None;
    let mut type_at = None;
    loop {
        let wake = tokio::select! {
            report = reports.recv() => Wake::Report(report),
            () = serve::fire(&mut linger) => Wake::Report(None),
            () = serve::fire(&mut type_at) => Wake::Type,
        };
        let Some(me) = core.upgrade() else { return };
        let mut core = me.borrow_mut();
        let weak = core.me.clone();
        let Some(live) = core.terminals.live.get_mut(&id) else {
            return;
        };
        if matches!(wake, Wake::Type) {
            type_at = None;
            if !live.stopping
                && live.exited.is_none()
                && let Some(cmd) = live.pending_command.take()
            {
                let typed = format!("{cmd}\r");
                let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let _ = live
                    .term
                    .borrow_mut()
                    .type_text(typed.as_bytes(), cancel, None);
            }
            continue;
        }
        let Wake::Report(report) = wake else {
            unreachable!()
        };
        let exit = match report {
            Some(Report::Output { bytes, from }) => {
                if let Some(project) = live.project
                    && live.exited.is_none()
                {
                    live.detector.output(&bytes, &weak, project);
                }
                live.term.borrow_mut().push(&bytes);
                live.process.drew(bytes.len());
                let mut shown = None;
                if let Some(watch) = &mut live.watch {
                    let before = watch.dialog;
                    watch.draw(&bytes, from);
                    live.process.show(watch.stands());
                    if before != watch.dialog {
                        shown = watch.dialog;
                    }
                    if shown.is_some() && watch.released.is_some() {
                        watch.asked += 1;
                        watch.asks = true;
                    }
                }
                if live.pending_command.is_some() && !live.stopping && live.exited.is_none() {
                    let soon = tokio::time::Instant::now() + TYPE_SETTLE;
                    if type_at.as_ref().is_none_or(|t| t.deadline() > soon) {
                        type_at = Some(Box::pin(tokio::time::sleep_until(soon)));
                    }
                }
                if let Some(prompt) = shown {
                    effects::shown(&mut core, id, prompt);
                }
                look(&mut core, id);
                continue;
            }
            Some(Report::Wrote { how, prompt }) => {
                // What waited for the agent's prompt stands in it: the screen
                // need not be watched any longer.
                if prompt && how != process::Wrote::Overtaken {
                    live.watch = None;
                }
                live.term.borrow_mut().wrote(how);
                continue;
            }
            Some(Report::Unwritable(why)) => {
                live.term.borrow_mut().unwritable(why);
                continue;
            }
            Some(Report::Started(group)) => {
                live.process.started(group);
                if live.stopping {
                    live.hang_up();
                } else if live.pending_command.is_some() && type_at.is_none() {
                    type_at = Some(Box::pin(tokio::time::sleep(TYPE_FALLBACK)));
                }
                schedule_relaunch(&mut core);
                continue;
            }
            Some(Report::Failed(why)) => {
                let says = format!("align52: cannot start this terminal: {why}\r\n");
                live.term.borrow_mut().push(says.as_bytes());
                None
            }
            Some(Report::Exited(code)) => {
                live.detector = Default::default();
                live.pending_command = None;
                type_at = None;
                let project = live.project;
                live.exited = Some(code);
                live.process.exited();
                let closed = live.closed;
                if let Some(project) = project {
                    core.plans.signal(project);
                }
                // The direct child is the session's agent, or the shell an
                // adopted agent ran in: the session ends with it, not with
                // what it left holding the terminal.
                left(&mut core, id, code);
                schedule_relaunch(&mut core);
                if !closed {
                    linger = Some(Box::pin(tokio::time::sleep(LINGER)));
                    continue;
                }
                code
            }
            Some(Report::Closed) => {
                live.closed = true;
                match live.exited {
                    Some(code) => code,
                    None => continue,
                }
            }
            // Lingered long enough, or every thread is gone.
            None => live.exited.flatten(),
        };
        if let Some(project) = core.terminals.live.get(&id).and_then(|l| l.project) {
            core.plans.signal(project);
        }
        if !shell_after(&mut core, id) {
            end(&mut core, id, exit);
        }
        return;
    }
}

/// The terminal has ended: its clients get the rest and an `exit` mark, its
/// history goes to disk, and its row and session learn of it. What it
/// started and left running ends with it, as a stop ends it: it would
/// otherwise run on with no terminal to show it and nothing to stop it.
///
/// The history is written off the core's thread, since the data folder may
/// stall; the row says the terminal exited once it is on disk, so a client
/// that finds it exited reads it from there, and one that attaches before
/// replays it from memory.
fn end(core: &mut Core, id: TerminalId, exit: Option<u32>) {
    core.terminals.resuming.remove(&id);
    let Some(mut live) = core.terminals.live.remove(&id) else {
        return;
    };
    live.stop();
    let mut term = live.term.borrow_mut();
    term.ended(exit);
    let (history, offset) = (term.history(), Offset::new(term.end()));
    drop(term);
    live.process.end();
    core.terminals.saving.insert(id, live.term);
    schedule_relaunch(core);
    let path = core
        .terminals
        .history_to_write(id)
        .filter(|_| !live.private_signin);
    // A history that cannot be written is lost; the terminal still ends.
    let write = move || {
        let Some(path) = path else { return };
        if let Err(e) = ring::write(&path, &history) {
            crate::serve::say(format_args!(
                "align52: cannot save scrollback to {}: {e}",
                path.display()
            ));
        }
    };
    crate::calls::aside(core, write, move |core, _| {
        core.terminals.saving.remove(&id);
        effects::ended(core, id, exit, offset);
        left(core, id, exit);
        core.events.notify_one();
    });
}

/// The session running in a terminal whose child has exited ends. Not while
/// the core shuts down: the core ended it, not its agent, and the next
/// start finds the session interrupted (design §3).
fn left(core: &mut Core, id: TerminalId, exit: Option<u32>) {
    if !core.terminals.closing {
        effects::exited(core, id, exit);
    }
}

/// Reads a running terminal's output for what its agent waits on before it
/// is ready (design §7), until it is.
pub fn watch(
    core: &mut Core,
    id: TerminalId,
    session: SessionId,
    agent: &'static dyn crate::agents::Agent,
    argument: bool,
) {
    if let Some(live) = core.terminals.live.get_mut(&id) {
        live.watch = Some(startup::Startup::new(
            session,
            agent,
            live.term.borrow().size(),
            argument,
        ));
    }
}

/// Whether text may go into the prompt of a terminal's agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Prompt {
    /// The agent is past its start: nothing of its screen is read.
    Unwatched,
    /// It stands on the screen, and nothing the agent has written covers it.
    Stands(startup::Sure),
    /// The agent is not ready, asks something, or has written more than its
    /// screen shows yet.
    Covered,
}

impl Live {
    fn prompt(&self) -> Prompt {
        let Some(watch) = &self.watch else {
            return Prompt::Unwatched;
        };
        (watch.sure(&self.process)).map_or(Prompt::Covered, Prompt::Stands)
    }
}

/// The prompt of an agent whose report that it is ready was let through.
/// Where it is covered, [`shims.changed`](crate::shim::Shims) tells when to
/// ask again.
pub(crate) fn prompt(core: &mut Core, id: TerminalId) -> Prompt {
    let Some(live) = core.terminals.live.get(&id) else {
        return Prompt::Unwatched;
    };
    if live.watch.as_ref().is_some_and(|w| w.released.is_none()) {
        return Prompt::Covered;
    }
    let prompt = live.prompt();
    if prompt == Prompt::Covered {
        look_again(core, id);
    }
    prompt
}

/// Holds back an agent's report that it is ready unless its prompt stands on
/// a screen that shows everything the agent had written when it came: what is
/// still on its way through the terminal may be a question.
pub(crate) fn defer_ready(core: &mut Core, report: &state::Report) -> bool {
    let id = report.terminal;
    let Some(live) = core.terminals.live.get_mut(&id) else {
        return false;
    };
    let Some(watch) = live.watch.as_mut().filter(|w| w.session == report.session) else {
        return false;
    };
    watch.reported();
    if matches!(live.prompt(), Prompt::Stands(_)) {
        return false;
    }
    if let Some(watch) = &mut live.watch {
        watch.ready = Some(report.clone());
    }
    look_again(core, id);
    true
}

/// An agent's report that it is ready was let through. While something waits
/// to be typed, or once it did, the screen is watched on until that is
/// written: the agent may still open a question over its prompt.
pub(crate) fn released(core: &mut Core, report: &state::Report, waits: bool) {
    let Some(live) = core.terminals.live.get_mut(&report.terminal) else {
        return;
    };
    match &mut live.watch {
        Some(watch) if waits || watch.released.is_some() => watch.released = Some(report.clone()),
        watch => *watch = None,
    }
}

/// Judges the screen of an agent that starts: lets a report through that was
/// held back, and tells what waits for the prompt that it stands.
fn look(core: &mut Core, id: TerminalId) {
    let Some(live) = core.terminals.live.get_mut(&id) else {
        return;
    };
    let waits = |w: &startup::Startup| w.ready.is_some() || w.released.is_some();
    if !live.watch.as_ref().is_some_and(waits) {
        return;
    }
    if live.prompt() == Prompt::Covered {
        return look_again(core, id);
    }
    let Some(watch) = &mut live.watch else { return };
    let ready = watch.ready.take().or_else(|| {
        // A dialog that came up after the report closes as one before it does.
        let again = std::mem::take(&mut watch.asks).then(|| watch.released.clone());
        again.flatten().map(|report| state::Report {
            id: format!("{} after {}", report.id, watch.asked),
            ..report
        })
    });
    if let Some(report) = ready {
        let _ = effects::startup_ready(core, report);
    }
    core.shims.changed.send_replace(());
}

/// [`look`]s once more shortly, where the prompt is on the screen and only
/// not everything is seen yet. More output has it judged at once; this is for
/// what no output ends: the rest a screen needs on Windows, a frame left open.
fn look_again(core: &mut Core, id: TerminalId) {
    const SOON: Duration = Duration::from_millis(25);
    let live = core.terminals.live.get_mut(&id);
    let Some(watch) = live.and_then(|l| l.watch.as_mut()) else {
        return;
    };
    if !watch.hook_can_release || std::mem::replace(&mut watch.looking, true) {
        return;
    }
    let me = core.me.clone();
    crate::serve::slow::spawn("terminal.ready", async move {
        tokio::time::sleep(SOON).await;
        let Some(core) = me.upgrade() else { return };
        let mut core = core.borrow_mut();
        if let Some(live) = core.terminals.live.get_mut(&id)
            && let Some(watch) = &mut live.watch
        {
            watch.looking = false;
            look(&mut core, id);
        }
    });
}

pub fn unwatch(core: &mut Core, id: TerminalId) {
    if let Some(live) = core.terminals.live.get_mut(&id) {
        live.watch = None;
    }
}

/// Where a terminal's direct child finds `program`: on the PATH every
/// terminal but a shell gets, before the shims.
pub fn find(program: &str) -> Option<PathBuf> {
    crate::roles::shim::find(program, &search_path()?, |_, _| true)
}

/// The PATH [`find`] looks on.
pub(crate) fn search_path() -> Option<std::ffi::OsString> {
    Some(match login::snapshot().ok()? {
        Some(vars) => login::path(vars, None, None),
        None => process::path(None, None),
    })
}

/// A command of `program` as a terminal finds it, on the PATH it was found on, since what it starts
/// in turn is looked for by name as well: Docker's helpers, the filters of a Git repository. An app
/// opened from the Dock has the system's short PATH, which holds neither.
pub(crate) fn command(program: &str) -> std::process::Command {
    let Some(path) = search_path() else {
        return std::process::Command::new(program);
    };
    let found = crate::roles::shim::find(program, &path, |_, _| true);
    let mut cmd = std::process::Command::new(found.unwrap_or_else(|| program.into()));
    cmd.env("PATH", path);
    cmd
}

/// [`command`] for a program that stays the one of this process's own PATH, while what it starts by
/// name is found as in a terminal: the system's SSH client reads the person's configuration, which
/// another build of it may refuse, and that configuration may name a helper (a `ProxyCommand`).
pub fn own_command(program: &str) -> std::process::Command {
    let own = std::env::var_os("PATH")
        .and_then(|path| crate::roles::shim::find(program, &path, |_, _| true));
    let (Some(own), Some(path)) = (own, search_path()) else {
        return std::process::Command::new(program);
    };
    let mut cmd = std::process::Command::new(own);
    cmd.env("PATH", path);
    cmd
}

/// The person's home folder, where a terminal with no project starts.
pub fn home() -> PathBuf {
    process::home()
}

/// The environment of a check of an agent's own program: a terminal's,
/// without how to reach the core.
pub fn environment_of_checks() -> Vec<(String, std::ffi::OsString)> {
    if let Ok(Some(vars)) = login::snapshot() {
        let mut env = vars.clone();
        let path = login::path(vars, None, None);
        if let Some((_, value)) = env.iter_mut().find(|(k, _)| k == "PATH") {
            *value = path;
        } else {
            env.push(("PATH".into(), path));
        }
        return env;
    }
    process::fixed(process::path(None, None))
}

/// Whether process `pid`'s group has the terminal's foreground, which its
/// own child (the shell) does not: then what is typed goes to that group's
/// program, not the shell. Never on Windows, which has no foreground group.
pub fn foreground_is(core: &Core, id: TerminalId, pid: Option<u32>) -> bool {
    let live = core.terminals.live.get(&id);
    let Some((fg, own)) = live.and_then(|live| live.process.foreground()) else {
        return false;
    };
    #[cfg(unix)]
    let group = pid.and_then(crate::sys::group_of);
    #[cfg(windows)]
    let group: Option<u32> = pid.and(None);
    fg != own && group == Some(fg)
}

/// Types `text` into a terminal as a bracketed paste and Enter, as the
/// launcher types a follow-up (design §7), and says once the input thread
/// has written it, or why it did not. `None`, with nothing typed, when its
/// child has exited or is being stopped; `Some(Err)` when the terminal
/// takes no input. `prompt`: it is for one that stands on the screen
/// ([`Prompt::Stands`]), and is written only while that still does.
pub fn paste(
    core: &mut Core,
    id: TerminalId,
    text: &str,
    bracketed: bool,
    prompt: Option<startup::Sure>,
) -> Option<Result<Typing, String>> {
    const PASTE: (&str, &str) = ("\x1b[200~", "\x1b[201~");
    let live = core.terminals.live.get(&id)?;
    if live.exited.is_some() || live.stopping {
        return None;
    }
    let text = pasteable(text);
    let typed = if bracketed {
        [PASTE.0, &text, PASTE.1, "\r"].concat()
    } else {
        text + "\r"
    };
    if prompt.is_some() {
        live.process.show(true);
    }
    let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let done = live
        .term
        .borrow_mut()
        .type_text(typed.as_bytes(), cancel.clone(), prompt);
    Some(done.map(|done| Typing { done, cancel }))
}

/// What the core typed, until the input thread has written it or could not.
pub struct Typing {
    pub done: tokio::sync::oneshot::Receiver<ring::Typed>,
    /// Gives up on what is still to be written: the input thread writes no
    /// more of it than the piece it is writing, and then says so.
    pub cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// The text a paste may carry: no control character but its own line
/// breaks and tabs. Without ESC the text cannot end the paste early or
/// start any other sequence, whatever it holds, and without the others the
/// terminal's line discipline acts on none of it (interrupt, suspend, end
/// of input, erase). A line break is part of the text a raw agent reads
/// inside a paste; a carriage return, alone or before a line feed, is one.
pub(crate) fn pasteable(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    text.chars()
        .filter(|&c| c == '\n' || c == '\t' || !c.is_control())
        .collect()
}

fn attach(
    cx: &mut Cx,
    t: &Terminal,
    size: Size,
    from: Option<Offset>,
    credit: u32,
) -> Result<Opened, Error> {
    let terminals = &cx.core.terminals;
    let live = terminals.live.get(&t.id).map(|live| live.term.clone());
    let saving = terminals.saving.get(&t.id).cloned();
    let feed = match live.clone().or(saving) {
        Some(term) => Feed::Live(term),
        None => {
            let path = terminals.history(t.id);
            let saved = Saved::open(&path, t).map_err(|e| {
                Error::diagnostic("Align52 could not read the terminal scrollback. Check the history file and reopen the terminal.", format!("{}: {e}", path.display()))
            })?;
            Feed::Saved(saved)
        }
    };
    // Input only while there is a process to take it, and from no more
    // clients at once than bound what it holds for that process.
    let grant = match live.as_ref().map(|term| term.borrow_mut().grantable()) {
        None => 0,
        Some(Some(grant)) => grant,
        Some(None) => {
            let why = format!("this terminal is open in {MAX_TERMINAL_CLIENTS} places already");
            return Err(Error::new(Code::Conflict, why));
        }
    };
    resized(cx.core, t.id, size)?;
    let (start, end) = feed.bounds();
    let (pos, gap) = match from.map(Offset::get) {
        Some(from) if (start..=end).contains(&from) => (from, false),
        Some(_) => (start, true),
        None => (start, false),
    };
    let opened = stream::open(cx.link, credit, grant, |handle| {
        if let Some(term) = &live {
            term.borrow_mut().attach(handle.clone(), grant);
        }
        Box::new(Attachment::new(feed, handle, pos, gap))
    })?;
    Ok(Opened {
        from: Offset::new(pos),
        ..opened
    })
}

/// `terminal.resize`.
pub fn resize(cx: &mut Cx, args: ResizeTerminal) -> Result<(), Error> {
    let size = size(args.cols, args.rows)?;
    known(cx.core, args.id)?;
    resized(cx.core, args.id, size)
}

/// The last caller's size: a mark at the offset where it changed, the
/// process told, and the row written. A terminal that is not running keeps
/// the size it ended with.
fn resized(core: &mut Core, id: TerminalId, size: Size) -> Result<(), Error> {
    let Some(live) = core.terminals.live.get_mut(&id) else {
        return Ok(());
    };
    let mut term = live.term.borrow_mut();
    if !term.resize(size) {
        return Ok(());
    }
    let offset = Offset::new(term.end());
    drop(term);
    // After the mark: what the child draws for the new size comes after it.
    live.process.resize(size);
    if let Some(watch) = &mut live.watch {
        watch.screen.screen_mut().set_size(size.1, size.0);
    }
    effects::write(core, |tx| {
        if let Some(mut t) = tx.terminal(id).map_err(stored)? {
            (t.cols, t.rows) = (size.0, size.1);
            t.offset = offset.unwrap_or(t.offset);
            tx.update_terminal(&t).map_err(stored)?;
        }
        Ok(())
    })?;
    schedule_relaunch_delayed(core);
    Ok(())
}

/// `terminal.stop`: one that is not running has nothing to stop.
pub fn stop_call(cx: &mut Cx, args: Ref<TerminalId>) -> Result<(), Error> {
    known(cx.core, args.id)?;
    stop(cx.core, args.id);
    Ok(())
}

/// `terminal.runs`: what runs in a terminal, so that closing one with
/// nothing running in it asks nothing. The live session of an agent in it
/// runs, idle or not; a child other than a shell runs while it has not
/// exited; a shell runs what the system says runs beside it. Nothing is
/// watched for this: the processes are listed when asked.
pub fn runs_call(cx: &mut Cx, args: Ref<TerminalId>) -> Result<Runs, Error> {
    let (t, session) = effects::read(cx.core, |tx| {
        Ok((tx.terminal(args.id)?, tx.terminal_session(args.id)?))
    })?;
    let t = t.ok_or_else(|| gone(args.id))?;
    let says = |state, what| Runs {
        state,
        what,
        session: None,
    };
    let live = cx.core.terminals.live.get(&t.id);
    let Some(live) = live.filter(|live| live.exited.is_none() && !live.stopping) else {
        return Ok(says(RunState::Ended, Vec::new()));
    };
    if let Some(s) = session {
        let name =
            crate::agents::find(&s.agent).map_or_else(|| s.agent.clone(), |a| a.name().into());
        return Ok(Runs {
            state: RunState::Running,
            what: vec![name],
            session: Some(s.id),
        });
    }
    if t.kind != TerminalKind::Shell {
        return Ok(says(RunState::Running, vec![t.title]));
    }
    Ok(match live.process.others() {
        None => says(RunState::Unknown, Vec::new()),
        Some(others) if others.is_empty() => says(RunState::Idle, others),
        Some(others) => says(RunState::Running, others),
    })
}

/// Ends a terminal's process tree: hang-up to its process group and its
/// foreground group, the kill [`KILL`] later. Its row becomes `exited` when
/// the exit arrives. True when it was not running. The seam for the
/// launcher's kill (design §14 C).
pub fn stop(core: &mut Core, id: TerminalId) -> bool {
    match core.terminals.live.get_mut(&id) {
        Some(live) => {
            live.stop();
            schedule_relaunch(core);
            false
        }
        None => true,
    }
}

/// Asks every live terminal to stop, as retiring does, without waiting for them to end (`remote.remove`). From now
/// on nothing new starts and nothing more is written to the data folder: a terminal that ends during or after the
/// removal would otherwise write its history there and make the folder again.
pub(crate) fn stop_all(core: &mut Core) {
    core.terminals.removing();
    for live in core.terminals.live.values_mut() {
        live.stop();
    }
}

impl Terminals {
    pub(crate) fn removing(&mut self) {
        self.closing = true;
        self.removed = true;
    }
}

/// `project.close`.
pub fn close_project(cx: &mut Cx, args: CloseProject) -> Result<(), Error> {
    effects::write(cx.core, |tx| {
        let p = tx.project(args.id).map_err(stored)?;
        let mut p = p.ok_or_else(|| Error::new(Code::Gone, "no such folder"))?;
        if p.open {
            p.open = false;
            tx.update_project(&p).map_err(stored)?;
        }
        Ok(())
    })?;
    cx.core.plans.close(args.id);
    if args.stop {
        for live in cx.core.terminals.live.values_mut() {
            if live.project == Some(args.id) {
                live.stop();
            }
        }
    }
    schedule_relaunch(cx.core);
    Ok(())
}

/// A terminal's record was deleted: its history goes with it.
pub fn forget(core: &Core, id: TerminalId) {
    let _ = std::fs::remove_file(core.terminals.history(id));
}

/// Whether a published session change may alter the relaunch manifest on disk.
pub(crate) fn session_may_affect_relaunch(
    core: &Core,
    rows: &align52_proto::Rows<align52_proto::Session, SessionId>,
) -> bool {
    if !rows.del.is_empty() {
        return true;
    }
    let Some(saved) = core.terminals.relaunch_saved.as_deref() else {
        return true;
    };
    rows.put.iter().any(|s| {
        let Some(tid) = s.terminal_id else {
            return false;
        };
        if !core.terminals.live.contains_key(&tid) {
            return false;
        }
        let existing = saved.iter().find(|r| r.id == tid);
        if s.state == SessionState::Ended {
            return match existing {
                Some(r) => r.session.as_ref().is_some_and(|rs| rs.id == s.id),
                None => true,
            };
        }
        let resumable = crate::agents::find(&s.agent).is_some_and(|a| a.caps().resume);
        let handle = resumable
            .then_some(s.resume.as_deref())
            .flatten()
            .filter(|h| relaunch::valid_handle(h));
        match handle {
            Some(handle) => {
                let model = s.model.as_deref().filter(|m| relaunch::valid_model(m));
                let matches_saved = existing.is_some_and(|r| {
                    let cwd_ok = s.cwd.is_empty() || r.folder == s.cwd;
                    cwd_ok
                        && r.session.as_ref().is_some_and(|rs| {
                            rs.id == s.id
                                && rs.agent == s.agent
                                && rs.resume == handle
                                && rs.model.as_deref() == model
                        })
                });
                !matches_saved
            }
            None => existing.is_some(),
        }
    })
}

/// Schedules a coalesced flush of `<data>/relaunch.json` for a structural
/// change (terminal open/stop/exit/end, session adopt/end/resume change).
pub(crate) fn schedule_relaunch(core: &mut Core) {
    if core.terminals.closing || core.terminals.relaunching {
        return;
    }
    core.terminals.relaunch_dirty = true;
    if matches!(
        core.terminals.relaunch_task,
        Some(RelaunchTask::Immediate(_))
    ) {
        return;
    }
    if let Some(RelaunchTask::Delayed(handle)) = core.terminals.relaunch_task.take() {
        handle.abort();
    }
    let weak = core.me.clone();
    let handle = crate::serve::slow::spawn("terminal.relaunch", async move {
        let Some(me) = weak.upgrade() else { return };
        let mut core = me.borrow_mut();
        core.terminals.relaunch_task = None;
        core.terminals.relaunch_dirty = false;
        write_relaunch(&mut core, false);
    })
    .abort_handle();
    core.terminals.relaunch_task = Some(RelaunchTask::Immediate(handle));
}

/// Schedules a debounced flush of `<data>/relaunch.json` for resize bursts.
fn schedule_relaunch_delayed(core: &mut Core) {
    if core.terminals.closing || core.terminals.relaunching {
        return;
    }
    if matches!(
        core.terminals.relaunch_task,
        Some(RelaunchTask::Immediate(_))
    ) {
        return;
    }
    if let Some(RelaunchTask::Delayed(handle)) = core.terminals.relaunch_task.take() {
        handle.abort();
    }
    let weak = core.me.clone();
    let handle = crate::serve::slow::spawn("terminal.relaunch", async move {
        tokio::time::sleep(RELAUNCH_RESIZE_COALESCE).await;
        let Some(me) = weak.upgrade() else { return };
        let mut core = me.borrow_mut();
        core.terminals.relaunch_task = None;
        core.terminals.relaunch_dirty = false;
        write_relaunch(&mut core, false);
    })
    .abort_handle();
    core.terminals.relaunch_task = Some(RelaunchTask::Delayed(handle));
}

/// Flushes any pending structural relaunch manifest update before replies or
/// change notifications leave the core, so a client observing the new state
/// never races ahead of disk persistence.
pub(crate) fn flush_relaunch_if_dirty(core: &mut Core) {
    if !core.terminals.relaunch_dirty {
        return;
    }
    core.terminals.relaunch_dirty = false;
    if let Some(task) = core.terminals.relaunch_task.take() {
        match task {
            RelaunchTask::Immediate(h) | RelaunchTask::Delayed(h) => h.abort(),
        }
    }
    write_relaunch(core, false);
}

fn snapshot_relaunch(core: &mut Core) -> Vec<Remembered> {
    let mut ids: Vec<TerminalId> = core
        .terminals
        .live
        .iter()
        .filter(|(id, live)| {
            live.exited.is_none() && !live.stopping && !core.terminals.resuming.contains_key(id)
        })
        .map(|(&id, _)| id)
        .collect();
    ids.sort_unstable();
    let mut remembered = Vec::new();
    for id in ids {
        let live_cwd = core
            .terminals
            .live
            .get(&id)
            .and_then(|live| live.process.session())
            .and_then(crate::sys::process_cwd)
            .map(|p| folder(p).to_string_lossy().into_owned());
        let Ok((Some(t), session, project_open)) = effects::read(core, |tx| {
            let Some(t) = tx.terminal(id)? else {
                return Ok((None, None, true));
            };
            let open = match t.project_id {
                Some(pid) => tx.project(pid)?.is_some_and(|p| p.open),
                None => true,
            };
            Ok((Some(t), tx.terminal_session(id)?, open))
        }) else {
            continue;
        };
        if !project_open {
            continue;
        }
        let shell = match (t.kind, t.argv.first()) {
            (TerminalKind::Shell, Some(program)) if !program.is_empty() => program.clone(),
            _ => process::shell(),
        };
        match session {
            Some(s) => {
                let Some(agent) = crate::agents::find(&s.agent) else {
                    continue;
                };
                if !agent.caps().resume {
                    continue;
                }
                let Some(handle) = s.resume.filter(|h| relaunch::valid_handle(h)) else {
                    continue;
                };
                let folder = if !s.cwd.is_empty() {
                    s.cwd
                } else {
                    live_cwd.unwrap_or(t.cwd)
                };
                let model = s.model.filter(|m| relaunch::valid_model(m));
                remembered.push(Remembered {
                    id,
                    project_id: t.project_id,
                    folder,
                    shell,
                    title: t.title,
                    cols: t.cols,
                    rows: t.rows,
                    session: Some(RememberedSession {
                        id: s.id,
                        agent: s.agent,
                        resume: handle,
                        model,
                    }),
                });
            }
            None if t.kind == TerminalKind::Shell => {
                let folder = live_cwd.unwrap_or(t.cwd);
                remembered.push(Remembered {
                    id,
                    project_id: t.project_id,
                    folder,
                    shell,
                    title: t.title,
                    cols: t.cols,
                    rows: t.rows,
                    session: None,
                });
            }
            None => {}
        }
    }
    remembered
}

fn write_relaunch(core: &mut Core, force: bool) {
    if core.terminals.relaunching || core.terminals.removed || (!force && core.terminals.closing) {
        return;
    }
    let remembered = snapshot_relaunch(core);
    if !force && core.terminals.relaunch_saved.as_ref() == Some(&remembered) {
        return;
    }
    let manifest = Manifest {
        boot: core.store.boot(),
        at: crate::effects::wall(),
        attempted: None,
        terminals: remembered.clone(),
    };
    relaunch::save(&core.terminals.data, &manifest);
    core.terminals.relaunch_saved = Some(remembered);
}

/// Refreshes the relaunch manifest on disk one final time (capturing each
/// live shell's current folder) and freezes further updates before [`shutdown`]
/// stops the live terminals.
pub fn remember_for_relaunch(core: &mut Core) {
    core.terminals.closing = true;
    core.terminals.relaunch_dirty = false;
    if let Some(task) = core.terminals.relaunch_task.take() {
        match task {
            RelaunchTask::Immediate(h) | RelaunchTask::Delayed(h) => h.abort(),
        }
    }
    write_relaunch(core, true);
}

/// Reopens the terminals remembered by the previous boot, restoring each
/// terminal's id and saved scrollback, starting its shell in its folder, and
/// typing the agent's resume command when it carried a resumable session.
///
/// Marks the manifest on disk as attempted before reopening anything and
/// clears it once relaunching finishes, so a core that dies mid-relaunch
/// never relaunches the same list again on the next boot.
pub fn relaunch(core: &mut Core) {
    let entries = relaunch::begin(&core.terminals.data, core.store.boot());
    if entries.is_empty() {
        return;
    }
    core.terminals.relaunching = true;
    for entry in entries {
        reopen_one(core, entry);
    }
    #[cfg(feature = "fixtures")]
    relaunch_gate();
    relaunch::clear(&core.terminals.data);
    core.terminals.relaunching = false;
    core.terminals.relaunch_saved = Some(Vec::new());
}

/// In a build with the test fixtures, pauses inside [`relaunch`] (after
/// marking the attempt and reopening terminals, before clearing the manifest)
/// while a test holds `ALIGN52_FIXTURE_RELAUNCH_GATE` locked.
#[cfg(feature = "fixtures")]
fn relaunch_gate() {
    if let Some(gate) = std::env::var_os("ALIGN52_FIXTURE_RELAUNCH_GATE").map(PathBuf::from) {
        let _ = std::fs::write(gate.with_extension("ready"), []);
        if let Ok(file) = std::fs::File::open(gate) {
            let _ = file.lock();
        }
    }
}

fn reopen_one(core: &mut Core, entry: Remembered) {
    let loaded = effects::read(core, |tx| {
        let Some(t) = tx.terminal(entry.id)? else {
            return Ok(None);
        };
        let project = match entry.project_id {
            Some(pid) => match tx.project(pid)? {
                Some(p) if p.open => Some(p),
                _ => return Ok(None),
            },
            None => None,
        };
        let session = match &entry.session {
            Some(rs) => {
                let Some(s) = tx.session(rs.id)? else {
                    return Ok(None);
                };
                if s.state != SessionState::Ended
                    || !s.lost
                    || s.terminal_id != Some(entry.id)
                    || s.agent != rs.agent
                {
                    return Ok(None);
                }
                Some(s)
            }
            None => None,
        };
        Ok(Some((t, project, session)))
    });
    let Ok(Some((mut t, project, session))) = loaded else {
        return;
    };
    let shell = usable_shell(&entry.shell);
    let pending_command = match (&entry.session, session) {
        (Some(rs), Some(_)) => {
            let Some(agent) = crate::agents::live(&rs.agent) else {
                return;
            };
            let Some(argv) = agent.resume_argv(&rs.resume, rs.model.as_deref()) else {
                return;
            };
            let Some(cmd) = relaunch::shell_command(&argv, &shell) else {
                return;
            };
            Some((
                cmd,
                PendingResume {
                    session: rs.id,
                    agent: rs.agent.clone(),
                },
            ))
        }
        (None, None) => None,
        _ => return,
    };
    let cwd = if Path::new(&entry.folder).is_dir() {
        entry.folder
    } else if let Some(p) = project.as_ref().filter(|p| Path::new(&p.folder).is_dir()) {
        p.folder.clone()
    } else {
        process::home().to_string_lossy().into_owned()
    };
    if let Some(p) = project.as_ref() {
        let _ = prepare_project_folder(core, p);
    }
    let cols = entry.cols.clamp(1, MAX_TERMINAL_SIZE);
    let rows = entry.rows.clamp(1, MAX_TERMINAL_SIZE);
    t.project_id = entry.project_id;
    t.kind = TerminalKind::Shell;
    t.agent = None;
    t.title = entry.title;
    t.cwd = cwd;
    t.argv = vec![shell];
    t.cols = cols;
    t.rows = rows;
    t.state = TerminalState::Running;
    t.exit = None;

    if let Err(e) = start_shell_with_resume(core, t, true, pending_command) {
        crate::serve::say(format_args!(
            "align52: cannot reopen terminal {}: {}",
            entry.id.uuid(),
            e.message
        ));
    }
}

/// `session.resume`: opens a shell terminal for an ended session (reopening its
/// exited terminal with saved scrollback when free, else minting a new terminal)
/// and types the agent's prompt-free resume command so the shim adopts it as the
/// same session record.
pub fn resume_session(cx: &mut Cx, args: Ref<SessionId>) -> Result<TerminalId, Error> {
    if cx.core.terminals.closing {
        return Err(Error::new(Code::Failed, "Align52 is shutting down."));
    }
    if cx
        .core
        .terminals
        .resuming
        .values()
        .any(|pending| pending.session == args.id)
    {
        return Err(Error::new(
            Code::Conflict,
            "This session is already resuming.",
        ));
    }
    let (session, project, old_terminal, old_occupied) = effects::read(cx.core, |tx| {
        let Some(session) = tx.session(args.id)? else {
            return Ok((None, None, None, false));
        };
        let project = tx.project(session.project_id)?;
        let (old_terminal, old_occupied) = match session.terminal_id {
            Some(tid) => (tx.terminal(tid)?, tx.terminal_session(tid)?.is_some()),
            None => (None, false),
        };
        Ok((Some(session), project, old_terminal, old_occupied))
    })?;
    let session =
        session.ok_or_else(|| Error::new(Code::Gone, format!("no session {}", args.id.uuid())))?;
    if session.state != SessionState::Ended {
        return Err(Error::new(
            Code::Conflict,
            "This session is already running.",
        ));
    }
    let project =
        project.ok_or_else(|| Error::new(Code::Gone, "The session’s project no longer exists."))?;
    if !project.open {
        return Err(Error::new(
            Code::Conflict,
            "The session’s project is closed.",
        ));
    }
    let Some(agent) = crate::agents::live(&session.agent) else {
        let why = crate::agents::removed(&session.agent)
            .unwrap_or_else(|| format!("Align52 has no agent {}.", session.agent));
        return Err(Error::new(Code::Failed, why));
    };
    if !agent.caps().resume {
        return Err(Error::new(
            Code::Failed,
            format!("{} cannot resume sessions.", agent.name()),
        ));
    }
    if !agent.supported() {
        return Err(Error::new(
            Code::Failed,
            format!("{} does not run on this system yet.", agent.name()),
        ));
    }
    let installed = match cx.core.detected(&session.agent) {
        Some(health) => health.installed,
        None => crate::agents::started(agent).is_ok(),
    };
    if !installed {
        return Err(Error::new(
            Code::Failed,
            format!("{} is not installed on this computer.", agent.name()),
        ));
    }
    let Some(handle) = session
        .resume
        .as_deref()
        .map(str::trim)
        .filter(|h| relaunch::valid_handle(h))
    else {
        return Err(Error::new(
            Code::Failed,
            "This session has no resume handle.",
        ));
    };
    let reusable = old_terminal.filter(|t| {
        t.state != TerminalState::Running
            && !cx.core.terminals.running(t.id)
            && !cx.core.terminals.resuming.contains_key(&t.id)
            && !old_occupied
            && (t.project_id == Some(project.id)
                || (t.project_id.is_none() && project.kind == align52_proto::ProjectKind::Scratch))
    });
    let shell = match reusable
        .as_ref()
        .filter(|t| t.kind == TerminalKind::Shell)
        .and_then(|t| t.argv.first())
    {
        Some(program) if !program.is_empty() => usable_shell(program),
        _ => process::shell(),
    };
    let model = session
        .model
        .as_deref()
        .filter(|m| relaunch::valid_model(m));
    let Some(argv) = agent.resume_argv(handle, model) else {
        return Err(Error::new(
            Code::Failed,
            format!("{} cannot resume this session.", agent.name()),
        ));
    };
    let Some(cmd) = relaunch::shell_command(&argv, &shell) else {
        return Err(Error::new(
            Code::Invalid,
            "This session’s resume command is invalid.",
        ));
    };
    let cwd = if !session.cwd.is_empty() && Path::new(&session.cwd).is_dir() {
        session.cwd.clone()
    } else if !project.folder.is_empty() && Path::new(&project.folder).is_dir() {
        project.folder.clone()
    } else if project.kind == align52_proto::ProjectKind::Scratch {
        process::home().to_string_lossy().into_owned()
    } else {
        return Err(Error::new(
            Code::Failed,
            "The session’s folder no longer exists.",
        ));
    };
    if effects::read(cx.core, |tx| state::settling_cwd(tx, &cwd))? {
        return Err(Error::new(
            Code::Conflict,
            "This session’s working copy is being settled.",
        ));
    }
    let _ = prepare_project_folder(cx.core, &project);
    let (reopen, t) = match reusable {
        Some(mut t) => {
            t.kind = TerminalKind::Shell;
            t.agent = Some(session.agent.clone());
            if t.title.is_empty() {
                t.title = session
                    .name
                    .clone()
                    .unwrap_or_else(|| agent.name().to_owned());
            }
            t.cwd = cwd;
            t.argv = vec![shell];
            t.cols = t.cols.clamp(1, MAX_TERMINAL_SIZE);
            t.rows = t.rows.clamp(1, MAX_TERMINAL_SIZE);
            t.state = TerminalState::Running;
            t.exit = None;
            (true, t)
        }
        None => {
            let id = state::fresh(cx.core.seams.now()).map_err(stored)?;
            let t = Terminal {
                id,
                rev: Rev::ZERO,
                project_id: Some(project.id),
                kind: TerminalKind::Shell,
                agent: Some(session.agent.clone()),
                title: session
                    .name
                    .clone()
                    .unwrap_or_else(|| agent.name().to_owned()),
                cwd,
                argv: vec![shell],
                cols: 80,
                rows: 24,
                state: TerminalState::Running,
                exit: None,
                offset: Offset::ZERO,
            };
            (false, t)
        }
    };
    let pending = PendingResume {
        session: session.id,
        agent: session.agent,
    };
    start_shell_with_resume(cx.core, t, reopen, Some((cmd, pending)))
}

fn prepare_project_folder(
    core: &mut Core,
    project: &align52_proto::Project,
) -> std::io::Result<()> {
    if core.boards.runner(project.id) || project.kind != align52_proto::ProjectKind::Folder {
        return Ok(());
    }
    let root = Path::new(&project.folder);
    crate::plan::with_lock(root, crate::project_guide::install)
        .map_err(|e| std::io::Error::other(e.message))
}

fn start_shell_with_resume(
    core: &mut Core,
    mut t: Terminal,
    reopen: bool,
    pending_command: Option<(String, PendingResume)>,
) -> Result<TerminalId, Error> {
    let size = Size(t.cols, t.rows);
    let token = Secret::mint();
    let plan = core
        .terminals
        .plan(&t, &token, Vec::new(), size, t.argv.clone());
    let (process, input, reports) = plan
        .and_then(Process::start)
        .map_err(|e| Error::new(Code::Failed, format!("cannot open a terminal: {e}")))?;
    let term = if reopen {
        let history = core.terminals.history(t.id);
        let reset = [crate::roles::shim::RELEASE, MORE].concat();
        let term = Term::from_saved(&history, size, input, t.offset, &reset);
        t.offset = Offset::new(term.end()).unwrap_or(t.offset);
        term
    } else {
        Term::new(size, input)
    };
    let hash = crate::handshake::hash(&token);
    let record = effects::write(core, |tx| {
        if !reopen
            && crate::secrets::remote()
            && let Some((_, pending)) = &pending_command
            && let Some(previous) = tx
                .session(pending.session)
                .map_err(stored)?
                .and_then(|s| s.terminal_id)
        {
            tx.copy_launch_command("terminal", previous.uuid(), t.id.uuid(), &pending.agent)
                .map_err(stored)?;
        }
        if reopen {
            tx.reopen_terminal(&t, &hash).map_err(stored)
        } else {
            tx.insert_terminal(&t, Some(&hash)).map_err(stored)
        }
    });
    if let Err(e) = record {
        process.end();
        return Err(e);
    }
    let (cmd, pending) = match pending_command {
        Some((cmd, pending)) => (Some(cmd), Some(pending)),
        None => (None, None),
    };
    if let Some(pending) = pending {
        core.terminals.resuming.insert(t.id, pending);
    }
    let live = Live {
        private_signin: false,
        detector: Default::default(),
        term: Rc::new(RefCell::new(term)),
        process,
        kills: core.terminals.kills.clone(),
        project: t.project_id,
        stopping: false,
        exited: None,
        closed: false,
        watch: None,
        shell_after: None,
        pending_command: cmd,
    };
    core.terminals.live.insert(t.id, live);
    crate::serve::slow::spawn("terminal.report", run(core.me.clone(), t.id, reports));
    core.events.notify_one();
    Ok(t.id)
}

fn usable_shell(shell: &str) -> String {
    if !shell.is_empty() && crate::roles::shim::runnable(Path::new(shell)) {
        shell.to_owned()
    } else {
        process::shell()
    }
}

/// Stops every terminal and waits until they have ended or the kill had its
/// time (design §3). One that outlives even that keeps the history it has,
/// and the next start finds it lost. A terminal can end before its kill is
/// due, when its child ended on hang-up and what ignored it let go of the
/// terminal: every kill still armed is carried out at its deadline first.
pub async fn shutdown(core: &Rc<RefCell<Core>>) {
    let events = {
        let mut core = core.borrow_mut();
        core.terminals.closing = true;
        for live in core.terminals.live.values_mut() {
            live.stop();
        }
        core.events.clone()
    };
    let deadline = tokio::time::sleep(KILL + LINGER + Duration::from_secs(1));
    tokio::pin!(deadline);
    while core.borrow().terminals.count() > 0 {
        tokio::select! {
            () = events.notified() => {}
            () = &mut deadline => break,
        }
    }
    let kills = {
        let mut core = core.borrow_mut();
        let left: Vec<_> = core.terminals.live.drain().collect();
        for (id, live) in left {
            if !live.private_signin
                && let Some(path) = core.terminals.history_to_write(id)
            {
                let _ = live.term.borrow().save(&path);
            }
            live.process.end();
        }
        core.terminals.kills.clone()
    };
    kills.finish().await;
}

fn known(core: &mut Core, id: TerminalId) -> Result<(), Error> {
    match effects::read(core, |tx| tx.terminal(id))? {
        Some(_) => Ok(()),
        None => Err(gone(id)),
    }
}

fn size(cols: u16, rows: u16) -> Result<Size, Error> {
    let fits = |n: u16| (1..=MAX_TERMINAL_SIZE).contains(&n);
    if fits(cols) && fits(rows) {
        Ok(Size(cols, rows))
    } else {
        let why = format!("a terminal has 1 to {MAX_TERMINAL_SIZE} columns and rows");
        Err(Error::new(Code::Invalid, why))
    }
}

fn gone(id: TerminalId) -> Error {
    Error::new(Code::Gone, format!("no terminal {}", id.uuid()))
}

/// A program's name without its folder or extension.
fn name(program: &str) -> String {
    let path = Path::new(program);
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned());
    stem.unwrap_or_else(|| program.to_owned())
}
