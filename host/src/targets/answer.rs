//! Carries one sign-in's answer from this computer's loopback to an environment's.
//!
//! A tool on an SSH machine or in a container the person added opens its sign-in page in the
//! browser on this computer and then waits for the browser's answer on a loopback port of its own
//! machine. The page's address names that port. For that page, whatever started the sign-in (the
//! offer, or a command typed by hand), this computer listens on the same port of its own loopback
//! and carries one sealed HTTP `GET` answer ([`serve_sealed`]) to the environment's, over the
//! stream that already carries previews (`preview.rs`, `mux.rs`). Never into a sandbox, except for
//! a coding agent's own sign-in there ([`sign_in_of`], `pages.rs`).
//!
//! What it keeps to: only the port the opened page names, only loopback on both sides, only while
//! the terminal that asked for the page runs, one carry per terminal and at most four per
//! connection at a time, for at most ten minutes. The port is never tried from here to see whether a program waits on it: one stray
//! request ends a waiting sign-in.
//!
//! For the caller: keep one [`Answers`] with each connection to an environment. When a page was
//! opened for a session there, take [`Answers::opener`] under the caller's lock and call
//! [`Opener::opened`] after letting go of it. Call [`Answers::ended`] when the environment's records
//! say a terminal there no longer runs, and [`Answers::clear`] when the connection ends.
use super::mux::{Channel, Mux};
use align52_proto::target::Hop;
use align52_proto::{web, Uuid, Web};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::num::NonZeroU16;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, TryLockError, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// How long a carry lasts when no answer passes.
pub const LIMIT: Duration = Duration::from_secs(600);
/// How long a carry stays once the answer has passed. A browser may ask for the page's icon over
/// a second connection.
const GRACE: Duration = Duration::from_secs(3);
/// How long a connection may say nothing. A browser opens connections it never uses.
const SILENT: Duration = Duration::from_secs(30);
/// The connections carried at once. A browser opens at most six to one host.
const MOST: usize = 6;
/// The terminals of one connection remembered as ended, the latest ones: a page that waited behind
/// its key and opens after its terminal ended carries nothing. A connection keeps no more than 32
/// pages waiting (`pages.rs`).
const ENDED: usize = 256;

/// The loopback port a sign-in page's answer returns to, read from the page's address.
///
/// `Some` when the address is `https` and names the port in a `redirect_uri` (or `redirect_url`)
/// that is `http://` on `localhost`, `127.0.0.1` or `[::1]` with its port written out, or in
/// pulumi's `cliSessionPort`. `None` for everything else: a page that names no port, a return to
/// another host, a port below 1024, an address that is not a whole one, and an address that names
/// the port more than once and not the same each time.
pub fn return_port(address: &str) -> Option<u16> {
    return_target(address).map(|(port, _, _)| port)
}

/// The loopback port, loopback host name (`localhost`, `127.0.0.1` or `[::1]`) and return path an
/// `https` address names in `redirect_uri`, `redirect_url` or `cliSessionPort`. `None` when none
/// is named, when the path is invalid, or when repeated parameters disagree on port or path.
pub fn return_target(address: &str) -> Option<(u16, &'static str, String)> {
    if web(address) != Web::Remote {
        return None;
    }
    let page = url::Url::parse(address).ok().filter(|page| page.scheme() == "https")?;
    let mut named: Option<(u16, &'static str, String)> = None;
    for (key, value) in page.query_pairs() {
        let target = match &*key {
            "redirect_uri" | "redirect_url" => loopback_target(&value),
            "cliSessionPort" => written_port(&value).map(|port| (port, "localhost", "/".to_owned())),
            _ => continue,
        }?;
        if let Some((other_port, other_host, ref other_path)) = named {
            if other_port != target.0 || other_host != target.1 || *other_path != target.2 {
                return None;
            }
        }
        named = Some(target);
    }
    named
}

/// The port, loopback host and path of a return address on a machine's own loopback. Read as text,
/// so that nothing a browser could take for another host passes: a user before an `@`, a longer
/// name, a number in another notation.
fn loopback_target(value: &str) -> Option<(u16, &'static str, String)> {
    let rest = strip(value, "http://")?;
    let (host, rest) = [("localhost:", "localhost"), ("127.0.0.1:", "127.0.0.1"), ("[::1]:", "[::1]")]
        .iter()
        .find_map(|(prefix, host)| strip(rest, prefix).map(|rest| (*host, rest)))?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let port = written_port(&rest[..end])?;
    let tail = &rest[end..];
    let path = if tail.starts_with('/') {
        let path_end = tail.find(['?', '#']).unwrap_or(tail.len());
        on_this_host(&tail[..path_end])?.to_owned()
    } else {
        "/".to_owned()
    };
    Some((port, host, path))
}

fn strip<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    text.get(..prefix.len()).filter(|head| head.eq_ignore_ascii_case(prefix)).map(|_| &text[prefix.len()..])
}

/// A port written in plain digits, and not one the system keeps.
fn written_port(digits: &str) -> Option<u16> {
    if digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok().filter(|port| *port >= 1024)
}

/// Whether an answer has to be carried to the environment at the end of this route.
///
/// Not under WSL alone: the browser on this computer reaches a distribution's loopback by itself
/// (measured with mirrored networking), and a listener here on the same port would stand in its
/// way. Not on this computer itself. Never when the page's answer is `withheld`: a sandbox's page
/// whatever its route, but a coding agent's own sign-in ([`sign_in_of`], decided in `pages.rs`),
/// so its answer stays in the browser and a code the page shows is pasted there
/// ([`Answer::Withheld`]). Every other route needs it: an SSH machine, a container the person
/// added, a sandbox, and anything reached through a distribution.
pub fn needs_carry(hops: &[Hop], withheld: bool) -> bool {
    !withheld && !matches!(hops, [] | [Hop::Wsl { .. }])
}

/// A coding agent's own sign-in page: its maker's authorize address with exactly the parameters the
/// agent itself sends there. Its answer is carried into a sandbox (`pages.rs`): what it yields is
/// that agent's sign-in for this person, which a sandbox holds anyway once the agent is signed in
/// there. Any other parameter, value or scope could ask the maker for more, and is refused.
pub struct SignIn {
    /// The agent's name, as the lines say it.
    pub agent: &'static str,
    /// The agent as a sandbox names it (`SandboxTarget::agent`).
    pub id: &'static str,
    /// The address as written, without its query: `https`, this host exactly, this path exactly.
    host: &'static str,
    path: &'static str,
    /// Every parameter of the agent's own address, each exactly once, and nothing else.
    query: &'static [(&'static str, Value)],
    /// The scopes the agent's own address asks for: all of them, each once, and no other.
    scopes: &'static [&'static str],
    /// Where the answer returns: `http://{back_host}:<port>{back}`, and nothing more.
    back_host: &'static str,
    pub back: &'static str,
    /// Where the person logs out a grant of this sign-in, as the maker's documentation names it; `at {maker}` where it
    /// names none.
    pub logout: &'static str,
}

/// What a parameter of a sign-in address must hold.
enum Value {
    /// Exactly this, as the agent always sends it.
    Is(&'static str),
    /// The return address ([`SignIn::back_host`], [`SignIn::back`]).
    Back,
    /// The return address on this exact port ([`SignIn::back_host`], [`SignIn::back`]).
    BackPort(u16),
    /// The scopes ([`SignIn::scopes`]).
    Scopes,
    /// A PKCE challenge of the S256 kind: 43 characters of base64url.
    Challenge,
    /// The agent's own random `state`: 1 to 512 unreserved characters.
    State,
}

/// Read from the agents themselves, with no sign-in: each started its own sign-in command in a
/// throwaway container with no network (`--network none`) and an empty made-up home, as the
/// person's user, and the address it handed to its opener was taken down; the opener only wrote it
/// down, nothing was opened or approved, and the container was removed (2026-12-15). Order and
/// separators as printed; the challenge and the state change every time.
const SIGN_INS: &[SignIn] = &[
    // Claude Code 2.1.347 (published package `@anthropic-ai/claude-code-linux-x64`), `claude auth login`, listening on
    // 127.0.0.1 only:
    // https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e
    //   &response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A<port>%2Fcallback
    //   &scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference+user%3Asessions%3Aclaude_code+user%3Amcp_servers
    //     +user%3Afile_upload+user%3Aplugins+user%3Aprivacy_consents%3Awrite+org%3Adesktop_config
    //   &code_challenge=<43>&code_challenge_method=S256&state=<43>
    // Its Console sign-in (API billing) and `claude setup-token` (inference only, a long-lived token) ask otherwise, and
    // are refused. Claude Code 2.1.351, `claude auth login` and `/login` at its prompt, asked for the same address
    // (2026-12-17, in a sandbox of the `signin_live` proof); its server there defers its accept (core `proxy/port.rs`).
    SignIn {
        agent: "Claude Code",
        id: "claude",
        host: "claude.com",
        path: "/cai/oauth/authorize",
        query: &[
            ("code", Value::Is("true")),
            ("client_id", Value::Is("9d1c250a-e61b-44d9-88ed-5944d1962f5e")),
            ("response_type", Value::Is("code")),
            ("redirect_uri", Value::Back),
            ("scope", Value::Scopes),
            ("code_challenge", Value::Challenge),
            ("code_challenge_method", Value::Is("S256")),
            ("state", Value::State),
        ],
        scopes: &[
            "org:create_api_key",
            "user:profile",
            "user:inference",
            "user:sessions:claude_code",
            "user:mcp_servers",
            "user:file_upload",
            "user:plugins",
            "user:privacy_consents:write",
            "org:desktop_config",
        ],
        back_host: "localhost",
        back: "/callback",
        // support.claude.com, "How do I log out of all active sessions?" (read 2026-12-15): Settings > Account, "Where
        // you're logged in", the Claude Code entry's "Log out"; "Log out of all devices" there logs out Claude Code too.
        logout: "in claude.ai Settings › Account",
    },
    // Codex 0.177.4 (published package `@openai/codex`, `linux-x64`), `codex login`, listening on 127.0.0.1:1455:
    // https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann
    //   &redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&code_challenge=<43>&code_challenge_method=S256
    //   &state=<43>&scope=openid+profile+email+offline_access+api.connectors.read+api.connectors.invoke
    //   &id_token_add_organizations=true&codex_cli_simplified_flow=true&originator=codex_cli_rs
    // (as in openai/codex `codex-rs/login/src/server.rs`; the client is `CLIENT_ID` in `codex-rs/login/src/auth/manager.rs`).
    SignIn {
        agent: "Codex",
        id: "codex",
        host: "auth.openai.com",
        path: "/oauth/authorize",
        query: &[
            ("response_type", Value::Is("code")),
            ("client_id", Value::Is("app_EMoamEEZ73f0CkXaXp7hrann")),
            ("redirect_uri", Value::BackPort(1455)),
            ("code_challenge", Value::Challenge),
            ("code_challenge_method", Value::Is("S256")),
            ("state", Value::State),
            ("scope", Value::Scopes),
            ("id_token_add_organizations", Value::Is("true")),
            ("codex_cli_simplified_flow", Value::Is("true")),
            ("originator", Value::Is("codex_cli_rs")),
        ],
        scopes: &["openid", "profile", "email", "offline_access", "api.connectors.read", "api.connectors.invoke"],
        back_host: "127.0.0.1",
        back: "/auth/callback",
        // help.openai.com, "Managing active sessions in ChatGPT" (read 2026-12-15): Active sessions "does not show or
        // manage" Codex CLI sessions; the Codex sign-in documentation names only `codex logout` on the machine.
        logout: "at OpenAI",
    },
];

/// The coding agent whose own sign-in page `address` is ([`SIGN_INS`]), with an answer that returns
/// to this computer's loopback on a port ([`return_port`]); `None` for every other address.
///
/// Compared as written and as parsed, never by a part of the text: `https://`, then exactly the
/// maker's host (no user, no port, no other spelling, no longer or shorter name), exactly its path,
/// no fragment. In the query, no `;` (an old parser splits on it), and exactly the parameters of
/// the agent's own address, each once, by its exact name: fixed values as the agent sends them,
/// `code_challenge_method=S256` with a challenge, the agent's own return address on a port, and
/// exactly the agent's own scopes.
pub fn sign_in_of(address: &str) -> Option<&'static SignIn> {
    let port = return_port(address)?;
    let written = strip(address, "https://")?.split(['/', '?', '#']).next()?;
    let page = url::Url::parse(address).ok()?;
    if !page.username().is_empty() || page.password().is_some() || page.port().is_some() || page.fragment().is_some() {
        return None;
    }
    let sign_in = SIGN_INS
        .iter()
        .find(|s| written == s.host && page.host() == Some(url::Host::Domain(s.host)) && page.path() == s.path)?;
    if page.query()?.contains(';') {
        return None;
    }
    let mut seen = HashSet::new();
    for (name, value) in page.query_pairs() {
        let (_, want) = sign_in.query.iter().find(|(own, _)| *own == name)?;
        let right = match want {
            Value::Is(fixed) => value == *fixed,
            Value::Back => value == format!("http://{}:{port}{}", sign_in.back_host, sign_in.back),
            Value::BackPort(fixed) => {
                port == *fixed && value == format!("http://{}:{fixed}{}", sign_in.back_host, sign_in.back)
            }
            Value::Scopes => {
                let asked: Vec<&str> = value.split(' ').collect();
                let once: HashSet<&str> = asked.iter().copied().collect();
                once.len() == asked.len()
                    && asked.len() == sign_in.scopes.len()
                    && sign_in.scopes.iter().all(|own| once.contains(own))
            }
            Value::Challenge => value.len() == 43 && value.bytes().all(base64url),
            Value::State => {
                (1..=512).contains(&value.len()) && value.bytes().all(|b| base64url(b) || b"~.".contains(&b))
            }
        };
        if !right || !seen.insert(name.into_owned()) {
            return None;
        }
    }
    (seen.len() == sign_in.query.len()).then_some(sign_in)
}

/// The maker's page for a code exchanged by the person. Claude Code and Antigravity display a code
/// to paste. Codex accepts a code from its terminal. None needs a return port.
pub struct CodePage {
    /// The agent's name, as the lines say it.
    pub agent: &'static str,
    /// The agent as a sandbox names it (`SandboxTarget::agent`).
    pub id: &'static str,
    /// `https`, this host exactly, this path exactly.
    host: &'static str,
    path: &'static str,
    query: fn(Option<&str>) -> bool,
}

/// The public client and fixed parameters in Linux agy 1.6.0's headless sign-in.
/// Only the PKCE challenge and state vary. Match the complete wire format so
/// a sandbox cannot substitute a client, destination or scope, or add parameters.
fn antigravity_query(query: Option<&str>) -> bool {
    let Some(query) = query else { return false };
    let Some(rest) = query.strip_prefix(concat!(
        "access_type=offline&client_id=884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com",
        "&code_challenge="
    )) else {
        return false;
    };
    let Some((challenge, state)) = rest.split_once(concat!(
        "&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
        "&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fflexible-api&state="
    )) else {
        return false;
    };
    challenge.len() == 43 && challenge.bytes().all(base64url) && state.len() == 22 && state.bytes().all(base64url)
}

/// Read from the agent itself, with no sign-in: Claude Code 2.1.351, `claude auth login` in a throwaway container with
/// no browser, printed under "If the browser didn't open, visit:" (as text and as an OSC 8 link)
/// `https://claude.ai/oauth/authorize?z-<43>` and waited at "Paste code here if prompted >" (2026-12-17). Codex 0.178.0's
/// `codex login` takes no typed code. 0.179.0's `login --device-auth` prints the fixed page below.
const CODE_PAGES: &[CodePage] = &[
    CodePage {
        agent: "Claude Code",
        id: "claude",
        host: "claude.ai",
        path: "/oauth/authorize",
        query: |q| {
            q.and_then(|s| s.strip_prefix("z-")).is_some_and(|key| key.len() == 43 && key.bytes().all(base64url))
        },
    },
    CodePage { agent: "Codex", id: "codex", host: "auth.openai.com", path: "/codex/device", query: |q| q.is_none() },
    CodePage {
        agent: "Antigravity",
        id: "agy",
        host: "accounts.google.com",
        path: "/o/oauth2/auth",
        query: antigravity_query,
    },
];

/// The coding agent whose own code page `address` is ([`CODE_PAGES`]); `None` for every other address. As strict as
/// [`sign_in_of`]: `https://`, exactly the maker's host (no user, no port, no other spelling), exactly its path, no
/// fragment, and exactly the agent's own query, the address the same as written and as parsed.
pub fn code_page_of(address: &str) -> Option<&'static CodePage> {
    let written = strip(address, "https://")?.split(['/', '?', '#']).next()?;
    let page = url::Url::parse(address).ok()?;
    if page.as_str() != address
        || !page.username().is_empty()
        || page.password().is_some()
        || page.port().is_some()
        || page.fragment().is_some()
    {
        return None;
    }
    let code = CODE_PAGES
        .iter()
        .find(|c| written == c.host && page.host() == Some(url::Host::Domain(c.host)) && page.path() == c.path)?;
    (code.query)(page.query()).then_some(code)
}

fn base64url(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

/// Why a carry ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// The environment answered the browser, and that connection has closed.
    Answered,
    /// Ten minutes passed and no answer did.
    Limit,
    /// The caller ended it, or let go of it.
    Cancelled,
}

/// Why nothing is carried. Either way only the pasted code is left.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// This computer cannot listen on the port: another program has it, or the system keeps it.
    Taken,
    /// The environment's core cannot open a loopback port.
    Unsupported,
    /// [`CARRIES`] other terminals of the environment have their pages' answers carried already.
    Many,
    /// The port is carried for another terminal's sign-in, maybe of another environment, which
    /// started after the page was asked about ([`reserve`]): that one gets the answer.
    Elsewhere,
    /// A carry that waited on the port has ended (its answer passed, its ten minutes, its terminal
    /// or connection, the person's key), and its listeners had still not closed five seconds after
    /// this page's were to be bound: Align52's own, not another program's.
    Closing,
}

/// Why a page's answer, taken from the browser, did not reach the program that waits for it on the environment. The
/// browser gets Align52's own page that says so ([`serve_sealed`]), and the carry's caller is told
/// ([`Opener::unreached`]), so that the session's pane says the same.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unreached {
    /// Nothing there took the connection on the port: the program that waited has ended, or holds the
    /// connection and does not take it.
    Nothing,
    /// The program on the port runs as another user than Align52 there.
    Other,
    /// Align52 there could not tell which program has the port.
    Unknown,
    /// The program took the answer and said nothing back.
    Silent,
    /// The connection to the environment ended, or has no room for one more.
    Lost,
}

impl Unreached {
    /// Why the environment's end of a connection could not be had, as the connection says it (`mux.rs`).
    fn of(why: &io::Error) -> Self {
        match why.kind() {
            io::ErrorKind::ConnectionRefused | io::ErrorKind::TimedOut => Self::Nothing,
            io::ErrorKind::PermissionDenied => Self::Other,
            io::ErrorKind::Unsupported => Self::Unknown,
            _ => Self::Lost,
        }
    }

    /// The word the session's pane knows it by.
    pub fn word(self) -> &'static str {
        match self {
            Self::Nothing => "nothing",
            Self::Other => "other",
            Self::Unknown => "unknown",
            Self::Silent => "silent",
            Self::Lost => "lost",
        }
    }

    /// The words of Align52's page in the browser.
    fn said(self, sandbox: bool, port: u16) -> String {
        let place = if sandbox { "the sandbox" } else { "the environment" };
        let there = if sandbox { "in the sandbox" } else { "on the environment" };
        let why = match self {
            Self::Silent => return format!("Nothing {there} took this answer. You can close this tab."),
            Self::Nothing => format!(
                "no program {there} took the connection on port {port}: the program that waited there has ended or does not answer"
            ),
            Self::Other => format!(
                "the program on port {port} {there} runs as another user than Align52 there, which passes answers only to programs of its own user"
            ),
            Self::Unknown => format!(
                "Align52 {there} could not tell which program has port {port}, and passes answers only to programs it knows to be of its own user"
            ),
            Self::Lost => format!("Align52's connection to {place} has ended"),
        };
        format!("Its answer did not reach {place}: {why}. Start the sign-in again there. You can close this tab.")
    }
}

/// Told why a page's answer did not reach the program that waits for it ([`Unreached`]).
type Unreaching = Box<dyn Fn(Unreached) + Send + Sync>;

