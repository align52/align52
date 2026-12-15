//! A key through Align52: the companion's side (design/agent-setup/NOTES.md,
//! "Where a design like this breaks", 2).
//!
//! A person gives Align52 a provider's API key once; it rests in this
//! computer's credential store. When a sandbox with a network starts, this
//! computer hands the key to the sandbox's companion (the container that is
//! the sandbox's only way out, running Align52's own image and binary as its
//! own unprivileged user) on the same `docker exec -i` standard input that
//! carries the companion's binary (`container::push_and_start_proxy`). The
//! companion's proxy reads it from there before it listens ([`read_keys`])
//! and keeps it in its memory only. The sandbox gets the proxy's address and
//! a stand-in key ([`STAND_IN`]); neither is secret.
//!
//! The trust lines, for the security review:
//!
//! - Nothing inside a sandbox is trusted, so nothing here rests on it. The
//!   key is never in the sandbox: not in its environment, its files, or
//!   anything it can reach. What a program in the sandbox can do is *use* the
//!   key through this route, for the provider's own model calls only, billed
//!   to the person: that is the told limit.
//! - A request here is answered only when it is addressed to the proxy
//!   itself (origin form, or the absolute form naming the proxy's own
//!   address, [`addressed`]), only for the method and path pairs of
//!   [`Provider::routes`], only with a body of at most [`MAX_BODY`] bytes, and
//!   only for [`MAX_TIME`] seconds. It goes to the provider's own host, a
//!   constant, over TLS only (`proto = "=https"`), to an address this
//!   companion looked up and checked as for any way out (`proxy::is_public_ip`
//!   and `address_policy::permits`), pinned for curl (`resolve`), and no
//!   redirect is followed. The `Host` a request names is never used.
//! - A request that carries another key (`authorization` or `x-api-key` with
//!   anything but the stand-in) is refused: the person's key is put on
//!   nothing but the stand-in's requests. Only the provider's own headers are
//!   passed on (`anthropic-*`, as its gateway page asks, and a few plain
//!   ones); cookies, proxy headers and the rest are dropped.
//! - The key is in no argument and no environment: curl is started with
//!   `-q --config -` and an empty environment, and reads its configuration,
//!   the key's header included, from a pipe; the request's body comes on a
//!   second pipe (`/dev/fd/3`). The buffer that held the configuration is
//!   overwritten once written. Nothing here logs; curl's own errors go
//!   nowhere.
//! - Nothing the sandbox sends is read by curl as an option (the security
//!   review of 2026-12-15 found a header's name that wrote lines of its own
//!   into the configuration). A request's head is printable ASCII in CR LF
//!   lines ([`clean_head`]), a header's name a token ([`token`]); the
//!   configuration holds only Align52's own lines, the key's header, the
//!   provider's address and a query of [`query_fits`] characters, and is not
//!   built if a line would not be one line; the path is the matched route's
//!   own; the headers passed on come on a third pipe (`/dev/fd/4`), which curl
//!   reads as headers, one a line. After the configuration, curl is told
//!   again: TLS only, also after a redirect, and no redirect ([`CURL_LAST`]).
//! - Only a connection from the sandbox's own network, to the address
//!   listened on, reaches the route ([`may_reach`]); the companion's way out
//!   is another network, whose containers get no answer.
//! - Answers stream: curl runs with `no-buffer`, and what it prints is passed
//!   on as it comes, the connection closed at its end.

// The route runs in a companion, a Linux container; elsewhere only its tests use it.
#![cfg_attr(not(unix), allow(dead_code))]

use std::fmt;
use std::io::{self, Read};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use crate::wiped::Wiped;

/// What the sandbox's agent is given in place of the key. Not secret: the
/// companion only checks that a request carries no other key.
pub const STAND_IN: &str = "align52-key-through-companion";

/// The largest request body passed on: the provider's own limit for a
/// request (Anthropic: 32 MB).
pub const MAX_BODY: usize = 32 << 20;
/// Seconds one request may take, its answer streamed to the end.
pub const MAX_TIME: u64 = 900;
/// Seconds to come about a connection to the provider.
const CONNECT: u64 = 15;
/// Seconds a sandbox has to send a request's body.
const BODY_TIME: Duration = Duration::from_secs(60);
/// Requests with the key at once; more wait for none and are refused.
const AT_ONCE: usize = 8;
/// What the bodies being read and passed on may hold together: two of the
/// largest, 64 MiB, within the companion's memory whatever eight requests
/// name. A body's length is charged before it is read and freed once curl has
/// it; a request that would pass the budget is refused at once ([`BUSY`]),
/// which a client may try again, rather than held waiting with its body unread.
const BODIES: usize = 64 << 20;
static BODY_BUDGET: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(BODIES);
/// The words of that refusal.
const BUSY: &str = "Other requests through Align52 with your key hold the companion's memory for bodies now; try again in a moment.";

/// The share of `budget` for a body of `length` bytes, or none while the
/// bodies in flight would pass it.
fn charge(
    budget: &tokio::sync::Semaphore,
    length: usize,
) -> Option<tokio::sync::SemaphorePermit<'_>> {
    budget.try_acquire_many(u32::try_from(length).ok()?).ok()
}

/// The capacity a body's buffer grows to when `more` bytes come and it holds
/// `capacity`: twice as much, at least enough, never past the body's
/// `length`, so the buffer never holds more than was charged for it.
fn room(capacity: usize, more: usize, length: usize) -> usize {
    capacity.saturating_mul(2).max(capacity + more).min(length)
}
/// Most bytes of the answer's headers.
const MAX_ANSWER_HEAD: usize = 64 << 10;
/// Most bytes of the keys handed at start.
const MAX_KEYS: usize = 4 << 10;

/// A provider the key route serves.
pub struct Provider {
    /// The name its key is handed and kept under.
    pub id: &'static str,
    /// Its own host; the only one a request with its key goes to.
    pub host: &'static str,
    /// The header its key is put in.
    key_header: &'static str,
    /// The method and path of each call passed on; anything else is refused.
    routes: &'static [(&'static str, &'static str)],
    /// Header names passed on by their beginning, beside the plain ones.
    passes: &'static [&'static str],
}

