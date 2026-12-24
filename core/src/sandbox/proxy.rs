//! Allowlisted HTTPS CONNECT egress proxy for `SandboxNetwork::Providers`.
//!
//! Runs inside a minimal companion container attached to both the sandbox's
//! private `--internal` network and the external bridge network. Only exact
//! provider hostnames (including the session-specific exception below) on port 443 are
//! permitted, and every resolved IP is verified to be publicly routable before
//! dialing (blocking loopback, RFC1918, link-local / cloud metadata, and DNS
//! rebinding).

use std::io::{self, Write as _};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_TUNNELS: usize = 64;
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub const READY_LINE: &str = "A52 PROXY READY";
/// What a relay that cannot reach its companion says in place of [`READY_LINE`], with why.
pub const FAILED_LINE: &str = "A52 PROXY FAILED";

/// Fixed by the host at creation, independent of which programs the image contains.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Policy {
    Providers,
    Antigravity,
    Full,
}

impl Policy {
    pub(super) fn for_sandbox(
        network: align52_proto::SandboxNetwork,
        agent: Option<&str>,
    ) -> Option<Self> {
        use align52_proto::SandboxNetwork;
        match network {
            SandboxNetwork::None => None,
            SandboxNetwork::Full => Some(Self::Full),
            SandboxNetwork::Providers if agent == Some(super::agents::Family::Antigravity.id()) => {
                Some(Self::Antigravity)
            }
            SandboxNetwork::Providers => Some(Self::Providers),
        }
    }

    pub(super) fn flag(self) -> &'static str {
        match self {
            Self::Providers => "",
            Self::Antigravity => "--antigravity",
            Self::Full => "--full",
        }
    }
}

// One private tmpfs per companion. A fixed number of distinct refusals bounds both
// memory and writes, even if a program in the sandbox keeps asking for new names.
pub(super) const REFUSED_FILE: &str = "/run/align52/refused-hosts";
const MAX_REFUSED: usize = 16;

#[derive(Debug, Default)]
struct Refusals {
    hosts: Mutex<Vec<String>>,
    file: Option<PathBuf>,
}

fn authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

impl Refusals {
    // Only the parsed destination crosses this boundary. Never store request text.
    fn record(&self, host: &str, port: u16) {
        let mut hosts = self.hosts.lock().unwrap();
        if hosts.len() == MAX_REFUSED {
            return;
        }
        let name = authority(host, port);
        if hosts.contains(&name) {
            return;
        }
        hosts.push(name);
        if let Some(path) = &self.file {
            let next = path.with_extension("new");
            // A concurrent read sees a complete snapshot. Diagnostics must never
            // change a denial into an error or interrupt the proxy.
            let _ =
                std::fs::write(&next, hosts.join("\n")).and_then(|()| std::fs::rename(next, path));
        }
    }
}

/// Validate the companion's snapshot again before passing it on to the window.
pub(super) fn refused_hosts(bytes: &[u8]) -> Vec<String> {
    let mut hosts = Vec::new();
    for line in std::str::from_utf8(bytes)
        .unwrap_or_default()
        .lines()
        .take(MAX_REFUSED)
    {
        if let Some((host, port)) = parse_host_port(line) {
            let name = authority(&host, port);
            if !hosts.contains(&name) {
                hosts.push(name);
            }
        }
    }
    hosts
}

#[derive(Debug)]
pub struct ProxyConfig {
    refused: Refusals,
    pub listen: SocketAddr,
    pub policy: Policy,
    pub ready_file: Option<PathBuf>,
    /// Extra `(lowercase_host, port)` pairs allowed ONLY in tests / fixture builds.
    pub allow_extra: Vec<(String, u16)>,
    /// Whether `allow_extra` entries may resolve to private/loopback IPs (tests / fixtures only).
    pub allow_private_for_extra: bool,
}

