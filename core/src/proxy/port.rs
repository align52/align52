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

#[cfg(any(test, target_os = "linux"))]
fn owner(table: &str, server: SocketAddr, client: SocketAddr) -> Option<u32> {
    let (server, client) = (endpoint(server), endpoint(client));
    table.lines().find_map(|line| {
        let mut fields = line.split_ascii_whitespace().skip(1);
        (fields.next()? == server && fields.next()? == client && fields.next()? == "01")
            .then(|| fields.nth(3)?.parse().ok())
            .flatten()
    })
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
        let uid = tokio::task::spawn_blocking(move || {
            let proc_owner =
                |path, server, client| owner(&std::fs::read_to_string(path).ok()?, server, client);
            if let (SocketAddr::V4(s), SocketAddr::V4(c)) = (server, client) {
                proc_owner("/proc/net/tcp", server, client).or_else(|| {
                    proc_owner(
                        "/proc/net/tcp6",
                        SocketAddr::from((s.ip().to_ipv6_mapped(), s.port())),
                        SocketAddr::from((c.ip().to_ipv6_mapped(), c.port())),
                    )
                })
            } else {
                proc_owner("/proc/net/tcp6", server, client)
            }
        })
        .await
        .ok()
        .flatten()
        .ok_or(ErrorCode::Unsupported)?;
        if uid == crate::sys::own_uid().map_err(|_| ErrorCode::Unsupported)? {
            Ok(stream)
        } else {
            Err(ErrorCode::Denied)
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
    #[test]
    fn preview_checks_the_server_uid_on_this_connection() {
        let server = "127.0.0.1:8080".parse().unwrap();
        let client = "127.0.0.1:45000".parse().unwrap();
        let table = format!(
            "0: {} {} 01 q t r 501 0 42\n1: {} {} 01 q t r 502 0 43",
            endpoint(client),
            endpoint(server),
            endpoint(server),
            endpoint(client)
        );
        assert_eq!(owner(&table, server, client), Some(502));
        assert_eq!(
            owner(&table, server, "127.0.0.1:45001".parse().unwrap()),
            None
        );
    }
}
