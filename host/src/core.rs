//! The host's side of the core (design §2, §3, §12): its data folder and copy of the core, the
//! device key, start on demand, one connection per page passed through untouched, and the
//! host's own connection, which watches `glance` and makes the calls the shortcuts stand for.
use align52_proto::{
    encode_control, Auth, CallId, Control, Decoder, DeviceId, Frame, Glance, Hello, Outcome, PrefKey, PrefValue,
    QuestionId, QuestionKind, QuestionState, Register, ReplyVia, Request, Role, Secret, Set, Shortcut, Versions,
    Welcome, VERSION,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::io::{self, BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::{
    fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    process::CommandExt,
};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

/// What the host's own connection watches: `glance`, the folders, the preferences the host acts on (`Prefs`), and the
/// open questions, which the answer keys and the rule of where Align52 shows itself need to know (presence.rs).
const WATCHED: [&str; 8] =
    ["glance", "projects", "prefs", "questions", "sessions", "terminals", "agents", "dictations"];

/// The preferences the host acts on, as the core's records have them: the global keys it registers (keys.rs) and
/// whether it asks for new versions by itself (update.rs). A preference with no row is its default.
#[derive(Clone, Debug, PartialEq)]
pub struct Prefs {
    /// `capture_key`: none while it is unset, which is the system's own key.
    pub capture: Option<Shortcut>,
    speech: Option<align52_proto::SpeechBy>,
    keyed: Vec<String>,
    /// `update_checks`.
    pub checks: bool,
    /// Custom shortcut to the waiting terminal.
    pub question_key: Option<Shortcut>,
    /// The talk key belongs to the focused field inside Align52 and to global capture outside it.
    pub talk: Option<Shortcut>,
    pub theme: align52_proto::WindowTheme,
}

impl Default for Prefs {
    fn default() -> Self {
        let mut prefs = Prefs {
            speech: None,
            keyed: vec![],
            capture: None,
            checks: false,
            question_key: None,
            talk: None,
            theme: align52_proto::WindowTheme::Graphite,
        };
        for key in [PrefKey::CaptureKey, PrefKey::UpdateChecks, PrefKey::QuestionKey, PrefKey::TalkKey] {
            prefs.take(key.default());
        }
        prefs
    }
}

impl Prefs {
    /// Takes a row's value; whether the host acts on that preference.
    fn take(&mut self, value: PrefValue) -> bool {
        match value {
            PrefValue::SpeechBy(by) => {
                self.speech = by;
                return false;
            }
            PrefValue::Keys(keys) => {
                self.keyed = keys;
                return false;
            }
            PrefValue::CaptureKey(key) => self.capture = key,
            PrefValue::UpdateChecks(on) => self.checks = on,
            PrefValue::QuestionKey(key) => self.question_key = key,
            PrefValue::Theme(theme) => self.theme = theme,
            PrefValue::TalkKey(key) => self.talk = key,
            _ => return false,
        }
        true
    }
}

/// What the host's own connection hears besides `glance` and the preferences.
pub enum Heard {
    /// The open questions changed.
    Questions,
    Status(crate::tray::Status),
    Snapshot,
    Previews(Vec<(align52_proto::PreviewId, String)>, Vec<align52_proto::PreviewId>),
    /// Terminals whose rows changed: `ended` no longer run (their rows say they exited or were lost, or the rows are
    /// gone; a person's Stop and the end of a sign-in command are heard here too), `running` run, which may be again
    /// under the same id (a session resumed in its terminal). For `targets::answer`, `Answers::ending`.
    Terminals {
        ended: Vec<align52_proto::Uuid>,
        running: Vec<align52_proto::Uuid>,
    },
}

/// A connection to the core: its socket in the data folder, or on Windows its named pipe.
#[cfg(unix)]
pub type Stream = std::os::unix::net::UnixStream;
#[cfg(windows)]
pub type Stream = crate::native::Pipe;

/// A page's byte stream. Its local variant uses the original OS handle directly.
pub enum Connection {
    Local(Stream),
    Remote(crate::targets::mux::Channel),
}
impl Connection {
    pub fn try_clone(&self) -> io::Result<Self> {
        match self {
            Self::Local(s) => Ok(Self::Local(s.try_clone()?)),
            Self::Remote(c) => Ok(Self::Remote(c.clone())),
        }
    }
    pub fn shutdown(&self, how: std::net::Shutdown) -> io::Result<()> {
        match self {
            Self::Local(s) => s.shutdown(how),
            Self::Remote(c) => {
                c.close();
                Ok(())
            }
        }
    }
}
impl Read for Connection {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Local(s) => s.read(to),
            Self::Remote(c) => c.read(to),
        }
    }
}
impl Write for Connection {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        match self {
            Self::Local(s) => s.write(b),
            Self::Remote(c) => c.write(b),
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Local(s) => s.flush(),
            Self::Remote(c) => c.flush(),
        }
    }
}

// Apply the same absolute budget to local anchor requests, including time
// spent writing to the local core's socket or Windows named pipe.
fn local_write_before(stream: &mut Stream, mut bytes: &[u8], end: std::time::Instant) -> io::Result<()> {
    #[cfg(unix)]
    let previous = stream.write_timeout()?;
    let mut started = false;
    let result = (|| {
        while !bytes.is_empty() {
            let left = end.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            #[cfg(unix)]
            stream.set_write_timeout(Some(left))?;
            started = true;
            #[cfg(unix)]
            let n = stream.write(bytes)?;
            #[cfg(windows)]
            let n = stream.write_before(bytes, end)?;
            if n == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            bytes = &bytes[n..];
        }
        Ok(())
    })();
    #[cfg(unix)]
    let result = result.and(stream.set_write_timeout(previous));
    if started && result.is_err() {
        // A partially written frame makes the stream unusable for the next request.
        let _ = stream.shutdown(std::net::Shutdown::Both);
    }
    result
}

fn dial(data: &Path) -> io::Result<Stream> {
    #[cfg(unix)]
    return Stream::connect(data.join("core.sock"));
    #[cfg(windows)]
    return Stream::connect(data);
}

/// A core this app is starting, until it says it listens; or none to start any more, the app having quit first.
enum Start {
    Idle,
    Running(Child),
    Abandoned,
}

/// The core's start as the app's quit sees it. Nothing waits while holding it: the quit runs on the main thread.
struct Starting(Mutex<Start>);

impl Starting {
    const fn new() -> Starting {
        Starting(Mutex::new(Start::Idle))
    }