/// The providers. Anthropic's calls are the ones its gateway page names for
/// Claude Code (code.claude.com/docs/en/llm-gateway-protocol: `/v1/messages`,
/// `/v1/messages/count_tokens`, model discovery `GET /v1/models`); the key
/// goes in `x-api-key` (code.claude.com/docs/en/iam: "Sent as the
/// `X-Api-Key` header"), and `anthropic-*` headers pass unchanged, as that
/// page asks.
pub const PROVIDERS: &[Provider] = &[Provider {
    id: "anthropic",
    host: "api.anthropic.com",
    key_header: "x-api-key",
    routes: &[
        ("POST", "/v1/messages"),
        ("POST", "/v1/messages/count_tokens"),
        ("GET", "/v1/models"),
    ],
    passes: &["anthropic-", "x-stainless-"],
}];

pub fn provider(id: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| p.id == id)
}

/// The keys a companion was handed, by provider. Shown nowhere: `Debug`
/// names only the providers, and each key is overwritten when dropped.
#[derive(Default)]
pub struct Keys(Vec<(&'static Provider, Wiped)>);

impl fmt::Debug for Keys {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let ids: Vec<_> = self.0.iter().map(|(p, _)| p.id).collect();
        write!(f, "Keys({ids:?})")
    }
}

impl Keys {
    fn of(&self, provider: &Provider) -> Option<&str> {
        let kept = self.0.iter().find(|(p, _)| p.id == provider.id);
        kept.map(|(_, key)| key.reveal())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// A key as this computer hands it to a companion: `<provider> <key>` and a
/// line's end, kept like [`Keys`] until it is written.
pub struct Handed(Wiped, &'static str);

impl Clone for Handed {
    fn clone(&self) -> Self {
        Handed(Wiped::new(self.0.reveal().to_owned()), self.1)
    }
}

impl fmt::Debug for Handed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Handed(..)")
    }
}

impl Handed {
    /// `None` for a provider the route does not serve, or a key that is not
    /// 1 to 512 printable characters without a space, quote or backslash
    /// (`secrets::plain`, as the credential store keeps them).
    pub fn new(provider: &str, key: &str) -> Option<Handed> {
        let provider = self::provider(provider)?;
        crate::secrets::plain(key)
            .then(|| Handed(Wiped::new(format!("{} {key}\n", provider.id)), provider.id))
    }

    pub(super) fn bytes(&self) -> &[u8] {
        self.0.reveal().as_bytes()
    }

    /// The provider it is for.
    pub fn provider(&self) -> &'static str {
        self.1
    }
}

/// What a sandbox's start hands its companion for the key route: the keys,
/// and in a test the stand-in provider's `ip:port` (taken by fixture builds
/// only, whose companion then checks its certificate against
/// [`STAND_CA`]).
#[derive(Clone, Debug, Default)]
pub struct KeyStart {
    pub keys: Vec<Handed>,
    pub stand: Option<String>,
}

/// Where a test puts its stand-in provider's certificate authority in the
/// companion.
pub const STAND_CA: &str = "/run/align52/stand-ca.pem";

/// The name of a provider's key for sandboxes in the system's credential
/// store: one of its own, never a speech server's (those begin with
/// `https://` or `http://`, `speech::server`).
pub const ENTRY: &str = "sandbox-key:";

/// What the sandbox's agent is given for `provider` when its key goes
/// through Align52: the proxy's address and the stand-in, as `-e` words of
/// the sandbox's start. Neither is secret. Claude Code reads
/// `ANTHROPIC_BASE_URL` ("Override the API endpoint to route requests
/// through a proxy or gateway") and `ANTHROPIC_AUTH_TOKEN` ("Sent as the
/// `Authorization: Bearer` header"; it comes before `ANTHROPIC_API_KEY` and
/// asks no approval, which a key in `ANTHROPIC_API_KEY` does in an
/// interactive session): code.claude.com/docs/en/env-vars and
/// code.claude.com/docs/en/iam, read 2026-12-15 (pages of v2.1.337 and on).
pub fn agent_environment(provider: &str, proxy: &str) -> Vec<(&'static str, String)> {
    match provider {
        "anthropic" => vec![
            ("ANTHROPIC_BASE_URL", format!("http://{proxy}")),
            ("ANTHROPIC_AUTH_TOKEN", STAND_IN.to_owned()),
        ],
        _ => Vec::new(),
    }
}

/// Whether a sandbox on `runtime` is handed a key through Align52. Tried with
/// Docker only: on Podman the sandbox's way out is a relay inside the sandbox
/// to the companion's socket, untried with the route, so such a sandbox gets
/// no key and its agent signs in as without one.
pub fn serves(runtime: align52_proto::target::Runtime) -> bool {
    matches!(runtime, align52_proto::target::Runtime::Docker)
}

/// Whether this core's Claude Code runs on a key through Align52: in a
/// sandbox whose start Align52 gave the stand-in. Its turns are then paid by
/// the key and count toward no subscription's limits.
pub fn claude_on_key() -> bool {
    super::in_sandbox() && std::env::var("ANTHROPIC_AUTH_TOKEN").as_deref() == Ok(STAND_IN)
}

/// Reads the keys handed at start, to the end of `input`: lines of
/// `<provider> <key>`. Anything else ends the start: a companion that cannot
/// read what it was handed serves nothing with it.
pub fn read_keys(input: impl Read) -> io::Result<Keys> {
    // Room for the most that is read, from the start: a buffer that grew would
    // leave its outgrown copies of the keys behind. What fails is overwritten too.
    let mut read = Vec::with_capacity(MAX_KEYS + 1);
    if let Err(e) = input.take(MAX_KEYS as u64 + 1).read_to_end(&mut read) {
        crate::wiped::wipe(read);
        return Err(e);
    }
    let read = Wiped::new(String::from_utf8(read).map_err(|e| {
        crate::wiped::wipe(e.into_bytes());
        io::Error::from(io::ErrorKind::InvalidData)
    })?);
    let text = read.reveal();
    if text.len() > MAX_KEYS {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut keys = Keys::default();
    for line in text.lines().filter(|l| !l.is_empty()) {
        let (id, key) = line.split_once(' ').ok_or(io::ErrorKind::InvalidData)?;
        let provider = provider(id).ok_or(io::ErrorKind::InvalidData)?;
        if !crate::secrets::plain(key) || keys.of(provider).is_some() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        keys.0.push((provider, Wiped::new(key.to_owned())));
    }
    Ok(keys)
}

/// A request the key route answers, read from its head.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Asked {
    pub provider: &'static Provider,
    pub method: &'static str,
    /// The path sent on: the matched route's own, never the request's bytes.
    pub path: &'static str,
    /// The query sent on, of [`query_fits`] characters only; empty for none.
    pub query: String,
    /// The headers sent on, by name in lower case.
    pub headers: Vec<(String, String)>,
    pub length: usize,
}

impl PartialEq for Provider {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}
impl Eq for Provider {}
impl fmt::Debug for Provider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.id)
    }
}

