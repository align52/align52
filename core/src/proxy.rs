//! Unix end of the remote transport (design §2–4). One socket per host-opened
//! channel. Only the core interprets its frames and checks its peers.
use crate::{client, serve, sys};
use align52_proto::mux::{self, Control, ErrorCode, Frame, Kind, Message};
use std::collections::{HashMap, HashSet};
mod discovery;
mod port;
mod reverse;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio::task::JoinSet;

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid mux channel or operation",
    )
}

type Output = mpsc::Sender<Frame>;
type Chunk = (Vec<u8>, OwnedSemaphorePermit);

async fn send(out: &Output, frame: Frame) -> io::Result<()> {
    out.send(frame)
        .await
        .map_err(|_| io::ErrorKind::BrokenPipe.into())
}

/// Count only data admitted to the output FIFO. A worker waiting for space
/// there has not spent a credit and cannot accept an Ack for its next frame.
#[derive(Default)]
struct Credit {
    in_flight: AtomicUsize,
    returned: Notify,
}
impl Credit {
    fn ack(&self) -> io::Result<()> {
        // Only the transport reader returns credit. The socket worker can
        // only increase this count between the check and the subtraction.
        if self.in_flight.load(Ordering::Acquire) == 0 {
            return Err(invalid());
        }
        self.in_flight.fetch_sub(1, Ordering::AcqRel);
        self.returned.notify_one();
        Ok(())
    }
    async fn wait(&self) {
        while self.in_flight.load(Ordering::Acquire) == mux::WINDOW {
            self.returned.notified().await;
        }
    }
}

struct Channel {
    opened: Arc<AtomicBool>,
    input: Option<mpsc::Sender<Chunk>>,
    close: Option<oneshot::Sender<()>>,
    room: Arc<Semaphore>,
    credit: Arc<Credit>,
}

impl Channel {
    fn open(
        id: u32,
        destination: Destination,
        out: Output,
        tasks: &mut JoinSet<(u32, bool)>,
    ) -> Self {
        let (input, incoming) = mpsc::channel(mux::WINDOW);
        let credit = Arc::<Credit>::default();
        let grants = credit.clone();
        let opened = Arc::new(AtomicBool::new(matches!(destination, Destination::Core(_))));
        let connected = opened.clone();
        let (close, closing) = oneshot::channel();
        let worker = async move {
            let close = match destination {
                Destination::Core(data) => {
                    let stream = tokio::task::spawn_blocking(move || {
                        let socket = client::remote_stream(&data)?;
                        socket.set_nonblocking(true)?;
                        Ok::<_, io::Error>(socket)
                    })
                    .await;
                    if let Ok(Ok(stream)) = stream
                        && let Ok(stream) = tokio::net::UnixStream::from_std(stream)
                    {
                        let _ = bridge(id, stream, incoming, grants, &out).await;
                    }
                    true
                }
                Destination::Port(port) => match port::connect(port).await {
                    Ok(stream) => {
                        if let Ok(opened) = Control::encode(Message::PortOpened { channel: id }) {
                            let Ok(slot) = out.reserve().await else {
                                return (id, false);
                            };
                            connected.store(true, Ordering::Release);
                            slot.send(opened);
                            let _ = bridge(id, stream, incoming, grants, &out).await;
                        }
                        true
                    }
                    Err(code) => {
                        let _ = error(&out, None, Some(id), code).await;
                        false
                    }
                },
            };
            (id, close)
        };
        tasks.spawn(async move {
            let drain = async {
                let _ = closing.await;
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            };
            tokio::select! {
                result = worker => result,
                _ = drain => (id, true),
            }
        });
        Self {
            opened,
            input: Some(input),
            close: Some(close),
            room: Arc::new(Semaphore::new(mux::WINDOW)),
            credit,
        }
    }

    fn accept(&mut self, frame: Frame) -> io::Result<()> {
        let Some(input) = &self.input else {
            return Ok(());
        };
        match frame.kind {
            Kind::Data if !self.opened.load(Ordering::Acquire) => Err(invalid()),
            Kind::Data => {
                let room = self
                    .room
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| invalid())?;
                match input.try_send((frame.payload, room)) {
                    Ok(()) | Err(mpsc::error::TrySendError::Closed(_)) => Ok(()),
                    Err(_) => Err(invalid()),
                }
            }
            Kind::Ack => self.credit.ack(),
            Kind::Close => {
                self.input.take();
                self.close.take();
                Ok(())
            }
            _ => Err(invalid()),
        }
    }
}