/// The carries kept at once for one connection, each for a terminal of its own. A person who sets
/// up a new machine signs in to a few agents one after another, each in a tab of its own (the offer
/// knows three: Claude Code, Codex and OpenCode), and a tool's own sign-in may wait beside them. No
/// more, so that a far end can hold at most four loopback ports here, each only while its terminal
/// runs and for ten minutes at most.
const CARRIES: usize = 4;

/// The environment's end of one carried connection.
trait Far: Read + Write + Send + Sized + 'static {
    /// One more handle on the same connection.
    fn second(&self) -> io::Result<Self>;
    fn end(&self);
}
impl Far for Channel {
    fn second(&self) -> io::Result<Self> {
        Ok(self.clone())
    }
    fn end(&self) {
        self.close();
    }
}

struct Open {
    socket: TcpStream,
    far: Option<Box<dyn Fn() + Send>>,
}
#[derive(Default)]
struct State {
    ended: Option<Ended>,
    /// One answer request is currently in flight to the environment.
    passing: bool,
    /// The environment has begun to answer the browser.
    passed: bool,
    /// When the first connection with an answer closed.
    answered: Option<Instant>,
    /// Sealed: the one address on the same port the program's answer sent the browser to, which may go in next.
    redirect: Option<String>,
    /// The listeners are closed: the port is free again.
    released: bool,
    next: u64,
    open: HashMap<u64, Open>,
}
#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    /// Told each time an answer taken from the browser did not reach the program that waits for it.
    unreached: Option<Unreaching>,
}

/// One sign-in's answer on its way back: this computer's `127.0.0.1:<port>` and `[::1]:<port>`,
/// each connection carried to the environment's loopback at the same port.
///
/// It ends by itself a few seconds after the first connection with an answer has closed, or after
/// ten minutes. Letting go of it ends it too, and the port is free again when that returns.
pub struct Carry {
    #[cfg(test)]
    port: u16,
    shared: Arc<Shared>,
}

impl Carry {
    /// Listens on this computer's loopback at `port`, which [`return_port`] read from the opened
    /// page, and carries each connection to the same port of the environment behind `mux`. There
    /// the core tries `127.0.0.1` first and `[::1]` second, and hands the connection only to a
    /// listener of its own user.
    ///
    /// `ended` is told once, from another thread, when the carry ended by itself: with
    /// [`Ended::Answered`] or [`Ended::Limit`]. It is not told of an end the caller made.
    ///
    /// Refused with [`Refused::Taken`] when the port cannot be listened on here; the sign-in then
    /// ends with a pasted code.
    ///
    /// Every carry is sealed ([`serve_sealed`]) for the opened page's return path (and its `state`
    /// where named).
    ///
    /// `unreached` is told, from another thread, each time an answer taken from the browser did not
    /// reach the program that waits for it ([`Unreached`]).
    pub fn start(
        mux: Arc<Mux>,
        port: u16,
        sealed: Sealed,
        ended: impl FnOnce(Ended) + Send + 'static,
        unreached: Option<Unreaching>,
    ) -> Result<Self, Refused> {
        if !mux.supports("port") {
            return Err(Refused::Unsupported);
        }
        let far = NonZeroU16::new(port).ok_or(Refused::Taken)?;
        Self::listen_with(port, LIMIT, GRACE, sealed, move || mux.open(Some(far)), ended, unreached)
    }

    #[cfg(test)]
    fn listen<F: Far>(
        port: u16,
        limit: Duration,
        grace: Duration,
        sealed: Sealed,
        dial: impl Fn() -> io::Result<F> + Send + Sync + 'static,
        ended: impl FnOnce(Ended) + Send + 'static,
    ) -> Result<Self, Refused> {
        Self::listen_as(port, limit, grace, sealed, dial, ended)
    }

    #[cfg(test)]
    fn listen_as<F: Far>(
        port: u16,
        limit: Duration,
        grace: Duration,
        sealed: Sealed,
        dial: impl Fn() -> io::Result<F> + Send + Sync + 'static,
        ended: impl FnOnce(Ended) + Send + 'static,
    ) -> Result<Self, Refused> {
        Self::listen_with(port, limit, grace, sealed, dial, ended, None)
    }

    fn listen_with<F: Far>(
        port: u16,
        limit: Duration,
        grace: Duration,
        sealed: Sealed,
        dial: impl Fn() -> io::Result<F> + Send + Sync + 'static,
        ended: impl FnOnce(Ended) + Send + 'static,
        unreached: Option<Unreaching>,
    ) -> Result<Self, Refused> {
        let listeners = bind_loopback(port)?;
        let shared = Arc::new(Shared { unreached, ..Shared::default() });
        let dial = Arc::new(dial);
        let sealed = Arc::new(sealed);
        let acceptors = listeners
            .into_iter()
            .map(|(address, listener)| {
                let (shared, dial) = (shared.clone(), dial.clone());
                let seal = Seal { port, sealed: sealed.clone() };
                (address, std::thread::spawn(move || accept(listener, shared, dial, seal)))
            })
            .collect();
        let watched = shared.clone();
        let deadline = Instant::now() + limit;
        std::thread::spawn(move || watch(watched, acceptors, deadline, grace, ended));
        Ok(Self {
            #[cfg(test)]
            port,
            shared,
        })
    }

    /// The port carried, on this computer and on the environment.
    #[cfg(test)]
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Why it ended, once it has.
    pub fn ended(&self) -> Option<Ended> {
        self.shared.state.lock().unwrap().ended
    }

    /// Ends it now and closes what it carries.
    pub fn cancel(&self) {
        let mut state = self.shared.state.lock().unwrap();
        if state.ended.is_none() {
            state.ended = Some(Ended::Cancelled);
            self.shared.changed.notify_all();
        }
    }
}

impl Drop for Carry {
    fn drop(&mut self) {
        self.cancel();
        // Wait for the listeners to close, never for `ended`: the caller may hold a lock it takes.
        let state = self.shared.state.lock().unwrap();
        drop(self.shared.changed.wait_while(state, |state| !state.released).unwrap());
    }
}

/// Which terminal of which environment each carried port of this computer waits for, one record
/// for every connection at once. The browser hands a page's answer to whatever listens on its port
/// here, so a page whose answer would land on a port carried for another terminal never opens by
/// itself (`pages.rs`), whichever of the two environments is the hostile one.
///
/// An entry is reserved, under the same lock as the look-up that found the port free, before the
/// page is opened, and becomes the carry's once its port is bound; a [`Reservation`] that is let go
/// before that takes its entry away, on every way out.
struct Holder {
    holding: Holding,
    kind: Kind,
}

/// What an entry stands for.
enum Kind {
    /// A page's port, reserved while it is opened and bound.
    Reserved,
    /// A carry's listeners on this computer.
    Carried(Weak<Shared>),
    /// A sign-in whose answer reaches its environment by that route's own forwarding (WSL), with
    /// no listener of Align52's: kept while its terminal runs, and until `until` at most.
    Direct { until: Instant },
}

static HOLDERS: Mutex<BTreeMap<u16, Holder>> = Mutex::new(BTreeMap::new());
static SERIAL: AtomicU64 = AtomicU64::new(0);

/// How long the person's key waits for an ended wait's port to be free.
#[cfg(not(test))]
const LET_GO: Duration = Duration::from_secs(5);
#[cfg(test)]
const LET_GO: Duration = Duration::from_secs(1);

/// Whose sign-in waits on a port of this computer: its environment and terminal, and which of that
/// terminal's waits it is (`serial`), so that a key never ends a later one than the wait it named.
/// `direct`: it waits through its route's own forwarding, with no listener of Align52's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Holding {
    pub environment: Uuid,
    pub terminal: Uuid,
    pub serial: u64,
    pub direct: bool,
}

fn holding(environment: Uuid, terminal: Uuid) -> Holding {
    Holding { environment, terminal, serial: SERIAL.fetch_add(1, Ordering::SeqCst) + 1, direct: false }
}

impl Holder {
    /// Reserved, carried and not ended, or waiting directly and not past its ten minutes.
    fn live(&self) -> bool {
        match &self.kind {
            Kind::Reserved => true,
            Kind::Carried(shared) => shared.upgrade().is_some_and(|shared| lock(&shared.state).ended.is_none()),
            Kind::Direct { until } => Instant::now() < *until,
        }
    }
    /// A carry whose wait has ended and whose listeners still hold the port: Align52's own, closing, and no program's
    /// that keeps it.
    fn closing(&self) -> Option<(Holding, Weak<Shared>)> {
        let Kind::Carried(carried) = &self.kind else {
            return None;
        };
        closing(carried).then(|| (self.holding, carried.clone()))
    }
    fn other_than(&self, environment: Uuid, terminal: Uuid) -> bool {
        (self.holding.environment, self.holding.terminal) != (environment, terminal)
    }
}

/// Whether the carry has ended and its listeners have not closed yet.
fn closing(carried: &Weak<Shared>) -> bool {
    carried.upgrade().is_some_and(|shared| {
        let state = lock(&shared.state);
        state.ended.is_some() && !state.released
    })
}

/// Whose sign-in waits on `port` of this computer at this moment, when that is not `terminal` of
/// `environment` itself. A look-up and nothing else: it never waits.
/// Pages look up and reserve in one step ([`reserve`]).
#[cfg(test)]
pub fn waits_elsewhere(port: u16, environment: Uuid, terminal: Uuid) -> Option<Holding> {
    let holders = lock(&HOLDERS);
    holders.get(&port).filter(|h| h.live() && h.other_than(environment, terminal)).map(|h| h.holding)
}

/// The look-up and the reservation in one step: `port` is reserved for `terminal` of
/// `environment`, unless another terminal's sign-in waits on it, which is said instead. A wait
/// that has ended whose listeners still close is no one's any more: the page's bind waits for them.
pub fn reserve(port: u16, environment: Uuid, terminal: Uuid) -> Result<Reservation, Holding> {
    let mut holders = lock(&HOLDERS);
    let found = holders.get(&port);
    if let Some(h) = found.filter(|h| h.live() && h.other_than(environment, terminal)) {
        return Err(h.holding);
    }
    let after = found.and_then(Holder::closing);
    let holding = holding(environment, terminal);
    // This terminal's own earlier entry comes back if this one is let go unused.
    let previous = holders.insert(port, Holder { holding, kind: Kind::Reserved });
    Ok(Reservation { port, holding, previous, bound: false, after })
}

/// Why [`take_over`] ended no wait.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Changed {
    /// Nothing waits on the port any more.
    Gone,
    /// Another wait than the one named holds it now.
    Other(Holding),
    /// The wait named is a sign-in that waits through its route's own forwarding (WSL), which
    /// Align52 cannot end, and the page asking could not have the port: this computer cannot take
    /// it, or the page's own answer would not be carried. Nothing changed.
    Held,
}

/// The person's key ends the wait it named, `named`, and only that: the port is reserved for
/// `terminal` of `environment` in the same step. A carry's wait is ended, and this waits until its
/// port is free again, five seconds at most; the page's bind waits for it again if it is not. A wait
/// through a route's own forwarding cannot be ended: the port is taken in front of it only when
/// `carried` (this page's answer will be carried) and this computer can listen on it now. Call with
/// no lock held that other work needs.
pub fn take_over(
    port: u16,
    named: Holding,
    environment: Uuid,
    terminal: Uuid,
    carried: bool,
) -> Result<Reservation, Changed> {
    let (reservation, shared) = {
        let mut holders = lock(&HOLDERS);
        let Some(h) = holders.get(&port).filter(|h| h.live()) else {
            return Err(Changed::Gone);
        };
        if h.holding.serial != named.serial {
            return Err(Changed::Other(h.holding));
        }
        let shared = match &h.kind {
            Kind::Carried(shared) => Some(shared.upgrade().ok_or(Changed::Gone)?),
            Kind::Direct { .. } if carried && bind_loopback(port).is_ok() => None,
            Kind::Direct { .. } => return Err(Changed::Held),
            Kind::Reserved => return Err(Changed::Other(h.holding)),
        };
        let after = shared.as_ref().map(|shared| (h.holding, Arc::downgrade(shared)));
        let holding = holding(environment, terminal);
        holders.insert(port, Holder { holding, kind: Kind::Reserved });
        (Reservation { port, holding, previous: None, bound: false, after }, shared)
    };
    if let Some(shared) = shared {
        let mut state = lock(&shared.state);
        if state.ended.is_none() {
            state.ended = Some(Ended::Cancelled);
            shared.changed.notify_all();
        }
        drop(state);
        reservation.closed();
    }
    Ok(reservation)
}

/// A port of this computer reserved for one terminal's page while it is opened and bound. Let go
/// before it became the carry's entry or a direct wait's (refused, bind failed, withheld for a
/// sandbox, an ended terminal, an error, a panic), its entry goes and the port asks no question of
/// the next sign-in.
pub struct Reservation {
    port: u16,
    holding: Holding,
    previous: Option<Holder>,
    bound: bool,
    /// The carry of a wait that had ended, by itself or by the person's key, whose listeners were
    /// still on the port when it was reserved, with its entry: Align52's own, which the page's bind
    /// waits for, and so does the next page's if this one is let go while they still close.
    after: Option<(Holding, Weak<Shared>)>,
}

impl Reservation {
    pub fn port(&self) -> u16 {
        self.port
    }
    /// Waits until the listeners of the wait that had ended ([`Reservation::after`]) have closed,
    /// five seconds at most. True when they have, or when there were none.
    fn closed(&self) -> bool {
        let Some(shared) = self.after.as_ref().and_then(|(_, carried)| carried.upgrade()) else {
            return true;
        };
        let state = lock(&shared.state);
        let (state, _) = shared
            .changed
            .wait_timeout_while(state, LET_GO, |state| !state.released)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.released
    }
    /// Whether the listeners of a wait that had ended still hold the port, without waiting.
    #[cfg(test)]
    fn closing(&self) -> bool {
        self.after.as_ref().is_some_and(|(_, carried)| closing(carried))
    }
    /// This terminal's earlier entry is not put back: its newer page replaces it.
    fn replaces(&mut self) {
        self.previous = None;
    }
    /// The entry becomes `carry`'s: it goes when the carry's port is free again.
    fn bind(mut self, carry: &Carry) {
        let mut holders = lock(&HOLDERS);
        if let Some(h) = holders.get_mut(&self.port).filter(|h| h.holding.serial == self.holding.serial) {
            h.kind = Kind::Carried(Arc::downgrade(&carry.shared));
        }
        self.bound = true;
    }
    /// The entry becomes a direct wait's, until `until` at most; the caller takes it away when its
    /// terminal or connection ends ([`unhold_serial`]).
    pub(super) fn direct(mut self, until: Instant) -> Holding {
        let mut holders = lock(&HOLDERS);
        if let Some(h) = holders.get_mut(&self.port).filter(|h| h.holding.serial == self.holding.serial) {
            h.kind = Kind::Direct { until };
            h.holding.direct = true;
        }
        self.bound = true;
        Holding { direct: true, ..self.holding }
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if self.bound {
            return;
        }
        let mut holders = lock(&HOLDERS);
        if holders.get(&self.port).is_some_and(|h| h.holding.serial == self.holding.serial) {
            // A wait that had ended and still closes keeps its entry, so that the next page waits for it too.
            let after = self.after.take().filter(|(_, carried)| closing(carried));
            match (self.previous.take(), after) {
                (Some(previous), _) => holders.insert(self.port, previous),
                (None, Some((holding, carried))) => {
                    holders.insert(self.port, Holder { holding, kind: Kind::Carried(carried) })
                }
                (None, None) => holders.remove(&self.port),
            };
        }
    }
}

/// The record of a carry whose port is free again goes.
fn unhold(shared: &Arc<Shared>) {
    let mine = Arc::downgrade(shared);
    lock(&HOLDERS).retain(|_, holder| !matches!(&holder.kind, Kind::Carried(shared) if shared.ptr_eq(&mine)));
}

/// The entry `serial` on `port` goes, if it is still there.
fn unhold_serial(port: u16, serial: u64) {
    let mut holders = lock(&HOLDERS);
    if holders.get(&port).is_some_and(|h| h.holding.serial == serial) {
        holders.remove(&port);
    }
}

/// Whether `serial` still holds `port` live in [`HOLDERS`].
fn still_held(port: u16, serial: u64) -> bool {
    lock(&HOLDERS).get(&port).is_some_and(|h| h.holding.serial == serial && h.live())
}

/// Listeners on this computer's `127.0.0.1:<port>` and `[::1]:<port>`, and on nothing else.
fn bind_loopback(port: u16) -> Result<Vec<(SocketAddr, TcpListener)>, Refused> {
    if port < 1024 || held_everywhere(port) {
        return Err(Refused::Taken);
    }
    // Loopback only, in both families: a browser may try either for `localhost`.
    let mut listeners = Vec::new();
    for address in [SocketAddr::from((Ipv4Addr::LOCALHOST, port)), SocketAddr::from((Ipv6Addr::LOCALHOST, port))] {
        match TcpListener::bind(address) {
            Ok(listener) => listeners.push((address, listener)),
            // A computer without IPv6 has no `[::1]`, and the other loopback is enough.
            Err(why)
                if address.is_ipv6()
                    && !matches!(why.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) => {}
            Err(_) => return Err(Refused::Taken),
        }
    }
    Ok(listeners)
}

/// Whether another program has the port on every address of this computer. Windows lets a
/// listener on loopback stand in front of such a program, so listening on loopback alone does
/// not see it. The try only binds and never listens: nothing can connect to it.
fn held_everywhere(port: u16) -> bool {
    use socket2::{Domain, Socket, Type};
    let everywhere = [
        (Domain::IPV4, SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))),
        (Domain::IPV6, SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))),
    ];
    everywhere.into_iter().any(|(domain, address)| {
        let Ok(probe) = Socket::new(domain, Type::STREAM, None) else {
            return false;
        };
        if address.is_ipv6() && probe.set_only_v6(true).is_err() {
            return false;
        }
        // As the standard library's listeners do there: a closed connection's wait holds no port.
        #[cfg(unix)]
        let _ = probe.set_reuse_address(true);
        let bound = probe.bind(&address.into());
        matches!(bound, Err(why) if matches!(why.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied))
    })
}

fn accept<F: Far>(
    listener: TcpListener,
    shared: Arc<Shared>,
    dial: Arc<impl Fn() -> io::Result<F> + Send + Sync + 'static>,
    seal: Seal,
) {
    loop {
        let socket = listener.accept();
        let mut state = shared.state.lock().unwrap();
        if state.ended.is_some() {
            break;
        }
        let Ok((socket, _)) = socket else {
            // One connection that failed on its way in does not end the listener.
            drop(state);
            std::thread::sleep(Duration::from_millis(10));
            continue;
        };
        if state.open.len() >= MOST {
            continue;
        }
        let Ok(stop) = socket.try_clone() else {
            continue;
        };
        state.next += 1;
        let id = state.next;
        state.open.insert(id, Open { socket: stop, far: None });
        drop(state);
        let (shared, dial, seal) = (shared.clone(), dial.clone(), seal.clone());
        std::thread::spawn(move || {
            let answered = serve_sealed(&shared, id, socket, &*dial, seal);
            let mut state = shared.state.lock().unwrap();
            state.open.remove(&id);
            if answered && state.answered.is_none() {
                state.answered = Some(Instant::now());
                shared.changed.notify_all();
            }
        });
    }
}

/// The longest answer head read from an environment, the longest request line, the most of a browser's request head skimmed
/// for `Host` and the two headers that say what kind of request it is (a browser with many cookies for this loopback sends a long
/// one: its size alone never refuses the answer), and the longest address kept.
const HEAD: usize = 16 << 10;
const LINE: usize = 16 << 10;
const SKIM: usize = 1 << 20;
const TARGET: usize = 4 << 10;

/// What a sealed carry lets in: the return path of the page that was opened, and its `state`
/// where the opened address named one (mandatory for a sandbox sign-in). Only a request matching
/// that return path and `state` is that page's answer; a stray request or another site's navigation
/// is refused without reaching the environment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sealed {
    back_host: &'static str,
    back: String,
    state: Option<String>,
    sandbox: bool,
}

impl Sealed {
    /// For `address`, opened in a sandbox: its return path and `state` when it is an agent's own
    /// sign-in page ([`sign_in_of`]); otherwise one that lets nothing in.
    pub fn of(address: &str) -> Self {
        let state = url::Url::parse(address)
            .ok()
            .and_then(|page| once_in(page.query_pairs(), "state"))
            .filter(|s| !s.is_empty());
        match (sign_in_of(address), state) {
            (Some(sign_in), Some(state)) => {
                Self { back_host: sign_in.back_host, back: sign_in.back.to_owned(), state: Some(state), sandbox: true }
            }
            _ => Self::default(),
        }
    }

