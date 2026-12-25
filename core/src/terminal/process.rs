//! A terminal's process (design §7, §9, §10): its pseudo-terminal, the
//! environment it gets, the plain threads that block on it so the core's
//! thread never does, and ending its process tree.
//!
//! Three threads per terminal sleep in the kernel until something happens:
//! one reads output, one waits for the child's exit, one writes input, since
//! a write blocks once a child stops reading. They report to the core's
//! thread through one bounded queue: a reader ahead of the core by
//! [`QUEUE`] chunks waits, and an idle terminal sends nothing, so the core
//! is not woken.

use super::startup::Sure;
use crate::sys;
use align52_proto::{Secret, Size};
#[cfg(unix)]
use portable_pty::{MasterPty, PtySize, SlavePty, native_pty_system};
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc as plain;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;
use tokio::sync::mpsc;

/// Reports a terminal's threads may have waiting for the core's thread
/// before the reader waits too (design §2).
pub const QUEUE: usize = 8;
/// Most bytes one report carries.
const READ: usize = 32 << 10;
/// The most a pseudo-terminal hands over at a time while its program still
/// writes: a read this long is likely the start of something longer.
#[cfg(target_os = "macos")]
const PIECE_READ: usize = 1 << 10;
#[cfg(all(unix, not(target_os = "macos")))]
const PIECE_READ: usize = 4095;
/// How long the next piece may take, and all of them together: the program
/// is woken to write it once the last has been read.
#[cfg(unix)]
const NEXT_PIECE: std::time::Duration = std::time::Duration::from_millis(1);
#[cfg(unix)]
const ALL_PIECES: std::time::Duration = std::time::Duration::from_millis(4);
/// The same for a synchronized frame whose end has not come: the window
/// shows nothing of it before.
#[cfg(unix)]
const WHOLE_FRAME: std::time::Duration = std::time::Duration::from_millis(8);
/// None of the threads keeps a buffer on its stack.
const STACK: usize = 128 << 10;
/// What the core types is written this much at a time, so that once it
/// gives up on it no more than this is still on its way.
const PIECE: usize = 256;

/// A chunk of input for the input thread.
pub struct Input {
    pub bytes: Vec<u8>,
    /// For what the core types: set when the core gives up on it, after
    /// which none of it that is still to come is written.
    pub cancel: Option<Arc<AtomicBool>>,
    /// For what is typed into a prompt the core saw on the screen, and how
    /// sure it was of that: none of it is written once the prompt is covered,
    /// or may be ([`Taken::stands`]).
    pub prompt: Option<Sure>,
}

/// How a chunk of input went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wrote {
    Whole,
    /// Only the part written before the core gave up on it.
    Cut,
    /// None of it: the screen no longer was what [`Input::prompt`] needs.
    Overtaken,
}

/// How much of a program's output the reader has taken, and what the core's
/// thread has drawn of it. The reader takes output and counts it under one
/// lock: where the terminal can be asked, what is neither waiting in it nor
/// counted here has not been written.
struct Taken {
    #[cfg(unix)]
    more: sys::PtyMore,
    /// Whether the terminal can be asked for output nobody has taken yet. A
    /// Windows console cannot, while the reader waits for it.
    asks: bool,
    bytes: Mutex<u64>,
    shown: Mutex<Shown>,
}

/// How long the last look waits for what is on its way to be drawn.
const MOMENT: std::time::Duration = std::time::Duration::from_millis(20);

/// The screen as the core's thread drew it last, while an agent starts.
#[derive(Clone, Copy, Default)]
struct Shown {
    /// How much of the output it shows.
    drawn: u64,
    /// The agent's prompt stands on it.
    stands: bool,
}

impl Taken {
    fn new(#[cfg(unix)] more: sys::PtyMore) -> Self {
        // A build with the test fixtures can be told to judge as on Windows.
        #[cfg(feature = "fixtures")]
        let told = std::env::var_os("ALIGN52_FIXTURE_ASKS_NO_TERMINAL").is_some();
        #[cfg(not(feature = "fixtures"))]
        let told = false;
        Self {
            #[cfg(unix)]
            more,
            asks: cfg!(unix) && !told,
            bytes: Mutex::default(),
            shown: Mutex::default(),
        }
    }

    fn bytes(&self) -> std::sync::MutexGuard<'_, u64> {
        self.bytes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the first `drawn` bytes are all the program has written, as
    /// far as the terminal can be asked.
    fn ends_at(&self, drawn: u64) -> bool {
        // Held: the reader takes some just now.
        let Ok(bytes) = self.bytes.try_lock() else {
            return false;
        };
        #[cfg(unix)]
        let waits = self.asks && self.more.comes(std::time::Duration::ZERO);
        #[cfg(windows)]
        let waits = false;
        *bytes == drawn && !waits
    }

    fn show(&self, shown: Shown) {
        *self.shown.lock().unwrap_or_else(PoisonError::into_inner) = shown;
    }