enum Destination {
    Core(PathBuf),
    Port(u16),
}

async fn error(
    out: &Output,
    id: Option<u32>,
    channel: Option<u32>,
    code: ErrorCode,
) -> io::Result<()> {
    send(out, Control::encode(Message::Error { id, channel, code })?).await
}

async fn bridge(
    id: u32,
    socket: impl tokio::io::AsyncRead + tokio::io::AsyncWrite,
    mut incoming: mpsc::Receiver<Chunk>,
    grants: Arc<Credit>,
    out: &Output,
) -> io::Result<()> {
    let (mut reader, mut writer) = tokio::io::split(socket);
    let (finished, mut end) = oneshot::channel::<()>();
    let to_socket = async {
        let mut draining = false;
        loop {
            let item = tokio::select! {
                _ = &mut end, if !draining => {
                    incoming.close();
                    draining = true;
                    continue;
                }
                next = incoming.recv() => next,
            };
            let Some((bytes, room)) = item else { break };
            writer.write_all(&bytes).await?;
            let slot = out.reserve().await.map_err(|_| io::ErrorKind::BrokenPipe)?;
            drop(room);
            slot.send(Frame::empty(id, Kind::Ack));
        }
        writer.shutdown().await
    };
    let from_socket = async {
        let mut bytes = vec![0; mux::MAX_PAYLOAD];
        loop {
            let len = reader.read(&mut bytes).await?;
            if len == 0 {
                return Ok::<(), io::Error>(());
            }
            grants.wait().await;
            let slot = out.reserve().await.map_err(|_| io::ErrorKind::BrokenPipe)?;
            grants.in_flight.fetch_add(1, Ordering::Release);
            slot.send(Frame {
                channel: id,
                kind: Kind::Data,
                payload: bytes[..len].to_vec(),
            });
        }
    };
    tokio::pin!(to_socket);
    tokio::select! {
        result = &mut to_socket => result,
        result = from_socket => {
            let _ = finished.send(());
            tokio::time::timeout(std::time::Duration::from_secs(10),to_socket).await??;
            result
        }
    }
}

