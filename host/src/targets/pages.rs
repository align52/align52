//! Pages a program on an environment asks for (`design/agent-setup/NOTES.md` §6): what this computer does with each
//! request. The rule is decided here, on this computer, from what this computer knows: which session is in front,
//! its own switch, and which environments are sandboxes it made. Of what the environment says only the address is
//! read; a program's self-reported name is never shown.
//!
//! A page opens by itself only if its address is `https`, its host is no machine's own address and none of a local
//! network, the session that asks is the one in front (the selected pane of the window that has the keyboard), the
//! switch is on, the environment is not switched off, and the environment is not a sandbox. Anything else waits in
//! its session behind one key, or is said not to have opened. The same address again within five seconds is
//! dropped: a tool whose opener seemed to fail calls the next one with it.
//!
//! An address carries one-time values. It is written to no log, and kept only while its question waits.
use super::answer::{Answer, Refused};
use super::Manager;
use align52_proto::mux::ErrorCode;
use align52_proto::{SandboxNetwork, Uuid, Web};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::hash::{Hash, Hasher};
use std::io::{self, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use url::{Host, Url};

/// How long the same address from one environment is dropped.
pub const REPEAT: Duration = Duration::from_secs(5);
/// At most this many pages open by themselves from one environment within [`BURST`]; the next ones wait.
const MOST: usize = 3;
const BURST: Duration = Duration::from_secs(10);
/// At most this many pages open by themselves from one environment within [`MINUTE`].
const PER_MINUTE: usize = 6;
const MINUTE: Duration = Duration::from_secs(60);
/// The questions kept at once. A session has one: a newer request takes its place.
const WAITING: usize = 32;

/// Why a page waits behind its key.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// Its session was not the one in front.
    Behind,
    /// It was asked from a sandbox.
    Sandbox,
    /// Opening pages is switched off, for every environment or for this one.
    Off,
    /// Several pages were asked for at once.
    Many,
    /// Its answer comes back on a port of this computer that is carried now for a sign-in of another terminal, maybe
    /// of another environment: opened, the browser would hand the answer to that one (`answer::waits_elsewhere`).
    Port,
    /// It is not a recognised sign-in and names a loopback return address: the person chooses before any carry starts.
    Carry,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Verdict {
    Open,
    Ask(Why),
    /// Not opened, from the session in front either: the address itself is why.
    Hold {
        not_https: bool,
        local: bool,
    },
}

/// What this computer knows when a request arrives.
#[derive(Clone, Copy, Debug)]
pub struct Situation {
    /// The asking session is the selected pane of the window that has the keyboard.
    pub front: bool,
    /// Settings › Agents › Open pages from environments in my browser.
    pub on: bool,
    /// The environment was not switched off by “Stop opening pages from …”.
    pub environment_on: bool,
    pub sandbox: bool,
    /// Pages opened by themselves from this environment a moment ago.
    pub burst: bool,
    /// The page's return port is carried now for another terminal's sign-in, of this environment or another.
    pub held: bool,
}

/// The rule. The address is judged first: what it forbids no situation allows.
pub fn decide(address: &str, s: Situation) -> Verdict {
    let https = address.get(..8).is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"));
    // What is no whole address counts as local: it is held whatever it names.
    let local = page(address).as_ref().is_none_or(local);
    if !https || local {
        return Verdict::Hold { not_https: !https, local };
    }
    // Before anything else, a sandbox too: its answer would reach the sign-in that waits on that port.
    if s.held {
        return Verdict::Ask(Why::Port);
    }
    if s.sandbox {
        Verdict::Ask(Why::Sandbox)
    } else if super::answer::return_port(address).is_some() && super::answer::sign_in_of(address).is_none() {
        Verdict::Ask(Why::Carry)
    } else if !s.on || !s.environment_on {
        Verdict::Ask(Why::Off)
    } else if !s.front {
        Verdict::Ask(Why::Behind)
    } else if s.burst {
        Verdict::Ask(Why::Many)
    } else {
        Verdict::Open
    }
}

/// The address as a browser reads it (the URL standard's parser, the one browsers follow): a whole `http` or `https`
/// address, or None. Its host is the one the browser goes to: after a user before an `@`, with `%` escapes, full-width
/// signs and international names made plain, and any number a browser reads as an IPv4 address (`127.1`,
/// `0x7f.0.0.1`, `2130706433`, `0177.0.0.1`) made that address.
fn page(address: &str) -> Option<Url> {
    if !matches!(align52_proto::web(address), Web::Local | Web::Remote) {
        return None;
    }
    let url = Url::parse(address).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

/// The host an address names, as a browser reads it, with its port when it has one: what a strip shows. An
/// international name is shown as the browser sends it (`xn--…`), so a look-alike shows as what it is. None when the
/// address is not a whole web address.
pub fn host(address: &str) -> Option<String> {
    let url = page(address)?;
    let host = url.host_str().filter(|host| !host.is_empty())?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

/// Whether the host a browser would go to is a machine's own address or one of a local network: `localhost`, a name
/// with no dot or under `.localhost`, `.local`, `.internal`, `.lan`, `.home`, `.corp`, `.intranet` or `.arpa`, an
/// IPv4 address that is loopback, private, link-local, shared, reserved, multicast or of "this network", and an IPv6
/// address that is loopback, unspecified, unique-local, link-local, site-local or multicast, or that carries such an
/// IPv4 address (mapped, compatible, NAT64 or 6to4), and a public name made to answer with such an address written in
/// it (`127.0.0.1.nip.io`) or with this computer's (`lvh.me`). Another name may still resolve to such an address: the
/// browser and the network decide that, as for a link clicked anywhere.
fn local(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => local_v4(ip),
        Some(Host::Ipv6(ip)) => local_v6(ip),
        Some(Host::Domain(name)) => local_name(name),
        None => true,
    }
}

fn local_name(name: &str) -> bool {
    let name = name.trim_end_matches('.').to_ascii_lowercase();
    let last = name.rsplit('.').next().unwrap_or_default();
    // A number the browser did not read as an address is no name either.
    let number = last.is_empty() || last.bytes().all(|b| b.is_ascii_digit()) || last.starts_with("0x");
    let own = ["localhost", "local", "localdomain", "internal", "lan", "home", "corp", "intranet", "arpa"];
    // Public loopback names and wildcard-DNS services whose subdomains resolve to embedded local addresses
    // (including hex/IPv6 forms such as `7f000001.nip.io` and `--1.sslip.io`).
    let loopback = ["localtest.me", "lvh.me", "vcap.me", "local.gd", "nip.io", "sslip.io", "xip.io", "traefik.me"]
        .iter()
        .any(|own| name == *own || name.ends_with(&format!(".{own}")));
    let labels: Vec<&str> = name.split('.').collect();
    // Every 4-label sliding window (`a.127.0.0.1.example`) and any 4-segment hyphen-delimited IPv4 inside any label
    // (`app-127-0-0-1.example`).
    let dot_written = labels.windows(4).any(|w| w.join(".").parse::<Ipv4Addr>().is_ok_and(local_v4));
    let hyphen_written = labels.iter().any(|label| {
        let parts: Vec<&str> = label.split('-').collect();
        parts.windows(4).any(|w| w.join(".").parse::<Ipv4Addr>().is_ok_and(local_v4))
    });
    number || loopback || dot_written || hyphen_written || own.contains(&last) || !name.contains('.')
}

fn local_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    a == 0
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || a >= 240
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (18..20).contains(&b))
}

