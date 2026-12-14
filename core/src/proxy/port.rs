//! Check the server side of the connected socket before releasing any bytes.
//! The complete tuple distinguishes this connection from a replacement listener.
use align52_proto::mux::ErrorCode;
use std::net::SocketAddr;

#[cfg(any(test, target_os = "linux"))]
fn endpoint(addr: SocketAddr) -> String {
    use std::net::IpAddr;
    let words = match addr.ip() {
        IpAddr::V4(ip) => format!("{:08X}", u32::from_ne_bytes(ip.octets())),
        IpAddr::V6(ip) => ip
            .octets()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|w| format!("{:08X}", u32::from_ne_bytes(*w)))
            .collect(),
    };
    format!("{words}:{:04X}", addr.port())
}

/// What the kernel's table says of the server's side of one connection.
#[cfg(any(test, target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq)]
enum Side {
    /// Not listed as established: still in its handshake, or not in this table at all.
    Absent,
    /// Established, and waiting for the server to accept it. Until then it belongs to no socket:
    /// the kernel names no inode for it, and older kernels name root as its owner. (Linux 6.18
    /// names the listener's owner.)
    Waiting,
    Owned(u32),
}

#[cfg(any(test, target_os = "linux"))]
fn side(table: &str, server: SocketAddr, client: SocketAddr) -> Side {
    let (server, client) = (endpoint(server), endpoint(client));
    table
        .lines()
        .find_map(|line| {
            let mut fields = line.split_ascii_whitespace().skip(1);
            if !(fields.next()? == server && fields.next()? == client && fields.next()? == "01") {
                return None;
            }
            let uid = fields.nth(3)?.parse().ok()?;
            let inode: u64 = fields.nth(1)?.parse().ok()?;
            Some(if inode == 0 {
                Side::Waiting
            } else {
                Side::Owned(uid)
            })
        })
        .unwrap_or(Side::Absent)
}

/// How long the server's side of a connection may take to appear as established. `connect`
/// returns once the client's side is: the kernel lists the server's side as in its handshake
/// until the last packet reaches it, a few milliseconds later under WSL 2.
#[cfg(target_os = "linux")]
const SETTLE: std::time::Duration = std::time::Duration::from_millis(250);

/// How long a server may leave a connection waiting before it accepts it. A dev server in the
/// middle of a build does, for as long as the build takes.
#[cfg(target_os = "linux")]
const ACCEPT: std::time::Duration = std::time::Duration::from_secs(10);

/// What `look` finds, looked for again until the side has an owner: for `settle` while it is
/// absent, for `accept` while it waits. The looks start 2 ms apart and grow to 50 ms apart.
#[cfg(any(test, target_os = "linux"))]
fn settled(
    settle: std::time::Duration,
    accept: std::time::Duration,
    mut look: impl FnMut() -> Side,
) -> Side {
    let start = std::time::Instant::now();
    let mut pause = std::time::Duration::from_millis(2);
    loop {
        let seen = look();
        let limit = match seen {
            Side::Owned(_) => return seen,
            Side::Waiting => accept,
            Side::Absent => settle,
        };
        if start.elapsed() >= limit {
            return seen;
        }
        std::thread::sleep(pause);
        pause = (pause * 2).min(std::time::Duration::from_millis(50));
    }
}