    /// Spawns with `spawn` unless the app has quit, outside the lock: a virus scanner can hold up a new program's
    /// first start, and the quit must not wait for it. A child spawned as the app quit is ended at once.
    fn spawn(&self, spawn: impl FnOnce() -> io::Result<Child>) -> io::Result<()> {
        let quit = || io::Error::other("the app quit before the core started");
        if self.abandoned() {
            return Err(quit());
        }
        let mut child = spawn()?;
        let mut start = self.0.lock().unwrap();
        if matches!(*start, Start::Abandoned) {
            drop(start);
            let _ = child.kill();
            let _ = child.wait();
            return Err(quit());
        }
        *start = Start::Running(child);
        Ok(())
    }

    /// The child once it said it listens, or ended, to be reaped; none when the app quit meanwhile.
    fn take(&self) -> Option<Child> {
        let mut start = self.0.lock().unwrap();
        match std::mem::replace(&mut *start, Start::Idle) {
            Start::Running(child) => Some(child),
            other => {
                *start = other;
                None
            }
        }
    }

    /// Ends a child that has not yet said it listens, and any start after this; its end is waited for elsewhere.
    fn abandon(&self) {
        let was = std::mem::replace(&mut *self.0.lock().unwrap(), Start::Abandoned);
        if let Start::Running(mut child) = was {
            let _ = child.kill();
            std::thread::spawn(move || child.wait());
        }
    }

    fn abandoned(&self) -> bool {
        matches!(*self.0.lock().unwrap(), Start::Abandoned)
    }
}

static START: Starting = Starting::new();

/// Ends a core this app started that has not yet said it listens, and any start after this: the app is quitting,
/// and no core is to start after it has gone. A core that listens already is left to idle out as always.
pub fn abandon() {
    START.abandon();
}

/// Whether the app gave up the core's start as it quit.
pub fn abandoned() -> bool {
    START.abandoned()
}

pub struct Core {
    pub data: PathBuf,
    exe: PathBuf,
    pub build: String,
    device: DeviceId,
    key: Secret,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct DeviceFile {
    device: DeviceId,
    key: Secret,
}

fn remote_device(local: DeviceId, target: align52_proto::Uuid) -> DeviceId {
    // Preserve the v7 timestamp and produce a distinct registration for two
    // descriptors which happen to reach the same runner.
    use sha2::{Digest, Sha256};
    let mut b = *local.uuid().as_bytes();
    let mut h = Sha256::new();
    h.update(b);
    h.update(target.as_bytes());
    b[6..].copy_from_slice(&h.finalize()[..10]);
    b[6] = (b[6] & 15) | 0x70;
    b[8] = (b[8] & 63) | 0x80;
    DeviceId::try_from(align52_proto::Uuid::from_bytes(b)).unwrap()
}

impl Core {
    /// Makes the data folder (0700), copies the core to its versioned executable directory, where it runs
    /// from so a later app can replace its own copy while this one runs, and loads or mints the
    /// device key.
    pub fn prepare(data: PathBuf, bundled: &Path, build: String) -> io::Result<Core> {
        if Path::new(&build).file_name() != Some(std::ffi::OsStr::new(&build)) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "The core build name must be one folder name."));
        }
        let _moving = crate::move_gate::enter(&data)?;
        #[cfg(unix)]
        {
            fs::DirBuilder::new().recursive(true).mode(0o700).create(&data)?;
            fs::set_permissions(&data, fs::Permissions::from_mode(0o700))?;
        }
        // On Windows the folder is in the person's profile, whose access list keeps others out.
        #[cfg(windows)]
        fs::create_dir_all(&data)?;
        // Two hosts opening the same folder share its core copy and device identity.
        let gate = File::options().create(true).truncate(false).write(true).open(data.join("start.lock"))?;
        gate.lock()?;
        let exe = align52_proto::install::executable_root(&data)
            .join("bin")
            .join(&build)
            .join(format!("align52{}", std::env::consts::EXE_SUFFIX));
        if !exe.exists() {
            fs::create_dir_all(exe.parent().unwrap())?;
            let partial = exe.with_extension("partial");
            fs::copy(bundled, &partial)?;
            #[cfg(unix)]
            fs::set_permissions(&partial, fs::Permissions::from_mode(0o755))?;
            // Microsoft's console travels with the core, which loads it from its own folder
            // (design §9, "Input"); there before the core is, so no core runs without it.
            #[cfg(windows)]
            for beside in ["conpty.dll", "OpenConsole.exe"] {
                let from = bundled.with_file_name(beside);
                if from.exists() {
                    fs::copy(&from, exe.with_file_name(beside))?;
                }
            }
            fs::rename(&partial, &exe)?;
        }
        let path = data.join("host-device.json");
        let device = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let minted = DeviceFile { device: DeviceId::mint(), key: Secret::mint() };
                let mut options = File::options();
                options.write(true).create(true).truncate(true);
                #[cfg(unix)]
                options.mode(0o600);
                let partial = path.with_extension("partial");
                let mut file = options.open(&partial)?;
                file.write_all(&serde_json::to_vec(&minted)?)?;
                file.sync_all()?;
                drop(file);
                fs::rename(partial, &path)?;
                minted
            }
            Err(e) => return Err(e),
        };
        Ok(Core { data, exe, build, device: device.device, key: device.key })
    }

    pub fn remote_hello(&self, target: align52_proto::Uuid, role: Role) -> io::Result<Vec<u8>> {
        use sha2::{Digest, Sha256};
        // The fixed-size inputs bind a different registration secret to each saved target.
        let mut digest = Sha256::new();
        digest.update(b"Align52 remote device v1");
        digest.update(target.as_bytes());
        digest.update(self.key.0);
        let hello = Hello {
            v: Versions(VERSION, VERSION),
            role,
            client: crate::NAME.into(),
            abilities: if role == Role::Host { vec!["host.board_forward".into()] } else { vec![] },
            auth: Some(Auth::Device {
                device: remote_device(self.device, target),
                key: Secret(digest.finalize().into()),
                register: Some(Register { name: crate::NAME.into() }),
            }),
        };
        let mut bytes = Vec::new();
        encode_control(&Control::Hello(hello), &mut bytes).map_err(io::Error::other)?;
        Ok(bytes)
    }

    /// Connects, with `start.lock` held until the caller lets it go (design §3, as
    /// core/src/client.rs does it): shared while connecting, alone to start a core.
    fn enter(&self) -> io::Result<(Stream, File)> {
        let moving = crate::move_gate::enter(&self.data)?;
        let gate = File::options().create(true).truncate(false).write(true).open(self.data.join("start.lock"))?;
        gate.lock_shared()?;
        if let Ok(stream) = dial(&self.data) {
            return Ok((stream, gate));
        }
        gate.unlock()?;
        gate.lock()?;
        drop(moving);
        if let Ok(stream) = dial(&self.data) {
            return Ok((stream, gate));
        }
        let held = File::options().create(true).truncate(false).write(true).open(self.data.join("core.lock"))?;
        match held.try_lock_shared() {
            Ok(()) => drop(held),
            Err(TryLockError::WouldBlock) => {
                return Err(io::Error::other("a core holds the folder but does not listen"));
            }
            Err(TryLockError::Error(e)) => return Err(e),
        }
        self.start()?;
        Ok((dial(&self.data)?, gate))
    }

    /// Starts `align52 serve` detached and waits for the one line it writes once it listens.
    fn start(&self) -> io::Result<()> {
        let (reader, writer) = io::pipe()?;
        let mut serve = Command::new(&self.exe);
        serve.arg("serve").arg("--data").arg(&self.data).arg("--locked");
        serve.stdin(Stdio::null()).stdout(writer.try_clone()?).stderr(writer);
        #[cfg(unix)]
        serve.process_group(0);
        #[cfg(windows)]
        crate::native::detach(&mut serve);
        START.spawn(|| serve.spawn())?;
        drop(serve);
        let mut said = String::new();
        let read = BufReader::new(reader).read_line(&mut said);
        // Reaped here when it exits, so it never lingers as a zombie of the host; ended already if the app quit.
        let Some(mut child) = START.take() else {
            return Err(io::Error::other("the app quit before the core listened"));
        };
        std::thread::spawn(move || child.wait());
        // On Windows a pipe whose other end closed is an error, not an end.
        match read {
            Err(e) if e.kind() != io::ErrorKind::BrokenPipe => return Err(e),
            _ => {}
        }
        match said.trim_end() {
            "ready" => Ok(()),
            "" => Err(io::Error::other("the core ended before it listened")),
            why => Err(io::Error::other(why.to_owned())),
        }
    }

    /// A connection that said hello as this device; the bytes read so far hold the core's
    /// answer, `welcome` or `refuse`, whole, and possibly more.
    pub fn connect(&self, role: Role, client: &str) -> io::Result<(Stream, Vec<u8>)> {
        let (mut stream, gate) = self.enter()?;
        let hello = Hello {
            v: Versions(VERSION, VERSION),
            role,
            client: client.into(),
            auth: Some(Auth::Device {
                device: self.device,
                key: self.key.clone(),
                register: Some(Register { name: crate::NAME.into() }),
            }),
            abilities: if role == Role::Host { vec!["host.board_forward".into()] } else { vec![] },
        };
        let mut bytes = Vec::new();
        encode_control(&Control::Hello(hello), &mut bytes).map_err(io::Error::other)?;
        stream.write_all(&bytes)?;
        let got = read_frame(&mut stream)?;
        drop(gate);
        Ok((stream, got))
    }
}

