//! OpenSSH invokes this same executable in helper mode. A private rendezvous file
//! authenticates the helper on loopback. Only the socket ever carries an answer.
use align52_proto::Uuid;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream};
use std::path::Path;
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;

const LOCATOR: &str = "ALIGN52_ASKPASS_FILE";
fn packet(r: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut len = [0; 4];
    r.read_exact(&mut len)?;
    let len = u32::from_be_bytes(len) as usize;
    if len > limit {
        return Err(io::Error::other("The sign-in message is too long."));
    }
    let mut bytes = vec![0; len];
    r.read_exact(&mut bytes)?;
    Ok(bytes)
}
fn send(w: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    w.write_all(&(bytes.len() as u32).to_be_bytes())?;
    w.write_all(bytes)
}
pub fn helper() -> Option<bool> {
    let file = std::env::var_os(LOCATOR)?;
    let run = || -> io::Result<bool> {
        let (port, proof): (u16, Uuid) = serde_json::from_slice(&std::fs::read(file)?)?;
        let mut sock = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
        sock.set_read_timeout(Some(Duration::from_secs(125)))?;
        sock.write_all(proof.as_bytes())?;
        let label = std::env::args().nth(1).ok_or(io::ErrorKind::InvalidInput)?;
        let hint = std::env::var("SSH_ASKPASS_PROMPT").unwrap_or_default();
        send(&mut sock, hint.as_bytes())?;
        send(&mut sock, label.as_bytes())?;
        let mut ok = [0];
        sock.read_exact(&mut ok)?;
        if ok[0] != 1 {
            return Ok(false);
        }
        let answer = packet(&mut sock, 4096)?;
        let mut out = io::stdout().lock();
        out.write_all(&answer)?;
        out.write_all(b"\n")?;
        Ok(true)
    };
    Some(run().unwrap_or(false))
}
pub struct Broker {
    file: tempfile::NamedTempFile,
    port: u16,
    stop: Arc<AtomicBool>,
}
pub(super) fn prefixed_challenges(version: &[u8]) -> bool {
    let Ok(line) = std::str::from_utf8(version) else { return false };
    let Some(rest) = line.strip_prefix("OpenSSH_for_Windows_").or_else(|| line.strip_prefix("OpenSSH_")) else {
        return false;
    };
    let Some((major, minor)) = rest.split_once('.') else { return false };
    let minor = minor.split(|c: char| !c.is_ascii_digit()).next().unwrap_or("");
    major.parse::<u32>().ok().zip(minor.parse::<u32>().ok()).is_some_and(|v| v >= (8, 4))
}

pub fn kind(label: &str, hint: &str, modern: bool) -> Option<&'static str> {
    let lower = label.to_ascii_lowercase();
    if matches!(hint, "confirm" | "none") || lower.contains("changed") || lower.contains("offending") {
        return None;
    }
    if modern && label.strip_prefix('(').is_some_and(|s| s.contains(") ")) {
        return Some("challenge");
    }
    if lower.contains("authenticity of host") && lower.contains("fingerprint") && lower.contains("continue connecting")
    {
        Some("host_key")
    } else if label
        .strip_suffix(' ')
        .unwrap_or(label)
        .strip_prefix("Enter passphrase for key '")
        .and_then(|path| path.strip_suffix("':"))
        .is_some_and(|path| !path.is_empty() && !path.contains(['\'', '\r', '\n']))
    {
        Some("passphrase")
    } else if lower.contains("password") {
        Some("password")
    } else {
        Some("challenge")
    }
}
impl Broker {
    pub fn new(
        data: &Path,
        modern: bool,
        prompt: impl Fn(&str, String) -> Option<String> + Send + 'static,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let proof = Uuid::new_v4();
        let mut file = tempfile::Builder::new().prefix(".signin-").tempfile_in(data)?;
        serde_json::to_writer(&mut file, &(port, proof))?;
        file.flush()?;
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        std::thread::spawn(move || {
            for sock in listener.incoming() {
                if stopping.load(Ordering::Acquire) {
                    break;
                }
                let Ok(mut sock) = sock else { break };
                let mut serve = || -> io::Result<()> {
                    sock.set_read_timeout(Some(Duration::from_secs(2)))?;
                    sock.set_write_timeout(Some(Duration::from_secs(2)))?;
                    let mut nonce = [0; 16];
                    sock.read_exact(&mut nonce)?;
                    if nonce != *proof.as_bytes() {
                        return Ok(());
                    }
                    let hint = String::from_utf8(packet(&mut sock, 32)?).map_err(io::Error::other)?;
                    let label = String::from_utf8(packet(&mut sock, 2048)?).map_err(io::Error::other)?;
                    let answer = kind(&label, &hint, modern).and_then(|kind| {
                        if label.chars().any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t')) {
                            return None;
                        }
                        let answer = prompt(kind, label)?;
                        if answer.len() > 4096
                            || answer.contains(['\n', '\r', '\0'])
                            || kind == "host_key" && answer != "yes"
                        {
                            None
                        } else {
                            Some(answer)
                        }
                    });
                    match answer {
                        Some(answer) => {
                            sock.write_all(&[1])?;
                            send(&mut sock, answer.as_bytes())
                        }
                        None => sock.write_all(&[0]),
                    }
                };
                let _ = serve();
            }
        });
        Ok(Self { file, port, stop })
    }
    pub fn configure(&self, cmd: &mut Command, exe: &Path) {
        cmd.env("SSH_ASKPASS", exe)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env(LOCATOR, self.file.path())
            .env("DISPLAY", "align52");
    }
}
impl Drop for Broker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let _ = TcpStream::connect_timeout(
            &SocketAddrV4::new(Ipv4Addr::LOCALHOST, self.port).into(),
            Duration::from_secs(1),
        );
    }
}
