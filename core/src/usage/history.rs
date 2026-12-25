//! Background read-only backfill and tracking of agent SQLite histories
//! (“Usage”):
//! - Antigravity (`~/.gemini/antigravity-cli/conversations/*.db` +
//!   `conversation_summaries.db`) for older pre-token transcripts (and any
//!   conversation whose `transcript.jsonl` lacks token counts).
//! - OpenCode (`~/.local/share/opencode/opencode.db`, both `session_v2` /
//!   `session_message` and older `session` / `message` schemas).
//! - Codex (`~/.codex/state_*.sqlite`) for older threads whose rollout `.jsonl`
//!   files Codex already pruned from disk.
//!
//! Every external database is opened strictly read-only off the main loop.
//! Per-record cursors in `usage_seen` and fingerprints in `usage_files` ensure
//! each record is counted at most once and never double-counted against live
//! `.jsonl` readers.

use crate::usage::read::{Count, Follow, PART};
use align52_proto::Tokens;
use memchr::memmem;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Follow keys in `usage_files` / `usage_seen` for database-backed readers.
pub(crate) const OPENCODE_KEY: &str = "opencode-db";
pub(crate) const CODEX_DB_KEY: &str = "codex-db";
pub(crate) const AGY_DB_PREFIX: &str = "agy-db:";

/// One turn delta discovered from an agent database.
#[derive(Clone, Debug)]
pub(crate) struct HistoryTurn {
    pub key: String,
    pub time: u64,
    pub end: u64,
    pub model: Option<String>,
    pub sub_agent: bool,
    pub tokens: Tokens,
}

/// Aggregated updates for one agent session from a database pass.
#[derive(Clone, Debug)]
pub(crate) struct HistorySession {
    pub agent: &'static str,
    pub session: String,
    pub folder: Option<String>,
    pub turns: Vec<HistoryTurn>,
    /// Skip writing if a live `.jsonl` session already exists for this id and
    /// this DB follow key has never written before.
    pub backfill_only: bool,
}

/// Result of reading one database source (`opencode-db`, `codex-db`, or
/// `agy-db:<id>`).
#[derive(Clone, Debug)]
pub(crate) struct HistorySource {
    pub follow_key: String,
    pub follow: Follow,
    pub seen: Vec<(String, Count)>,
    pub sessions: Vec<HistorySession>,
}

/// Snapshot of state handed to the background history reader thread.
pub(crate) struct Snapshot {
    pub home: PathBuf,
    pub now: u64,
    /// Turn-timestamp retention cutoff (service clock).
    pub since: u64,
    /// Current system wall clock (ms) for checking active transcript freshness.
    pub wall_now: u64,
    /// File-mtime retention cutoff (system wall clock).
    pub wall_since: u64,
    pub follows: HashMap<String, Follow>,
    pub seen_opencode: HashMap<String, Count>,
    pub seen_codex: HashMap<String, Count>,
    pub seen_agy: HashMap<String, HashMap<String, Count>>,
    pub read_agy: bool,
    pub read_opencode: bool,
    pub read_codex: bool,
}

type ReadResult<T> = Result<T, Box<dyn std::error::Error>>;

/// A missing or unchanged source is normal. If an existing snapshot
/// cannot be read, keep other sources but never advance the failed cursor.
pub(crate) fn read_all(snap: Snapshot) -> (Vec<HistorySource>, bool) {
    let mut out = Vec::new();
    let mut complete = true;
    if snap.read_agy {
        complete &= read_agy_dbs(&snap, &mut out).is_ok();
    }
    if snap.read_opencode {
        complete &= read_opencode_db(&snap, &mut out).is_ok();
    }
    if snap.read_codex {
        complete &= read_codex_state_db(&snap, &mut out).is_ok();
    }
    (out, complete)
}

/// Resolves an optional environment-variable path override (ignored in
/// `fixtures` builds so tests isolate cleanly to their temporary `HOME`).
fn env_dir(name: &str) -> Option<PathBuf> {
    (!cfg!(feature = "fixtures"))
        .then(|| std::env::var_os(name).filter(|v| !v.is_empty()))
        .flatten()
        .map(PathBuf::from)
}

fn agy_root(home: &Path) -> PathBuf {
    home.join(".gemini").join("antigravity-cli")
}

/// Codex's folder: the one its start command names, as `usage::folder` has it.
fn codex_root(home: &Path) -> PathBuf {
    (crate::agents::folder_word("codex").map(|(_, path)| path))
        .or_else(|| env_dir("CODEX_HOME"))
        .unwrap_or_else(|| home.join(".codex"))
}

fn opencode_db_path(home: &Path) -> PathBuf {
    if let Some(xdg) = env_dir("XDG_DATA_HOME") {
        return xdg.join("opencode").join("opencode.db");
    }
    let xdg_default = home
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    if xdg_default.is_file() {
        return xdg_default;
    }
    #[cfg(windows)]
    if let Some(local) = env_dir("LOCALAPPDATA") {
        let win = local.join("opencode").join("opencode.db");
        if win.is_file() {
            return win;
        }
    }
    xdg_default
}

/// A read-only SQLite connection can still create an SHM file beside a WAL.
/// Query a private snapshot so the agent's directory is only ever read. Copy
/// the WAL as well so committed turns are visible before the next checkpoint.
/// A writer changing either file during the copy leaves this scan for later.
fn open_readonly(path: &Path) -> ReadResult<(tempfile::TempDir, Connection)> {
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let dir = builder.prefix("align52-history-").tempdir()?;
    let db = dir.path().join("history.db");
    let sources = ["", "-wal", "-journal"].map(|suffix| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    });
    let stamps = || {
        sources
            .iter()
            .map(|file| match fs::metadata(file) {
                Ok(meta) if meta.is_file() => Ok(Some((meta.len(), meta.modified()?))),
                Ok(_) => Err(std::io::Error::other("Expected a database file.")),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(e),
            })
            .collect::<std::io::Result<Vec<_>>>()
    };
    let before = stamps()?;
    let destinations = ["history.db", "history.db-wal", "history.db-journal"];
    for ((file, stamp), name) in sources.iter().zip(&before).zip(destinations) {
        if stamp.is_some() {
            fs::copy(file, dir.path().join(name))?;
        }
    }
    if before != stamps()? {
        return Err("Database changed during snapshot".into());
    }
    let con = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    Ok((dir, con))
}