/// Why a request is not passed on: its status and the words of its body.
pub(super) type Refused = (u16, &'static str);

/// Whether a request is addressed to the proxy itself: the origin form, or
/// the absolute form naming the proxy's own address (a client that sends
/// even this through its HTTP proxy).
pub(super) fn addressed(target: &str, listen: &SocketAddr) -> bool {
    target.starts_with('/')
        || target
            .strip_prefix(&format!("http://{listen}"))
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Whether a request's head is printable ASCII in lines that each end in CR
/// LF: no other byte below 0x20, no 0x7f, no byte above it, and no CR or LF
/// alone. `head` is without its last empty line.
pub(super) fn clean_head(head: &str) -> bool {
    let mut bytes = head.bytes().peekable();
    while let Some(b) = bytes.next() {
        match b {
            b'\r' if bytes.peek() == Some(&b'\n') => {
                bytes.next();
            }
            b' '..=b'~' => {}
            _ => return false,
        }
    }
    true
}

/// Whether `name` is a header's name as RFC 9110 has it (5.6.2, `token`).
pub(super) fn token(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// The characters a query passed on may hold: none that can end a quoted
/// value or a line.
pub(super) fn query_fits(query: &str) -> bool {
    query
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b"=&_.,-%".contains(&c))
}

/// Why a request that brings its own sign-in or key is refused, in words a
/// person reads where Claude Code shows the error.
pub const OTHER_KEY: &str = "This sandbox reaches Anthropic with your API key through Align52, so a request with a sign-in or key of its own is refused. If you signed in to Claude Code in this sandbox, sign out there (/logout).";

/// Reads a request's head (`head`, without its last empty line) for the key
/// route.
pub(super) fn asked(head: &str, listen: &SocketAddr) -> Result<Asked, Refused> {
    if !clean_head(head) {
        return Err((400, "The request could not be read."));
    }
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or_default();
    let mut parts = first.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err((400, "The request could not be read."));
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Err((400, "The request could not be read."));
    }
    let own = format!("http://{listen}");
    let target = target.strip_prefix(own.as_str()).unwrap_or(target);
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if !query_fits(query) {
        return Err((400, "The request's address could not be read."));
    }
    let (provider, method, path) = PROVIDERS
        .iter()
        .find_map(|p| {
            (p.routes.iter())
                .find(|(m, r)| *m == method && *r == path)
                .map(|(m, r)| (p, *m, *r))
        })
        .ok_or((
            403,
            "Only the provider's model calls go through Align52 with your key.",
        ))?;
    let mut headers = Vec::new();
    let mut length = None;
    for line in lines {
        let (name, value) = line
            .split_once(':')
            .ok_or((400, "The request could not be read."))?;
        // No space before the colon, a token for a name (RFC 9110 5.1, 5.6.2).
        if !token(name) {
            return Err((400, "The request could not be read."));
        }
        let name = name.to_ascii_lowercase();
        let value = value.trim_matches(' ');
        if value.chars().any(char::is_control) {
            return Err((400, "The request could not be read."));
        }
        let another = match name.as_str() {
            "authorization" => !value
                .split_once(' ')
                .is_some_and(|(scheme, v)| scheme.eq_ignore_ascii_case("bearer") && v == STAND_IN),
            "x-api-key" => value != STAND_IN,
            _ => false,
        };
        if another {
            return Err((403, OTHER_KEY));
        }
        match name.as_str() {
            "content-length" => {
                let n: usize = value
                    .parse()
                    .map_err(|_| (400, "The request could not be read."))?;
                if length.replace(n).is_some_and(|was| was != n) {
                    return Err((400, "The request could not be read."));
                }
            }
            "transfer-encoding" => {
                return Err((411, "A request through Align52 says its length."));
            }
            "content-type" | "accept" | "user-agent" => headers.push((name, value.to_owned())),
            _ if provider.passes.iter().any(|p| name.starts_with(p)) => {
                headers.push((name, value.to_owned()))
            }
            _ => {}
        }
    }
    let length = length.unwrap_or(0);
    if length > MAX_BODY {
        return Err((413, "The request is larger than a model call can be."));
    }
    if method == "GET" && length > 0 {
        return Err((400, "The request could not be read."));
    }
    Ok(Asked {
        provider,
        method,
        path,
        query: query.to_owned(),
        headers,
        length,
    })
}

/// A value in curl's configuration, in quotes (`http::quoted`'s rule).
fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Whether a line of curl's configuration is one line: no LF, no CR, no NUL.
fn one_line(line: &str) -> bool {
    !line.bytes().any(|b| matches!(b, b'\n' | b'\r' | 0))
}

/// The headers passed on, for curl to read from a descriptor of their own
/// (`header = "@/dev/fd/4"`): one `name: value` a line, read as headers and
/// never as options. None when a name is not a token or a value holds a
/// control character, which [`asked`] refuses before.
pub(super) fn header_lines(asked: &Asked) -> Option<Vec<u8>> {
    let mut lines = Vec::new();
    for (name, value) in &asked.headers {
        if !token(name) || value.chars().any(char::is_control) {
            return None;
        }
        lines.extend_from_slice(format!("{name}: {value}\n").as_bytes());
    }
    Some(lines)
}

/// A test's stand-in for the provider (fixture builds only): where the
/// provider's host is reached, and the certificate authority its
/// certificate is checked against. Its name is still the provider's.
#[derive(Clone, Debug)]
pub struct Stand {
    pub at: SocketAddr,
    pub ca: PathBuf,
}

/// curl's configuration for one request: Align52's own options, the key's
/// header and the provider's address, and nothing the sandbox sent but the
/// query of [`query_fits`] characters. The headers passed on come on
/// `/dev/fd/4` ([`header_lines`]), the body on `/dev/fd/3`. It holds the key:
/// it is written to curl's standard input and then overwritten. None, as a
/// last guard, when a line would not be one line.
pub(super) fn configuration(
    asked: &Asked,
    key: &str,
    at: SocketAddr,
    stand: Option<&Stand>,
) -> Option<String> {
    let host = asked.provider.host;
    let ip = match at.ip() {
        std::net::IpAddr::V6(v6) => format!("[{v6}]"),
        v4 => v4.to_string(),
    };
    if !query_fits(&asked.query) || !one_line(key) || !secret_fits(key) {
        return None;
    }
    let url = match asked.query.is_empty() {
        true => format!("https://{host}{}", asked.path),
        false => format!("https://{host}{}?{}", asked.path, asked.query),
    };
    let mut lines = vec![
        format!("url = {}", quoted(&url)),
        format!("request = \"{}\"", asked.method),
        // TLS only, to the address looked up and checked here, and no redirect.
        "proto = \"=https\"".to_owned(),
        "noproxy = \"*\"".to_owned(),
        format!("connect-timeout = {CONNECT}"),
        format!("max-time = {MAX_TIME}"),
        "globoff".to_owned(),
        "silent".to_owned(),
        // The answer's headers first, then its body as it comes.
        "include".to_owned(),
        "no-buffer".to_owned(),
        "header = \"Expect:\"".to_owned(),
    ];
    match stand {
        // A test's stand-in is reached at its own port, its certificate
        // still checked for the provider's name.
        Some(stand) => {
            lines.push(format!(
                "connect-to = \"{host}:443:{}:{}\"",
                stand.at.ip(),
                stand.at.port()
            ));
            lines.push(format!("cacert = {}", quoted(&stand.ca.to_string_lossy())));
        }
        None => lines.push(format!("resolve = \"{host}:443:{ip}\"")),
    }
    // curl's own form type goes when the request names none.
    if !asked.headers.iter().any(|(n, _)| n == "content-type") {
        lines.push("header = \"Content-Type:\"".to_owned());
    }
    // The request's own headers, read by curl as headers, one a line.
    if !asked.headers.is_empty() {
        lines.push("header = \"@/dev/fd/4\"".to_owned());
    }
    if asked.method == "POST" {
        lines.push("data-binary = \"@/dev/fd/3\"".to_owned());
    }
    if !lines.iter().all(|line| one_line(line)) {
        return None;
    }
    // The key's line is written last, straight into the one buffer that is
    // overwritten once written, whose room is set aside first so that it is
    // never moved: no other copy of the key is made. A key has no quote,
    // space or backslash (`secrets::plain`), so it needs no escaping.
    let key_line = ["header = \"", asked.provider.key_header, ": ", key, "\"\n"];
    let room = lines.iter().map(|l| l.len() + 1).sum::<usize>()
        + key_line.iter().map(|part| part.len()).sum::<usize>();
    let mut configuration = String::with_capacity(room);
    for line in &lines {
        configuration.push_str(line);
        configuration.push('\n');
    }
    for part in key_line {
        configuration.push_str(part);
    }
    debug_assert_eq!(configuration.len(), room);
    Some(configuration)
}

/// A key as the store keeps one (`secrets::plain`): nothing that could end
/// its quoted value.
fn secret_fits(key: &str) -> bool {
    crate::secrets::plain(key)
}

/// What curl is told after its configuration, so that no later line of it
/// could undo them: TLS only, also after a redirect, and no redirect.
pub const CURL_LAST: &[&str] = &[
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--max-redirs",
    "0",
    "--no-location",
];

/// Whether the key route serves a connection: from inside the sandbox's own
/// network (`net`, the listening address's network and its prefix), to the
/// address listened on. The companion is on another network too, its way
/// out, and Linux takes a packet for any of its addresses on any of them: a
/// container there could otherwise reach the route.
pub fn may_reach(
    peer: std::net::IpAddr,
    local: std::net::IpAddr,
    listen: &SocketAddr,
    net: Option<(std::net::Ipv4Addr, u8)>,
) -> bool {
    use std::net::IpAddr;
    let (IpAddr::V4(peer), IpAddr::V4(local), IpAddr::V4(listened)) = (peer, local, listen.ip())
    else {
        return false;
    };
    let Some((base, prefix)) = net.filter(|(_, prefix)| (8..=30).contains(prefix)) else {
        return false;
    };
    let mask = u32::MAX << (32 - prefix);
    local == listened
        && peer != listened
        && u32::from(peer) & mask == u32::from(base) & mask
        && u32::from(listened) & mask == u32::from(base) & mask
}

/// The network of this companion's address `ip` and its prefix, from the
/// interface that has it.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
pub fn network_of(ip: std::net::Ipv4Addr) -> Option<(std::net::Ipv4Addr, u8)> {
    use std::net::Ipv4Addr;
    fn v4(addr: *const libc::sockaddr) -> Option<Ipv4Addr> {
        // SAFETY: `addr` is null or an address of the list getifaddrs made;
        // one of family AF_INET is a sockaddr_in.
        unsafe {
            if addr.is_null() || i32::from((*addr).sa_family) != libc::AF_INET {
                return None;
            }
            let sin = &*addr.cast::<libc::sockaddr_in>();
            Some(Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)))
        }
    }
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs writes one pointer, to a list freed below once.
    if unsafe { libc::getifaddrs(&mut list) } != 0 {
        return None;
    }
    let mut found = None;
    let mut at = list;
    while !at.is_null() {
        // SAFETY: `at` is an entry of that list, valid until freeifaddrs.
        let entry = unsafe { &*at };
        if v4(entry.ifa_addr) == Some(ip) {
            found = v4(entry.ifa_netmask).map(|mask| (ip, u32::from(mask).count_ones() as u8));
            break;
        }
        at = entry.ifa_next;
    }
    // SAFETY: the list getifaddrs made, freed once.
    unsafe { libc::freeifaddrs(list) };
    found
}

