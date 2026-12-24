//! Reading an agent's own session file from where the last reading stopped
//! (“Usage”). Counts and the labels an agent records for delegated work are kept:
//! a line is parsed only when it holds a record that counts, the text of a
//! message is skipped unread, and nothing of it is kept. A line still being
//! written is left for the next reading. Fields are read by name, unknown
//! ones are ignored, and a record without its counts is counted as missing
//! rather than as zero.

use align52_proto::{LimitKind, LimitSource, LimitState, Time, Tokens, UsageLimit};
use memchr::memmem;
use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// The agents whose own files the service reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Claude,
    Codex,
    Agy,
}

impl Kind {
    pub const ALL: [Kind; 3] = [Kind::Claude, Kind::Codex, Kind::Agy];

    pub fn id(self) -> &'static str {
        match self {
            Kind::Claude => "claude",
            Kind::Codex => "codex",
            Kind::Agy => "agy",
        }
    }

    pub fn of(id: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.id() == id)
    }

    /// The counters as this agent records them; the others are unknown.
    pub fn tokens(self, c: &Count) -> Tokens {
        let reasoning_apart = matches!(self, Kind::Codex);
        Tokens {
            input: Some(c.input),
            output: Some(c.output),
            cache_read: Some(c.cache_read),
            cache_write: (self != Kind::Agy).then_some(c.cache_write),
            reasoning: reasoning_apart.then_some(c.reasoning),
            total: c.total,
        }
    }
}

/// Counters of one record, a delta or a sum. `input` is input not read
/// from a cache.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Count {
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub cache_read: u64,
    #[serde(default)]
    pub cache_write: u64,
    #[serde(default)]
    pub reasoning: u64,
    #[serde(default)]
    pub total: u64,
}

impl Count {
    fn each(self, other: Count, f: impl Fn(u64, u64) -> u64) -> Count {
        Count {
            input: f(self.input, other.input),
            output: f(self.output, other.output),
            cache_read: f(self.cache_read, other.cache_read),
            cache_write: f(self.cache_write, other.cache_write),
            reasoning: f(self.reasoning, other.reasoning),
            total: f(self.total, other.total),
        }
    }
    pub fn max(self, other: Count) -> Count {
        self.each(other, u64::max)
    }
    pub fn minus(self, other: Count) -> Count {
        self.each(other, u64::saturating_sub)
    }
    pub fn plus(self, other: Count) -> Count {
        self.each(other, u64::saturating_add)
    }
    pub fn is_zero(&self) -> bool {
        *self == Count::default()
    }
}

/// What the service keeps of one file between readings.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Follow {
    pub agent: String,
    /// The byte after the last whole line read.
    #[serde(default)]
    pub offset: u64,
    /// The agent's id of the session the file belongs to.
    #[serde(default)]
    pub session: Option<String>,
    /// The file is a sub-agent's, counted in `session`.
    #[serde(default)]
    pub sub_agent: bool,
    /// Its own id where it is a sub-agent's thread or file.
    #[serde(default)]
    pub tag: Option<String>,
    /// The child thread's recorded description, name or kind.
    #[serde(default)]
    pub label: Option<String>,
    /// Codex records the delegated task in its parent's spawn event.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub assignments: HashMap<String, String>,
    #[serde(default)]
    pub labels_read: bool,
    #[serde(default)]
    pub sidecar_stamp: Option<std::time::SystemTime>,
    #[serde(default)]
    pub folder: Option<String>,
    /// The turn the next counted record belongs to.
    #[serde(default)]
    pub turn: Option<String>,
    /// The model the next counted record used, where records do not say.
    #[serde(default)]
    pub model: Option<String>,
    /// Codex: its running total so far.
    #[serde(default)]
    pub total: Option<Count>,
    /// Codex: the file writes a record per response, which then counts
    /// instead of the running total.
    #[serde(default)]
    pub responses: bool,
    /// Antigravity: the last step counted.
    #[serde(default)]
    pub step: Option<i64>,
    /// When it was last read, in milliseconds since 1970.
    #[serde(default)]
    pub read: u64,
}

/// Turns are kept in parts of this many milliseconds, so that a turn that
/// runs past midnight counts on each day by the time of its records in
/// every time zone, whose offsets are all whole quarter hours.
pub const PART: u64 = 15 * 60_000;

/// What one turn on one model added in a reading, in one [`PART`] of time.
#[derive(Clone, Debug, PartialEq)]
pub struct Turn {
    pub key: String,
    pub time: u64,
    pub end: u64,
    pub model: Option<String>,
    pub sub_agent: bool,
    pub count: Count,
}

/// What a reading of one file found.
#[derive(Debug, Default)]
pub struct FileRead {
    pub follow: Follow,
    pub turns: Vec<Turn>,
    /// Claude Code: the largest counts of the messages this reading changed.
    pub seen: Vec<(String, Count)>,
    /// Codex: the account's plan and its windows, the latest per name.
    pub plan: Option<String>,
    pub limits: Vec<UsageLimit>,
    /// Claude Code: its own estimate of the session's cost, the latest.
    pub cost: Option<f64>,
    /// Records that should have named their counts and did not.
    pub missing: u64,
    pub bytes: u64,
}