impl ProxyConfig {
    pub fn production(listen: SocketAddr, ready_file: Option<PathBuf>) -> Self {
        Self {
            refused: Refusals::default(),
            listen,
            policy: Policy::Providers,
            ready_file,
            allow_extra: Vec::new(),
            allow_private_for_extra: false,
        }
    }
    fn permits_authority(&self, host: &str, port: u16, fixture: bool) -> bool {
        if matches!(
            host,
            "host.docker.internal" | "gateway.docker.internal" | "host.containers.internal"
        ) {
            return false;
        }
        // Linux agy 1.6.1 checks /oauth2/v2/userinfo after sign-in (observed eligibility
        // failure and binary URL, https://antigravity.google/docs/business/networking/).
        // CONNECT grants the whole shared host, so keep it off the common list.
        let userinfo = self.policy == Policy::Antigravity && host == "www.googleapis.com";
        self.policy == Policy::Full
            || fixture
            || (port == 443 && (userinfo || align52_proto::is_allowed_provider_host(host)))
    }
}

/// Returns `true` only for globally routable unicast IP addresses.
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    if ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
    {
        return false;
    }
    // 0.0.0.0/8 ("this network")
    if o[0] == 0 {
        return false;
    }
    // 100.64.0.0/10 (Carrier-Grade NAT, RFC 6598)
    if o[0] == 100 && (o[1] & 0xc0) == 64 {
        return false;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return false;
    }
    // 198.18.0.0/15 (benchmarking)
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    if o[..3] == [192, 88, 99] {
        return false;
    }
    // 240.0.0.0/4 (reserved)
    if o[0] >= 240 {
        return false;
    }
    true
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_v4(v4);
    }
    let seg = ip.segments();
    // Global unicast only. Exclude protocol assignments, documentation, 6to4
    // and IPv6 segment-routing SIDs. NAT64 and local-use prefixes fall outside /3.
    seg[0] & 0xe000 == 0x2000
        && !(seg[0] == 0x2001 && (seg[1] < 0x200 || seg[1] == 0xdb8))
        && seg[0] != 0x2002
        && !(seg[0] == 0x3fff && seg[1] & 0xf000 == 0)
}

/// CLI entrypoint for `align52 sandbox-proxy --listen <addr:port> [--ready-file <path>]`.
pub fn run_cli(args: Vec<std::ffi::OsString>) -> Result<(), String> {
    let mut policy = Policy::Providers;
    let mut refused = Refusals::default();
    #[cfg(unix)]
    let (mut socket, mut relay) = (false, false);
    let mut listen: Option<SocketAddr> = None;
    let mut ready_file: Option<PathBuf> = None;
    #[allow(unused_mut)]
    let mut allow_extra: Vec<(String, u16)> = Vec::new();
    #[allow(unused_mut)]
    let mut allow_private_for_extra = false;

    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let Some(flag) = arg.to_str() else {
            return Err("sandbox-proxy arguments must be UTF-8".into());
        };
        match flag {
            #[cfg(unix)]
            "--unix" => socket = true,
            #[cfg(unix)]
            "--relay" => relay = true,
            "--record-refusals" => refused.file = Some(REFUSED_FILE.into()),
            "--full" => policy = Policy::Full,
            "--antigravity" => policy = Policy::Antigravity,
            "--listen" => {
                let value = iter
                    .next()
                    .and_then(|v| v.into_string().ok())
                    .ok_or("sandbox-proxy --listen needs <ip:port>")?;
                listen = Some(
                    value
                        .parse()
                        .map_err(|_| format!("invalid --listen address: {value}"))?,
                );
            }
            "--ready-file" => {
                let value = iter
                    .next()
                    .ok_or("sandbox-proxy --ready-file needs a path")?;
                ready_file = Some(PathBuf::from(value));
            }
            #[cfg(feature = "fixtures")]
            "--allow-host" => {
                let value = iter
                    .next()
                    .and_then(|v| v.into_string().ok())
                    .ok_or("sandbox-proxy --allow-host needs <host:port>")?;
                let (host, port) = parse_host_port(&value)
                    .ok_or_else(|| format!("invalid --allow-host: {value}"))?;
                allow_extra.push((host, port));
                allow_private_for_extra = true;
            }
            other => return Err(format!("unknown sandbox-proxy argument: {other}")),
        }
    }

    let listen = listen.ok_or("sandbox-proxy requires --listen <ip:port>")?;
    let config = ProxyConfig {
        refused,
        policy,
        listen,
        ready_file,
        allow_extra,
        allow_private_for_extra,
    };

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("could not start proxy runtime: {e}"))?;
    #[cfg(unix)]
    if socket || relay {
        return runtime
            .block_on(socket_proxy(config, relay))
            .map_err(|e| format!("The sandbox proxy could not start: {e}"));
    }
    runtime
        .block_on(serve(config))
        .map_err(|e| format!("sandbox-proxy failed: {e}"))
}