fn file_metadata(path: &Path) -> std::io::Result<Option<Metadata>> {
    match fs::metadata(path) {
        Ok(meta) => Ok(meta.is_file().then_some(meta)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Fast change fingerprint combining size and mtime of `db` and `db-wal`.
fn db_stamp(path: &Path) -> std::io::Result<Option<(u64, u64)>> {
    let Some(meta) = file_metadata(path)? else {
        return Ok(None);
    };
    let mtime = modified_ms(&meta);
    let mut h = mix_meta(&meta);
    let mut wal = path.as_os_str().to_owned();
    wal.push("-wal");
    let mut latest = mtime;
    if let Some(wm) = file_metadata(Path::new(&wal))? {
        h = h.wrapping_mul(0x100000001b3) ^ mix_meta(&wm);
        latest = latest.max(modified_ms(&wm));
    }
    Ok(Some((h.max(1), latest)))
}

fn modified_ms(meta: &Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn mix_meta(meta: &Metadata) -> u64 {
    let len = meta.len();
    let mtime = modified_ms(meta);
    let mut h = 0xcbf29ce484222325u64;
    for v in [len, mtime] {
        h ^= v;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn table_set(con: &Connection) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = con.prepare("SELECT name FROM sqlite_master WHERE type='table'")?;
    stmt.query_map([], |r| r.get(0))?.collect()
}

fn table_columns(con: &Connection, table: &str) -> rusqlite::Result<HashSet<String>> {
    let sql = format!("PRAGMA table_info(\"{table}\")");
    let mut stmt = con.prepare(&sql)?;
    stmt.query_map([], |r| r.get(1))?.collect()
}

fn normalize_ts_ms(v: i64) -> u64 {
    if v <= 0 {
        return 0;
    }
    let u = v as u64;
    if u < 1_000_000_000_000 {
        u.saturating_mul(1000)
    } else {
        u
    }
}

fn file_contains(path: &Path, needle: &[u8]) -> std::io::Result<bool> {
    let mut file = fs::File::open(path)?;
    let finder = memmem::Finder::new(needle);
    let mut buf = [0u8; 64 * 1024];
    let overlap = needle.len().saturating_sub(1);
    let mut carry = 0usize;
    loop {
        let n = file.read(&mut buf[carry..])?;
        if n == 0 {
            return Ok(false);
        }
        let end = carry + n;
        if finder.find(&buf[..end]).is_some() {
            return Ok(true);
        }
        if overlap > 0 && end >= overlap {
            buf.copy_within(end - overlap..end, 0);
            carry = overlap;
        } else {
            carry = 0;
        }
    }
}

// ---------------------------------------------------------------------------
// 1. Antigravity conversations/*.db backfill
// ---------------------------------------------------------------------------

struct AgySummary {
    folder: Option<String>,
    parent: Option<String>,
}

fn load_agy_summaries(root: &Path) -> ReadResult<HashMap<String, AgySummary>> {
    let mut out = HashMap::new();
    let path = root.join("conversation_summaries.db");
    if !path.try_exists()? {
        return Ok(out);
    }
    let (_snapshot, con) = open_readonly(&path)?;
    let cols = table_columns(&con, "conversation_summaries")?;
    if !cols.contains("conversation_id") {
        return Ok(out);
    }
    let ws_col = if cols.contains("workspace_uris") {
        "workspace_uris"
    } else {
        "''"
    };
    let par_col = if cols.contains("parent_conversation_id") {
        "parent_conversation_id"
    } else {
        "''"
    };
    let sql = format!("SELECT conversation_id, {ws_col}, {par_col} FROM conversation_summaries");
    let mut stmt = con.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            r.get::<_, Option<String>>(2)?.unwrap_or_default(),
        ))
    })?;
    for row in rows {
        let (id, ws, parent) = row?;
        let folder = parse_workspace_uris(&ws);
        let parent = (!parent.trim().is_empty()).then_some(parent);
        out.insert(id, AgySummary { folder, parent });
    }
    Ok(out)
}

fn parse_workspace_uris(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "[]" {
        return None;
    }
    let uri = if trimmed.starts_with('[') {
        let list: Vec<String> = serde_json::from_str(trimmed).ok()?;
        list.into_iter().find(|s| !s.trim().is_empty())?
    } else {
        trimmed.to_owned()
    };
    uri_to_folder(&uri)
}

fn uri_to_folder(uri: &str) -> Option<String> {
    let trimmed = uri.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = match trimmed.strip_prefix("file://") {
        Some(rest) => percent_decode(rest),
        None => trimmed.to_owned(),
    };
    let path = if path.len() >= 3
        && path.as_bytes()[0] == b'/'
        && path.as_bytes()[1].is_ascii_alphabetic()
        && path.as_bytes()[2] == b':'
    {
        path[1..].to_owned()
    } else {
        path
    };
    (!path.is_empty()).then_some(path)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_owned())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn resolve_root<'a>(id: &'a str, parent_of: impl Fn(&str) -> Option<&'a str>) -> String {
    let mut cur = id;
    let mut visited = HashSet::new();
    visited.insert(cur);
    for _ in 0..16 {
        let Some(p) = parent_of(cur) else {
            break;
        };
        if !visited.insert(p) {
            break;
        }
        cur = p;
    }
    cur.to_owned()
}

