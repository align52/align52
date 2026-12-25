//! The host owns the channel number space. Each reader holds at most four frames.
//! A writer waiting for credit holds only its own channel lock.
use align52_proto::mux::{self, Control, ErrorCode, Frame, Kind, Message};
use align52_proto::target::Runtime;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::num::NonZeroU16;
use std::sync::{mpsc, Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

fn invalid() -> io::Error {
    io::Error::other("The environment sent an invalid mux message.")
}
fn gone() -> io::Error {
    io::Error::new(io::ErrorKind::BrokenPipe, "The environment connection closed.")
}
type Reply = mpsc::SyncSender<io::Result<Value>>;
type Output = mpsc::SyncSender<Frame>;

struct Buffer {
    chunks: VecDeque<Vec<u8>>,
    offset: usize,
    delivering: bool,
    credit: usize,
    closed: bool,
    dialing: Option<Reply>,
}
struct Pipe {
    buffer: Mutex<Buffer>,
    changed: Condvar,
}
struct State {
    highest: u32,
    channels: HashMap<u32, Arc<Pipe>>,
    next_request: u32,
    requests: HashMap<u32, Reply>,
    closed: bool,
}
pub struct Mux {
    out: Output,
    // At most one unsent close per locally closed channel. A full SSH queue
    // must not make closing a window wait for SSH to take another frame.
    closes: Mutex<VecDeque<u32>>,
    space: Condvar,
    state: Mutex<State>,
    opening: Mutex<()>,
    pub machine: Value,
}
impl Mux {
    pub fn new(out: Output, machine: Value) -> Arc<Self> {
        Arc::new(Self {
            out,
            closes: Mutex::default(),
            space: Condvar::new(),
            machine,
            opening: Mutex::default(),
            state: Mutex::new(State {
                highest: 0,
                channels: Default::default(),
                next_request: 1,
                requests: Default::default(),
                closed: false,
            }),
        })
    }
    pub fn supports(&self, name: &str) -> bool {
        self.machine["capabilities"].as_array().is_some_and(|caps| caps.iter().any(|c| c == name))
    }
    fn send(&self, frame: Frame) -> io::Result<()> {
        self.out.send(frame).map_err(|_| gone())
    }
    pub fn open(self: &Arc<Self>, port: Option<NonZeroU16>) -> io::Result<Channel> {
        if port.is_some() && !self.supports("port") {
            return Err(io::Error::other("The environment cannot open preview ports."));
        }
        let order = self.opening.lock().unwrap();
        let (reply, result) = mpsc::sync_channel(1);
        let pipe = Arc::new(Pipe {
            buffer: Mutex::new(Buffer {
                chunks: VecDeque::new(),
                offset: 0,
                delivering: false,
                credit: mux::WINDOW,
                closed: false,
                dialing: port.map(|_| reply),
            }),
            changed: Condvar::new(),
        });
        let id = {
            let mut s = self.state.lock().unwrap();
            if s.closed {
                return Err(gone());
            }
            if s.channels.len() >= mux::MAX_CHANNELS {
                return Err(io::Error::other("All environment channels are in use."));
            }
            s.highest = s.highest.checked_add(1).ok_or_else(gone)?;
            let id = s.highest;
            s.channels.insert(id, pipe.clone());
            id
        };
        let channel = Channel(Arc::new(Lease { id, mux: Arc::downgrade(self), pipe }));
        self.send(match port {
            Some(port) => Control::encode(Message::PortDial { channel: id, port })?,
            None => Frame::empty(id, Kind::Open),
        })?;
        drop(order);
        if port.is_some() {
            // A little longer than the environment waits for a program to take the connection (core `port.rs`).
            result.recv_timeout(Duration::from_secs(12)).map_err(|why| match why {
                mpsc::RecvTimeoutError::Timeout => {
                    io::Error::new(io::ErrorKind::TimedOut, "The environment did not say whether it reached the port.")
                }
                mpsc::RecvTimeoutError::Disconnected => gone(),
            })??;
        }
        Ok(channel)
    }
    pub fn containers(&self, runtime: Runtime) -> io::Result<Value> {
        if !self.supports("containers") {
            return Err(io::Error::other("The environment cannot list containers."));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let id = {
            let mut s = self.state.lock().unwrap();
            if s.closed || s.requests.len() == 32 {
                return Err(gone());
            }
            let id = s.next_request;
            s.next_request = id.checked_add(1).ok_or_else(gone)?;
            s.requests.insert(id, tx);
            id
        };
        let sent = self.send(Control::encode(Message::Containers { id, runtime })?);
        let result = sent.and_then(|_| rx.recv_timeout(Duration::from_secs(15)).map_err(|_| gone())?);
        self.state.lock().unwrap().requests.remove(&id);
        result
    }
    fn result(&self, id: u32, result: io::Result<Value>) -> io::Result<()> {
        let mut s = self.state.lock().unwrap();
        if let Some(reply) = s.requests.remove(&id) {
            let _ = reply.try_send(result);
        } else if id == 0 || id >= s.next_request {
            return Err(invalid());
        }
        Ok(())
    }
    fn pipe(&self, id: u32) -> io::Result<Option<Arc<Pipe>>> {
        let s = self.state.lock().unwrap();
        if id == 0 || id > s.highest {
            return Err(invalid());
        }
        Ok(s.channels.get(&id).cloned())
    }
    fn close(&self, id: u32, peer: bool) -> io::Result<()> {
        let pipe = {
            let mut s = self.state.lock().unwrap();
            if peer {
                s.channels.remove(&id)
            } else {
                s.channels.get(&id).cloned()
            }
        };
        if let Some(pipe) = pipe {
            let mut b = pipe.buffer.lock().unwrap();
            if b.closed {
                return Ok(());
            }
            b.closed = true;
            b.dialing.take();
            pipe.changed.notify_all();
            drop(b);
            let mut closes = self.closes.lock().unwrap();
            self.space.notify_all();
            match self.out.try_send(Frame::empty(id, Kind::Close)) {
                Ok(()) => (),
                Err(mpsc::TrySendError::Full(_)) if closes.len() < mux::MAX_CHANNELS => closes.push_back(id),
                Err(_) => {
                    // A broken transport cannot silently lose a channel close.
                    drop(closes);
                    self.stop();
                    return Err(gone());
                }
            }
        }
        Ok(())
    }
    // Called after every dequeue. Holding the same lock as try_send prevents
    // losing the wake if the transport drains between a failed send and wait.
    pub(super) fn room(&self) {
        let mut closes = self.closes.lock().unwrap();
        while let Some(&id) = closes.front() {
            if self.out.try_send(Frame::empty(id, Kind::Close)).is_err() {
                break;
            }
            closes.pop_front();
        }
        self.space.notify_all();
    }

    pub fn stop(&self) {
        let mut s = self.state.lock().unwrap();
        s.closed = true;
        s.requests.clear();
        for (_, pipe) in s.channels.drain() {
            let mut b = pipe.buffer.lock().unwrap();
            b.closed = true;
            b.dialing.take();
            pipe.changed.notify_all();
        }
        drop(s);
        self.closes.lock().unwrap().clear();
        self.space.notify_all();
    }
    pub fn accept(&self, f: Frame, reverse: impl FnOnce(Message) -> io::Result<()>) -> io::Result<()> {
        let id = f.channel;
        if id == 0 {
            return match Control::decode(&f)? {
                Message::PortOpened { channel } => {
                    if let Some(pipe) = self.pipe(channel)? {
                        let mut b = pipe.buffer.lock().unwrap();
                        if b.closed {
                            return Ok(());
                        }
                        let tx = b.dialing.take().ok_or_else(invalid)?;
                        drop(b);
                        let _ = tx.try_send(Ok(Value::Null));
                    }
                    Ok(())
                }
                Message::Error { channel: Some(channel), id: None, code } => {
                    if let Some(pipe) = self.pipe(channel)? {
                        let mut b = pipe.buffer.lock().unwrap();
                        if b.closed {
                            return Ok(());
                        }
                        let tx = b.dialing.take().ok_or_else(invalid)?;
                        drop(b);
                        // The kind says which, for a carried answer's page (`answer.rs`).
                        let (kind, reason) = match code {
                            ErrorCode::Denied => {
                                (io::ErrorKind::PermissionDenied, "Another user owns the environment preview socket.")
                            }
                            ErrorCode::Unsupported => (
                                io::ErrorKind::Unsupported,
                                "The environment cannot verify who owns the preview socket.",
                            ),
                            ErrorCode::Busy => (io::ErrorKind::Other, "All environment channels are in use."),
                            _ => {
                                (io::ErrorKind::ConnectionRefused, "The environment could not reach the preview port.")
                            }
                        };
                        let _ = tx.try_send(Err(io::Error::new(kind, reason)));
                        self.close(channel, true)?;
                    }
                    Ok(())
                }
                Message::ContainerList { id, containers } => self.result(id, Ok(json!({"containers":containers}))),
                Message::Error { id: Some(id), channel: None, .. } => {
                    self.result(id, Err(io::Error::other("The environment could not list containers.")))
                }
                request @ Message::KeyRequest { .. } if self.supports("key_use") => reverse(request),
                request @ Message::OpenFolder { .. } if self.supports("open_folder") => reverse(request),
                Message::OpenFolder { id, .. } => self.error(id, ErrorCode::Denied),
                request @ Message::OpenPage { .. } if self.supports("open_page") => reverse(request),
                Message::OpenPage { id, .. } => self.error(id, ErrorCode::Denied),
                Message::KeyRequest { id, .. } => self.error(id, ErrorCode::Denied),
                _ => Err(invalid()),
            };
        }
        if !matches!(f.kind, Kind::Close | Kind::Data | Kind::Ack) {
            return Err(invalid());
        }
        let Some(pipe) = self.pipe(id)? else { return Ok(()) };
        if f.kind == Kind::Close {
            return self.close(id, true);
        }
        let mut b = pipe.buffer.lock().unwrap();
        if b.closed {
            return Ok(());
        }
        if b.dialing.is_some() {
            return Err(invalid());
        }
        match f.kind {
            Kind::Data if b.chunks.len() + usize::from(b.delivering) < mux::WINDOW => b.chunks.push_back(f.payload),
            Kind::Ack if b.credit < mux::WINDOW => b.credit += 1,
            _ => return Err(invalid()),
        }
        pipe.changed.notify_all();
        Ok(())
    }
    pub fn error(&self, id: u32, code: ErrorCode) -> io::Result<()> {
        self.send(Control::encode(Message::Error { id: Some(id), channel: None, code })?)
    }
    pub fn folder_opened(&self, id: u32) -> io::Result<()> {
        self.send(Control::encode(Message::FolderOpened { id })?)
    }
    /// Says only that a request for a page arrived: what this computer does with it is not the environment's to know.
    pub fn page_taken(&self, id: u32) -> io::Result<()> {
        self.send(Control::encode(Message::PageTaken { id })?)
    }
    pub fn key_result(&self, id: u32, result: String) -> io::Result<()> {
        self.send(Control::encode(Message::KeyResult { id, result })?)
    }
}

struct Lease {
    id: u32,
    mux: Weak<Mux>,
    pipe: Arc<Pipe>,
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(mux) = self.mux.upgrade() {
            let _ = mux.close(self.id, false);
        }
    }
}
fn wait<T>(changed: &Condvar, lock: std::sync::MutexGuard<'_, T>, end: Option<Instant>) -> io::Result<()> {
    if let Some(end) = end {
        let left = end.saturating_duration_since(Instant::now());
        if changed.wait_timeout(lock, left).unwrap().1.timed_out() {
            return Err(gone());
        }
    } else {
        drop(changed.wait(lock).unwrap());
    }
    Ok(())
}

#[derive(Clone)]
pub struct Channel(Arc<Lease>);
impl Channel {
    // Data needs both credit and output space. Acks only need space. In
    // either wait, close can take the buffer lock and wake this writer.
    fn send(&self, mut frame: Frame, end: Option<Instant>) -> io::Result<()> {
        let lease = &self.0;
        let mux = lease.mux.upgrade().ok_or_else(gone)?;
        let data = frame.kind == Kind::Data;
        loop {
            let output = mux.closes.lock().unwrap();
            let mut b = lease.pipe.buffer.lock().unwrap();
            if b.closed {
                return Err(gone());
            }
            if data && b.credit == 0 {
                drop(output);
                wait(&lease.pipe.changed, b, end)?;
                continue;
            }
            match mux.out.try_send(frame) {
                Ok(()) => {
                    if data {
                        b.credit -= 1;
                    }
                    return Ok(());
                }
                Err(mpsc::TrySendError::Full(pending)) => {
                    frame = pending;
                    drop(b);
                    wait(&mux.space, output, end)?;
                }
                Err(_) => return Err(gone()),
            }
        }
    }

    /// One deadline across all fragments. A partial RPC retires its channel.
    pub(crate) fn write_before(&self, bytes: &[u8], deadline: Instant) -> io::Result<()> {
        for chunk in bytes.chunks(mux::MAX_PAYLOAD) {
            let frame = Frame { channel: self.0.id, kind: Kind::Data, payload: chunk.to_vec() };
            if let Err(error) = self.send(frame, Some(deadline)) {
                self.close();
                if let Some(mux) = self.0.mux.upgrade() {
                    mux.state.lock().unwrap().channels.remove(&self.0.id);
                }
                return Err(error);
            }
        }
        Ok(())
    }

    /// One reader owns this channel. Keep its frame charged while the destination
    /// blocks, without holding the buffer lock needed by the shared mux reader.
    pub fn forward(&mut self, mut deliver: impl FnMut(Vec<u8>) -> io::Result<()>) -> io::Result<()> {
        let lease = &self.0;
        loop {
            let mut b = lease
                .pipe
                .changed
                .wait_while(lease.pipe.buffer.lock().unwrap(), |b| b.chunks.is_empty() && !b.closed)
                .unwrap();
            let Some(mut frame) = b.chunks.pop_front() else {
                return Ok(());
            };
            let offset = std::mem::take(&mut b.offset);
            if offset > 0 {
                frame.drain(..offset);
            }
            b.delivering = true;
            drop(b);
            deliver(frame)?;
            let mut b = lease.pipe.buffer.lock().unwrap();
            b.delivering = false;
            let ack = !b.closed;
            drop(b);
            if ack {
                self.send(Frame::empty(lease.id, Kind::Ack), None)?;
            }
        }
    }
    pub fn close(&self) {
        if let Some(mux) = self.0.mux.upgrade() {
            let _ = mux.close(self.0.id, false);
        }
    }
}
impl Read for Channel {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        if to.is_empty() {
            return Ok(0);
        }
        let lease = &self.0;
        let mut b = lease
            .pipe
            .changed
            .wait_while(lease.pipe.buffer.lock().unwrap(), |b| b.chunks.is_empty() && !b.closed)
            .unwrap();
        let Some(front) = b.chunks.front() else {
            return Ok(0);
        };
        let end = front.len();
        let n = to.len().min(end - b.offset);
        to[..n].copy_from_slice(&front[b.offset..b.offset + n]);
        b.offset += n;
        if b.offset == end {
            b.offset = 0;
            b.chunks.pop_front();
            let ack = !b.closed;
            drop(b);
            if ack {
                let _ = self.send(Frame::empty(lease.id, Kind::Ack), None);
            }
        }
        Ok(n)
    }
}
impl Write for Channel {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.is_empty() {
            return Ok(0);
        }
        let n = bytes.len().min(mux::MAX_PAYLOAD);
        self.send(Frame { channel: self.0.id, kind: Kind::Data, payload: bytes[..n].to_vec() }, None)?;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
