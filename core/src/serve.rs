//! The service (design §3): one core per data folder, started on demand,
//! alive while anyone is connected, gone a minute after the last one left.

pub(crate) mod slow;

use crate::conn::{self, Link};
use crate::store::Store;
use crate::sys;
use align52_proto::{Change, When};
use std::cell::RefCell;
use std::fs::{File, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::rc::Rc;
use std::rc::Weak;
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::Sleep;

/// How long the core stays with nobody connected and no terminal alive.
pub const IDLE: Duration = Duration::from_secs(60);
/// How long a connection may take to say hello before it is closed.
pub const HELLO: Duration = Duration::from_secs(5);

/// This build in `welcome` and `core.status`. A release stamps it at compile
/// time with `ALIGN52_BUILD`.
pub const BUILD: &str = match option_env!("ALIGN52_BUILD") {
    Some(build) => build,
    None => env!("CARGO_PKG_VERSION"),
};

pub struct Options {
    /// Always given: there is no default folder (hazard 7).
    pub data: PathBuf,
    pub idle: Duration,
    /// How long a connection may take to say hello.
    pub hello: Duration,
    /// The client that started this core holds `start.lock` for it until it
    /// reads `ready` (`client::admit`).
    pub locked: bool,
    /// The session token of a shell terminal that has a record and no
    /// process, for tests (design §13).
    #[cfg(feature = "fixtures")]
    pub token: Option<align52_proto::Secret>,
    /// How long each folder check waits first, for tests.
    #[cfg(feature = "fixtures")]
    pub check: Duration,
    /// How long a second of a dictation's deadline and of a web call's
    /// limit lasts, for tests.
    #[cfg(feature = "fixtures")]
    pub second: Duration,
    /// List the agents as the core starts, and look at one by its own
    /// commands the first time it is given a thought: always in a normal
    /// build; in a build with the test fixtures only when a test asks
    /// (`--detect`), and then only the fixture agents (`agents::at_start`).
    pub detect: bool,
}

/// Everything the core's thread owns. Tasks borrow it between awaits, never across one.
pub struct Core {
    pub store: Store,
    pub(crate) boards: crate::plan::board::Boards,
    pub links: Vec<Rc<Link>>,
    pub retire: Option<When>,
    pub memory: crate::records::Memory,
    /// The clock, the hold timers, and the router and launcher when this build has them.
    pub seams: crate::effects::Seams,
    /// Who waits for which question, and what `glance` counts.
    pub(crate) plans: crate::plan::watch::Plans,
    pub questions: crate::questions::Questions,
    /// The core itself, for a timer that fires later.
    pub me: Weak<RefCell<Core>>,
    /// Wakes the main loop to look at the lifetime again.
    pub events: Rc<Notify>,
    /// Folder checks running on their own threads (`calls::off_thread`).
    pub checks: usize,
    /// The agents whose own commands this core has run or is running, and
    /// whether it runs them by itself at all (`Options::detect`).
    pub looked: Vec<&'static str>,
    pub looks: bool,
    /// The file each agent's program was when its commands last ran.
    pub prints: std::collections::HashMap<&'static str, crate::agents::update::Print>,
    /// What the agents' commands said that is still to be written to the
    /// data folder (`Core::put_agents`).
    pub said: crate::agents::checks::ToKeep,
    /// Cached per-agent live model and effort choice reads.
    pub choices: crate::agents::choices::Cache,
    /// Private command supplied by the initiating laptop, consumed once before spawn.
    pub(crate) environment_starts:
        std::collections::HashMap<align52_proto::ThoughtId, crate::store::LaunchCommand>,
    pub terminals: crate::terminal::Terminals,
    pub plan_runs: crate::plan_runs::Runs,
    /// Cached once at core startup from `project_guide::install_kit(&opts.data)`.
    /// Never re-checked on disk at launch or adoption.
    pub kit_ready: bool,
    /// The agents adopted by shims, each with the connection it belongs to.
    pub shims: crate::shim::Shims,
    /// The diffs `thought.changes` streams hold, counted to bound them.
    pub diffs: Rc<std::cell::Cell<usize>>,
    /// The files `file.read` reads or its streams hold, counted likewise.
    pub files: Rc<std::cell::Cell<usize>>,
    /// The dictations under way (design §8).
    pub speech: crate::speech::Speech,
    /// Where the reading of the agents' usage stands.
    pub(crate) usage: crate::usage::State,
    /// One sandbox manager per service data folder, including its proxy links.
    pub(crate) machine_sandboxes: std::sync::Arc<crate::sandbox::place::Machine>,
    /// Per-session rate limits for `session.sandbox` asks.
    pub(crate) sandbox_asks: crate::sandbox::ask::Limiter,
    /// How long each folder check waits first, for tests (design §13).
    #[cfg(feature = "fixtures")]
    pub fixture_check: Duration,
}

impl Core {
    /// Live terminals.
    pub fn terminals(&self) -> u32 {
        self.terminals.count()
    }

    /// The lifetime condition: a client connected, a terminal alive, a
    /// hold armed or a dictation under way, which would be lost with the core. A connection is a
    /// client once it said hello.
    pub fn busy(&self) -> bool {
        self.links.iter().any(|l| l.peer().is_some())
            || self.machine_sandboxes.busy()
            || self.terminals() > 0
            || self.seams.holding()
            || self.speech.busy()
            || self.updating()
    }

    /// Every committed change passes here, in the step that committed it,
    /// and is queued at once for the links subscribed to its collections.
    pub fn publish(&mut self, change: Option<Change>) {
        if let Some(mut change) = change {
            let mut relaunch = false;
            for set in &change.sets {
                match set {
                    align52_proto::Set::Sessions(rows) => {
                        if crate::terminal::session_may_affect_relaunch(self, rows) {
                            relaunch = true;
                        }
                        for s in &rows.put {
                            self.plans.session(s);
                        }
                        for id in rows
                            .put
                            .iter()
                            .filter(|s| s.state == align52_proto::SessionState::Ended)
                            .map(|s| &s.id)
                            .chain(&rows.del)
                        {
                            if let Some(s) = rows.put.iter().find(|s| s.id == *id) {
                                if !s.lost {
                                    crate::plan::pages::service::ended(self, s);
                                }
                                self.plans.signal(s.project_id);
                            }
                            self.plan_runs.forget(*id);
                        }
                    }
                    align52_proto::Set::Thoughts(rows) => {
                        for id in rows
                            .put
                            .iter()
                            .filter(|t| {
                                matches!(
                                    t.phase,
                                    align52_proto::Phase::Failed | align52_proto::Phase::Done
                                )
                            })
                            .map(|t| &t.id)
                            .chain(&rows.del)
                        {
                            self.environment_starts.remove(id);
                        }
                    }
                    align52_proto::Set::Projects(rows) => {
                        self.seams.made.retain(|id| {
                            !rows.del.contains(id)
                                && !rows.put.iter().any(|p| p.id == *id && !p.open)
                        });
                        relaunch = true;
                    }
                    _ => {}
                }
            }
            if relaunch {
                crate::terminal::schedule_relaunch(self);
            }
            self.memory.overlay(&mut change.sets);
            crate::records::publish(&self.links, change);
        }
    }

    /// A connection ended.
    pub fn remove(&mut self, link: &Rc<Link>) {
        self.links.retain(|l| !Rc::ptr_eq(l, link));
        self.plans.left(link);
        crate::shim::left(self, link);
        crate::speech::left(self, link);
        self.events.notify_one();
    }
}

/// Runs `align52 serve` until it retires, idles out or is stopped. Returns
/// at once, successfully, when another core holds the folder.
pub fn run(opts: Options) -> io::Result<()> {
    #[cfg(unix)]
    let limit_error = sys::service_file_limit().err();
    #[cfg(not(unix))]
    let limit_error = None;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()?;
    let result = tokio::task::LocalSet::new()
        .block_on(&rt, slow::measured("serve", serve(opts, limit_error)));
    slow::stop();
    result
}

async fn serve(opts: Options, limit_error: Option<io::Error>) -> io::Result<()> {
    let moving = crate::move_gate::enter(&opts.data)?;
    sys::prepare(&opts.data)?;
    // A hook can start the service from inside its project. Resolve a relative
    // data argument before leaving that cwd, which Windows holds open.
    let opts = if opts.data.is_relative() {
        Options {
            data: std::fs::canonicalize(&opts.data)?,
            ..opts
        }
    } else {
        opts
    };
    std::env::set_current_dir(&opts.data)?;
    #[cfg(feature = "fixtures")]
    {
        // Every start, for the test that counts how many a burst of clients made.
        let starts = File::options()
            .create(true)
            .append(true)
            .open(opts.data.join("starts"));
        let _ = writeln!(starts?, "{}", std::process::id());
    }
    // A second `serve` waits here until the first listens, then finds the
    // lock taken and exits: the client that started it can connect at once.
    let starting = match opts.locked {
        true => None,
        false => Some(lock(&opts.data.join("start.lock"))?),
    };
    let life = open(&opts.data.join("core.lock"))?;
    match life.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            ready();
            return Ok(());
        }
        Err(TryLockError::Error(e)) => return Err(e),
    }
    drop(moving);
    if let Err(e) = slow::start(&opts.data) {
        say(format_args!("Could not watch service polls: {e}"));
    }
    let terminals = crate::terminal::Terminals::new(&opts.data)?;
    let db = opts.data.join("core.db");
    // On the first start the database and the bundled kit share only
    // the already locked data directory. Finish both before listening,
    // including the kit's byte and path verification. On an upgrade,
    // still check the database before touching an installed kit.
    let install = || matches!(crate::project_guide::install_kit(&opts.data), Ok(Some(_)));
    let fresh = !db.exists() && !crate::project_guide::kit_plugin_dir(&opts.data).exists();
    let (mut store, installed) = std::thread::scope(|scope| {
        let kit = fresh
            .then(|| {
                std::thread::Builder::new()
                    .spawn_scoped(scope, install)
                    .ok()
            })
            .flatten();
        let (store, _) = Store::open(&db, crate::effects::wall()).map_err(io::Error::other)?;
        Ok::<_, io::Error>((store, kit.map(|worker| worker.join().unwrap_or(false))))
    })?;
    store
        .retire_credentials(&opts.data, crate::secrets::vault().as_ref())
        .map_err(io::Error::other)?;
    match std::fs::remove_file(opts.data.join("agent-commands.json")) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    #[cfg(feature = "fixtures")]
    if let Some(token) = &opts.token {
        let now = crate::effects::wall();
        crate::shim::fixture_shell(&mut store, token, now).map_err(io::Error::other)?;
    }
    crate::speech::sweep(&opts.data);
    #[cfg(feature = "fixtures")]
    let second = opts.second;
    #[cfg(not(feature = "fixtures"))]
    let second = Duration::from_secs(1);
    let kit_ready = installed.unwrap_or_else(install);
    crate::plan::board::service(&opts.data);
    let boards = crate::plan::board::Boards::open(&opts.data).map_err(io::Error::other)?;
    {
        let tx = store.begin().map_err(io::Error::other)?;
        tx.index_places(&boards.saved).map_err(io::Error::other)?;
        tx.commit().map_err(io::Error::other)?;
    }
    let mut listener = sys::Listener::bind(&opts.data)?;
    let terminated = sys::terminated()?;
    drop(starting);
    ready();

    if let Some(error) = limit_error {
        say(format_args!(
            "Using the inherited service file limit: {error}"
        ));
    }
    let events = Rc::new(Notify::new());
    let core = Rc::new_cyclic(|me| {
        RefCell::new(Core {
            store,
            boards,
            links: Vec::new(),
            retire: None,
            memory: Default::default(),
            seams: Default::default(),
            plans: Default::default(),
            questions: Default::default(),
            me: me.clone(),
            events: events.clone(),
            checks: 0,
            looked: Vec::new(),
            prints: Default::default(),
            looks: opts.detect,
            said: Default::default(),
            choices: Default::default(),
            terminals,
            environment_starts: Default::default(),
            plan_runs: Default::default(),
            kit_ready,
            shims: Default::default(),
            diffs: Default::default(),
            files: Default::default(),
            speech: crate::speech::Speech::new(second),
            usage: Default::default(),
            machine_sandboxes: Default::default(),
            sandbox_asks: Default::default(),

            #[cfg(feature = "fixtures")]
            fixture_check: opts.check,
        })
    });
    slow::label("board.startup");
    crate::plan::pages::service::tidy_all(&core).await;
    crate::plan::pages::service::tidy_hourly(&core.borrow());
    crate::plan::record::flush_runs(&mut core.borrow_mut());
    crate::plan::watch::start(&mut core.borrow_mut());
    crate::questions::start(&mut core.borrow_mut()).map_err(io::Error::other)?;
    crate::calls::own_agents(&mut core.borrow_mut());
    crate::calls::agent_commands(&mut core.borrow_mut(), false)
        .map_err(|e| io::Error::other(e.message))?;
    // Reopen terminals remembered from an update restart before sweeping
    // worktrees or pruning old sessions, so active copies and resuming
    // sessions stay intact.
    slow::label("terminal.relaunch");
    crate::terminal::relaunch(&mut core.borrow_mut());
    // Before the first connection is taken, so no launch of this run is in it.
    slow::label("worktree.sweep");
    crate::effects::sweep(&mut core.borrow_mut());
    // What the person keeps for a number of days and is older goes now,
    // and then once a day while this core runs.
    crate::effects::keep(&mut core.borrow_mut(), true);
    if opts.detect {
        crate::calls::agents_at_start(&core.borrow());
    }
    crate::agents::choices::start(&core.borrow());
    slow::label("usage.start");
    crate::usage::start(&mut core.borrow_mut());
    tokio::pin!(terminated);
    let mut idle = None;
    let mut accepting = true;
    loop {
        {
            let c = core.borrow();
            match c.retire {
                Some(When::Now) => break,
                Some(When::Idle) if c.terminals() == 0 && !c.updating() => break,
                _ => {}
            }
            if c.busy() {
                // Dropping the timer takes it out of the runtime: no wakeup.
                idle = None;
            } else if idle.is_none() {
                idle = Some(Box::pin(tokio::time::sleep(opts.idle)));
            }
        }
        tokio::select! {
            biased;
            () = &mut terminated => break,
            accepted = listener.accept(), if accepting => match accepted {
                Ok(stream) => conn::spawn(&core, stream, opts.hello),
                #[cfg(unix)]
                Err(e) if matches!(e.raw_os_error(), Some(libc::EMFILE | libc::ENFILE)) => accepting = false,
                Err(e) if core.borrow().links.is_empty() => return Err(e),
                // Out of descriptors, say: wait for a connection to end
                // rather than spin on the error.
                Err(_) => accepting = false,
            },
            // A file read or a Git child can release the last descriptor without
            // closing a client connection. Retry accept even without that event.
            () = tokio::time::sleep(Duration::from_millis(200)), if !accepting => accepting = true,
            () = events.notified() => accepting = true,
            () = fire(&mut idle) => match closing(&opts.data) {
                Some(gate) => {
                    // Held until the process is gone: a client that comes
                    // now waits for that in the kernel and starts a new core.
                    std::mem::forget(gate);
                    break;
                }
                // A client is between connecting and its hello: stay for it.
                None => idle = None,
            },
        }
    }
    // Nothing launches from here on: the holds end unfired, as a restart
    // would end them. Then the terminals end, so their clients see them end.
    slow::label("shutdown");
    crate::effects::close(&mut core.borrow_mut());
    crate::terminal::remember_for_relaunch(&mut core.borrow_mut());
    crate::terminal::shutdown(&core).await;
    // What is queued, such as the reply to `core.retire`, gets one write.
    for link in &core.borrow().links {
        link.close(true);
    }
    while !core.borrow().links.is_empty() {
        events.notified().await;
    }
    Ok(())
}