fn ready(config: &ProxyConfig) -> io::Result<()> {
    say(config, READY_LINE)
}

/// One line to whoever waits on the ready file: [`READY_LINE`], or [`FAILED_LINE`] and why.
fn say(config: &ProxyConfig, line: &str) -> io::Result<()> {
    if let Some(path) = &config.ready_file {
        let mut file = std::fs::OpenOptions::new().write(true).open(path)?;
        writeln!(file, "{line}")?;
        file.flush()?;
    }
    Ok(())
}

/// Where the companion listens on Podman: a socket in a volume mounted into this companion and,
/// read-only, into its one sandbox, and into nothing else.
#[cfg(unix)]
const SOCKET: &str = "/run/align52-egress/proxy.sock";

/// Binds the companion's socket so that the sandbox's user can connect to it. The companion runs
/// as its own user and under `umask 077`, so the socket would be its user's alone, and the sandbox's
/// relay, another user, would be refused every connect. 0666 lets any user connect; the volume
/// it is in is mounted only into this companion and, read-only, into this one sandbox.
#[cfg(unix)]
fn bind_socket(path: &std::path::Path) -> io::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::PermissionsExt as _;
    let listener = tokio::net::UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o666))?;
    Ok(listener)
}

/// The sandbox's relay: it listens where the sandbox's programs find their proxy and carries each
/// connection to the companion's socket. It says ready only after one connect to that socket worked,
/// so a way out that does not work stops the sandbox's start with its reason, instead of a sandbox
/// that starts and then cannot reach its provider.
#[cfg(unix)]
async fn relay(config: ProxyConfig, socket: &std::path::Path) -> io::Result<()> {
    use tokio::net::UnixStream;
    let permits = Arc::new(Semaphore::new(MAX_TUNNELS));
    let tcp = TcpListener::bind(config.listen).await?;
    if let Err(e) = UnixStream::connect(socket).await {
        let why = format!("the sandbox cannot reach its egress proxy ({e})");
        let _ = say(&config, &format!("{FAILED_LINE} {why}"));
        return Err(io::Error::new(e.kind(), why));
    }
    ready(&config)?;
    let socket = socket.to_owned();
    loop {
        let (mut client, _) = tcp.accept().await?;
        let Ok(permit) = permits.clone().try_acquire_owned() else {
            continue;
        };
        let socket = socket.clone();
        tokio::spawn(async move {
            let _permit = permit;
            if let Ok(mut server) = UnixStream::connect(&socket).await {
                let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
            }
        });
    }
}

pub async fn serve(config: ProxyConfig) -> io::Result<()> {
    let listener = TcpListener::bind(config.listen).await?;
    ready(&config)?;
    serve_listener(listener, Arc::new(config)).await
}

#[cfg(unix)]
async fn socket_proxy(config: ProxyConfig, relay: bool) -> io::Result<()> {
    if relay {
        return self::relay(config, std::path::Path::new(SOCKET)).await;
    }
    let permits = Arc::new(Semaphore::new(MAX_TUNNELS));
    let listener = bind_socket(std::path::Path::new(SOCKET))?;
    ready(&config)?;
    let config = Arc::new(config);
    loop {
        let (client, _) = listener.accept().await?;
        let Ok(permit) = permits.clone().try_acquire_owned() else {
            continue;
        };
        let config = config.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _ = handle_client(client, &config).await;
        });
    }
}

pub async fn serve_listener(listener: TcpListener, config: Arc<ProxyConfig>) -> io::Result<()> {
    let permits = Arc::new(Semaphore::new(MAX_TUNNELS));
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    loop {
        #[cfg(unix)]
        let accepted = tokio::select! {
            res = listener.accept() => res,
            _ = term.recv() => return Ok(()),
            _ = tokio::signal::ctrl_c() => return Ok(()),
        };
        #[cfg(not(unix))]
        let accepted = tokio::select! {
            res = listener.accept() => res,
            _ = tokio::signal::ctrl_c() => return Ok(()),
        };
        let (stream, _) = accepted?;
        let Ok(permit) = permits.clone().try_acquire_owned() else {
            let mut stream = stream;
            let _ = write_error(&mut stream, 503, "Service Unavailable").await;
            continue;
        };
        let cfg = config.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _ = handle_client(stream, &cfg).await;
        });
    }
}