/// Read one wire frame without interpreting the payload. Enforce the limits before allocation.
pub(super) fn read_frame(stream: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut header = [0; 4];
    stream.read_exact(&mut header)?;
    let size = u32::from_le_bytes(header) as usize;
    if !(1..=align52_proto::MAX_FRAME).contains(&size) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "The core sent an invalid frame length."));
    }
    let mut kind = [0];
    stream.read_exact(&mut kind)?;
    if kind[0] != 0 && !(kind[0] == 1 && (5..=align52_proto::MAX_DATA_FRAME).contains(&size)) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "The core sent an invalid frame header."));
    }
    let mut frame = vec![0; 4 + size];
    frame[..4].copy_from_slice(&header);
    frame[4] = kind[0];
    stream.read_exact(&mut frame[5..])?;
    Ok(frame)
}

use align52_proto::install::is_newer;

type Waiter = Box<dyn FnOnce(Outcome) + Send>;

/// The host's own connection: `glance`, the folders the person opened, the preferences it acts on, and calls.
type BoardHandler = Box<dyn Fn(Request, u64) + Send + Sync>;

pub struct Link {
    board: Mutex<Option<BoardHandler>>,
    generation: std::sync::atomic::AtomicU64,
    /// Every project's folder, as the core has them: what `host.open` may open is inside one.
    pub board_folders: Mutex<HashMap<align52_proto::ProjectId, String>>,
    pub board_sessions: Mutex<Vec<(align52_proto::ProjectId, Value)>>,
    pub folders: Mutex<Vec<(align52_proto::ProjectId, PathBuf)>>,
    /// The preferences the host acts on, as stored.
    prefs: Mutex<Prefs>,
    /// The open questions, as the rule needs them.
    pub questions: Mutex<HashMap<QuestionId, crate::presence::Asks>>,
    writer: Mutex<Option<Connection>>,
    waiting: Mutex<HashMap<u32, Waiter>>,
    next: Mutex<u32>,
}

pub(crate) const REMOTE_ROWS: usize = 1024;
fn keep<K: std::hash::Hash + Eq, V>(
    rows: &mut HashMap<K, V>,
    key: K,
    value: V,
    limit: usize,
) -> Result<(), &'static str> {
    if rows.len() >= limit && !rows.contains_key(&key) {
        return Err("invalid_frame");
    }
    rows.insert(key, value);
    Ok(())
}

fn line(mut value: String, remote: bool) -> String {
    if remote && value.len() > align52_proto::MAX_LINE {
        value.truncate(value.floor_char_boundary(align52_proto::MAX_LINE));
    }
    value
}

