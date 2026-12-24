//! The terminal owner receives the session proof on its lifetime pipe. Hooks
//! can reopen its socket even when their agent closes inherited descriptors.
//! The kernel identifies clients by uid and their actual terminal session.
use crate::roles::{SOCKET, TOKEN};
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::Command;

const PREFIX: &str = "broker-";

pub(super) fn configure(owner: &mut Command) -> io::Result<Option<Vec<u8>>> {
    if !crate::secrets::remote() {
        return Ok(None);
    }
    let proof = owner
        .get_envs()
        .find(|(k, _)| k == &TOKEN)
        .and_then(|(_, v)| v?.to_str())
        .filter(|v| v.len() == 64)
        .ok_or_else(|| io::Error::other("The terminal session proof is missing."))?
        .as_bytes()
        .to_vec();
    owner.env(
        TOKEN,
        format!("{PREFIX}{}", align52_proto::Uuid::new_v4().simple()),
    );
    Ok(Some(proof))
}

fn path(marker: &str) -> io::Result<PathBuf> {
    let name = marker
        .strip_prefix(PREFIX)
        .filter(|v| v.len() == 32 && v.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or(io::ErrorKind::InvalidInput)?;
    let socket = PathBuf::from(std::env::var_os(SOCKET).ok_or(io::ErrorKind::NotFound)?);
    Ok(socket.with_file_name(format!("t-{name}")))
}

pub(crate) fn resolve(marker: String) -> io::Result<String> {
    if !marker.starts_with(PREFIX) {
        return Ok(marker);
    }
    let mut socket = UnixStream::connect(path(&marker)?)?;
    socket.set_read_timeout(Some(crate::roles::WAIT))?;
    let mut proof = [0; 64];
    socket.read_exact(&mut proof)?;
    String::from_utf8(proof.to_vec()).map_err(io::Error::other)
}

pub(super) struct Broker {
    path: PathBuf,
    listener: UnixListener,
    proof: [u8; 64],
}

impl Broker {
    pub(super) fn prepare() -> io::Result<Option<Self>> {
        let marker = std::env::var(TOKEN).unwrap_or_default();
        if !marker.starts_with(PREFIX) {
            return Ok(None);
        }
        let mut proof = [0; 64];
        io::stdin().read_exact(&mut proof)?;
        let path = path(&marker)?;
        let listener = UnixListener::bind(&path)?;
        let broker = Self {
            path,
            listener,
            proof,
        };
        std::fs::set_permissions(&broker.path, std::fs::Permissions::from_mode(0o600))?;
        Ok(Some(broker))
    }

    pub(super) fn listen(&self, session: u32) -> io::Result<()> {
        let listener = self.listener.try_clone()?;
        listener.set_nonblocking(true)?;
        let proof = self.proof;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()?;
        std::thread::Builder::new()
            .name("terminal-proof".into())
            .spawn(move || {
                runtime.block_on(async {
                    let Ok(listener) = tokio::net::UnixListener::from_std(listener) else {
                        return;
                    };
                    while let Ok((stream, _)) = listener.accept().await {
                        if crate::sys::same_user(&stream)
                            && crate::sys::peer_pid(&stream)
                                .is_some_and(|pid| belongs_to(pid, session))
                            && let Ok(stream) = stream.into_std()
                        {
                            let _ = (&stream).write_all(&proof);
                        }
                    }
                });
            })?;
        Ok(())
    }
}

/// A hook runner may create a new POSIX session for polling and cancellation.
/// The owner pins the original child PID until teardown. On Linux, follow the
/// kernel's live parent links back to that child when the tty SID differs.
fn belongs_to(pid: u32, leader: u32) -> bool {
    if crate::sys::session_of(pid) == Some(leader) {
        return true;
    }
    #[cfg(target_os = "linux")]
    {
        let mut current = pid;
        for _ in 0..128 {
            let Ok(stat) = std::fs::read(format!("/proc/{current}/stat")) else {
                break;
            };
            // comm can contain spaces, newlines and parentheses.
            let Some(end) = stat.iter().rposition(|b| *b == b')') else {
                break;
            };
            let parent = std::str::from_utf8(&stat[end + 1..])
                .ok()
                .and_then(|fields| fields.split_ascii_whitespace().nth(1))
                .and_then(|pid| pid.parse::<u32>().ok());
            match parent {
                Some(p) if p == leader => return true,
                Some(p) if p > 1 && p != current => current = p,
                _ => break,
            }
        }
    }
    false
}

impl Drop for Broker {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