fn local_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    let carried = |high: u16, low: u16| Ipv4Addr::from((u32::from(high) << 16) | u32::from(low));
    if let Some(v4) = ip.to_ipv4_mapped() {
        return local_v4(v4);
    }
    // `::`, `::1` and `::a.b.c.d`; SIIT `::ffff:0:0:0/96`; NAT64 `64:ff9b::/96` and local-use `64:ff9b:1::/48`;
    // 6to4 `2002::/16`; Teredo `2001:0000::/32`; ULA, link-local, site-local and multicast.
    s[..6] == [0; 6]
        || s[..6] == [0, 0, 0, 0, 0xffff, 0]
        || (s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] && local_v4(carried(s[6], s[7])))
        || s[..3] == [0x64, 0xff9b, 1]
        || (s[0] == 0x2002 && local_v4(carried(s[1], s[2])))
        || s[..2] == [0x2001, 0]
        || s[0] & 0xfe00 == 0xfc00
        || s[0] & 0xffc0 == 0xfe80
        || s[0] & 0xffc0 == 0xfec0
        || s[0] & 0xff00 == 0xff00
}

/// A program's self-reported name is never trusted or shown as who asks.
pub fn program(_name: Option<&str>) -> Option<String> {
    None
}

/// What was asked for a moment ago, by environment, and how many pages opened by themselves per session.
/// An address is kept as a number made from it, never as itself.
#[derive(Default)]
pub struct Recent {
    asked: Vec<(Uuid, u64, Instant)>,
    opened: Vec<(Uuid, Instant)>,
}

impl Recent {
    /// Whether `address` came from `target` within [`REPEAT`]: then it is dropped. Otherwise it is remembered.
    pub fn repeats(&mut self, target: Uuid, address: &str, now: Instant) -> bool {
        let mut hasher = DefaultHasher::new();
        address.hash(&mut hasher);
        let key = hasher.finish();
        self.asked.retain(|(_, _, at)| now.saturating_duration_since(*at) < REPEAT);
        if self.asked.iter().any(|(from, asked, _)| *from == target && *asked == key) {
            return true;
        }
        self.asked.push((target, key, now));
        false
    }

    /// Whether pages opening by themselves for `target` have reached a budget: [`MOST`] within [`BURST`] or
    /// [`PER_MINUTE`] within [`MINUTE`]. Waiting out the short one cannot make a steady flood.
    pub fn burst(&mut self, target: Uuid, now: Instant) -> bool {
        self.opened.retain(|(_, at)| now.saturating_duration_since(*at) < MINUTE);
        let in_burst = self
            .opened
            .iter()
            .filter(|(from, at)| *from == target && now.saturating_duration_since(*at) < BURST)
            .count();
        let in_minute = self.opened.iter().filter(|(from, _)| *from == target).count();
        in_burst >= MOST || in_minute >= PER_MINUTE
    }

    pub fn opened(&mut self, target: Uuid, now: Instant) {
        self.opened.push((target, now));
    }
}

/// The switch, kept on this computer in `pages.json` beside `environments.json`: an environment cannot change it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Switch {
    v: u8,
    /// Open pages from environments in my browser: on unless the person turned it off.
    #[serde(default)]
    off: bool,
    /// The environments “Stop opening pages from …” was chosen for.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    environments_off: BTreeSet<Uuid>,
}

impl Default for Switch {
    fn default() -> Self {
        Self { v: 1, off: false, environments_off: BTreeSet::new() }
    }
}

impl Switch {
    /// As saved; on when nothing was saved. A file that cannot be read turns it off: nothing opens by itself on a
    /// guess.
    pub fn load(data: &Path) -> Self {
        let off = Self { off: true, ..Self::default() };
        match std::fs::read(data.join("pages.json")) {
            Ok(bytes) => serde_json::from_slice::<Self>(&bytes).ok().filter(|saved| saved.v == 1).unwrap_or(off),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Self::default(),
            Err(_) => off,
        }
    }

    fn save(&self, data: &Path) -> Result<(), String> {
        let write = || -> io::Result<()> {
            let mut next = tempfile::NamedTempFile::new_in(data)?;
            serde_json::to_writer(&mut next, self)?;
            next.write_all(b"\n")?;
            next.as_file().sync_all()?;
            next.persist(data.join("pages.json"))?;
            Ok(())
        };
        write().map_err(|_| "The setting could not be saved.".into())
    }

    pub fn on(&self) -> bool {
        !self.off
    }

    pub fn environment_on(&self, id: Uuid) -> bool {
        !self.environments_off.contains(&id)
    }

    fn said(&self) -> Value {
        json!({"on": self.on(), "off": self.environments_off})
    }
}

/// A page that waits behind its key.
struct Waiting {
    id: Uuid,
    target: Uuid,
    terminal: Uuid,
    address: String,
    /// The sign-in that waited on the page's return port when it asked, which its key says it ends ([`Why::Port`]):
    /// that one and no other.
    ends: Option<super::answer::Holding>,
}

/// What this computer keeps for pages from environments.
pub struct Opener {
    switch: Switch,
    recent: Recent,
    waiting: Vec<Waiting>,
    /// The session in front in each workspace window, as its page says it: the environment and the terminal of its
    /// selected pane.
    front: HashMap<String, (Uuid, Uuid)>,
}

impl Opener {
    pub fn load(data: &Path) -> Self {
        Self { switch: Switch::load(data), recent: Recent::default(), waiting: Vec::new(), front: HashMap::new() }
    }

    /// Keeps a page for its key. A session has one question: a newer one takes its place, and the oldest of too
    /// many is forgotten.
    fn wait(&mut self, target: Uuid, terminal: Uuid, address: String, ends: Option<super::answer::Holding>) -> Uuid {
        self.waiting.retain(|w| !(w.target == target && w.terminal == terminal));
        if self.waiting.len() >= WAITING {
            self.waiting.remove(0);
        }
        let id = Uuid::new_v4();
        self.waiting.push(Waiting { id, target, terminal, address, ends });
        id
    }

    fn take(&mut self, id: Uuid) -> Option<Waiting> {
        let at = self.waiting.iter().position(|w| w.id == id)?;
        Some(self.waiting.remove(at))
    }

    /// Whether `terminal` on `target` is the selected pane of the window `label`.
    fn shows(&self, label: &str, target: Uuid, terminal: Uuid) -> bool {
        self.front.get(label) == Some(&(target, terminal))
    }
}

fn uuid(args: &Value, name: &str) -> Option<Uuid> {
    serde_json::from_value(args[name].clone()).ok()
}

