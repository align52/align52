//! Runner services reached through the normal peer-checked core connection.
//! The private broker socket is derived from a UUID and pinned to the PID of
//! the proxy on that very host connection; each operation opens it once.
use crate::{
    calls::{self, Caller, Cx},
    serve::Core,
    stream, sys,
};
use align52_proto::{
    self as p, Call, Code, Control, Error, Opened, Uuid, call,
    mux::{self, KeyUse, Message},
    remote::*,
};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeSet, HashMap},
    io,
    path::{Path, PathBuf},
    rc::{Rc, Weak},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    sync::watch,
};

const LIMIT: usize = 32;
const MAX_RESULT: u32 = 512 * 1024;
pub(crate) const EXPIRY: Duration = p::remote::GRANT_LIFETIME;
fn offline() -> Error {
    Error::new(Code::Failed, "No laptop is connected for this operation.")
}
fn denied() -> Error {
    Error::new(
        Code::Denied,
        "The connected laptop has not authorized this operation.",
    )
}
fn busy() -> Error {
    Error::new(
        Code::Conflict,
        "The connected laptop has too many pending operations.",
    )
}
fn invalid(message: &str) -> Error {
    Error::new(Code::Invalid, message)
}

pub(crate) fn socket(data: &Path, link: Uuid) -> PathBuf {
    data.join(format!("r-{}", link.simple()))
}