async fn serve_mux(
    data: &Path,
    mut input: mpsc::Receiver<io::Result<Frame>>,
    out: Output,
) -> io::Result<()> {
    let prepared = sys::prepare(data);
    let first = input.recv().await.ok_or(io::ErrorKind::UnexpectedEof)??;
    if !matches!(Control::decode(&first)?, Message::Hello { .. }) {
        return Err(invalid());
    }
    let listener = match prepared.and_then(|()| reverse::Listener::bind(data)) {
        Ok(listener) => listener,
        Err(e) => {
            // The data folder cannot be private or cannot hold a socket, as on a Windows drive
            // under WSL. That is this environment's to say, so the laptop hears it in place of
            // the machine and need not take it for a lost connection.
            let refusal = Message::Error {
                id: None,
                channel: None,
                code: ErrorCode::Unsupported,
            };
            send(&out, Control::encode(refusal)?).await?;
            return Err(e);
        }
    };
    let link = listener.link;
    send(
        &out,
        Control::encode(Message::Machine {
            build: serve::BUILD.into(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            home: std::env::var("HOME").map_err(|_| invalid())?,
            data: data.to_str().ok_or_else(invalid)?.into(),
            capabilities: vec![
                "core".into(),
                "port".into(),
                "containers".into(),
                "key_use".into(),
                "open_folder".into(),
                "open_page".into(),
            ],
            link: Some(link),
        })?,
    )
    .await?;

    let (to_broker, replies) = mpsc::channel(32);
    let reverse = listener.run(out.clone(), replies);
    tokio::pin!(reverse);
    let mut tasks = JoinSet::new();
    let mut channels = HashMap::<u32, Channel>::new();
    let mut highest = 0;
    let mut discovery = JoinSet::new();
    let mut pending = HashSet::new();
    loop {
        let frame = tokio::select! {
            ended = &mut reverse => return ended,
            _ = out.closed() => return Err(io::ErrorKind::BrokenPipe.into()),
            Some(done) = tasks.join_next(), if !tasks.is_empty() => {
                let (id, close) = done?;
                channels.remove(&id);
                if close { send(&out, Frame::empty(id, Kind::Close)).await?; }
                continue;
            }
            Some(done) = discovery.join_next(), if !discovery.is_empty() => {
                let (id, reply) = done?;
                pending.remove(&id);
                send(&out, reply).await?;
                continue;
            }
            next = input.recv() => match next { Some(result) => result?, None => return Ok(()) }
        };
        let id = frame.channel;
        if id == 0 {
            match Control::decode(&frame)? {
                Message::PortDial { channel, port } if channel > highest => {
                    highest = channel;
                    let request: serde_json::Value = serde_json::from_slice(&frame.payload)?;
                    if request.as_object().is_none_or(|obj| {
                        obj.keys()
                            .any(|k| !matches!(k.as_str(), "v" | "op" | "channel" | "port"))
                    }) {
                        error(&out, None, Some(channel), ErrorCode::Denied).await?;
                    } else if channels.len() == mux::MAX_CHANNELS {
                        error(&out, None, Some(channel), ErrorCode::Busy).await?;
                    } else {
                        channels.insert(
                            channel,
                            Channel::open(
                                channel,
                                Destination::Port(port.get()),
                                out.clone(),
                                &mut tasks,
                            ),
                        );
                    }
                }
                reply @ (Message::KeyResult { .. }
                | Message::FolderOpened { .. }
                | Message::PageTaken { .. }
                | Message::Error {
                    id: Some(_),
                    channel: None,
                    ..
                }) => {
                    to_broker.try_send(reply).map_err(|_| invalid())?;
                }
                Message::Containers { id, runtime } => {
                    if pending.contains(&id) {
                        return Err(invalid());
                    }
                    if pending.len() == mux::MAX_CHANNELS {
                        error(&out, Some(id), None, ErrorCode::Busy).await?;
                    } else {
                        pending.insert(id);
                        discovery.spawn(async move { (id, discovery::list(id, runtime).await) });
                    }
                }
                _ => return Err(invalid()),
            }
        } else if frame.kind == Kind::Open {
            if id <= highest {
                return Err(invalid());
            }
            highest = id;
            if channels.len() == mux::MAX_CHANNELS {
                send(&out, Frame::empty(id, Kind::Close)).await?;
            } else {
                let channel = Channel::open(
                    id,
                    Destination::Core(data.to_owned()),
                    out.clone(),
                    &mut tasks,
                );
                channels.insert(id, channel);
            }
        } else if let Some(channel) = channels.get_mut(&id) {
            channel.accept(frame)?;
        } else if id > highest {
            return Err(invalid());
        }
    }
}

pub fn run(data: PathBuf) -> io::Result<()> {
    if !data.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected absolute data folder",
        ));
    }
    let (input, received) = mpsc::channel(1);
    std::thread::spawn(move || {
        let mut stdin = io::stdin().lock();
        while let Some(frame) = Frame::read(&mut stdin).transpose() {
            let failed = frame.is_err();
            if input.blocking_send(frame).is_err() || failed {
                break;
            }
        }
    });
    let (out, mut frames) = mpsc::channel::<Frame>(mux::MAX_CHANNELS);
    // The SSH peer can close stdin while its stdout pipe is full. A blocked
    // write must not hold the process-wide stdout lock or keep the proxy alive.
    use std::os::fd::AsFd;
    let stdout = std::fs::File::from(io::stdout().as_fd().try_clone_to_owned()?);
    let writer = std::thread::spawn(move || -> io::Result<()> {
        let mut stdout = io::BufWriter::new(stdout);
        while let Some(frame) = frames.blocking_recv() {
            frame.write(&mut stdout)?;
            stdout.flush()?;
        }
        Ok(())
    });
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(serve_mux(&data, received, out));
    runtime.shutdown_background();
    if result.is_err() {
        // What this side said last may be why it will not serve. It is given a moment to leave;
        // a write that blocks is not waited for, so the proxy cannot outlive its link.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while !writer.is_finished() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
    result
}