    /// The last look before the first byte is written: whether the prompt
    /// stands on the screen drawn last, and that screen shows all there is.
    /// What the agent drew since the text was handed over does not matter as
    /// long as it left the prompt alone, so a moment in which nothing is on
    /// its way is waited for briefly. For an agent that never stops drawing
    /// the prompt is enough once none came.
    fn stands(&self, sure: Sure) -> bool {
        let until = Instant::now() + MOMENT;
        loop {
            let shown = *self.shown.lock().unwrap_or_else(PoisonError::into_inner);
            if !shown.stands || self.ends_at(shown.drawn) {
                return shown.stands;
            }
            if Instant::now() >= until {
                return sure == Sure::Steady;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
    }
}

/// What a terminal's threads tell the core's thread.
pub enum Report {
    /// The child runs.
    Started(Group),
    /// The child could not be started: why.
    Failed(String),
    /// What the program wrote, and when the reader began to wait for it: all
    /// that was written before has been taken before, or is in it.
    Output { bytes: Vec<u8>, from: Instant },
    /// The output ended: nothing holds the terminal's other side any more.
    Closed,
    /// One chunk of input went to the process, or did not. `prompt`: it was
    /// for a prompt seen on the screen ([`Input::prompt`]).
    Wrote { how: Wrote, prompt: bool },
    /// Input could not be written, and none will be: why. The input thread
    /// has ended, so what was on its way is not written either.
    Unwritable(String),
    /// The child exited: its code, none when a signal ended it.
    Exited(Option<u32>),
}

/// What ends a terminal's process tree: on Unix the child's process group,
/// which it leads as the leader of its own session; on Windows a job.
#[cfg(unix)]
pub use crate::terminal_owner::Group;
#[cfg(windows)]
pub type Group = sys::Job;

/// What a new terminal runs, and where.
pub struct Plan {
    #[cfg(unix)]
    pub lifetime: Arc<std::fs::File>,
    /// Started directly; empty starts the person's login shell.
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, OsString)>,
    #[cfg(unix)]
    pub child_env: Vec<(String, OsString)>,
    pub size: Size,
}

/// The core's side of a running terminal.
pub struct Process {
    master: Option<Master>,
    group: Option<Rc<Group>>,
    taken: Arc<Taken>,
    /// How much of its output the core's thread has drawn.
    drawn: u64,
}

/// The core's end of the pseudo-terminal: on Windows the console itself,
/// which the reader thread holds too until it has started the child in it.
#[cfg(unix)]
type Master = Box<dyn MasterPty + Send>;
#[cfg(windows)]
type Master = Arc<sys::console::Console>;
/// What the reader thread starts the child in.
#[cfg(unix)]
type Slave = (Box<dyn SlavePty + Send>, PathBuf);
#[cfg(windows)]
type Slave = Arc<sys::console::Console>;

/// What [`Process::start`] hands over: the process, where its input goes
/// (to the input thread, which writes it in order), and its reports.
pub type Started = (Process, plain::Sender<Input>, mpsc::Receiver<Report>);

/// What [`Process::hang_up`] asked to end, for the timer that kills it.
/// On Mac and Linux that is every process group in the child's session,
/// which it leads: what the terminal started, in whatever group, unless a
/// process left the session itself. On Windows it is the job.
pub struct Doomed {
    #[cfg(unix)]
    owner: Rc<Group>,
    #[cfg(windows)]
    job: Rc<Group>,
}

impl Doomed {
    pub fn kill(self) {
        #[cfg(unix)]
        for group in self.groups() {
            sys::signal_group(group, true);
        }
        #[cfg(windows)]
        self.job.kill();
    }

    /// Whether anything it would kill is left. On Windows closing the job,
    /// as the core does when it exits, ends what is left without waiting.
    pub fn alive(&self) -> bool {
        #[cfg(unix)]
        let alive = !self.groups().is_empty();
        #[cfg(windows)]
        let alive = false;
        alive
    }

    #[cfg(unix)]
    fn groups(&self) -> Vec<u32> {
        sys::live_session_groups(self.owner.session)
    }
}

impl Process {
    /// Opens the pseudo-terminal and starts the threads. The reader thread
    /// starts the child, so that a folder on a stalled mount holds up no
    /// other terminal, and reports [`Report::Started`] or
    /// [`Report::Failed`] before any output.
    pub fn start(plan: Plan) -> io::Result<Started> {
        let (master, slave, reader, writer, line) = open(plan.size)?;
        #[cfg(unix)]
        let taken = Arc::new(Taken::new(sys::PtyMore::new(master.as_raw_fd())?));
        #[cfg(windows)]
        let taken = Arc::new(Taken::new());
        let reader = Pieces {
            taken: taken.clone(),
            #[cfg(unix)]
            frame: Frame::default(),
            reader,
        };
        let (tx, rx) = mpsc::channel(QUEUE);
        let (input, inputs) = plain::channel();
        let (wrote, before) = (tx.clone(), taken.clone());
        thread("terminal-input", move || {
            write(writer, line, inputs, &before, wrote)
        })?;
        thread("terminal-output", move || {
            read(slave, plan, Box::new(reader), tx)
        })?;
        let process = Process {
            master: Some(master),
            group: None,
            taken,
            drawn: 0,
        };
        Ok((process, input, rx))
    }

