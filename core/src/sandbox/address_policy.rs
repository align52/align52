//! The companion asks one question over its runtime's private exec pipes just
//! before it dials a pinned IP. The workspace has no access to these FIFOs.
use std::collections::BTreeSet;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv6Addr};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use align52_proto::target::Runtime;

const LINK: &str = r#"
set -eu
test -p address-ask && test -p address-answer || exit 1
exec 3<>address-ask 4<>address-answer
printf R
cat <&3 &
reader=$!
trap 'kill "$reader" 2>/dev/null || :; wait "$reader" 2>/dev/null || :' EXIT
cat >&4
"#;

pub(super) struct Link {
    child: Child,
    replies: Arc<Mutex<Option<ChildStdin>>>,
}

impl Link {
    pub(super) fn start(runtime: Runtime, name: &str) -> Result<Self, String> {
        let mut cmd = super::container::runtime_command(super::container::runtime_program(runtime));
        crate::sys::no_window(&mut cmd);
        let mut child = cmd
            .args([
                "exec",
                "-i",
                "-w",
                "/run/align52",
                "--",
                name,
                "sh",
                "-c",
                LINK,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "The sandbox network address check could not start.")?;
        let mut input = child.stdout.take().unwrap();
        let replies = Arc::new(Mutex::new(child.stdin.take()));
        let link = Self {
            child,
            replies: replies.clone(),
        };
        let (ready, started) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut marker = [0];
            if input.read_exact(&mut marker).is_ok() && marker == *b"R" && ready.send(()).is_ok() {
                let _ = answer(
                    &mut input,
                    |bytes| {
                        let mut pipe = replies.lock().unwrap();
                        pipe.as_mut()
                            .ok_or(io::ErrorKind::BrokenPipe)?
                            .write_all(bytes)
                    },
                    crate::sys::interface_addresses,
                );
            }
        });
        started
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "The sandbox network address check is unavailable.")?;
        Ok(link)
    }

    pub(super) fn connected(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// The same relay run on this computer for a proof here, over the two FIFOs it makes in
    /// `folder`, which the proxy then asks (`FOLDER`): answered from this computer's own
    /// addresses, as for a companion.
    #[cfg(all(unix, test))]
    pub(super) fn here(folder: &std::path::Path) -> Self {
        use std::process::Command;
        let made = Command::new("mkfifo")
            .current_dir(folder)
            .args(["address-ask", "address-answer"])
            .status()
            .unwrap();
        assert!(made.success());
        let mut child = Command::new("sh")
            .current_dir(folder)
            .args(["-c", LINK])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdout.take().unwrap();
        let replies = Arc::new(Mutex::new(child.stdin.take()));
        let mut marker = [0];
        input.read_exact(&mut marker).unwrap();
        assert_eq!(marker, *b"R");
        let pipe = replies.clone();
        std::thread::spawn(move || {
            answer(
                input,
                |bytes| {
                    let mut pipe = pipe.lock().unwrap();
                    pipe.as_mut()
                        .ok_or(io::ErrorKind::BrokenPipe)?
                        .write_all(bytes)
                },
                crate::sys::interface_addresses,
            )
        });
        Self { child, replies }
    }
}

/// Where a proof on this computer has the proxy ask (`Link::here`); a companion asks in
/// `/run/align52`.
#[cfg(all(unix, test))]
pub(super) static FOLDER: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);