fn read_agy_dbs(snap: &Snapshot, out: &mut Vec<HistorySource>) -> ReadResult<()> {
    let root = agy_root(&snap.home);
    let conv_dir = root.join("conversations");
    if !conv_dir.try_exists()? {
        return Ok(());
    }
    let entries = fs::read_dir(&conv_dir)?;
    let brain_dir = root.join("brain");
    let mut candidates: Vec<(String, PathBuf, u64)> = Vec::new();
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "db") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let Some((stamp, latest_mtime)) = db_stamp(&path)? else {
            continue;
        };
        if latest_mtime < snap.wall_since {
            continue;
        }
        let follow_key = format!("{AGY_DB_PREFIX}{id}");
        if let Some(prev) = snap.follows.get(&follow_key)
            && prev.read > 0
            && prev.offset == stamp
        {
            continue;
        }
        // If `transcript.jsonl` already carries `"input_tokens"`, the live
        // JSONL reader owns this conversation (avoid double counting and keep
        // transcript model names).
        let transcript = brain_dir
            .join(id)
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if file_metadata(&transcript)?.is_some() {
            if file_contains(&transcript, br#""input_tokens""#)? {
                continue;
            }
            // If a brand-new transcript exists with no PLANNER_RESPONSE yet,
            // wait briefly so a live Antigravity run writes its tokenized
            // transcript line first instead of racing with the DB backfill.
            if latest_mtime.saturating_add(60_000) > snap.wall_now
                && !file_contains(&transcript, br#""PLANNER_RESPONSE""#)?
            {
                continue;
            }
        }
        candidates.push((id.to_owned(), path, stamp));
    }
    if candidates.is_empty() {
        return Ok(());
    }
    let summaries = load_agy_summaries(&root)?;
    let mut result = Ok(());
    for (id, path, stamp) in candidates {
        let follow_key = format!("{AGY_DB_PREFIX}{id}");
        let seen_before = snap.seen_agy.get(&follow_key);
        let root_id = resolve_root(&id, |cur| {
            summaries.get(cur).and_then(|s| s.parent.as_deref())
        });
        let sub_agent = root_id != id;
        let folder = summaries
            .get(&id)
            .and_then(|s| s.folder.clone())
            .or_else(|| summaries.get(&root_id).and_then(|s| s.folder.clone()));
        match read_one_agy_db(
            &id,
            &root_id,
            sub_agent,
            folder,
            &path,
            stamp,
            snap.now,
            snap.since,
            seen_before,
        ) {
            Ok(src) => out.extend(src),
            Err(error) => result = Err(error),
        }
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn read_one_agy_db(
    id: &str,
    root_id: &str,
    sub_agent: bool,
    folder: Option<String>,
    path: &Path,
    stamp: u64,
    now: u64,
    since: u64,
    seen_before: Option<&HashMap<String, Count>>,
) -> ReadResult<Option<HistorySource>> {
    let (_snapshot, con) = open_readonly(path)?;
    let tables = table_set(&con)?;
    if !tables.contains("steps") {
        return Ok(None);
    }

    // Build model_enum -> model_name map from `gen_metadata` (if present).
    let mut enum_to_model: HashMap<u64, String> = HashMap::new();
    if tables.contains("gen_metadata") {
        let mut stmt = con.prepare("SELECT data FROM gen_metadata WHERE data IS NOT NULL")?;
        let rows = stmt.query_map([], |r| r.get::<_, Vec<u8>>(0))?;
        for blob in rows {
            if let Some((model_enum, model)) = parse_agy_gen_metadata(&blob?) {
                enum_to_model.entry(model_enum).or_insert(model);
            }
        }
    }

    let mut stmt = con.prepare("SELECT idx, step_type, metadata FROM steps ORDER BY idx")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, Option<Vec<u8>>>(2)?,
        ))
    })?;

    let mut current_turn = String::from("0");
    let mut changed_seen: Vec<(String, Count)> = Vec::new();
    let mut turns: Vec<HistoryTurn> = Vec::new();
    let mut last_model: Option<String> = None;

    for row in rows {
        let row = row?;
        let (idx, step_type, metadata) = row;
        // Step type 14 is USER_INPUT; starts a new turn.
        if step_type == 14 {
            current_turn = idx.to_string();
            continue;
        }
        let Some(meta) = metadata else {
            continue;
        };
        let Some(parsed) = parse_agy_step_metadata(&meta) else {
            continue;
        };
        let total = parsed
            .input
            .saturating_add(parsed.output)
            .saturating_add(parsed.cache_read);
        if total == 0 {
            continue;
        }
        let time_ms = if parsed.created_ms > 0 {
            parsed.created_ms
        } else {
            now
        };
        let end_ms = parsed.completed_ms.max(time_ms);
        if end_ms < since {
            continue;
        }
        let count = Count {
            input: parsed.input,
            output: parsed.output,
            cache_read: parsed.cache_read,
            cache_write: 0,
            reasoning: parsed.reasoning,
            total,
        };
        let step_key = idx.to_string();
        let before = seen_before
            .and_then(|m| m.get(&step_key))
            .copied()
            .unwrap_or_default();
        let largest = before.max(count);
        let delta = largest.minus(before);
        if delta.is_zero() {
            continue;
        }
        changed_seen.push((step_key, largest));

        let model = parsed
            .model_enum
            .and_then(|e| enum_to_model.get(&e).cloned())
            .or_else(|| last_model.clone());
        if model.is_some() {
            last_model.clone_from(&model);
        }
        let base = if sub_agent {
            format!("{id}:{current_turn}")
        } else {
            current_turn.clone()
        };
        let key = format!(
            "{base}|{}@{}",
            model.as_deref().unwrap_or(""),
            time_ms / PART
        );
        let tokens = Tokens {
            input: Some(delta.input),
            output: Some(delta.output),
            cache_read: Some(delta.cache_read),
            cache_write: None,
            reasoning: (delta.reasoning > 0).then_some(delta.reasoning),
            total: delta.total,
        };
        merge_turn(&mut turns, key, time_ms, end_ms, model, sub_agent, tokens);
    }

    let follow = Follow {
        agent: "agy".into(),
        offset: stamp,
        session: Some(root_id.to_owned()),
        sub_agent,
        tag: sub_agent.then(|| id.to_owned()),
        folder: folder.clone(),
        read: now,
        ..Default::default()
    };
    let sessions = if turns.is_empty() {
        Vec::new()
    } else {
        vec![HistorySession {
            agent: "agy",
            session: root_id.to_owned(),
            folder,
            turns,
            backfill_only: !sub_agent && seen_before.is_none_or(HashMap::is_empty),
        }]
    };
    Ok(Some(HistorySource {
        follow_key: format!("{AGY_DB_PREFIX}{id}"),
        follow,
        seen: changed_seen,
        sessions,
    }))
}

struct AgyStepMeta {
    created_ms: u64,
    completed_ms: u64,
    model_enum: Option<u64>,
    input: u64,
    output: u64,
    cache_read: u64,
    reasoning: u64,
}

fn parse_agy_step_metadata(buf: &[u8]) -> Option<AgyStepMeta> {
    let mut created_ms = 0u64;
    let mut completed_ms = 0u64;
    let mut step_model_enum = None;
    let mut usage_model_enum = None;
    let mut input = 0u64;
    let mut output = 0u64;
    let mut cache_read = 0u64;
    let mut reasoning = 0u64;
    let mut saw_usage = false;

    let mut cur = buf;
    while let Some((field, val, rest)) = next_pb_field(cur) {
        cur = rest;
        match (field, val) {
            (1, PbVal::Bytes(sub)) => created_ms = parse_pb_timestamp(sub),
            (7 | 8, PbVal::Bytes(sub)) => completed_ms = completed_ms.max(parse_pb_timestamp(sub)),
            (9, PbVal::Bytes(sub)) => {
                saw_usage = true;
                let mut ucur = sub;
                while let Some((uf, uv, urest)) = next_pb_field(ucur) {
                    ucur = urest;
                    if let PbVal::Varint(v) = uv {
                        match uf {
                            1 => usage_model_enum = Some(v),
                            2 => input = v,
                            3 => output = v,
                            5 => cache_read = v,
                            9 => reasoning = v,
                            _ => {}
                        }
                    }
                }
            }
            (11, PbVal::Varint(v)) => step_model_enum = Some(v),
            _ => {}
        }
    }
    if !saw_usage {
        return None;
    }
    Some(AgyStepMeta {
        created_ms,
        completed_ms,
        model_enum: usage_model_enum.or(step_model_enum),
        input,
        output,
        cache_read,
        reasoning,
    })
}

fn parse_agy_gen_metadata(buf: &[u8]) -> Option<(u64, String)> {
    let mut cur = buf;
    while let Some((field, val, rest)) = next_pb_field(cur) {
        cur = rest;
        if field == 1
            && let PbVal::Bytes(inner) = val
        {
            let mut model_enum = None;
            let mut usage_enum = None;
            let mut model_name: Option<String> = None;
            let mut icur = inner;
            while let Some((f, v, irest)) = next_pb_field(icur) {
                icur = irest;
                match (f, v) {
                    (3, PbVal::Varint(e)) => model_enum = Some(e),
                    (4, PbVal::Bytes(sub)) => {
                        let mut ucur = sub;
                        while let Some((uf, uv, urest)) = next_pb_field(ucur) {
                            ucur = urest;
                            if uf == 1
                                && let PbVal::Varint(e) = uv
                            {
                                usage_enum = Some(e);
                            }
                        }
                    }
                    (19, PbVal::Bytes(b)) => {
                        if let Ok(s) = std::str::from_utf8(b) {
                            let s = s.trim();
                            if !s.is_empty() {
                                model_name = Some(s.to_owned());
                            }
                        }
                    }
                    _ => {}
                }
            }
            if let (Some(e), Some(name)) = (model_enum.or(usage_enum), model_name) {
                return Some((e, name));
            }
        }
    }
    None
}

fn parse_pb_timestamp(buf: &[u8]) -> u64 {
    let mut secs = 0u64;
    let mut nanos = 0u64;
    let mut cur = buf;
    while let Some((f, v, rest)) = next_pb_field(cur) {
        cur = rest;
        if let PbVal::Varint(n) = v {
            match f {
                1 => secs = n,
                2 => nanos = n,
                _ => {}
            }
        }
    }
    if secs == 0 {
        0
    } else {
        secs.saturating_mul(1000).saturating_add(nanos / 1_000_000)
    }
}

enum PbVal<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Fixed,
}