/// Tells the client that started this `serve` that a core listens on the
/// folder (`client::start`). Every outcome writes one line, so that client
/// never waits for the pipe to end, which a write end inherited by some
/// other process could delay.
fn ready() {
    let _ = writeln!(io::stdout(), "ready");
}

/// A diagnostic line of the service. The app that started the service reads
/// `ready` and then closes its end of the pipe, and the service outlives the
/// app. A line that no one can receive must never end the service, which
/// `eprintln!` does by panicking on the closed pipe.
pub(crate) fn say(line: std::fmt::Arguments) {
    let _ = writeln!(io::stderr(), "{line}");
}

/// Completes when the armed timer fires, never while none is armed.
pub(crate) async fn fire(timer: &mut Option<Pin<Box<Sleep>>>) {
    match timer {
        Some(timer) => timer.as_mut().await,
        None => std::future::pending().await,
    }
}

fn open(path: &Path) -> io::Result<File> {
    File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
}

/// `start.lock` taken alone, which no client connecting through
/// `client::admit` holds: none of them can be left in the listen queue of a
/// core that is about to exit.
fn closing(data: &Path) -> Option<Option<File>> {
    match open(&data.join("start.lock")) {
        Ok(gate) => gate.try_lock().ok().map(|()| Some(gate)),
        // The folder is gone, and with it the way in: nobody can come.
        Err(_) => Some(None),
    }
}

fn lock(path: &Path) -> io::Result<File> {
    let file = open(path)?;
    file.lock()?;
    Ok(file)
}