impl Link {
    /// Connects, retires a compatible older core that has no terminals so this app's
    /// core starts instead, and from then on hands every `glance` to `glance`, and the preferences
    /// the host acts on to `prefs`: once the records have arrived, and whenever one of them changes.
    /// The connection is made again whenever it ends.
    pub fn start(
        core: Arc<Core>,
        glance: impl Fn(Glance) + Send + 'static,
        prefs: impl Fn(Prefs) + Send + 'static,
        heard: impl Fn(Heard) + Send + 'static,
    ) -> io::Result<Arc<Link>> {
        let link = Arc::new(Link {
            board: Default::default(),
            generation: Default::default(),
            board_folders: Default::default(),
            board_sessions: Default::default(),
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(None),
            waiting: Mutex::default(),
            next: Mutex::new(1),
        });
        let mut decoder = Decoder::new();
        let mut stream = Self::open(&core, &link, &mut decoder)?;
        let me = link.clone();
        std::thread::spawn(move || loop {
            let _ = me.read(&mut stream, &mut decoder, &glance, &prefs, &heard);
            heard(Heard::Status(crate::tray::Status::default()));
            me.writer.lock().unwrap().take();
            let waiting = std::mem::take(&mut *me.waiting.lock().unwrap());
            for (_, waiter) in waiting {
                waiter(Outcome::Err(align52_proto::Error::new(align52_proto::Code::Gone, "the core went away")));
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
            decoder = Decoder::new();
            match Self::open(&core, &me, &mut decoder) {
                Ok(s) => stream = s,
                Err(e) => eprintln!("align52-app: cannot reach the core: {e}"),
            }
        });
        Ok(link)
    }

    pub fn provider(&self, usage: &align52_proto::mux::KeyUse) -> Option<align52_core::remote_provider::Transcription> {
        use align52_core::remote_provider::Transcription;
        let prefs = self.prefs.lock().unwrap();
        match usage {
            align52_proto::mux::KeyUse::SpeechTranscription => {
                prefs.speech.clone().filter(|s| prefs.keyed.contains(&s.server)).map(Transcription)
            }
        }
    }

    pub fn remote(channel: crate::targets::mux::Channel) -> Arc<Self> {
        Self::connected(Connection::Remote(channel))
    }
    pub(crate) fn connected(writer: Connection) -> Arc<Self> {
        Arc::new(Self {
            board: Default::default(),
            generation: Default::default(),
            board_folders: Default::default(),
            board_sessions: Default::default(),
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(Some(writer)),
            waiting: Mutex::default(),
            next: Mutex::new(1),
        })
    }
    pub fn remote_subscribe(&self, ready: impl FnOnce(Outcome) + Send + 'static) {
        let mut watched = WATCHED.to_vec();
        watched.push("previews");
        self.call("sub", json!({"collections":watched}), ready);
    }
    pub fn disconnected(&self) {
        self.writer.lock().unwrap().take();
        let pending = std::mem::take(&mut *self.waiting.lock().unwrap());
        for (_, reply) in pending {
            reply(Outcome::Err(align52_proto::Error::new(align52_proto::Code::Gone, "The environment disconnected.")));
        }
    }

    fn open(core: &Core, link: &Arc<Link>, decoder: &mut Decoder) -> io::Result<Stream> {
        let mut retired = false;
        loop {
            // A retired core may still accept a connection while it exits; it ends that one
            // unanswered, so for a second after retiring a failed hello is tried again.
            let mut attempts = 0;
            let (stream, first) = loop {
                match core.connect(Role::Host, "align52-app host") {
                    Ok(connected) => break connected,
                    Err(_) if retired && attempts < 20 => {
                        attempts += 1;
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    Err(e) => return Err(e),
                }
            };
            decoder.push(&first);
            let welcome: Welcome = match decoder.next_frame().map_err(io::Error::other)? {
                Some(Frame::Control(Control::Welcome(w))) => w,
                other => return Err(io::Error::other(format!("the core refused: {other:?}"))),
            };
            {
                let mut writer = link.writer.lock().unwrap();
                link.generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                *writer = Some(Connection::Local(stream.try_clone()?));
            }
            // A snapshot holds only the preferences that are stored, and only the questions open now.
            *link.prefs.lock().unwrap() = Prefs::default();
            link.questions.lock().unwrap().clear();
            link.folders.lock().unwrap().clear();
            link.board_folders.lock().unwrap().clear();
            link.board_sessions.lock().unwrap().clear();
            // Design §3: only a strictly newer host may ask for retirement.
            // An incompatible peer still answers bootstrap calls while its sessions finish.
            if !retired
                && is_newer(&core.build, &welcome.build)
                && !link.use_until_idle(&mut stream.try_clone()?, decoder)?
            {
                retired = true;
                *decoder = Decoder::new();
                continue;
            }
            if welcome.v == VERSION {
                link.call("sub", json!({"collections": WATCHED}), |_| {});
            }
            return Ok(stream);
        }
    }

    pub(super) fn use_until_idle(&self, stream: &mut impl Read, decoder: &mut Decoder) -> io::Result<bool> {
        // Only the core can decide that its last terminal has ended. Another
        // window can start a terminal between any two calls from this host.
        let probe = self
            .wait(stream, decoder, "core.retire", json!({"when": "idle"}))
            .and_then(|_| self.wait(stream, decoder, "core.status", json!({})));
        match probe {
            Ok(_) => Ok(true),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::UnexpectedEof
                        | io::ErrorKind::ConnectionReset
                        | io::ErrorKind::BrokenPipe
                        | io::ErrorKind::NotConnected
                ) =>
            {
                Ok(false)
            }
            Err(e) => Err(e),
        }
    }

    /// A call answered on this thread, before the reader runs.
    fn wait(&self, stream: &mut impl Read, decoder: &mut Decoder, name: &str, args: Value) -> io::Result<Value> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.call(name, args, move |o| {
            let _ = tx.send(o);
        });
        let mut buf = [0u8; 16 << 10];
        loop {
            while let Some(frame) = decoder.next_frame().map_err(io::Error::other)? {
                if let Frame::Control(Control::Reply(r)) = frame {
                    let waiter = self.waiting.lock().unwrap().remove(&r.id.0);
                    if let Some(w) = waiter {
                        w(r.outcome)
                    }
                }
            }
            if let Ok(outcome) = rx.try_recv() {
                return match outcome {
                    Outcome::Ok(v) => Ok(v),
                    Outcome::Err(e) if e.code == align52_proto::Code::Gone => {
                        Err(io::Error::new(io::ErrorKind::NotConnected, e.message))
                    }
                    Outcome::Err(e) => Err(io::Error::other(e.message)),
                };
            }
            match stream.read(&mut buf)? {
                0 => return Err(io::ErrorKind::UnexpectedEof.into()),
                n => decoder.push(&buf[..n]),
            }
        }
    }