    /// The core's thread has drawn `n` more bytes of the output.
    pub fn drew(&mut self, n: usize) {
        self.drawn += n as u64;
    }

    /// What the core's thread has drawn so far, and whether the prompt of the
    /// agent that starts here stands on it.
    pub fn show(&self, stands: bool) {
        self.taken.show(Shown {
            drawn: self.drawn,
            stands,
        });
    }

    /// Whether [`Process::drawn_all`] knows of output nobody has taken yet.
    pub fn asks(&self) -> bool {
        self.taken.asks
    }

    /// Whether the core's thread has drawn all the program has written so
    /// far. If not, more is reported.
    pub fn drawn_all(&self) -> bool {
        self.taken.ends_at(self.drawn)
    }

    pub fn started(&mut self, group: Group) {
        self.group = Some(Rc::new(group));
    }

    pub fn resize(&self, size: Size) {
        if let Some(master) = &self.master {
            // A terminal whose child has gone has nothing to tell.
            #[cfg(unix)]
            let _ = master.resize(pty_size(size));
            #[cfg(windows)]
            let _ = master.resize(size.0, size.1);
        }
    }

    /// The session the child leads, once it runs: every process the terminal
    /// started is in it, unless it left it itself. None on Windows.
    pub fn session(&self) -> Option<u32> {
        #[cfg(unix)]
        let session = self.group.as_ref().map(|owner| owner.session);
        #[cfg(windows)]
        let session = None;
        session
    }

    /// The terminal's foreground process group, and the group of its own
    /// child, once it runs; none on Windows.
    pub fn foreground(&self) -> Option<(u32, u32)> {
        #[cfg(unix)]
        {
            let fg = self.master.as_ref()?.process_group_leader()?;
            Some((u32::try_from(fg).ok()?, self.group.as_ref()?.session))
        }
        #[cfg(windows)]
        None
    }

    /// What runs in the terminal beside its child, by name, what has the
    /// foreground first; None where the system does not say, or before the
    /// child runs. Asked, never watched. On Mac and Linux it is the process
    /// groups of the child's session with jobs besides the shell, named by a
    /// leader's command line: a program run in front, a job left in the
    /// background, stopped or not. On Windows, which has no foreground, it
    /// is the processes of the job but the child and the consoles' hosts.
    pub fn others(&self) -> Option<Vec<String>> {
        #[cfg(unix)]
        {
            let (fg, own) = self.foreground()?;
            let mut jobs = sys::session_jobs(own)?;
            jobs.sort_by_key(|&(group, _)| (group != fg, group));
            let named = |(_, pid): (u32, u32)| {
                sys::command_line(pid).unwrap_or_else(|| format!("process {pid}"))
            };
            Some(jobs.into_iter().map(named).collect())
        }
        #[cfg(windows)]
        {
            let core = std::process::id();
            let hosts = ["conhost.exe", "openconsole.exe"];
            let all = self.group.as_deref()?.processes()?;
            let others = (all.into_iter())
                .filter(|(_, parent, name)| {
                    *parent != core && !hosts.contains(&name.to_ascii_lowercase().as_str())
                })
                .map(|(_, _, name)| {
                    // `PING.EXE` is `PING`, as a person types it.
                    let program = name.len().checked_sub(4).filter(|&at| {
                        name.is_char_boundary(at) && name[at..].eq_ignore_ascii_case(".exe")
                    });
                    program.map_or(name.clone(), |at| name[..at].to_owned())
                });
            Some(others.collect())
        }
    }

    /// Hangs up on every process group of the child's session, the
    /// foreground group among them, or on Windows closes the console, which
    /// asks its processes to end. Returns what to kill if they have not
    /// ended by the deadline; nothing before the child has started, nor on
    /// Mac and Linux when nothing is left.
    pub fn hang_up(&mut self) -> Option<Doomed> {
        let group = self.group.clone()?;
        #[cfg(unix)]
        {
            let doomed = Doomed { owner: group };
            if !doomed.alive() {
                return None;
            }
            for group in doomed.groups() {
                sys::signal_group(group, false);
            }
            Some(doomed)
        }
        #[cfg(windows)]
        {
            self.close_console();
            Some(Doomed { job: group })
        }
    }

    /// The child exited. On Windows the console keeps its output until it
    /// is closed, and only then does the output end.
    pub fn exited(&mut self) {
        #[cfg(windows)]
        self.close_console();
    }

    /// The terminal ended: it closes.
    pub fn end(self) {
        #[cfg(windows)]
        {
            let mut this = self;
            this.close_console();
        }
    }