pub(crate) async fn write(socket: &mut UnixStream, message: Message) -> io::Result<()> {
    let frame = mux::Control::encode(message)?;
    socket.write_u32(frame.payload.len() as u32).await?;
    socket.write_all(&frame.payload).await
}
pub(crate) async fn receive(socket: &mut UnixStream) -> io::Result<Message> {
    let size = socket.read_u32().await? as usize;
    if size == 0 || size > mux::MAX_PAYLOAD {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut payload = vec![0; size];
    socket.read_exact(&mut payload).await?;
    mux::Control::decode(&mux::Frame {
        channel: 0,
        kind: mux::Kind::Control,
        payload,
    })
}

pub(crate) fn folders(cx: &mut Cx, args: ListFolders) -> Option<Control> {
    calls::off_thread::<call::FsList, _>(cx, move || folder_page(args), |_, result| result)
}

fn folder_page(args: ListFolders) -> Result<FolderPage, Error> {
    let path = args
        .path
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .ok_or_else(|| invalid("The remote home folder is unavailable."))?;
    if !path.is_absolute() {
        return Err(invalid("The remote folder path must be absolute."));
    }
    let missing = || invalid("The remote folder could not be listed.");
    let path = path.canonicalize().map_err(|_| missing())?;
    // Keep only the next page, even in a directory with millions of entries.
    let mut names = BTreeSet::new();
    for entry in path.read_dir().map_err(|_| missing())? {
        let entry = entry.map_err(|_| missing())?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if args.cursor.as_ref().is_some_and(|after| &name <= after)
            || (names.len() == 129 && names.last().is_some_and(|last| &name >= last))
        {
            continue;
        }
        if entry.path().is_dir() {
            names.insert(name);
            if names.len() > 129 {
                names.pop_last();
            }
        }
    }
    let mut entries: Vec<FolderEntry> = Vec::new();
    let mut size = p::json_len(&path);
    let mut next = None;
    for name in names {
        let entry = FolderEntry {
            path: path.join(&name).to_string_lossy().into(),
            name,
        };
        size += p::json_len(&entry) + 1;
        if entries.len() == 128 || size > p::MAX_FRAME / 2 {
            next = entries.last().map(|e| e.name.clone());
            break;
        }
        entries.push(entry);
    }
    Ok(FolderPage {
        path: path.to_str().ok_or_else(missing)?.into(),
        entries,
        next,
    })
}

struct Permission {
    grant: Grant,
    expires: Instant,
}
impl Permission {
    fn valid_at(&self, now: Instant) -> bool {
        now < self.expires
    }
}
struct Operation {
    input: Option<Vec<u8>>,
    output: Option<Rc<RefCell<Received>>>,
    streams: Vec<stream::Handle>,
}
impl Drop for Operation {
    fn drop(&mut self) {
        for handle in &self.streams {
            if handle.is_open() {
                handle.close(p::CloseWhy::Gone);
            }
        }
    }
}
pub(crate) struct Binding {
    link: Uuid,
    path: PathBuf,
    pid: u32,
    lifetime: watch::Sender<()>,
    grants: RefCell<Vec<Permission>>,
    work: RefCell<HashMap<String, Operation>>,
    openings: Cell<usize>,
}
fn bound(cx: &Cx, id: Uuid) -> Result<Rc<Binding>, Error> {
    cx.link
        .remote
        .borrow()
        .clone()
        .filter(|b| b.link == id)
        .ok_or_else(denied)
}
// Input and result streams can use a separate host channel on this same
// proxy. Both the authenticated device and the kernel peer PID must match.
fn stream_binding(cx: &Cx, id: Uuid) -> Result<Rc<Binding>, Error> {
    let peer = cx
        .link
        .peer()
        .filter(|p| p.role == p::Role::Host)
        .ok_or_else(denied)?;
    let pid = cx.link.pid.get().ok_or_else(denied)?;
    cx.core
        .links
        .iter()
        .filter(|l| {
            l.peer()
                .is_some_and(|p| p.role == peer.role && p.who == peer.who)
        })
        .filter_map(|l| l.remote.borrow().clone())
        .find(|b| b.link == id && b.pid == pid)
        .ok_or_else(denied)
}
async fn connect(path: &Path, pid: u32) -> Result<UnixStream, Error> {
    let socket = UnixStream::connect(path).await.map_err(|_| offline())?;
    if !sys::same_user(&socket) || sys::peer_pid(&socket) != Some(pid) {
        return Err(denied());
    }
    Ok(socket)
}

pub(crate) fn bind(cx: &mut Cx, args: Bind) -> Option<Control> {
    if cx.link.peer().is_none_or(|p| p.role != p::Role::Host)
        || cx.link.remote.borrow().is_some()
        || cx.core.links.iter().any(|l| {
            l.remote
                .borrow()
                .as_ref()
                .is_some_and(|b| b.link == args.link)
        })
    {
        return Some(call::RemoteBind::reply(cx.id, Err(denied())));
    }
    let Some(pid) = cx.link.pid.get() else {
        return Some(call::RemoteBind::reply(cx.id, Err(denied())));
    };
    let path = socket(cx.core.terminals.data(), args.link);
    let binding = Rc::new(Binding {
        link: args.link,
        path,
        pid,
        lifetime: watch::channel(()).0,
        grants: Default::default(),
        work: Default::default(),
        openings: Cell::new(0),
    });
    // Reserve ownership before yielding. Operations still check their peer on every use.
    cx.link.remote.replace(Some(binding.clone()));
    let (link, id) = (Rc::downgrade(cx.link), cx.id);
    tokio::task::spawn_local(async move {
        let result = tokio::time::timeout(Duration::from_secs(5), connect(&binding.path, pid))
            .await
            .unwrap_or_else(|_| Err(offline()))
            .map(drop);
        if let Some(link) = link.upgrade() {
            if result.is_err() {
                link.remote.take();
            }
            link.send(&call::RemoteBind::reply(id, result));
        }
    });
    None
}

pub(crate) fn grant(cx: &mut Cx, grant: Grant) -> Result<(), Error> {
    let b = bound(cx, grant.link)?;
    let mut grants = b.grants.borrow_mut();
    let now = Instant::now();
    grants.retain(|g| g.valid_at(now));
    if grants.len() >= LIMIT {
        return Err(busy());
    }
    if grants
        .iter()
        .any(|g| g.grant.grant == grant.grant || g.grant.usage == grant.usage)
    {
        return Err(denied());
    }
    grants.push(Permission {
        grant,
        expires: now + EXPIRY,
    });
    Ok(())
}

pub(crate) fn input(cx: &mut Cx, args: KeyStream) -> Result<Opened, Error> {
    let binding = stream_binding(cx, args.link)?;
    stream::next_stream(cx.link, args.credit)?;
    let mut work = binding.work.borrow_mut();
    let op = work.get_mut(&args.input).ok_or_else(denied)?;
    let bytes = op.input.take().ok_or_else(denied)?;
    stream::bytes_with_handle(cx.link, args.credit, bytes, &Default::default(), |h| {
        op.streams.push(h)
    })
}
#[derive(Default)]
struct Received {
    bytes: Vec<u8>,
    done: Option<bool>,
    closed: Rc<tokio::sync::Notify>,
}
struct Sink(Rc<RefCell<Received>>);
impl stream::Endpoint for Sink {
    fn write(&mut self, bytes: &[u8]) {
        self.0.borrow_mut().bytes.extend_from_slice(bytes);
    }
    fn closed(&mut self, why: Option<p::CloseWhy>) {
        let mut received = self.0.borrow_mut();
        received.done = Some(matches!(why, None | Some(p::CloseWhy::Done)));
        received.closed.notify_one();
    }
}
pub(crate) fn output(cx: &mut Cx, args: KeyStream) -> Result<Opened, Error> {
    let b = stream_binding(cx, args.link)?;
    let mut work = b.work.borrow_mut();
    let op = work
        .get_mut(&args.input)
        .filter(|op| op.output.is_none())
        .ok_or_else(denied)?;
    let received = Rc::new(RefCell::new(Received::default()));
    let opened = stream::open(cx.link, args.credit, MAX_RESULT, |h| {
        op.streams.push(h);
        Box::new(Sink(received.clone()))
    })?;
    op.output = Some(received);
    Ok(opened)
}

type Response = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Message, Error>>>>;
fn exchange(binding: &Binding, request: Message) -> Response {
    let (path, pid, mut life) = (
        binding.path.clone(),
        binding.pid,
        binding.lifetime.subscribe(),
    );
    Box::pin(async move {
        let operation = async {
            let mut socket = connect(&path, pid).await?;
            write(&mut socket, request).await.map_err(|_| offline())?;
            match receive(&mut socket).await.map_err(|_| offline())? {
                Message::Error {
                    code: mux::ErrorCode::Denied,
                    ..
                } => Err(denied()),
                Message::Error {
                    code: mux::ErrorCode::Busy,
                    ..
                } => Err(busy()),
                Message::Error { .. } => Err(Error::new(
                    Code::Failed,
                    "The laptop could not complete this operation.",
                )),
                reply => Ok(reply),
            }
        };
        tokio::select! {
            _ = life.changed() => Err(offline()),
            result = tokio::time::timeout(EXPIRY,operation) => result.unwrap_or_else(|_|Err(Error::new(Code::Failed,"The laptop did not answer in time."))),
        }
    })
}

fn canonical_folder(path: &Path) -> Result<String, Error> {
    path.canonicalize()
        .ok()
        .filter(|p| p.is_dir())
        .and_then(|p| p.into_os_string().into_string().ok())
        .filter(|p| p.len() <= p::MAX_LINE)
        .ok_or_else(|| invalid("The selected remote folder does not exist or cannot be opened."))
}

pub(crate) fn open(cx: &mut Cx, args: OpenFolder) -> Option<Control> {
    let bindings: Vec<_> = cx
        .core
        .links
        .iter()
        .filter_map(|l| l.remote.borrow().clone())
        .collect();
    let b = match bindings.as_slice() {
        [one] => one,
        [] => return Some(call::RemoteOpen::reply(cx.id, Err(offline()))),
        _ => {
            return Some(call::RemoteOpen::reply(
                cx.id,
                Err(invalid(
                    "Several laptops are connected. Open this folder from the intended laptop.",
                )),
            ));
        }
    };
    if !Path::new(&args.path).is_absolute() || args.path.len() > p::MAX_LINE {
        return Some(call::RemoteOpen::reply(
            cx.id,
            Err(invalid(
                "Choose an absolute folder path on the remote machine.",
            )),
        ));
    }
    if b.openings.get() + b.work.borrow().len() >= LIMIT {
        return Some(call::RemoteOpen::reply(cx.id, Err(busy())));
    }
    b.openings.set(b.openings.get() + 1);
    let binding = Rc::downgrade(b);
    let (link, id) = (cx.link.clone(), cx.id);
    tokio::task::spawn_local(async move {
        let open = async {
            let path = tokio::task::spawn_blocking(move || canonical_folder(Path::new(&args.path)))
                .await
                .map_err(|_| invalid("The remote folder could not be checked."))??;
            let b = binding.upgrade().ok_or_else(offline)?;
            let request = exchange(&b, Message::OpenFolder { id: 0, path });
            drop(b);
            match request.await? {
                Message::FolderOpened { .. } => Ok(()),
                _ => Err(denied()),
            }
        };
        let result = open.await;
        if let Some(b) = binding.upgrade() {
            b.openings.set(b.openings.get() - 1);
        }
        link.send(&call::RemoteOpen::reply(id, result));
    });
    None
}

/// `remote.page`: a stand-in opener in one of this core's terminals asks the
/// laptop to open a page. The caller is told at once that the request left;
/// whether the page opens is decided on the laptop and never said here. The
/// address carries one-time values and is written to no log.
pub(crate) fn page(cx: &mut Cx, args: OpenPage) -> Option<Control> {
    let Caller::Session(terminal) = cx.who else {
        return Some(call::RemotePage::reply(cx.id, Err(denied())));
    };
    let bindings: Vec<_> = cx
        .core
        .links
        .iter()
        .filter_map(|l| l.remote.borrow().clone())
        .collect();
    let b = match bindings.as_slice() {
        [one] => one,
        [] => return Some(call::RemotePage::reply(cx.id, Err(offline()))),
        _ => {
            return Some(call::RemotePage::reply(
                cx.id,
                Err(invalid(
                    "Several laptops are connected. Open this page from its link.",
                )),
            ));
        }
    };
    if !matches!(p::web(&args.address), p::Web::Local | p::Web::Remote) {
        return Some(call::RemotePage::reply(
            cx.id,
            Err(invalid("That is not a web address.")),
        ));
    }
    if b.openings.get() + b.work.borrow().len() >= LIMIT {
        return Some(call::RemotePage::reply(cx.id, Err(busy())));
    }
    b.openings.set(b.openings.get() + 1);
    let program = args
        .program
        .as_deref()
        .and_then(crate::roles::opener::program_name);
    let request = exchange(
        b,
        Message::OpenPage {
            id: 0,
            terminal: terminal.uuid(),
            address: args.address,
            program,
        },
    );
    let binding = Rc::downgrade(b);
    tokio::task::spawn_local(async move {
        let _ = request.await;
        if let Some(b) = binding.upgrade() {
            b.openings.set(b.openings.get() - 1);
        }
    });
    Some(call::RemotePage::reply(cx.id, Ok(())))
}

pub(crate) fn key(
    core: &Core,
    caller: Caller,
    usage: KeyUse,
    bytes: Vec<u8>,
) -> Result<impl Future<Output = Result<String, Error>> + use<>, Error> {
    let mut online = false;
    let mut eligible = vec![];
    for host in &core.links {
        let Some(binding) = host.remote.borrow().clone() else {
            continue;
        };
        online = true;
        let mut grants = binding.grants.borrow_mut();
        let now = Instant::now();
        grants.retain(|g| g.valid_at(now));
        let index = grants.iter().position(|g| {
            g.grant.usage == usage
                && match caller {
                    Caller::Session(_) => false,
                    Caller::Device(_) => host.peer().is_some_and(|p| p.who == caller),
                    Caller::Anonymous => false,
                }
        });
        drop(grants);
        if let Some(index) = index {
            eligible.push((binding, index));
        }
    }
    if !online {
        return Err(offline());
    }
    if eligible.len() != 1 {
        return Err(denied());
    }
    let (binding, index) = eligible.pop().unwrap();
    if binding.work.borrow().len() + binding.openings.get() >= LIMIT {
        return Err(busy());
    }
    let grant = binding.grants.borrow_mut().remove(index).grant.grant;
    let input = Uuid::new_v4().to_string();
    binding.work.borrow_mut().insert(
        input.clone(),
        Operation {
            input: Some(bytes),
            output: None,
            streams: Vec::new(),
        },
    );
    let response = exchange(
        &binding,
        Message::KeyRequest {
            id: 0,
            grant,
            usage,
            input: input.clone(),
        },
    );
    let mut life = binding.lifetime.subscribe();
    let deadline = tokio::time::Instant::now() + EXPIRY;
    let pending = Pending {
        binding: Rc::downgrade(&binding),
        input,
    };
    Ok(async move {
        let reply = response.await?;
        let output = pending.output()?;
        let Message::KeyResult { result, .. } = reply else {
            return Err(denied());
        };
        match output {
            None => Ok(result),
            Some(bytes) if result.is_empty() => {
                if bytes.borrow().done.is_none() {
                    let close = bytes.borrow().closed.clone();
                    tokio::select! {
                        _ = life.changed() => return Err(offline()),
                        done = tokio::time::timeout_at(deadline,close.notified()) => {done.map_err(|_|offline())?;}
                    }
                }
                if bytes.borrow().done != Some(true) {
                    return Err(invalid("The laptop cancelled its result stream."));
                }
                String::from_utf8(std::mem::take(&mut bytes.borrow_mut().bytes))
                    .map_err(|_| invalid("The laptop returned invalid text."))
            }
            Some(_) => Err(invalid("The laptop did not finish its result stream.")),
        }
    })
}
struct Pending {
    binding: Weak<Binding>,
    input: String,
}
impl Pending {
    fn output(&self) -> Result<Option<Rc<RefCell<Received>>>, Error> {
        let binding = self.binding.upgrade().ok_or_else(offline)?;
        let work = binding.work.borrow();
        Ok(work.get(&self.input).ok_or_else(offline)?.output.clone())
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        // Count the operation and retain its streams until both the control
        // reply and the final data/Close have arrived, in either order.
        if let Some(binding) = self.binding.upgrade() {
            binding.work.borrow_mut().remove(&self.input);
        }
    }
}

/// An independent SSH shell has no session proof. It can submit this one
/// target-folder request and receives the laptop's actual acknowledgement.
pub fn open_cli(folder: PathBuf) -> Result<(), String> {
    let path = canonical_folder(&folder).map_err(|e| e.message)?;
    let data = std::env::var_os("ALIGN52_DATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share/align52")))
        .ok_or("The remote home folder is unavailable.")?;
    let s = crate::client::connect(&data).map_err(|_| offline().message)?;
    s.set_read_timeout(Some(EXPIRY + Duration::from_secs(5)))
        .map_err(|_| offline().message)?;
    let mut client = crate::client::Client::hello(
        s,
        p::Hello {
            v: p::Versions(p::VERSION, p::VERSION),
            role: p::Role::Cli,
            client: "align52 open".into(),
            auth: None,
            abilities: vec![],
        },
    )
    .map_err(|_| offline().message)?
    .map_err(|_| denied().message)?;
    client
        .call::<call::RemoteOpen>(&OpenFolder { path })
        .map_err(|_| offline().message)?
        .map_err(|e| {
            if e.code == Code::Unknown {
                offline().message
            } else {
                e.message
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permission_expires_at_its_deadline() {
        let start = Instant::now();
        let permission = Permission {
            grant: Grant {
                grant: Uuid::new_v4(),
                link: Uuid::new_v4(),
                usage: KeyUse::SpeechTranscription,
            },
            expires: start + EXPIRY,
        };
        assert!(permission.valid_at(start + EXPIRY - Duration::from_nanos(1)));
        assert!(!permission.valid_at(start + EXPIRY));
    }
}