fn read_varint(buf: &[u8]) -> Option<(u64, &[u8])> {
    let mut val = 0u64;
    let mut shift = 0u32;
    for (i, &b) in buf.iter().enumerate() {
        val |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some((val, &buf[i + 1..]));
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
    None
}

fn next_pb_field(buf: &[u8]) -> Option<(u32, PbVal<'_>, &[u8])> {
    if buf.is_empty() {
        return None;
    }
    let (tag, rest) = read_varint(buf)?;
    let field = (tag >> 3) as u32;
    let wire = tag & 7;
    if field == 0 {
        return None;
    }
    match wire {
        0 => {
            let (v, rest) = read_varint(rest)?;
            Some((field, PbVal::Varint(v), rest))
        }
        1 => {
            if rest.len() < 8 {
                return None;
            }
            Some((field, PbVal::Fixed, &rest[8..]))
        }
        2 => {
            let (len, rest) = read_varint(rest)?;
            let len = usize::try_from(len).ok()?;
            if rest.len() < len {
                return None;
            }
            Some((field, PbVal::Bytes(&rest[..len]), &rest[len..]))
        }
        5 => {
            if rest.len() < 4 {
                return None;
            }
            Some((field, PbVal::Fixed, &rest[4..]))
        }
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// 2. OpenCode opencode.db reader (session_v2/session_message + session/message)
// ---------------------------------------------------------------------------

struct OcSessionMeta {
    parent_id: Option<String>,
    directory: Option<String>,
}

fn read_opencode_db(snap: &Snapshot, out: &mut Vec<HistorySource>) -> ReadResult<()> {
    let path = opencode_db_path(&snap.home);
    let Some((stamp, _)) = db_stamp(&path)? else {
        return Ok(());
    };
    if let Some(prev) = snap.follows.get(OPENCODE_KEY)
        && prev.read > 0
        && prev.offset == stamp
    {
        return Ok(());
    }
    let (_snapshot, con) = open_readonly(&path)?;
    let tables = table_set(&con)?;

    // Load sessions from `session_v2` first, filling any older sessions from `session`.
    let mut sessions_meta: HashMap<String, OcSessionMeta> = HashMap::new();
    for tbl in ["session_v2", "session"] {
        if !tables.contains(tbl) {
            continue;
        }
        let cols = table_columns(&con, tbl)?;
        if !cols.contains("id") {
            continue;
        }
        let parent_col = if cols.contains("parent_id") {
            "parent_id"
        } else {
            "NULL"
        };
        let dir_col = if cols.contains("directory") {
            "directory"
        } else {
            "NULL"
        };
        let sql = format!("SELECT id, {parent_col}, {dir_col} FROM {tbl}");
        let mut stmt = con.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        for row in rows {
            let (id, parent_id, directory) = row?;
            sessions_meta.entry(id).or_insert(OcSessionMeta {
                parent_id: parent_id.filter(|s| !s.trim().is_empty()),
                directory: directory.filter(|s| !s.trim().is_empty()),
            });
        }
    }

    let mut processed_msg_ids: HashSet<String> = HashSet::new();
    let mut changed_seen: Vec<(String, Count)> = Vec::new();
    let mut by_session: HashMap<String, HistorySession> = HashMap::new();

    // 1. Newer schema: `session_message` (strict superset of `message` when present).
    if tables.contains("session_message") {
        let mut stmt = con.prepare(
            "SELECT id, session_id, type, time_created, time_updated, data
             FROM session_message
             WHERE type IN ('user', 'assistant')
             ORDER BY session_id, seq, time_created, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                r.get::<_, String>(5)?,
            ))
        })?;
        let mut current_turn: HashMap<String, String> = HashMap::new();
        for row in rows {
            let (id, session_id, kind, created, updated, data) = row?;
            if kind == "user" {
                current_turn.insert(session_id, id);
                continue;
            }
            if !processed_msg_ids.insert(id.clone()) {
                continue;
            }
            let turn_id = current_turn
                .get(&session_id)
                .cloned()
                .unwrap_or_else(|| id.clone());
            record_opencode_message(
                &id,
                &session_id,
                &turn_id,
                created,
                updated,
                &data,
                false,
                &sessions_meta,
                snap,
                &mut changed_seen,
                &mut by_session,
            );
        }
    }

    // 2. Older schema: `message` (for older OpenCode DBs or rows absent from `session_message`).
    if tables.contains("message") {
        let mut stmt = con.prepare(
            "SELECT id, session_id, time_created, time_updated, data
             FROM message
             ORDER BY session_id, time_created, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                r.get::<_, String>(4)?,
            ))
        })?;
        for row in rows {
            let (id, session_id, created, updated, data) = row?;
            if processed_msg_ids.contains(&id) {
                continue;
            }
            if !data.contains("\"tokens\"") {
                continue;
            }
            if !processed_msg_ids.insert(id.clone()) {
                continue;
            }
            record_opencode_message(
                &id,
                &session_id,
                &id,
                created,
                updated,
                &data,
                true,
                &sessions_meta,
                snap,
                &mut changed_seen,
                &mut by_session,
            );
        }
    }

    let follow = Follow {
        agent: "opencode".into(),
        offset: stamp,
        read: snap.now,
        ..Default::default()
    };
    out.push(HistorySource {
        follow_key: OPENCODE_KEY.into(),
        follow,
        seen: changed_seen,
        sessions: by_session.into_values().collect(),
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn record_opencode_message(
    msg_id: &str,
    session_id: &str,
    fallback_turn: &str,
    created_col: i64,
    updated_col: i64,
    data: &str,
    check_assistant_role: bool,
    sessions_meta: &HashMap<String, OcSessionMeta>,
    snap: &Snapshot,
    changed_seen: &mut Vec<(String, Count)>,
    by_session: &mut HashMap<String, HistorySession>,
) {
    let Ok(v) = serde_json::from_str::<Value>(data) else {
        return;
    };
    if check_assistant_role && v.get("role").and_then(Value::as_str) != Some("assistant") {
        return;
    }
    let Some(tok) = v.get("tokens").and_then(Value::as_object) else {
        return;
    };
    let input = tok.get("input").and_then(Value::as_u64).unwrap_or(0);
    let raw_output = tok.get("output").and_then(Value::as_u64).unwrap_or(0);
    let reasoning = tok.get("reasoning").and_then(Value::as_u64).unwrap_or(0);
    let cache = tok.get("cache").and_then(Value::as_object);
    let cache_read = cache
        .and_then(|c| c.get("read"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_write = cache
        .and_then(|c| c.get("write"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    // OpenCode stores `reasoning` separate from `output` (`total == input +
    // output + reasoning + cache_read + cache_write`). `Tokens.reasoning` is
    // the reasoning subset of `Tokens.output`, so include `reasoning` in
    // `output`.
    let output = raw_output.saturating_add(reasoning);
    let computed_total = input
        .saturating_add(output)
        .saturating_add(cache_read)
        .saturating_add(cache_write);
    let total = tok
        .get("total")
        .and_then(Value::as_u64)
        .map_or(computed_total, |t| t.max(computed_total));
    if total == 0 {
        return;
    }

    let time_obj = v.get("time").and_then(Value::as_object);
    let time_ms = time_obj
        .and_then(|t| t.get("created"))
        .and_then(Value::as_i64)
        .map(normalize_ts_ms)
        .filter(|&t| t > 0)
        .unwrap_or_else(|| {
            let c = normalize_ts_ms(created_col);
            if c > 0 { c } else { snap.now }
        });
    let end_ms = time_obj
        .and_then(|t| t.get("completed"))
        .and_then(Value::as_i64)
        .map(normalize_ts_ms)
        .filter(|&t| t > 0)
        .unwrap_or_else(|| normalize_ts_ms(updated_col))
        .max(time_ms);
    if end_ms < snap.since {
        return;
    }

    let count = Count {
        input,
        output,
        cache_read,
        cache_write,
        reasoning,
        total,
    };
    let before = snap.seen_opencode.get(msg_id).copied().unwrap_or_default();
    let largest = before.max(count);
    let delta = largest.minus(before);
    if delta.is_zero() {
        return;
    }
    changed_seen.push((msg_id.to_owned(), largest));

    let model = extract_opencode_model(&v);
    let root_id = resolve_root(session_id, |cur| {
        sessions_meta.get(cur).and_then(|s| s.parent_id.as_deref())
    });
    let sub_agent = root_id != session_id;
    let folder = sessions_meta
        .get(&root_id)
        .and_then(|s| s.directory.clone())
        .or_else(|| {
            sessions_meta
                .get(session_id)
                .and_then(|s| s.directory.clone())
        });
    let turn_id = v
        .get("parentID")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_turn);
    let base = if sub_agent {
        format!("{session_id}:{turn_id}")
    } else {
        turn_id.to_owned()
    };
    let key = format!(
        "{base}|{}@{}",
        model.as_deref().unwrap_or(""),
        time_ms / PART
    );
    let tokens = Tokens {
        input: Some(delta.input),
        output: Some(delta.output),
        cache_read: Some(delta.cache_read),
        cache_write: Some(delta.cache_write),
        reasoning: Some(delta.reasoning),
        total: delta.total,
    };
    let entry = by_session
        .entry(root_id.clone())
        .or_insert_with(|| HistorySession {
            agent: "opencode",
            session: root_id,
            folder: folder.clone(),
            turns: Vec::new(),
            backfill_only: false,
        });
    if entry.folder.is_none() {
        entry.folder = folder;
    }
    merge_turn(
        &mut entry.turns,
        key,
        time_ms,
        end_ms,
        model,
        sub_agent,
        tokens,
    );
}

fn extract_opencode_model(v: &Value) -> Option<String> {
    let (provider, model) = if let Some(obj) = v.get("model").and_then(Value::as_object) {
        (
            obj.get("providerID").and_then(Value::as_str),
            obj.get("id")
                .or_else(|| obj.get("modelID"))
                .and_then(Value::as_str),
        )
    } else {
        (
            v.get("providerID").and_then(Value::as_str),
            v.get("modelID")
                .or_else(|| v.get("model"))
                .and_then(Value::as_str),
        )
    };
    let model = model.map(str::trim).filter(|s| !s.is_empty())?;
    let provider = provider.map(str::trim).filter(|s| !s.is_empty());
    match provider {
        Some(p) if !model.starts_with(&format!("{p}/")) => Some(format!("{p}/{model}")),
        _ => Some(model.to_owned()),
    }
}

// ---------------------------------------------------------------------------
// 3. Codex state_*.sqlite backfill for pruned rollout files
// ---------------------------------------------------------------------------

fn find_codex_state_db(codex_dir: &Path) -> std::io::Result<Option<PathBuf>> {
    if !codex_dir.try_exists()? {
        return Ok(None);
    }
    let entries = fs::read_dir(codex_dir)?;
    let mut best: Option<(u64, u64, PathBuf)> = None;
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(rest) = name.strip_prefix("state_") else {
            continue;
        };
        let Some(num_str) = rest.strip_suffix(".sqlite") else {
            continue;
        };
        let Ok(ver) = num_str.parse::<u64>() else {
            continue;
        };
        let meta = entry.metadata()?;
        if !meta.is_file() {
            continue;
        }
        let mtime = modified_ms(&meta);
        if best
            .as_ref()
            .is_none_or(|(bv, bm, _)| (ver, mtime) > (*bv, *bm))
        {
            best = Some((ver, mtime, path));
        }
    }
    Ok(best.map(|(_, _, p)| p))
}

struct CodexThreadRow {
    id: String,
    rollout_path: String,
    created_ms: u64,
    updated_ms: u64,
    cwd: Option<String>,
    tokens_used: u64,
    model: Option<String>,
    parent_from_source: Option<String>,
}

fn read_codex_state_db(snap: &Snapshot, out: &mut Vec<HistorySource>) -> ReadResult<()> {
    let codex_dir = codex_root(&snap.home);
    let Some(path) = find_codex_state_db(&codex_dir)? else {
        return Ok(());
    };
    let Some((stamp, _)) = db_stamp(&path)? else {
        return Ok(());
    };
    if let Some(prev) = snap.follows.get(CODEX_DB_KEY)
        && prev.read > 0
        && prev.offset == stamp
    {
        return Ok(());
    }
    let (_snapshot, con) = open_readonly(&path)?;
    let tables = table_set(&con)?;
    if !tables.contains("threads") {
        return Ok(());
    }
    let cols = table_columns(&con, "threads")?;
    if !cols.contains("id") || !cols.contains("tokens_used") {
        return Ok(());
    }

    // Collect thread ids and rollout filenames already read from live `.jsonl`
    // rollout files so pruning a rollout later never double counts its thread.
    let mut rollout_threads: HashSet<String> = HashSet::new();
    let mut rollout_files: HashSet<String> = HashSet::new();
    for (key, f) in &snap.follows {
        if let Some(name) = key.strip_prefix("codex:") {
            rollout_files.insert(name.to_owned());
        }
        if f.agent == "codex" {
            if let Some(tag) = &f.tag {
                rollout_threads.insert(tag.clone());
            }
            if !f.sub_agent
                && let Some(sess) = &f.session
            {
                rollout_threads.insert(sess.clone());
            }
        }
    }

    let mut spawn_edges: HashMap<String, String> = HashMap::new();
    if tables.contains("thread_spawn_edges") {
        let mut stmt =
            con.prepare("SELECT child_thread_id, parent_thread_id FROM thread_spawn_edges")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (child, parent) = row?;
            if !child.is_empty() && !parent.is_empty() {
                spawn_edges.insert(child, parent);
            }
        }
    }

    let col = |name: &'static str, default: &'static str| -> &'static str {
        if cols.contains(name) { name } else { default }
    };
    let sql = format!(
        "SELECT id, {}, {}, {}, {}, {}, {}, tokens_used, {}, {} FROM threads",
        col("rollout_path", "''"),
        col("created_at", "0"),
        col("updated_at", "0"),
        col("created_at_ms", "NULL"),
        col("updated_at_ms", "NULL"),
        col("cwd", "''"),
        col("model", "NULL"),
        col("source", "''"),
    );
    let mut stmt = con.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        let id = r.get::<_, String>(0)?;
        let rollout_path = r.get::<_, Option<String>>(1)?.unwrap_or_default();
        let created_at = r.get::<_, Option<i64>>(2)?.unwrap_or(0);
        let updated_at = r.get::<_, Option<i64>>(3)?.unwrap_or(0);
        let created_at_ms = r.get::<_, Option<i64>>(4)?;
        let updated_at_ms = r.get::<_, Option<i64>>(5)?;
        let cwd = r
            .get::<_, Option<String>>(6)?
            .filter(|s| !s.trim().is_empty());
        let tokens_used = r.get::<_, Option<i64>>(7)?.unwrap_or(0).max(0) as u64;
        let model = r
            .get::<_, Option<String>>(8)?
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        let source = r.get::<_, Option<String>>(9)?.unwrap_or_default();
        let created_ms = created_at_ms
            .filter(|&v| v > 0)
            .map_or_else(|| normalize_ts_ms(created_at), |v| v as u64);
        let updated_ms = updated_at_ms
            .filter(|&v| v > 0)
            .map_or_else(|| normalize_ts_ms(updated_at), |v| v as u64)
            .max(created_ms);
        Ok(CodexThreadRow {
            id,
            rollout_path,
            created_ms,
            updated_ms,
            cwd,
            tokens_used,
            model,
            parent_from_source: parse_codex_parent_source(&source),
        })
    })?;

    let mut threads: HashMap<String, CodexThreadRow> = HashMap::new();
    for row in rows {
        let row = row?;
        threads.insert(row.id.clone(), row);
    }

    let mut changed_seen: Vec<(String, Count)> = Vec::new();
    let mut by_session: HashMap<String, HistorySession> = HashMap::new();

    for t in threads.values() {
        if t.tokens_used == 0 {
            continue;
        }
        // Skip threads whose rollout file still exists on disk or was already
        // read from a `.jsonl` rollout file.
        if !t.rollout_path.is_empty() {
            let rp = Path::new(&t.rollout_path);
            if file_metadata(rp)?.is_some() {
                continue;
            }
            if let Some(name) = rp.file_name().and_then(|s| s.to_str())
                && rollout_files.contains(name)
            {
                continue;
            }
        }
        if rollout_threads.contains(&t.id) {
            continue;
        }
        let time_ms = if t.created_ms > 0 {
            t.created_ms
        } else {
            snap.now
        };
        let end_ms = t.updated_ms.max(time_ms);
        if end_ms < snap.since {
            continue;
        }

        let count = Count {
            total: t.tokens_used,
            ..Default::default()
        };
        let before = snap.seen_codex.get(&t.id).copied().unwrap_or_default();
        let largest = before.max(count);
        let delta = largest.minus(before);
        if delta.is_zero() {
            continue;
        }
        changed_seen.push((t.id.clone(), largest));

        let root_id = resolve_root(&t.id, |cur| {
            spawn_edges.get(cur).map(String::as_str).or_else(|| {
                threads
                    .get(cur)
                    .and_then(|row| row.parent_from_source.as_deref())
            })
        });
        let sub_agent = root_id != t.id;
        let folder = threads
            .get(&root_id)
            .and_then(|row| row.cwd.clone())
            .or_else(|| t.cwd.clone());
        let base = if sub_agent {
            format!("{}:state", t.id)
        } else {
            format!("state:{}", t.id)
        };
        let key = format!(
            "{base}|{}@{}",
            t.model.as_deref().unwrap_or(""),
            time_ms / PART
        );
        // `state_*.sqlite` keeps only `tokens_used` (total, no part split):
        // leave part counters absent so list-price valuation never guesses.
        let tokens = Tokens {
            total: delta.total,
            ..Tokens::default()
        };
        let entry = by_session
            .entry(root_id.clone())
            .or_insert_with(|| HistorySession {
                agent: "codex",
                session: root_id,
                folder: folder.clone(),
                turns: Vec::new(),
                backfill_only: false,
            });
        if entry.folder.is_none() {
            entry.folder = folder;
        }
        merge_turn(
            &mut entry.turns,
            key,
            time_ms,
            end_ms,
            t.model.clone(),
            sub_agent,
            tokens,
        );
    }

    let follow = Follow {
        agent: "codex".into(),
        offset: stamp,
        read: snap.now,
        ..Default::default()
    };
    out.push(HistorySource {
        follow_key: CODEX_DB_KEY.into(),
        follow,
        seen: changed_seen,
        sessions: by_session.into_values().collect(),
    });
    Ok(())
}