pub(super) async fn connect(port: u16) -> Result<tokio::net::TcpStream, ErrorCode> {
    let addresses = [
        SocketAddr::from(([127, 0, 0, 1], port)),
        SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, port)),
    ];
    let stream = tokio::net::TcpStream::connect(&addresses[..])
        .await
        .map_err(|_| ErrorCode::Unavailable)?;
    #[cfg(target_os = "linux")]
    {
        let server = stream.peer_addr().map_err(|_| ErrorCode::Unsupported)?;
        let client = stream.local_addr().map_err(|_| ErrorCode::Unsupported)?;
        let seen = tokio::task::spawn_blocking(move || {
            let listed = |path, server, client| {
                std::fs::read_to_string(path).map_or(Side::Absent, |t| side(&t, server, client))
            };
            settled(SETTLE, ACCEPT, || {
                let (SocketAddr::V4(s), SocketAddr::V4(c)) = (server, client) else {
                    return listed("/proc/net/tcp6", server, client);
                };
                match listed("/proc/net/tcp", server, client) {
                    Side::Absent => listed(
                        "/proc/net/tcp6",
                        SocketAddr::from((s.ip().to_ipv6_mapped(), s.port())),
                        SocketAddr::from((c.ip().to_ipv6_mapped(), c.port())),
                    ),
                    seen => seen,
                }
            })
        })
        .await
        .map_err(|_| ErrorCode::Unsupported)?;
        let own = crate::sys::own_uid().map_err(|_| ErrorCode::Unsupported)?;
        match seen {
            Side::Owned(uid) if uid == own => Ok(stream),
            Side::Owned(_) => Err(ErrorCode::Denied),
            // The server holds the connection and does not take it: it is there, and not answering.
            Side::Waiting => Err(ErrorCode::Unavailable),
            Side::Absent => Err(ErrorCode::Unsupported),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        drop(stream);
        Err(ErrorCode::Unsupported)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn row(local: SocketAddr, remote: SocketAddr, state: &str, uid: u32, inode: u64) -> String {
        format!(
            "0: {} {} {state} q t r {uid} 0 {inode}",
            endpoint(local),
            endpoint(remote)
        )
    }

    #[test]
    fn preview_checks_the_server_uid_on_this_connection() {
        let server = "127.0.0.1:8080".parse().unwrap();
        let client = "127.0.0.1:45000".parse().unwrap();
        let table = format!(
            "{}\n{}",
            row(client, server, "01", 501, 42),
            row(server, client, "01", 502, 43)
        );
        assert_eq!(side(&table, server, client), Side::Owned(502));
        assert_eq!(
            side(&table, server, "127.0.0.1:45001".parse().unwrap()),
            Side::Absent
        );
    }

    /// As WSL 2 lists a connection straight after `connect`: the server's side is still in its
    /// handshake (state 03), and established (01) on a later look.
    #[test]
    fn preview_waits_for_the_server_side_to_finish_its_handshake() {
        let server = "127.0.0.1:8080".parse().unwrap();
        let client = "127.0.0.1:45000".parse().unwrap();
        assert_eq!(
            side(&row(server, client, "03", 1000, 0), server, client),
            Side::Absent
        );
        let mut looks = 0;
        let found = settled(Duration::from_secs(5), Duration::ZERO, || {
            looks += 1;
            let state = if looks < 3 { "03" } else { "01" };
            side(&row(server, client, state, 1000, 42), server, client)
        });
        assert_eq!((found, looks), (Side::Owned(1000), 3));
        // A side that never finishes is given up after the limit, and at least one look.
        let mut looks = 0;
        let never = settled(Duration::from_millis(10), Duration::from_secs(5), || {
            looks += 1;
            side(&row(server, client, "03", 1000, 0), server, client)
        });
        assert!(never == Side::Absent && looks >= 1);
    }

    /// A connection the server has not accepted yet is established and belongs to no socket: the
    /// kernel lists it with no inode, and older kernels with root as its owner. That is nobody's,
    /// not root's.
    #[test]
    fn preview_waits_for_the_server_to_accept_before_reading_an_owner() {
        let server = "127.0.0.1:8080".parse().unwrap();
        let client = "127.0.0.1:45000".parse().unwrap();
        assert_eq!(
            side(&row(server, client, "01", 0, 0), server, client),
            Side::Waiting
        );
        // It may wait longer than a handshake takes, and is read once the server has it.
        let mut looks = 0;
        let found = settled(Duration::ZERO, Duration::from_secs(5), || {
            looks += 1;
            let (uid, inode) = if looks < 4 { (0, 0) } else { (1000, 42) };
            side(&row(server, client, "01", uid, inode), server, client)
        });
        assert_eq!((found, looks), (Side::Owned(1000), 4));
        // One that is never accepted is given up as waiting, never taken for root's.
        let never = settled(Duration::from_secs(5), Duration::from_millis(10), || {
            side(&row(server, client, "01", 0, 0), server, client)
        });
        assert_eq!(never, Side::Waiting);
    }

    #[test]
    fn looks_grow_apart() {
        let start = std::time::Instant::now();
        let mut looks = 0;
        settled(Duration::from_millis(120), Duration::ZERO, || {
            looks += 1;
            Side::Absent
        });
        // 2, 4, 8, 16, 32 and 50 ms apart: far fewer looks than one every 2 ms.
        assert!(
            looks <= 8 && start.elapsed() >= Duration::from_millis(120),
            "{looks}"
        );
    }
}