impl FileRead {
    fn add(&mut self, base: &str, time: u64, model: Option<String>, count: Count) {
        let key = format!("{base}|{}@{}", model.as_deref().unwrap_or(""), time / PART);
        let sub_agent = self.follow.sub_agent;
        match self.turns.iter_mut().find(|t| t.key == key) {
            Some(t) => {
                t.count = t.count.plus(count);
                t.time = t.time.min(time);
                t.end = t.end.max(time);
            }
            None => self.turns.push(Turn {
                key,
                time,
                end: time,
                model,
                sub_agent,
                count,
            }),
        }
    }

    fn turn_base(&self) -> String {
        let turn = self.follow.turn.as_deref().unwrap_or("start");
        match (&self.follow.tag, self.follow.sub_agent) {
            (Some(tag), true) => format!("{tag}:{turn}"),
            _ => turn.into(),
        }
    }

    fn limit(&mut self, limits: Vec<UsageLimit>) {
        merge(&mut self.limits, limits);
    }
}

/// The limit a Codex window belongs to: its name up to the comma.
fn limit_id(name: &str) -> &str {
    name.split(", ").next().unwrap_or(name)
}

/// Adds `newer` windows to `windows`, each replacing an older reading of
/// the same window. A Codex snapshot says every window of its limit, so the
/// windows of that limit it no longer names go.
pub fn merge(windows: &mut Vec<UsageLimit>, newer: Vec<UsageLimit>) {
    for l in &newer {
        if l.source == LimitSource::Rollout {
            windows.retain(|o| {
                !(o.source == l.source && limit_id(&o.name) == limit_id(&l.name) && o.read < l.read)
            });
        }
    }
    for l in newer {
        match windows
            .iter_mut()
            .find(|o| o.kind == l.kind && o.name == l.name)
        {
            Some(o) if l.read >= o.read => *o = l,
            Some(_) => {}
            None => windows.push(l),
        }
    }
}

/// Milliseconds since 1970 of an RFC 3339 time; zero when it is not one.
pub fn millis(text: Option<&str>) -> u64 {
    text.and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
        .and_then(|t| u64::try_from(t.unix_timestamp_nanos() / 1_000_000).ok())
        .unwrap_or(0)
}

fn has(line: &[u8], needle: &[u8]) -> bool {
    memmem::find(line, needle).is_some()
}

fn sidecar_stamp(path: &Path) -> Option<std::time::SystemTime> {
    path.with_extension("meta.json")
        .metadata()
        .ok()?
        .modified()
        .ok()
}

pub fn labels_changed(kind: Kind, path: &Path, f: &Follow) -> bool {
    match kind {
        Kind::Claude if f.sub_agent => !f.labels_read || sidecar_stamp(path) != f.sidecar_stamp,
        Kind::Codex => !f.labels_read,
        _ => false,
    }
}

fn first_label<'a>(fields: impl IntoIterator<Item = Option<&'a str>>) -> Option<String> {
    fields
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(str::to_owned)
}

#[derive(Deserialize)]
struct ClaudeSubAgent {
    description: Option<String>,
    name: Option<String>,
    #[serde(rename = "agentType")]
    kind: Option<String>,
}

/// Reads `path` from `follow.offset` to its current end. `seen` holds the
/// largest counts of the Claude Code messages read before; it is updated.
/// A file shorter than the offset was replaced and is read from its start,
/// where what was counted before is not counted again.
pub fn read(
    kind: Kind,
    path: &Path,
    follow: Follow,
    seen: &mut HashMap<String, Count>,
    now: u64,
) -> io::Result<FileRead> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut out = FileRead {
        follow,
        ..Default::default()
    };
    out.follow.agent = kind.id().into();
    out.follow.read = now;
    if out.follow.session.is_none() {
        identify(kind, path, &mut out.follow);
    }
    if len < out.follow.offset {
        out.follow.offset = 0;
    }
    if kind == Kind::Claude && out.follow.sub_agent && labels_changed(kind, path, &out.follow) {
        let stamp = sidecar_stamp(path);
        if let Some(meta) = std::fs::File::open(path.with_extension("meta.json"))
            .ok()
            .and_then(|f| serde_json::from_reader::<_, ClaudeSubAgent>(BufReader::new(f)).ok())
        {
            out.follow.label = first_label([
                meta.description.as_deref(),
                meta.name.as_deref(),
                meta.kind.as_deref(),
            ]);
            out.follow.sidecar_stamp = stamp;
        } else if stamp.is_none() {
            out.follow.label = None;
            out.follow.sidecar_stamp = None;
        }
    }
    // Upgrade an existing cursor without replaying token counts. Only the spawn events
    // and the thread's own header can supply labels, even in a fork with copied history.
    if kind == Kind::Codex && !out.follow.labels_read && out.follow.offset > 0 {
        let mut lines = BufReader::new((&mut file).take(out.follow.offset));
        let mut line = Vec::new();
        while lines.read_until(b'\n', &mut line)? > 0 {
            codex_labels(&line, &mut out.follow);
            line.clear();
        }
    }
    out.follow.labels_read = true;
    file.seek(SeekFrom::Start(out.follow.offset))?;
    let mut lines = BufReader::with_capacity(256 << 10, file.take(len - out.follow.offset));
    let mut line = Vec::new();
    let mut changed = HashMap::new();
    loop {
        line.clear();
        let n = lines.read_until(b'\n', &mut line)?;
        if n == 0 || line.last() != Some(&b'\n') {
            break;
        }
        out.follow.offset += n as u64;
        out.bytes += n as u64;
        match kind {
            Kind::Claude => claude(&line, &mut out, seen, &mut changed),
            Kind::Codex => codex(&line, &mut out),
            Kind::Agy => agy(&line, &mut out),
        }
    }
    out.seen = changed.into_iter().collect();
    Ok(out)
}

