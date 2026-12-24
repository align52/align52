//! The private core-to-proxy socket. Each operation has one socket, one
//! outstanding laptop request and a deadline. Neither endpoint accepts a path
//! or operation name to dispatch on the laptop outside the mux vocabulary.
use super::{Output, send};
use crate::{remote, sys};
use align52_proto::{
    Uuid,
    mux::{self, Control, Message},
};
use std::{
    collections::HashMap,
    io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    net::{UnixListener, UnixStream},
    sync::{mpsc, oneshot},
    task::JoinSet,
};

const IO_LIMIT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, PartialEq)]
enum RequestKind {
    Key,
    Folder,
    Page,
}

async fn read_core(mut peer: UnixStream, core_socket: PathBuf) -> Option<(UnixStream, Message)> {
    let core = UnixStream::connect(core_socket).await.ok()?;
    if !sys::same_user(&core) || sys::peer_pid(&peer)? != sys::peer_pid(&core)? {
        return None;
    }
    drop(core);
    let request = remote::receive(&mut peer).await.ok()?;
    Some((peer, request))
}

async fn finish(id: u32, mut peer: UnixStream, reply: oneshot::Receiver<Message>) -> u32 {
    let mut eof = [0];
    tokio::select! {
        answer = reply => {
            if let Ok(answer) = answer {
                let _ = tokio::time::timeout(IO_LIMIT, remote::write(&mut peer, answer)).await;
            }
        }
        _ = peer.read(&mut eof) => {}
        _ = tokio::time::sleep(remote::EXPIRY + IO_LIMIT) => {}
    }
    id
}

pub(super) struct Listener {
    pub link: Uuid,
    path: PathBuf,
    socket: UnixListener,
}
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
impl Listener {
    pub fn bind(data: &Path) -> io::Result<Self> {
        let link = Uuid::new_v4();
        let path = remote::socket(data, link);
        let socket = UnixListener::bind(&path)?;
        let listener = Self { link, path, socket };
        std::fs::set_permissions(&listener.path, std::fs::Permissions::from_mode(0o600))?;
        Ok(listener)
    }
    pub async fn run(self, out: Output, mut replies: mpsc::Receiver<Message>) -> io::Result<()> {
        let mut reading = JoinSet::new();
        let mut writing = JoinSet::new();
        let mut pending = HashMap::new();
        let mut next = 0u32;
        loop {
            tokio::select! {
                accepted = self.socket.accept(), if reading.len() + writing.len() < mux::MAX_CHANNELS => {
                    let (peer, _) = accepted?;
                    if !sys::same_user(&peer) {
                        continue;
                    }
                    let core_socket = self.path.with_file_name("core.sock");
                    reading.spawn(async move {
                        tokio::time::timeout(IO_LIMIT, read_core(peer, core_socket)).await.ok().flatten()
                    });
                }
                Some(read) = reading.join_next() => {
                    let Some((peer, mut request)) = read? else { continue };
                    next = next.checked_add(1).ok_or_else(super::invalid)?;
                    let (slot, kind) = match &mut request {
                        Message::KeyRequest { id, .. } => (id, RequestKind::Key),
                        Message::OpenFolder { id, .. } => (id, RequestKind::Folder),
                        Message::OpenPage { id, .. } => (id, RequestKind::Page),
                        _ => continue,
                    };
                    *slot = next;
                    let (tx, rx) = oneshot::channel();
                    pending.insert(next, (kind, tx));
                    send(&out, Control::encode(request)?).await?;
                    writing.spawn(finish(next, peer, rx));
                }
                Some(done) = writing.join_next() => {
                    pending.remove(&done?);
                }
                incoming = replies.recv() => {
                    let Some(reply) = incoming else { return Ok(()) };
                    let (id, kind) = match &reply {
                        Message::KeyResult { id, .. } => (*id, Some(RequestKind::Key)),
                        Message::FolderOpened { id } => (*id, Some(RequestKind::Folder)),
                        Message::PageTaken { id } => (*id, Some(RequestKind::Page)),
                        Message::Error { id: Some(id), channel: None, .. } => (*id, None),
                        _ => return Err(super::invalid()),
                    };
                    if let Some((expected, tx)) = pending.remove(&id) {
                        if kind.is_some_and(|kind| kind != expected) {
                            return Err(super::invalid());
                        }
                        let _ = tx.send(reply);
                    } else if id == 0 || id > next {
                        return Err(super::invalid());
                    }
                }
            }
        }
    }
}