#[cfg(not(target_os = "linux"))]
pub fn network_of(_: std::net::Ipv4Addr) -> Option<(std::net::Ipv4Addr, u8)> {
    None
}

/// The answer's head as the sandbox is given it, from the head curl printed
/// (`include`): its status, the provider's headers but those of the
/// connection, its length and cookies, and `Connection: close`, since the
/// body is passed on as it comes until curl ends. None when curl's head
/// cannot be read.
pub(super) fn answer_head(printed: &[u8]) -> Option<(u16, Vec<u8>)> {
    let text = std::str::from_utf8(printed).ok()?;
    let mut lines = text.split("\r\n");
    let status: u16 = lines.next()?.split(' ').nth(1)?.parse().ok()?;
    if !(200..600).contains(&status) {
        return None;
    }
    let mut head = format!("HTTP/1.1 {status} {}\r\n", reason(status));
    for line in lines.filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        let lower = name.trim().to_ascii_lowercase();
        let dropped = matches!(
            lower.as_str(),
            "connection"
                | "keep-alive"
                | "transfer-encoding"
                | "content-length"
                | "set-cookie"
                | "alt-svc"
                | "strict-transport-security"
                | "upgrade"
        ) || lower.starts_with("proxy-");
        if !dropped {
            head.push_str(&format!("{lower}: {}\r\n", value.trim()));
        }
    }
    head.push_str("Connection: close\r\n\r\n");
    Some((status, head.into_bytes()))
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        411 => "Length Required",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        529 => "Overloaded",
        _ => "Status",
    }
}