/// The session a file belongs to, from where the agent keeps it.
fn identify(kind: Kind, path: &Path, f: &mut Follow) {
    let name = |p: Option<&Path>| {
        p.and_then(Path::file_name)
            .and_then(|n| n.to_str())
            .map(str::to_owned)
    };
    let stem = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned);
    match kind {
        // `<project>/<session>.jsonl`, `<project>/<session>/subagents/agent-<id>.jsonl`
        Kind::Claude => {
            let parent = path.parent();
            if name(parent).as_deref() == Some("subagents") {
                f.session = name(parent.and_then(Path::parent));
                f.sub_agent = true;
                f.tag = stem;
            } else {
                f.session = stem;
            }
        }
        // `brain/<conversation>/.system_generated/logs/transcript.jsonl`
        Kind::Agy => f.session = name(path.ancestors().nth(3)),
        // `session-state/<session>/events.jsonl`
        // Its first `session_meta` names it.
        Kind::Codex => {}
    }
}

#[derive(Deserialize)]
struct ClaudeRecord {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(rename = "promptId", default)]
    prompt: Option<String>,
    #[serde(rename = "isMeta", default)]
    meta: Option<bool>,
    #[serde(rename = "sourceToolAssistantUUID", default)]
    tool: Option<IgnoredAny>,
    #[serde(rename = "toolUseResult", default)]
    result: Option<IgnoredAny>,
    #[serde(default)]
    message: Option<ClaudeMessage>,
    #[serde(rename = "totalCostUSD", default)]
    cost: Option<f64>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize)]
struct ClaudeUsage {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
}