async fn handle_client(
    mut client: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    config: &ProxyConfig,
) -> io::Result<()> {
    let mut buf = Vec::with_capacity(1024);
    let header_end =
        match tokio::time::timeout(HEADER_TIMEOUT, read_headers(&mut client, &mut buf)).await {
            Ok(Ok(Some(end))) => end,
            Ok(Ok(None)) => {
                let _ = write_error(&mut client, 431, "Request Header Fields Too Large").await;
                return Ok(());
            }
            Ok(Err(_)) | Err(_) => return Ok(()),
        };

    let head = std::str::from_utf8(&buf[..header_end]).unwrap_or("");
    let first_line = head.lines().next().unwrap_or("").trim_end_matches('\r');
    let mut parts = first_line.split_whitespace();
    let Some(method) = parts.next() else {
        let _ = write_error(&mut client, 400, "Bad Request").await;
        return Ok(());
    };
    let Some(target) = parts.next() else {
        let _ = write_error(&mut client, 400, "Bad Request").await;
        return Ok(());
    };
    let Some(version) = parts.next() else {
        let _ = write_error(&mut client, 400, "Bad Request").await;
        return Ok(());
    };
    if parts.next().is_some() || !matches!(version, "HTTP/1.0" | "HTTP/1.1") {
        let _ = write_error(&mut client, 400, "Bad Request").await;
        return Ok(());
    }

    let tunnel = method.eq_ignore_ascii_case("CONNECT");
    let destination = if tunnel {
        parse_host_port(target)
    } else {
        // Absolute-form HTTP requests are sent directly to the pinned origin.
        // Never forward to another proxy chosen by the request.
        target.strip_prefix("http://").and_then(|uri| {
            let authority = uri.split(['/', '?', '#']).next()?;
            if authority.contains('@') {
                return None;
            }
            parse_host_port(authority).or_else(|| parse_host_port(&format!("{authority}:80")))
        })
    };
    let Some((host, port)) = destination else {
        let _ = write_error(&mut client, 403, "Forbidden").await;
        return Ok(());
    };

    let matched_extra = config
        .allow_extra
        .iter()
        .any(|(h, p)| *p == port && h == &host);
    if (!tunnel && config.policy != Policy::Full)
        || !config.permits_authority(&host, port, matched_extra)
    {
        config.refused.record(&host, port);
        let _ = write_error(&mut client, 403, "Forbidden").await;
        return Ok(());
    }

    let allow_private = matched_extra && config.allow_private_for_extra;
    let resolved = match tokio::time::timeout(
        CONNECT_TIMEOUT,
        tokio::net::lookup_host((host.as_str(), port)),
    )
    .await
    {
        Ok(Ok(addrs)) => addrs.collect::<Vec<_>>(),
        _ => {
            let _ = write_error(&mut client, 502, "Bad Gateway").await;
            return Ok(());
        }
    };

    let mut upstream = None;
    let mut attempted = false;
    for addr in resolved {
        if !allow_private
            && !(is_public_ip(addr.ip()) && super::address_policy::permits(addr.ip()).await)
        {
            continue;
        }
        attempted = true;
        if let Ok(Ok(conn)) = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(addr)).await
        {
            upstream = Some(conn);
            break;
        }
    }
    if !attempted {
        config.refused.record(&host, port);
        return write_error(&mut client, 403, "Forbidden").await;
    }
    let Some(mut upstream) = upstream else {
        let _ = write_error(&mut client, 502, "Bad Gateway").await;
        return Ok(());
    };
    let _ = upstream.set_nodelay(true);

    if tunnel {
        client
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await?;
        client.flush().await?;
    } else {
        upstream.write_all(&buf[..header_end]).await?;
    }

    // Forward any bytes already buffered beyond the CONNECT headers.
    let extra = &buf[header_end..];
    if !extra.is_empty() {
        upstream.write_all(extra).await?;
    }

    let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
    Ok(())
}