    /// For `address`, opened for a non-sandbox environment: its return path from `redirect_uri` /
    /// `redirect_url` / `cliSessionPort`, and its `state` when the opened address named one once
    /// (non-empty). Repeated or empty `state` returns a seal that lets nothing in.
    pub fn for_environment(address: &str) -> Self {
        let Some((_, back_host, back)) = return_target(address) else {
            return Self::default();
        };
        let Ok(page) = url::Url::parse(address) else {
            return Self::default();
        };
        let mut states = page.query_pairs().filter(|(k, _)| k == "state").map(|(_, v)| v.into_owned());
        let state = match (states.next(), states.next()) {
            (None, _) => None,
            (Some(s), None) if !s.is_empty() => Some(s),
            _ => return Self::default(),
        };
        Self { back_host, back, state, sandbox: false }
    }

    /// Whether `target`, a path with its query as the browser asked for it, is the opened page's
    /// answer: exactly its return path, and its `state` once and matching when one was named.
    fn lets_in(&self, target: &str) -> bool {
        if self.back.is_empty() {
            return false;
        }
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        if path != self.back {
            return false;
        }
        match &self.state {
            Some(expected) => {
                once_in(url::form_urlencoded::parse(query.as_bytes()), "state").is_some_and(|state| state == *expected)
            }
            None => true,
        }
    }
}

/// The value of `name` when it is there exactly once, by that exact name.
fn once_in<'a>(
    pairs: impl Iterator<Item = (std::borrow::Cow<'a, str>, std::borrow::Cow<'a, str>)>,
    name: &str,
) -> Option<String> {
    let mut found = pairs.filter(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    let value = found.next()?;
    found.next().is_none().then_some(value)
}

/// Where a sealed carry may go: the port, and what it lets in.
#[derive(Clone)]
struct Seal {
    port: u16,
    sealed: Arc<Sealed>,
}

/// Releases [`State::passing`] on every early exit or unwind so at most one answer request can be
/// in flight at a time without ever leaving the flag stuck.
struct InFlight<'a> {
    shared: &'a Shared,
    active: bool,
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        if self.active {
            lock(&self.shared.state).passing = false;
        }
    }
}