    pub(super) fn read(
        &self,
        stream: &mut impl Read,
        decoder: &mut Decoder,
        glance: &impl Fn(Glance),
        prefs: &impl Fn(Prefs),
        heard: &impl Fn(Heard),
    ) -> Result<(), &'static str> {
        let remote = matches!(*self.writer.lock().unwrap(), Some(Connection::Remote(_)));
        let limit = if remote { REMOTE_ROWS } else { usize::MAX };
        let mut previews = HashMap::new();
        // “The workspace”. Count a terminal once, even if two prompts share it.
        let mut sessions = HashMap::new();
        let mut board_rows = HashMap::new();
        let mut agents = HashMap::new();
        let mut projects = HashMap::new();
        let mut levels = HashMap::new();
        let mut last_status = None;
        let mut running = HashMap::new();
        let mut latest: Option<Glance> = None;
        let mut sent = None;
        let mut buf = vec![0u8; 64 << 10];
        loop {
            loop {
                match decoder.next_frame() {
                    Ok(Some(Frame::Control(Control::Call(r)))) if r.name == "host.board_forward" => {
                        if let Some(f) = self.board.lock().unwrap().as_ref() {
                            f(r, self.generation.load(std::sync::atomic::Ordering::SeqCst));
                        }
                    }
                    Ok(Some(Frame::Control(Control::Reply(r)))) => {
                        let waiter = self.waiting.lock().unwrap().remove(&r.id.0);
                        if let Some(w) = waiter {
                            w(r.outcome)
                        }
                    }
                    Ok(Some(Frame::Control(Control::Change(c)))) => {
                        // The preferences are known once a snapshot is whole, stored or not, and anew when a row
                        // the host acts on changes.
                        let snapshot = c.snap && !c.more;
                        let mut changed = snapshot;
                        let mut asked = false;
                        let mut affects_tray = !remote;
                        let mut sessions_changed = snapshot;
                        for set in c.sets {
                            affects_tray |= matches!(
                                &set,
                                Set::Glance { .. }
                                    | Set::Sessions(_)
                                    | Set::Terminals(_)
                                    | Set::Questions(_)
                                    | Set::Dictations(_)
                                    | Set::Agents(_)
                                    | Set::Projects(_)
                            );
                            match set {
                                Set::Prefs(rows) if !remote => {
                                    let mut stored = self.prefs.lock().unwrap();
                                    for key in rows.del {
                                        changed |= stored.take(key.default());
                                    }
                                    for pref in rows.put {
                                        changed |= stored.take(pref.value);
                                    }
                                }
                                Set::Glance { put } => latest = put.into_iter().last(),
                                Set::Sessions(rows) => {
                                    sessions_changed = true;
                                    for id in rows.del {
                                        sessions.remove(&id.uuid().to_string());
                                        board_rows.remove(&id);
                                    }
                                    for row in rows.put {
                                        if row.state != align52_proto::SessionState::Ended {
                                            keep(
                                                &mut board_rows,
                                                row.id,
                                                (
                                                    row.project_id,
                                                    row.terminal_id,
                                                    json!({"id":row.id,"terminal":row.terminal_id,"agent":line(row.agent.clone(),remote),"name":row.name.map(|name| line(name, remote)),"state":row.state}),
                                                ),
                                                limit,
                                            )?;
                                        } else {
                                            board_rows.remove(&row.id);
                                        }
                                        keep(
                                            &mut sessions,
                                            row.id.uuid().to_string(),
                                            (row.terminal_id, row.project_id, line(row.agent, remote)),
                                            limit,
                                        )?;
                                    }
                                }
                                Set::Terminals(rows) => {
                                    sessions_changed = true;
                                    let (mut ended, mut runs) = (Vec::new(), Vec::new());
                                    for id in rows.del {
                                        running.remove(&id);
                                        ended.push(id.uuid());
                                    }
                                    for row in rows.put {
                                        if row.state == align52_proto::TerminalState::Running {
                                            keep(&mut running, row.id, (), limit)?;
                                            runs.push(row.id.uuid());
                                        } else {
                                            running.remove(&row.id);
                                            ended.push(row.id.uuid());
                                        }
                                    }
                                    if !ended.is_empty() || !runs.is_empty() {
                                        heard(Heard::Terminals { ended, running: runs });
                                    }
                                }
                                Set::Questions(rows) => {
                                    let mut open = self.questions.lock().unwrap();
                                    for id in rows.del {
                                        open.remove(&id);
                                    }
                                    for q in rows.put {
                                        if q.state != QuestionState::Open || q.session_id.is_none() {
                                            open.remove(&q.id);
                                            continue;
                                        }
                                        let asks = crate::presence::Asks {
                                            target: None,
                                            id: q.id.uuid().to_string(),
                                            session: q.session_id.map(|s| s.uuid().to_string()),
                                            prompt: line(q.prompt, remote),
                                            terminal: q.reply_via == ReplyVia::Terminal,
                                            confirm: q.kind == QuestionKind::Confirm,
                                        };
                                        keep(&mut open, q.id, asks, limit)?;
                                    }
                                    asked = true;
                                }
                                Set::Dictations(rows) => {
                                    for id in rows.del {
                                        levels.remove(&id);
                                    }
                                    for row in rows.put {
                                        if row.phase == align52_proto::DictationPhase::Recording {
                                            keep(&mut levels, row.id, row.level, limit)?;
                                        } else {
                                            levels.remove(&row.id);
                                        }
                                    }
                                }
                                Set::Agents(rows) => {
                                    for id in rows.del {
                                        agents.remove(&id);
                                    }
                                    for row in rows.put {
                                        if remote && row.id.len() > align52_proto::MAX_LINE {
                                            return Err("invalid_frame");
                                        }
                                        keep(&mut agents, row.id, line(row.name, remote), limit)?;
                                    }
                                }
                                Set::Previews(rows) => {
                                    if remote {
                                        for id in &rows.del {
                                            previews.remove(id);
                                        }
                                        for p in &rows.put {
                                            if p.target.len() > align52_proto::MAX_LINE {
                                                return Err("invalid_frame");
                                            }
                                            keep(&mut previews, p.id, (), limit)?;
                                        }
                                    }
                                    heard(Heard::Previews(
                                        rows.put.into_iter().map(|p| (p.id, p.target)).collect(),
                                        rows.del,
                                    ));
                                }
                                Set::Projects(rows) => {
                                    for id in &rows.del {
                                        projects.remove(id);
                                    }
                                    for row in &rows.put {
                                        keep(&mut projects, row.id, line(row.name.clone(), remote), limit)?;
                                    }
                                    {
                                        let mut folders = self.board_folders.lock().unwrap();
                                        for id in &rows.del {
                                            folders.remove(id);
                                        }
                                        for p in &rows.put {
                                            if p.open && p.folder.len() <= 32768 && !p.folder.contains('\0') {
                                                keep(&mut folders, p.id, p.folder.clone(), limit)?;
                                            } else {
                                                folders.remove(&p.id);
                                            }
                                        }
                                    }
                                    // Only laptop paths participate in local file authorization.
                                    if remote {
                                        continue;
                                    }
                                    let mut folders = self.folders.lock().unwrap();
                                    folders.retain(|(id, _)| {
                                        !rows.del.contains(id) && rows.put.iter().all(|p| p.id != *id)
                                    });
                                    folders.extend(rows.put.into_iter().map(|p| (p.id, p.folder.into())));
                                }
                                _ => {}
                            }
                        }
                        if sessions_changed {
                            *self.board_sessions.lock().unwrap() = board_rows
                                .values()
                                .filter(|(_, terminal, _)| terminal.is_some_and(|id| running.contains_key(&id)))
                                .map(|(project, _, row)| (*project, row.clone()))
                                .collect();
                        }
                        if let Some(mut facts) = latest.clone().filter(|_| affects_tray) {
                            let open = self.questions.lock().unwrap();
                            let mut terminals = open
                                .iter()
                                .filter_map(|(id, q)| {
                                    let (terminal, project, agent) = sessions.get(q.session.as_ref()?)?;
                                    let terminal = (*terminal)?;
                                    running.contains_key(&terminal).then(|| {
                                        (
                                            *id,
                                            terminal,
                                            crate::tray::Prompt::new(
                                                terminal.uuid().to_string(),
                                                agents.get(agent).unwrap_or(agent),
                                                projects.get(project).map_or("Scratch", String::as_str),
                                                &q.prompt,
                                            ),
                                        )
                                    })
                                })
                                .collect::<Vec<_>>();
                            terminals.sort_by_key(|(id, ..)| id.uuid());
                            if !terminals.iter().any(|(id, ..)| Some(*id) == facts.question) {
                                facts.question = terminals.iter().map(|(q, ..)| *q).min_by_key(|q| q.uuid());
                            }
                            let mut seen = std::collections::HashSet::new();
                            let mut prompts: Vec<_> =
                                terminals.into_iter().filter_map(|(_, t, p)| seen.insert(t).then_some(p)).collect();
                            if remote {
                                for p in &mut prompts {
                                    p.label = line(std::mem::take(&mut p.label), true);
                                }
                            }
                            facts.needs_you = prompts.len() as u32;
                            let status = crate::tray::Status { prompts, level: levels.values().max().copied() };
                            if last_status.as_ref() != Some(&status) {
                                last_status = Some(status.clone());
                                heard(Heard::Status(status));
                            }
                            drop(open);
                            if sent.as_ref() != Some(&facts) {
                                sent = Some(facts.clone());
                                glance(facts);
                            }
                        }
                        if snapshot {
                            heard(Heard::Snapshot);
                        }
                        if changed {
                            prefs(self.prefs.lock().unwrap().clone());
                        }
                        if asked {
                            heard(Heard::Questions);
                        }
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => return Err("invalid_frame"),
                }
            }
            match stream.read(&mut buf) {
                Ok(0) | Err(_) => return Ok(()),
                Ok(n) => decoder.push(&buf[..n]),
            }
        }
    }