/// Claude Code writes one record per content block of an API message, each
/// with the message's id and usage, and can write a message again later
/// with zero usage. Each id counts once, with its largest counts.
fn claude(
    line: &[u8],
    out: &mut FileRead,
    seen: &mut HashMap<String, Count>,
    changed: &mut HashMap<String, Count>,
) {
    if !(has(line, br#""type":"assistant""#)
        || has(line, br#""type":"user""#)
        || has(line, br#""type":"cost-state""#))
    {
        return;
    }
    let Ok(r) = serde_json::from_slice::<ClaudeRecord>(line) else {
        return;
    };
    match r.kind.as_str() {
        // A prompt starts a turn; a tool's result or a note of Claude Code's own does not.
        "user" if r.tool.is_none() && r.result.is_none() && r.meta != Some(true) => {
            if let Some(prompt) = r.prompt {
                out.follow.turn = Some(prompt);
            }
        }
        "cost-state" if !out.follow.sub_agent => out.cost = r.cost.or(out.cost),
        "assistant" => {
            let Some(m) = r.message else { return };
            if out.follow.folder.is_none() {
                out.follow.folder = r.cwd;
            }
            let (Some(id), Some(u)) = (m.id, m.usage) else {
                out.missing += 1;
                return;
            };
            let (Some(input), Some(output)) = (u.input_tokens, u.output_tokens) else {
                out.missing += 1;
                return;
            };
            let cache_read = u.cache_read_input_tokens.unwrap_or(0);
            let cache_write = u.cache_creation_input_tokens.unwrap_or(0);
            let count = Count {
                input,
                output,
                cache_read,
                cache_write,
                reasoning: 0,
                total: input
                    .saturating_add(output)
                    .saturating_add(cache_read)
                    .saturating_add(cache_write),
            };
            let before = seen.get(&id).copied().unwrap_or_default();
            let largest = before.max(count);
            let delta = largest.minus(before);
            if delta.is_zero() {
                return;
            }
            seen.insert(id.clone(), largest);
            changed.insert(id, largest);
            // Claude Code's own notes carry a model in angle brackets.
            let model = m.model.filter(|m| !m.starts_with('<'));
            if model.is_some() {
                out.follow.model.clone_from(&model);
            }
            let base = out.turn_base();
            let model = model.or_else(|| out.follow.model.clone());
            out.add(&base, millis(r.timestamp.as_deref()), model, delta);
        }
        _ => {}
    }
}

#[derive(Deserialize)]
struct CodexRecord {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    payload: Option<CodexPayload>,
}

#[derive(Deserialize)]
struct CodexPayload {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    parent_thread_id: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    model: Option<Value>,
    #[serde(default)]
    turn_id: Option<String>,
    #[serde(default)]
    usage: Option<CodexUsage>,
    #[serde(default)]
    info: Option<CodexInfo>,
    #[serde(default)]
    rate_limits: Option<Value>,
}

#[derive(Deserialize)]
struct CodexInfo {
    #[serde(default)]
    total_token_usage: Option<CodexUsage>,
}

#[derive(Deserialize)]
struct CodexUsage {
    input_tokens: Option<u64>,
    cached_input_tokens: Option<u64>,
    cache_write_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    reasoning_output_tokens: Option<u64>,
    total_tokens: Option<u64>,
}

impl CodexUsage {
    /// With `input` the input not read from a cache. None without its counts.
    fn count(&self) -> Option<Count> {
        let (input, output, total) = (self.input_tokens?, self.output_tokens?, self.total_tokens?);
        let cache_read = self.cached_input_tokens.unwrap_or(0);
        let cache_write = self.cache_write_input_tokens.unwrap_or(0);
        Some(Count {
            input: input.saturating_sub(cache_read).saturating_sub(cache_write),
            output,
            cache_read,
            cache_write,
            reasoning: self.reasoning_output_tokens.unwrap_or(0),
            total,
        })
    }
}

/// Extract only a spawn's assignment and the child's own header fields. A fork may
/// also carry an ancestor's header, which cannot name this child.
fn codex_labels(line: &[u8], f: &mut Follow) {
    let spawn = has(line, br#""type":"collab_agent_spawn_end""#);
    if !spawn && !(f.sub_agent && has(line, br#""type":"session_meta""#)) {
        return;
    }
    #[derive(Deserialize)]
    struct LabelRecord {
        #[serde(rename = "type")]
        kind: String,
        payload: LabelPayload,
    }
    #[derive(Deserialize)]
    struct LabelPayload {
        #[serde(rename = "type")]
        kind: Option<String>,
        id: Option<String>,
        receiver_thread_id: Option<String>,
        prompt: Option<String>,
        agent_nickname: Option<String>,
        agent_role: Option<String>,
        source: Option<Value>,
    }
    // A session source may also be a string ("cli", for example).
    let Ok(r) = serde_json::from_slice::<LabelRecord>(line) else {
        return;
    };
    let p = r.payload;
    if r.kind == "event_msg" && p.kind.as_deref() == Some("collab_agent_spawn_end") {
        if let (Some(id), Some(task)) = (p.receiver_thread_id, first_label([p.prompt.as_deref()])) {
            f.assignments.insert(id, task);
        }
    } else if r.kind == "session_meta" && f.sub_agent && p.id == f.tag {
        let spawn = p
            .source
            .as_ref()
            .and_then(|s| s.get("subagent"))
            .and_then(|s| s.get("thread_spawn"));
        f.label = first_label([
            p.agent_nickname.as_deref(),
            spawn.and_then(|s| s["agent_nickname"].as_str()),
            p.agent_role.as_deref(),
            spawn.and_then(|s| s["agent_role"].as_str()),
        ]);
    }
}

/// Codex 0.172 writes a `token_usage_record` per model response, before the
/// `token_count` that adds it to its running total. These records count,
/// each once: the running total leaves out the response that compacts a
/// thread, and a sum of the `last_token_usage` of the `token_count`s counts
/// a repeated one twice. A file without them, from an earlier Codex, counts
/// by its running total. A spawned thread keeps its own file, whose first
/// `session_meta` names it, its parent and the session it belongs to.
fn codex(line: &[u8], out: &mut FileRead) {
    if has(line, br#""type":"collab_agent_spawn_end""#) {
        codex_labels(line, &mut out.follow);
        return;
    }
    let wanted: [&[u8]; 5] = [
        br#""type":"session_meta""#,
        br#""type":"turn_context""#,
        br#""type":"task_started""#,
        br#""type":"token_count""#,
        br#""type":"token_usage_record""#,
    ];
    if !wanted.iter().any(|w| has(line, w)) {
        return;
    }
    let Ok(r) = serde_json::from_slice::<CodexRecord>(line) else {
        return;
    };
    let Some(p) = r.payload else { return };
    let f = &mut out.follow;
    match (r.kind.as_str(), p.kind.as_deref()) {
        ("session_meta", _) if f.session.is_none() => {
            let id = p.id.clone();
            let root = p.session_id.or_else(|| p.id.clone());
            f.sub_agent = p.parent_thread_id.is_some() || (root.is_some() && root != id);
            f.session = root;
            f.tag = id;
            f.folder = p.cwd;
            codex_labels(line, f);
        }
        ("turn_context", _) => {
            if let Some(model) = p.model.as_ref().and_then(Value::as_str) {
                f.model = Some(model.into());
            }
            if p.turn_id.is_some() {
                f.turn = p.turn_id;
            }
        }
        ("event_msg", Some("task_started")) if p.turn_id.is_some() => f.turn = p.turn_id,
        ("token_usage_record", _) => {
            f.responses = true;
            if p.turn_id.is_some() {
                f.turn = p.turn_id;
            }
            let Some(count) = p.usage.as_ref().and_then(CodexUsage::count) else {
                out.missing += 1;
                return;
            };
            let base = out.turn_base();
            let model = out.follow.model.clone();
            out.add(&base, millis(r.timestamp.as_deref()), model, count);
        }
        ("event_msg", Some("token_count")) => {
            let time = millis(r.timestamp.as_deref());
            if let Some(limits) = p.rate_limits.as_ref().filter(|l| l.is_object()) {
                let (plan, windows) = codex_limits(limits, Time::new(time).unwrap_or(Time::ZERO));
                if plan.is_some() {
                    out.plan = plan;
                }
                out.limit(windows);
            }
            let Some(total) = p.info.and_then(|i| i.total_token_usage) else {
                return;
            };
            let Some(count) = total.count() else {
                if !out.follow.responses {
                    out.missing += 1;
                }
                return;
            };
            let before = out.follow.total.unwrap_or_default();
            let delta = count.minus(before);
            out.follow.total = Some(before.max(count));
            if delta.is_zero() || out.follow.responses {
                return;
            }
            let base = out.turn_base();
            let model = out.follow.model.clone();
            out.add(&base, time, model, delta);
        }
        _ => {}
    }
}

/// The windows of one Codex rate-limit snapshot, keyed by its `limit_id`.
/// A snapshot that reports windows and not a five-hour or a weekly one says
/// that the account has none.
pub fn codex_limits(limits: &Value, read: Time) -> (Option<String>, Vec<UsageLimit>) {
    let name = limits["limit_id"].as_str().unwrap_or("codex");
    let mut out = vec![];
    for slot in ["primary", "secondary"] {
        let w = &limits[slot];
        let Some(percent) = w["used_percent"].as_f64() else {
            continue;
        };
        let minutes = w["window_minutes"].as_u64();
        let kind = match minutes {
            Some(300) => LimitKind::FiveHour,
            Some(10080) => LimitKind::Weekly,
            _ => LimitKind::Other,
        };
        let name = match (kind, minutes) {
            (LimitKind::Other, Some(m)) => format!("{name}, {m} minutes"),
            (LimitKind::Other, None) => format!("{name}, {slot}"),
            _ => name.into(),
        };
        let resets = w["resets_at"]
            .as_u64()
            .and_then(|s| s.checked_mul(1000))
            .and_then(Time::new);
        out.push(UsageLimit {
            kind,
            name,
            state: LimitState::Used { percent, resets },
            read,
            source: LimitSource::Rollout,
            elsewhere: None,
        });
    }
    if !out.is_empty() {
        for kind in [LimitKind::FiveHour, LimitKind::Weekly] {
            if !out.iter().any(|l| l.kind == kind) {
                out.push(UsageLimit {
                    kind,
                    name: name.into(),
                    state: LimitState::Absent,
                    read,
                    source: LimitSource::Rollout,
                    elsewhere: None,
                });
            }
        }
    }
    let plan = limits["plan_type"].as_str().map(str::to_owned);
    (plan, out)
}

#[derive(Deserialize)]
struct AgyRecord {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    step_index: Option<i64>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_tokens: Option<u64>,
}

/// Antigravity writes a `PLANNER_RESPONSE` step per generation, with its
/// counts when the generation reported them. Its transcript can miss a
/// generation that its own database holds.
fn agy(line: &[u8], out: &mut FileRead) {
    if !(has(line, br#""type":"PLANNER_RESPONSE""#) || has(line, br#""type":"USER_INPUT""#)) {
        return;
    }
    let Ok(r) = serde_json::from_slice::<AgyRecord>(line) else {
        return;
    };
    let step = r.step_index;
    if step.is_some() && out.follow.step.is_some() && step <= out.follow.step {
        return;
    }
    match r.kind.as_str() {
        "USER_INPUT" => {
            out.follow.turn = step.map(|s| s.to_string());
            out.follow.step = step.or(out.follow.step);
        }
        "PLANNER_RESPONSE" => {
            out.follow.step = step.or(out.follow.step);
            // A step that called a tool without a generation of its own names no counts.
            let (Some(input), Some(output)) = (r.input_tokens, r.output_tokens) else {
                return;
            };
            let cache_read = r.cache_read_tokens.unwrap_or(0);
            let count = Count {
                input,
                output,
                cache_read,
                total: input.saturating_add(output).saturating_add(cache_read),
                ..Default::default()
            };
            if r.model.is_some() {
                out.follow.model.clone_from(&r.model);
            }
            let base = out.turn_base();
            let model = r.model.or_else(|| out.follow.model.clone());
            out.add(&base, millis(r.created_at.as_deref()), model, count);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn file(dir: &Path, name: &str, text: &str) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn total(r: &FileRead) -> u64 {
        r.turns.iter().map(|t| t.count.total).sum()
    }

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("tt-usage-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    const PROMPT: &str = r#"{"type":"user","promptId":"p1","timestamp":"2026-11-30T10:00:00Z","message":{"role":"user","content":"words"}}"#;

    fn assistant(id: &str, model: &str, i: u64, o: u64, cr: u64, cw: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"2026-11-30T10:00:01Z","cwd":"/w/p","message":{{"id":"{id}","model":"{model}","content":[{{"type":"text","text":"words"}}],"usage":{{"input_tokens":{i},"output_tokens":{o},"cache_read_input_tokens":{cr},"cache_creation_input_tokens":{cw},"unknown_counter":7}}}},"newField":{{"a":1}}}}"#
        )
    }

    #[test]
    fn claude_counts_each_message_once_and_a_later_zero_replay_loses_nothing() {
        let d = dir("claude");
        let text = [
            PROMPT.to_owned(),
            assistant("m1", "claude-a", 10, 5, 100, 20),
            assistant("m1", "claude-a", 10, 5, 100, 20),
            r#"{"type":"user","promptId":"p1","sourceToolAssistantUUID":"u","toolUseResult":{},"message":{"content":[{"type":"tool_result"}]}}"#.into(),
            assistant("m2", "claude-a", 1, 2, 3, 4),
            assistant("m1", "<synthetic>", 0, 0, 0, 0),
        ]
        .join("\n")
            + "\n";
        let path = file(&d, "proj/s1.jsonl", &text);
        let mut seen = HashMap::new();
        let r = read(Kind::Claude, &path, Follow::default(), &mut seen, 1).unwrap();
        assert_eq!(total(&r), 135 + 10);
        assert_eq!(r.turns.len(), 1);
        assert_eq!(r.turns[0].model.as_deref(), Some("claude-a"));
        assert_eq!(r.follow.session.as_deref(), Some("s1"));
        assert_eq!(r.follow.folder.as_deref(), Some("/w/p"));
        assert_eq!(r.follow.offset, text.len() as u64);
        // The last record kept for m1 would have been the zero one.
        assert_eq!(seen["m1"].total, 135);
    }

    #[test]
    fn claude_resumes_from_its_offset_and_leaves_a_line_still_being_written() {
        let d = dir("resume");
        let first = format!("{PROMPT}\n{}\n", assistant("m1", "claude-a", 1, 1, 0, 0));
        let half = assistant("m2", "claude-a", 2, 2, 0, 0);
        let path = file(&d, "proj/s1.jsonl", &format!("{first}{}", &half[..40]));
        let mut seen = HashMap::new();
        let r = read(Kind::Claude, &path, Follow::default(), &mut seen, 1).unwrap();
        assert_eq!((total(&r), r.follow.offset), (2, first.len() as u64));
        // The rest of the line, a replay of m1 and a new prompt follow.
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        let next = r#"{"type":"user","promptId":"p2","message":{"content":"more"}}"#;
        write!(
            f,
            "{}\n{}\n{next}\n{}\n",
            &half[40..],
            assistant("m1", "claude-a", 1, 1, 0, 0),
            assistant("m3", "claude-b", 5, 0, 0, 0)
        )
        .unwrap();
        let again = read(Kind::Claude, &path, r.follow, &mut seen, 2).unwrap();
        assert_eq!(total(&again), 4 + 5);
        let keys: Vec<_> = again.turns.iter().map(|t| t.key.as_str()).collect();
        let part = millis(Some("2026-11-30T10:00:01Z")) / PART;
        assert_eq!(
            keys,
            [format!("p1|claude-a@{part}"), format!("p2|claude-b@{part}")]
        );
    }

    #[test]
    fn a_claude_sub_agent_file_counts_in_its_parent_session() {
        let d = dir("sub");
        let path = file(
            &d,
            "proj/s1/subagents/agent-a7.jsonl",
            &format!("{}\n", assistant("x", "claude-h", 3, 3, 0, 0)),
        );
        let sidecar = path.with_extension("meta.json");
        std::fs::write(
            &sidecar,
            r#"{"description":"Trace the counter","agentType":"Explore"}"#,
        )
        .unwrap();
        let r = read(
            Kind::Claude,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!(r.follow.session.as_deref(), Some("s1"));
        assert!(r.follow.sub_agent && r.turns[0].sub_agent);
        assert!(r.turns[0].key.starts_with("agent-a7:start|claude-h@"));
        assert_eq!(r.follow.label.as_deref(), Some("Trace the counter"));
        let mut old = r.follow;
        old.labels_read = false;
        std::fs::write(sidecar, r#"{"agentType":"Explore"}"#).unwrap();
        let upgraded = read(Kind::Claude, &path, old, &mut HashMap::new(), 2).unwrap();
        assert_eq!(upgraded.follow.label.as_deref(), Some("Explore"));
        assert!(upgraded.turns.is_empty());
    }

    #[test]
    fn a_claude_record_without_its_counts_is_missing_not_zero() {
        let d = dir("missing");
        let text = r#"{"type":"assistant","message":{"id":"m","model":"claude-a","usage":{"output_tokens":3}}}
{"type":"cost-state","totalCostUSD":1.25}
"#;
        let path = file(&d, "p/s.jsonl", text);
        let r = read(
            Kind::Claude,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!((r.missing, total(&r), r.cost), (1, 0, Some(1.25)));
    }

    fn token_count(total: [u64; 6], last: u64, limits: &str) -> String {
        let [i, c, w, o, r, t] = total;
        format!(
            r#"{{"timestamp":"2026-11-30T10:00:02Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{i},"cached_input_tokens":{c},"cache_write_input_tokens":{w},"output_tokens":{o},"reasoning_output_tokens":{r},"total_tokens":{t}}},"last_token_usage":{{"input_tokens":{last},"output_tokens":0,"total_tokens":{last}}}}},"rate_limits":{limits}}}}}"#
        )
    }

    #[test]
    fn codex_counts_its_running_total_not_the_sum_of_its_last_usage() {
        let d = dir("codex");
        let limits = r#"{"limit_id":"codex","plan_type":"pro","primary":{"used_percent":21.5,"window_minutes":10080,"resets_at":1800000000},"secondary":null}"#;
        let text = [
            r#"{"type":"session_meta","payload":{"id":"t1","session_id":"t1","cwd":"/w/p","base_instructions":"words"}}"#.to_owned(),
            r#"{"type":"turn_context","payload":{"turn_id":"a","model":"gpt-x"}}"#.into(),
            // `last_token_usage` says 900 twice; the totals say 100 more.
            token_count([100, 40, 0, 20, 5, 120], 900, limits),
            token_count([100, 40, 0, 20, 5, 120], 900, "null"),
            r#"{"type":"turn_context","payload":{"turn_id":"b","model":"gpt-y"}}"#.into(),
            token_count([180, 60, 10, 40, 9, 220], 900, r#"{"limit_id":"premium","primary":null,"secondary":null}"#),
        ]
        .join("\n")
            + "\n";
        let path = file(&d, "2026/11/30/rollout-x-t1.jsonl", &text);
        let r = read(
            Kind::Codex,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!(total(&r), 220);
        assert_eq!(
            r.turns[0].count,
            Count {
                input: 60,
                output: 20,
                cache_read: 40,
                cache_write: 0,
                reasoning: 5,
                total: 120
            }
        );
        assert!(r.turns[1].key.starts_with("b|gpt-y@"));
        assert_eq!(r.turns[1].count.input, 80 - 20 - 10);
        assert_eq!(r.follow.session.as_deref(), Some("t1"));
        assert!(!r.follow.sub_agent);
        assert_eq!(r.plan.as_deref(), Some("pro"));
        // The weekly window, and the five-hour window the snapshot says is not there.
        let five = r
            .limits
            .iter()
            .find(|l| l.kind == LimitKind::FiveHour)
            .unwrap();
        assert_eq!(five.state, LimitState::Absent);
        let week = r
            .limits
            .iter()
            .find(|l| l.kind == LimitKind::Weekly)
            .unwrap();
        assert_eq!(
            week.state,
            LimitState::Used {
                percent: 21.5,
                resets: Time::new(1_800_000_000_000)
            }
        );
        // A snapshot with no window adds none.
        assert_eq!(r.limits.len(), 2);
        // A later snapshot of the limit that no longer names a window drops it.
        let mut windows = r.limits.clone();
        let later = Time::new(1_900_000_000_000).unwrap();
        let (_, newer) = codex_limits(
            &serde_json::json!({"limit_id": "codex", "primary": {"used_percent": 2.0, "window_minutes": 300}}),
            later,
        );
        merge(&mut windows, newer);
        assert_eq!(windows.len(), 2);
        assert!(windows.iter().all(|w| w.read == later));
        assert_eq!(
            windows
                .iter()
                .find(|w| w.kind == LimitKind::Weekly)
                .unwrap()
                .state,
            LimitState::Absent
        );
    }

    #[test]
    fn codex_counts_each_response_record_once_with_the_compaction_its_total_leaves_out() {
        let d = dir("codexrecords");
        let record = |id: &str, i: u64, c: u64, o: u64| {
            format!(
                r#"{{"timestamp":"2026-11-30T10:00:03Z","type":"token_usage_record","payload":{{"turn_id":"a","response_id":"{id}","usage":{{"input_tokens":{i},"cached_input_tokens":{c},"cache_write_input_tokens":0,"output_tokens":{o},"reasoning_output_tokens":1,"total_tokens":{}}},"thread_token_usage":{{}}}}}}"#,
                i + o
            )
        };
        let text = [
            r#"{"type":"session_meta","payload":{"id":"t1","session_id":"t1"}}"#.to_owned(),
            // An earlier response, from before this Codex wrote records.
            token_count([50, 0, 0, 5, 0, 55], 55, "null"),
            record("r1", 100, 40, 20),
            token_count([150, 40, 0, 25, 1, 175], 120, "null"),
            // Repeated: its last usage again, its total unchanged.
            token_count([150, 40, 0, 25, 1, 175], 120, "null"),
            // The response that compacts the thread is in no running total.
            record("r2", 30, 0, 3),
            r#"{"type":"compacted","payload":{"compaction_response_id":"r2"}}"#.into(),
        ]
        .join("\n")
            + "\n";
        let path = file(&d, "r.jsonl", &text);
        let r = read(
            Kind::Codex,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!(total(&r), 55 + 120 + 33);
        assert!(r.follow.responses);
        let cached: u64 = r.turns.iter().map(|t| t.count.cache_read).sum();
        assert_eq!(cached, 40);
    }

    #[test]
    fn a_spawned_codex_thread_counts_in_its_root_session() {
        let d = dir("codexsub");
        let text = [
            r#"{"type":"session_meta","payload":{"id":"t2","session_id":"t1","parent_thread_id":"t1","agent_nickname":"Ada","cwd":"/w/p"}}"#.to_owned(),
            // The parent's own record, copied into the thread's file.
            r#"{"type":"session_meta","payload":{"id":"t1","session_id":"t1"}}"#.into(),
            token_count([10, 0, 0, 2, 0, 12], 12, "null"),
        ]
        .join("\n")
            + "\n";
        let path = file(&d, "rollout-t2.jsonl", &text);
        let r = read(
            Kind::Codex,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!(r.follow.session.as_deref(), Some("t1"));
        assert!(r.follow.sub_agent && r.turns[0].sub_agent);
        assert!(r.turns[0].key.starts_with("t2:start|@"));
        assert_eq!(r.follow.label.as_deref(), Some("Ada"));
        let mut old = r.follow;
        old.label = None;
        old.labels_read = false;
        let mut upgraded = read(Kind::Codex, &path, old, &mut HashMap::new(), 2).unwrap();
        assert!(upgraded.turns.is_empty());
        assert_eq!(upgraded.follow.label.as_deref(), Some("Ada"));
        codex(br#"{"type":"event_msg","payload":{"type":"collab_agent_spawn_end","receiver_thread_id":"t3","prompt":"Check the clock"}}"#, &mut upgraded);
        assert_eq!(upgraded.follow.assignments["t3"], "Check the clock");
    }

    #[test]
    fn a_codex_record_without_its_total_is_missing() {
        let d = dir("codexmissing");
        let text = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":5}}}}
{"type":"event_msg","payload":{"type":"token_count","info":null}}
"#;
        let path = file(&d, "r.jsonl", text);
        let r = read(
            Kind::Codex,
            &path,
            Follow::default(),
            &mut HashMap::new(),
            1,
        )
        .unwrap();
        assert_eq!((r.missing, total(&r)), (1, 0));
    }

    #[test]
    fn antigravity_counts_its_generations_once() {
        let d = dir("agy");
        let text = r#"{"type":"USER_INPUT","step_index":0,"created_at":"2026-11-30T10:00:00Z","content":"words"}
{"type":"PLANNER_RESPONSE","step_index":1,"created_at":"2026-11-30T10:00:01Z","model":"gemini-x","input_tokens":9524,"output_tokens":40,"cache_read_tokens":0}
{"type":"PLANNER_RESPONSE","step_index":2,"created_at":"2026-11-30T10:00:02Z","tool_calls":[]}
{"type":"PLANNER_RESPONSE","step_index":3,"created_at":"2026-11-30T10:00:03Z","model":"gemini-x","input_tokens":2167,"output_tokens":12,"cache_read_tokens":7484}
"#;
        let path = file(&d, "brain/c1/.system_generated/logs/transcript.jsonl", text);
        let r = read(Kind::Agy, &path, Follow::default(), &mut HashMap::new(), 1).unwrap();
        assert_eq!(total(&r), 9564 + 9663);
        assert_eq!(r.follow.session.as_deref(), Some("c1"));
        assert_eq!(Kind::Agy.tokens(&r.turns[0].count).cache_write, None);
        // Read again from the start, as after the file was replaced: nothing twice.
        let again = read(
            Kind::Agy,
            &path,
            Follow {
                offset: 0,
                ..r.follow
            },
            &mut HashMap::new(),
            2,
        )
        .unwrap();
        assert_eq!(total(&again), 0);
    }
}