/// Opens `address` in the default browser, as a clicked link in a terminal does (`open.rs`). The browser is handed the
/// address as it was judged, written out again by the same parser: it cannot read another host from it.
fn browse(address: &str) -> bool {
    let Some(url) = page(address) else { return false };
    crate::open::open(&json!({ "target": url.as_str() }), &[], crate::passive_run()).is_ok()
}

/// What the opened strip must say when a sign-in's answer cannot come back by itself (`environment_page`'s `paste`):
/// the port the page names, and whether another program on this computer has it, or four other terminals of the
/// environment have their answers carried already (`many`). Nothing when nothing is left to do.
/// The route of `target` and, for a sandbox, what decides what its pages' answers may do there; `None` for an environment
/// that is gone.
fn route(s: &super::State, target: Uuid) -> Option<(Vec<align52_proto::target::Hop>, Option<Sandbox>)> {
    match s.sandboxes.get(&target) {
        Some(sandbox) => Some((
            sandbox.target.hops.clone(),
            Some(Sandbox {
                network: sandbox.network,
                agent: sandbox.agent.clone(),
                started_here: sandbox.started_here,
            }),
        )),
        None => {
            s.saved.as_ref().ok()?.environments.iter().find(|t| t.id == target).map(|saved| (saved.hops.clone(), None))
        }
    }
}

/// A sandbox, as far as the answer of a page it asked for goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sandbox {
    pub network: SandboxNetwork,
    /// The agent it was started for (`claude`, `codex`, …); `None`: a plain terminal.
    pub agent: Option<String>,
    /// This run of Align52 started it; `false` for a sandbox found running at the start, whose start an earlier run
    /// made.
    pub started_here: bool,
}