impl Drop for Link {
    fn drop(&mut self) {
        // EOF lets the shell retire its FIFO reader before a restarted app reconnects.
        self.replies.lock().unwrap().take();
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while self.connected() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn answer(
    mut input: impl Read,
    mut send: impl FnMut(&[u8]) -> io::Result<()>,
    mut addresses: impl FnMut() -> io::Result<BTreeSet<IpAddr>>,
) -> io::Result<()> {
    loop {
        let mut request = [0; 32];
        input.read_exact(&mut request)?;
        let ip = IpAddr::V6(Ipv6Addr::from(
            <[u8; 16]>::try_from(&request[16..]).unwrap(),
        ))
        .to_canonical();
        let permitted = super::proxy::is_public_ip(ip)
            && addresses().is_ok_and(|set| {
                !set.is_empty() && !set.iter().any(|local| local.to_canonical() == ip)
            });
        let mut reply = [0; 17];
        reply[..16].copy_from_slice(&request[..16]);
        reply[16] = u8::from(permitted);
        send(&reply)?;
    }
}

#[cfg(unix)]
pub(super) async fn permits(ip: IpAddr) -> bool {
    #[cfg(test)]
    {
        let folder = FOLDER.lock().unwrap().clone();
        if let Some(folder) = folder {
            return permits_in(&folder, ip).await;
        }
    }
    permits_in(std::path::Path::new("/run/align52"), ip).await
}

#[cfg(unix)]
async fn permits_in(directory: &std::path::Path, ip: IpAddr) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::unix::pipe::OpenOptions;
    // One exchange per FIFO pair. A timed-out answer can never authorize a later dial.
    static EXCHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let exchange = async {
        let _guard = EXCHANGE.lock().await;
        let mut reply = OpenOptions::new().open_receiver(directory.join("address-answer"))?;
        let mut ask = OpenOptions::new().open_sender(directory.join("address-ask"))?;
        let id = align52_proto::Uuid::new_v4();
        let mut request = [0; 32];
        request[..16].copy_from_slice(id.as_bytes());
        let addr = match ip {
            IpAddr::V4(v) => v.to_ipv6_mapped(),
            IpAddr::V6(v) => v,
        };
        request[16..].copy_from_slice(&addr.octets());
        ask.write_all(&request).await?;
        loop {
            let mut response = [0; 17];
            reply.read_exact(&mut response).await?;
            if &response[..16] == id.as_bytes() {
                return Ok::<_, io::Error>(response[16] == 1);
            }
        }
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(5), exchange).await,
        Ok(Ok(true))
    )
}

#[cfg(not(unix))]
pub(super) async fn permits(_: IpAddr) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::process::Command;
    #[cfg(unix)]
    #[test]
    fn the_companion_uses_a_fresh_reply_for_every_dial() {
        let dir = tempfile::tempdir().unwrap();
        assert!(
            Command::new("mkfifo")
                .current_dir(dir.path())
                .args(["address-ask", "address-answer"])
                .status()
                .unwrap()
                .success()
        );
        let ip: IpAddr = "1.2.3.4".parse().unwrap();
        let other: IpAddr = "2.3.4.5".parse().unwrap();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let permits = || rt.block_on(permits_in(dir.path(), ip));
        assert!(!permits());
        let mut relay = Command::new("sh")
            .current_dir(dir.path())
            .args(["-c", LINK])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = relay.stdout.take().unwrap();
        let mut output = relay.stdin.take().unwrap();
        let mut ready = [0];
        input.read_exact(&mut ready).unwrap();
        assert_eq!(ready, *b"R");
        let answerer = std::thread::spawn(move || {
            // Complete exactly two requests. Closing stdin ends the relay.
            let mut samples = [other, ip].into_iter();
            answer(
                input.take(64),
                |bytes| output.write_all(bytes),
                || Ok(BTreeSet::from([samples.next().unwrap()])),
            )
        });
        assert!(permits());
        assert!(!permits());
        assert_eq!(
            answerer.join().unwrap().unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert!(relay.wait().unwrap().success());
        assert!(!permits());
    }

    #[test]
    fn each_dial_reads_the_current_interfaces_and_fails_closed() {
        let destination: Ipv6Addr = "::ffff:1.2.3.4".parse().unwrap();
        let mut input = Vec::new();
        for id in 1..=5 {
            input.extend([id; 16]);
            input.extend(destination.octets());
        }
        let mut changes = [
            Ok(BTreeSet::from(["2.3.4.5".parse().unwrap()])),
            Ok(BTreeSet::from(["1.2.3.4".parse().unwrap()])),
            Ok(BTreeSet::new()),
            Err(io::Error::other("unavailable")),
            Ok(BTreeSet::from(["2.3.4.5".parse().unwrap()])),
        ]
        .into_iter();
        let mut output = Vec::new();
        assert_eq!(
            answer(
                &input[..],
                |bytes| output.write_all(bytes),
                || changes.next().unwrap()
            )
            .unwrap_err()
            .kind(),
            io::ErrorKind::UnexpectedEof
        );
        let mut expected = Vec::new();
        for (i, decision) in [1, 0, 0, 0, 1].into_iter().enumerate() {
            expected.extend([i as u8 + 1; 16]);
            expected.push(decision);
        }
        assert_eq!(output, expected);
    }
}
