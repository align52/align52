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
    /// `update_checks`.
    pub checks: bool,
    /// `question_key`, `yes_key`, `no_key`, in the order of `AnswerKey::ALL`: none for this system's own.
    pub answers: [Option<Shortcut>; 3],
    /// The talk key belongs to the focused field inside Align52 and to global capture outside it.
    pub talk: Option<Shortcut>,
}

impl Default for Prefs {
    fn default() -> Self {
        let mut prefs = Prefs { capture: None, checks: false, answers: [None, None, None], talk: None };
        for key in [
            PrefKey::CaptureKey,
            PrefKey::UpdateChecks,
            PrefKey::QuestionKey,
            PrefKey::YesKey,
            PrefKey::NoKey,
            PrefKey::TalkKey,
        ] {
            prefs.take(key.default());
        }
        prefs
    }
}

impl Prefs {
    /// Takes a row's value; whether the host acts on that preference.
    fn take(&mut self, value: PrefValue) -> bool {
        match value {
            PrefValue::CaptureKey(key) => self.capture = key,
            PrefValue::UpdateChecks(on) => self.checks = on,
            PrefValue::QuestionKey(key) => self.answers[0] = key,
            PrefValue::YesKey(key) => self.answers[1] = key,
            PrefValue::NoKey(key) => self.answers[2] = key,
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
}

/// A connection to the core: its socket in the data folder, or on Windows its named pipe.
#[cfg(unix)]
pub type Stream = std::os::unix::net::UnixStream;
#[cfg(windows)]
pub type Stream = crate::native::Pipe;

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
                return Err(io::Error::other("a core holds the folder but does not listen"))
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
            abilities: Vec::new(),
        };
        let mut bytes = Vec::new();
        encode_control(&Control::Hello(hello), &mut bytes).map_err(io::Error::other)?;
        stream.write_all(&bytes)?;
        let got = first_frame(&mut stream)?;
        drop(gate);
        Ok((stream, got))
    }
}

/// Read the bootstrap frame without trusting an unchecked length or losing
/// the next frame. A normal connection reads the rest from the same stream.
fn first_frame(stream: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut header = [0; 4];
    stream.read_exact(&mut header)?;
    let size = u32::from_le_bytes(header) as usize;
    if !(1..=align52_proto::MAX_FRAME).contains(&size) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "The core sent an invalid welcome length."));
    }
    let mut frame = vec![0; 4 + size];
    frame[..4].copy_from_slice(&header);
    stream.read_exact(&mut frame[4..])?;
    Ok(frame)
}

/// Design §3 orders the three release numbers. Two fingerprints of the
/// same version, or an unfamiliar build name, cannot authorise retirement.
fn is_newer(host: &str, running: &str) -> bool {
    fn version(build: &str) -> Option<[u64; 3]> {
        let (version, identity) = build.split_once('+')?;
        if identity.is_empty() {
            return None;
        }
        let mut fields = version.split('.');
        let triple = [fields.next()?.parse().ok()?, fields.next()?.parse().ok()?, fields.next()?.parse().ok()?];
        fields.next().is_none().then_some(triple)
    }
    matches!((version(host), version(running)), (Some(host), Some(core)) if host > core)
}

type Waiter = Box<dyn FnOnce(Outcome) + Send>;