/// A refusal with its words, closing the connection.
pub(super) async fn refuse(
    client: &mut (impl tokio::io::AsyncWrite + Unpin),
    (status, words): Refused,
) -> io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let body = format!("{words}\n");
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        reason(status),
        body.len()
    );
    client.write_all(head.as_bytes()).await?;
    client.write_all(body.as_bytes()).await?;
    client.flush().await
}

/// In the companion, keeps programs of its user from reading the proxy's
/// memory, where the keys are.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
pub fn seal() {
    // SAFETY: PR_SET_DUMPABLE takes one integer and changes only this
    // process's own flag.
    unsafe {
        libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
    }
}

#[cfg(not(target_os = "linux"))]
pub fn seal() {}

/// Passes one request on with the key and streams its answer back.
/// `head` is the request's head without its last empty line; `early` what
/// was read after it.
#[cfg(unix)]
pub(super) async fn forward(
    mut client: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    head: &str,
    early: &[u8],
    keys: &Keys,
    listen: &SocketAddr,
    stand: Option<&Stand>,
) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    static AT_ONCE_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(AT_ONCE);

    let asked = match asked(head, listen) {
        Ok(asked) => asked,
        Err(refused) => return refuse(&mut client, refused).await,
    };
    let Some(key) = keys.of(asked.provider) else {
        return refuse(
            &mut client,
            (403, "No key was given to this sandbox for that provider."),
        )
        .await;
    };
    let Ok(_permit) = AT_ONCE_PERMITS.try_acquire() else {
        return refuse(
            &mut client,
            (
                503,
                "Too many requests at once go through Align52 with your key.",
            ),
        )
        .await;
    };
    // The body, whole: the provider's limit, within a minute. Its length is
    // charged to the budget of all bodies first; its buffer grows as bytes
    // come, never past that length.
    if early.len() > asked.length {
        return refuse(&mut client, (400, "The request could not be read.")).await;
    }
    let Some(charged) = charge(&BODY_BUDGET, asked.length) else {
        return refuse(&mut client, (503, BUSY)).await;
    };
    let mut body = Vec::with_capacity(room(0, early.len().max(1), asked.length));
    body.extend_from_slice(early);
    let read = async {
        let mut chunk = vec![0u8; 64 << 10];
        while body.len() < asked.length {
            let want = (asked.length - body.len()).min(chunk.len());
            let n = client.read(&mut chunk[..want]).await?;
            if n == 0 {
                break;
            }
            if body.capacity() - body.len() < n {
                body.reserve_exact(room(body.capacity(), n, asked.length) - body.len());
            }
            body.extend_from_slice(&chunk[..n]);
        }
        Ok::<_, io::Error>(())
    };
    match tokio::time::timeout(BODY_TIME, read).await {
        Ok(Ok(())) if body.len() == asked.length => {}
        _ => return Ok(()),
    }
    // The provider's address, checked as every way out is, and pinned.
    let at = match stand {
        Some(stand) => Some(stand.at),
        None => pinned(asked.provider.host).await,
    };
    let Some(at) = at else {
        return refuse(
            &mut client,
            (
                502,
                "The provider could not be reached from the sandbox's way out.",
            ),
        )
        .await;
    };

    // Nothing the sandbox sent is read as an option: the configuration holds
    // only Align52's own lines, and the headers go on a descriptor of their own.
    let (Some(headers), Some(configuration)) =
        (header_lines(&asked), configuration(&asked, key, at, stand))
    else {
        return refuse(&mut client, (400, "The request could not be read.")).await;
    };
    let mut configuration = configuration.into_bytes();
    let (body_out, body_in) = std::io::pipe()?;
    let (headers_out, headers_in) = std::io::pipe()?;
    let mut curl = tokio::process::Command::new("/usr/bin/curl");
    curl.args(["-q", "--config", "-"])
        .args(CURL_LAST)
        .env_clear()
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    as_descriptors(&mut curl, body_out.as_raw_fd(), headers_out.as_raw_fd());
    let mut child = match curl.spawn() {
        Ok(child) => child,
        Err(_) => {
            crate::wiped::wipe(configuration);
            return refuse(
                &mut client,
                (502, "The sandbox's way out could not pass the request on."),
            )
            .await;
        }
    };
    drop((body_out, headers_out));
    let mut stdin = child.stdin.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let written = stdin.write_all(&configuration).await;
    configuration.fill(0);
    std::hint::black_box(&configuration);
    drop(stdin);
    written?;
    let feeding = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let (mut headers_in, mut body_in) = (headers_in, body_in);
        // curl reads the headers as it reads its configuration, the body as it sends.
        let _ = headers_in.write_all(&headers);
        drop(headers_in);
        let _ = body_in.write_all(&body);
        // The body is gone: its share of the budget is free again.
        drop((body, charged));
    });

    let mut out = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let streamed = tokio::time::timeout(Duration::from_secs(MAX_TIME + 5), async {
        // The answer's head; an interim one (1xx) is skipped.
        let mut printed = Vec::new();
        let mut chunk = vec![0u8; 16 << 10];
        let (head, rest) = loop {
            let end = printed.windows(4).position(|w| w == b"\r\n\r\n");
            if let Some(end) = end {
                let block = printed[..end].to_vec();
                let rest = printed[end + 4..].to_vec();
                let code = std::str::from_utf8(&block)
                    .ok()
                    .and_then(|t| t.split(' ').nth(1))
                    .and_then(|c| c.parse::<u16>().ok());
                if code.is_some_and(|c| (100..200).contains(&c)) {
                    printed = rest;
                    continue;
                }
                match answer_head(&block) {
                    Some((_, head)) => break (head, rest),
                    None => {
                        return refuse(
                            &mut client,
                            (502, "The provider's answer could not be read."),
                        )
                        .await;
                    }
                }
            }
            if printed.len() > MAX_ANSWER_HEAD {
                return refuse(
                    &mut client,
                    (502, "The provider's answer could not be read."),
                )
                .await;
            }
            let n = out.read(&mut chunk).await?;
            if n == 0 {
                return refuse(
                    &mut client,
                    (
                        502,
                        "The provider could not be reached from the sandbox's way out.",
                    ),
                )
                .await;
            }
            printed.extend_from_slice(&chunk[..n]);
        };
        client.write_all(&head).await?;
        client.write_all(&rest).await?;
        client.flush().await?;
        loop {
            let n = out.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            client.write_all(&chunk[..n]).await?;
            client.flush().await?;
        }
        client.shutdown().await
    })
    .await;
    let _ = child.kill().await;
    let _ = feeding.await;
    match streamed {
        Ok(result) => result,
        Err(_) => Ok(()),
    }
}