/// Carries one connection, sealed. A carried answer ends in the browser on this computer, at this
/// computer's own loopback: carried as raw TCP, the remote end would receive every cookie the
/// browser keeps for that loopback (for any port), and its reply would render as a page on that
/// secure loopback origin, where a script, cookie or service worker would persist for future
/// sign-ins.
///
/// So only one kind of request goes in, at most one in flight at a time: a `GET` whose `Host`
/// names this loopback port (`localhost:<port>`, `127.0.0.1:<port>` or `[::1]:<port>`), that the
/// browser makes as a navigation (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`, or
/// neither header said), of the return path of the page that was opened (with its `state` where
/// named) while no answer has passed yet, or afterwards of the one address on the same port the
/// program's answer sent the browser to. It goes in as a request of Align52's own (loopback `Host`
/// and `Connection: close`, no browser header or cookie). Anything else gets Align52's refusal
/// page, reaches nothing and leaves the wait as it was. The browser gets Align52's own reply, never
/// a byte of the remote body: a page with no script, or a single redirect to another path on the
/// same port. An answer that cannot reach the program gets a page that says why, never a dropped
/// connection, and the caller is told ([`Unreached`]). True when the remote program answered.
fn serve_sealed<F: Far>(
    shared: &Shared,
    id: u64,
    mut socket: TcpStream,
    dial: &impl Fn() -> io::Result<F>,
    seal: Seal,
) -> bool {
    let _ = socket.set_read_timeout(Some(SILENT));
    let asked = read_request(&socket, seal.port);
    let _ = socket.set_read_timeout(None);
    let asked = asked.and_then(|(target, valid)| valid.then_some(target));
    // Whether it goes in as the one address the program's answer named (`true`), or as the return path (`false`).
    let allowed = asked.as_ref().and_then(|target| {
        let mut state = shared.state.lock().unwrap();
        if state.ended.is_some() || state.passing {
            return None;
        }
        if state.redirect.as_deref() == Some(target.as_str()) {
            state.redirect = None;
            state.passing = true;
            return Some(true);
        }
        if !state.passed && seal.sealed.lets_in(target) {
            state.passing = true;
            return Some(false);
        }
        None
    });
    let (Some(target), Some(redirected)) = (asked, allowed) else {
        let refused = sealed_page(
            "403 Forbidden",
            if seal.sealed.sandbox {
                "Align52 did not pass this request on to the sandbox."
            } else {
                "Align52 did not pass this request on to the environment."
            },
        );
        let _ = socket.write_all(refused.as_bytes());
        let _ = socket.shutdown(Shutdown::Both);
        return false;
    };
    let mut in_flight = InFlight { shared, active: true };
    // Whatever keeps the answer from the program, the browser is told, never left with a dropped connection.
    let mut far = match dial() {
        Ok(far) => far,
        Err(why) => return unreached(shared, socket, &seal, Unreached::of(&why)),
    };
    let Ok(stop) = far.second() else {
        far.end();
        return unreached(shared, socket, &seal, Unreached::Lost);
    };
    let held = shared.state.lock().unwrap().open.get_mut(&id).map(|open| open.far = Some(Box::new(move || stop.end())));
    if held.is_none() {
        far.end();
        return unreached(shared, socket, &seal, Unreached::Lost);
    }
    let host = if seal.sealed.back_host.is_empty() { "localhost" } else { seal.sealed.back_host };
    let request = format!("GET {target} HTTP/1.1\r\nHost: {host}:{}\r\nConnection: close\r\n\r\n", seal.port);
    let answer = match far.write_all(request.as_bytes()) {
        Ok(()) => head(&mut far, HEAD),
        Err(_) => Vec::new(),
    };
    far.end();
    let answered = !answer.is_empty();
    // Only the answer on the return path may name the one address that goes in after it: one redirect, never a chain.
    let next = same_port(&answer, seal.port).filter(|_| answered && !redirected);
    {
        let mut state = shared.state.lock().unwrap();
        if answered {
            state.passed = true;
            state.redirect = next.clone();
        }
        state.passing = false;
        in_flight.active = false;
    }
    let reply = match (answered, next) {
        (true, Some(path)) => {
            format!("HTTP/1.1 302 Found\r\nLocation: {path}\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        }
        (true, None) => sealed_page(
            "200 OK",
            if seal.sealed.sandbox {
                "Its answer went into the sandbox, to the program waiting there. You can close this tab."
            } else {
                "Its answer went to the program waiting on the environment. You can close this tab."
            },
        ),
        (false, _) => return unreached(shared, socket, &seal, Unreached::Silent),
    };
    let _ = socket.write_all(reply.as_bytes());
    let _ = socket.shutdown(Shutdown::Both);
    answered
}

/// The answer taken from the browser did not reach the program that waits for it: the browser gets Align52's own page
/// that says why, and the carry's caller is told. False: no program answered.
fn unreached(shared: &Shared, mut socket: TcpStream, seal: &Seal, why: Unreached) -> bool {
    let page = sealed_page("502 Bad Gateway", &why.said(seal.sealed.sandbox, seal.port));
    let _ = socket.write_all(page.as_bytes());
    let _ = socket.shutdown(Shutdown::Both);
    if let Some(tell) = &shared.unreached {
        tell(why);
    }
    false
}

/// What arrives until the end of a head, at most `most` bytes; empty when nothing did.
fn head(from: &mut impl Read, most: usize) -> Vec<u8> {
    let mut head = Vec::new();
    let mut buffer = [0; 4 << 10];
    while head.len() < most && !head.windows(4).any(|end| end == b"\r\n\r\n") {
        match from.read(&mut buffer[..(most - head.len()).min(4 << 10)]) {
            Ok(0) | Err(_) => break,
            Ok(n) => head.extend_from_slice(&buffer[..n]),
        }
    }
    head
}

/// Whether `value` is a loopback `Host` header naming `port`: `localhost:<port>`,
/// `127.0.0.1:<port>` or `[::1]:<port>`.
fn is_loopback_host(value: &str, port: u16) -> bool {
    let Some((host, digits)) = value.rsplit_once(':') else {
        return false;
    };
    written_port(digits) == Some(port)
        && (host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "[::1]")
}

/// A browser's request: the address its request line asks for with `GET` ([`asked_for`]), and
/// whether its `Host` names this loopback `port` exactly once and it is a navigation to a page as
/// far as the browser says (`Sec-Fetch-Mode` and `Sec-Fetch-Dest`, each either not said or said
/// only as `navigate` and `document`). The rest of the head is skimmed for those headers, at most
/// [`SKIM`] bytes of it; a longer head is decided on what was read.
fn read_request(socket: &TcpStream, port: u16) -> Option<(String, bool)> {
    use io::BufRead;
    let mut reader = io::BufReader::new(socket);
    let mut line = Vec::new();
    (&mut reader).take(LINE as u64).read_until(b'\n', &mut line).ok()?;
    let target = asked_for(&line)?;
    let mut navigation = true;
    let mut host_count = 0usize;
    let mut host_ok = false;
    let mut left = SKIM;
    while left > 0 {
        let mut header = Vec::new();
        match (&mut reader).take(left as u64).read_until(b'\n', &mut header) {
            Ok(0) | Err(_) => break,
            Ok(n) => left -= n,
        }
        if header == b"\r\n" || header == b"\n" || !header.ends_with(b"\n") {
            break;
        }
        let Some((name, value)) = std::str::from_utf8(&header).ok().and_then(|h| h.split_once(':')) else {
            if header.get(..5).is_some_and(|head| head.eq_ignore_ascii_case(b"host:")) {
                host_count += 1;
                host_ok = false;
            }
            if header.get(..15).is_some_and(|head| {
                head.eq_ignore_ascii_case(b"sec-fetch-mode:") || head.eq_ignore_ascii_case(b"sec-fetch-dest:")
            }) {
                navigation = false;
            }
            continue;
        };
        let value = value.trim_matches([' ', '\t', '\r', '\n']);
        if name.eq_ignore_ascii_case("host") {
            host_count += 1;
            host_ok = is_loopback_host(value, port);
        }
        let wrong = (name.eq_ignore_ascii_case("sec-fetch-mode") && value != "navigate")
            || (name.eq_ignore_ascii_case("sec-fetch-dest") && value != "document");
        navigation &= !wrong;
    }
    Some((target, navigation && host_count == 1 && host_ok))
}

/// The address a browser's request line asks for with `GET`: a path on this host, in visible ASCII only.
fn asked_for(line: &[u8]) -> Option<String> {
    let line = std::str::from_utf8(line.strip_suffix(b"\r\n")?).ok()?;
    let mut parts = line.split(' ');
    let (Some("GET"), Some(target), Some("HTTP/1.1" | "HTTP/1.0"), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    on_this_host(target).map(str::to_owned)
}
/// The redirect a program's answer head makes to another address on the same port of the same loopback, as a path;
/// `None` for any other answer.
fn same_port(answer: &[u8], port: u16) -> Option<String> {
    let text = std::str::from_utf8(answer).ok()?;
    let mut lines = text.split("\r\n");
    let status = lines.next()?;
    let code = status.strip_prefix("HTTP/1.1 ").or_else(|| status.strip_prefix("HTTP/1.0 "))?.get(..4)?;
    if !matches!(code, "301 " | "302 " | "303 " | "307 " | "308 ") {
        return None;
    }
    let mut locations = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("location"))
        .map(|(_, value)| value.trim_matches([' ', '\t']));
    let (Some(location), None) = (locations.next(), locations.next()) else {
        return None;
    };
    let path = ["http://localhost:", "http://127.0.0.1:", "http://[::1]:"]
        .iter()
        .find_map(|host| strip(location, &format!("{host}{port}")))
        .unwrap_or(location);
    on_this_host(path).map(str::to_owned)
}

/// `target` when it is a path on the host it was asked of: one `/` first and never two, no `\` (which a browser reads as
/// `/`), visible ASCII only, not too long.
fn on_this_host(target: &str) -> Option<&str> {
    let plain = target.bytes().all(|b| b.is_ascii_graphic() && b != b'\\');
    (target.starts_with('/') && !target.starts_with("//") && plain && target.len() <= TARGET).then_some(target)
}

/// Align52's own reply to the browser in a sealed carry: these words, and nothing that runs.
fn sealed_page(status: &str, words: &str) -> String {
    let body = format!("<!doctype html><meta charset=\"utf-8\"><title>Align52</title><p>{words}</p>\n");
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'\r\n\
         Cache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Waits for the end, then closes every connection and both listeners.
fn watch(
    shared: Arc<Shared>,
    acceptors: Vec<(SocketAddr, JoinHandle<()>)>,
    deadline: Instant,
    grace: Duration,
    ended: impl FnOnce(Ended),
) {
    let mut state = shared.state.lock().unwrap();
    let end = loop {
        if let Some(end) = state.ended {
            break end;
        }
        let now = Instant::now();
        let until = state.answered.map_or(deadline, |at| (at + grace).min(deadline));
        if now >= until {
            // An answer that is still passing at the limit has passed all the same.
            break if state.passed { Ended::Answered } else { Ended::Limit };
        }
        state = shared.changed.wait_timeout(state, until - now).unwrap().0;
    };
    state.ended = Some(end);
    let open = std::mem::take(&mut state.open);
    drop(state);
    for connection in open.into_values() {
        let _ = connection.socket.shutdown(Shutdown::Both);
        if let Some(close) = connection.far {
            close();
        }
    }
    for (address, acceptor) in acceptors {
        // An acceptor waits for a connection: one from here lets it see the end. Should none
        // get through, it is left to see the end at its next connection.
        if (0..3).any(|_| TcpStream::connect_timeout(&address, Duration::from_secs(1)).is_ok()) {
            let _ = acceptor.join();
        }
    }
    shared.state.lock().unwrap().released = true;
    shared.changed.notify_all();
    unhold(&shared);
    if end != Ended::Cancelled {
        ended(end);
    }
}

/// What became of the answer of a page that was opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    /// Nothing is carried, and nothing needs to be: the page names no return port, or the browser
    /// reaches the environment's loopback by itself.
    NotCarried,
    /// The answer is carried back to this port of the environment, while the terminal that asked
    /// for the page runs and no newer page of that terminal takes its place.
    Carried(u16),
    /// The page names this port and nothing is carried to it: only the pasted code is left.
    PasteOnly(u16, Refused),
    /// The page names this port in a sandbox, and is not a coding agent's own sign-in there
    /// ([`sign_in_of`]): its answer does not reach it, and only a code the page shows can be pasted
    /// there.
    Withheld(u16),
}

/// The answers on their way back to one environment: for each terminal there, its newest page's,
/// only while that terminal runs, and for at most [`CARRIES`] terminals at once.
///
/// Kept with the connection, under a lock that other work needs too. Nothing here that can wait
/// is done under that lock: [`Answers::opener`] only takes what a page needs, the carry starts
/// in [`Opener::opened`] after the lock is let go, and [`Answers::ended`], [`Answers::clear`] or
/// letting go of this hands the close of a carry to a thread of its own.
#[derive(Default)]
pub struct Answers {
    held: Arc<Held>,
}

#[derive(Default)]
struct Held {
    /// The pages opened for this connection, counted in the order the caller took their openers.
    next: AtomicU64,
    /// Taken by one opened page at a time, and by nothing else that waits.
    carrying: Mutex<Carrying>,
    /// Endings heard and not yet done ([`Ending::run`]).
    pending: Mutex<Pending>,
    /// Threads started to do them, for the tests.
    #[cfg(test)]
    drainers: std::sync::atomic::AtomicUsize,
}

#[derive(Default)]
struct Carrying {
    /// The carry of each terminal on the environment that asked for a page, with that page's
    /// ticket ([`Answers::opener`]).
    carries: HashMap<Uuid, (u64, Carry)>,
    /// The connection ended: nothing is carried for it any more.
    closed: bool,
    /// Terminals of this connection heard to have ended, the newest last, at most [`ENDED`], and
    /// the same as a set, so that each look-up costs the same however many there are.
    ended: VecDeque<Uuid>,
    ended_set: HashSet<Uuid>,
    /// The entry of each terminal whose newest page's answer reaches the environment by the route's
    /// own forwarding: its port, serial and expiry ([`Reservation::direct`]).
    direct: HashMap<Uuid, (u16, u64, Instant)>,
}

impl Carrying {
    /// Remembers `ended` as ended and forgets `running`, which run again (a session resumed in
    /// its terminal, a terminal reopened), and hands back the carries of the ended ones.
    fn settle(&mut self, ended: &[Uuid], running: &[Uuid]) -> Vec<Carry> {
        for terminal in ended {
            if self.ended_set.insert(*terminal) {
                if self.ended.len() >= ENDED {
                    if let Some(oldest) = self.ended.pop_front() {
                        self.ended_set.remove(&oldest);
                    }
                }
                self.ended.push_back(*terminal);
            }
        }
        for terminal in running {
            if self.ended_set.remove(terminal) {
                self.ended.retain(|other| other != terminal);
            }
        }
        for terminal in ended {
            if let Some((port, serial, _)) = self.direct.remove(terminal) {
                unhold_serial(port, serial);
            }
        }
        ended.iter().filter_map(|terminal| self.carries.remove(terminal)).map(|(_, carry)| carry).collect()
    }

    /// The connection ended: hands back every carry, and its direct waits' entries go.
    fn close(&mut self) -> Vec<Carry> {
        self.closed = true;
        for (_, (port, serial, _)) in self.direct.drain() {
            unhold_serial(port, serial);
        }
        self.carries.drain().map(|(_, (_, carry))| carry).collect()
    }
}

/// Ends `carries` now, and lets them close in a thread of their own: their listeners take a moment.
fn let_go(carries: Vec<Carry>) {
    if carries.is_empty() {
        return;
    }
    for carry in &carries {
        carry.cancel();
    }
    std::thread::spawn(move || drop(carries));
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Answers {
    /// Call, under the caller's lock, when a page was opened in the browser on this computer for
    /// a session on an environment: `mux` is the connection to it, `environment` its id, and
    /// `terminal` the terminal there that asked for the page. It waits for nothing. Then let go of
    /// the lock and call [`Opener::opened`].
    pub fn opener(&self, mux: Arc<Mux>, environment: Uuid, terminal: Uuid) -> Opener {
        let ticket = self.held.next.fetch_add(1, Ordering::SeqCst) + 1;
        Opener {
            held: self.held.clone(),
            mux,
            ticket,
            environment,
            terminal,
            reserved: None,
            sealed: None,
            unreached: None,
        }
    }

    /// Call, under the caller's lock, when the environment's records say terminals there no longer
    /// run (`ended`: they exited, were stopped, were lost or are gone) or run again (`running`: a
    /// session resumed in its terminal). It only takes them along, whatever their number; let go of
    /// the lock and call [`Ending::run`]. The terminals of another connection are never told here.
    pub fn ending(&self, ended: Vec<Uuid>, running: Vec<Uuid>) -> Ending {
        Ending { held: self.held.clone(), ended, running }
    }

    /// [`Answers::ending`] and [`Ending::run`] at once, for terminals that ended.
    #[cfg(test)]
    pub fn ended(&self, terminals: Vec<Uuid>) {
        self.ending(terminals, Vec::new()).run();
    }

    /// The ports being carried at this moment, lowest first.
    #[cfg(test)]
    pub fn carrying(&self) -> Vec<u16> {
        let carrying = lock(&self.held.carrying);
        let mut ports: Vec<u16> = carrying
            .carries
            .values()
            .filter(|(_, carry)| carry.ended().is_none())
            .map(|(_, carry)| carry.port())
            .collect();
        ports.sort_unstable();
        ports
    }

    /// Ends the carry, if one is on, without waiting for its port to be free. Call when the
    /// connection to the environment ends.
    pub fn clear(&mut self) {
        *self = Self::default();
    }
}

impl Drop for Answers {
    /// Never waits: the caller may hold a lock that other work needs. A carry's close waits for
    /// its listeners, so it goes on in a thread of its own.
    fn drop(&mut self) {
        let mut carrying = match self.held.carrying.try_lock() {
            Ok(carrying) => carrying,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            // A page is being opened for this connection at this moment: what it starts is let go
            // as soon as it is done.
            Err(TryLockError::WouldBlock) => {
                let held = self.held.clone();
                std::thread::spawn(move || {
                    let carries = lock(&held.carrying).close();
                    drop(carries);
                });
                return;
            }
        };
        let_go(carrying.close());
    }
}

/// The end of terminals of one connection, taken from [`Answers::ending`].
pub struct Ending {
    held: Arc<Held>,
    ended: Vec<Uuid>,
    running: Vec<Uuid>,
}

impl Ending {
    /// Call with no lock held that other work needs: the carry for a page an ended terminal asked
    /// for ends now, and its port is free again once its listeners have closed; a page an ended
    /// terminal asked for that opens later carries nothing, until its terminal runs again. It costs
    /// one look-up for each terminal named, and waits for nothing. Endings of one connection go
    /// through one queue, in their order: while a page of this connection is being bound, one
    /// thread, and no more, does what has come by then once that is done.
    pub fn run(self) {
        let Ending { held, ended, running } = self;
        if ended.is_empty() && running.is_empty() {
            return;
        }
        {
            let mut pending = lock(&held.pending);
            pending.count += ended.len() + running.len();
            pending.queue.push_back((ended, running));
            // A far end that floods its records only loses track of its own terminals.
            while pending.count > PENDING && pending.queue.len() > 1 {
                if let Some((e, r)) = pending.queue.pop_front() {
                    pending.count -= e.len() + r.len();
                }
            }
            if pending.draining {
                return;
            }
            pending.draining = true;
        }
        match held.carrying.try_lock() {
            Ok(carrying) => let_go(drain(&held, carrying)),
            Err(TryLockError::Poisoned(poisoned)) => let_go(drain(&held, poisoned.into_inner())),
            Err(TryLockError::WouldBlock) => {
                #[cfg(test)]
                held.drainers.fetch_add(1, Ordering::SeqCst);
                let held = held.clone();
                std::thread::spawn(move || {
                    let carries = drain(&held, lock(&held.carrying));
                    drop(carries);
                });
            }
        };
    }
}

/// The ids of terminals waiting in one connection's queue of endings, at most.
const PENDING: usize = 65_536;

/// The endings of one connection not yet done, and whether one caller or thread is doing them.
#[derive(Default)]
struct Pending {
    queue: VecDeque<(Vec<Uuid>, Vec<Uuid>)>,
    count: usize,
    draining: bool,
}

/// Does every ending queued for the connection, under its lock, and hands back the carries ended.
fn drain(held: &Held, mut carrying: std::sync::MutexGuard<'_, Carrying>) -> Vec<Carry> {
    let mut carries = Vec::new();
    loop {
        let queue = {
            let mut pending = lock(&held.pending);
            if pending.queue.is_empty() {
                pending.draining = false;
                return carries;
            }
            pending.count = 0;
            std::mem::take(&mut pending.queue)
        };
        for (ended, running) in queue {
            carries.extend(carrying.settle(&ended, &running));
        }
    }
}

/// What carrying one opened page's answer needs, taken from [`Answers::opener`].
pub struct Opener {
    held: Arc<Held>,
    mux: Arc<Mux>,
    ticket: u64,
    environment: Uuid,
    terminal: Uuid,
    /// The page's port, reserved before it was opened ([`reserve`]); let go with this if unused.
    reserved: Option<Reservation>,
    /// The environment is a sandbox: its carry is sealed ([`serve_sealed`]), for this return path.
    sealed: Option<Sealed>,
    /// Told when an answer taken from the browser did not reach the program that waits for it.
    unreached: Option<Unreaching>,
}

impl Opener {
    /// The port the page's question found free, reserved for it before it was opened.
    pub fn reserved(mut self, reservation: Option<Reservation>) -> Self {
        self.reserved = reservation;
        self
    }

    /// Explicit seal for this carry (used for sandboxes, where [`Sealed::of`] enforces the coding
    /// agent's own sign-in shape). Non-sandbox carries without an explicit seal use
    /// [`Sealed::for_environment`].
    pub fn sealed(mut self, sealed: Sealed) -> Self {
        self.sealed = Some(sealed);
        self
    }

    /// `tell` is told, from another thread, each time an answer taken from the browser did not reach the program that
    /// waits for it on the environment ([`Unreached`]); the browser is told the same by a page of Align52's own.
    pub fn unreached(mut self, tell: impl Fn(Unreached) + Send + Sync + 'static) -> Self {
        self.unreached = Some(Box::new(tell));
        self
    }

    /// Call with no lock held that other work needs: it waits until an earlier carry's port is
    /// free and binds a new one. `hops` is the environment's route, `address` the page, and
    /// `withheld` says that its answer is kept from the environment: a sandbox's page, but a coding
    /// agent's own sign-in there (`pages.rs`).
    ///
    /// If the page names a loopback return port and the route needs it ([`needs_carry`]), the
    /// answer is carried from now on, while the terminal that asked runs and for at most ten
    /// minutes, and [`Answer::Carried`] names the port. A carry started for an earlier page of the
    /// same terminal ends: its newest page has it. The carries of other terminals stay, up to
    /// [`CARRIES`] at once; past that the page carries nothing ([`Refused::Many`]). A page whose
    /// opener was taken before another's of its terminal that has started already carries nothing,
    /// and nor does a page whose connection ended meanwhile, or whose terminal was heard to have
    /// ended ([`Answers::ended`]): no program waits there for its answer. All three get
    /// [`Answer::NotCarried`].
    ///
    /// `ended` is told once, from another thread, when that carry ended by itself: the answer
    /// passed ([`Ended::Answered`]) or ten minutes went by without one ([`Ended::Limit`]). It is
    /// not told when a later page, the end of its terminal or [`Answers::clear`] ended it, and
    /// never when nothing is carried.
    pub fn opened(
        mut self,
        hops: &[Hop],
        withheld: bool,
        address: &str,
        ended: impl FnOnce(Ended) + Send + 'static,
    ) -> Answer {
        let mux = self.mux.clone();
        let unreached = self.unreached.take();
        self.carry(hops, withheld, address, move |port, sealed| Carry::start(mux, port, sealed, ended, unreached))
    }

    /// [`Opener::opened`], with `start` making the carry on the port the page names.
    fn carry(
        mut self,
        hops: &[Hop],
        withheld: bool,
        address: &str,
        start: impl FnOnce(u16, Sealed) -> Result<Carry, Refused>,
    ) -> Answer {
        let Some(port) = return_port(address) else {
            return Answer::NotCarried;
        };
        if withheld {
            return Answer::Withheld(port);
        }
        let sealed = self.sealed.take().unwrap_or_else(|| Sealed::for_environment(address));
        // Pages of this one connection wait for each other here, and nothing else does.
        let mut carrying = lock(&self.held.carrying);
        let newer = carrying.carries.get(&self.terminal).is_some_and(|(ticket, _)| *ticket > self.ticket);
        if carrying.closed || newer || carrying.ended_set.contains(&self.terminal) {
            return Answer::NotCarried;
        }
        // The port as reserved for the page before it opened, or now: another terminal's sign-in that waits on it gets
        // the answer, not another program.
        let mut reservation = match self.reserved.take().filter(|r| r.port() == port) {
            Some(reservation) => reservation,
            None => match reserve(port, self.environment, self.terminal) {
                Ok(reservation) => reservation,
                Err(_) => return Answer::PasteOnly(port, Refused::Elsewhere),
            },
        };
        // Let go of this terminal's earlier page first: a tool with a fixed port names the same one again.
        drop(carrying.carries.remove(&self.terminal));
        if let Some((earlier, serial, _)) = carrying.direct.remove(&self.terminal) {
            unhold_serial(earlier, serial);
        }
        reservation.replaces();
        // A carry that ended by itself (its answer passed, or ten minutes) or a direct wait past its ten minutes
        // (or already taken over) holds no port and counts for nothing.
        carrying.carries.retain(|_, (_, carry)| carry.ended().is_none());
        let now = Instant::now();
        carrying.direct.retain(|_, (held_port, serial, until)| {
            if now < *until && still_held(*held_port, *serial) {
                true
            } else {
                unhold_serial(*held_port, *serial);
                false
            }
        });
        if carrying.carries.len() + carrying.direct.len() >= CARRIES {
            return Answer::PasteOnly(port, Refused::Many);
        }
        // The browser reaches the environment's loopback by itself (WSL): nothing is bound here, and the port is kept
        // for this terminal's sign-in all the same, so that no other environment's page takes its answer.
        if !needs_carry(hops, false) {
            let until = now + LIMIT;
            let direct = reservation.direct(until);
            carrying.direct.insert(self.terminal, (port, direct.serial, until));
            return Answer::NotCarried;
        }
        // A wait that ended (its answer passed, its ten minutes, its terminal or connection, the person's key) may still
        // be closing its listeners here: the bind waits for them, five seconds at most, under this connection's lock only.
        let closed = reservation.closed();
        match start(port, sealed) {
            Ok(carry) => {
                reservation.bind(&carry);
                carrying.carries.insert(self.terminal, (self.ticket, carry));
                Answer::Carried(port)
            }
            // Align52's own listeners of that wait still hold the port, not another program.
            Err(Refused::Taken) if !closed => Answer::PasteOnly(port, Refused::Closing),
            Err(why) => Answer::PasteOnly(port, why),
        }
    }
}

/// A port that nothing listens on at this moment, on either loopback or on every address, and that
/// no other test of this run is given. It is taken below the ports the system hands out by itself,
/// for port 0 and for a connection's own end (from 32768 on Linux, from 49152 on Windows and macOS),
/// one after another from a start of this process's own: a port given back by one test is never
/// handed to another meanwhile.
///
/// The port is asked by connecting and never by listening on it: a listener closed here stays open
/// for a moment in a program that another test starts just then, and the test given the port would
/// find it taken.
#[cfg(test)]
pub(super) fn free_port() -> u16 {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    const FIRST: u64 = 20_000;
    const ROOM: u64 = 12_000;
    let start = u64::from(std::process::id()) * 7_919 % ROOM;
    loop {
        let port = (FIRST + (start + NEXT.fetch_add(1, Ordering::SeqCst)) % ROOM) as u16;
        let answers = |address: SocketAddr| TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_ok();
        if !answers((Ipv4Addr::LOCALHOST, port).into()) && !answers((Ipv6Addr::LOCALHOST, port).into()) {
            return port;
        }
    }
}

/// Claude Code's sign-in page as the agent opens it, returning to `port`: as `claude auth login`
/// printed it ([`SIGN_INS`]), with a made-up challenge and state of the same shape.
#[cfg(test)]
pub(super) fn claude_sign_in(port: u16) -> String {
    format!(
        "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e\
         &response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback\
         &scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference+user%3Asessions%3Aclaude_code+user%3Amcp_servers\
         +user%3Afile_upload+user%3Aplugins+user%3Aprivacy_consents%3Awrite+org%3Adesktop_config\
         &code_challenge=MadeUpMadeUpMadeUpMadeUpMadeUpMadeUp-_01234&code_challenge_method=S256\
         &state=madeUpStateMadeUpStateMadeUpStateMadeUp_-1"
    )
}

/// Codex's sign-in page as `codex login` printed it ([`SIGN_INS`]), with a made-up challenge and state.
#[cfg(test)]
pub(super) fn codex_sign_in() -> String {
    "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann\
     &redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback\
     &code_challenge=MadeUpMadeUpMadeUpMadeUpMadeUpMadeUp-_01234&code_challenge_method=S256\
     &state=madeUpStateMadeUpStateMadeUpStateMadeUp_-1\
     &scope=openid+profile+email+offline_access+api.connectors.read+api.connectors.invoke\
     &id_token_add_organizations=true&codex_cli_simplified_flow=true&originator=codex_cli_rs"
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc;

    impl Far for TcpStream {
        fn second(&self) -> io::Result<Self> {
            self.try_clone()
        }
        fn end(&self) {
            let _ = self.shutdown(Shutdown::Both);
        }
    }

    /// The terminal on the environment that asked for the page, where a test needs only one.
    const TERMINAL: Uuid = Uuid::from_u128(0x0193_0000_0000_7000_8000_0000_0000_0001);
    /// The environment of that terminal.
    const ENVIRONMENT: Uuid = Uuid::from_u128(0x0193_0000_0000_7000_8000_0000_0000_00e1);

    #[test]
    fn reads_the_return_port_from_the_address_shapes_of_the_tools() {
        for (address, port) in [
            // Claude Code: `localhost`, a new port each time.
            ("https://claude.example/oauth/authorize?code=true&client_id=made-up&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A37493%2Fcallback&scope=user%3Ainference&state=made-up", 37493),
            // Codex: always 1455, on `127.0.0.1`.
            ("https://auth.example/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=made-up", 1455),
            // wrangler: always 8976.
            ("https://dash.example/oauth2/auth?response_type=code&client_id=made-up&redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Foauth%2Fcallback&state=made-up", 8976),
            // firebase: always 9005, and no path.
            ("https://accounts.example/o/oauth2/auth?client_id=made-up&scope=email+openid&redirect_uri=http%3A%2F%2Flocalhost%3A9005&state=1", 9005),
            // terraform: 10000 to 10010.
            ("https://app.example/app/oauth2/auth?client_id=terraform-cli&redirect_uri=http%3A%2F%2Flocalhost%3A10004%2Flogin&state=made-up", 10004),
            // aws and the git helpers: `127.0.0.1`, a new port each time.
            ("https://eu-west-1.signin.example/v1/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A53211%2Foauth%2Fcallback", 53211),
            ("https://github.example/login/oauth/authorize?client_id=made-up&redirect_uri=http%3A%2F%2F127.0.0.1%3A40123%2F", 40123),
            // pulumi names the port by itself.
            ("https://app.example/cli-login?cliSessionDescription=Made+up&cliSessionNonce=made-up&cliSessionPort=41234", 41234),
            // The other spelling, the IPv6 loopback, a slash left as it is, and capitals.
            ("https://id.example/start?redirect_url=http%3A%2F%2F%5B%3A%3A1%5D%3A8976%2Fdone", 8976),
            ("https://id.example/start?redirect_uri=http://localhost:8085/", 8085),
            ("HTTPS://ID.EXAMPLE/start?redirect_uri=HTTP%3A%2F%2FLOCALHOST%3A8085%2F", 8085),
            // Named twice, and the same both times.
            ("https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2F&redirect_uri=http%3A%2F%2Flocalhost%3A8085%2F", 8085),
            // The lowest and the highest port.
            ("https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A1024", 1024),
            ("https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A65535", 65535),
        ] {
            assert_eq!(return_port(address), Some(port), "{address}");
        }
    }

    #[test]
    fn names_no_port_for_anything_else() {
        let long =
            format!("https://id.example/start?pad={}&redirect_uri=http%3A%2F%2Flocalhost%3A8085", "a".repeat(2048));
        for address in [
            // Nothing returns to a port: a one-time code, a pasted code, or the tool asks its service.
            "https://github.example/login/device",
            "https://accounts.example/o/oauth2/auth?redirect_uri=https%3A%2F%2Fsdk.example%2Fauthcode.html",
            // kubelogin's page is the loopback page itself, and not `https`.
            "http://localhost:8000/",
            "http://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085",
            // Not a page on the web.
            "https://localhost:8443/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085",
            "ftp://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085",
            "id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085",
            "",
            "https://",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085 and more",
            long.as_str(),
            // A return to another host, however it is dressed.
            "https://id.example/start?redirect_uri=http%3A%2F%2Fother.example%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost.other.example%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085%40other.example%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%40other.example%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Fuser%40localhost%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085%5C%40other.example%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F127.0.0.2%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F127.1%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F2130706433%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F0.0.0.0%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F%5B%3A%3A%5D%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2F%3A%3A1%3A8085%2F",
            // Not plain `http`, no port written out, or not a port.
            "https://id.example/start?redirect_uri=https%3A%2F%2Flocalhost%3A8085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%2Fcallback",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A%2Fcallback",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A80a%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A08085%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A65536%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A%2B8085%2F",
            "https://id.example/start?redirect_uri=%20http%3A%2F%2Flocalhost%3A8085%2F",
            "https://id.example/start?redirect_uri=localhost%3A8085",
            "https://id.example/start?redirect_uri=",
            // Ports the system keeps.
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A80%2F",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A1023%2F",
            "https://id.example/start?cliSessionPort=443",
            "https://id.example/start?cliSessionPort=0",
            "https://id.example/start?cliSessionPort=",
            "https://id.example/start?cliSessionPort=41234%2F",
            // Named twice and not the same, or one of the two on another host.
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085&redirect_uri=http%3A%2F%2Flocalhost%3A8086",
            "https://id.example/start?redirect_uri=http%3A%2F%2Fother.example%2F&redirect_uri=http%3A%2F%2Flocalhost%3A8085",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085&redirect_url=%2Fhome",
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A8085&cliSessionPort=8086",
            // Inside another value, encoded twice, under another name, or after the `#`.
            "https://id.example/start?next=https%3A%2F%2Fid.example%2Fauth%3Fredirect_uri%3Dhttp%253A%252F%252Flocalhost%253A8085",
            "https://id.example/start?redirect_uri=http%253A%252F%252Flocalhost%253A8085",
            "https://id.example/start?Redirect_URI=http%3A%2F%2Flocalhost%3A8085",
            "https://id.example/start?clisessionport=41234",
            "https://id.example/start#redirect_uri=http%3A%2F%2Flocalhost%3A8085",
        ] {
            assert_eq!(return_port(address), None, "{address}");
        }
    }

    #[test]
    fn only_a_route_the_browser_cannot_follow_needs_a_carry() {
        let wsl = || Hop::Wsl { distro: "Ubuntu".into() };
        let ssh = || Hop::Ssh { host: "build-box".into() };
        let container = || Hop::Docker {
            container: "a52dev-carry-made-up".into(),
            runtime: align52_proto::target::Runtime::Docker,
        };
        assert!(!needs_carry(&[], false));
        assert!(!needs_carry(&[wsl()], false));
        assert!(needs_carry(&[ssh()], false));
        assert!(needs_carry(&[container()], false), "a container the person added");
        assert!(needs_carry(&[wsl(), ssh()], false));
        assert!(needs_carry(&[wsl(), container()], false));
        // A sandbox never, whatever its route: it gets no sign-in from Align52.
        assert!(!needs_carry(&[container()], true));
        assert!(!needs_carry(&[wsl(), container()], true));
    }

    #[test]
    fn only_a_coding_agents_own_sign_in_page_is_one_and_no_look_alike_is() {
        let agent = |address: &str| sign_in_of(address).map(|s| s.agent);
        let claude = claude_sign_in(54545);
        assert_eq!(agent(&claude), Some("Claude Code"));
        let codex = codex_sign_in();
        assert_eq!(agent(&codex), Some("Codex"));
        // The scopes in another order, and spaces written as `%20`, are the same set.
        let scopes = "scope=org%3Acreate_api_key+user%3Aprofile+user%3Ainference+user%3Asessions%3Aclaude_code+user%3Amcp_servers\
                      +user%3Afile_upload+user%3Aplugins+user%3Aprivacy_consents%3Awrite+org%3Adesktop_config";
        let reordered =
            "scope=org%3Adesktop_config%20user%3Aprofile%20user%3Ainference%20user%3Asessions%3Aclaude_code\
                         %20user%3Amcp_servers%20user%3Afile_upload%20user%3Aplugins%20user%3Aprivacy_consents%3Awrite\
                         %20org%3Acreate_api_key";
        assert_eq!(agent(&claude.replacen(scopes, reordered, 1)), Some("Claude Code"));
        let swap = |from: &str, to: &str| {
            assert!(claude.contains(from), "{from}");
            claude.replacen(from, to, 1)
        };
        let challenge = "code_challenge=MadeUpMadeUpMadeUpMadeUpMadeUpMadeUp-_01234";
        for look_alike in [
            // Another host, however close: longer, shorter, under it, another spelling of it.
            swap("https://claude.com/", "https://claude.com.made-up.example/"),
            swap("https://claude.com/", "https://evilclaude.com/"),
            swap("https://claude.com/", "https://www.claude.com/"),
            swap("https://claude.com/", "https://claude.co/"),
            swap("https://claude.com/", "https://CLAUDE.com/"),
            swap("https://claude.com/", "https://claude.com./"),
            swap("https://claude.com/", "https://claude%2Ecom/"),
            // A user, a port (the usual one too), another scheme, a scheme written short.
            swap("https://claude.com/", "https://made-up@claude.com/"),
            swap("https://claude.com/", "https://claude.com:443/"),
            swap("https://claude.com/", "https://claude.com:8443/"),
            swap("https://claude.com/", "http://claude.com/"),
            swap("https://claude.com/", "https:claude.com/"),
            // Another path on the maker's host, or the maker's path behind a fragment.
            swap("/cai/oauth/authorize", "/cai/oauth/authorize/"),
            swap("/cai/oauth/authorize", "/oauth/authorize"),
            format!("{claude}#made-up"),
            // Another client, a client twice, another answer, another fixed value.
            swap("client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e", "client_id=00000000-0000-4000-8000-000000000000"),
            swap("client_id=", "client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&client_id="),
            swap("response_type=code", "response_type=token"),
            swap("response_type=code", "response_type=code+id_token"),
            swap("code=true", "code=false"),
            // A scope more, a scope less, a scope twice, the scopes of `claude setup-token` alone, no scope at all.
            swap("scope=", "scope=user%3Aoffice+"),
            swap("+org%3Adesktop_config", ""),
            swap("+org%3Adesktop_config", "+org%3Adesktop_config+user%3Aprofile"),
            swap(scopes, "scope=user%3Ainference"),
            swap(&format!("&{scopes}"), ""),
            swap(scopes, "scope="),
            swap("+user%3Aplugins", "++user%3Aplugins"),
            // Parameters the agent never sends, or one of its own in another case.
            format!("{claude}&request=made-up"),
            format!("{claude}&request_uri=urn%3Amade-up"),
            format!("{claude}&prompt=none"),
            format!("{claude}&response_mode=form_post"),
            format!("{claude}&login_hint=made-up%40example.com"),
            format!("{claude}&made-up"),
            swap("client_id=", "Client_id="),
            swap("state=", "STATE="),
            // A `;` that an old parser splits on, anywhere in the query.
            format!("{claude};prompt=none"),
            swap("state=", "state=made;up"),
            // The challenge: of another kind, none, too short, not base64url.
            swap("code_challenge_method=S256", "code_challenge_method=plain"),
            swap(&format!("{challenge}&"), ""),
            swap("code_challenge_method=S256&", ""),
            swap(challenge, "code_challenge=MadeUp"),
            swap(challenge, "code_challenge=MadeUpMadeUpMadeUpMadeUpMadeUpMadeUp-_0123%2B"),
            // The return: another name for it, twice, another loopback name, another path, more after the path, none.
            swap("redirect_uri=", "redirect_url="),
            swap("redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback", "cliSessionPort=54545"),
            format!("{claude}&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback"),
            swap("localhost%3A54545", "127.0.0.1%3A54545"),
            swap("localhost%3A54545", "LOCALHOST%3A54545"),
            swap("%2Fcallback", "%2Fother"),
            swap("%2Fcallback", "%2Fcallback%2F"),
            swap("%2Fcallback", "%2Fcallback%3Fnext%3D1"),
            swap(
                "http%3A%2F%2Flocalhost%3A54545%2Fcallback",
                "https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
            ),
            swap("localhost%3A54545", "localhost"),
            // One maker's page with the other's parameters.
            swap("https://claude.com/cai/oauth/authorize", "https://auth.openai.com/oauth/authorize"),
        ] {
            assert_eq!(agent(&look_alike), None, "{look_alike}");
        }
        // Codex: its fixed values, its return on 127.0.0.1 and its own path.
        for (from, to) in [
            ("originator=codex_cli_rs", "originator=made_up"),
            ("&codex_cli_simplified_flow=true", ""),
            ("127.0.0.1%3A1455%2Fauth%2Fcallback", "localhost%3A1455%2Fauth%2Fcallback"),
            ("%2Fauth%2Fcallback", "%2Fcallback"),
            ("+api.connectors.invoke", ""),
        ] {
            assert!(codex.contains(from), "{from}");
            assert_eq!(agent(&codex.replacen(from, to, 1)), None, "{to}");
        }
        // Any other page with a return port is no sign-in of an agent.
        assert_eq!(agent("https://example.com/?redirect_uri=http%3A%2F%2F127.0.0.1%3A53699%2Fcallback"), None);
    }
    #[test]
    fn a_sandboxs_page_is_carried_into_it_only_when_its_answer_is_not_withheld() {
        let (far, reached) = waiting_program();
        let sandbox =
            [Hop::Docker { container: "a52dev-carry-made-up".into(), runtime: align52_proto::target::Runtime::Docker }];
        let answers = Answers::default();
        let start =
            |port, sealed| Carry::listen_as(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {});
        // A sandbox's route needs a carry as any container's does.
        assert!(needs_carry(&sandbox, false));
        let (signing, other) = (Uuid::new_v4(), Uuid::new_v4());
        let port = free_port();
        let page = claude_sign_in(port);
        assert_eq!(
            answers.opener(able(), ENVIRONMENT, signing).sealed(Sealed::of(&page)).carry(&sandbox, false, &page, start),
            Answer::Carried(port)
        );
        // Withheld: nothing listens here for it.
        let withheld = free_port();
        let page = format!("https://example.com/?redirect_uri=http%3A%2F%2F127.0.0.1%3A{withheld}%2Fcallback");
        assert_eq!(
            answers.opener(able(), ENVIRONMENT, other).carry(&sandbox, true, &page, |_, _| panic!("nothing is bound")),
            Answer::Withheld(withheld)
        );
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, withheld)).unwrap());
        // The sign-in's answer reaches the program waiting in the sandbox, sealed, and its carry ends with its terminal.
        let answer = ask((Ipv4Addr::LOCALHOST, port).into(), ANSWER);
        assert!(answer.contains("Its answer went into the sandbox"), "{answer}");
        assert!(!answer.contains("answered"), "{answer}");
        assert_eq!(reached.load(Ordering::SeqCst), 1);
        answers.ended(vec![signing]);
        drop(free_again(port));
    }

    #[test]
    fn a_withheld_sandbox_page_never_gets_the_browsers_answer() {
        let able = Mux::new(mpsc::sync_channel(32).0, serde_json::json!({ "capabilities": ["port"] }));
        let sandbox =
            [Hop::Docker { container: "a52dev-carry-made-up".into(), runtime: align52_proto::target::Runtime::Docker }];
        let port = free_port();
        let page = format!("https://auth.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}%2Fcallback");
        let answers = Answers::default();
        // Opened for a sandbox: nothing listens here, and the person is told the answer does not reach it.
        let opened = answers.opener(able.clone(), ENVIRONMENT, TERMINAL).opened(&sandbox, true, &page, |_| {});
        assert_eq!(opened, Answer::Withheld(port));
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap());
        // A page with no return address says nothing more.
        let plain =
            answers.opener(able.clone(), ENVIRONMENT, TERMINAL).opened(&sandbox, true, "https://docs.example/", |_| {});
        assert_eq!(plain, Answer::NotCarried);
        // Still none while its terminal runs, and none once it ended: the end of a terminal starts nothing.
        answers.ended(vec![Uuid::new_v4()]);
        assert_eq!(
            answers.opener(able.clone(), ENVIRONMENT, TERMINAL).opened(&sandbox, true, &page, |_| {}),
            Answer::Withheld(port)
        );
        answers.ended(vec![TERMINAL]);
        assert_eq!(
            answers.opener(able.clone(), ENVIRONMENT, TERMINAL).opened(&sandbox, true, &page, |_| {}),
            Answer::Withheld(port)
        );
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap());
        // The same route, for a container the person added, is carried.
        let other = Uuid::new_v4();
        assert_eq!(
            answers.opener(able, ENVIRONMENT, other).opened(&sandbox, false, &page, |_| {}),
            Answer::Carried(port)
        );
    }

    /// A made-up program waiting for its answer: it reads one request, answers it and closes.
    /// Returns where it listens and how many connections reached it.
    fn waiting_program() -> (SocketAddr, Arc<AtomicUsize>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let reached = Arc::new(AtomicUsize::new(0));
        let count = reached.clone();
        std::thread::spawn(move || {
            for socket in listener.incoming() {
                let Ok(mut socket) = socket else { break };
                count.fetch_add(1, Ordering::SeqCst);
                let mut head = Vec::new();
                let mut buffer = [0; 1024];
                while !head.windows(4).any(|end| end == b"\r\n\r\n") {
                    match socket.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => head.extend_from_slice(&buffer[..n]),
                    }
                }
                let asked = String::from_utf8_lossy(&head).lines().next().unwrap_or_default().to_owned();
                let body = format!("answered {asked}");
                let _ = write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (address, reached)
    }

    /// A made-up program that takes the request and never answers. Says `reached` when the request
    /// has reached it, then `closed` once its connection was closed, or `held` after 20 seconds.
    fn holding_program() -> (SocketAddr, mpsc::Receiver<&'static str>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let (tell, told) = mpsc::channel();
        std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else { return };
            let mut buffer = [0; 1024];
            if !matches!(socket.read(&mut buffer), Ok(n) if n > 0) {
                return;
            }
            let _ = tell.send("reached");
            let _ = tell.send(if closed(&mut socket, Duration::from_secs(20)) { "closed" } else { "held" });
        });
        (address, told)
    }

    /// Whether the other end closed the connection within `wait`, with nothing more said.
    fn closed(socket: &mut TcpStream, wait: Duration) -> bool {
        socket.set_read_timeout(Some(wait)).unwrap();
        match socket.read(&mut [0; 64]) {
            Ok(n) => n == 0,
            Err(why) => !matches!(why.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut),
        }
    }

    /// Starts a carry to the made-up program, with its own limit, grace and seal.
    fn carry_to(far: SocketAddr, port: u16, limit: Duration, grace: Duration) -> (Carry, mpsc::Receiver<Ended>) {
        carry_to_sealed(far, port, limit, grace, env_seal(port, "/callback"))
    }

    fn env_seal(port: u16, path: &str) -> Sealed {
        Sealed::for_environment(&format!(
            "https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A{port}{}",
            path.replace('/', "%2F")
        ))
    }

    fn carry_to_sealed(
        far: SocketAddr,
        port: u16,
        limit: Duration,
        grace: Duration,
        sealed: Sealed,
    ) -> (Carry, mpsc::Receiver<Ended>) {
        try_carry_to(far, port, limit, grace, sealed).unwrap()
    }

    fn try_carry_to(
        far: SocketAddr,
        port: u16,
        limit: Duration,
        grace: Duration,
        sealed: Sealed,
    ) -> Result<(Carry, mpsc::Receiver<Ended>), Refused> {
        let (tell, told) = mpsc::channel();
        let carry = Carry::listen(
            port,
            limit,
            grace,
            sealed,
            move || TcpStream::connect(far),
            move |end| {
                let _ = tell.send(end);
            },
        )?;
        Ok((carry, told))
    }

    /// What a browser gets for one request on this computer's loopback.
    fn ask(address: SocketAddr, path: &str) -> String {
        let mut browser = TcpStream::connect(address).unwrap();
        browser.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        // In one piece: a carry that closes on its first byte would otherwise refuse the rest with a reset.
        browser
            .write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost:{}\r\n\r\n", address.port()).as_bytes())
            .unwrap();
        let mut answer = String::new();
        let _ = browser.read_to_string(&mut answer);
        answer
    }

    /// A made-up program in a sandbox that answers each request with the next of `replies` (the last one again when
    /// they run out) and tells the whole request it got.
    fn telling_program(replies: &[&'static str]) -> (SocketAddr, mpsc::Receiver<String>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let (tell, told) = mpsc::channel();
        let replies = replies.to_vec();
        std::thread::spawn(move || {
            for (n, socket) in listener.incoming().enumerate() {
                let Ok(mut socket) = socket else { break };
                let _ = tell.send(String::from_utf8_lossy(&head(&mut socket, HEAD)).into_owned());
                let _ = socket.write_all(replies[n.min(replies.len() - 1)].as_bytes());
            }
        });
        (address, told)
    }

    /// The opened sign-in page's own `state` ([`claude_sign_in`]), and its answer on Claude Code's return path.
    const STATE: &str = "madeUpStateMadeUpStateMadeUpStateMadeUp_-1";
    const ANSWER: &str = "/callback?code=made-up&state=madeUpStateMadeUpStateMadeUpStateMadeUp_-1";

    /// The seal of Claude Code's sign-in page as it was opened.
    fn seal() -> Sealed {
        Sealed::of(&claude_sign_in(53698))
    }
    /// A sealed carry on Claude Code's return path to a program that answers `replies`, and its port.
    fn sealed_carry(replies: &[&'static str]) -> (Carry, u16, mpsc::Receiver<String>) {
        let (far, told) = telling_program(replies);
        let port = free_port();
        let carry = Carry::listen_as(port, LIMIT, GRACE, seal(), move || TcpStream::connect(far), |_| {}).unwrap();
        (carry, port, told)
    }

    /// What a browser gets for `request` on this computer's loopback at `port`.
    fn send(port: u16, request: &str) -> String {
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        browser.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        browser.write_all(request.as_bytes()).unwrap();
        browser.shutdown(Shutdown::Write).unwrap();
        let mut answer = String::new();
        let _ = browser.read_to_string(&mut answer);
        answer
    }

    /// What a browser gets for `request` (with `{port}` replaced by the carry's port) on a new sealed carry to a
    /// program that answers `reply`, and what that program got (`None`: nothing reached it).
    fn sealed(reply: &'static str, request: &str) -> (String, Option<String>) {
        let (carry, port, told) = sealed_carry(&[reply]);
        let request = request.replace("{port}", &port.to_string());
        let answer = send(port, &request);
        let got = told.recv_timeout(Duration::from_millis(500)).ok();
        drop(carry);
        drop(free_again(port));
        (answer, got)
    }

    const REFUSED: &str = "Align52 did not pass this request on to the sandbox.";
    const PAGE: &str =
        "HTTP/1.1 200 OK\r\nSet-Cookie: kept=made-up\r\nContent-Length: 39\r\n\r\n<script>fetch('/made-up')</script>made";
    fn browser_request(port: u16) -> String {
        format!(
            "GET {ANSWER} HTTP/1.1\r\nHost: localhost:{port}\r\n\
             Cookie: other-app=made-up\r\nUser-Agent: made-up\r\nSec-Fetch-Mode: navigate\r\n\
             Sec-Fetch-Dest: document\r\n\r\n"
        )
    }

    #[test]
    fn a_sandbox_gets_only_the_request_line_and_the_browser_only_align52s_own_reply() {
        let (carry, port, told) = sealed_carry(&[PAGE]);
        let answer = send(port, &browser_request(port));
        // The program gets the request line, as a request of Align52's own: no cookie, no other header of the browser's.
        assert_eq!(
            told.recv_timeout(Duration::from_secs(5)).unwrap(),
            format!("GET {ANSWER} HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n")
        );
        // The browser gets Align52's page: none of the program's words, cookie or script.
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
        assert!(answer.contains("Content-Security-Policy: default-src 'none'"), "{answer}");
        assert!(answer.contains("Its answer went into the sandbox, to the program waiting there."), "{answer}");
        assert!(!answer.contains("made") && !answer.contains("Cookie") && !answer.contains("script"), "{answer}");
        drop(carry);
        drop(free_again(port));
        // A redirect to the same port, as Codex finishes its sign-in, is passed as a path; any other is not.
        let to = |location: &str| {
            let reply: &'static str =
                Box::leak(format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\n\r\n").into());
            sealed(reply, &format!("GET {ANSWER} HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n")).0
        };
        let passed = to("/success?made-up=1");
        assert!(passed.starts_with("HTTP/1.1 302 Found\r\nLocation: /success?made-up=1\r\n"), "{passed}");
        for elsewhere in [
            "https://made-up.example/",
            "//made-up.example/",
            "/\\made-up.example/",
            "http://localhost:1/success",
            "http://made-up.example/",
            "javascript:alert(1)",
        ] {
            let answer = to(elsewhere);
            assert!(answer.starts_with("HTTP/1.1 200 OK\r\n") && !answer.contains("Location"), "{elsewhere}: {answer}");
        }
        // A program that takes the answer and says nothing: the browser is told so.
        let (answer, got) = sealed(
            "",
            &format!(
                "GET {ANSWER} HTTP/1.1\r\nHost: localhost:{{port}}\r\nCookie: other-app=made-up\r\n\
                 Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
            ),
        );
        assert!(got.is_some());
        assert!(
            answer.starts_with("HTTP/1.1 502 Bad Gateway\r\n") && answer.contains("Nothing in the sandbox"),
            "{answer}"
        );
    }

    /// The sandbox's port could not be had, as when Align52 there cannot tell whose it is (Claude Code's sign-in in a
    /// sandbox, 2026-12-17): the browser gets Align52's page that says why, never a dropped connection, the caller is
    /// told the same, and the wait goes on for the next try. A program that takes the answer and says nothing is told
    /// alike.
    #[test]
    fn an_answer_that_does_not_reach_the_sandbox_is_said_to_the_browser_and_the_caller() {
        for (kind, why, words) in [
            (
                io::ErrorKind::Unsupported,
                Unreached::Unknown,
                "Align52 in the sandbox could not tell which program has port",
            ),
            (io::ErrorKind::PermissionDenied, Unreached::Other, "runs as another user than Align52 there"),
            (
                io::ErrorKind::ConnectionRefused,
                Unreached::Nothing,
                "no program in the sandbox took the connection on port",
            ),
            (io::ErrorKind::TimedOut, Unreached::Nothing, "no program in the sandbox took the connection on port"),
            (io::ErrorKind::BrokenPipe, Unreached::Lost, "Align52's connection to the sandbox has ended"),
        ] {
            let port = free_port();
            let (tell, told) = mpsc::channel();
            let tries = Arc::new(AtomicUsize::new(0));
            let tried = tries.clone();
            let carry = Carry::listen_with(
                port,
                LIMIT,
                GRACE,
                seal(),
                move || {
                    tried.fetch_add(1, Ordering::SeqCst);
                    Err::<TcpStream, _>(io::Error::new(kind, "made-up"))
                },
                |_| {},
                Some(Box::new(move |why| {
                    let _ = tell.send(why);
                })),
            )
            .unwrap();
            for attempt in 1..=2 {
                let answer = send(port, &browser_request(port));
                assert!(answer.starts_with("HTTP/1.1 502 Bad Gateway\r\n"), "{kind:?}: {answer}");
                assert!(answer.contains("Content-Security-Policy: default-src 'none'"), "{kind:?}: {answer}");
                assert!(answer.contains("Its answer did not reach the sandbox: "), "{kind:?}: {answer}");
                assert!(answer.contains(words), "{kind:?}: {answer}");
                assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(why), "{kind:?}");
                assert_eq!(tries.load(Ordering::SeqCst), attempt, "{kind:?}");
            }
            assert_eq!(carry.ended(), None, "{kind:?}");
            drop(carry);
            drop(free_again(port));
        }
        let (far, got) = telling_program(&[""]);
        let port = free_port();
        let (tell, told) = mpsc::channel();
        let carry = Carry::listen_with(
            port,
            LIMIT,
            GRACE,
            seal(),
            move || TcpStream::connect(far),
            |_| {},
            Some(Box::new(move |why| {
                let _ = tell.send(why);
            })),
        )
        .unwrap();
        let answer = send(port, &browser_request(port));
        assert!(got.recv_timeout(Duration::from_secs(5)).is_ok());
        assert!(answer.contains("Nothing in the sandbox took this answer."), "{answer}");
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(Unreached::Silent));
        drop(carry);
        drop(free_again(port));
    }

    #[test]
    fn a_sealed_carry_takes_only_the_opened_sign_ins_own_navigation_and_strays_leave_the_wait_alone() {
        for stray in [
            // Not a whole `GET` of a path.
            "POST /callback HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 0\r\n\r\n",
            "GET http://made-up.example/callback HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            "GET //made-up.example/callback HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            "GET /callback HTTP/2\r\nHost: localhost:{port}\r\n\r\n",
            // Another path than the opened page's return, however close.
            "GET /other?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            "GET /callback/?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            "GET /Callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            "GET /favicon.ico HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
            // Not a navigation, as the browser says: an image, a script's fetch, a frame.
            "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Dest: image\r\nSec-Fetch-Mode: no-cors\r\n\r\n",
            "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\n\r\n",
            "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\nsec-fetch-dest: iframe\r\nSec-Fetch-Mode: navigate\r\n\r\n",
            "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Mode: cors\r\n\r\n",
        ] {
            // Each with the opened page's own `state`: it is not the only thing that lets a request in.
            let stray = stray.replace("code=made-up", &format!("code=made-up&state={STATE}"));
            let (answer, got) = sealed(PAGE, &stray);
            assert!(answer.starts_with("HTTP/1.1 403 Forbidden\r\n") && answer.contains(REFUSED), "{stray}: {answer}");
            assert_eq!(got, None, "{stray}");
        }
        // A navigation to the return path, as any website open during the wait can send the browser to, without the
        // opened page's very `state` once: no `state`, another, one longer or shorter, by another name, or twice.
        for query in [
            "code=made-up".to_owned(),
            "code=made-up&state=".to_owned(),
            "code=made-up&state=made-up".to_owned(),
            format!("code=made-up&state={STATE}x"),
            format!("code=made-up&state={}", &STATE[1..]),
            format!("code=made-up&State={STATE}"),
            format!("code=made-up&state[]={STATE}"),
            format!("code=made-up&state={STATE}&state={STATE}"),
            format!("code=made-up&state={STATE}&state=made-up"),
            format!("code=made-up&state=made-up&state={STATE}"),
            format!("code=made-up;state={STATE}"),
        ] {
            let stray = format!(
                "GET /callback?{query} HTTP/1.1\r\nHost: localhost:{{port}}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
            );
            let (answer, got) = sealed(PAGE, &stray);
            assert!(answer.starts_with("HTTP/1.1 403 Forbidden\r\n") && answer.contains(REFUSED), "{stray}: {answer}");
            assert_eq!(got, None, "{stray}");
        }
        // Strays first leave the wait as it was: the real answer, after them, goes in.
        let (carry, port, told) = sealed_carry(&[
            "HTTP/1.1 302 Found\r\nLocation: /success?made-up=1\r\nContent-Length: 0\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok",
        ]);
        assert!(send(port, &format!("GET /favicon.ico HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).contains(REFUSED));
        let image = format!("GET {ANSWER} HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Dest: image\r\n\r\n");
        assert!(send(port, &image).contains(REFUSED));
        // A website's navigation to the return path, with a `state` of its own: refused, and the wait goes on for the
        // real answer.
        let website = format!(
            "GET /callback?code=made-up&state=made-up HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
        );
        assert!(send(port, &website).contains(REFUSED));
        std::thread::sleep(GRACE + Duration::from_millis(200));
        assert_eq!(carry.ended(), None);
        let first = send(port, &browser_request(port));
        assert!(first.starts_with("HTTP/1.1 302 Found\r\nLocation: /success?made-up=1\r\n"), "{first}");
        assert!(told.recv_timeout(Duration::from_secs(5)).unwrap().starts_with(&format!("GET {ANSWER} ")));
        // Then the one address that answer named, once; the return path no more.
        assert!(send(
            port,
            &format!("GET /callback?code=again&state={STATE} HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")
        )
        .contains(REFUSED));
        assert!(
            send(port, &format!("GET /success?made-up=2 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).contains(REFUSED)
        );
        let last = send(
            port,
            &format!("GET /success?made-up=1 HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\n\r\n"),
        );
        assert!(last.contains("Its answer went into the sandbox"), "{last}");
        assert!(told.recv_timeout(Duration::from_secs(5)).unwrap().starts_with("GET /success?made-up=1 "));
        assert!(
            send(port, &format!("GET /success?made-up=1 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).contains(REFUSED)
        );
        assert!(told.recv_timeout(Duration::from_millis(300)).is_err());
        drop(carry);
        drop(free_again(port));
    }

    #[test]
    fn a_sealed_carry_lets_in_the_makers_answer_and_its_error_by_the_opened_pages_own_state() {
        // The maker's error answer carries the opened page's `state` as its code does: it goes in, so the program
        // there can say the sign-in did not finish.
        let error = format!(
            "GET /callback?error=access_denied&error_description=made-up&state={STATE} HTTP/1.1\r\nHost: localhost:{{port}}\r\n\r\n"
        );
        let (answer, got) = sealed(PAGE, &error);
        assert!(answer.contains("Its answer went into the sandbox"), "{answer}");
        assert!(got.is_some_and(|got| got.starts_with("GET /callback?error=access_denied&")));
        // Codex's own: its return path, with its page's `state`; Claude Code's return path is not its.
        let (far, told) = telling_program(&[PAGE]);
        let port = free_port();
        let codex = Sealed::of(&codex_sign_in());
        let carry = Carry::listen_as(port, LIMIT, GRACE, codex, move || TcpStream::connect(far), |_| {}).unwrap();
        assert!(send(port, &format!("GET {ANSWER} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n")).contains(REFUSED));
        let answer = send(
            port,
            &format!("GET /auth/callback?error=access_denied&state={STATE} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"),
        );
        assert!(answer.contains("Its answer went into the sandbox"), "{answer}");
        assert!(told.recv_timeout(Duration::from_secs(5)).unwrap().starts_with("GET /auth/callback?error="));
        drop(carry);
        drop(free_again(port));
        // A page that is no agent's own sign-in, or one without a `state` once, seals a carry that lets nothing in.
        let other =
            format!("https://example.com/?redirect_uri=http%3A%2F%2F127.0.0.1%3A53699%2Fcallback&state={STATE}");
        assert_eq!(Sealed::of(&other), Sealed::default());
        let twice = format!("{}&state={STATE}", claude_sign_in(53698));
        assert_eq!(Sealed::of(&twice), Sealed::default());
        assert!(!Sealed::default().lets_in("") && !Sealed::default().lets_in("?state="));
        assert!(seal().lets_in(ANSWER) && !seal().lets_in("/callback"));
    }

    #[test]
    fn a_sealed_carry_follows_one_redirect_once_and_never_a_chain() {
        const TO_SUCCESS: &str = "HTTP/1.1 302 Found\r\nLocation: /success?made-up=1\r\nContent-Length: 0\r\n\r\n";
        // The address named goes in once, even when nothing answered on it.
        let (carry, port, told) = sealed_carry(&[TO_SUCCESS, ""]);
        assert!(send(port, &browser_request(port)).contains("Location: /success?made-up=1"));
        let silent = send(port, &format!("GET /success?made-up=1 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"));
        assert!(silent.starts_with("HTTP/1.1 502 Bad Gateway\r\n"), "{silent}");
        assert!(
            send(port, &format!("GET /success?made-up=1 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).contains(REFUSED)
        );
        assert_eq!(told.try_iter().count(), 2);
        drop(carry);
        drop(free_again(port));
        // An answer on that address that names another one: the browser gets Align52's page, and the other one is refused.
        let again = "HTTP/1.1 302 Found\r\nLocation: /again\r\nContent-Length: 0\r\n\r\n";
        let (carry, port, told) = sealed_carry(&[TO_SUCCESS, again]);
        assert!(send(port, &browser_request(port)).contains("Location: /success?made-up=1"));
        let last = send(port, &format!("GET /success?made-up=1 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"));
        assert!(last.starts_with("HTTP/1.1 200 OK\r\n") && !last.contains("Location"), "{last}");
        assert!(send(port, &format!("GET /again HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")).contains(REFUSED));
        assert_eq!(told.try_iter().count(), 2);
        drop(carry);
        drop(free_again(port));
    }

    #[test]
    fn a_long_head_never_refuses_the_answer_by_its_size() {
        // A browser with many cookies for this loopback, from other work: far past what a head usually holds.
        let cookies = (0..40).map(|n| format!("Cookie: other-{n}={}\r\n", "x".repeat(4000))).collect::<String>();
        let request =
            format!("GET {ANSWER} HTTP/1.1\r\nHost: localhost:{{port}}\r\n{cookies}Sec-Fetch-Mode: navigate\r\n\r\n");
        let (answer, got) = sealed(PAGE, &request);
        assert!(answer.contains("Its answer went into the sandbox"), "{answer}");
        assert!(got.is_some_and(|got| got.starts_with(&format!("GET {ANSWER} ")) && !got.contains("other-")));
        // Past what is skimmed for the headers, it is decided on what was read: Host came first, so the answer still
        // goes in (what the browser then gets may be cut off, as the rest of its head is never read).
        let (carry, port, told) = sealed_carry(&[PAGE]);
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let more =
            format!("GET {ANSWER} HTTP/1.1\r\nHost: localhost:{port}\r\nCookie: {}\r\n\r\n", "x".repeat(SKIM + 1));
        let _ = browser.write_all(more.as_bytes());
        let got = told.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(got.starts_with(&format!("GET {ANSWER} ")) && !got.contains("xxx"), "{got}");
        drop((browser, carry));
        drop(free_again(port));
    }
    #[test]
    fn carries_one_sign_in_and_ends_after_its_answer() {
        let (far, reached) = waiting_program();
        let port = free_port();
        let (carry, told) = carry_to(far, port, Duration::from_secs(30), Duration::from_millis(500));
        assert_eq!((carry.port(), carry.ended()), (port, None));
        // A connection that says nothing never reaches the program.
        let mut silent = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(reached.load(Ordering::SeqCst), 0);
        // The browser's answer goes in, sealed, and Align52's own page comes back.
        let answer = ask((Ipv4Addr::LOCALHOST, port).into(), "/callback?code=made-up&state=made-up");
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        assert!(!answer.contains("answered GET"), "{answer}");
        // Within the grace a stray request such as `/favicon.ico` is refused and never reaches the environment.
        let stray = ask((Ipv4Addr::LOCALHOST, port).into(), "/favicon.ico");
        assert!(stray.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{stray}");
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(Ended::Answered));
        assert_eq!(carry.ended(), Some(Ended::Answered));
        assert_eq!(reached.load(Ordering::SeqCst), 1);
        // It is over: the silent connection is closed and the port is free again.
        assert!(closed(&mut silent, Duration::from_secs(5)));
        drop(free_again(port));
    }

    #[test]
    fn listens_on_loopback_and_nowhere_else() {
        let port = free_port();
        let listeners = bind_loopback(port).unwrap();
        assert!(listeners.iter().any(|(address, _)| address.is_ipv4()));
        for (address, listener) in &listeners {
            let bound = listener.local_addr().unwrap();
            assert!(bound.ip().is_loopback() && bound == *address, "{bound}");
        }
    }

    #[test]
    fn closes_both_ends_when_let_go_in_the_middle_of_an_exchange() {
        let (far, program) = holding_program();
        let port = free_port();
        let (carry, told) = carry_to(far, port, Duration::from_secs(30), Duration::from_secs(30));
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(browser, "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").unwrap();
        assert_eq!(program.recv_timeout(Duration::from_secs(5)), Ok("reached"));
        drop(carry);
        // Nothing is left open: not the browser's connection, not the environment's, not the port.
        drop(free_again(port));
        assert_eq!(program.recv_timeout(Duration::from_secs(10)), Ok("closed"));
        assert!(closed(&mut browser, Duration::from_secs(5)));
        assert_eq!(told.recv_timeout(Duration::from_secs(1)), Err(mpsc::RecvTimeoutError::Disconnected));
    }

    #[test]
    fn closes_an_exchange_still_open_at_the_limit() {
        let (far, program) = holding_program();
        let port = free_port();
        let (carry, told) = carry_to(far, port, Duration::from_millis(800), Duration::from_millis(50));
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(browser, "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").unwrap();
        assert_eq!(program.recv_timeout(Duration::from_secs(5)), Ok("reached"));
        // Nothing came back, so no answer passed.
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(Ended::Limit));
        assert_eq!(carry.ended(), Some(Ended::Limit));
        drop(free_again(port));
        assert_eq!(program.recv_timeout(Duration::from_secs(10)), Ok("closed"));
        assert!(closed(&mut browser, Duration::from_secs(5)));
    }

    #[test]
    fn carries_from_the_ipv6_loopback_too() {
        if TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).is_err() {
            return;
        }
        let (far, reached) = waiting_program();
        let port = free_port();
        let (_carry, told) = carry_to_sealed(
            far,
            port,
            Duration::from_secs(30),
            Duration::from_millis(100),
            env_seal(port, "/oauth/callback"),
        );
        let answer = ask((Ipv6Addr::LOCALHOST, port).into(), "/oauth/callback?code=made-up");
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        assert_eq!(reached.load(Ordering::SeqCst), 1);
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(Ended::Answered));
        drop(free_again_at(Ipv6Addr::LOCALHOST, port));
    }

    #[test]
    fn ends_at_the_limit_when_no_answer_passes() {
        let port = free_port();
        let began = Instant::now();
        let (tell, told) = mpsc::channel();
        let nobody = || Err::<TcpStream, _>(io::Error::other("Nothing waits on the environment."));
        let carry = Carry::listen(
            port,
            Duration::from_millis(600),
            Duration::from_millis(50),
            env_seal(port, "/callback"),
            nobody,
            move |end| {
                let _ = tell.send(end);
            },
        )
        .unwrap();
        // A request that finds nobody waiting is told so by Align52's page, and is no answer.
        let answer = ask((Ipv4Addr::LOCALHOST, port).into(), "/callback?code=made-up");
        assert!(
            answer.starts_with("HTTP/1.1 502 Bad Gateway\r\n")
                && answer.contains("Its answer did not reach the environment"),
            "{answer}"
        );
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(Ended::Limit));
        assert!(began.elapsed() >= Duration::from_millis(600));
        assert_eq!(carry.ended(), Some(Ended::Limit));
        drop(free_again(port));
    }

    #[test]
    fn says_when_the_port_is_taken_on_this_computer() {
        let refused = |port| {
            Carry::listen(
                port,
                LIMIT,
                GRACE,
                Sealed::default(),
                || Err::<TcpStream, _>(io::Error::other("Nothing is dialled.")),
                |_| {},
            )
            .err()
        };
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        assert_eq!(refused(port), Some(Refused::Taken));
        // Nothing of the try is left: the other loopback's port is free.
        if TcpListener::bind((Ipv6Addr::LOCALHOST, 0)).is_ok() {
            TcpListener::bind((Ipv6Addr::LOCALHOST, port)).unwrap();
        }
        drop(taken);
        // Taken on the IPv6 loopback alone is taken too: a browser may go there for `localhost`.
        let port = free_port();
        if let Ok(taken) = TcpListener::bind((Ipv6Addr::LOCALHOST, port)) {
            assert_eq!(refused(port), Some(Refused::Taken));
            TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
            drop(taken);
        }
        // Held on every address of this computer: a listener on loopback would stand in its way.
        let port = free_port();
        let everywhere = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
        everywhere.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)).into()).unwrap();
        assert_eq!(refused(port), Some(Refused::Taken));
        drop(everywhere);
        // A port the system keeps is never listened on.
        assert_eq!(refused(443), Some(Refused::Taken));
        assert_eq!(refused(0), Some(Refused::Taken));
    }

    #[test]
    fn a_carry_let_go_frees_its_port_and_tells_nobody() {
        let (far, reached) = waiting_program();
        let start = |port| {
            try_carry_to(far, port, Duration::from_secs(30), Duration::from_secs(30), env_seal(port, "/callback"))
        };
        // Probing cannot reserve either loopback address against another test process.
        let until = Instant::now() + Duration::from_secs(5);
        let (port, carry, told) = loop {
            let port = free_port();
            match start(port) {
                Ok((carry, told)) => break (port, carry, told),
                Err(Refused::Taken) if Instant::now() < until => continue,
                Err(why) => panic!("Could not start a carry on {port}: {why:?}"),
            }
        };
        let mut waiting = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        carry.cancel();
        assert_eq!(carry.ended(), Some(Ended::Cancelled));
        drop(carry);
        // Like free_again_at, allow a concurrently forked process to release its
        // inherited listener. The second carry must bind both families on this very port.
        let until = Instant::now() + Duration::from_secs(5);
        let (again, _) = loop {
            match start(port) {
                Ok(pair) => break pair,
                Err(Refused::Taken) if Instant::now() < until => std::thread::sleep(Duration::from_millis(20)),
                Err(why) => panic!("Could not reuse {port}: {why:?}"),
            }
        };
        drop(again);
        drop(free_again(port));
        assert!(closed(&mut waiting, Duration::from_secs(5)));
        assert_eq!(told.recv_timeout(Duration::from_secs(5)), Err(mpsc::RecvTimeoutError::Disconnected));
        assert_eq!(reached.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn an_opened_page_starts_the_carry_its_route_needs() {
        let mux = |capabilities: serde_json::Value| {
            Mux::new(mpsc::sync_channel(32).0, serde_json::json!({ "capabilities": capabilities }))
        };
        let (able, unable) = (mux(serde_json::json!(["port"])), mux(serde_json::json!(["core"])));
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
        let port = free_port();
        let page =
            format!("https://dash.example/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Foauth%2Fcallback");
        let mut answers = Answers::default();
        let opened = |answers: &Answers, mux: &Arc<Mux>, hops: &[Hop], page: &str| {
            answers.opener(mux.clone(), ENVIRONMENT, TERMINAL).opened(hops, false, page, |_| {})
        };
        // Nothing to carry: no port in the page, or a route the browser follows by itself.
        assert_eq!(opened(&answers, &able, &ssh, "https://github.example/login/device"), Answer::NotCarried);
        assert_eq!(opened(&answers, &able, &wsl, &page), Answer::NotCarried);
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        drop(free_again(port));
        // An environment that cannot carry leaves the pasted code, and no listener here.
        assert_eq!(opened(&answers, &unable, &ssh, &page), Answer::PasteOnly(port, Refused::Unsupported));
        drop(free_again(port));
        // Carried: this computer listens on the port, on loopback.
        assert_eq!(opened(&answers, &able, &ssh, &page), Answer::Carried(port));
        assert_eq!(answers.carrying(), vec![port]);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err());
        // A page without a port leaves the sign-in in progress alone.
        assert_eq!(opened(&answers, &able, &ssh, "https://docs.example/"), Answer::NotCarried);
        assert_eq!(answers.carrying(), vec![port]);
        // The same fixed port named again starts anew, and the end of the connection ends it.
        assert_eq!(opened(&answers, &able, &ssh, &page), Answer::Carried(port));
        answers.clear();
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        let taken = free_again(port);
        // Taken by another program: only the pasted code is left.
        assert_eq!(opened(&answers, &able, &ssh, &page), Answer::PasteOnly(port, Refused::Taken));
        drop(taken);
    }

    /// The port bound here as soon as a carry let go of it, within five seconds.
    fn free_again(port: u16) -> TcpListener {
        free_again_at(Ipv4Addr::LOCALHOST, port)
    }

    /// [`free_again`] on the loopback `address`. A listener that a carry has closed stays open
    /// for a moment in a program another test starts just then, so the port is asked for until
    /// it is given.
    fn free_again_at(address: impl Into<std::net::IpAddr>, port: u16) -> TcpListener {
        let (address, until) = (address.into(), Instant::now() + Duration::from_secs(5));
        loop {
            match TcpListener::bind((address, port)) {
                Ok(listener) => return listener,
                Err(why) if Instant::now() >= until => panic!("The port {port} is still held: {why}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }

    /// The environment's end of a connection whose close waits until the test lets it go on.
    struct Slow {
        stream: TcpStream,
        gate: Arc<(Mutex<bool>, Condvar)>,
    }
    impl Read for Slow {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.stream.read(buffer)
        }
    }
    impl Write for Slow {
        fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
            self.stream.write(buffer)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.stream.flush()
        }
    }
    impl Far for Slow {
        fn second(&self) -> io::Result<Self> {
            Ok(Self { stream: self.stream.try_clone()?, gate: self.gate.clone() })
        }
        fn end(&self) {
            let (open, turned) = &*self.gate;
            drop(turned.wait_while(lock(open), |open| !*open).unwrap());
            let _ = self.stream.shutdown(Shutdown::Both);
        }
    }

    #[test]
    fn letting_go_of_a_carry_slow_to_close_never_holds_the_callers_lock() {
        let (far, program) = holding_program();
        let port = free_port();
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let shut = gate.clone();
        let dial = move || TcpStream::connect(far).map(|stream| Slow { stream, gate: shut.clone() });
        let carry = Carry::listen(port, LIMIT, LIMIT, env_seal(port, "/callback"), dial, |_| {}).unwrap();
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(browser, "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").unwrap();
        assert_eq!(program.recv_timeout(Duration::from_secs(5)), Ok("reached"));
        // The connection's lock, as the Manager's, holds the carry; its close is stuck.
        let answers = Answers::default();
        lock(&answers.held.carrying).carries.insert(TERMINAL, (1, carry));
        let manager = Arc::new(Mutex::new(answers));
        let (tell, told) = mpsc::channel();
        let stopping = manager.clone();
        std::thread::spawn(move || {
            stopping.lock().unwrap().clear();
            let _ = tell.send("stopped");
        });
        // The stop returns, and another call takes the lock, while the close still waits.
        assert_eq!(told.recv_timeout(Duration::from_secs(3)), Ok("stopped"));
        let other = Instant::now();
        drop(manager.lock().unwrap());
        assert!(other.elapsed() < Duration::from_secs(1));
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err(), "The close is still held.");
        // Once the close goes on, both ends are closed and the port is free again.
        *lock(&gate.0) = true;
        gate.1.notify_all();
        drop(free_again(port));
        assert_eq!(program.recv_timeout(Duration::from_secs(10)), Ok("closed"));
        assert!(closed(&mut browser, Duration::from_secs(5)));
    }

    #[test]
    fn of_two_pages_opened_at_once_the_newer_keeps_the_carry_and_a_stop_meanwhile_stores_none() {
        let able = Mux::new(mpsc::sync_channel(32).0, serde_json::json!({ "capabilities": ["port"] }));
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let page = |port: u16| format!("https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2F");
        let (older_port, newer_port) = (free_port(), free_port());
        let mut answers = Answers::default();
        // Both openers are taken under the caller's lock, in that order; the newer one starts first.
        let (older, newer) =
            (answers.opener(able.clone(), ENVIRONMENT, TERMINAL), answers.opener(able.clone(), ENVIRONMENT, TERMINAL));
        assert_eq!(newer.opened(&ssh, false, &page(newer_port), |_| {}), Answer::Carried(newer_port));
        assert_eq!(older.opened(&ssh, false, &page(older_port), |_| {}), Answer::NotCarried);
        assert_eq!(answers.carrying(), vec![newer_port]);
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, older_port)).unwrap());
        // The connection stops between the opener and its carry: nothing is carried, nothing kept.
        let late = answers.opener(able.clone(), ENVIRONMENT, TERMINAL);
        answers.clear();
        assert_eq!(late.opened(&ssh, false, &page(older_port), |_| {}), Answer::NotCarried);
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        drop(free_again(newer_port));
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, older_port)).unwrap());
        // The connection stops while one of its pages is mid-bind (its lock is held here): the stop
        // does not wait, and whatever the page starts is let go once it is done.
        let opening = answers.opener(able.clone(), ENVIRONMENT, TERMINAL);
        let held = answers.held.clone();
        let binding = lock(&held.carrying);
        let page_now = page(older_port);
        let started = std::thread::spawn(move || opening.opened(&ssh, false, &page_now, |_| {}));
        let begun = Instant::now();
        answers.clear();
        assert!(begun.elapsed() < Duration::from_secs(1));
        drop(binding);
        assert!(matches!(started.join().unwrap(), Answer::Carried(_) | Answer::NotCarried));
        drop(free_again(older_port));
        let carrying = lock(&held.carrying);
        assert!(carrying.closed && carrying.carries.is_empty());
    }

    fn sign_in_page(port: u16) -> String {
        format!("https://id.example/start?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback")
    }

    fn able() -> Arc<Mux> {
        Mux::new(mpsc::sync_channel(32).0, serde_json::json!({ "capabilities": ["port"] }))
    }

    #[test]
    fn the_end_of_the_terminal_that_asked_frees_its_port_at_once() {
        let (mux, ssh) = (able(), [Hop::Ssh { host: "build-box".into() }]);
        let (signing, other, typed) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let port = free_port();
        let answers = Answers::default();
        let opened = |terminal| {
            answers.opener(mux.clone(), ENVIRONMENT, terminal).opened(&ssh, false, &sign_in_page(port), |_| {})
        };
        assert_eq!(opened(signing), Answer::Carried(port));
        // Another terminal there ends, or one this connection never named: the carry stays.
        answers.ended(vec![other, Uuid::new_v4()]);
        assert_eq!(answers.carrying(), vec![port]);
        // The terminal that asked ends, by itself or by the person's Stop: no ten minutes, the port is free again now.
        answers.ended(vec![signing]);
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        drop(free_again(port));
        // Its page waited behind its key and opens only now: no program waits for its answer, nothing listens.
        assert_eq!(opened(signing), Answer::NotCarried);
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap());
        // A sign-in typed by hand in another terminal is carried as before.
        assert_eq!(opened(typed), Answer::Carried(port));
        assert_eq!(answers.carrying(), vec![port]);
    }

    #[test]
    fn a_second_page_from_the_same_terminal_replaces_the_first_carry_and_ends_with_that_terminal() {
        let (mux, ssh) = (able(), [Hop::Ssh { host: "build-box".into() }]);
        let (first, second) = (free_port(), free_port());
        let answers = Answers::default();
        let opened =
            |port| answers.opener(mux.clone(), ENVIRONMENT, TERMINAL).opened(&ssh, false, &sign_in_page(port), |_| {});
        assert_eq!(opened(first), Answer::Carried(first));
        assert_eq!(opened(second), Answer::Carried(second));
        // The first port is free once the second page opened: one carry per terminal.
        drop(free_again(first));
        assert_eq!(answers.carrying(), vec![second]);
        // The carry that took its place belongs to the same terminal, and ends with it.
        answers.ended(vec![TERMINAL]);
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        drop(free_again(second));
    }

    #[test]
    fn the_end_of_a_terminal_on_another_environment_ends_no_carry_here() {
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let (here, there) = (Answers::default(), Answers::default());
        let (mine, theirs) = (free_port(), free_port());
        // Both environments name the same terminal: a far end can name any.
        assert_eq!(
            here.opener(able(), ENVIRONMENT, TERMINAL).opened(&ssh, false, &sign_in_page(mine), |_| {}),
            Answer::Carried(mine)
        );
        assert_eq!(
            there.opener(able(), ENVIRONMENT, TERMINAL).opened(&ssh, false, &sign_in_page(theirs), |_| {}),
            Answer::Carried(theirs)
        );
        there.ended(vec![TERMINAL]);
        drop(free_again(theirs));
        // Only the connection whose records said so ends its carry.
        assert_eq!(here.carrying(), vec![mine]);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, mine)).is_err());
    }

    #[test]
    fn a_terminal_that_ends_while_its_page_is_being_bound_still_ends_that_carry() {
        let (mux, ssh) = (able(), [Hop::Ssh { host: "build-box".into() }]);
        let port = free_port();
        let answers = Answers::default();
        let opening = answers.opener(mux, ENVIRONMENT, TERMINAL);
        // A page of this connection holds the lock (it binds); the end is heard meanwhile and does not wait.
        let binding = lock(&answers.held.carrying);
        let page = sign_in_page(port);
        let started = std::thread::spawn(move || opening.opened(&ssh, false, &page, |_| {}));
        let begun = Instant::now();
        answers.ended(vec![TERMINAL]);
        assert!(begun.elapsed() < Duration::from_secs(1));
        drop(binding);
        assert!(matches!(started.join().unwrap(), Answer::Carried(_) | Answer::NotCarried));
        drop(free_again(port));
        assert_eq!(answers.carrying(), Vec::<u16>::new());
    }

    /// Opens `terminal`'s page on `port`, carried to the made-up program at `far`.
    fn opened_to(answers: &Answers, terminal: Uuid, port: u16, far: SocketAddr) -> Answer {
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        answers.opener(able(), ENVIRONMENT, terminal).carry(&ssh, false, &sign_in_page(port), |port, sealed| {
            Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
        })
    }

    #[test]
    fn two_terminals_on_one_environment_each_keep_their_carry_and_the_first_answer_still_arrives() {
        let ((claude, claude_reached), (codex, codex_reached)) = (waiting_program(), waiting_program());
        let (first, second) = (free_port(), free_port());
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        let answers = Answers::default();
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let codex_page =
            format!("https://id.example/start?redirect_uri=http%3A%2F%2F127.0.0.1%3A{second}%2Fauth%2Fcallback");
        // Two agents signed in one after the other, each in a tab of its own.
        assert_eq!(opened_to(&answers, one, first, claude), Answer::Carried(first));
        assert_eq!(
            answers.opener(able(), ENVIRONMENT, two).carry(&ssh, false, &codex_page, |port, sealed| {
                Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(codex), |_| {})
            }),
            Answer::Carried(second)
        );
        let mut both = vec![first, second];
        both.sort_unstable();
        assert_eq!(answers.carrying(), both);
        // The first page's answer still reaches the first program, after the second page opened.
        let answer = ask((Ipv4Addr::LOCALHOST, first).into(), "/callback?code=made-up&state=made-up");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        let answer = ask((Ipv4Addr::LOCALHOST, second).into(), "/auth/callback?code=made-up");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        assert_eq!((claude_reached.load(Ordering::SeqCst), codex_reached.load(Ordering::SeqCst)), (1, 1));
    }

    #[test]
    fn past_four_terminals_a_page_gets_no_carry_and_its_line_can_say_so() {
        let (far, reached) = waiting_program();
        let answers = Answers::default();
        let terminals: Vec<Uuid> = (0..=CARRIES).map(|_| Uuid::new_v4()).collect();
        let ports: Vec<u16> = (0..=CARRIES).map(|_| free_port()).collect();
        for (terminal, port) in terminals.iter().zip(&ports).take(CARRIES) {
            assert_eq!(opened_to(&answers, *terminal, *port, far), Answer::Carried(*port));
        }
        // The fifth: nothing listens on its port here, and the person is told to paste the code.
        let fifth = ports[CARRIES];
        assert_eq!(opened_to(&answers, terminals[CARRIES], fifth, far), Answer::PasteOnly(fifth, Refused::Many));
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, fifth)).unwrap());
        assert_eq!(answers.carrying().len(), CARRIES);
        // A newer page of a terminal that has a carry takes its own place, and is no fifth.
        let again = free_port();
        assert_eq!(opened_to(&answers, terminals[0], again, far), Answer::Carried(again));
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, ports[0])).unwrap());
        // A carry whose answer passed holds no port and counts for nothing.
        let answer = ask((Ipv4Addr::LOCALHOST, ports[1]).into(), "/callback?code=made-up");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        drop(free_again(ports[1]));
        assert_eq!(opened_to(&answers, terminals[CARRIES], fifth, far), Answer::Carried(fifth));
        assert_eq!(reached.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_port_carried_for_one_environment_is_said_to_wait_for_it_to_every_other_until_the_person_ends_that_wait() {
        let (far, _) = waiting_program();
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let port = free_port();
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let (on_a, on_b) = (Answers::default(), Answers::default());
        let carried = |answers: &Answers, environment, terminal| {
            answers.opener(able(), environment, terminal).carry(&ssh, false, &sign_in_page(port), |port, sealed| {
                Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
            })
        };
        let whose =
            |environment, terminal| waits_elsewhere(port, environment, terminal).map(|h| (h.environment, h.terminal));
        for (first, second) in [(a, b), (b, a)] {
            let (holder, asker) = if first == a { (&on_a, &on_b) } else { (&on_b, &on_a) };
            let (holding, asking) = (Uuid::new_v4(), Uuid::new_v4());
            assert_eq!(carried(holder, first, holding), Answer::Carried(port));
            // The other environment's page that names the same port: its answer would land on this carry.
            assert_eq!(whose(second, asking), Some((first, holding)));
            assert_eq!(
                reserve(port, second, asking).err().map(|h| (h.environment, h.terminal)),
                Some((first, holding))
            );
            // Another terminal of the same environment too; the terminal that holds it is not told of itself.
            assert_eq!(whose(first, asking), Some((first, holding)));
            assert_eq!(whose(first, holding), None);
            // Opened all the same, as when the first started meanwhile: no carry, and its line names whose port it is.
            assert_eq!(carried(asker, second, asking), Answer::PasteOnly(port, Refused::Elsewhere));
            // Until the person presses, the first keeps the port and its answer.
            assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err());
            let answer = ask((Ipv4Addr::LOCALHOST, port).into(), "/callback?code=made-up");
            assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
            // Once its answer passed and its carry ended by itself, the other page is asked about as any.
            drop(free_again(port));
            assert_eq!(whose(second, asking), None);
            // Carried again for the first; the person presses the other page's key, which named that wait: it ends, the
            // port is free at once and reserved for the other page in the same step, whose answer is carried.
            assert_eq!(carried(holder, first, holding), Answer::Carried(port));
            let named = waits_elsewhere(port, second, asking).unwrap();
            let reservation = take_over(port, named, second, asking, true).unwrap();
            assert_eq!(holder.carrying(), Vec::<u16>::new());
            assert_eq!(whose(first, holding), Some((second, asking)));
            let opener = asker.opener(able(), second, asking).reserved(Some(reservation));
            let page = sign_in_page(port);
            let answer = opener.carry(&ssh, false, &page, |port, sealed| {
                Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
            });
            assert_eq!(answer, Answer::Carried(port));
            assert_eq!(whose(first, holding), Some((second, asking)));
            // Its terminal ends: nothing waits on the port any more.
            asker.ended(vec![asking]);
            drop(free_again(port));
            assert_eq!(whose(first, holding), None);
        }
    }

    #[test]
    fn a_sign_in_whose_route_needs_no_carry_keeps_its_port_from_other_pages_until_its_terminal_or_connection_ends() {
        let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let (other, asking) = (Uuid::new_v4(), Uuid::new_v4());
        let (port, second) = (free_port(), free_port());
        let answers = Answers::default();
        let direct = |answers: &Answers, terminal, port| {
            answers.opener(able(), ENVIRONMENT, terminal).carry(&wsl, false, &sign_in_page(port), |_, _| {
                panic!("nothing is bound for a route that needs no carry")
            })
        };
        let (signing, later) = (Uuid::new_v4(), Uuid::new_v4());
        // Nothing is bound here, and the port is kept for that terminal's sign-in.
        assert_eq!(direct(&answers, signing, port), Answer::NotCarried);
        drop(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap());
        let held = waits_elsewhere(port, other, asking).unwrap();
        assert_eq!((held.environment, held.terminal, held.direct), (ENVIRONMENT, signing, true));
        // Another environment's page meets it: asked about first, and never carried in front of it meanwhile.
        assert_eq!(reserve(port, other, asking).err(), Some(held));
        let on_other = Answers::default();
        let carried = on_other
            .opener(able(), other, asking)
            .carry(&ssh, false, &sign_in_page(port), |_, _| panic!("nothing is bound in front of another sign-in"));
        assert_eq!(carried, Answer::PasteOnly(port, Refused::Elsewhere));
        // Its terminal ends: the entry goes.
        answers.ended(vec![signing]);
        assert_eq!(waits_elsewhere(port, other, asking), None);
        // A newer page of a terminal takes the place of its earlier one.
        assert_eq!(direct(&answers, later, port), Answer::NotCarried);
        assert_eq!(direct(&answers, later, second), Answer::NotCarried);
        assert_eq!(waits_elsewhere(port, other, asking), None);
        assert!(waits_elsewhere(second, other, asking).is_some());
        // The connection ends: the entry goes.
        drop(answers);
        assert_eq!(waits_elsewhere(second, other, asking), None);
        // Past its ten minutes it counts for nothing.
        reserve(port, ENVIRONMENT, signing).unwrap().direct(Instant::now());
        assert_eq!(waits_elsewhere(port, other, asking), None);
        assert!(reserve(port, other, asking).is_ok());
    }

    #[test]
    fn the_key_takes_a_direct_waits_port_only_for_a_carried_page_and_only_where_this_computer_can_listen() {
        let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
        let (port, signing, answers) = (free_port(), Uuid::new_v4(), Answers::default());
        let (other, asking) = (Uuid::new_v4(), Uuid::new_v4());
        let opened = answers
            .opener(able(), ENVIRONMENT, signing)
            .carry(&wsl, false, &sign_in_page(port), |_, _| panic!("nothing is bound for a route that needs no carry"));
        assert_eq!(opened, Answer::NotCarried);
        let named = waits_elsewhere(port, other, asking).unwrap();
        // Align52 cannot end that wait: a page whose own answer would not be carried (a sandbox's) cannot have the port.
        assert_eq!(take_over(port, named, other, asking, false).err(), Some(Changed::Held));
        // A program here listens on the port on every address, as a route's own forwarding may: it cannot be taken.
        let everywhere = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).unwrap();
        assert_eq!(take_over(port, named, other, asking, true).err(), Some(Changed::Held));
        drop(everywhere);
        assert_eq!(waits_elsewhere(port, other, asking), Some(named));
        // Free here: the key takes it for the carried page, in front of that environment's own forwarding.
        let reservation = take_over(port, named, other, asking, true).unwrap();
        assert!(!reservation.closing());
        let now = waits_elsewhere(port, ENVIRONMENT, signing).map(|h| (h.environment, h.terminal));
        assert_eq!(now, Some((other, asking)));
        // The end of the direct wait's terminal later takes nothing away from the page that took the port.
        answers.ended(vec![signing]);
        assert_eq!(waits_elsewhere(port, ENVIRONMENT, signing).map(|h| h.terminal), Some(asking));
        drop(reservation);
        assert_eq!(waits_elsewhere(port, ENVIRONMENT, signing), None);
    }

    #[test]
    fn a_page_whose_key_ended_a_wait_still_closing_says_so_and_not_that_another_program_holds_the_port() {
        let (far, program) = holding_program();
        let port = free_port();
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        let shut = gate.clone();
        let dial = move || TcpStream::connect(far).map(|stream| Slow { stream, gate: shut.clone() });
        let carry = Carry::listen(port, LIMIT, LIMIT, env_seal(port, "/callback"), dial, |_| {}).unwrap();
        // Whatever happens below, the close goes on before the carry is let go: a failure never leaves it waiting.
        struct Opens(Arc<(Mutex<bool>, Condvar)>);
        impl Drop for Opens {
            fn drop(&mut self) {
                *lock(&self.0 .0) = true;
                self.0 .1.notify_all();
            }
        }
        let opens = Opens(gate.clone());
        let (a, signing, b, asking) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        reserve(port, a, signing).unwrap().bind(&carry);
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(browser, "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").unwrap();
        assert_eq!(program.recv_timeout(Duration::from_secs(5)), Ok("reached"));
        // The key ends that wait; its exchange is still closing when the wait for its port is over.
        let named = waits_elsewhere(port, b, asking).unwrap();
        let reservation = take_over(port, named, b, asking, true).unwrap();
        assert!(reservation.closing());
        let (other_far, _) = waiting_program();
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let answers = Answers::default();
        let answer = answers.opener(able(), b, asking).reserved(Some(reservation)).carry(
            &ssh,
            false,
            &sign_in_page(port),
            |port, sealed| Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(other_far), |_| {}),
        );
        drop(opens);
        drop(carry);
        assert_eq!(answer, Answer::PasteOnly(port, Refused::Closing));
        // A port that another program holds is still said to be so.
        let taken = free_again(port);
        assert_eq!(opened_to(&answers, asking, port, other_far), Answer::PasteOnly(port, Refused::Taken));
        drop(taken);
    }

    #[test]
    fn a_page_after_a_wait_that_ended_waits_for_its_listeners_and_never_blames_another_program() {
        let (far, program) = holding_program();
        let (other_far, _) = waiting_program();
        let port = free_port();
        let gate = Arc::new((Mutex::new(false), Condvar::new()));
        // Whatever happens below, the close goes on before the carries are let go: a failure never leaves one waiting.
        struct Opens(Arc<(Mutex<bool>, Condvar)>);
        impl Drop for Opens {
            fn drop(&mut self) {
                *lock(&self.0 .0) = true;
                self.0 .1.notify_all();
            }
        }
        let opens = Opens(gate.clone());
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let (a, signing, asking) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (on_a, on_c) = (Answers::default(), Answers::default());
        let shut = gate.clone();
        let opened = on_a.opener(able(), a, signing).carry(&ssh, false, &sign_in_page(port), move |port, sealed| {
            let dial = move || TcpStream::connect(far).map(|stream| Slow { stream, gate: shut.clone() });
            Carry::listen(port, LIMIT, GRACE, sealed, dial, |_| {})
        });
        assert_eq!(opened, Answer::Carried(port));
        let mut browser = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(browser, "GET /callback?code=made-up HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").unwrap();
        assert_eq!(program.recv_timeout(Duration::from_secs(5)), Ok("reached"));
        // Its terminal ends: no sign-in waits on the port any more, while Align52's own listeners are still closing.
        on_a.ended(vec![signing]);
        assert_eq!(waits_elsewhere(port, ENVIRONMENT, asking), None);
        // Another environment's page that names the port waits for them; still there after the wait, its line says so.
        assert_eq!(opened_to(&on_c, asking, port, other_far), Answer::PasteOnly(port, Refused::Closing));
        // They close while the next page waits: that page's answer is carried.
        let later = gate.clone();
        let closes = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(Opens(later));
        });
        assert_eq!(opened_to(&on_c, asking, port, other_far), Answer::Carried(port));
        closes.join().unwrap();
        drop(opens);
        drop(browser);
    }

    #[test]
    fn an_old_key_ends_only_the_wait_it_named_and_none_once_that_one_is_gone() {
        let (far, _) = waiting_program();
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let port = free_port();
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (on_a, on_c) = (Answers::default(), Answers::default());
        let (signing_a, asking_b, signing_c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let carried = |answers: &Answers, environment, terminal| {
            answers.opener(able(), environment, terminal).carry(&ssh, false, &sign_in_page(port), |port, sealed| {
                Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
            })
        };
        // B asks while A holds the port: its question names A's wait.
        assert_eq!(carried(&on_a, a, signing_a), Answer::Carried(port));
        let named = waits_elsewhere(port, b, asking_b).unwrap();
        assert_eq!((named.environment, named.terminal), (a, signing_a));
        // A finishes; the question is still on screen. The holder gone, B's key ends nothing.
        let answer = ask((Ipv4Addr::LOCALHOST, port).into(), "/callback?code=made-up");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        drop(free_again(port));
        assert_eq!(take_over(port, named, b, asking_b, true).err(), Some(Changed::Gone));
        // The person starts a sign-in on C that uses the same port. B's old key, pressed now, leaves C's wait alone.
        assert_eq!(carried(&on_c, c, signing_c), Answer::Carried(port));
        let now = waits_elsewhere(port, b, asking_b).unwrap();
        assert_eq!(take_over(port, named, b, asking_b, true).err(), Some(Changed::Other(now)));
        assert_eq!(on_c.carrying(), vec![port]);
        assert_eq!((now.environment, now.terminal), (c, signing_c));
        // C keeps its answer.
        let answer = ask((Ipv4Addr::LOCALHOST, port).into(), "/callback?code=for-c");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        drop(free_again(port));
    }

    #[test]
    fn a_reserved_port_asks_of_every_other_sign_in_and_every_way_out_lets_it_go() {
        let (mux, ssh) = (able(), [Hop::Ssh { host: "build-box".into() }]);
        let sandbox =
            [Hop::Docker { container: "a52dev-carry-made-up".into(), runtime: align52_proto::target::Runtime::Docker }];
        let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
        let (other, asking) = (Uuid::new_v4(), Uuid::new_v4());
        let free = |port| waits_elsewhere(port, other, asking).is_none() && reserve(port, other, asking).is_ok();
        // Reserved: another sign-in that names the port is told whose it is, before anything is bound.
        let port = free_port();
        let reservation = reserve(port, ENVIRONMENT, TERMINAL).unwrap();
        let held = waits_elsewhere(port, other, asking).unwrap();
        assert_eq!((held.environment, held.terminal), (ENVIRONMENT, TERMINAL));
        assert!(reserve(port, other, asking).is_err());
        drop(reservation);
        assert!(free(port));
        // Each way out a reserved page has lets the port go.
        let way_out = |answers: &Answers,
                       hops: &[Hop],
                       sandboxed: bool,
                       terminal,
                       port,
                       start: &dyn Fn(u16, Sealed) -> Result<Carry, Refused>| {
            let reservation = reserve(port, ENVIRONMENT, terminal).unwrap();
            answers.opener(mux.clone(), ENVIRONMENT, terminal).reserved(Some(reservation)).carry(
                hops,
                sandboxed,
                &sign_in_page(port),
                start,
            )
        };
        let unused = |_: u16, _: Sealed| -> Result<Carry, Refused> { panic!("nothing is bound on this way out") };
        let answers = Answers::default();
        // Bind failed: another program holds the port here.
        let port = free_port();
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        assert_eq!(
            way_out(&answers, &ssh, false, TERMINAL, port, &|_, _| Err(Refused::Taken)),
            Answer::PasteOnly(port, Refused::Taken)
        );
        drop(taken);
        assert!(free(port));
        // Withheld for a sandbox.
        let port = free_port();
        assert_eq!(way_out(&answers, &sandbox, true, TERMINAL, port, &unused), Answer::Withheld(port));
        assert!(free(port));
        // A route that reaches the loopback by itself binds nothing, and keeps the port until its terminal ends.
        let direct = Uuid::new_v4();
        assert_eq!(way_out(&answers, &wsl, false, direct, port, &unused), Answer::NotCarried);
        assert!(waits_elsewhere(port, other, asking).is_some_and(|h| h.direct));
        answers.ended(vec![direct]);
        assert!(free(port));
        // Its terminal ended meanwhile.
        let ended = Uuid::new_v4();
        answers.ended(vec![ended]);
        assert_eq!(way_out(&answers, &ssh, false, ended, port, &unused), Answer::NotCarried);
        assert!(free(port));
        // Refused: four other terminals have their carries.
        let (far, _) = waiting_program();
        let many = Answers::default();
        for _ in 0..CARRIES {
            assert!(matches!(opened_to(&many, Uuid::new_v4(), free_port(), far), Answer::Carried(_)));
        }
        assert_eq!(way_out(&many, &ssh, false, TERMINAL, port, &unused), Answer::PasteOnly(port, Refused::Many));
        assert!(free(port));
        // An error or a panic while it is held.
        let failed = std::panic::catch_unwind(|| {
            let _reservation = reserve(port, ENVIRONMENT, TERMINAL).unwrap();
            panic!("made-up failure");
        });
        assert!(failed.is_err());
        assert!(free(port));
        // Bound, it is the carry's until the carry's port is free.
        let reservation = reserve(port, ENVIRONMENT, TERMINAL).unwrap();
        let start =
            move |port, sealed| Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {});
        let carried = answers.opener(mux.clone(), ENVIRONMENT, TERMINAL).reserved(Some(reservation)).carry(
            &ssh,
            false,
            &sign_in_page(port),
            start,
        );
        assert_eq!(carried, Answer::Carried(port));
        assert!(waits_elsewhere(port, other, asking).is_some());
        answers.ended(vec![TERMINAL]);
        drop(free_again(port));
        assert!(free(port));
    }

    #[test]
    fn endings_heard_while_a_page_is_bound_are_done_by_one_thread_in_their_order() {
        let (far, _) = waiting_program();
        let answers = Answers::default();
        let (port, signing) = (free_port(), Uuid::new_v4());
        assert_eq!(opened_to(&answers, signing, port, far), Answer::Carried(port));
        // A page of this connection is being bound: its lock is held.
        let binding = lock(&answers.held.carrying);
        for n in 0..2_000u128 {
            answers.ending(vec![Uuid::from_u128(n + 1)], Vec::new()).run();
        }
        answers.ending(vec![signing], Vec::new()).run();
        assert_eq!(answers.held.drainers.load(Ordering::SeqCst), 1);
        drop(binding);
        // Once the bind is done, everything heard meanwhile is done, the end of the terminal that asked included.
        drop(free_again(port));
        let began = Instant::now();
        while !lock(&answers.held.pending).queue.is_empty() && began.elapsed() < Duration::from_secs(5) {
            std::thread::yield_now();
        }
        assert_eq!(answers.carrying(), Vec::<u16>::new());
        assert_eq!(lock(&answers.held.carrying).ended.len(), ENDED);
    }

    #[test]
    fn a_record_set_of_many_ended_terminals_is_remembered_in_bounded_room_and_one_that_runs_again_is_carried() {
        let (mux, ssh) = (able(), [Hop::Ssh { host: "build-box".into() }]);
        let answers = Answers::default();
        let (port, resumed) = (free_port(), Uuid::new_v4());
        let mut many: Vec<Uuid> = (0..200_000u128).map(|n| Uuid::from_u128(n + 1)).collect();
        many.push(resumed);
        answers.ending(many, Vec::new()).run();
        {
            let carrying = lock(&answers.held.carrying);
            assert_eq!((carrying.ended.len(), carrying.ended_set.len()), (ENDED, ENDED));
        }
        let opened =
            || answers.opener(mux.clone(), ENVIRONMENT, resumed).opened(&ssh, false, &sign_in_page(port), |_| {});
        assert_eq!(opened(), Answer::NotCarried);
        // A session resumed in that terminal: the same id runs again, and its page is carried.
        answers.ending(Vec::new(), vec![resumed]).run();
        assert_eq!(opened(), Answer::Carried(port));
        assert_eq!(lock(&answers.held.carrying).ended.len(), ENDED - 1);
    }

    #[test]
    fn a_terminals_end_frees_only_its_own_port() {
        let (far, _) = waiting_program();
        let (first, second) = (free_port(), free_port());
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        let answers = Answers::default();
        assert_eq!(opened_to(&answers, one, first, far), Answer::Carried(first));
        assert_eq!(opened_to(&answers, two, second, far), Answer::Carried(second));
        assert_eq!(answers.carrying().len(), 2);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, first)).is_err());
        answers.ended(vec![one]);
        drop(free_again(first));
        assert_eq!(answers.carrying(), vec![second]);
        assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, second)).is_err());
        answers.ended(vec![two]);
        drop(free_again(second));
        assert_eq!(answers.carrying(), Vec::<u16>::new());
    }

    #[test]
    fn a_non_sandbox_carry_is_sealed_strips_cookies_and_returns_align52s_own_page() {
        let (far, told) = telling_program(&[PAGE]);
        let port = free_port();
        let page = format!(
            "https://dash.example/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback&state=envState1"
        );
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let answers = Answers::default();
        let carried = answers.opener(able(), ENVIRONMENT, TERMINAL).carry(&ssh, false, &page, |port, sealed| {
            Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
        });
        assert_eq!(carried, Answer::Carried(port));
        // Strays (wrong path, wrong state, non-GET, non-navigation) are refused without reaching the environment.
        for stray in [
            format!("GET /other?code=made-up&state=envState1 HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"),
            format!("GET /callback?code=made-up&state=wrong HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"),
            format!("POST /callback?code=made-up&state=envState1 HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: 0\r\n\r\n"),
            format!("GET /callback?code=made-up&state=envState1 HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Dest: image\r\n\r\n"),
        ] {
            let answer = send(port, &stray);
            assert!(answer.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{stray}: {answer}");
            assert!(told.recv_timeout(Duration::from_millis(150)).is_err(), "{stray}");
        }
        let request = format!(
            "GET /callback?code=made-up&state=envState1 HTTP/1.1\r\nHost: localhost:{port}\r\nCookie: session=secret\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
        );
        let answer = send(port, &request);
        let got = told.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(got, format!("GET /callback?code=made-up&state=envState1 HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"));
        assert!(!got.contains("Cookie:") && !got.contains("secret"), "{got}");
        assert!(answer.contains("Content-Security-Policy: default-src 'none'"), "{answer}");
        assert!(answer.contains("Its answer went to the program waiting on the environment."), "{answer}");
        assert!(!answer.contains("<script>") && !answer.contains("Set-Cookie"), "{answer}");
        drop(answers);
        drop(free_again(port));

        // Without a `state` in the opened URL (e.g. aws / pulumi), the return path is still enforced and cookies stripped.
        let (far, told) = telling_program(&[PAGE]);
        let port = free_port();
        let stateless = format!(
            "https://signin.example/v1/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}%2Foauth%2Fcallback"
        );
        let answers = Answers::default();
        let carried = answers.opener(able(), ENVIRONMENT, TERMINAL).carry(&ssh, false, &stateless, |port, sealed| {
            Carry::listen(port, LIMIT, GRACE, sealed, move || TcpStream::connect(far), |_| {})
        });
        assert_eq!(carried, Answer::Carried(port));
        let wrong_path = send(
            port,
            &format!(
                "GET /callback?code=made-up HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nSec-Fetch-Mode: navigate\r\n\r\n"
            ),
        );
        assert!(wrong_path.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{wrong_path}");
        assert!(told.recv_timeout(Duration::from_millis(150)).is_err());
        let ok = send(
            port,
            &format!(
                "GET /oauth/callback?code=made-up HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: c=1\r\nSec-Fetch-Mode: navigate\r\n\r\n"
            ),
        );
        assert!(ok.starts_with("HTTP/1.1 200 OK\r\n"), "{ok}");
        assert_eq!(
            told.recv_timeout(Duration::from_secs(5)).unwrap(),
            format!("GET /oauth/callback?code=made-up HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")
        );
        drop(answers);
        drop(free_again(port));

        // Duplicate or empty `state`, or disagreeing repeated return targets, produce a seal that lets nothing in.
        let dup_state = "https://dash.example/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb&state=a&state=b";
        assert_eq!(Sealed::for_environment(dup_state), Sealed::default());
        let empty_state = "https://dash.example/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb&state=";
        assert_eq!(Sealed::for_environment(empty_state), Sealed::default());
        let diff_path =
            "https://dash.example/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fa&redirect_url=http%3A%2F%2Flocalhost%3A8085%2Fb";
        assert_eq!(return_target(diff_path), None);
        let diff_host =
            "https://dash.example/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fa&redirect_url=http%3A%2F%2F127.0.0.1%3A8085%2Fa";
        assert_eq!(return_target(diff_host), None);
        let pulumi = "https://app.example/cli-login?cliSessionPort=41234";
        assert_eq!(return_target(pulumi), Some((41234, "localhost", "/".to_owned())));
        assert!(Sealed::for_environment(pulumi).lets_in("/?token=abc"));
        assert!(!Sealed::for_environment(pulumi).lets_in("/other?token=abc"));
    }

    #[test]
    fn a_sealed_carry_allows_at_most_one_answer_in_flight() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let far = listener.local_addr().unwrap();
        let (reached_tx, reached_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let count = Arc::new(AtomicUsize::new(0));
        let seen = count.clone();
        std::thread::spawn(move || {
            for socket in listener.incoming() {
                let Ok(mut socket) = socket else { break };
                let n = seen.fetch_add(1, Ordering::SeqCst);
                let _ = head(&mut socket, HEAD);
                if n == 0 {
                    let _ = reached_tx.send(());
                    let _ = release_rx.recv_timeout(Duration::from_secs(5));
                }
                let _ = socket.write_all(PAGE.as_bytes());
            }
        });
        let port = free_port();
        let carry = Carry::listen_as(port, LIMIT, GRACE, seal(), move || TcpStream::connect(far), |_| {}).unwrap();
        let req = format!(
            "GET {ANSWER} HTTP/1.1\r\nHost: localhost:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
        );
        let req1 = req.clone();
        let first = std::thread::spawn(move || send(port, &req1));
        reached_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let second = send(port, &req);
        assert!(second.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{second}");
        let _ = release_tx.send(());
        let first_reply = first.join().unwrap();
        assert!(first_reply.starts_with("HTTP/1.1 200 OK\r\n"), "{first_reply}");
        assert_eq!(count.load(Ordering::SeqCst), 1);
        drop(carry);
        drop(free_again(port));
    }

    #[test]
    fn a_sealed_carry_rejects_non_loopback_or_missing_host_headers() {
        for host_line in [
            "Host: evil.example:1455\r\n",
            "Host: localhost\r\n",
            "Host: localhost:9999\r\n",
            "Host: localhost:{port}\r\nHost: evil.example:{port}\r\n",
            "",
        ] {
            let (carry, port, told) = sealed_carry(&[PAGE]);
            let host_line = host_line.replace("{port}", &port.to_string());
            let req = format!(
                "GET {ANSWER} HTTP/1.1\r\n{host_line}Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
            );
            let answer = send(port, &req);
            assert!(answer.starts_with("HTTP/1.1 403 Forbidden\r\n"), "{host_line:?}: {answer}");
            assert!(told.recv_timeout(Duration::from_millis(200)).is_err(), "{host_line:?}");
            drop(carry);
            drop(free_again(port));
        }
        // Valid IPv4 and IPv6 loopback Host headers matching the carry port pass.
        for host in ["localhost", "127.0.0.1", "[::1]"] {
            let (carry, port, told) = sealed_carry(&[PAGE]);
            let req = format!(
                "GET {ANSWER} HTTP/1.1\r\nHost: {host}:{port}\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n"
            );
            let answer = send(port, &req);
            assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{host}: {answer}");
            assert!(told.recv_timeout(Duration::from_secs(5)).is_ok(), "{host}");
            drop(carry);
            drop(free_again(port));
        }
    }

    #[test]
    fn wsl_direct_reservations_are_counted_in_the_limit_of_four() {
        let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
        let answers = Answers::default();
        let ports: Vec<u16> = (0..=CARRIES).map(|_| free_port()).collect();
        let terminals: Vec<Uuid> = (0..=CARRIES).map(|_| Uuid::new_v4()).collect();
        for (terminal, port) in terminals.iter().zip(&ports).take(CARRIES) {
            let res =
                answers
                    .opener(able(), ENVIRONMENT, *terminal)
                    .carry(&wsl, false, &sign_in_page(*port), |_, _| panic!("wsl binds nothing"));
            assert_eq!(res, Answer::NotCarried);
        }
        let fifth_port = ports[CARRIES];
        let fifth = answers.opener(able(), ENVIRONMENT, terminals[CARRIES]).carry(
            &wsl,
            false,
            &sign_in_page(fifth_port),
            |_, _| panic!("wsl binds nothing"),
        );
        assert_eq!(fifth, Answer::PasteOnly(fifth_port, Refused::Many));
        assert_eq!(waits_elsewhere(fifth_port, Uuid::new_v4(), Uuid::new_v4()), None);
    }

    #[test]
    fn codex_sign_in_accepts_only_port_1455() {
        let wrong_port = codex_sign_in().replacen("127.0.0.1%3A1455", "127.0.0.1%3A9999", 1);
        assert_eq!(sign_in_of(&wrong_port).map(|s| s.agent), None);
        assert_eq!(sign_in_of(&codex_sign_in()).map(|s| s.agent), Some("Codex"));
    }

    /// The agent's own code page passes only exactly as the agent prints it.
    #[test]
    fn a_code_page_is_only_the_agents_own() {
        let key = "z-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdE";
        assert_eq!(key.len(), 45);
        let page = format!("https://claude.ai/oauth/authorize?{key}");
        assert_eq!(code_page_of(&page).map(|c| (c.agent, c.id)), Some(("Claude Code", "claude")));
        for wrong in [
            format!("http://claude.ai/oauth/authorize?{key}"),
            format!("https://claude.com/oauth/authorize?{key}"),
            format!("https://claude.ai.example/oauth/authorize?{key}"),
            format!("https://user@claude.ai/oauth/authorize?{key}"),
            format!("https://claude.ai:443/oauth/authorize?{key}"),
            format!("https://CLAUDE.ai/oauth/authorize?{key}"),
            format!("https://claude.ai/oauth/authorize/?{key}"),
            format!("https://claude.ai/oauth/../oauth/authorize?{key}"),
            format!("https://claude.ai/oauth/authorize?{key}="),
            format!("https://claude.ai/oauth/authorize?{key}&scope=x"),
            format!("https://claude.ai/oauth/authorize?{key}#x"),
            format!("https://claude.ai/oauth/authorize?{key}A"),
            format!("https://claude.ai/oauth/authorize?{}", &key[..44]),
            format!("https://claude.ai/oauth/authorize?y-{}", &key[2..]),
            "https://claude.ai/oauth/authorize?z-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE".to_owned(),
            "https://claude.ai/oauth/authorize".to_owned(),
        ] {
            assert!(code_page_of(&wrong).is_none(), "{wrong}");
        }
        // The first address is no code page, and a code page no first address.
        assert!(code_page_of(&claude_sign_in(54545)).is_none());
        assert!(sign_in_of(&page).is_none());
    }

    #[test]
    fn antigravity_only_opens_the_google_cli_consent_page() {
        let page = format!(
            concat!(
            "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=",
            "884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com&code_challenge={}",
            "&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
            "&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fflexible-api&state={}"
        ),
            "x".repeat(43),
            "y".repeat(22)
        );
        assert_eq!(code_page_of(&page).unwrap().id, "agy");
        assert!(sign_in_of(&page).is_none());
        for wrong in [
            page.replace("accounts.google.com", "accounts.google.com.example"),
            page.replace("https://", "https://user@"),
            page.replace("https:", "http:"),
            page.replace("884354", "123456"),
            page.replace("antigravity.google", "example.com"),
            page.replace("flexible-api", "drive"),
            page.replace("S256", "plain"),
            page.replace("xxx", "xx"),
            page.replace("yyy", "yy"),
            format!("{page}&state=other"),
            format!("{page}#fragment"),
        ] {
            assert!(code_page_of(&wrong).is_none());
        }
    }

    #[test]
    fn codex_device_codes_go_only_to_the_fixed_maker_page() {
        let page = "https://auth.openai.com/codex/device";
        assert_eq!(code_page_of(page).unwrap().id, "codex");
        for wrong in ["?", "?code=anything", "#other", "/", "/more"] {
            assert!(code_page_of(&format!("{page}{wrong}")).is_none());
        }
        assert!(code_page_of("https://auth.openai.com.example.org/codex/device").is_none());
        assert!(sign_in_of(page).is_none());
    }
}