fn parse_host_port(target: &str) -> Option<(String, u16)> {
    if let Ok(addr) = target.parse::<SocketAddr>() {
        return (addr.port() != 0).then(|| (addr.ip().to_string(), addr.port()));
    }
    if target.chars().any(char::is_control) {
        return None;
    }
    let (raw_host, raw_port) = target.rsplit_once(':')?;
    let port: u16 = raw_port.parse().ok()?;
    if port == 0 {
        return None;
    }
    let host = raw_host.strip_suffix('.').unwrap_or(raw_host);
    if host.is_empty() || host.len() > 253 || !host.is_ascii() {
        return None;
    }
    if !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return None;
    }
    Some((host.to_ascii_lowercase(), port))
}

async fn read_headers(
    stream: &mut (impl tokio::io::AsyncRead + Unpin),
    buf: &mut Vec<u8>,
) -> io::Result<Option<usize>> {
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            return Ok(Some(pos + 4));
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Ok(None);
        }
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let take = n.min(MAX_HEADER_BYTES - buf.len());
        buf.extend_from_slice(&chunk[..take]);
    }
}

async fn write_error(
    stream: &mut (impl tokio::io::AsyncWrite + Unpin),
    status: u16,
    reason: &str,
) -> io::Result<()> {
    let response =
        format!("HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    stream.write_all(response.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The companion runs as its own user under `umask 077`; its socket is still one the
    /// sandbox's user, another user, can connect to.
    #[cfg(unix)]
    #[test]
    fn the_companions_socket_is_one_the_sandboxs_user_can_connect_to() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proxy.sock");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let _listener = rt.block_on(async { bind_socket(&path) }).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o666, "{mode:o}");
    }

    /// A relay that cannot reach its companion's socket says why in place of ready, and stops.
    #[cfg(unix)]
    #[test]
    fn the_relay_does_not_say_ready_when_it_cannot_reach_its_companion() {
        let dir = tempfile::tempdir().unwrap();
        let ready_file = dir.path().join("ready");
        std::fs::write(&ready_file, "").unwrap();
        let config =
            ProxyConfig::production("127.0.0.1:0".parse().unwrap(), Some(ready_file.clone()));
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let ended = rt.block_on(async {
            tokio::time::timeout(
                Duration::from_secs(10),
                relay(config, &dir.path().join("absent.sock")),
            )
            .await
        });
        let failed = ended.expect("the relay stops at once").unwrap_err();
        assert!(
            failed.to_string().contains("cannot reach its egress proxy"),
            "{failed}"
        );
        let said = std::fs::read_to_string(&ready_file).unwrap();
        assert!(said.starts_with(FAILED_LINE), "{said}");
        assert!(!said.contains(READY_LINE), "{said}");
    }

    #[test]
    fn only_a_sandbox_started_for_antigravity_can_reach_google_userinfo() {
        use align52_proto::SandboxNetwork;
        for agent in [
            Some("agy"),
            Some("claude"),
            Some("codex"),
            Some("opencode"),
            None,
        ] {
            let mut cfg = ProxyConfig::production(([127, 0, 0, 1], 0).into(), None);
            assert_eq!(Policy::for_sandbox(SandboxNetwork::None, agent), None);
            assert_eq!(
                Policy::for_sandbox(SandboxNetwork::Full, agent),
                Some(Policy::Full)
            );
            cfg.policy = Policy::for_sandbox(SandboxNetwork::Providers, agent).unwrap();
            let agy = agent == Some("agy");
            assert_eq!(cfg.policy.flag(), if agy { "--antigravity" } else { "" });
            for port in [1, 80, 442, 443, 444, 8443, 65535] {
                assert_eq!(
                    cfg.permits_authority("www.googleapis.com", port, false),
                    agy && port == 443,
                    "{agent:?} {port}"
                );
            }
            for host in align52_proto::MODEL_PROVIDER_HOSTS {
                assert!(cfg.permits_authority(host, 443, false));
            }
            for host in [
                "googleapis.com",
                "x.www.googleapis.com",
                "www.googleapis.com.example",
                "www-googleapis.com",
                "www.googleapis.com..",
                "www.googleapis.com.evil",
                "accounts.google.com",
                "antigravity.google",
                "cloudresourcemanager.googleapis.com",
                "storage.googleapis.com",
                "play.googleapis.com",
                "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
                "antigravity-hub-auto-updater-974169037036.us-central1.run.app",
            ] {
                assert!(!cfg.permits_authority(host, 443, false), "{agent:?} {host}");
            }
        }
    }

    #[tokio::test]
    async fn refusals_are_bounded_distinct_destinations_private_to_one_companion() {
        async fn deny(cfg: &ProxyConfig, request: &str) {
            let (mut client, stream) = tokio::io::duplex(2048);
            let request = format!(
                "{request} HTTP/1.1\r\nHost: header.example\r\nX-Private: hidden\r\n\r\nbody"
            );
            client.write_all(request.as_bytes()).await.unwrap();
            handle_client(stream, cfg).await.unwrap();
            let mut answer = String::new();
            client.read_to_string(&mut answer).await.unwrap();
            assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
        }
        let dir = tempfile::tempdir().unwrap();
        let companion = |name: &str| {
            let mut cfg = ProxyConfig::production(([127, 0, 0, 1], 0).into(), None);
            cfg.refused.file = Some(dir.path().join(name));
            cfg
        };
        let first = companion("one");
        let mut second = companion("two");
        let snapshot = |name: &str| std::fs::read(dir.path().join(name)).unwrap();
        deny(&first, "CONNECT WWW.Googleapis.COM.:443").await;
        deny(&first, "CONNECT www.googleapis.com:443").await;
        deny(&first, "CONNECT www.googleapis.com:8443").await;
        deny(&first, "GET http://blocked.example/private?query").await;
        deny(&first, "CONNECT user@hidden.example:443").await;
        deny(&first, "CONNECT hidden.example/private:443").await;
        deny(&first, "GET http://user@hidden.example/private").await;
        deny(&first, "GET http://api.anthropic.com:443/private").await;
        assert_eq!(snapshot("one"), b"www.googleapis.com:443\nwww.googleapis.com:8443\nblocked.example:80\napi.anthropic.com:443");
        assert!(!dir.path().join("two").exists());
        for i in 0..MAX_REFUSED * 2 {
            deny(&first, &format!("CONNECT host-{i}.example:443")).await;
        }
        let hosts = refused_hosts(&snapshot("one"));
        assert_eq!(hosts.len(), MAX_REFUSED);
        assert_eq!(snapshot("one"), hosts.join("\n").as_bytes());
        assert_eq!(hosts[0], "www.googleapis.com:443");
        second.policy = Policy::Full;
        deny(&second, "CONNECT [::1]:8080").await;
        assert_eq!(refused_hosts(&snapshot("two")), ["[::1]:8080"]);
        assert_eq!(
            refused_hosts(
                b"user@a.test:80\na.test/path:443\na.test:443\nA.TEST:443\nHost: a.test:443"
            ),
            ["a.test:443"]
        );
    }

    #[test]
    fn full_accepts_public_ports_and_refuses_runtime_hostnames() {
        let mut config = ProxyConfig::production("127.0.0.1:0".parse().unwrap(), None);
        config.policy = Policy::Full;
        for port in [1, 80, 443, 8443, 65535] {
            assert!(config.permits_authority("external.example", port, false));
            assert!(!config.permits_authority("host.docker.internal", port, false));
        }
    }

    #[test]
    fn public_ip_filter_rejects_private_loopback_link_local_and_mapped_addresses() {
        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "::1",
            "::",
            "fc00::1",
            "fd12::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.1",
            "2001:db8::1",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(!is_public_ip(ip), "expected {blocked} to be blocked");
        }
        for allowed in ["1.1.1.1", "8.8.8.8", "104.18.0.1", "2606:4700:4700::1111"] {
            let ip: IpAddr = allowed.parse().unwrap();
            assert!(is_public_ip(ip), "expected {allowed} to be public");
        }
    }

    /// "Model providers only" lets an agent's sign-in made in the sandbox reach its maker's token
    /// host, on 443 only, and nothing else of the maker's sign-in: its pages open in the person's
    /// browser (`MODEL_PROVIDER_HOSTS`).
    #[test]
    fn the_way_out_lets_a_sign_in_reach_its_token_host_and_nothing_wider() {
        let cfg = ProxyConfig::production(([127, 0, 0, 1], 0).into(), None);
        for host in [
            "platform.claude.com",
            "auth.openai.com",
            "oauth2.googleapis.com",
            "cloudcode-pa.googleapis.com",
            "daily-cloudcode-pa.googleapis.com",
            "aicode.googleapis.com",
            "api.anthropic.com",
        ] {
            assert!(cfg.permits_authority(host, 443, false), "{host}");
            assert!(!cfg.permits_authority(host, 80, false), "{host}:80");
        }
        for host in [
            "claude.ai",
            "claude.com",
            "console.anthropic.com",
            "x.platform.claude.com",
            "platform.claude.com.example",
            "auth.api.openai.org",
            "accounts.google.com",
            "oauth2.googleapis.com.example",
        ] {
            assert!(!cfg.permits_authority(host, 443, false), "{host}");
        }
    }

    #[test]
    fn connect_proxy_allows_permitted_host_and_rejects_disallowed_hosts_and_methods() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            // Mock upstream provider echoing a fixed line.
            let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let up_port = upstream.local_addr().unwrap().port();
            let up_task = tokio::spawn(async move {
                let (mut s, _) = upstream.accept().await.unwrap();
                let mut buf = [0u8; 64];
                let n = s.read(&mut buf).await.unwrap();
                assert_eq!(&buf[..n], b"ping-provider");
                s.write_all(b"pong-provider").await.unwrap();
            });

            let proxy_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let proxy_addr = proxy_listener.local_addr().unwrap();
            let cfg = Arc::new(ProxyConfig {
                allow_extra: vec![("localhost".into(), up_port)],
                allow_private_for_extra: true,
                ..ProxyConfig::production(proxy_addr, None)
            });
            let proxy_task = tokio::spawn(serve_listener(proxy_listener, cfg));

            async fn round_trip(addr: SocketAddr, req: &[u8]) -> String {
                let mut s = TcpStream::connect(addr).await.unwrap();
                s.write_all(req).await.unwrap();
                let mut resp = Vec::new();
                s.read_to_end(&mut resp).await.unwrap();
                String::from_utf8_lossy(&resp).into_owned()
            }

            // Disallowed domain, wrong port, IP literal, and plain HTTP GET all receive 403.
            assert!(
                round_trip(
                    proxy_addr,
                    b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n"
                )
                .await
                .starts_with("HTTP/1.1 403")
            );
            assert!(
                round_trip(
                    proxy_addr,
                    b"CONNECT api.anthropic.com:80 HTTP/1.1\r\nHost: api.anthropic.com:80\r\n\r\n"
                )
                .await
                .starts_with("HTTP/1.1 403")
            );
            assert!(
                round_trip(
                    proxy_addr,
                    b"CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n"
                )
                .await
                .starts_with("HTTP/1.1 403")
            );
            assert!(
                round_trip(
                    proxy_addr,
                    b"CONNECT 169.254.169.254:80 HTTP/1.1\r\nHost: 169.254.169.254:80\r\n\r\n"
                )
                .await
                .starts_with("HTTP/1.1 403")
            );
            assert!(
                round_trip(
                    proxy_addr,
                    b"GET http://api.anthropic.com/ HTTP/1.1\r\nHost: api.anthropic.com\r\n\r\n"
                )
                .await
                .starts_with("HTTP/1.1 403")
            );

            // Permitted host tunnels bidirectionally.
            let mut conn = TcpStream::connect(proxy_addr).await.unwrap();
            let req = format!(
                "CONNECT localhost:{up_port} HTTP/1.1\r\nHost: localhost:{up_port}\r\n\r\n"
            );
            conn.write_all(req.as_bytes()).await.unwrap();
            let mut head = [0u8; 64];
            let n = conn.read(&mut head).await.unwrap();
            assert!(
                std::str::from_utf8(&head[..n])
                    .unwrap()
                    .starts_with("HTTP/1.1 200")
            );
            conn.write_all(b"ping-provider").await.unwrap();
            let mut reply = [0u8; 64];
            let n = conn.read(&mut reply).await.unwrap();
            assert_eq!(&reply[..n], b"pong-provider");
            drop(conn);

            up_task.await.unwrap();
            proxy_task.abort();
        });
    }
}