/// Makes `body` the child's descriptor 3 and `headers` its descriptor 4, open
/// across its start, and lets the child, which holds the key, leave no core
/// dump.
#[cfg(unix)]
#[allow(unsafe_code)]
fn as_descriptors(
    command: &mut tokio::process::Command,
    body: std::os::fd::RawFd,
    headers: std::os::fd::RawFd,
) {
    // SAFETY: only setrlimit, dup, dup2, fcntl and close, all
    // async-signal-safe, between fork and exec. Each descriptor is first
    // moved above 4, so that putting one in place never closes the other;
    // dup2 clears close-on-exec on the copy it makes.
    unsafe {
        command.pre_exec(move || {
            let none = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::setrlimit(libc::RLIMIT_CORE, &none) < 0 {
                return Err(io::Error::last_os_error());
            }
            let body = libc::fcntl(body, libc::F_DUPFD, 5);
            let headers = libc::fcntl(headers, libc::F_DUPFD, 5);
            if body < 0 || headers < 0 || libc::dup2(body, 3) < 0 || libc::dup2(headers, 4) < 0 {
                return Err(io::Error::last_os_error());
            }
            libc::close(body);
            libc::close(headers);
            Ok(())
        });
    }
}

/// The first address of `host` that is public and that this computer says
/// is none of its own (`address_policy::permits`).
#[cfg(unix)]
async fn pinned(host: &str) -> Option<SocketAddr> {
    let looked = tokio::time::timeout(
        Duration::from_secs(CONNECT),
        tokio::net::lookup_host((host, 443)),
    )
    .await
    .ok()?
    .ok()?;
    for addr in looked {
        if super::proxy::is_public_ip(addr.ip()) && super::address_policy::permits(addr.ip()).await
        {
            return Some(addr);
        }
    }
    None
}