/// The host's own connection: `glance`, the folders the person opened, the preferences it acts on, and calls.
pub struct Link {
    /// Every project's folder, as the core has them: what `host.open` may open is inside one.
    pub folders: Mutex<Vec<(align52_proto::ProjectId, PathBuf)>>,
    /// The preferences the host acts on, as stored.
    prefs: Mutex<Prefs>,
    /// The open questions, as the rule needs them.
    pub questions: Mutex<HashMap<QuestionId, crate::presence::Asks>>,
    writer: Mutex<Option<Stream>>,
    waiting: Mutex<HashMap<u32, Waiter>>,
    next: Mutex<u32>,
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
            me.read(&mut stream, &mut decoder, &glance, &prefs, &heard);
            heard(Heard::Status(crate::tray::Status::default()));
            me.writer.lock().unwrap().take();
            for (_, waiter) in me.waiting.lock().unwrap().drain() {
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
            *link.writer.lock().unwrap() = Some(stream.try_clone()?);
            // A snapshot holds only the preferences that are stored, and only the questions open now.
            *link.prefs.lock().unwrap() = Prefs::default();
            link.questions.lock().unwrap().clear();
            link.folders.lock().unwrap().clear();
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

    fn use_until_idle(&self, stream: &mut Stream, decoder: &mut Decoder) -> io::Result<bool> {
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
    fn wait(&self, stream: &mut Stream, decoder: &mut Decoder, name: &str, args: Value) -> io::Result<Value> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.call(name, args, move |o| {
            let _ = tx.send(o);
        });
        let mut buf = [0u8; 16 << 10];
        loop {
            while let Some(frame) = decoder.next_frame().map_err(io::Error::other)? {
                if let Frame::Control(Control::Reply(r)) = frame {
                    if let Some(w) = self.waiting.lock().unwrap().remove(&r.id.0) {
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

    fn read(
        &self,
        stream: &mut Stream,
        decoder: &mut Decoder,
        glance: &impl Fn(Glance),
        prefs: &impl Fn(Prefs),
        heard: &impl Fn(Heard),
    ) {
        // “The workspace”. Count a terminal once, even if two prompts share it.
        let mut sessions = HashMap::new();
        let mut agents = HashMap::new();
        let mut projects = HashMap::new();
        let mut levels = HashMap::new();
        let mut last_status = None;
        let mut running = std::collections::HashSet::new();
        let mut latest: Option<Glance> = None;
        let mut sent = None;
        let mut buf = vec![0u8; 64 << 10];
        loop {
            loop {
                match decoder.next_frame() {
                    Ok(Some(Frame::Control(Control::Reply(r)))) => {
                        if let Some(w) = self.waiting.lock().unwrap().remove(&r.id.0) {
                            w(r.outcome)
                        }
                    }
                    Ok(Some(Frame::Control(Control::Change(c)))) => {
                        // The preferences are known once a snapshot is whole, stored or not, and anew when a row
                        // the host acts on changes.
                        let mut changed = c.snap && !c.more;
                        let mut asked = false;
                        for set in c.sets {
                            match set {
                                Set::Prefs(rows) => {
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
                                    for id in rows.del {
                                        sessions.remove(&id.uuid().to_string());
                                    }
                                    for row in rows.put {
                                        sessions.insert(
                                            row.id.uuid().to_string(),
                                            (row.terminal_id, row.project_id, row.agent),
                                        );
                                    }
                                }
                                Set::Terminals(rows) => {
                                    for id in rows.del {
                                        running.remove(&id);
                                    }
                                    for row in rows.put {
                                        if row.state == align52_proto::TerminalState::Running {
                                            running.insert(row.id);
                                        } else {
                                            running.remove(&row.id);
                                        }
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
                                            id: q.id.uuid().to_string(),
                                            session: q.session_id.map(|s| s.uuid().to_string()),
                                            prompt: q.prompt,
                                            terminal: q.reply_via == ReplyVia::Terminal,
                                            confirm: q.kind == QuestionKind::Confirm,
                                        };
                                        open.insert(q.id, asks);
                                    }
                                    asked = true;
                                }
                                Set::Dictations(rows) => {
                                    for id in rows.del {
                                        levels.remove(&id);
                                    }
                                    for row in rows.put {
                                        if row.phase == align52_proto::DictationPhase::Recording {
                                            levels.insert(row.id, row.level);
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
                                        agents.insert(row.id, row.name);
                                    }
                                }
                                Set::Projects(rows) => {
                                    for id in &rows.del {
                                        projects.remove(id);
                                    }
                                    for row in &rows.put {
                                        projects.insert(row.id, row.name.clone());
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
                        if let Some(mut facts) = latest.clone() {
                            let open = self.questions.lock().unwrap();
                            let mut terminals = open
                                .iter()
                                .filter_map(|(id, q)| {
                                    let (terminal, project, agent) = sessions.get(q.session.as_ref()?)?;
                                    let terminal = (*terminal)?;
                                    running.contains(&terminal).then(|| {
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
                            let prompts: Vec<_> =
                                terminals.into_iter().filter_map(|(_, t, p)| seen.insert(t).then_some(p)).collect();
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
                        if changed {
                            prefs(self.prefs.lock().unwrap().clone());
                        }
                        if asked {
                            heard(Heard::Questions);
                        }
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(_) => return,
                }
            }
            match stream.read(&mut buf) {
                Ok(0) | Err(_) => return,
                Ok(n) => decoder.push(&buf[..n]),
            }
        }
    }

    /// Sends a call; `then` gets its outcome on the reader's thread.
    pub fn call(&self, name: &str, args: Value, then: impl FnOnce(Outcome) + Send + 'static) {
        let id = {
            let mut next = self.next.lock().unwrap();
            *next = next.wrapping_add(1).max(1);
            *next
        };
        let request = Control::Call(Request { id: CallId(id), name: name.into(), args });
        let mut bytes = Vec::new();
        self.waiting.lock().unwrap().insert(id, Box::new(then));
        let sent = encode_control(&request, &mut bytes).is_ok()
            && self.writer.lock().unwrap().as_mut().is_some_and(|w| w.write_all(&bytes).is_ok());
        if let Some(then) = (!sent).then(|| self.waiting.lock().unwrap().remove(&id)).flatten() {
            then(Outcome::Err(align52_proto::Error::new(align52_proto::Code::Gone, "no core connection")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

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
            assert_eq!(first_frame(&mut size.to_le_bytes().as_slice()).unwrap_err().kind(), io::ErrorKind::InvalidData);
        }
        let bytes = [1, 0, 0, 0, 42, 1, 0, 0, 0, 43];
        let mut stream = &bytes[..];
        assert_eq!(first_frame(&mut stream).unwrap(), bytes[..5]);
        assert_eq!(first_frame(&mut stream).unwrap(), bytes[5..]);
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
                    d.push(&first_frame(s)?);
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
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(Some(stream.try_clone().unwrap())),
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
            folders: Mutex::default(),
            prefs: Mutex::default(),
            questions: Mutex::default(),
            writer: Mutex::new(Some(stream.try_clone()?)),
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