    pub fn on_board(&self, f: impl Fn(Request, u64) + Send + Sync + 'static) {
        *self.board.lock().unwrap() = Some(Box::new(f));
    }
    pub(crate) fn same_generation(&self, generation: u64) -> bool {
        self.generation.load(std::sync::atomic::Ordering::SeqCst) == generation
    }
    fn send_call_frame(&self, bytes: &[u8], deadline: Option<std::time::Instant>, generation: Option<u64>) -> bool {
        let mut writer = if let Some(end) = deadline {
            loop {
                match self.writer.try_lock() {
                    Ok(writer) => break writer,
                    Err(std::sync::TryLockError::WouldBlock) if std::time::Instant::now() < end => {
                        std::thread::sleep(std::time::Duration::from_millis(2))
                    }
                    Err(_) => return false,
                }
            }
        } else {
            self.writer.lock().unwrap()
        };
        if deadline.is_some_and(|end| std::time::Instant::now() >= end)
            || generation.is_some_and(|g| !self.same_generation(g))
        {
            return false;
        }
        match (writer.as_mut(), deadline) {
            (Some(Connection::Remote(channel)), Some(end)) => channel.write_before(bytes, end).is_ok(),
            (Some(Connection::Local(stream)), Some(end)) => local_write_before(stream, bytes, end).is_ok(),
            (Some(w), _) => w.write_all(bytes).is_ok(),
            (None, _) => false,
        }
    }
    pub fn board_reply(&self, generation: u64, reply: align52_proto::Reply) {
        let mut bytes = Vec::new();
        if encode_control(&Control::Reply(reply), &mut bytes).is_err() {
            return;
        }
        let end = std::time::Instant::now() + std::time::Duration::from_secs(15);
        self.send_call_frame(&bytes, Some(end), Some(generation));
    }
    /// Sends a call; `then` gets its outcome on the reader's thread.
    pub fn call(&self, name: &str, args: Value, then: impl FnOnce(Outcome) + Send + 'static) {
        self.tracked_call(name, args, None, then);
    }
    pub(super) fn cancel_waiter(&self, id: u32) {
        self.waiting.lock().unwrap().remove(&id);
    }
    pub(super) fn tracked_call(
        &self,
        name: &str,
        args: Value,
        deadline: Option<std::time::Instant>,
        then: impl FnOnce(Outcome) + Send + 'static,
    ) -> u32 {
        let id = {
            let mut next = self.next.lock().unwrap();
            *next = next.wrapping_add(1).max(1);
            *next
        };
        let request = Control::Call(Request { id: CallId(id), name: name.into(), args });
        let mut bytes = Vec::new();
        self.waiting.lock().unwrap().insert(id, Box::new(then));
        let sent = encode_control(&request, &mut bytes).is_ok() && self.send_call_frame(&bytes, deadline, None);
        if let Some(then) = (!sent).then(|| self.waiting.lock().unwrap().remove(&id)).flatten() {
            then(Outcome::Err(align52_proto::Error::new(align52_proto::Code::Gone, "no core connection")))
        }
        id
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[cfg(unix)]
    #[test]
    fn board_timeout_releases_its_waiter_with_the_connection_still_open() {
        let (writer, mut peer) = std::os::unix::net::UnixStream::pair().unwrap();
        let link = Link::connected(Connection::Local(writer));
        let result = crate::targets::timed_call(&link, "remote.board_apply", Value::Null, Duration::ZERO);
        assert!(matches!(result, Outcome::Err(_)));
        assert!(link.waiting.lock().unwrap().is_empty());
        peer.set_nonblocking(true).unwrap();
        assert_eq!(peer.read(&mut [0]).unwrap_err().kind(), io::ErrorKind::WouldBlock);
    }
    #[test]
    fn host_preparation_and_reconnect_both_refuse_an_interrupted_move() {
        let root = align52_test_folder::root().join(format!("tt-unfinished-{}", DeviceId::mint().uuid()));
        fs::create_dir(&root).unwrap();
        let from = root.join("from");
        let to = root.join("to");
        let bundle = root.join("bundle");
        fs::write(&bundle, "unused").unwrap();
        let host = Core::prepare(from.clone(), &bundle, "fixture".into()).unwrap();
        let journal = serde_json::to_vec(&[(&from, &to)]).unwrap();
        for path in [&from, &to] {
            fs::write(crate::move_gate::journal(path).unwrap(), &journal).unwrap();
        }
        assert!(host.enter().err().unwrap().to_string().contains("Finish the interrupted data move"));
        assert!(Core::prepare(to.clone(), &bundle, "fixture".into()).err().unwrap().to_string().contains("move-data"));
        assert!(!to.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn two_hosts_preparing_the_same_folder_share_one_complete_identity_and_core() {
        let root = align52_test_folder::root().join(format!("tt-prepare-{}", DeviceId::mint().uuid()));
        fs::create_dir(&root).unwrap();
        let bundled = root.join("bundle");
        let bytes = vec![b'x'; 1 << 20];
        fs::write(&bundled, &bytes).unwrap();
        let data = root.join("data");
        let barrier = std::sync::Barrier::new(6);
        let cores = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        Core::prepare(data.clone(), &bundled, "fixture".into())
                    })
                })
                .collect();
            jobs.into_iter().map(|j| j.join().unwrap()).collect::<io::Result<Vec<_>>>()
        })
        .unwrap();
        assert!(cores.iter().all(|c| c.device == cores[0].device && c.key == cores[0].key));
        assert_eq!(fs::read(&cores[0].exe).unwrap(), bytes);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn bootstrap_rejects_impossible_lengths_and_leaves_following_bytes_in_the_stream() {
        for size in [0, align52_proto::MAX_FRAME as u32 + 1, u32::MAX] {
            assert_eq!(read_frame(&mut size.to_le_bytes().as_slice()).unwrap_err().kind(), io::ErrorKind::InvalidData);
        }
        for (size, kind) in [(1_u32, 99_u8), (4, 1), (align52_proto::MAX_DATA_FRAME as u32 + 1, 1)] {
            let mut input = size.to_le_bytes().to_vec();
            input.push(kind);
            assert_eq!(read_frame(&mut input.as_slice()).unwrap_err().kind(), io::ErrorKind::InvalidData);
        }
        let bytes = [2, 0, 0, 0, 0, 42, 2, 0, 0, 0, 0, 43];
        let mut stream = &bytes[..];
        assert_eq!(read_frame(&mut stream).unwrap(), bytes[..6]);
        assert_eq!(read_frame(&mut stream).unwrap(), bytes[6..]);
    }

    #[test]
    fn a_build_name_cannot_copy_a_core_outside_its_folder() {
        let root = align52_test_folder::root().join(format!("tt-bad-build-{}", DeviceId::mint().uuid()));
        for name in ["", "..", "../other", "/absolute", "./nested"] {
            let e = Core::prepare(root.join("data"), &root, name.into()).err().unwrap();
            assert_eq!(e.kind(), io::ErrorKind::InvalidInput, "{name}");
            assert!(!root.exists());
        }
    }

    #[test]
    fn retirement_requires_a_strictly_later_release() {
        assert!(is_newer("2.10.0+a", "2.9.99+b"));
        for (host, core) in [
            ("2.9.0+a", "2.10.0+b"),
            ("2.9.0+a", "2.9.0+b"),
            ("2.9.0+a", "2.9.0+a"),
            ("local", "2.0.0+b"),
            ("2.0.0+a", "local"),
            ("unknown", "unknown"),
        ] {
            assert!(!is_newer(host, core));
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_older_window_subscribes_to_a_newer_core_without_requesting_retirement() {
        let root = align52_test_folder::root().join(format!("tt-b-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let bundled = root.join("bundle");
        fs::write(&bundled, "unused").unwrap();
        let core = Core::prepare(root.join("data"), &bundled, "2.9.0+aaa".into()).unwrap();
        let listener = std::os::unix::net::UnixListener::bind(core.data.join("core.sock")).unwrap();
        let peer = std::thread::spawn(move || {
            for version in [VERSION, 0] {
                let (mut stream, _) = listener.accept().unwrap();
                let frame = |s: &mut Stream| -> io::Result<Option<Frame>> {
                    let mut d = Decoder::new();
                    d.push(&read_frame(s)?);
                    d.next_frame().map_err(io::Error::other)
                };
                assert!(matches!(frame(&mut stream).unwrap(), Some(Frame::Control(Control::Hello(_)))));
                let welcome = Welcome {
                    v: version,
                    core: align52_proto::CoreId::mint(),
                    build: "2.10.0+bbb".into(),
                    identity: align52_proto::Identity::Device,
                    calls: vec![],
                };
                let mut out = Vec::new();
                encode_control(&Control::Welcome(welcome), &mut out).unwrap();
                stream.write_all(&out).unwrap();
                if version == VERSION {
                    let Some(Frame::Control(Control::Call(call))) = frame(&mut stream).unwrap() else {
                        panic!("missing call")
                    };
                    assert_eq!(call.name, "sub");
                } else {
                    assert_eq!(frame(&mut stream).unwrap_err().kind(), io::ErrorKind::UnexpectedEof);
                }
            }
        });
        for _ in 0..2 {
            let link = Arc::new(Link {
                board: Default::default(),
                generation: Default::default(),
                board_folders: Default::default(),
                board_sessions: Default::default(),
                folders: Mutex::default(),
                prefs: Mutex::default(),
                questions: Mutex::default(),
                writer: Mutex::default(),
                waiting: Mutex::default(),
                next: Mutex::new(1),
            });
            Link::open(&core, &link, &mut Decoder::new()).unwrap();
        }
        peer.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_update_preserves_work_started_while_two_windows_connect() {
        let (mut stream, mut peer) = Stream::pair().unwrap();
        let link = Link {
            board: Default::default(),
            generation: Default::default(),
            board_folders: Default::default(),
            board_sessions: Default::default(),
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(Some(Connection::Local(stream.try_clone().unwrap()))),
            waiting: Mutex::default(),
            next: Mutex::new(1),
        };
        let worker = std::thread::spawn(move || {
            let mut decoder = Decoder::new();
            let mut buf = [0; 4096];
            let mut retiring = false;
            loop {
                let n = peer.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                decoder.push(&buf[..n]);
                while let Some(Frame::Control(Control::Call(call))) = decoder.next_frame().unwrap() {
                    let answer = match call.name.as_str() {
                        // Another window starts work immediately after the first count.
                        "core.status" => json!({"terminals": usize::from(retiring)}),
                        "core.retire" => {
                            assert_eq!(call.args["when"], "idle", "an earlier count cannot authorise ending work");
                            retiring = true;
                            Value::Null
                        }
                        _ => panic!("unexpected call {}", call.name),
                    };
                    let mut out = Vec::new();
                    encode_control(
                        &Control::Reply(align52_proto::Reply { id: call.id, outcome: Outcome::Ok(answer) }),
                        &mut out,
                    )
                    .unwrap();
                    peer.write_all(&out).unwrap();
                }
            }
            assert!(retiring);
        });
        let stays = link.use_until_idle(&mut stream, &mut Decoder::new());
        drop(link);
        drop(stream);
        worker.join().unwrap();
        assert!(stays.unwrap());
    }

    /// A connection of the test's own to the core of `core`'s folder, as the host's device, started from `core`'s copy
    /// where none runs; a call on it.
    fn ask(core: &Core, name: &str, args: Value) -> io::Result<Value> {
        let (mut stream, first) = core.connect(Role::Host, "test")?;
        let link = Link {
            board: Default::default(),
            generation: Default::default(),
            board_folders: Default::default(),
            board_sessions: Default::default(),
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(Some(Connection::Local(stream.try_clone()?))),
            waiting: Mutex::default(),
            next: Mutex::new(1),
        };
        let mut decoder = Decoder::new();
        decoder.push(&first);
        decoder.next_frame().map_err(io::Error::other)?;
        link.wait(&mut stream, &mut decoder, name, args)
    }

    /// What `link`'s core answers to a call, within ten seconds.
    fn answer(link: &Link, name: &str, args: Value) -> Option<Value> {
        let (tx, rx) = std::sync::mpsc::channel();
        link.call(name, args, move |o| {
            let _ = tx.send(o);
        });
        match rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Outcome::Ok(value)) => Some(value),
            _ => None,
        }
    }

    /// Use the same isolated core as the page lanes when running the Review proof.
    fn bundled() -> Option<PathBuf> {
        if let Some(executable) = std::env::var_os("ALIGN52_FIXTURE_CORE") {
            return Some(PathBuf::from(executable));
        }
        let name = format!("align52-{}{}", env!("TAURI_ENV_TARGET_TRIPLE"), std::env::consts::EXE_SUFFIX);
        let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries").join(name);
        core.exists().then_some(core)
    }

    /// A core the test started, ended with the test.
    struct Started(Child);

    impl Drop for Started {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// An update over a core that keeps a terminal (design §3): a core of another build, left running on the folder
    /// with a terminal at work, meets this app's host. The host uses it while the terminal runs, and the terminal runs
    /// on; once it has ended that core goes, and the host starts this app's. Both are the bundled core here, this app's
    /// build named another than the one the core says, so this app's own core is retired once more as it starts.
    #[test]
    fn a_core_of_another_build_keeps_its_terminals_and_retires_once_they_have_ended() {
        let bundled = bundled().expect("Build the bundled core before testing the host (host/scripts/build-core.sh).");
        let data = align52_test_folder::root().join(format!("align52-host-update-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let core = Arc::new(Core::prepare(data.clone(), &bundled, "99999.0.0+fixture".into()).unwrap());
        let mut serve = Command::new(&bundled);
        serve.arg("serve").arg("--data").arg(&data).stdout(Stdio::piped());
        let mut earlier = Started(serve.spawn().unwrap());
        let mut ready = String::new();
        BufReader::new(earlier.0.stdout.take().unwrap()).read_line(&mut ready).unwrap();
        assert_eq!(ready.trim_end(), "ready");
        let terminal = align52_proto::TerminalId::mint();
        let lasting = if cfg!(windows) { json!(["ping", "-n", "60", "127.0.0.1"]) } else { json!(["sleep", "60"]) };
        let open = json!({"id": terminal, "start": {"argv": lasting}, "cols": 80, "rows": 24, "credit": 65536});
        ask(&core, "terminal.open", open).unwrap();
        let before = ask(&core, "core.status", json!({})).unwrap();
        assert_eq!(before["terminals"], 1);

        let link = Link::start(core, |_| {}, |_| {}, |_| {}).unwrap();
        // The terminal keeps its core: the host uses it, and it does not end.
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(answer(&link, "core.status", json!({})), Some(before));
        assert!(earlier.0.try_wait().unwrap().is_none(), "the earlier core runs on with its terminal");

        // A project that vanished while disconnected is absent from the new snapshot.
        let missing = align52_proto::ProjectId::mint();
        link.folders.lock().unwrap().push((missing, data.join("old-project")));

        // Once its last terminal has ended the earlier core goes, and the host has this app's.
        assert!(answer(&link, "terminal.stop", json!({"id": terminal})).is_some());
        let asked = Instant::now();
        while earlier.0.try_wait().unwrap().is_none() {
            assert!(asked.elapsed() < Duration::from_secs(10), "the earlier core still runs, with no terminal");
            std::thread::sleep(Duration::from_millis(50));
        }
        let after = loop {
            match answer(&link, "core.status", json!({})) {
                Some(status) => break status,
                None => assert!(asked.elapsed() < Duration::from_secs(20), "the host has no core"),
            }
        };
        assert_eq!(after["terminals"], 0);
        assert!(link.folders.lock().unwrap().iter().all(|(id, _)| *id != missing));
        // No core starts after this one.
        abandon();
        let _ = answer(&link, "core.retire", json!({"when": "now"}));
        let _ = fs::remove_dir_all(&data);
    }

    /// A program that runs until it is ended.
    fn lasting() -> io::Result<Child> {
        #[cfg(unix)]
        return Command::new("sleep").arg("30").spawn();
        #[cfg(windows)]
        return Command::new("ping").args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).spawn();
    }

    #[test]
    fn the_quit_never_waits_for_a_spawn_under_way_and_ends_what_it_spawned() {
        let starting = Arc::new(Starting::new());
        let spawned = Arc::new(Mutex::new(None));
        let (s, made) = (starting.clone(), spawned.clone());
        // A spawn the system holds up, as a virus scanner does a new program's first start.
        let spawning = std::thread::spawn(move || {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(1500));
                let child = lasting()?;
                *made.lock().unwrap() = Some(child.id());
                Ok(child)
            })
        });
        std::thread::sleep(Duration::from_millis(200));
        let asked = Instant::now();
        starting.abandon();
        let waited = asked.elapsed();
        assert!(waited < Duration::from_millis(500), "the quit waited {waited:?} for the spawn");
        assert!(spawning.join().unwrap().is_err(), "a start after the quit goes on");
        assert!(starting.abandoned() && starting.take().is_none());
        // What the spawn made after the quit was ended, and reaped.
        #[cfg(unix)]
        {
            let pid = spawned.lock().unwrap().expect("the spawn ran");
            let alive = Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status();
            assert!(!alive.unwrap().success(), "process {pid} runs on");
        }
    }
}