    /// Closing a console waits until its last output is read, so it
    /// happens on a thread of its own while the reader keeps reading.
    #[cfg(windows)]
    fn close_console(&mut self) {
        if let Some(master) = self.master.take() {
            let _ = thread("terminal-close", move || drop(master));
        }
    }
}

type Ends = (
    Master,
    Slave,
    Box<dyn Read + Send>,
    Box<dyn Write + Send>,
    sys::PtyLine,
);

#[cfg(unix)]
fn pty_size(size: Size) -> PtySize {
    PtySize {
        rows: size.1,
        cols: size.0,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Opens the pseudo-terminal: the core's end, the child's, the output to
/// read and the input to write.
#[cfg(unix)]
fn open(size: Size) -> io::Result<Ends> {
    let pair = native_pty_system()
        .openpty(pty_size(size))
        .map_err(io::Error::other)?;
    let reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
    let writer = pair.master.take_writer().map_err(io::Error::other)?;
    let tty = pair
        .master
        .tty_name()
        .ok_or_else(|| io::Error::other("the terminal has no device name"))?;
    let line = sys::PtyLine::new(pair.master.as_raw_fd(), tty.clone());
    Ok((pair.master, (pair.slave, tty), reader, writer, line))
}

#[cfg(windows)]
fn open(size: Size) -> io::Result<Ends> {
    let (console, output, input) = sys::console::open(size.0, size.1)?;
    let console = Arc::new(console);
    Ok((
        console.clone(),
        console,
        Box::new(output),
        Box::new(input),
        sys::PtyLine,
    ))
}

fn thread(name: &str, run: impl FnOnce() + Send + 'static) -> io::Result<()> {
    let builder = std::thread::Builder::new().name(name.into());
    builder.stack_size(STACK).spawn(run).map(drop)
}

/// A pseudo-terminal's output, with what a program wrote at once read at
/// once. A full-screen agent writes its whole picture with one write, several
/// thousand bytes, and a Mac hands them over 1,024 at a time: each piece
/// would travel to the window by itself, and be drawn by itself. A read
/// shorter than a piece is the end of what was written and is passed on as
/// it is, without a look at the clock: a key's echo waits for nothing.
/// All of it is counted as it is taken ([`Taken`]).
struct Pieces {
    reader: Box<dyn Read + Send>,
    taken: Arc<Taken>,
    #[cfg(unix)]
    frame: Frame,
}

#[cfg(unix)]
impl Read for Pieces {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        // Waited for without the lock, which is held only while there is
        // something to take.
        self.taken.more.wait();
        #[cfg(feature = "fixtures")]
        held_at("unread");
        let mut bytes = self.taken.bytes();
        let mut n = self.reader.read(to)?;
        self.frame.scan(&to[..n]);
        let (mut last, mut since) = (n, None);
        while (self.frame.open || last >= PIECE_READ) && n < to.len() {
            let since = *since.get_or_insert_with(Instant::now);
            let (all, next) = match self.frame.open {
                true => (WHOLE_FRAME, WHOLE_FRAME),
                false => (ALL_PIECES, NEXT_PIECE),
            };
            let left = all.saturating_sub(since.elapsed());
            if left.is_zero() || !self.taken.more.comes(left.min(next)) {
                break;
            }
            last = match self.reader.read(&mut to[n..]) {
                // Its end, or an error: the next read finds the same again.
                Ok(0) => break,
                Ok(more) => more,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            self.frame.scan(&to[n..n + last]);
            n += last;
        }
        *bytes += n as u64;
        Ok(n)
    }
}

#[cfg(windows)]
impl Read for Pieces {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        let n = self.reader.read(to)?;
        *self.taken.bytes() += n as u64;
        Ok(n)
    }
}

/// Whether output stands within a synchronized frame (mode 2026).
#[derive(Default)]
pub(super) struct Frame {
    pub open: bool,
    /// How much of `ESC [ ? 2 0 2 6` the output ends with.
    at: usize,
}

impl Frame {
    pub fn scan(&mut self, bytes: &[u8]) {
        const MODE: &[u8] = b"\x1b[?2026";
        for &b in bytes {
            if self.at == MODE.len() {
                match b {
                    b'h' => self.open = true,
                    b'l' => self.open = false,
                    _ => {}
                }
                self.at = 0;
            }
            // Only an escape begins it, and none is within it.
            self.at = match MODE.get(self.at) {
                Some(&want) if want == b => self.at + 1,
                _ => usize::from(b == MODE[0]),
            };
        }
    }
}

/// The reader thread: starts the child and its waiter, then reads until the
/// output ends. Once the core no longer listens it still reads, so that
/// whatever holds the terminal is never blocked writing to it.
fn read(slave: Slave, plan: Plan, mut reader: Box<dyn Read + Send>, tx: mpsc::Sender<Report>) {
    // Dropped as the reader begins to read.
    let (reading, begun) = plain::sync_channel::<()>(0);
    let mut listening = match spawn(slave, plan, &tx, begun) {
        Ok(group) => tx.blocking_send(Report::Started(group)).is_ok(),
        Err(why) => {
            let _ = tx.blocking_send(Report::Failed(why));
            return;
        }
    };
    let mut buf = vec![0; READ];
    drop(reading);
    loop {
        let from = Instant::now();
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        #[cfg(all(unix, feature = "fixtures"))]
        held_at("unsent");
        if listening {
            let bytes = buf[..n].to_vec();
            listening = tx.blocking_send(Report::Output { bytes, from }).is_ok();
        }
    }
    let _ = tx.blocking_send(Report::Closed);
}

/// Starts the child and the thread that waits for its exit, and returns
/// what ends its tree.
#[cfg(unix)]
fn spawn(
    slave: Slave,
    plan: Plan,
    tx: &mpsc::Sender<Report>,
    begun: plain::Receiver<()>,
) -> Result<Group, String> {
    let (started, result) = plain::sync_channel(1);
    let exited = tx.clone();
    // Make the waiter first. Even a machine that refuses another thread
    // cannot start a session without a parent to reap its owner.
    thread("terminal-exit", move || {
        let (slave, tty) = slave;
        let launch = crate::terminal_owner::start(plan, tty);
        #[cfg(feature = "fixtures")]
        held_after_start();
        match launch {
            Ok((group, mut owner, mut reports)) => {
                let _ = started.send(Ok(group));
                // The core lets go of its own end of the terminal only once
                // the reader, which begins as it hears that the child
                // started, reads. On a Mac, closing a terminal's last end
                // waits about half a second for what is unread in it and
                // then throws that away; where the child has printed and
                // exited already, this end is the last one.
                let _ = begun.recv();
                drop(slave);
                let code = crate::terminal_owner::exit_code(&mut reports);
                let _ = exited.blocking_send(Report::Exited(code));
                let _ = owner.wait();
            }
            Err(e) => {
                drop(slave);
                let _ = started.send(Err(e.to_string()));
            }
        }
    })
    .map_err(|e| e.to_string())?;
    result.recv().map_err(|e| e.to_string())?
}

/// In a build with the test fixtures, the waiter stops once the child runs,
/// before the core hears that it started, while a test holds the file
/// `ALIGN52_FIXTURE_START_GATE` names locked; it writes `<gate>.ready` first.
#[cfg(all(unix, feature = "fixtures"))]
fn held_after_start() {
    if let Some(gate) = std::env::var_os("ALIGN52_FIXTURE_START_GATE").map(PathBuf::from) {
        let _ = std::fs::write(gate.with_extension("ready"), []);
        if let Ok(file) = std::fs::File::open(gate) {
            let _ = file.lock();
        }
    }
}

/// In a build with the test fixtures, one of a terminal's threads stops at
/// `step` while a test holds the file `<ALIGN52_FIXTURE_STEP_GATE>.<step>`
/// locked; it writes `<that file>.at` first. Returns that file if it stopped.
#[cfg(all(unix, feature = "fixtures"))]
fn held_at(step: &str) -> Option<PathBuf> {
    let mut gate = std::env::var_os("ALIGN52_FIXTURE_STEP_GATE")?;
    gate.push(format!(".{step}"));
    let gate = PathBuf::from(gate);
    let file = std::fs::File::open(&gate).ok()?;
    if file.try_lock_shared().is_ok() {
        return None;
    }
    let _ = std::fs::write(gate.with_added_extension("at"), []);
    let _ = file.lock_shared();
    Some(gate)
}

/// On Windows the child is made in its job, so that whatever it starts,
/// however early, ends with the terminal (design §9, "Stopping").
#[cfg(windows)]
fn spawn(
    console: Slave,
    plan: Plan,
    tx: &mpsc::Sender<Report>,
    _begun: plain::Receiver<()>,
) -> Result<Group, String> {
    let job =
        sys::Job::new().map_err(|e| format!("cannot hold the child's processes together: {e}"))?;
    let argv: Vec<OsString> = match plan.argv.is_empty() {
        true => vec![shell().into()],
        false => plan.argv.into_iter().map(OsString::from).collect(),
    };
    let child = console.spawn(&argv, &plan.env, &folder(plan.cwd), &job);
    // The core's thread may have let go of the console already: closing it
    // waits for its output to be read, which is this thread's to do.
    if let Some(last) = Arc::into_inner(console) {
        let _ = thread("terminal-close", move || drop(last));
    }
    let child = child.map_err(|e| {
        let name = argv[0].to_string_lossy();
        format!("{name} could not be started: {e}")
    })?;
    let exited = tx.clone();
    let wait = move || {
        let _ = exited.blocking_send(Report::Exited(child.wait()));
    };
    if let Err(e) = thread("terminal-exit", wait) {
        job.kill();
        return Err(e.to_string());
    }
    Ok(job)
}

/// A canonical Windows path (`\\?\C:\…`) is no working folder Windows
/// takes, and no path a person knows; the same path without the prefix is
/// both. `project.add` keeps a folder that way, and a path made canonical
/// elsewhere (a copy's folder) is handed to a program that way.
#[cfg(windows)]
pub fn folder(path: PathBuf) -> PathBuf {
    windows_folder(path)
}

#[cfg(any(test, windows))]
fn windows_folder(path: PathBuf) -> PathBuf {
    let plain = path.to_str().and_then(|p| p.strip_prefix(r"\\?\"));
    if let Some(share) = plain.and_then(|p| p.strip_prefix(r"UNC\")) {
        return PathBuf::from(format!(r"\\{share}"));
    }
    match plain {
        Some(plain) if plain.as_bytes().get(1) == Some(&b':') => PathBuf::from(plain),
        _ => path,
    }
}

#[test]
fn windows_working_folders_preserve_shares_case_and_short_names() {
    for (raw, expected) in [
        (r"\\?\UNC\server\share\work", r"\\server\share\work"),
        (r"\\?\D:\work", r"D:\work"),
        (r"\\server\share\work", r"\\server\share\work"),
        (
            r"\\?\C:\Users\RUNNER~1\Mixed Case",
            r"C:\Users\RUNNER~1\Mixed Case",
        ),
        (
            r"\\?\UNC\BuildHost\Team Share\App",
            r"\\BuildHost\Team Share\App",
        ),
        (r"c:\src\Mixed Case", r"c:\src\Mixed Case"),
        (r"\\?\Volume{123}\", r"\\?\Volume{123}\"),
    ] {
        assert_eq!(windows_folder(raw.into()), PathBuf::from(expected));
    }
}

#[cfg(unix)]
pub fn folder(path: PathBuf) -> PathBuf {
    path
}

/// The input thread: writes each chunk whole, in order, and says so, which
/// is when the client that sent it may send more. The first write that
/// fails ends it, and it says why instead: what it did not write is never
/// reported written.
fn write(
    mut writer: Box<dyn Write + Send>,
    line_mode: sys::PtyLine,
    inputs: plain::Receiver<Input>,
    output: &Taken,
    tx: mpsc::Sender<Report>,
) {
    while let Ok(input) = inputs.recv() {
        let prompt = input.prompt.is_some();
        #[cfg(all(unix, feature = "fixtures"))]
        let held = prompt.then(|| held_at("unwritten")).flatten();
        // The last look before the first byte: a question the program has
        // put over its prompt since the core's thread saw that prompt.
        let how = match input.prompt {
            Some(sure) if !output.stands(sure) => Ok(Wrote::Overtaken),
            _ => pieces(&mut *writer, &line_mode, &input),
        };
        #[cfg(all(unix, feature = "fixtures"))]
        if let Some(gate) = held {
            let _ = std::fs::write(gate.with_added_extension("past"), []);
        }
        let report = match how {
            Ok(how) => Report::Wrote { how, prompt },
            Err(e) => Report::Unwritable(e.to_string()),
        };
        let failed = matches!(report, Report::Unwritable(_));
        if tx.blocking_send(report).is_err() || failed {
            break;
        }
    }
}

/// Writes a chunk: a client's whole, what the core types a piece at a
/// time until it is written or the core gives up on it.
fn pieces(writer: &mut dyn Write, line_mode: &sys::PtyLine, input: &Input) -> io::Result<Wrote> {
    let Some(cancel) = &input.cancel else {
        writer.write_all(&input.bytes)?;
        return writer.flush().map(|()| Wrote::Whole);
    };
    for line in input.bytes.split_inclusive(|&b| b == b'\n' || b == b'\r') {
        let (body, end) = match line.last() {
            Some(b'\n' | b'\r') => (&line[..line.len() - 1], &line[line.len() - 1..]),
            _ => (line, &[][..]),
        };
        let mut chunks = body.chunks(PIECE).peekable();
        while let Some(piece) = chunks.next() {
            if cancel.load(Ordering::SeqCst) {
                return Ok(Wrote::Cut);
            }
            writer.write_all(piece)?;
            writer.flush()?;
            // In canonical mode (ICANON), macOS caps a single unread line at MAX_CANON
            // (1,024 bytes) and drops anything past it with BEL. Flushing each piece with
            // VEOF delivers the bytes to the reader without inserting a newline; raw-mode
            // terminals return None and receive the bytes untouched.
            if chunks.peek().is_some()
                && let Some(eof) = line_mode.canonical_eof()
            {
                writer.write_all(&[eof])?;
                writer.flush()?;
            }
        }
        if !end.is_empty() {
            if cancel.load(Ordering::SeqCst) {
                return Ok(Wrote::Cut);
            }
            writer.write_all(end)?;
            writer.flush()?;
        }
    }
    Ok(Wrote::Whole)
}

/// The environment of every child, built from a fixed list and never
/// inherited whole from whoever started the core (design §7, hazard 14):
/// the person's home, user, language and shell, the PATH computed from the
/// usual tool folders, the terminal variables, the variables the agents
/// declare they need ([`declared`]), and how to reach the core.
/// `path` is the child's PATH (`path`).
pub fn environment(data: &Path, token: &Secret, path: OsString) -> Vec<(String, OsString)> {
    let mut env = fixed(path);
    env.push(("ALIGN52_DATA".into(), data.into()));
    for (key, value) in crate::roles::environment(data, token) {
        env.push((key.into(), value));
    }
    env
}

/// The same list without how to reach the core: what the checks of an
/// agent's own program get (`agents::checks`).
pub fn fixed(path: OsString) -> Vec<(String, OsString)> {
    let var = |key: &str| std::env::var_os(key).filter(|v| !v.is_empty());
    let mut env = Vec::new();
    let mut put = |key: &str, value: OsString| env.push((key.to_owned(), value));
    #[cfg(unix)]
    {
        let home = var("HOME");
        let user = var("USER").or_else(|| var("LOGNAME"));
        if let Some(home) = &home {
            put("HOME", home.clone());
        }
        if let Some(user) = user {
            put("USER", user.clone());
            put("LOGNAME", user);
        }
        put("SHELL", var("SHELL").unwrap_or_else(|| "/bin/sh".into()));
        put("LANG", var("LANG").unwrap_or_else(|| "en_US.UTF-8".into()));
    }
    put("PATH", path);
    // What Windows programs need to find the system, the person's folders
    // and their tools. The PATH is the person's: Windows keeps it in the
    // registry, and the core received it from there.
    #[cfg(windows)]
    for key in [
        "SystemRoot",
        "SystemDrive",
        "windir",
        "ComSpec",
        "PATHEXT",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "CommonProgramFiles",
        "TEMP",
        "TMP",
        "USERNAME",
        "USERDOMAIN",
        "COMPUTERNAME",
        "OS",
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
    ] {
        if let Some(value) = var(key) {
            put(key, value);
        }
    }
    put("TERM", "xterm-256color".into());
    put("COLORTERM", "truecolor".into());
    put("TERM_PROGRAM", "Align52".into());
    for (key, value) in crate::sandbox::container::workspace_environment() {
        put(key, value);
    }
    for (key, value) in declared() {
        put(key, value.clone());
    }
    env
}

/// The variables the agents declare they need (`Agent::variables`), as the
/// core's own environment had them when it started, and nothing else. Their
/// values, a person's keys among them, go to children only, never to a
/// record or a log.
pub fn declared() -> &'static [(&'static str, OsString)] {
    static DECLARED: std::sync::OnceLock<Vec<(&'static str, OsString)>> =
        std::sync::OnceLock::new();
    DECLARED.get_or_init(|| {
        let set = crate::agents::variables().into_iter();
        set.filter_map(|key| Some((key, std::env::var_os(key).filter(|v| !v.is_empty())?)))
            .collect()
    })
}

/// A child's PATH: `first` when given, then on Mac and Linux the folders
/// where people's tools live, the core's own PATH, the system's and on a Mac
/// the container runtimes' own, each once (as 1.2 computed it), since a core
/// started by the app has the system's short PATH, which finds none of them,
/// and `last` at the end.
/// Windows keeps the person's PATH in the registry, and the core received
/// it from there.
pub fn path(first: Option<&Path>, last: Option<&Path>) -> OsString {
    let mut dirs: Vec<PathBuf> = first.map(Path::to_owned).into_iter().collect();
    #[cfg(unix)]
    if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
        dirs.push(Path::new(&home).join(".local/bin"));
        dirs.push(Path::new(&home).join(".opencode/bin"));
    }
    #[cfg(unix)]
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    dirs.extend(std::env::split_paths(&inherited));
    #[cfg(unix)]
    dirs.extend(["/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(PathBuf::from));
    // Where the makers of the Mac's container runtimes leave their programs when nothing let them
    // into /usr/local/bin. Only a shell's profile names these, so they are looked in last.
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) {
            let folders = [".orbstack/bin", ".docker/bin", ".rd/bin"];
            dirs.extend(folders.map(|folder| Path::new(&home).join(folder)));
        }
        dirs.push("/opt/podman/bin".into());
    }
    dirs.extend(last.map(Path::to_owned));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| !dir.as_os_str().is_empty() && seen.insert(dir.clone()));
    std::env::join_paths(dirs).unwrap_or_default()
}

/// The person's shell, which a terminal of kind `shell` runs.
pub fn shell() -> String {
    let (key, default) = if cfg!(windows) {
        ("ComSpec", "cmd.exe")
    } else {
        ("SHELL", "/bin/sh")
    };
    #[cfg(target_os = "linux")]
    if crate::secrets::remote() {
        return portable_pty::CommandBuilder::new_default_prog().get_shell();
    }
    let shell = std::env::var(key).ok().filter(|s| !s.is_empty());
    shell.unwrap_or_else(|| default.into())
}

/// The folder a terminal with no project starts in.
pub fn home() -> PathBuf {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(key).map(PathBuf::from).unwrap_or_default()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// OrbStack, Docker Desktop and Podman leave their programs in folders of their own where they
    /// were not let into /usr/local/bin, and only a shell's profile names those: an app opened from
    /// the Dock never reads it. Whatever else is found first stays first.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_runtime_only_in_its_makers_folder_is_found_without_a_profile() {
        const CHILD: &str = "A52RT_MAKERS_FOLDER";
        if std::env::var_os(CHILD).is_some() {
            let home = PathBuf::from(std::env::var_os("HOME").unwrap());
            for folder in [".orbstack/bin", ".docker/bin"] {
                let name = folder.replace(['/', '.'], "-");
                let found = crate::terminal::find(&name);
                assert_eq!(found, Some(home.join(folder).join(&name)));
            }
            let own = crate::terminal::find("a52-both").unwrap();
            assert_eq!(
                own,
                home.join("own/a52-both"),
                "the person's own PATH first"
            );
            return;
        }
        let home = tempfile::tempdir().unwrap();
        for file in [
            ".orbstack/bin/-orbstack-bin",
            ".docker/bin/-docker-bin",
            ".orbstack/bin/a52-both",
            "own/a52-both",
        ] {
            use std::os::unix::fs::PermissionsExt;
            let file = home.path().join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "--nocapture"])
            .arg("terminal::process::tests::a_runtime_only_in_its_makers_folder_is_found_without_a_profile")
            .env(CHILD, "1")
            .env("HOME", home.path())
            .env("PATH", format!("{}:/usr/bin:/bin", home.path().join("own").display()))
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// Hands over its pieces one read at a time, as a pseudo-terminal does.
    struct Told(std::collections::VecDeque<Vec<u8>>);
    impl Read for Told {
        fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
            let Some(piece) = self.0.pop_front() else {
                return Ok(0);
            };
            to[..piece.len()].copy_from_slice(&piece);
            Ok(piece.len())
        }
    }

    #[test]
    fn a_frame_is_open_from_its_start_to_its_end_wherever_the_pieces_part() {
        let mut frame = Frame::default();
        for (bytes, open) in [
            (&b"plain \x1b[2J"[..], false),
            (b"\x1b[?20", false),
            (b"26h\x1b[1;1Htext\x1b[?25l", true),
            (b"\x1b[?2026", true),
            (b"l", false),
            (b"\x1b[?2026$p", false),
            (b"\x1b[?2026h\x1b[?2026l\x1b[?2026h", true),
            (b"\x1b\x1b[?2026l", false),
        ] {
            frame.scan(bytes);
            assert_eq!(frame.open, open, "{:?}", bytes.escape_ascii().to_string());
        }
    }

    /// What a program writes at once is one read; a short answer is passed
    /// on by itself, without waiting for what follows it.
    #[test]
    fn one_write_is_one_read_and_a_key_waits_for_nothing() {
        let (master, slave) = std::os::unix::net::UnixStream::pair().unwrap();
        // Something is always there to read, so only the length decides.
        (&slave).write_all(b".").unwrap();
        let taken = || {
            let more = sys::PtyMore::new(Some(std::os::fd::AsRawFd::as_raw_fd(&master)));
            Arc::new(Taken::new(more.unwrap()))
        };
        let read = |pieces: Vec<Vec<u8>>| {
            let mut from = Pieces {
                reader: Box::new(Told(pieces.into())),
                taken: taken(),
                frame: Frame::default(),
            };
            let mut to = vec![0; READ];
            let mut reads = Vec::new();
            loop {
                match from.read(&mut to).unwrap() {
                    0 => return reads,
                    n => reads.push(n),
                }
            }
        };
        let full = || vec![b'x'; PIECE_READ];
        assert_eq!(
            read(vec![full(), full(), full(), vec![b'x'; 9], b"k".to_vec()]),
            [3 * PIECE_READ + 9, 1]
        );
        assert_eq!(read(vec![b"a".to_vec(), b"b".to_vec()]), [1, 1]);
        let frame = [
            b"\x1b[?2026h".to_vec(),
            b"short".to_vec(),
            b"\x1b[?2026l".to_vec(),
        ];
        assert_eq!(read(frame.to_vec()), [21]);
    }

    /// What is still in the terminal, what the reader has in hand and what
    /// the core's thread has not drawn yet each keep a screen from counting
    /// as whole. The last look before a prompt is typed goes by the screen
    /// drawn by then, so that an agent's animation alone does not stop it.
    #[test]
    fn output_is_seen_whole_only_once_all_that_was_written_is_drawn() {
        let pair = native_pty_system().openpty(pty_size(Size(80, 24))).unwrap();
        let taken = Arc::new(Taken::new(
            sys::PtyMore::new(pair.master.as_raw_fd()).unwrap(),
        ));
        let mut from = Pieces {
            reader: pair.master.try_clone_reader().unwrap(),
            taken: taken.clone(),
            frame: Frame::default(),
        };
        let tty = pair.master.tty_name().unwrap();
        let mut program = std::fs::File::options().write(true).open(tty).unwrap();
        let mut to = vec![0; READ];
        let show = |drawn, stands| taken.show(Shown { drawn, stands });
        let (whole, steady) = (Sure::Whole, Sure::Steady);
        assert!(taken.ends_at(0), "nothing was written");
        assert!(!taken.stands(steady), "no prompt was drawn");
        program.write_all(b"prompt").unwrap();
        assert!(!taken.ends_at(0), "it waits in the terminal");
        let n = from.read(&mut to).unwrap() as u64;
        assert!(!taken.ends_at(0), "the reader has it");
        show(n, true);
        assert!(taken.ends_at(n) && taken.stands(whole), "and it was drawn");
        let hand = taken.bytes();
        assert!(!taken.ends_at(n), "the reader takes some just now");
        drop(hand);
        program.write_all(b"a spinner").unwrap();
        assert!(!taken.stands(whole), "it may be a question");
        assert!(taken.stands(steady), "the agent never stops drawing");
        let more = n + from.read(&mut to).unwrap() as u64;
        show(more, true);
        assert!(taken.stands(whole), "it was not, and more came since");
        program.write_all(b"a question").unwrap();
        show(more + from.read(&mut to).unwrap() as u64, false);
        assert!(!taken.stands(whole) && !taken.stands(steady));
    }
}