fn parse_codex_parent_source(source: &str) -> Option<String> {
    if !source.starts_with('{') {
        return None;
    }
    let v: Value = serde_json::from_str(source).ok()?;
    v.get("subagent")?
        .get("thread_spawn")?
        .get("parent_thread_id")?
        .as_str()
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn merge_turn(
    turns: &mut Vec<HistoryTurn>,
    key: String,
    time: u64,
    end: u64,
    model: Option<String>,
    sub_agent: bool,
    tokens: Tokens,
) {
    match turns.iter_mut().find(|t| t.key == key) {
        Some(existing) => {
            existing.tokens.add(&tokens);
            existing.time = existing.time.min(time);
            existing.end = existing.end.max(end);
        }
        None => turns.push(HistoryTurn {
            key,
            time,
            end,
            model,
            sub_agent,
            tokens,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp_dir(tag: &str) -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "tt-history-{tag}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn pb_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut byte = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if v == 0 {
                break;
            }
        }
    }

    fn pb_field_varint(out: &mut Vec<u8>, field: u32, v: u64) {
        pb_varint(out, u64::from(field) << 3);
        pb_varint(out, v);
    }

    fn pb_field_bytes(out: &mut Vec<u8>, field: u32, data: &[u8]) {
        pb_varint(out, ((field as u64) << 3) | 2);
        pb_varint(out, data.len() as u64);
        out.extend_from_slice(data);
    }

    fn pb_timestamp(secs: u64, nanos: u64) -> Vec<u8> {
        let mut out = Vec::new();
        pb_field_varint(&mut out, 1, secs);
        pb_field_varint(&mut out, 2, nanos);
        out
    }

    fn agy_step_meta_blob(
        created_s: u64,
        completed_s: u64,
        model_enum: u64,
        input: u64,
        output: u64,
        cache_read: u64,
        reasoning: u64,
    ) -> Vec<u8> {
        let mut usage = Vec::new();
        pb_field_varint(&mut usage, 1, model_enum);
        pb_field_varint(&mut usage, 2, input);
        pb_field_varint(&mut usage, 3, output);
        pb_field_varint(&mut usage, 5, cache_read);
        pb_field_varint(&mut usage, 9, reasoning);
        pb_field_varint(&mut usage, 10, output.saturating_sub(reasoning));

        let mut meta = Vec::new();
        pb_field_bytes(&mut meta, 1, &pb_timestamp(created_s, 0));
        pb_field_bytes(&mut meta, 7, &pb_timestamp(completed_s, 0));
        pb_field_bytes(&mut meta, 9, &usage);
        pb_field_varint(&mut meta, 11, model_enum);
        meta
    }

    fn agy_gen_meta_blob(model_enum: u64, model_name: &str) -> Vec<u8> {
        let mut inner = Vec::new();
        pb_field_varint(&mut inner, 3, model_enum);
        pb_field_bytes(&mut inner, 19, model_name.as_bytes());
        let mut outer = Vec::new();
        pb_field_bytes(&mut outer, 1, &inner);
        outer
    }

    #[test]
    fn reads_antigravity_conversation_db_skips_tokenized_transcript_and_dedups() {
        let home = temp_dir("agy");
        let root = agy_root(&home);
        let conv = root.join("conversations");
        let brain = root.join("brain");
        fs::create_dir_all(&conv).unwrap();

        // Summaries DB gives workspace URI for old conversation.
        let sum_con = Connection::open(root.join("conversation_summaries.db")).unwrap();
        sum_con
            .execute_batch(
                "CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    workspace_uris TEXT NOT NULL DEFAULT '',
                    parent_conversation_id TEXT NOT NULL DEFAULT ''
                );",
            )
            .unwrap();
        sum_con
            .execute(
                "INSERT INTO conversation_summaries VALUES ('conv-old', '[\"file:///work/my%20app\"]', '')",
                [],
            )
            .unwrap();
        drop(sum_con);

        // Older pre-token conversation: transcript has PLANNER_RESPONSE without input_tokens,
        // while conversations/conv-old.db holds steps + gen_metadata protobufs.
        let old_transcript = brain
            .join("conv-old")
            .join(".system_generated/logs/transcript.jsonl");
        fs::create_dir_all(old_transcript.parent().unwrap()).unwrap();
        fs::write(
            &old_transcript,
            "{\"type\":\"USER_INPUT\",\"step_index\":0}\n{\"type\":\"PLANNER_RESPONSE\",\"step_index\":1,\"created_at\":\"2026-08-26T10:00:00Z\"}\n",
        )
        .unwrap();

        let old_db = Connection::open(conv.join("conv-old.db")).unwrap();
        old_db
            .execute_batch(
                "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
                 CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);",
            )
            .unwrap();
        let ts_s = 1_787_738_400u64; // 2026-08-26T10:00:00Z
        old_db
            .execute("INSERT INTO steps VALUES (0, 14, NULL)", [])
            .unwrap();
        old_db
            .execute(
                "INSERT INTO steps VALUES (1, 15, ?1)",
                [agy_step_meta_blob(
                    ts_s,
                    ts_s + 5,
                    1318,
                    6_000,
                    1_100,
                    8_000,
                    900,
                )],
            )
            .unwrap();
        old_db
            .execute(
                "INSERT INTO gen_metadata VALUES (0, ?1)",
                [agy_gen_meta_blob(1318, "gemini-3.8-flash")],
            )
            .unwrap();
        drop(old_db);

        // Newer conversation with `"input_tokens"` in transcript.jsonl must be skipped by DB reader.
        let new_transcript = brain
            .join("conv-new")
            .join(".system_generated/logs/transcript.jsonl");
        fs::create_dir_all(new_transcript.parent().unwrap()).unwrap();
        fs::write(
            &new_transcript,
            "{\"type\":\"PLANNER_RESPONSE\",\"step_index\":1,\"model\":\"gemini-4-neon-high\",\"input_tokens\":50,\"output_tokens\":10}\n",
        )
        .unwrap();
        let new_db = Connection::open(conv.join("conv-new.db")).unwrap();
        new_db
            .execute_batch(
                "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
                 CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);",
            )
            .unwrap();
        new_db
            .execute(
                "INSERT INTO steps VALUES (1, 15, ?1)",
                [agy_step_meta_blob(ts_s, ts_s + 1, 1535, 50, 10, 0, 0)],
            )
            .unwrap();
        new_db
            .execute(
                "INSERT INTO gen_metadata VALUES (0, ?1)",
                [agy_gen_meta_blob(1535, "gemini-4-neon-s")],
            )
            .unwrap();
        drop(new_db);

        let now = ts_s * 1000 + 86_400_000;
        let snap = Snapshot {
            home: home.clone(),
            now,
            since: 0,
            wall_now: now,
            wall_since: 0,
            follows: HashMap::new(),
            seen_opencode: HashMap::new(),
            seen_codex: HashMap::new(),
            seen_agy: HashMap::new(),
            read_agy: true,
            read_opencode: false,
            read_codex: false,
        };
        let (found, complete) = read_all(snap);
        assert!(complete);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].follow_key, "agy-db:conv-old");
        assert_eq!(found[0].sessions.len(), 1);
        let s = &found[0].sessions[0];
        assert_eq!(s.session, "conv-old");
        assert_eq!(s.folder.as_deref(), Some("/work/my app"));
        assert_eq!(s.turns.len(), 1);
        assert_eq!(s.turns[0].model.as_deref(), Some("gemini-3.8-flash"));
        assert_eq!(s.turns[0].tokens.input, Some(6_000));
        assert_eq!(s.turns[0].tokens.output, Some(1_100));
        assert_eq!(s.turns[0].tokens.cache_read, Some(8_000));
        assert_eq!(s.turns[0].tokens.reasoning, Some(900));
        assert_eq!(s.turns[0].tokens.total, 15_100);

        // Second pass with saved follow & seen produces nothing (no double counting).
        let mut follows = HashMap::new();
        follows.insert(found[0].follow_key.clone(), found[0].follow.clone());
        let mut seen_agy = HashMap::new();
        seen_agy.insert(
            found[0].follow_key.clone(),
            found[0].seen.iter().cloned().collect(),
        );
        let (second, complete) = read_all(Snapshot {
            home: home.clone(),
            now: now + 1000,
            since: 0,
            wall_now: now,
            wall_since: 0,
            follows,
            seen_opencode: HashMap::new(),
            seen_codex: HashMap::new(),
            seen_agy,
            read_agy: true,
            read_opencode: false,
            read_codex: false,
        });
        assert!(complete);
        assert!(second.is_empty());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn reads_opencode_both_schemas_rolls_up_children_and_includes_reasoning_in_output() {
        let home = temp_dir("opencode");
        let db_path = opencode_db_path(&home);
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let con = Connection::open(&db_path).unwrap();
        con.execute_batch(
            "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
             CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();

        let t1 = 1_780_566_758_000i64; // 2026-06-04
        // Older session present only in legacy `session` + `message` tables.
        con.execute(
            "INSERT INTO session VALUES ('ses-legacy', NULL, '/work/legacy')",
            [],
        )
        .unwrap();
        con.execute(
            "INSERT INTO message VALUES ('msg-legacy', 'ses-legacy', ?1, ?2, ?3)",
            rusqlite::params![
                t1,
                t1 + 2_000,
                r#"{"role":"assistant","providerID":"deepseek","modelID":"deepseek-chat","parentID":"u0","tokens":{"input":100,"output":40,"reasoning":60,"cache":{"read":500,"write":20},"total":720},"time":{"created":1780566758000,"completed":1780566760000}}"#
            ],
        )
        .unwrap();

        // Newer session + child sub-agent in `session_v2` + `session_message`, with a duplicate
        // row in `message` that must not be double counted.
        con.execute(
            "INSERT INTO session_v2 VALUES ('ses-root', NULL, '/work/app')",
            [],
        )
        .unwrap();
        con.execute(
            "INSERT INTO session_v2 VALUES ('ses-child', 'ses-root', '/work/app')",
            [],
        )
        .unwrap();
        con.execute(
            "INSERT INTO session_message VALUES ('u1', 'ses-root', 'user', 1, ?1, ?1, '{}')",
            [t1 + 10_000],
        )
        .unwrap();
        let root_msg_data = r#"{"model":{"providerID":"deepseek","id":"deepseek-chat","variant":"default"},"tokens":{"input":200,"output":50,"reasoning":30,"cache":{"read":1000,"write":0}},"time":{"created":1780566769000,"completed":1780566772000}}"#;
        con.execute(
            "INSERT INTO session_message VALUES ('m1', 'ses-root', 'assistant', 2, ?1, ?2, ?3)",
            rusqlite::params![t1 + 11_000, t1 + 14_000, root_msg_data],
        )
        .unwrap();
        // Same message id in legacy `message` table must be deduplicated.
        con.execute(
            "INSERT INTO message VALUES ('m1', 'ses-root', ?1, ?2, ?3)",
            rusqlite::params![
                t1 + 11_000,
                t1 + 14_000,
                r#"{"role":"assistant","providerID":"deepseek","modelID":"deepseek-chat","tokens":{"input":200,"output":50,"reasoning":30,"cache":{"read":1000,"write":0}}}"#
            ],
        )
        .unwrap();
        con.execute(
            "INSERT INTO session_message VALUES ('m2', 'ses-child', 'assistant', 1, ?1, ?2, ?3)",
            rusqlite::params![
                t1 + 12_000,
                t1 + 13_000,
                r#"{"model":{"providerID":"opencode","id":"x-preview-f-free"},"tokens":{"input":300,"output":25,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1780566770000,"completed":1780566771000}}"#
            ],
        )
        .unwrap();
        drop(con);

        let now = (t1 as u64) + 86_400_000;
        let (found, complete) = read_all(Snapshot {
            home: home.clone(),
            now,
            since: 0,
            wall_now: now,
            wall_since: 0,
            follows: HashMap::new(),
            seen_opencode: HashMap::new(),
            seen_codex: HashMap::new(),
            seen_agy: HashMap::new(),
            read_agy: false,
            read_opencode: true,
            read_codex: false,
        });
        assert!(complete);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].sessions.len(), 2);
        let legacy = found[0]
            .sessions
            .iter()
            .find(|s| s.session == "ses-legacy")
            .unwrap();
        assert_eq!(legacy.folder.as_deref(), Some("/work/legacy"));
        assert_eq!(legacy.turns.len(), 1);
        // output = 40 + 60 reasoning = 100; total = 720.
        assert_eq!(legacy.turns[0].tokens.input, Some(100));
        assert_eq!(legacy.turns[0].tokens.output, Some(100));
        assert_eq!(legacy.turns[0].tokens.reasoning, Some(60));
        assert_eq!(legacy.turns[0].tokens.cache_read, Some(500));
        assert_eq!(legacy.turns[0].tokens.cache_write, Some(20));
        assert_eq!(legacy.turns[0].tokens.total, 720);
        assert_eq!(
            legacy.turns[0].model.as_deref(),
            Some("deepseek/deepseek-chat")
        );

        let root = found[0]
            .sessions
            .iter()
            .find(|s| s.session == "ses-root")
            .unwrap();
        assert_eq!(root.turns.len(), 2);
        let main_turn = root.turns.iter().find(|t| !t.sub_agent).unwrap();
        assert_eq!(main_turn.tokens.total, 1280); // 200 + (50+30) + 1000, counted once!
        let child_turn = root.turns.iter().find(|t| t.sub_agent).unwrap();
        assert_eq!(child_turn.tokens.total, 325);
        assert_eq!(
            child_turn.model.as_deref(),
            Some("opencode/x-preview-f-free")
        );
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn reads_codex_state_db_only_for_pruned_rollouts_and_rolls_up_spawned_children() {
        let home = temp_dir("codex");
        let codex_dir = home.join(".codex");
        fs::create_dir_all(&codex_dir).unwrap();
        let live_rollout = codex_dir.join("live.jsonl");
        fs::write(&live_rollout, "{}\n").unwrap();

        let con = Connection::open(codex_dir.join("state_5.sqlite")).unwrap();
        con.execute_batch(
            "CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                rollout_path TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                created_at_ms INTEGER,
                updated_at_ms INTEGER,
                cwd TEXT NOT NULL,
                tokens_used INTEGER NOT NULL,
                model TEXT,
                source TEXT NOT NULL
            );
            CREATE TABLE thread_spawn_edges (
                parent_thread_id TEXT NOT NULL,
                child_thread_id TEXT NOT NULL PRIMARY KEY,
                status TEXT NOT NULL
            );",
        )
        .unwrap();
        let t_ms = 1_780_425_565_000i64; // 2026-06-02
        // 1. Thread whose rollout file still exists on disk: skipped.
        con.execute(
            "INSERT INTO threads VALUES ('th-live', ?1, ?2, ?2, ?3, ?3, '/work/a', 9999, 'gpt-6.2-astra', 'cli')",
            rusqlite::params![live_rollout.to_string_lossy().as_ref(), t_ms / 1000, t_ms],
        )
        .unwrap();
        // 2. Thread whose rollout was already followed in `usage_files`, even though file is now gone: skipped.
        con.execute(
            "INSERT INTO threads VALUES ('th-already-read', '/gone/rollout-already.jsonl', ?1, ?1, ?2, ?2, '/work/a', 8888, 'gpt-6.2-astra', 'cli')",
            rusqlite::params![t_ms / 1000, t_ms],
        )
        .unwrap();
        // 3. Pruned parent + pruned spawned child: both backfilled, child rolls up into parent.
        con.execute(
            "INSERT INTO threads VALUES ('th-parent', '/gone/rollout-p.jsonl', ?1, ?1, ?2, ?3, '/work/app', 50000, 'gpt-5.5', 'cli')",
            rusqlite::params![t_ms / 1000, t_ms, t_ms + 5000],
        )
        .unwrap();
        con.execute(
            "INSERT INTO threads VALUES ('th-child', '/gone/rollout-c.jsonl', ?1, ?1, ?2, ?3, '/work/app', 12000, 'gpt-5.5', '{\"subagent\":{\"thread_spawn\":{\"parent_thread_id\":\"th-parent\"}}}')",
            rusqlite::params![t_ms / 1000, t_ms + 1000, t_ms + 4000],
        )
        .unwrap();
        con.execute(
            "INSERT INTO thread_spawn_edges VALUES ('th-parent', 'th-child', 'closed')",
            [],
        )
        .unwrap();
        drop(con);

        let mut follows = HashMap::new();
        follows.insert(
            "codex:rollout-already.jsonl".into(),
            Follow {
                agent: "codex".into(),
                session: Some("th-already-read".into()),
                tag: Some("th-already-read".into()),
                read: 1,
                ..Default::default()
            },
        );
        let now = (t_ms as u64) + 86_400_000;
        let (found, complete) = read_all(Snapshot {
            home: home.clone(),
            now,
            since: 0,
            wall_now: now,
            wall_since: 0,
            follows,
            seen_opencode: HashMap::new(),
            seen_codex: HashMap::new(),
            seen_agy: HashMap::new(),
            read_agy: false,
            read_opencode: false,
            read_codex: true,
        });
        assert!(complete);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].sessions.len(), 1);
        let s = &found[0].sessions[0];
        assert_eq!(s.session, "th-parent");
        assert_eq!(s.folder.as_deref(), Some("/work/app"));
        assert_eq!(s.turns.len(), 2);
        let main_t = s.turns.iter().find(|t| !t.sub_agent).unwrap();
        let child_t = s.turns.iter().find(|t| t.sub_agent).unwrap();
        assert_eq!(main_t.tokens.total, 50_000);
        assert_eq!(main_t.tokens.input, None);
        assert_eq!(child_t.tokens.total, 12_000);
        assert_eq!(child_t.tokens.input, None);
        let _ = fs::remove_dir_all(&home);
    }
}

#[cfg(test)]
mod snapshot_tests {
    use super::*;

    #[test]
    fn history_reads_committed_wal_frames_without_following_later_writes() {
        let home = tempfile::tempdir().unwrap();
        let db = home.path().join("active.db");
        let writer = Connection::open(&db).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            CREATE TABLE turns(n INTEGER); INSERT INTO turns VALUES(1);",
            )
            .unwrap();
        let (_snapshot, first) = open_readonly(&db).unwrap();
        writer.execute("INSERT INTO turns VALUES(2)", []).unwrap();
        let count = |con: &Connection| {
            con.query_row("SELECT COUNT(*) FROM turns", [], |row| row.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(count(&first), 1);
        let (_snapshot, next) = open_readonly(&db).unwrap();
        assert_eq!(count(&next), 2);
    }
}