/// What becomes of the answer of a page a sandbox asked for that names a return port on the sandbox's own loopback.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SandboxPage {
    /// The sign-in page of this coding agent (`answer::sign_in_of`), in a sandbox started for that agent by this run
    /// of Align52, with a network: its answer is carried into the sandbox, sealed, with every rule of the carry. What it yields is that agent's sign-in for this person, which the sandbox holds anyway
    /// once the agent is signed in there, and nothing else.
    SignIn(&'static str),
    /// The same, in a sandbox with no network: the agent cannot finish its sign-in there, so nothing is carried.
    Offline(&'static str),
    /// Any other page, the sign-in of another agent than the sandbox's, and any page of a sandbox found running at the
    /// start, whose start an earlier run made: no sandbox gets its answer (`answer::Answer::Withheld`).
    Withheld,
}

pub fn sandbox_page(address: &str, sandbox: &Sandbox) -> SandboxPage {
    let Some(sign_in) = super::answer::sign_in_of(address) else {
        return SandboxPage::Withheld;
    };
    if sandbox.agent.as_deref() != Some(sign_in.id) {
        return SandboxPage::Withheld;
    }
    match (sandbox.network, sandbox.started_here) {
        (SandboxNetwork::None, _) => SandboxPage::Offline(sign_in.agent),
        (_, true) => SandboxPage::SignIn(sign_in.agent),
        (_, false) => SandboxPage::Withheld,
    }
}

/// Whether a page's answer is kept from its environment: a sandbox's, unless it is a coding agent's own sign-in there
/// ([`SandboxPage::SignIn`]).
fn withheld(sandbox: Option<&Sandbox>, address: &str) -> bool {
    sandbox.is_some_and(|sandbox| !matches!(sandbox_page(address, sandbox), SandboxPage::SignIn(_)))
}
/// What the key of a page that waits does once its question is taken. The page's return port is reserved for it in the
/// same step as the look-up. A key that named a wait ends that one and no other, and `released` is told at once, so
/// that its line is put right whatever happens next; a key that named none ends none. A wait other than the one the
/// question showed leaves this page unopened, and that wait alone. A wait through its route's own forwarding (WSL)
/// cannot be ended: the port is taken in front of it only when this page's answer is `carried` and this computer can
/// listen on the port; otherwise nothing opens. Then `browse`, and `opened` with the reservation.
fn press(
    waiting: &Waiting,
    carried: bool,
    named: impl Fn(Uuid) -> String,
    browse: impl FnOnce(&str) -> bool,
    opened: impl FnOnce(Option<super::answer::Reservation>) -> Answer,
    released: impl FnOnce(super::answer::Holding),
) -> Result<Answer, String> {
    use super::answer::Changed;
    let reservation = match (super::answer::return_port(&waiting.address), waiting.ends) {
        (None, _) => None,
        (Some(port), Some(holding)) => {
            match super::answer::take_over(port, holding, waiting.target, waiting.terminal, carried) {
                Ok(reservation) => {
                    released(holding);
                    Some(reservation)
                }
                Err(Changed::Gone) => {
                    return Err(format!("The sign-in that waited on port {port} has ended. Ask for the page again."));
                }
                Err(Changed::Other(_)) => {
                    return Err(format!("The sign-in that waited on port {port} has changed. Ask for the page again."));
                }
                Err(Changed::Held) => {
                    return Err(format!(
                        "Port {port} here is held for the sign-in on {}, which only ends there. Finish or stop it in its tab, then ask for the page again.",
                        named(holding.environment)
                    ));
                }
            }
        }
        (Some(port), None) => match super::answer::reserve(port, waiting.target, waiting.terminal) {
            Ok(reservation) => Some(reservation),
            Err(holding) => {
                return Err(format!(
                    "Port {port} now waits for a sign-in on {}, and this page’s answer would go there. Ask for the page again.",
                    named(holding.environment)
                ));
            }
        },
    };
    if !browse(&waiting.address) {
        return Err("This computer could not open the page.".into());
    }
    Ok(opened(reservation))
}

fn paste(answer: Answer) -> Value {
    match answer {
        Answer::PasteOnly(port, Refused::Many) => json!({ "port": port, "taken": false, "many": true }),
        Answer::PasteOnly(port, Refused::Elsewhere) => json!({ "port": port, "taken": false, "elsewhere": true }),
        Answer::PasteOnly(port, Refused::Closing) => json!({ "port": port, "taken": false, "closing": true }),
        Answer::PasteOnly(port, why) => json!({ "port": port, "taken": why == Refused::Taken }),
        Answer::Withheld(port) => json!({ "port": port, "taken": false, "sandbox": true }),
        Answer::NotCarried | Answer::Carried(_) => Value::Null,
    }
}

impl Manager {
    /// The environment's name as this computer has it, and whether it is a sandbox this computer made.
    fn named(&self, id: Uuid) -> Option<(String, bool)> {
        let s = self.inner.lock().unwrap();
        if let Some(sandbox) = s.sandboxes.get(&id) {
            return Some((sandbox.target.name.clone(), true));
        }
        let saved = s.saved.as_ref().ok()?;
        saved.environments.iter().find(|t| t.id == id).map(|t| (t.name.clone(), false))
    }

    /// A stand-in opener on the environment `id` handed over an address. The environment is told only that the
    /// request arrived. What happens with it is decided here ([`decide`]) and said in the session's pane.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn open_page(
        self: &Arc<Self>,
        app: &AppHandle,
        id: Uuid,
        attempt: Uuid,
        generation: u64,
        mux: &Arc<super::mux::Mux>,
        request: u32,
        terminal: Uuid,
        address: String,
        asked_by: Option<String>,
    ) -> io::Result<()> {
        if host(&address).is_none() {
            return mux.error(request, ErrorCode::Invalid);
        }
        if self.attempt(id, attempt, |a| a.bound && a.online) != Some(true) {
            return mux.error(request, ErrorCode::Denied);
        }
        let Some((environment, sandbox)) = self.named(id) else {
            return mux.error(request, ErrorCode::Denied);
        };
        mux.page_taken(request)?;
        let sandboxed = if sandbox { self.sandbox(id) } else { None };
        let port = super::answer::return_port(&address);
        let mut reservation = None;
        let mut asked_holding = None;
        let now = Instant::now();
        let label = crate::presence::last();
        let in_front = crate::presence::front();
        let mut said = json!({
            "terminal": terminal,
            "host": host(&address),
            // A program on any environment names itself and could take any name: never show it.
            "program": program(asked_by.as_deref()),
            "environment": environment,
            "sandbox": sandbox,
        });
        let mut opened = false;
        {
            let mut o = self.opener.lock().unwrap();
            if o.recent.repeats(id, &address, now) {
                return Ok(());
            }
            // Whose sign-in waits on the page's return port, if another terminal's, and otherwise the port reserved for
            // this page in the same step: no other page takes it between this look-up and its carry. Let go unused
            // whenever the page does not open now.
            let reserved = port.map(|port| super::answer::reserve(port, id, terminal));
            let held = reserved.as_ref().and_then(|r| r.as_ref().err().copied());
            let situation = Situation {
                front: in_front && o.shows(&label, id, terminal),
                on: o.switch.on(),
                environment_on: o.switch.environment_on(id),
                sandbox,
                burst: o.recent.burst(id, now),
                held: held.is_some(),
            };
            match decide(&address, situation) {
                Verdict::Open if browse(&address) => {
                    o.recent.opened(id, now);
                    opened = true;
                    reservation = reserved.and_then(Result::ok);
                    said["kind"] = json!("opened");
                }
                // This computer could not open it: the address is given to the person instead.
                Verdict::Open => {
                    said["kind"] = json!("held");
                    said["failed"] = json!(true);
                    said["address"] = json!(address);
                }
                Verdict::Ask(why) => {
                    said["kind"] = json!("asks");
                    said["why"] = json!(why);
                    // What becomes of its answer in a sandbox: the question says so before the key.
                    if sandbox && port.is_some() {
                        match sandboxed.as_ref().map_or(SandboxPage::Withheld, |s| sandbox_page(&address, s)) {
                            SandboxPage::SignIn(agent) => {
                                said["signin"] = json!(agent);
                                said["logout"] = json!(super::answer::sign_in_of(&address).map(|s| s.logout));
                            }
                            SandboxPage::Offline(agent) => {
                                said["withheld"] = json!(true);
                                said["offline"] = json!(agent);
                            }
                            SandboxPage::Withheld => said["withheld"] = json!(true),
                        }
                    }
                    // What will be carried back to the environment when the person chooses to open an unrecognised page.
                    if why == Why::Carry {
                        if let Some((port, _, back)) = super::answer::return_target(&address) {
                            said["port"] = json!(port);
                            said["back"] = json!(back);
                        }
                    }
                    // The port, and whose sign-in waits on it: the line and the key name both, and the key ends only it.
                    let ends = held.filter(|_| why == Why::Port);
                    if let (Some(port), Some(holding)) = (port, ends) {
                        said["port"] = json!(port);
                        said["own"] = json!(holding.environment == id);
                        asked_holding = Some(holding);
                    }
                    said["ask"] = json!(o.wait(id, terminal, address.clone(), ends));
                }
                Verdict::Hold { not_https, local } => {
                    said["kind"] = json!("held");
                    said["not_https"] = json!(not_https);
                    said["local"] = json!(local);
                    said["address"] = json!(address);
                }
            }
        }
        if let Some(holding) = asked_holding {
            said["holder"] =
                json!(self.named(holding.environment).map_or("another environment".to_owned(), |(name, _)| name));
            // A wait through its route's own forwarding cannot be ended; the key can only take the port in front of it,
            // and only for a page whose answer is carried here.
            said["direct"] = json!(holding.direct);
            said["takes"] = json!(!holding.direct || self.carried(id, &address));
        }
        if opened {
            said["paste"] = paste(self.page_opened(app, id, terminal, &address, reservation));
        }
        Self::emit(app, "environment_page", said, id, attempt, generation);
        Ok(())
    }

    /// A page a program on the environment `target` asked for opened in the browser on this computer, by itself or by
    /// the person's “Open”. This is the one place that knows: what a sign-in's page needs carried back to its
    /// environment starts here (`design/agent-setup/NOTES.md` §1, `answer.rs`), only where the browser cannot reach
    /// the environment's loopback by itself. The address is not kept or written anywhere.
    ///
    /// The carry belongs to `terminal`, the terminal there that asked for the page: it ends when that terminal ends
    /// (the person's Stop included), and a page whose terminal has ended already carries nothing (`answer::Answers`).
    ///
    /// Only the route and what the carry needs are taken under the Manager's lock: letting go of an older carry and
    /// binding the port wait, and happen after it is let go. The `ended` callback takes no lock.
    ///
    /// When an answer taken from the browser does not reach the program that waits for it, the browser gets a page of
    /// Align52's own that says why, and the session's pane is told the same (`unreached`).
    fn page_opened(
        &self,
        app: &AppHandle,
        target: Uuid,
        terminal: Uuid,
        address: &str,
        reservation: Option<super::answer::Reservation>,
    ) -> Answer {
        let (route, opener, named) = {
            let s = self.inner.lock().unwrap();
            let named = s.sandboxes.get(&target).map(|sandbox| sandbox.target.name.clone()).or_else(|| {
                let saved = s.saved.as_ref().ok()?;
                saved.environments.iter().find(|t| t.id == target).map(|t| t.name.clone())
            });
            (route(&s, target), s.active.get(&target).and_then(|a| a.page_opener(target, terminal)), named)
        };
        let (Some((hops, sandbox)), Some(opener)) = (route, opener) else {
            return Answer::NotCarried;
        };
        // Every carry is sealed: for a sandbox only the agent's own sign-in return path and `state`; for another
        // environment the opened page's own return path (and its `state` where named).
        let sealed = match sandbox.as_ref() {
            Some(_) => super::answer::Sealed::of(address),
            None => super::answer::Sealed::for_environment(address),
        };
        let said = json!({
            "kind": "unreached",
            "target": target,
            "terminal": terminal,
            "host": host(address),
            "environment": named,
            "sandbox": sandbox.is_some(),
            "port": super::answer::return_port(address),
        });
        let app = app.clone();
        let tell = move |why: super::answer::Unreached| {
            let mut said = said.clone();
            said["unreached"] = json!(why.word());
            for label in tauri::Manager::webview_windows(&app).keys().filter(|l| crate::workspace::is_window(l)) {
                let _ = tauri::Emitter::emit_to(&app, label.as_str(), "environment_page", &said);
            }
        };
        opener.reserved(reservation).sealed(sealed).unreached(tell).opened(
            &hops,
            withheld(sandbox.as_ref(), address),
            address,
            |_| {},
        )
    }

    /// Whether `address`, a page of `target` that opens now, has its answer carried here (`answer::needs_carry`).
    fn carried(&self, target: Uuid, address: &str) -> bool {
        route(&self.inner.lock().unwrap(), target)
            .is_some_and(|(hops, sandbox)| super::answer::needs_carry(&hops, withheld(sandbox.as_ref(), address)))
    }

    /// The sandbox `id`, as far as its pages' answers go; `None` when it is no sandbox this computer made.
    fn sandbox(&self, id: Uuid) -> Option<Sandbox> {
        self.inner.lock().unwrap().sandboxes.get(&id).map(|sandbox| Sandbox {
            network: sandbox.network,
            agent: sandbox.agent.clone(),
            started_here: sandbox.started_here,
        })
    }

    /// Tells every workspace window that the person's key ended the wait of `holding`: that sign-in's line no longer
    /// says its page answers it.
    fn released(app: &AppHandle, holding: super::answer::Holding) {
        let said = json!({"kind": "released", "target": holding.environment, "terminal": holding.terminal});
        for label in tauri::Manager::webview_windows(app).keys().filter(|l| crate::workspace::is_window(l)) {
            let _ = tauri::Emitter::emit_to(app, label.as_str(), "environment_page", &said);
        }
    }

    /// The page's calls: the switch as it stands or changed, the session in front, and the key of a page that waits.
    pub(super) fn pages_call(&self, app: &AppHandle, page: &str, name: &str, args: &Value) -> Result<Value, String> {
        let mut o = self.opener.lock().unwrap();
        match name {
            "host.environment_pages" => Ok(o.switch.said()),
            "host.environment_pages_set" => {
                let mut next = o.switch.clone();
                if let Some(on) = args["on"].as_bool() {
                    next.off = !on;
                }
                if let (Some(target), Some(open)) = (uuid(args, "target"), args["open"].as_bool()) {
                    match open {
                        true => next.environments_off.remove(&target),
                        false => next.environments_off.insert(target),
                    };
                }
                next.save(&self.data)?;
                o.switch = next;
                let said = o.switch.said();
                drop(o);
                for label in tauri::Manager::webview_windows(app).keys().filter(|l| crate::workspace::is_window(l)) {
                    let _ = tauri::Emitter::emit_to(app, label.as_str(), "environment_pages_changed", &said);
                }
                Ok(said)
            }
            "host.environment_front" => {
                match (uuid(args, "target"), uuid(args, "terminal")) {
                    (Some(target), Some(terminal)) => o.front.insert(page.to_owned(), (target, terminal)),
                    _ => o.front.remove(page),
                };
                Ok(Value::Null)
            }
            // The person chose “Open” on a page that waited: it opens whatever window they chose it in.
            "host.environment_page_open" => {
                let ask = uuid(args, "ask").ok_or("Choose a page to open.")?;
                let waiting = o.take(ask).ok_or("This page no longer waits. Ask for it again in the session.")?;
                drop(o);
                let shown = host(&waiting.address);
                let answer = press(
                    &waiting,
                    self.carried(waiting.target, &waiting.address),
                    |id| self.named(id).map_or("another environment".to_owned(), |(name, _)| name),
                    browse,
                    |reservation| {
                        self.page_opened(app, waiting.target, waiting.terminal, &waiting.address, reservation)
                    },
                    |holding| Self::released(app, holding),
                )?;
                let paste = paste(answer);
                let said =
                    json!({"kind": "settled", "ask": ask, "target": waiting.target, "terminal": waiting.terminal});
                for label in tauri::Manager::webview_windows(app).keys().filter(|l| crate::workspace::is_window(l)) {
                    let _ = tauri::Emitter::emit_to(app, label.as_str(), "environment_page", &said);
                }
                Ok(json!({ "host": shown, "paste": paste }))
            }
            // The New session menu: the agent's own code page, printed by the sign-in that waits in a sandbox
            // of this computer for that agent, checked by its strict rule (`answer::code_page_of`) and opened only when
            // asked. The person enters the code in the browser (Codex) or here (Claude Code and Antigravity).
            "host.environment_signin_code" => {
                drop(o);
                let target = uuid(args, "target").ok_or("Choose a sandbox.")?;
                let address = args["address"].as_str().ok_or("Name the page.")?;
                let sandbox = self.sandbox(target).ok_or("This is no sandbox of this computer.")?;
                let code = super::answer::code_page_of(address)
                    .filter(|page| sandbox.agent.as_deref() == Some(page.id) && sandbox.network != SandboxNetwork::None)
                    .ok_or("This is not the code page of the sandbox's agent.")?;
                if args["open"] == true && !browse(address) {
                    return Err("This computer could not open the page.".into());
                }
                Ok(json!({ "host": host(address), "agent": code.agent }))
            }
            _ => Err("The environment command is unavailable.".into()),
        }
    }

    /// A workspace window closed: it has no session in front any more.
    pub(super) fn forget_front(&self, page: &str) {
        self.opener.lock().unwrap().front.remove(page);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRONT: Situation =
        Situation { front: true, on: true, environment_on: true, sandbox: false, burst: false, held: false };

    #[test]
    fn a_page_opens_by_itself_only_from_the_session_in_front_with_everything_on() {
        let page = "https://github.com/login/device";
        let table = [
            (FRONT, Verdict::Open),
            (Situation { front: false, ..FRONT }, Verdict::Ask(Why::Behind)),
            (Situation { on: false, ..FRONT }, Verdict::Ask(Why::Off)),
            (Situation { environment_on: false, ..FRONT }, Verdict::Ask(Why::Off)),
            (Situation { sandbox: true, ..FRONT }, Verdict::Ask(Why::Sandbox)),
            (Situation { burst: true, ..FRONT }, Verdict::Ask(Why::Many)),
            // A sandbox is said first, whatever else holds: it never opens a page by itself.
            (Situation { sandbox: true, front: false, on: false, ..FRONT }, Verdict::Ask(Why::Sandbox)),
            (Situation { front: false, on: false, ..FRONT }, Verdict::Ask(Why::Off)),
            // Its answer would land on a port carried for another sign-in: it waits, from the session in front and
            // from a sandbox alike.
            (Situation { held: true, ..FRONT }, Verdict::Ask(Why::Port)),
            (Situation { held: true, sandbox: true, ..FRONT }, Verdict::Ask(Why::Port)),
        ];
        for (situation, verdict) in table {
            assert_eq!(decide(page, situation), verdict, "{situation:?}");
        }
    }

    #[test]
    fn only_a_coding_agents_own_sign_in_reaches_a_sandbox_of_that_agent_with_a_network() {
        use super::super::answer::{claude_sign_in, codex_sign_in, free_port, Answer, Answers, Sealed};
        use align52_proto::target::Hop;
        use SandboxNetwork::{Full, None as Offline, Providers};
        let sandbox = |network, agent: Option<&str>, started_here| Sandbox {
            network,
            agent: agent.map(str::to_owned),
            started_here,
        };
        let claude = claude_sign_in(54545);
        let codex = codex_sign_in();
        let other = "https://example.com/?redirect_uri=http%3A%2F%2F127.0.0.1%3A53699%2Fcallback";
        let table = [
            // Its own agent's sandbox, started by this run, with a network: carried.
            (&*claude, sandbox(Providers, Some("claude"), true), SandboxPage::SignIn("Claude Code")),
            (&*codex, sandbox(Providers, Some("codex"), true), SandboxPage::SignIn("Codex")),
            // A plain-shell sandbox (no agent): never carries a sign-in.
            (&*claude, sandbox(Full, None, true), SandboxPage::Withheld),
            (&*claude, sandbox(Offline, None, false), SandboxPage::Withheld),
            // Another agent's sandbox: as any other page.
            (&*claude, sandbox(Full, Some("codex"), true), SandboxPage::Withheld),
            (&*codex, sandbox(Full, Some("claude"), true), SandboxPage::Withheld),
            (&*codex, sandbox(Full, Some("opencode"), true), SandboxPage::Withheld),
            // No network: it cannot finish there.
            (&*claude, sandbox(Offline, Some("claude"), true), SandboxPage::Offline("Claude Code")),
            (&*claude, sandbox(Offline, Some("claude"), false), SandboxPage::Offline("Claude Code")),
            // Found running at the start, whose start an earlier run made: not carried.
            (&*claude, sandbox(Providers, Some("claude"), false), SandboxPage::Withheld),
            // Any other page.
            (other, sandbox(Full, None, true), SandboxPage::Withheld),
        ];
        for (address, sandbox, page) in table {
            assert_eq!(sandbox_page(address, &sandbox), page, "{sandbox:?} {address}");
            assert_eq!(withheld(Some(&sandbox), address), !matches!(page, SandboxPage::SignIn(_)), "{sandbox:?}");
        }
        // An environment that is no sandbox keeps every answer, as before.
        assert!(!withheld(None, other));
        // A sandbox's page still opens only after the person's key, the sign-in of an agent too.
        assert_eq!(decide(&claude, Situation { sandbox: true, ..FRONT }), Verdict::Ask(Why::Sandbox));
        // Through the opener, on a sandbox's route: the agent's sign-in is carried, any other page withheld.
        let route =
            [Hop::Docker { container: "a52dev-carry-made-up".into(), runtime: align52_proto::target::Runtime::Docker }];
        let mux = super::super::mux::Mux::new(std::sync::mpsc::sync_channel(32).0, json!({ "capabilities": ["port"] }));
        let answers = Answers::default();
        let (port, kept) = (free_port(), free_port());
        let own = sandbox(Providers, Some("claude"), true);
        let sign_in = claude_sign_in(port);
        let opened = answers.opener(mux.clone(), Uuid::new_v4(), Uuid::new_v4()).sealed(Sealed::of(&sign_in));
        assert_eq!(opened.opened(&route, withheld(Some(&own), &sign_in), &sign_in, |_| {}), Answer::Carried(port));
        let other = format!("https://example.com/?redirect_uri=http%3A%2F%2F127.0.0.1%3A{kept}%2Fcallback");
        let opened = answers.opener(mux.clone(), Uuid::new_v4(), Uuid::new_v4()).sealed(Sealed::of(&other));
        assert_eq!(opened.opened(&route, withheld(Some(&own), &other), &other, |_| {}), Answer::Withheld(kept));
        let earlier = claude_sign_in(kept);
        let opened = answers.opener(mux, Uuid::new_v4(), Uuid::new_v4()).sealed(Sealed::of(&earlier));
        let found = sandbox(Providers, Some("claude"), false);
        assert_eq!(opened.opened(&route, withheld(Some(&found), &earlier), &earlier, |_| {}), Answer::Withheld(kept));
    }
    #[test]
    fn an_address_that_is_not_https_or_is_local_never_opens() {
        let held = |not_https, local| Verdict::Hold { not_https, local };
        let table = [
            ("https://github.com/login/device", Verdict::Open),
            ("HTTPS://GitHub.com/login/device", Verdict::Open),
            (
                "https://dash.cloudflare.com/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8976%2Fcb",
                Verdict::Ask(Why::Carry),
            ),
            ("https://[2606:4700::1111]/", Verdict::Open),
            ("https://8.8.8.8/", Verdict::Open),
            ("http://example.com/", held(true, false)),
            ("http://192.168.1.20:8080", held(true, true)),
            ("http://localhost:8000/", held(true, true)),
            ("https://localhost:8443/", held(false, true)),
            ("https://127.0.0.1/", held(false, true)),
            ("https://10.0.0.5/", held(false, true)),
            ("https://172.16.4.1/", held(false, true)),
            ("https://169.254.169.254/latest/meta-data", held(false, true)),
            ("https://100.64.0.1/", held(false, true)),
            ("https://0.0.0.0/", held(false, true)),
            ("https://[::1]:3000/", held(false, true)),
            ("https://[fd00::1]/", held(false, true)),
            ("https://[fe80::1]/", held(false, true)),
            ("https://[::ffff:192.168.1.1]/", held(false, true)),
            ("https://nas/", held(false, true)),
            ("https://printer.local/", held(false, true)),
            ("https://build.internal/", held(false, true)),
            ("https://router.lan/", held(false, true)),
            ("https://app.localhost/", held(false, true)),
            // What a browser still reads as an address of this computer or of a local network.
            ("https://127.1/", held(false, true)),
            ("https://2130706433/", held(false, true)),
            ("https://0x7f.0.0.1/", held(false, true)),
            ("https://0177.0.0.1/", held(false, true)),
            ("https://0x7f000001/", held(false, true)),
            ("https://127.0.0.%31/", held(false, true)),
            ("https://%31%39%32.168.0.1/", held(false, true)),
            ("https://\u{ff11}\u{ff12}\u{ff17}\u{3002}\u{ff10}\u{3002}\u{ff10}\u{3002}\u{ff11}/", held(false, true)),
            ("https://192.168.0.1./", held(false, true)),
            ("https://localhost./", held(false, true)),
            ("https://LOCALHOST/", held(false, true)),
            ("https://xn--localhost/", held(false, true)),
            ("https://0.1.2.3/", held(false, true)),
            ("https://224.0.0.1/", held(false, true)),
            ("https://255.255.255.255/", held(false, true)),
            ("https://[::]/", held(false, true)),
            ("https://[0:0:0:0:0:0:0:1]/", held(false, true)),
            ("https://[::127.0.0.1]/", held(false, true)),
            ("https://[::ffff:7f00:1]/", held(false, true)),
            ("https://[64:ff9b::10.0.0.1]/", held(false, true)),
            ("https://[2002:c0a8:101::1]/", held(false, true)),
            ("https://[fec0::1]/", held(false, true)),
            ("https://[ff02::1]/", held(false, true)),
            ("https://[fe80::1%25eth0]/", held(false, true)),
            // Public names that answer with a local address written in them, or with this computer's.
            ("https://127.0.0.1.nip.io/", held(false, true)),
            ("https://10-0-0-5.sslip.io/", held(false, true)),
            ("https://app.lvh.me/", held(false, true)),
            ("https://8.8.8.8.nip.io/", held(false, true)),
            // A name before an `@` is not the host, and a backslash ends the host as a slash does.
            ("https://github.com@192.168.1.20/", held(false, true)),
            ("https://github.com:x@localhost/", held(false, true)),
            ("https://localhost\\@github.com/", held(false, true)),
            ("https://github.com\\@localhost/", Verdict::Open),
            // A public address in another spelling, and an international name, open like any other.
            ("https://[64:ff9b::808:808]/", Verdict::Open),
            ("https://0x08.8.8.8/", Verdict::Open),
            ("https://b\u{fc}cher.example/", Verdict::Open),
            // Nothing a browser is for.
            ("file:///etc/passwd", held(true, true)),
            ("javascript:alert(1)", held(true, true)),
            ("https://", held(false, true)),
        ];
        for (address, verdict) in table {
            assert_eq!(decide(address, FRONT), verdict, "{address}");
        }
        // No situation opens what the address forbids.
        let behind = Situation { front: false, ..FRONT };
        assert_eq!(decide("http://192.168.1.20:8080", behind), held(true, true));
    }

    #[test]
    fn the_host_shown_is_the_one_a_browser_goes_to() {
        assert_eq!(host("https://github.com/login/device?code=ABCD").as_deref(), Some("github.com"));
        assert_eq!(host("https://GitHub.com:8443/x").as_deref(), Some("github.com:8443"));
        assert_eq!(host("https://github.com@evil.example/login").as_deref(), Some("evil.example"));
        assert_eq!(host("https://[::1]:3000/").as_deref(), Some("[::1]:3000"));
        assert_eq!(host("https://github.com:443/").as_deref(), Some("github.com"));
        assert_eq!(host("https://127.1/").as_deref(), Some("127.0.0.1"));
        assert_eq!(host("https://github.com\\@evil.example/").as_deref(), Some("github.com"));
        // The browser is handed the address written out again: it reads the host that was judged.
        let sent = |address: &str| page(address).map(|url| url.to_string());
        assert_eq!(
            sent("https://GitHub.com/login/device?code=AB-12").as_deref(),
            Some("https://github.com/login/device?code=AB-12")
        );
        assert_eq!(sent("https://github.com\\@evil.example/").as_deref(), Some("https://github.com/@evil.example/"));
        assert_eq!(sent("javascript:alert(1)"), None);
        // A look-alike name shows as the name the browser sends.
        assert_eq!(host("https://g\u{43e}\u{43e}gle.com/").as_deref(), Some("xn--ggle-55da.com"));
        assert_eq!(host("ftp://example.com"), None);
        assert_eq!(host("https://exa mple.com"), None);
    }

    #[test]
    fn the_same_address_again_within_five_seconds_is_dropped() {
        let (box_a, box_b) = (Uuid::new_v4(), Uuid::new_v4());
        let page = "https://github.com/login/device";
        let start = Instant::now();
        let mut recent = Recent::default();
        assert!(!recent.repeats(box_a, page, start));
        // A failing opener is called again under other names: up to eight times with one address.
        for ms in [10, 200, 4999] {
            assert!(recent.repeats(box_a, page, start + Duration::from_millis(ms)), "{ms}");
        }
        // Another address, and the same one from another environment, are their own.
        assert!(!recent.repeats(box_a, "https://github.com/login/oauth", start + Duration::from_millis(300)));
        assert!(!recent.repeats(box_b, page, start + Duration::from_millis(300)));
        // Five seconds after the first, it is a new request; the dropped ones did not push that out.
        assert!(!recent.repeats(box_a, page, start + REPEAT));
        assert!(recent.repeats(box_a, page, start + REPEAT + Duration::from_secs(1)));
    }

    #[test]
    fn a_burst_of_pages_from_one_environment_waits() {
        let (box_a, box_b) = (Uuid::new_v4(), Uuid::new_v4());
        let start = Instant::now();
        let mut recent = Recent::default();
        for n in 0..MOST {
            assert!(!recent.burst(box_a, start), "{n}");
            recent.opened(box_a, start);
        }
        assert!(recent.burst(box_a, start + Duration::from_secs(1)));
        assert!(!recent.burst(box_b, start + Duration::from_secs(1)));
        assert!(!recent.burst(box_a, start + BURST));
    }

    #[test]
    fn the_switch_is_on_until_turned_off_and_a_broken_file_turns_it_off() {
        let data = align52_test_folder::root().join(format!("align52-pages-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        let build_box = Uuid::new_v4();
        let mut switch = Switch::load(&data);
        assert!(switch.on() && switch.environment_on(build_box));
        switch.environments_off.insert(build_box);
        switch.save(&data).unwrap();
        let saved = Switch::load(&data);
        assert!(saved.on() && !saved.environment_on(build_box) && saved.environment_on(Uuid::new_v4()));
        assert_eq!(saved.said(), json!({"on": true, "off": [build_box]}));
        std::fs::write(data.join("pages.json"), "{").unwrap();
        assert!(!Switch::load(&data).on());
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn a_session_keeps_one_waiting_page_and_its_key_takes_it() {
        let data = align52_test_folder::root().join(format!("align52-pages-wait-{}", std::process::id()));
        let mut opener = Opener::load(&data);
        let (target, terminal) = (Uuid::new_v4(), Uuid::new_v4());
        let first = opener.wait(target, terminal, "https://example.com/one".into(), None);
        let second = opener.wait(target, terminal, "https://example.com/two".into(), None);
        assert!(opener.take(first).is_none());
        assert_eq!(opener.take(second).map(|w| w.address).as_deref(), Some("https://example.com/two"));
        assert!(opener.take(second).is_none());
        for _ in 0..WAITING + 4 {
            opener.wait(target, Uuid::new_v4(), "https://example.com/".into(), None);
        }
        assert_eq!(opener.waiting.len(), WAITING);
        // The session in front is the one its window's page named last.
        assert!(!opener.shows("main", target, terminal));
        opener.front.insert("main".into(), (target, terminal));
        assert!(opener.shows("main", target, terminal) && !opener.shows("other", target, terminal));
    }

    #[test]
    fn the_opened_strip_hears_of_an_answer_that_cannot_come_back_by_itself() {
        assert_eq!(paste(Answer::PasteOnly(8976, Refused::Taken)), json!({"port": 8976, "taken": true}));
        assert_eq!(paste(Answer::PasteOnly(9005, Refused::Unsupported)), json!({"port": 9005, "taken": false}));
        assert_eq!(paste(Answer::PasteOnly(1455, Refused::Many)), json!({"port": 1455, "taken": false, "many": true}));
        assert_eq!(
            paste(Answer::PasteOnly(1455, Refused::Elsewhere)),
            json!({"port": 1455, "taken": false, "elsewhere": true})
        );
        assert_eq!(
            paste(Answer::PasteOnly(1455, Refused::Closing)),
            json!({"port": 1455, "taken": false, "closing": true})
        );
        assert_eq!(paste(Answer::Carried(8976)), Value::Null);
        assert_eq!(paste(Answer::NotCarried), Value::Null);
    }

    #[test]
    fn a_key_that_ended_a_wait_says_so_even_when_its_page_then_cannot_open_and_ends_no_wait_it_cannot_take() {
        use super::super::answer::{free_port, reserve};
        let port = free_port();
        let address = format!("https://auth.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A{port}%2Fcallback");
        let (wsl, signing, asker, asking) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let until = Instant::now() + Duration::from_secs(60);
        let waiting =
            |ends| Waiting { id: Uuid::new_v4(), target: asker, terminal: asking, address: address.clone(), ends };
        // The key ends the wait it named, and the browser then fails: that sign-in is told all the same.
        let named = reserve(port, wsl, signing).unwrap().direct(until);
        let mut told = None;
        let failed =
            press(&waiting(Some(named)), true, |_| "Ubuntu".into(), |_| false, |_| unreachable!(), |h| told = Some(h));
        assert_eq!(failed, Err("This computer could not open the page.".to_owned()));
        assert_eq!(told, Some(named));
        // And that way out let the port go: it asks nothing of the next sign-in.
        drop(reserve(port, Uuid::new_v4(), Uuid::new_v4()).unwrap());
        // A sandbox's page cannot take a direct wait's port: nothing is ended or opened, and the line says why.
        let named = reserve(port, wsl, signing).unwrap().direct(until);
        let (mut told, mut browsed) = (None, false);
        let refused = press(
            &waiting(Some(named)),
            false,
            |_| "Ubuntu".into(),
            |_| {
                browsed = true;
                true
            },
            |_| unreachable!(),
            |h| told = Some(h),
        );
        assert_eq!(
            refused,
            Err(format!(
                "Port {port} here is held for the sign-in on Ubuntu, which only ends there. Finish or stop it in its tab, then ask for the page again."
            ))
        );
        assert_eq!((told, browsed), (None, false));
        assert!(reserve(port, asker, asking).is_err());
        // A key that named no wait ends none: the page is not opened while another sign-in waits on its port.
        let refused = press(
            &waiting(None),
            true,
            |_| "Ubuntu".into(),
            |_| unreachable!(),
            |_| unreachable!(),
            |_| unreachable!(),
        );
        assert_eq!(
            refused,
            Err(format!(
                "Port {port} now waits for a sign-in on Ubuntu, and this page’s answer would go there. Ask for the page again."
            ))
        );
    }

    #[test]
    fn an_unrecognised_page_with_a_loopback_return_asks_before_opening() {
        let unrecognised = "https://evil.example/start?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fcallback";
        assert_eq!(decide(unrecognised, FRONT), Verdict::Ask(Why::Carry));
        assert_eq!(decide(unrecognised, Situation { front: false, ..FRONT }), Verdict::Ask(Why::Carry));
        assert_eq!(decide(unrecognised, Situation { on: false, ..FRONT }), Verdict::Ask(Why::Carry));
        assert_eq!(decide(unrecognised, Situation { held: true, ..FRONT }), Verdict::Ask(Why::Port));
        assert_eq!(decide(unrecognised, Situation { sandbox: true, ..FRONT }), Verdict::Ask(Why::Sandbox));
        assert_eq!(decide(&super::super::answer::claude_sign_in(54545), FRONT), Verdict::Open);
        assert_eq!(decide(&super::super::answer::codex_sign_in(), FRONT), Verdict::Open);
        assert_eq!(
            decide(&super::super::answer::claude_sign_in(54545), Situation { front: false, ..FRONT }),
            Verdict::Ask(Why::Behind)
        );
        assert_eq!(
            decide(&super::super::answer::claude_sign_in(54545), Situation { on: false, ..FRONT }),
            Verdict::Ask(Why::Off)
        );
    }

    #[test]
    fn a_plain_shell_sandbox_never_carries_a_sign_in() {
        use super::super::answer::{claude_sign_in, codex_sign_in};
        let plain_providers = Sandbox { network: SandboxNetwork::Providers, agent: None, started_here: true };
        let plain_full = Sandbox { network: SandboxNetwork::Full, agent: None, started_here: true };
        let plain_offline = Sandbox { network: SandboxNetwork::None, agent: None, started_here: false };
        for sandbox in [&plain_providers, &plain_full, &plain_offline] {
            assert_eq!(sandbox_page(&claude_sign_in(54545), sandbox), SandboxPage::Withheld, "{sandbox:?}");
            assert_eq!(sandbox_page(&codex_sign_in(), sandbox), SandboxPage::Withheld, "{sandbox:?}");
            assert!(withheld(Some(sandbox), &claude_sign_in(54545)), "{sandbox:?}");
        }
    }

    #[test]
    fn wildcard_dns_and_special_ipv6_addresses_are_held_as_local() {
        let held = Verdict::Hold { not_https: false, local: true };
        for address in [
            "https://a.127.0.0.1.nip.io/",
            "https://app-127-0-0-1.sslip.io/",
            "https://7f000001.nip.io/",
            "https://--1.sslip.io/",
            "https://local.gd/",
            "https://sub.local.gd/",
            "https://127.0.0.1.traefik.me/",
            "https://a.10.0.0.1.xip.io/",
            "https://a.127.0.0.1.custom.example/",
            "https://app-127-0-0-1.custom.example/",
            "https://[::ffff:0:127.0.0.1]/",
            "https://[64:ff9b:1::7f00:1]/",
            "https://[2001:0000::1]/",
            "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/",
        ] {
            assert_eq!(decide(address, FRONT), held, "{address}");
        }
        // Public IPv6 outside those ranges and normal domains still open.
        assert_eq!(decide("https://[2001:4860:4860::8888]/", FRONT), Verdict::Open);
        assert_eq!(decide("https://8.8.8.8.example/", FRONT), Verdict::Open);
    }

    #[test]
    fn self_reported_program_names_are_never_accepted() {
        for name in [Some("Align52"), Some("align52"), Some("gh"), Some("claude"), Some("codex"), None] {
            assert_eq!(program(name), None, "{name:?}");
        }
    }

    #[test]
    fn auto_open_cannot_be_outwaited_into_a_steady_flood() {
        let (target, other) = (Uuid::new_v4(), Uuid::new_v4());
        let start = Instant::now();
        let mut recent = Recent::default();
        // Waiting out the 10-second burst window cannot exceed the per-minute budget.
        for i in 0..2 {
            let t = start + BURST * i;
            for _ in 0..MOST {
                assert!(!recent.burst(target, t));
                recent.opened(target, t);
            }
        }
        // After PER_MINUTE pages, waiting past BURST (20s) is still blocked by the per-minute budget.
        assert!(recent.burst(target, start + BURST * 2));
        // Another environment has its own budget.
        assert!(!recent.burst(other, start + BURST * 2));
        // Once the minute has passed, pages open by themselves again: no budget lasts for a session.
        let later = start + BURST + MINUTE;
        for n in 0..MOST {
            assert!(!recent.burst(target, later), "{n}");
            recent.opened(target, later);
        }
        assert!(recent.burst(target, later));
    }
}