#[cfg(not(unix))]
pub(super) async fn forward(
    mut client: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    _: &str,
    _: &[u8],
    _: &Keys,
    _: &SocketAddr,
    _: Option<&Stand>,
) -> io::Result<()> {
    refuse(
        &mut client,
        (
            501,
            "A key through Align52 runs in a sandbox's companion only.",
        ),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "a52-made-up-provider-key-0123456789";

    fn listen() -> SocketAddr {
        "172.30.0.2:3128".parse().unwrap()
    }

    fn head(lines: &[&str]) -> String {
        lines.join("\r\n")
    }

    #[test]
    fn the_keys_handed_at_start_are_read_and_shown_nowhere() {
        let handed = Handed::new("anthropic", KEY).unwrap();
        assert_eq!(format!("{handed:?}"), "Handed(..)");
        let keys = read_keys(handed.bytes()).unwrap();
        assert_eq!(keys.of(&PROVIDERS[0]), Some(KEY));
        let shown = format!("{keys:?}");
        assert_eq!(shown, "Keys([\"anthropic\"])");
        assert!(!shown.contains(KEY));
        // Nothing handed is no key; anything not a line of a known provider ends the start.
        assert!(read_keys(&b""[..]).unwrap().is_empty());
        for bad in [
            "openai a52-made-up\n",
            "anthropic\n",
            "anthropic a52 made up\n",
            "anthropic a52-one\nanthropic a52-two\n",
        ] {
            assert!(read_keys(bad.as_bytes()).is_err(), "{bad}");
        }
        assert!(read_keys(&vec![b'a'; MAX_KEYS + 1][..]).is_err());
        assert!(Handed::new("anthropic", "has \"quote").is_none());
        assert!(Handed::new("elsewhere", KEY).is_none());
    }

    #[test]
    fn only_the_providers_model_calls_addressed_to_the_proxy_are_passed_on() {
        let l = listen();
        assert!(addressed("/v1/messages", &l));
        assert!(addressed("http://172.30.0.2:3128/v1/messages", &l));
        assert!(!addressed("http://api.anthropic.com/v1/messages", &l));
        assert!(!addressed("http://172.30.0.2:31280/v1/messages", &l));
        assert!(!addressed("api.anthropic.com:443", &l));

        let ok = asked(
            &head(&[
                "POST /v1/messages?beta=true HTTP/1.1",
                "Host: 172.30.0.2:3128",
                "Authorization: Bearer align52-key-through-companion",
                "Content-Type: application/json",
                "anthropic-version: 2023-06-01",
                "anthropic-beta: made-up-beta",
                "X-Stainless-Lang: js",
                "Cookie: a=b",
                "Proxy-Authorization: Basic eA==",
                "Accept-Encoding: gzip",
                "Content-Length: 12",
            ]),
            &l,
        )
        .unwrap();
        assert_eq!(ok.method, "POST");
        assert_eq!((ok.path, ok.query.as_str()), ("/v1/messages", "beta=true"));
        assert_eq!(ok.length, 12);
        let names: Vec<_> = ok.headers.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            [
                "content-type",
                "anthropic-version",
                "anthropic-beta",
                "x-stainless-lang"
            ]
        );
        let absolute = asked(
            &head(&[
                "GET http://172.30.0.2:3128/v1/models?limit=1000 HTTP/1.1",
                "x-api-key: align52-key-through-companion",
            ]),
            &l,
        )
        .unwrap();
        assert_eq!(
            (absolute.path, absolute.query.as_str()),
            ("/v1/models", "limit=1000")
        );

        for (lines, status) in [
            (vec!["POST /v1/files HTTP/1.1"], 403),
            (vec!["GET /v1/messages HTTP/1.1"], 403),
            (vec!["DELETE /v1/models HTTP/1.1"], 403),
            (vec!["POST /v1/messages/../files HTTP/1.1"], 403),
            (vec!["POST /v1/messages?x=\"y\" HTTP/1.1"], 400),
            (vec!["POST /v1/messages HTTP/2"], 400),
            (
                vec!["POST /v1/messages HTTP/1.1", "x-api-key: sk-ant-another"],
                403,
            ),
            (
                vec![
                    "POST /v1/messages HTTP/1.1",
                    "Authorization: Bearer sk-ant-another",
                ],
                403,
            ),
            (
                vec!["POST /v1/messages HTTP/1.1", "Authorization: Basic eA=="],
                403,
            ),
            (
                vec!["POST /v1/messages HTTP/1.1", "Transfer-Encoding: chunked"],
                411,
            ),
            (
                vec!["POST /v1/messages HTTP/1.1", "Content-Length: 33554433"],
                413,
            ),
            (
                vec![
                    "POST /v1/messages HTTP/1.1",
                    "Content-Length: 1",
                    "Content-Length: 2",
                ],
                400,
            ),
            (vec!["GET /v1/models HTTP/1.1", "Content-Length: 2"], 400),
        ] {
            let refused = asked(&head(&lines), &l).unwrap_err();
            assert_eq!(refused.0, status, "{lines:?}");
        }
    }

    #[test]
    fn curl_is_told_the_providers_host_over_tls_at_the_checked_address_with_the_key() {
        let asked = asked(
            &head(&[
                "POST /v1/messages?beta=true HTTP/1.1",
                "anthropic-beta: a\"b\\c",
                "Content-Length: 2",
            ]),
            &listen(),
        )
        .unwrap();
        let at: SocketAddr = "160.79.104.10:443".parse().unwrap();
        let c = configuration(&asked, KEY, at, None).unwrap();
        let lines: Vec<_> = c.lines().collect();
        assert_eq!(
            lines[0],
            "url = \"https://api.anthropic.com/v1/messages?beta=true\""
        );
        for line in [
            "request = \"POST\"",
            "proto = \"=https\"",
            "resolve = \"api.anthropic.com:443:160.79.104.10\"",
            "noproxy = \"*\"",
            "max-time = 900",
            "no-buffer",
            "include",
            "header = \"@/dev/fd/4\"",
            "header = \"x-api-key: a52-made-up-provider-key-0123456789\"",
            "data-binary = \"@/dev/fd/3\"",
        ] {
            assert!(lines.contains(&line), "{line}\n{c}");
        }
        // The request's own headers are not options: they come on their own descriptor.
        assert!(!c.contains("anthropic-beta"), "{c}");
        assert_eq!(header_lines(&asked).unwrap(), b"anthropic-beta: a\"b\\c\n");
        // No redirect is followed, and the key is in one line only.
        assert!(!c.contains("location"));
        assert_eq!(c.matches(KEY).count(), 1);
        assert_eq!(
            CURL_LAST,
            [
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--max-redirs",
                "0",
                "--no-location"
            ]
        );
        let v6 = configuration(&asked, KEY, "[2607:6bc0::10]:443".parse().unwrap(), None).unwrap();
        assert!(v6.contains("resolve = \"api.anthropic.com:443:[2607:6bc0::10]\""));
    }

    /// The review's hole: a header's name with lines of curl's configuration language in it
    /// (`anthropic-x` LF `url = …` LF `referer: v`) started a second transfer with the key's
    /// header. Every byte that could end a line or a value is refused wherever it stands, and
    /// none of it reaches what curl is given.
    #[test]
    fn no_byte_a_sandbox_sends_can_add_a_line_to_curls_configuration() {
        let l = listen();
        let base = |extra: &str| {
            format!("GET /v1/models HTTP/1.1\r\nAuthorization: Bearer {STAND_IN}\r\n{extra}")
        };
        let attack = "anthropic-x\nproto-default = https\nurl = 172.30.0.3/k\ninsecure\nreferer: v";
        let mut refused = vec![base(attack)];
        for bad in ["\n", "\r", "\0", "\t", "\x7f", "\u{e9}"] {
            refused.push(base(&format!("anthropic-x{bad}y: v")));
            refused.push(base(&format!("anthropic-x: v{bad}w")));
            refused.push(format!("GET /v1/models?limit=1{bad}0 HTTP/1.1"));
            refused.push(format!("GET /v1/mod{bad}els HTTP/1.1"));
            refused.push(format!("GET /v1/models HTTP/1.1{bad}"));
        }
        for name in [
            "anthropic-\"x",
            "anthropic-\\x",
            "anthropic-x=y",
            "anthropic-x y",
            "anthropic-x ",
            " anthropic-x",
            "",
        ] {
            refused.push(base(&format!("{name}: v")));
        }
        refused.push("GET /v1/models?limit=\"1\" HTTP/1.1".to_owned());
        refused.push("GET /v1/models?limit=\\1 HTTP/1.1".to_owned());
        for head in &refused {
            let got = asked(head, &l);
            assert!(got.is_err(), "{head:?}");
            assert_eq!(got.unwrap_err().0, 400, "{head:?}");
        }
        // As a last guard, a configuration is not built with a line that is not one line, and the
        // headers are not given with a name that is not a token or a value with a control byte.
        let good = asked(&base("anthropic-version: 2023-06-01"), &l).unwrap();
        let at: SocketAddr = "160.79.104.10:443".parse().unwrap();
        assert!(configuration(&good, KEY, at, None).is_some());
        for query in ["a\nb", "a\rb", "a\0b", "a\"b", "a\\b"] {
            let bad = Asked {
                query: query.to_owned(),
                ..asked(&base("anthropic-version: 1"), &l).unwrap()
            };
            assert!(configuration(&bad, KEY, at, None).is_none(), "{query:?}");
        }
        assert!(configuration(&good, "a52-made-up\nurl = elsewhere", at, None).is_none());
        let stand = Stand {
            at,
            ca: PathBuf::from("/run/align52/ca\n.pem"),
        };
        assert!(configuration(&good, KEY, at, Some(&stand)).is_none());
        for (name, value) in [
            ("anthropic-x\nurl", "v"),
            ("anthropic-x", "v\nurl = elsewhere"),
            ("anthropic-x", "v\0"),
            ("anthropic x", "v"),
        ] {
            let bad = Asked {
                headers: vec![(name.to_owned(), value.to_owned())],
                ..asked(&base("anthropic-version: 1"), &l).unwrap()
            };
            assert!(header_lines(&bad).is_none(), "{name:?} {value:?}");
        }
    }

    #[test]
    fn only_a_connection_from_the_sandboxs_own_network_to_the_route_reaches_it() {
        let l = listen();
        let ip = |s: &str| s.parse::<std::net::IpAddr>().unwrap();
        let net = Some(("172.30.0.2".parse().unwrap(), 16));
        assert!(may_reach(ip("172.30.0.3"), ip("172.30.0.2"), &l, net));
        // A container on the companion's way out, at the route's address or at the companion's
        // other one; the companion itself; no network known; not IPv4.
        assert!(!may_reach(ip("172.17.0.5"), ip("172.30.0.2"), &l, net));
        assert!(!may_reach(ip("172.30.0.3"), ip("172.17.0.2"), &l, net));
        assert!(!may_reach(ip("172.30.0.2"), ip("172.30.0.2"), &l, net));
        assert!(!may_reach(ip("172.30.0.3"), ip("172.30.0.2"), &l, None));
        assert!(!may_reach(ip("::1"), ip("172.30.0.2"), &l, net));
        // A network as wide as everything, or none wide enough, is no network.
        assert!(!may_reach(
            ip("10.0.0.1"),
            ip("172.30.0.2"),
            &l,
            Some(("172.30.0.2".parse().unwrap(), 0))
        ));
        assert!(!may_reach(
            ip("172.30.0.3"),
            ip("172.30.0.2"),
            &l,
            Some(("172.30.0.2".parse().unwrap(), 32))
        ));
    }

    #[test]
    fn only_a_sandbox_on_docker_is_handed_a_key_until_podman_is_tried() {
        use align52_proto::target::Runtime;
        assert!(serves(Runtime::Docker));
        assert!(!serves(Runtime::Podman));
    }

    #[test]
    fn the_answer_keeps_the_providers_headers_and_closes_at_its_end() {
        let printed = b"HTTP/2 200\r\ncontent-type: text/event-stream\r\nrequest-id: req_made_up\r\ncontent-length: 99\r\nset-cookie: a=b\r\nalt-svc: h3\r\nconnection: keep-alive";
        let (status, head) = answer_head(printed).unwrap();
        assert_eq!(status, 200);
        assert_eq!(
            String::from_utf8(head).unwrap(),
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nrequest-id: req_made_up\r\nConnection: close\r\n\r\n"
        );
        let (status, _) = answer_head(b"HTTP/1.1 401 Unauthorized\r\nx: y").unwrap();
        assert_eq!(status, 401);
        assert!(answer_head(b"not http").is_none());
        assert!(answer_head(b"HTTP/2 100").is_none());
    }

    #[test]
    fn bodies_in_flight_share_one_budget_and_a_buffer_never_outgrows_its_body() {
        // Two of the largest bodies fit at once, a third waits for neither: it is refused.
        let budget = tokio::sync::Semaphore::new(BODIES);
        let first = charge(&budget, MAX_BODY).unwrap();
        let second = charge(&budget, MAX_BODY).unwrap();
        assert!(charge(&budget, 1).is_none());
        drop(first);
        assert!(charge(&budget, MAX_BODY).is_some());
        drop(second);
        assert!(charge(&budget, BODIES + 1).is_none());
        assert!(charge(&budget, usize::MAX).is_none());
        assert!(charge(&budget, 0).is_some());
        // A body read in pieces: its buffer doubles, holds what came, and never passes its length.
        for length in [0, 1, 1000, 64 << 10, (64 << 10) + 1, 5_000_000, MAX_BODY] {
            let (mut capacity, mut len) = (room(0, 1, length), 0usize);
            while len < length {
                let n = (length - len).min(64 << 10);
                if capacity - len < n {
                    capacity = room(capacity, n, length);
                }
                assert!(
                    capacity - len >= n,
                    "room for what came, at {len} of {length}"
                );
                assert!(capacity <= length, "never past the body's length");
                len += n;
            }
            assert_eq!(len, length);
        }
        assert_eq!(room(10, 5, 100), 20);
        assert_eq!(room(64, 64, 100), 100);
        assert_eq!(room(0, 1, 0), 0);
    }
}
