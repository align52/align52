//! “Usage” and “Settings › Agents”: the tokens the agents on this machine
//! recorded and the limits their providers last reported
//! (`docs/build/usage-service.md`). A model's context capacity and an
//! account's allowance measure different things. Only the provider sets a
//! limit.
//!
//! Claude Code, Codex, Antigravity and Copilot keep their sessions in files
//! of their own. The service follows each file from where its last reading
//! stopped ([`read`]): when a session's turn ends (`session.turn_usage`,
//! from the hooks Align52 already gives them), and in a background pass
//! over retained session files in each agent's folder at start and every few
//! minutes after, which finds the sessions run outside Align52's terminals
//! too. Reading happens on threads of its own, in batches, so neither a
//! start nor a turn waits for it. Only numbers, ids, model names, folders
//! and times are kept. The other agents report what their hook payload
//! carries (`session.usage`).

pub(crate) mod history;
pub(crate) mod limits;
pub(crate) mod models;
pub(crate) mod prices;
pub(crate) mod read;
pub(crate) mod stats;
pub(crate) use stats::touched;

use crate::calls::{Caller, Cx, aside};
use crate::serve::Core;
use crate::{effects, questions};
use align52_proto::{
    AgentLimits, Code, Empty, Error, KeepUsage, Known, LimitKind, LimitSource, LimitState,
    PlanUsage, Project, ProjectId, ProviderReading, ReadUsage, TerminalId, Time, Tokens, TurnUsage,
    UsageAccount, UsageDay, UsageExport, UsageInstrument, UsageKept, UsageKeptTurn, UsageLimit,
    UsagePeriod, UsageSession, UsageSource, UsageTurn, UsageView, UsageWait,
};
use read::{Count, FileRead, Follow, Kind};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;

const DAY: u64 = 86_400_000;
/// Covers twelve previous full calendar months, their comparison month and the current month.
const DAYS: u64 = 14 * 31;
/// How often the background pass looks again.
const KEEP_UP: Duration = Duration::from_secs(300);
/// Bytes read in one batch before its findings are written.
const BATCH: u64 = 128 << 20;
/// How long a plan reading stays fresh.
const FRESH: u64 = 5 * 60_000;
/// Turns given per session and in all in one `usage.read`, to keep its answer within a frame.
const TURNS_PER_SESSION: usize = 120;
const TURNS: usize = 2400;
const RANGE_TURNS: usize = 1000;
const MAX_RANGE_SESSIONS: usize = 500;

/// Where the reading of the agents' folders stands.
#[derive(Default)]
pub struct State {
    running: bool,
    whole: bool,
    /// What turns' ends named while a reading was under way.
    again: Vec<Wanted>,
    whole_again: bool,
    /// One timer, even if a persistent failure coincides with more hooks.
    retrying: bool,
    failures: u8,
    /// When the last whole pass succeeded.
    read: Option<Time>,
    /// When the figures last changed (`glance.usage`).
    pub changed: Time,
    claude_reading: bool,
    claude_last: Option<u64>,
    /// Sessions' readings of Claude Code's limits that wait on the check of
    /// whom it is signed in as ([`hold`]); `None` while no check runs.
    claude_who: Option<Vec<UsageLimit>>,
    /// When each folder's sign-in may be asked again ([`note_answer`]).
    claude_asked: HashMap<String, Backoff>,
    /// What the statistics views draw beyond tokens and limits.
    pub(crate) stats: stats::Stats,
    /// Cached LiteLLM model list prices.
    pub(crate) prices: prices::Prices,
}

impl State {
    fn enqueue(&mut self, wanted: Option<Vec<Wanted>>) {
        match wanted {
            None => self.whole_again = true,
            Some(w) => w.into_iter().for_each(|item| self.queue(item)),
        }
    }

    fn queue(&mut self, w: Wanted) {
        // Only a backlog of distinct transcripts needs space. A full pass
        // finds overflow files without trusting a hook to name a valid path.
        if self
            .again
            .iter()
            .any(|old| old.kind == w.kind && old.path == w.path)
        {
            return;
        }
        if self.again.len() >= 256 || w.path.as_os_str().len() > 4096 {
            self.whole_again = true;
        } else {
            self.again.push(w);
        }
    }
}

/// The session of Align52's whose hook named a file.
#[derive(Clone, Copy, Debug)]
struct Asker {
    terminal: Option<TerminalId>,
    project: ProjectId,
}

#[derive(Clone, Debug)]
struct Wanted {
    kind: Kind,
    path: PathBuf,
    from: Option<Asker>,
}

#[derive(Debug)]
struct Job {
    kind: Kind,
    key: String,
    path: PathBuf,
    follow: Follow,
    size: u64,
    from: Option<Asker>,
    seen: HashMap<String, Count>,
}

/// The folders each agent keeps its sessions in, in the configuration
/// folder they run with ([`folder`]).
fn roots(kind: Kind) -> Vec<PathBuf> {
    let base = folder(kind);
    match kind {
        Kind::Claude => vec![base.join("projects")],
        Kind::Codex => vec![base.join("sessions"), base.join("archived_sessions")],
        Kind::Agy => vec![base.join("antigravity-cli/brain")],
    }
}

/// The configuration folder an agent's sessions run with: the one the
/// person's command for it names ([`crate::agents::folder_word`]), else the
/// core's own variable, else the usual place. In a build with the test
/// fixtures only the home folder and that command decide, never a variable
/// of the person's.
pub(crate) fn folder(kind: Kind) -> PathBuf {
    let home = crate::terminal::home();
    let var = |name: &str| {
        (!cfg!(feature = "fixtures"))
            .then(|| std::env::var_os(name).filter(|v| !v.is_empty()))
            .flatten()
            .map(PathBuf::from)
    };
    let named = || crate::agents::folder_word(kind.id()).map(|(_, path)| path);
    match kind {
        Kind::Claude => named()
            .or_else(|| var("CLAUDE_CONFIG_DIR"))
            .unwrap_or_else(|| home.join(".claude")),
        Kind::Codex => named()
            .or_else(|| var("CODEX_HOME"))
            .unwrap_or_else(|| home.join(".codex")),
        Kind::Agy => home.join(".gemini"),
    }
}

/// The text an agent's folder is kept under, beside whom it was last
/// signed in as.
fn folder_key(agent: &str) -> String {
    Kind::of(agent).map_or_else(String::new, |k| folder(k).display().to_string())
}

/// The key a file is followed under. A Codex file keeps it when Codex
/// moves it to its archive.
fn key_of(kind: Kind, path: &Path) -> String {
    match kind {
        Kind::Codex => format!(
            "codex:{}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ),
        _ => format!("{}:{}", kind.id(), path.display()),
    }
}

// A missing optional directory or rotated file is normal. Continue past
// other errors so independent transcripts can still advance their cursors.
fn existing<T>(result: std::io::Result<T>, complete: &mut bool) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                *complete = false;
            }
            None
        }
    }
}

fn entries(
    dir: &Path,
    complete: &mut bool,
    keep: impl Fn(&std::fs::DirEntry) -> std::io::Result<bool>,
) -> Vec<PathBuf> {
    let Some(entries) = existing(std::fs::read_dir(dir), complete) else {
        return vec![];
    };
    let mut paths = Vec::new();
    for entry in entries {
        match entry.and_then(|e| Ok(keep(&e)?.then(|| e.path()))) {
            Ok(Some(path)) => paths.push(path),
            Ok(None) => {}
            Err(_) => *complete = false,
        }
    }
    paths
}

fn dirs(dir: &Path, complete: &mut bool) -> Vec<PathBuf> {
    entries(dir, complete, |e| Ok(e.file_type()?.is_dir()))
}

fn jsonl(dir: &Path, complete: &mut bool) -> Vec<PathBuf> {
    entries(dir, complete, |e| {
        Ok(e.path().extension().is_some_and(|ext| ext == "jsonl"))
    })
}

/// Every session file of the agents, in the shapes each keeps them in.
fn scan(complete: &mut bool) -> Vec<(Kind, PathBuf, Option<Asker>)> {
    let mut out = vec![];
    for kind in Kind::ALL
        .into_iter()
        .filter(|k| crate::agents::find(k.id()).is_some())
    {
        let mut add = |files: Vec<PathBuf>| out.extend(files.into_iter().map(|p| (kind, p, None)));
        for root in roots(kind) {
            match kind {
                Kind::Claude => {
                    for project in dirs(&root, complete) {
                        add(jsonl(&project, complete));
                        for session in dirs(&project, complete) {
                            add(jsonl(&session.join("subagents"), complete));
                        }
                    }
                }
                Kind::Codex => {
                    add(jsonl(&root, complete));
                    for year in dirs(&root, complete) {
                        for month in dirs(&year, complete) {
                            for day in dirs(&month, complete) {
                                add(jsonl(&day, complete));
                            }
                        }
                    }
                }
                Kind::Agy => add(dirs(&root, complete)
                    .into_iter()
                    .map(|c| c.join(".system_generated/logs/transcript.jsonl"))
                    .collect()),
            }
        }
    }
    out
}

/// What a turn's end names, with what else belongs to its session: a Claude
/// Code session's sub-agent files, the Codex threads written that day.
fn expand(wanted: Vec<Wanted>, complete: &mut bool) -> Vec<(Kind, PathBuf, Option<Asker>)> {
    let mut out = vec![];
    for mut w in wanted {
        let Some(path) = accepted(w.kind, &w.path, complete) else {
            continue;
        };
        w.path = path;
        match w.kind {
            Kind::Claude => {
                if let (Some(dir), Some(stem)) = (w.path.parent(), w.path.file_stem()) {
                    let subagents = dir.join(stem).join("subagents");
                    out.extend(
                        jsonl(&subagents, complete)
                            .into_iter()
                            .map(|p| (w.kind, p, None)),
                    );
                }
            }
            Kind::Codex => {
                if let Some(dir) = w.path.parent() {
                    let others = jsonl(dir, complete).into_iter().filter(|p| *p != w.path);
                    out.extend(others.map(|p| (w.kind, p, None)));
                }
            }
            Kind::Agy => {}
        }
        out.push((w.kind, w.path, w.from));
    }
    out
}

/// The files to read: those changed since their last reading, and those a
/// turn's end named, whose session it says.
fn list(
    wanted: Option<Vec<Wanted>>,
    follows: HashMap<String, Follow>,
    now: u64,
    complete: &mut bool,
) -> Vec<Job> {
    let since = now.saturating_sub(DAYS * DAY);
    let candidates = match wanted {
        None => scan(complete),
        Some(w) => expand(w, complete),
    };
    let mut positions = HashMap::<String, usize>::new();
    let mut jobs = Vec::<Job>::new();
    for (kind, path, from) in candidates {
        let Some(meta) = existing(std::fs::metadata(&path), complete) else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            *complete = false;
            continue;
        };
        let modified = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        if !meta.is_file() || (from.is_none() && modified < since) {
            continue;
        }
        let Some(path) = existing(path.canonicalize(), complete) else {
            continue;
        };
        let key = key_of(kind, &path);
        let follow = follows.get(&key).cloned().unwrap_or_default();
        if from.is_none()
            && follow.read > 0
            && meta.len() == follow.offset
            && !read::labels_changed(kind, &path, &follow)
        {
            continue;
        }
        if let Some(&i) = positions.get(&key) {
            jobs[i].from = jobs[i].from.or(from);
            continue;
        }
        positions.insert(key.clone(), jobs.len());
        jobs.push(Job {
            kind,
            key,
            path,
            follow,
            size: meta.len(),
            from,
            seen: HashMap::new(),
        });
    }
    // The newest last, so that they are read first.
    jobs.sort_by_key(|j| std::cmp::Reverse(j.size.saturating_sub(j.follow.offset)));
    jobs
}

/// Starts the background pass and keeps it up.
pub(crate) fn start(core: &mut Core) {
    pass(core, None);
    stats::gather(core);
    prices::load_or_refresh(core, false);
    let me = core.me.clone();
    crate::serve::slow::spawn("usage.timer", async move {
        loop {
            tokio::time::sleep(KEEP_UP).await;
            let Some(core) = me.upgrade() else { return };
            let mut core = core.borrow_mut();
            pass(&mut core, None);
            prices::load_or_refresh(&mut core, false);
        }
    });
}

/// Reads the agents' files: all that changed in the retention window, or the
/// ones `wanted` names. One reading runs at a time; what is asked for
/// meanwhile runs after it.
fn pass(core: &mut Core, wanted: Option<Vec<Wanted>>) {
    let s = &mut core.usage;
    if s.running || s.retrying {
        s.enqueue(wanted);
        return;
    }
    core.usage.running = true;
    core.usage.whole = wanted.is_none();
    let db = core.terminals.data().join("core.db");
    let now = core.seams.now().get();
    let wall = crate::effects::wall().get();
    let me = core.me.clone();
    // One producer per service, one batch ahead. A scan, its follow and
    // deduplication tables and all pending paths stay on the reader.
    // Closing the channel alone cannot prove that the worker finished.
    enum Batch {
        Files(Vec<(Job, FileRead)>),
        Complete,
    }
    let retry = wanted.clone();
    let (batches, mut receive) = tokio::sync::mpsc::channel(1);
    std::thread::spawn(move || {
        let Ok(follows) = crate::store::Store::snapshot(&db, |tx| tx.usage_follows()) else {
            return;
        };
        let mut complete = true;
        let mut jobs = list(wanted, follows, wall, &mut complete);
        while !jobs.is_empty() && !batches.is_closed() {
            let mut batch = Vec::new();
            let mut bytes = 0u64;
            while bytes < BATCH
                && batch.len() < 8
                && let Some(mut job) = jobs.pop()
            {
                if batches.is_closed() {
                    return;
                }
                bytes = bytes.saturating_add(job.size.saturating_sub(job.follow.offset));
                if job.kind == Kind::Claude && job.follow.offset > 0 {
                    let Ok(seen) = crate::store::Store::snapshot(&db, |tx| tx.usage_seen(&job.key))
                    else {
                        complete = false;
                        continue;
                    };
                    job.seen = seen;
                }
                match read::read(job.kind, &job.path, job.follow.clone(), &mut job.seen, now) {
                    Ok(found) => batch.push((job, found)),
                    Err(_) => complete = false,
                }
            }
            if !batch.is_empty() && batches.blocking_send(Batch::Files(batch)).is_err() {
                return;
            }
        }
        if complete {
            let _ = batches.blocking_send(Batch::Complete);
        }
    });
    crate::serve::slow::spawn("usage.batch", async move {
        let complete = loop {
            match receive.recv().await {
                Some(Batch::Complete) => break true,
                None => break false,
                Some(Batch::Files(done)) => {
                    let Some(core) = me.upgrade() else { return };
                    if write(&mut core.borrow_mut(), done).is_err() {
                        break false;
                    }
                    tokio::task::yield_now().await;
                }
            }
        };
        let Some(core) = me.upgrade() else { return };
        let mut core = core.borrow_mut();
        // Backfill only after all the transcript cursors are available.
        if complete && core.usage.whole {
            history_pass(&mut core);
        } else {
            finish(&mut core, complete, retry);
        }
    });
}

fn history_pass(core: &mut Core) {
    let now = core.seams.now().get();
    let since = now.saturating_sub(DAYS * DAY);
    let wall_now = crate::effects::wall().get();
    let wall_since = wall_now.saturating_sub(DAYS * DAY);
    let db = core.terminals.data().join("core.db");
    aside(
        core,
        move || {
            let (follows, seen_opencode, seen_codex, seen_agy) =
                crate::store::Store::snapshot(&db, |tx| {
                    let follows = tx.usage_follows()?;
                    let seen_opencode = tx.usage_seen(history::OPENCODE_KEY)?;
                    let seen_codex = tx.usage_seen(history::CODEX_DB_KEY)?;
                    let mut seen_agy = HashMap::new();
                    for key in follows.keys() {
                        if key.starts_with(history::AGY_DB_PREFIX) {
                            seen_agy.insert(key.clone(), tx.usage_seen(key)?);
                        }
                    }
                    Ok((follows, seen_opencode, seen_codex, seen_agy))
                })
                .ok()?;
            let snap = history::Snapshot {
                home: crate::terminal::home(),
                now,
                since,
                wall_now,
                wall_since,
                follows,
                seen_opencode,
                seen_codex,
                seen_agy,
                read_agy: crate::agents::find("agy").is_some(),
                read_opencode: crate::agents::find("opencode").is_some(),
                read_codex: crate::agents::find("codex").is_some(),
            };
            Some(history::read_all(snap))
        },
        |core, found| {
            let complete = found.flatten().is_some_and(|(sources, complete)| {
                (sources.is_empty() || write_history(core, sources).is_ok()) && complete
            });
            finish(core, complete, None);
        },
    );
}

fn write_history(core: &mut Core, sources: Vec<history::HistorySource>) -> Result<(), Error> {
    let now = core.seams.now();
    let mut any = false;
    effects::write(core, |tx| {
        let projects = tx.projects().map_err(effects::stored)?;
        for src in sources {
            any |= store_history(tx, src, now, &projects).map_err(effects::stored)?;
        }
        Ok(())
    })?;
    if any {
        changed(core);
    }
    Ok(())
}

fn store_history(
    tx: &mut crate::store::Tx,
    src: history::HistorySource,
    now: Time,
    projects: &[Project],
) -> crate::store::Result<bool> {
    tx.usage_put_follow(&src.follow_key, &src.follow)?;
    if !src.seen.is_empty() {
        tx.usage_put_seen(&src.follow_key, &src.seen)?;
    }
    let mut changed = false;
    for hs in src.sessions {
        let old = tx.usage_session(hs.agent, &hs.session)?;
        if hs.backfill_only && old.is_some() {
            continue;
        }
        let mut s = old.clone().unwrap_or_else(|| UsageSession {
            agent: hs.agent.into(),
            session: hs.session.clone(),
            terminal: None,
            folder: None,
            project: None,
            models: vec![],
            first: Time::ZERO,
            last: Time::ZERO,
            tokens: Default::default(),
            sub_agents: Default::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            read: now,
            turns: vec![],
            more_turns: 0,
            unread: 0,
            waits: vec![],
            worker: false,
        });
        for t in &hs.turns {
            let time = Time::new(t.time).filter(|t| t.get() > 0).unwrap_or(now);
            let end = Time::new(t.end).filter(|t| t.get() > 0).unwrap_or(time);
            let turn = UsageTurn {
                time,
                end,
                model: t.model.clone(),
                sub_agent: t.sub_agent,
                tokens: t.tokens.clone(),
                writes: vec![],
            };
            tx.usage_add_turn(hs.agent, &hs.session, &t.key, &turn)?;
            s.tokens.add(&turn.tokens);
            if t.sub_agent {
                s.sub_agents.add(&turn.tokens);
            }
            if let Some(m) = &t.model
                && !s.models.contains(m)
            {
                s.models.push(m.clone());
            }
            s.first = if s.first == Time::ZERO {
                time
            } else {
                s.first.min(time)
            };
            s.last = s.last.max(end);
        }
        if s.folder.is_none() {
            s.folder = hs.folder;
        }
        if s.project.is_none() {
            s.project = project_of(s.folder.as_deref(), projects);
        }
        if let Some(kind) = Kind::of(hs.agent) {
            s.note = note(kind, s.unread);
        }
        if s.tokens.total > 0 && (old.as_ref() != Some(&s) || !hs.turns.is_empty()) {
            s.read = now;
            tx.usage_put_session(&s)?;
            changed = true;
        }
    }
    Ok(changed)
}

fn finish(core: &mut Core, mut complete: bool, retry: Option<Vec<Wanted>>) {
    if complete && core.usage.whole {
        let now = core.seams.now();
        let turns = now.get().saturating_sub((DAYS + 1) * DAY);
        let files = now.get().saturating_sub((DAYS + 2) * DAY);
        complete = effects::write(core, |tx| {
            tx.usage_prune(turns, files).map_err(effects::stored)
        })
        .is_ok();
        if complete {
            core.usage.read = Some(now);
        }
    }
    let s = &mut core.usage;
    s.running = false;
    if complete {
        s.failures = 0;
        next(core);
        return;
    }
    // Reuse the bounded hook backlog, including terminal attribution.
    // Retry from committed offsets after 1, 2, 4, ... up to 32 seconds.
    s.enqueue(retry);
    s.retrying = true;
    let delay = Duration::from_secs(1 << s.failures);
    s.failures = (s.failures + 1).min(5);
    let me = core.me.clone();
    crate::serve::slow::spawn("usage.retry", async move {
        tokio::time::sleep(delay).await;
        let Some(core) = me.upgrade() else { return };
        let mut core = core.borrow_mut();
        core.usage.retrying = false;
        next(&mut core);
    });
}

fn next(core: &mut Core) {
    let again = std::mem::take(&mut core.usage.again);
    // Alternate on sustained overflow so a full scan cannot indefinitely
    // displace the explicit session attributions already waiting.
    if (!core.usage.whole || again.is_empty()) && std::mem::take(&mut core.usage.whole_again) {
        core.usage.again = again;
        pass(core, None);
    } else if !again.is_empty() {
        pass(core, Some(again));
    }
}

/// `glance.usage` says the figures changed.
fn changed(core: &mut Core) {
    core.usage.changed = core
        .seams
        .now()
        .max(Time::new(core.usage.changed.get() + 1).unwrap_or(Time::ZERO));
    questions::refresh(core);
}

/// The project of Align52's that holds `folder`: the deepest.
fn project_of(folder: Option<&str>, projects: &[Project]) -> Option<ProjectId> {
    let folder = Path::new(folder?);
    projects
        .iter()
        .filter(|p| folder.starts_with(&p.folder))
        .max_by_key(|p| p.folder.len())
        .map(|p| p.id)
}

fn note(kind: Kind, unread: u64) -> Option<String> {
    let own = match kind {
        Kind::Agy => {
            Some("Antigravity's transcript can miss a generation, so these figures can be short.")
        }
        _ => None,
    };
    let unread = (unread > 0).then(|| {
        format!("{unread} of its records named no token counts and are not in these figures.")
    });
    match (own, unread) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.map(str::to_owned).or(b),
    }
}

fn write(core: &mut Core, done: Vec<(Job, FileRead)>) -> Result<(), Error> {
    let now = core.seams.now();
    let mut any = false;
    effects::write(core, |tx| {
        let projects = tx.projects().map_err(effects::stored)?;
        for (job, found) in done {
            any |= store(tx, &job, found, now, &projects).map_err(effects::stored)?;
        }
        Ok(())
    })?;
    if any {
        changed(core);
    }
    Ok(())
}

/// Writes what one reading of one file found. True when a figure changed.
fn store(
    tx: &mut crate::store::Tx,
    job: &Job,
    found: FileRead,
    now: Time,
    projects: &[Project],
) -> crate::store::Result<bool> {
    let kind = job.kind;
    let agent = kind.id();
    tx.usage_put_follow(&job.key, &found.follow)?;
    if !found.seen.is_empty() {
        tx.usage_put_seen(&job.key, &found.seen)?;
    }
    let mut changed = job.follow.label != found.follow.label
        || job.follow.assignments != found.follow.assignments;
    // A file does not say whose limits it read, as a session does not.
    if (found.plan.is_some() || !found.limits.is_empty())
        && let Whose::Keep(account) = whose(tx, agent, &found.limits, false)?
    {
        changed |= merge_limits(
            tx,
            agent,
            account,
            found.plan.clone(),
            None,
            found.limits.clone(),
            None,
            None,
        )?;
    }
    let id = (found.follow.session.clone())
        .or_else(|| (job.path.file_stem()).map(|s| s.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let old = tx.usage_session(agent, &id)?;
    let mut s = old.clone().unwrap_or_else(|| UsageSession {
        agent: agent.into(),
        session: id.clone(),
        terminal: None,
        folder: None,
        project: None,
        models: vec![],
        first: Time::ZERO,
        last: Time::ZERO,
        tokens: Default::default(),
        sub_agents: Default::default(),
        agent_cost_usd: None,
        value_usd: None,
        known: Known::Measured,
        note: None,
        read: now,
        turns: vec![],
        more_turns: 0,
        unread: 0,
        waits: vec![],
        worker: false,
    });
    for t in &found.turns {
        let time = Time::new(t.time).filter(|t| t.get() > 0).unwrap_or(now);
        let end = Time::new(t.end).filter(|t| t.get() > 0).unwrap_or(time);
        let turn = UsageTurn {
            time,
            end,
            model: t.model.clone(),
            sub_agent: t.sub_agent,
            tokens: kind.tokens(&t.count),
            writes: vec![],
        };
        tx.usage_add_turn(agent, &id, &t.key, &turn)?;
        s.tokens.add(&turn.tokens);
        if t.sub_agent {
            s.sub_agents.add(&turn.tokens);
        }
        if let Some(m) = &t.model
            && !s.models.contains(m)
        {
            s.models.push(m.clone());
        }
        s.first = if s.first == Time::ZERO {
            time
        } else {
            s.first.min(time)
        };
        s.last = s.last.max(end);
    }
    if s.folder.is_none() || !found.follow.sub_agent {
        s.folder = found.follow.folder.clone().or(s.folder);
    }
    if found.cost.is_some() {
        s.agent_cost_usd = found.cost;
    }
    s.unread += found.missing;
    if let Some(from) = job.from {
        s.terminal = from.terminal.or(s.terminal);
        s.project = Some(from.project);
    }
    if s.project.is_none() {
        s.project = project_of(s.folder.as_deref(), projects);
    }
    s.note = note(kind, s.unread);
    let counted = s.tokens.total > 0 || s.unread > 0 || job.from.is_some();
    if counted && (old.as_ref() != Some(&s) || !found.turns.is_empty()) {
        s.read = now;
        tx.usage_put_session(&s)?;
        changed = true;
    }
    Ok(changed)
}

/// Whom `agent`'s folder is signed in as, as it was last named: the
/// account its last answer named; while it was never asked, the account
/// read last. None where its last answer named nobody (a key, another
/// provider, no answer) or no account was ever named.
fn signed_in(tx: &crate::store::Tx, agent: &str) -> crate::store::Result<Option<UsageAccount>> {
    match tx.usage_account(agent, &folder_key(agent))? {
        Some(last) => Ok(Some(last).filter(|a| !a.key.is_empty())),
        None => {
            let newest = |l: &AgentLimits| l.windows.iter().map(|w| w.read).max();
            let named = tx.usage_limits()?.into_iter();
            let named = named.filter(|l| l.agent == agent && l.account.is_some());
            Ok(named.max_by_key(newest).and_then(|l| l.account))
        }
    }
}

/// Keeps what `agent`'s folder was last answered to be signed in as: `who`,
/// or nobody (`''`). Returns whether it changed.
fn answered_as(
    tx: &crate::store::Tx,
    agent: &str,
    who: Option<&UsageAccount>,
) -> crate::store::Result<bool> {
    let folder = folder_key(agent);
    let nobody = UsageAccount {
        key: String::new(),
        name: String::new(),
    };
    let who = who.unwrap_or(&nobody);
    if tx.usage_account(agent, &folder)?.as_ref() == Some(who) {
        return Ok(false);
    }
    tx.usage_put_account(agent, &folder, who)?;
    Ok(true)
}

/// Whether `agent` has limits of a named account. One that has none keeps
/// its readings as it did before accounts were told apart.
fn has_named(tx: &crate::store::Tx, agent: &str) -> crate::store::Result<bool> {
    Ok((tx.usage_limits()?.iter()).any(|l| l.agent == agent && l.account.is_some()))
}

/// What becomes of a reading of `agent`'s limits that cannot say whose it
/// is: a session's, or one read from its files.
#[derive(Debug, PartialEq)]
enum Whose {
    /// Kept as this account's; without one only while the agent has no
    /// named limits.
    Keep(Option<UsageAccount>),
    /// Kept once whom the agent is signed in as is known.
    Ask,
    /// Kept nowhere: nobody could name its account.
    Leave,
}

/// [`Whose`] for a reading `limits` of `agent`'s. The account the folder is
/// signed in as ([`signed_in`]) takes a reading of its windows going on
/// ([`limits::continues`]); one that cannot be is asked about where
/// `may_ask`, else left.
fn whose(
    tx: &crate::store::Tx,
    agent: &str,
    limits: &[UsageLimit],
    may_ask: bool,
) -> crate::store::Result<Whose> {
    if !has_named(tx, agent)? {
        return Ok(Whose::Keep(None));
    }
    let Some(last) = signed_in(tx, agent)? else {
        return Ok(if may_ask { Whose::Ask } else { Whose::Leave });
    };
    let rows = tx.usage_limits()?;
    let row = (rows.iter())
        .find(|l| l.agent == agent && l.account.as_ref().is_some_and(|a| a.key == last.key));
    let other = row.is_some_and(|row| {
        limits.iter().any(|next| {
            (row.windows.iter())
                .find(|w| w.kind == next.kind && w.name == next.name)
                .is_some_and(|prev| !limits::continues(prev, next))
        })
    });
    Ok(match (other, may_ask) {
        (false, _) => Whose::Keep(Some(last)),
        (true, true) => Whose::Ask,
        (true, false) => Whose::Leave,
    })
}

/// Keeps a reading `limits` of `agent`'s that waited on whom it is signed
/// in as, `who` as the check answered: that account's; without an answer
/// nowhere, unless the agent has no named limits, which keep it as before.
fn kept_as_answered(
    tx: &crate::store::Tx,
    agent: &str,
    who: Option<UsageAccount>,
    limits: Vec<UsageLimit>,
) -> crate::store::Result<bool> {
    match who {
        Some(who) => {
            let changed = answered_as(tx, agent, Some(&who))?;
            Ok(merge_limits(tx, agent, Some(who), None, None, limits, None, None)? | changed)
        }
        None if !has_named(tx, agent)? => {
            merge_limits(tx, agent, None, None, None, limits, None, None)
        }
        None => Ok(false),
    }
}

/// Adds windows to an agent's limits, each replacing an older reading of
/// the same window. A whole reading from `source` replaces that source's.
/// They are the limits of `account`, or of none; the first reading of a
/// named account takes the limits the agent had without a name.
#[allow(clippy::too_many_arguments)]
fn merge_limits(
    tx: &crate::store::Tx,
    agent: &str,
    account: Option<UsageAccount>,
    plan: Option<String>,
    limited: Option<bool>,
    windows: Vec<UsageLimit>,
    source: Option<LimitSource>,
    provider: Option<ProviderReading>,
) -> crate::store::Result<bool> {
    let key = account.as_ref().map(|a| a.key.clone());
    let acct = key.as_deref().unwrap_or("");
    let mine: Vec<AgentLimits> = (tx.usage_limits()?.into_iter())
        .filter(|l| l.agent == agent)
        .collect();
    let keyed = |l: &&AgentLimits| l.account.as_ref().map(|a| a.key.as_str()) == key.as_deref();
    let mut old = mine.iter().find(keyed).cloned();
    let mut adopted = false;
    if old.is_none()
        && let Some(key) = &key
        && let Some(nameless) = mine.iter().find(|l| l.account.is_none())
    {
        tx.usage_adopt_limits(agent, key)?;
        old = Some(nameless.clone());
        adopted = true;
    }
    let mut l = old.clone().unwrap_or_else(|| AgentLimits {
        agent: agent.into(),
        plan: None,
        limited: None,
        windows: vec![],
        reading: false,
        provider: None,
        account: None,
        current: false,
    });
    l.account = account;
    l.current = false;
    l.provider = provider.or(l.provider);
    if let Some(source) = source {
        l.windows.retain(|w| w.source != source);
    }
    // A title command can repeat the same snapshot several times a second.
    // Keep its reading time while fresh so repeats do not wake every usage view.
    let mut windows = windows;
    windows.retain(|w| {
        w.source != LimitSource::StatusPayload
            || !l.windows.iter().any(|old| {
                old.source == w.source
                    && old.name == w.name
                    && old.kind == w.kind
                    && old.state == w.state
                    && w.read.get().saturating_sub(old.read.get()) < FRESH
            })
    });
    if let Some(prev) = &old {
        for w in &prev.windows {
            if let LimitState::Used { percent, resets } = w.state {
                tx.usage_seed_limit_reading(
                    agent,
                    acct,
                    w.kind,
                    &w.name,
                    w.read.get(),
                    percent,
                    resets.map(Time::get),
                )?;
            }
        }
    }
    for w in &mut windows {
        w.elsewhere = None;
        if let LimitState::Used { percent, resets } = w.state {
            tx.usage_record_limit_reading(
                agent,
                acct,
                w.kind,
                &w.name,
                w.read.get(),
                percent,
                resets.map(Time::get),
            )?;
        }
    }
    read::merge(&mut l.windows, windows);
    l.plan = plan.or(l.plan);
    l.limited = limited.or(l.limited);
    if !adopted && old.as_ref() == Some(&l) {
        return Ok(false);
    }
    tx.usage_put_limits(&l)?;
    Ok(true)
}

/// A file a hook named, when it is one of its agent's own session files.
fn accepted(kind: Kind, named: &Path, complete: &mut bool) -> Option<PathBuf> {
    let path = existing(named.canonicalize(), complete)?;
    if path.extension().is_none_or(|e| e != "jsonl") {
        return None;
    }
    let mut roots = roots(kind)
        .into_iter()
        .filter_map(|r| existing(r.canonicalize(), complete));
    roots.any(|r| path.starts_with(r)).then_some(path)
}

/// `session.turn_usage`: a turn of this session ended, or its agent
/// reported limits. The reading runs after the answer.
pub(crate) fn turn(cx: &mut Cx, args: TurnUsage) -> Result<(), Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(Code::Denied, "Usage comes from a session."));
    };
    let session = questions::session(cx.core, terminal)?;
    let Some(kind) = Kind::of(&session.agent) else {
        return Ok(());
    };
    let now = cx.core.seams.now();
    let source = match kind {
        Kind::Claude => Some(LimitSource::StatusLine),
        Kind::Agy => Some(LimitSource::StatusPayload),
        Kind::Codex => None,
    };
    let invalid = || {
        Error::new(
            Code::Invalid,
            "The usage reading does not match this session.",
        )
    };
    if args.limits.len() > 32
        || args.limits.iter().any(|l| {
            Some(l.source) != source
                || l.name.trim().is_empty()
                || l.name.len() > 256
                || matches!(l.state, LimitState::Used { percent, .. } if !(0. ..=1000.).contains(&percent))
        })
    {
        return Err(invalid());
    }
    if !args.limits.is_empty() {
        let limits: Vec<UsageLimit> = (args.limits.into_iter())
            .map(|l| UsageLimit { read: now, ..l })
            .collect();
        // A session's reading cannot say whose it is: the folder's account's,
        // unless it cannot be that account's window going on; then whom
        // Claude Code is signed in as is read first, not again for a while
        // after an answer that named nobody.
        let folder = folder_key(kind.id());
        let waits = (cx.core.usage.claude_asked.get(&folder)).is_some_and(|b| b.waits(now.get()));
        let may_ask = kind == Kind::Claude && !cfg!(feature = "fixtures") && !waits;
        match effects::read(cx.core, |tx| whose(tx, kind.id(), &limits, may_ask))? {
            Whose::Keep(account) => keep_limits(cx.core, kind, account, limits)?,
            Whose::Ask => ask_who(cx.core, kind, folder, limits),
            Whose::Leave => {}
        }
    }
    if let Some(path) = args.transcript.filter(|p| p.len() <= 4096) {
        let from = Asker {
            terminal: session.terminal_id,
            project: session.project_id,
        };
        pass(
            cx.core,
            Some(vec![Wanted {
                kind,
                path: path.into(),
                from: Some(from),
            }]),
        );
    }
    if kind == Kind::Claude {
        refresh_claude(cx.core, false);
    }
    Ok(())
}

/// Marks the account each agent is signed in to now (`current`, by agent)
/// and leaves out an account with no share known any more, unless it is
/// the one signed in now or its agent's only one: a window whose reset has
/// passed is not known. Returns how many accounts each agent had.
fn listed(
    limits: &mut Vec<AgentLimits>,
    current: &HashMap<String, Option<UsageAccount>>,
) -> HashMap<String, usize> {
    let mut count: HashMap<String, usize> = HashMap::new();
    for l in limits.iter_mut() {
        *count.entry(l.agent.clone()).or_default() += 1;
        let now_key = current
            .get(&l.agent)
            .and_then(|a| a.as_ref())
            .map(|a| &a.key);
        l.current = l.account.as_ref().is_some_and(|a| Some(&a.key) == now_key);
    }
    limits.retain(|l| {
        l.account.is_none()
            || l.current
            || count.get(&l.agent).is_some_and(|n| *n <= 1)
            || (l.windows.iter()).any(|w| matches!(w.state, LimitState::Used { .. }))
    });
    count
}

/// Keeps a session's reading of its agent's limits as `account`'s, or as
/// none ([`whose`]).
fn keep_limits(
    core: &mut Core,
    kind: Kind,
    account: Option<UsageAccount>,
    limits: Vec<UsageLimit>,
) -> Result<(), Error> {
    let changed = effects::write(core, |tx| {
        merge_limits(tx, kind.id(), account, None, None, limits, None, None)
            .map_err(effects::stored)
    })?;
    if changed {
        self::changed(core);
    }
    Ok(())
}

/// Asks whom Claude Code is signed in as for a session's reading `limits`
/// that may be another account's, one check at a time ([`hold`]), and keeps
/// the readings that waited as the answer says ([`kept_as_answered`]).
fn ask_who(core: &mut Core, kind: Kind, folder: String, limits: Vec<UsageLimit>) {
    if !hold(&mut core.usage.claude_who, limits) {
        return;
    }
    aside(
        core,
        || who_claude("claude"),
        move |core, who| {
            let who = who.flatten();
            let limits = core.usage.claude_who.take().unwrap_or_default();
            let now = core.seams.now().get();
            note_answer(&mut core.usage.claude_asked, folder, who.is_some(), now);
            // No session waits on it any more: one that cannot be stored is
            // left, as the next reading comes.
            let changed = effects::write(core, |tx| {
                kept_as_answered(tx, kind.id(), who, limits).map_err(effects::stored)
            });
            if changed.unwrap_or(false) {
                self::changed(core);
            }
        },
    );
}

/// How long a folder's sign-in is not asked again after an answer that
/// named nobody: this much longer after each, up to [`BACKOFF_MOST`].
const BACKOFF: u64 = 2 * 60_000;
const BACKOFF_MOST: u64 = 10 * 60_000;

/// When a folder's sign-in may be asked again ([`note_answer`]).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Backoff {
    until: u64,
    failed: u64,
}

impl Backoff {
    fn waits(&self, now: u64) -> bool {
        now < self.until
    }
}

/// Notes an answer to whom `folder` is signed in as: one that named an
/// account ends its back-off; one that named nobody, or none, makes it
/// [`BACKOFF`] longer, up to [`BACKOFF_MOST`].
fn note_answer(backoffs: &mut HashMap<String, Backoff>, folder: String, named: bool, now: u64) {
    if named {
        backoffs.remove(&folder);
        return;
    }
    if backoffs.len() >= 64
        && !backoffs.contains_key(&folder)
        && let Some((oldest, _)) = backoffs.iter().min_by_key(|(_, b)| b.until)
    {
        backoffs.remove(&oldest.clone());
    }
    let b = backoffs.entry(folder).or_default();
    b.failed = (b.failed + 1).min(BACKOFF_MOST / BACKOFF);
    b.until = now + (BACKOFF * b.failed).min(BACKOFF_MOST);
}

/// Holds a session's reading `limits` for the check of whom the agent is
/// signed in as, `held` being the readings that wait on the one running:
/// true when none runs yet, and it is to start. One check runs at a time; a
/// reading that comes while it runs waits for its answer, the newest of
/// each window only, so that many sessions and a status line that changes
/// often start no pile of processes.
fn hold(held: &mut Option<Vec<UsageLimit>>, limits: Vec<UsageLimit>) -> bool {
    match held {
        Some(waiting) => {
            read::merge(waiting, limits);
            // A stalled sign-in must not accumulate arbitrary window names.
            if waiting.len() > 128 {
                waiting.sort_by_key(|l| std::cmp::Reverse(l.read));
                waiting.truncate(128);
            }
            false
        }
        None => {
            *held = Some(limits);
            true
        }
    }
}

/// Whom Claude Code is signed in as, asked as its limits are
/// ([`ask_claude`]): `program` with the sign-in its sessions run with
/// ([`crate::agents::sign_in_words`]). Its email only; never a token. A
/// build with the test fixtures never runs it.
fn who_claude(program: &str) -> Option<UsageAccount> {
    if cfg!(feature = "fixtures") {
        return None;
    }
    let start = crate::agents::Start {
        program: crate::terminal::find(program)?,
        head: vec![],
        theirs: false,
    };
    let sign_in = crate::agents::sign_in_words("claude");
    let args = ["auth", "status", "--json"];
    let limit = crate::agents::checks::LIMIT;
    let (_, streams) = crate::agents::checks::output_in(&start, &args, limit, &sign_in).ok()?;
    streams.iter().find_map(|s| limits::claude_account(s))
}

/// The file in Align52's folder for Claude Code that says its `get_usage`
/// failed, so that a run passes its limits through a status line instead
/// (`agents::claude`).
pub const STATUS_LINE: &str = "limits-by-status-line";

/// Reads Claude Code's limits with `get_usage` when the last reading is
/// older than [`FRESH`], or at once when `asked`; one process at a time.
/// A build with the test fixtures never runs the person's Claude Code.
fn refresh_claude(core: &mut Core, asked: bool) {
    if cfg!(feature = "fixtures") || core.usage.claude_reading {
        return;
    }
    let now = core.seams.now().get();
    if !asked
        && core
            .usage
            .claude_last
            .is_some_and(|t| now.saturating_sub(t) < FRESH)
    {
        return;
    }
    core.usage.claude_reading = true;
    core.usage.claude_last = Some(now);
    let folder =
        crate::agents::find("claude").map(|a| crate::agents::home(core.terminals.data(), a));
    aside(
        core,
        move || {
            let Some(folder) = folder else {
                return (
                    Err("Claude Code is not one of Align52's agents.".into()),
                    None,
                );
            };
            // Whose limits they are, asked as they are, also where the
            // reading fails: that account's limits are not known then.
            let got = ask_claude("claude", &folder);
            (got, who_claude("claude"))
        },
        |core, got| {
            core.usage.claude_reading = false;
            let now = core.seams.now();
            let (got, who) = got.map_or((None, None), |(got, who)| (Some(got), who));
            note_answer(
                &mut core.usage.claude_asked,
                folder_key("claude"),
                who.is_some(),
                now.get(),
            );
            let got = got.unwrap_or_else(|| Err("The reading ended without an answer.".into()));
            let reading = got.and_then(|v| limits::claude_reading(&v, now));
            let folder = crate::agents::find("claude")
                .map(|a| crate::agents::home(core.terminals.data(), a));
            let (reading, source) = match reading {
                Ok(r) => {
                    if let Some(f) = &folder {
                        let _ = std::fs::remove_file(f.join(STATUS_LINE));
                    }
                    (r, Some(LimitSource::GetUsage))
                }
                Err(why) => {
                    if let Some(f) = &folder {
                        let _ = std::fs::create_dir_all(f);
                        let _ = std::fs::write(f.join(STATUS_LINE), b"");
                    }
                    let unknown = |kind, name: &str| UsageLimit {
                        kind,
                        name: name.into(),
                        state: LimitState::Unknown { why: why.clone() },
                        read: now,
                        source: LimitSource::GetUsage,
                        elsewhere: None,
                    };
                    let windows = vec![
                        unknown(LimitKind::FiveHour, "five_hour"),
                        unknown(LimitKind::Weekly, "seven_day"),
                    ];
                    // A status line's newer reading stays.
                    (
                        limits::Reading {
                            windows,
                            ..Default::default()
                        },
                        None,
                    )
                }
            };
            let changed = effects::write(core, |tx| {
                kept_as_read(tx, "claude", who, reading, source).map_err(effects::stored)
            });
            if changed.unwrap_or(true) {
                self::changed(core);
            }
        },
    );
}

/// Keeps Claude Code's own reading of its limits, read with whom it is
/// signed in as (`who`): as that account's, also a reading that failed;
/// without an account nowhere while the agent has named limits, and then
/// no account is signed in now. An agent without named limits keeps it as
/// before accounts were told apart.
fn kept_as_read(
    tx: &crate::store::Tx,
    agent: &str,
    who: Option<UsageAccount>,
    reading: limits::Reading,
    source: Option<LimitSource>,
) -> crate::store::Result<bool> {
    let merge = |account| {
        merge_limits(
            tx,
            agent,
            account,
            reading.plan,
            reading.limited,
            reading.windows,
            source,
            reading.provider,
        )
    };
    match who {
        Some(who) => {
            let changed = answered_as(tx, agent, Some(&who))?;
            Ok(merge(Some(who))? | changed)
        }
        None if !has_named(tx, agent)? => merge(None),
        None => answered_as(tx, agent, None),
    }
}

/// Asks `program` for its usage in `folder`, Align52's own folder for it,
/// with the sign-in its sessions run with
/// ([`crate::agents::sign_in_words`]).
fn ask_claude(program: &str, folder: &Path) -> Result<Value, String> {
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let probe = crate::agents::Probe {
        argv: std::iter::once(program.to_owned())
            .chain(limits::CLAUDE_ARGS.iter().map(|a| (*a).to_owned()))
            .collect(),
        input: limits::claude_request(),
        read: Box::new(|line| limits::claude_answer(line).map(|r| r.map(|v| vec![v.to_string()]))),
    };
    let sign_in = crate::agents::sign_in_words("claude");
    let got = crate::agents::checks::probe_in(probe, folder, false, &sign_in)?;
    serde_json::from_str(got.first().map_or("null", String::as_str)).map_err(|e| e.to_string())
}

/// Whether the person has a status line of their own for Claude Code in
/// their settings or in the project's, which Align52 never replaces. A
/// settings file that cannot be read counts as having one.
pub fn own_status_line(cwd: Option<&Path>) -> bool {
    let user = roots(Kind::Claude)
        .into_iter()
        .filter_map(|p| p.parent().map(Path::to_owned));
    let mut files: Vec<PathBuf> = user
        .flat_map(|d| [d.join("settings.json"), d.join("settings.local.json")])
        .collect();
    if let Some(cwd) = cwd {
        files.push(cwd.join(".claude/settings.json"));
        files.push(cwd.join(".claude/settings.local.json"));
    }
    if cfg!(target_os = "macos") {
        files.push("/Library/Application Support/ClaudeCode/managed-settings.json".into());
    } else if cfg!(unix) {
        files.push("/etc/claude-code/managed-settings.json".into());
    }
    has_status_line(&files)
}

fn has_status_line(files: &[PathBuf]) -> bool {
    files.iter().any(|f| match std::fs::read(f) {
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .map_or(true, |v| v.get("statusLine").is_some_and(|s| !s.is_null())),
    })
}

/// The day of `ms` in a zone `zone` minutes east of UTC, counted from 1970.
fn day_index(ms: u64, zone: i32) -> i64 {
    (ms as i64 + i64::from(zone) * 60_000).div_euclid(DAY as i64)
}

fn day_start(index: i64, zone: i32) -> u64 {
    (index * DAY as i64 - i64::from(zone) * 60_000).max(0) as u64
}

fn day_name(index: i64) -> String {
    time::Date::from_julian_day((index + 2_440_588) as i32)
        .map(|d| format!("{:04}-{:02}-{:02}", d.year(), d.month() as u8, d.day()))
        .unwrap_or_default()
}

fn month_start(day: i64, offset: i32) -> i64 {
    let date = time::Date::from_julian_day((day + 2_440_588) as i32).expect("parsed day");
    let month = date.year() * 12 + date.month() as i32 - 1 + offset;
    let first = time::Date::from_calendar_date(
        month.div_euclid(12),
        time::Month::try_from((month.rem_euclid(12) + 1) as u8).unwrap(),
        1,
    )
    .unwrap();
    i64::from(first.to_julian_day()) - 2_440_588
}

fn day_parse(text: &str) -> Option<i64> {
    let mut parts = text.split('-');
    let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
    let month = time::Month::try_from(m.parse::<u8>().ok()?).ok()?;
    let date = time::Date::from_calendar_date(y.parse().ok()?, month, d.parse().ok()?).ok()?;
    Some(i64::from(date.to_julian_day()) - 2_440_588)
}

fn sources() -> Vec<UsageSource> {
    // Which agents' files name their sub-agents (docs/build/usage-service.md,
    // "Sources per agent"), and whose count can run short.
    let s = |agent: &str, tokens, turns, limits, note: Option<&str>| UsageSource {
        agent: agent.into(),
        tokens,
        turns,
        limits,
        note: note.map(str::to_owned),
        sub_agents: match agent {
            "claude" | "codex" | "opencode" => Known::Measured,
            _ => Known::Unknown,
        },
        short: agent == "agy",
    };
    vec![
        s(
            "claude",
            Known::Measured,
            true,
            Known::Measured,
            Some("Claude Code's own cost estimate is passed on as its own, never as a bill."),
        ),
        s(
            "codex",
            Known::Measured,
            true,
            Known::Measured,
            Some("Codex's limits are what its server said with its last answer."),
        ),
        s(
            "agy",
            Known::Measured,
            true,
            Known::Measured,
            note(Kind::Agy, 0).as_deref(),
        ),
        s("opencode", Known::Measured, true, Known::Unknown, None),
        s(
            "pi",
            Known::Unknown,
            false,
            Known::Unknown,
            Some("Only its hook's figures are read."),
        ),
    ]
}

/// `usage.read`.
#[allow(clippy::type_complexity)]
pub(crate) fn view(
    cx: &mut Cx,
    args: ReadUsage,
) -> Result<impl FnOnce(&dyn Fn() -> bool) -> Result<UsageView, Error> + Send + use<>, Error> {
    if !(-840..=840).contains(&args.zone) {
        return Err(Error::new(
            Code::Invalid,
            "The zone is not one of the world's.",
        ));
    }
    let now = cx.core.seams.now();
    let today = day_index(now.get(), args.zone);
    let day = match &args.day {
        Some(text) => {
            day_parse(text).ok_or_else(|| Error::new(Code::Invalid, "The day is not a date."))?
        }
        None => today,
    };
    if args.refresh {
        refresh_claude(cx.core, true);
        pass(cx.core, None);
        stats::gather(cx.core);
    }
    prices::load_or_refresh(cx.core, args.refresh);
    let earliest = month_start(today, -12);
    let max_to = (month_start(today, 1) - 1).max(today + 6);
    let parse = |text: &str| {
        day_parse(text).ok_or_else(|| Error::new(Code::Invalid, "The day is not a date."))
    };
    let explicit_range = args.from.is_some() || args.to.is_some();
    let (period_from, period_to) = match (&args.from, &args.to) {
        (Some(f), Some(t)) => (parse(f)?, parse(t)?),
        (Some(f), None) => (parse(f)?, today),
        (None, Some(t)) => {
            let to = parse(t)?;
            ((to - 6).max(earliest), to)
        }
        (None, None) => (today - 6, today),
    };
    let month = (earliest..=today).contains(&period_from)
        && period_from == month_start(period_from, 0)
        && period_to + 1 == month_start(period_from, 1);
    if period_from < earliest
        || period_from > today
        || period_to < period_from
        || period_to > max_to
    {
        return Err(Error::new(
            Code::Invalid,
            "Choose a date range within the retained months.",
        ));
    }
    let stats = stats::snapshot(cx.core, args.project);
    let choices = models::choices(cx.core);
    let prices = cx.core.usage.prices.table.clone();
    let claude_reading = cx.core.usage.claude_reading;
    let read = cx.core.usage.read;
    let reading = cx.core.usage.running;
    let db = cx.core.terminals.data().join("core.db");
    let view = View {
        args,
        now,
        today,
        day,
        period_from,
        period_to,
        earliest,
        explicit_range,
        month,
        stats,
        choices,
        prices,
        claude_reading,
        read,
        reading,
    };
    Ok(move |cancel: &dyn Fn() -> bool| {
        crate::store::Store::snapshot(&db, |tx| query(tx, view, cancel)).map_err(effects::stored)
    })
}

struct View {
    args: ReadUsage,
    now: Time,
    today: i64,
    day: i64,
    period_from: i64,
    period_to: i64,
    earliest: i64,
    explicit_range: bool,
    month: bool,
    stats: stats::Stats,
    choices: models::Choices,
    prices: std::sync::Arc<prices::PriceTable>,
    claude_reading: bool,
    read: Option<Time>,
    reading: bool,
}

fn query(
    tx: &crate::store::Tx,
    view: View,
    cancel: &dyn Fn() -> bool,
) -> crate::store::Result<UsageView> {
    let View {
        args,
        now,
        today,
        day,
        period_from,
        period_to,
        earliest,
        explicit_range,
        month,
        stats,
        choices,
        prices,
        claude_reading,
        read,
        reading,
    } = view;
    let previous = if month {
        month_start(period_from, -1)
    } else {
        period_from - (period_to - period_from + 1)
    };
    // Default reads (without from/to) return the last 30 days.
    // Explicit from/to reads return the exact requested day range.
    let (first, last) = if explicit_range {
        (period_from, period_to)
    } else {
        (today - 29, today)
    };
    let (from, to) = (
        day_start(first.min(previous), args.zone),
        day_start(last + 1, args.zone),
    );
    let (today_from, today_to) = (day_start(today, args.zone), day_start(today + 1, args.zone));
    // Sessions cover `day` when given, `from..=to` when an explicit range is
    // given without `day`, or today on a default read.
    let (day_from, day_to) = match &args.day {
        Some(_) => (day_start(day, args.zone), day_start(day + 1, args.zone)),
        None if explicit_range => (
            day_start(period_from, args.zone),
            day_start(period_to + 1, args.zone),
        ),
        None => (today_from, today_to),
    };
    let multi_day_sessions = args.day.is_none() && explicit_range && period_to > period_from;
    let since = from.min(day_from);
    let (sessions, mut turns, mut day_turns, mut limits, projects) = {
        (
            tx.usage_sessions_since(since)?,
            tx.usage_turns(from, to)?,
            tx.usage_turns(day_from, day_to)?,
            tx.usage_limits()?,
            tx.projects()?,
        )
    };
    turns.retain(|(agent, _, _, t)| !models::excluded_turn(agent, t.model.as_deref()));
    day_turns.retain(|(agent, _, _, t)| !models::excluded_turn(agent, t.model.as_deref()));
    let mut recorded_models: HashMap<String, Vec<String>> = HashMap::new();
    for (agent, _, _, t) in turns.iter().chain(day_turns.iter()) {
        if let Some(m) = &t.model {
            recorded_models
                .entry(agent.clone())
                .or_default()
                .push(m.clone());
        }
    }
    for s in &sessions {
        for m in &s.models {
            if !models::excluded_turn(&s.agent, Some(m)) {
                recorded_models
                    .entry(s.agent.clone())
                    .or_default()
                    .push(m.clone());
            }
        }
    }
    let normalizer = models::ModelNormalizer::build(&choices, &recorded_models, &prices);
    for (agent, _, key, t) in turns.iter_mut().chain(day_turns.iter_mut()) {
        let base = normalizer.normalize_opt(agent, t.model.as_deref(), &prices);
        if base != t.model {
            t.model = base;
            *key = models::rewrite_turn_key(key, t.model.as_deref());
        }
    }
    let sessions: HashMap<(String, String), UsageSession> = sessions
        .into_iter()
        .map(|mut s| {
            if s.project.is_none() {
                s.project = project_of(s.folder.as_deref(), &projects);
            }
            s.models = normalizer.normalize_list(&s.agent, &s.models, &prices);
            ((s.agent.clone(), s.session.clone()), s)
        })
        .collect();
    type DayKey = (i64, String, Option<String>, Option<ProjectId>);
    let mut days: BTreeMap<DayKey, (UsageDay, bool)> = BTreeMap::new();
    let mut instrument = UsageInstrument {
        earliest_month: day_name(earliest),
        ..Default::default()
    };
    let hours = (period_to - period_from + 1) as usize * 24;
    let range_start = day_start(period_from, args.zone);
    for (agent, session, _, t) in &turns {
        let project = sessions
            .get(&(agent.clone(), session.clone()))
            .and_then(|s| s.project);
        let index = day_index(t.time.get(), args.zone);
        if args.project.is_none() || project == args.project {
            if (previous..period_from).contains(&index) {
                instrument.previous += t.tokens.total;
            }
            if hours <= 168 && (period_from..=period_to).contains(&index) {
                let bucket = ((t.time.get() - range_start) / 3_600_000) as usize;
                instrument
                    .hours
                    .entry(agent.clone())
                    .or_insert_with(|| vec![0; hours])[bucket] += t.tokens.total;
            }
        }
        if index < first || index > last {
            continue;
        }
        let has_parts = t.tokens.total == 0
            || t.tokens.input.is_some()
            || t.tokens.output.is_some()
            || t.tokens.cache_read.is_some()
            || t.tokens.cache_write.is_some()
            || t.tokens.reasoning.is_some();
        let (row, parts_known) = days
            .entry((index, agent.clone(), t.model.clone(), project))
            .or_insert_with(|| {
                (
                    UsageDay {
                        day: day_name(index),
                        agent: agent.clone(),
                        model: t.model.clone(),
                        project,
                        tokens: Default::default(),
                        sub_agents: Default::default(),
                        known: Known::Measured,
                        value_usd: None,
                    },
                    true,
                )
            });
        *parts_known &= has_parts;
        row.tokens.add(&t.tokens);
        if t.sub_agent {
            row.sub_agents.add(&t.tokens);
        }
    }
    for (row, parts_known) in days.values_mut() {
        row.value_usd = if *parts_known {
            row.model
                .as_deref()
                .and_then(|m| prices.value_usd_for(Some(&row.agent), m, &row.tokens))
        } else {
            None
        };
    }
    // Keep write identities from the surrounding days for turns crossing a boundary.
    // Historical reads may also request today's session details independently.
    if day_to <= from || day_from >= to {
        turns.extend(day_turns.iter().cloned());
        turns.sort_by_key(|(_, _, _, t)| t.time);
    }
    // A turn's parts on the day are one turn.
    let mut of_day: BTreeMap<(String, String), Vec<(String, UsageTurn)>> = BTreeMap::new();
    for (agent, session, key, t) in day_turns {
        let turn = key
            .rsplit_once('@')
            .map_or(key.as_str(), |(turn, _)| turn)
            .to_owned();
        let ts = of_day.entry((agent, session)).or_default();
        match ts.iter_mut().find(|(k, _)| *k == turn) {
            Some((_, whole)) => {
                whole.tokens.add(&t.tokens);
                whole.time = whole.time.min(t.time);
                whole.end = whole.end.max(t.end);
            }
            None => ts.push((turn, t)),
        }
    }
    if cancel() {
        return Err(crate::store::Error::Io(
            std::io::ErrorKind::Interrupted.into(),
        ));
    }
    let found = stats::read(
        &stats,
        tx,
        stats::Read {
            now,
            period: (
                day_start(period_from, args.zone),
                day_start(period_to + 1, args.zone),
            ),
            day: (day_from, day_to),
            today: (today_from, today_to),
            project: args.project,
            turns: &turns,
            sessions: &sessions,
        },
        &mut instrument,
    )?;
    let turn_budget = if multi_day_sessions {
        RANGE_TURNS
    } else {
        TURNS
    };
    let mut matched: Vec<_> = of_day
        .into_iter()
        .filter_map(|(key, ts)| {
            let s = sessions.get(&key)?.clone();
            if args.project.is_some_and(|p| s.project != Some(p)) {
                return None;
            }
            Some((key, s, ts))
        })
        .collect();
    let more_sessions = multi_day_sessions
        .then(|| matched.len().saturating_sub(MAX_RANGE_SESSIONS) as u32)
        .filter(|&n| n > 0);
    if more_sessions.is_some() {
        matched.sort_by_key(|(_, s, _)| std::cmp::Reverse(s.tokens.total));
        matched.truncate(MAX_RANGE_SESSIONS);
    }
    let session_keys: Vec<(String, String)> = matched.iter().map(|(k, _, _)| k.clone()).collect();
    let all_session_turns: HashMap<(String, String), Vec<UsageTurn>> = if !session_keys.is_empty() {
        {
            let mut map = HashMap::with_capacity(session_keys.len());
            for (agent, session) in &session_keys {
                let rows = tx.usage_session_turns(agent, session)?;
                map.insert(
                    (agent.clone(), session.clone()),
                    rows.into_iter().map(|(_, t)| t).collect(),
                );
            }
            map
        }
    } else {
        HashMap::new()
    };
    let mut given = 0;
    let mut day_sessions = vec![];
    for (key, mut s, ts) in matched {
        if let Some(raw_turns) = all_session_turns.get(&key) {
            let any_excluded = raw_turns
                .iter()
                .any(|t| models::excluded_turn(&key.0, t.model.as_deref()));
            let kept_turns: Vec<UsageTurn> = raw_turns
                .iter()
                .filter(|t| !models::excluded_turn(&key.0, t.model.as_deref()))
                .map(|t| UsageTurn {
                    model: normalizer.normalize_opt(&key.0, t.model.as_deref(), &prices),
                    ..t.clone()
                })
                .collect();
            if any_excluded {
                if kept_turns.is_empty() {
                    continue;
                }
                let mut tokens = Tokens::default();
                let mut sub_agents = Tokens::default();
                let mut session_models = Vec::new();
                let mut first = Time::ZERO;
                let mut last = Time::ZERO;
                for t in &kept_turns {
                    tokens.add(&t.tokens);
                    if t.sub_agent {
                        sub_agents.add(&t.tokens);
                    }
                    if let Some(m) = &t.model
                        && !session_models.contains(m)
                    {
                        session_models.push(m.clone());
                    }
                    first = if first == Time::ZERO {
                        t.time
                    } else {
                        first.min(t.time)
                    };
                    last = last.max(t.end);
                }
                s.tokens = tokens;
                s.sub_agents = sub_agents;
                s.models = session_models;
                s.first = first;
                s.last = last;
            }
            if !prices.is_empty() {
                let computed = prices.session_value_usd(&s, &kept_turns);
                s.value_usd = computed.or(s.value_usd);
            }
        }
        let ts: Vec<(String, UsageTurn)> = (ts.into_iter())
            .map(|(turn, mut t)| {
                let at = (key.0.clone(), key.1.clone(), turn.clone());
                t.writes = found.joins.writes.get(&at).cloned().unwrap_or_default();
                (turn, t)
            })
            .collect();
        s.waits = found.waits.get(&key).cloned().unwrap_or_default();
        // A stored row's `worker` is false for every real session; only a
        // fixture session's given value can be true.
        s.worker |= s.terminal.is_some_and(|t| found.workers.contains(&t));
        let mut ts: Vec<UsageTurn> = ts.into_iter().map(|(_, t)| t).collect();
        ts.sort_by_key(|t| t.time);
        let room = TURNS_PER_SESSION.min(turn_budget.saturating_sub(given));
        let cut = ts.len().saturating_sub(room);
        s.more_turns = cut as u32;
        s.turns = ts.split_off(cut);
        given += s.turns.len();
        day_sessions.push(s);
    }
    day_sessions.sort_by_key(|s| s.first);
    for l in &mut limits {
        for w in &mut l.windows {
            if let LimitState::Used {
                resets: Some(r), ..
            } = w.state
                && r <= now
            {
                w.state = LimitState::Unknown {
                    why: "The window started again after the last reading.".into(),
                };
                w.elsewhere = None;
            }
        }
    }
    // The account each agent is signed in to now; an account with nothing
    // known left is not listed, unless it is the agent's only one or the
    // one signed in now.
    let current: HashMap<String, Option<UsageAccount>> = {
        let mut out = HashMap::new();
        for l in &limits {
            if l.account.is_some() && !out.contains_key(&l.agent) {
                out.insert(l.agent.clone(), signed_in(tx, &l.agent)?);
            }
        }
        out
    };
    let count = listed(&mut limits, &current);
    // Populate `elsewhere` from each active window's persisted reading history
    // and this device's recorded turns of that agent in one consistent snapshot.
    let (limit_histories, extra_limit_turns, switches) = {
        let mut map = HashMap::new();
        let mut switches: HashMap<(String, String), Vec<u64>> = HashMap::new();
        let mut min_read: Option<u64> = None;
        let mut max_read: Option<u64> = None;
        for l in &limits {
            let acct = l.account.as_ref().map_or("", |a| a.key.as_str());
            if count.get(&l.agent).is_some_and(|n| *n > 1) || l.account.is_some() {
                let others = tx.usage_other_accounts_read(&l.agent, acct)?;
                switches.insert((l.agent.clone(), acct.to_owned()), others);
            }
            for w in &l.windows {
                if matches!(w.state, LimitState::Used { .. }) {
                    let key = (
                        l.agent.clone(),
                        acct.to_owned(),
                        limits::kind_key(w.kind).to_owned(),
                        w.name.clone(),
                    );
                    let hist = tx.usage_limit_history(&l.agent, acct, w.kind, &w.name)?;
                    let cur = limits::current_window(&hist, w.read.get());
                    if cur.len() >= 2 {
                        let first = cur[0].read;
                        let last = cur[cur.len() - 1].read;
                        min_read = Some(min_read.map_or(first, |m| m.min(first)));
                        max_read = Some(max_read.map_or(last, |m| m.max(last)));
                    }
                    map.insert(key, hist);
                }
            }
        }
        let extra = if let (Some(lo), Some(hi)) = (min_read, max_read) {
            let q_from = lo.saturating_sub(DAY);
            let q_to = hi.saturating_add(1);
            if q_from >= from && q_to <= to {
                None
            } else {
                Some(tx.usage_turns(q_from, q_to)?)
            }
        } else {
            None
        };
        (map, extra, switches)
    };
    // A turn of Pi or OpenCode counts toward the agent whose plan paid for
    // it, where that is known ([`limits::paid_by`]).
    let mut agent_turns: HashMap<String, Vec<(u64, u64)>> = HashMap::new();
    if !limit_histories.is_empty() {
        let source = extra_limit_turns.as_deref().unwrap_or(&turns);
        let plans = crate::agents::opencode::plans();
        for (agent, _, _, t) in source {
            if t.tokens.total > 0 && !models::excluded_turn(agent, t.model.as_deref()) {
                let Some(paid) = limits::paid_by(agent, t.model.as_deref(), &plans) else {
                    continue;
                };
                (agent_turns.entry(paid).or_default()).push((t.time.get(), t.end.get()));
            }
        }
    }
    for l in &mut limits {
        let turns_of_agent = agent_turns.get(&l.agent).map_or(&[][..], Vec::as_slice);
        let acct = l.account.as_ref().map_or("", |a| a.key.as_str()).to_owned();
        let others = switches
            .get(&(l.agent.clone(), acct.clone()))
            .map_or(&[][..], Vec::as_slice);
        for w in &mut l.windows {
            if let LimitState::Used { percent, .. } = w.state {
                let key = (
                    l.agent.clone(),
                    acct.clone(),
                    limits::kind_key(w.kind).to_owned(),
                    w.name.clone(),
                );
                let computed = limit_histories.get(&key).and_then(|hist| {
                    limits::elsewhere(hist, w.read.get(), percent, turns_of_agent, others)
                });
                w.elsewhere = computed.or(w.elsewhere);
            }
        }
    }
    if claude_reading {
        // The account signed in now is the one being read.
        let at = (limits.iter())
            .position(|l| l.agent == "claude" && (l.current || l.account.is_none()))
            .or_else(|| limits.iter().position(|l| l.agent == "claude"));
        match at {
            Some(i) => limits[i].reading = true,
            None => limits.push(AgentLimits {
                agent: "claude".into(),
                plan: None,
                limited: None,
                windows: vec![],
                reading: true,
                provider: None,
                account: None,
                current: false,
            }),
        }
    }
    Ok(UsageView {
        instrument: Some(instrument),
        read,
        reading,
        sources: sources(),
        limits,
        days: days.into_values().map(|(row, _)| row).collect(),
        sessions: day_sessions,
        more_sessions,
        period: UsagePeriod {
            from: day_name(period_from),
            to: day_name(period_to),
        },
        now: found.now,
        projects: found.projects,
        project: found.project,
    })
}

/// “Settings › Agents”: the figures of each agent's last session and the
/// limits windows whose period has not ended, beside what the other
/// agents' hooks reported.
/// Only Align52's own host asks for or keeps a sandbox's usage: the host that links a sandbox's core asks there
/// (`usage.export`), and this computer's host keeps it here (`usage.keep`). A window, the command line or a session,
/// device or not, is refused.
fn from_host(cx: &Cx) -> Result<(), Error> {
    match cx.link.peer() {
        Some(p) if p.role == align52_proto::Role::Host => Ok(()),
        _ => Err(Error::new(
            Code::Denied,
            "Only Align52's own host gives up or keeps a sandbox's usage.",
        )),
    }
}

/// `usage.export`: every session this core has usage of, with its turns; numbers, ids, model names and times only.
#[allow(clippy::type_complexity)]
pub(crate) fn export(
    cx: &mut Cx,
    _: Empty,
) -> Result<impl FnOnce(&dyn Fn() -> bool) -> Result<UsageExport, Error> + Send + use<>, Error> {
    from_host(cx)?;
    let db = cx.core.terminals.data().join("core.db");
    Ok(move |cancel: &dyn Fn() -> bool| {
        crate::store::Store::snapshot(&db, |tx| export_until(tx, cancel)).map_err(effects::stored)
    })
}

#[cfg(test)]
fn exported(tx: &crate::store::Tx) -> crate::store::Result<UsageExport> {
    export_until(tx, &|| false)
}

fn export_until(
    tx: &crate::store::Tx,
    cancelled: &dyn Fn() -> bool,
) -> crate::store::Result<UsageExport> {
    let mut sessions = Vec::new();
    for mut session in tx.usage_sessions_since(0)? {
        if cancelled() {
            return Err(crate::store::Error::Io(
                std::io::ErrorKind::Interrupted.into(),
            ));
        }
        let turns = tx.usage_session_turns(&session.agent, &session.session)?;
        // Where it ran and in which terminal stays with the core that ran it.
        session.folder = None;
        session.terminal = None;
        session.project = None;
        sessions.push(UsageKept {
            session,
            turns: turns
                .into_iter()
                .map(|(turn, usage)| UsageKeptTurn { turn, usage })
                .collect(),
        });
    }
    Ok(UsageExport { sessions })
}

/// `usage.keep`: a sandbox's usage, kept here under its real project before its container goes. Each session is kept
/// under the sandbox's name and its own, so keeping it again replaces it and nothing counts twice.
pub(crate) fn keep(cx: &mut Cx, args: KeepUsage) -> Result<(), Error> {
    from_host(cx)?;
    effects::write(cx.core, |tx| kept(tx, &args).map_err(effects::stored))?;
    changed(cx.core);
    Ok(())
}

fn kept(tx: &crate::store::Tx, args: &KeepUsage) -> crate::store::Result<()> {
    for k in &args.sessions {
        let mut s = k.session.clone();
        s.session = format!("sandbox-{}-{}", args.source, s.session);
        s.project = Some(args.project);
        s.folder = None;
        s.terminal = None;
        tx.usage_forget_turns(&s.agent, &s.session)?;
        for t in &k.turns {
            tx.usage_add_turn(&s.agent, &s.session, &t.turn, &t.usage)?;
        }
        tx.usage_put_session(&s)?;
    }
    Ok(())
}

pub(crate) fn usage(cx: &mut Cx, _: Empty) -> Result<Vec<PlanUsage>, Error> {
    let now = cx.core.seams.now();
    effects::read(cx.core, |tx| {
        let mut rows = tx.usage(now)?;
        for kind in Kind::ALL
            .into_iter()
            .filter(|k| crate::agents::find(k.id()).is_some())
        {
            if let Some(s) = tx.usage_latest(kind.id())? {
                let used = if kind == Kind::Codex {
                    let turns = tx.usage_session_turns(kind.id(), &s.session)?;
                    if turns
                        .iter()
                        .any(|(_, t)| models::excluded_turn(kind.id(), t.model.as_deref()))
                    {
                        turns
                            .iter()
                            .filter(|(_, t)| !models::excluded_turn(kind.id(), t.model.as_deref()))
                            .map(|(_, t)| t.tokens.total)
                            .sum()
                    } else {
                        s.tokens.total
                    }
                } else {
                    s.tokens.total
                };
                if used > 0 || s.tokens.total == 0 {
                    rows.push(PlanUsage {
                        run: None,
                        agent: kind.id().into(),
                        plan: "Last session".into(),
                        unit: "tokens".into(),
                        used: used as f64,
                        limit: None,
                        resets: None,
                    });
                }
            }
        }
        // The account signed in now, where an agent has accounts.
        for l in tx.usage_limits()? {
            if !listed_now(tx, &l)? {
                continue;
            }
            for w in &l.windows {
                let LimitState::Used { percent, resets } = w.state else {
                    continue;
                };
                if resets.is_some_and(|r| r <= now) {
                    continue;
                }
                rows.push(PlanUsage {
                    run: None,
                    agent: l.agent.clone(),
                    plan: label(l.plan.as_deref(), w),
                    unit: "percent".into(),
                    used: percent.clamp(0., 100.),
                    limit: Some(100.),
                    resets,
                });
            }
        }
        rows.retain(|row| crate::agents::find(&row.agent).is_some());
        rows.sort_by(|a, b| (&a.agent, &a.plan).cmp(&(&b.agent, &b.plan)));
        Ok(rows)
    })
}

/// Whether Settings lists the limits `l`: an agent's without an account, or
/// the account's its folder is signed in as now, told by its key.
fn listed_now(tx: &crate::store::Tx, l: &AgentLimits) -> crate::store::Result<bool> {
    let Some(account) = &l.account else {
        return Ok(true);
    };
    Ok(signed_in(tx, &l.agent)?.is_some_and(|now| now.key == account.key))
}

/// A window's name in Settings: the plan, the provider's name where it is
/// not the account's own, and the period.
fn label(plan: Option<&str>, w: &UsageLimit) -> String {
    let named = !matches!(w.name.as_str(), "codex" | "five_hour" | "seven_day");
    // Antigravity's bucket names its period itself.
    let period = match w.kind {
        _ if w.source == LimitSource::StatusPayload => None,
        LimitKind::FiveHour => Some("5 hours"),
        LimitKind::Weekly => Some("Weekly"),
        LimitKind::Spend => Some("Spend"),
        LimitKind::Model | LimitKind::Other => None,
    };
    [plan, named.then_some(w.name.as_str()), period]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" / ")
}

pub(crate) fn report(cx: &mut Cx, mut row: PlanUsage) -> Result<(), Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(Code::Denied, "Usage comes from a session."));
    };
    let session = questions::session(cx.core, terminal)?;
    if row.agent != session.agent
        || row.plan.trim().is_empty()
        || row.plan.len() > 256
        || !matches!(row.unit.as_str(), "tokens" | "percent")
        || row.used < 0.
        || row.limit.is_some_and(|l| l < 0.)
        || row.unit == "percent" && (row.used > 100. || row.limit != Some(100.))
    {
        return Err(Error::new(
            Code::Invalid,
            "The usage reading does not match this session.",
        ));
    }
    let run = row.run.take();
    if run.as_ref().is_some_and(|u| {
        row.unit != "tokens"
            || u.reading.is_empty()
            || u.reading.len() > 256
            || u.tokens > (1 << 53)
    }) {
        return Err(Error::new(Code::Invalid, "Invalid run token count."));
    }
    if row.resets.is_some_and(|end| end <= cx.core.seams.now()) {
        return Ok(());
    }
    effects::write(cx.core, |tx| {
        let changed = tx.put_usage(&row).map_err(effects::stored)?;
        if changed {
            // The subscribed pages refresh their numbers on this session's revision.
            tx.update_session(&session).map_err(effects::stored)?;
        }
        Ok(())
    })?;
    if row.agent == "opencode" && !cx.core.usage.running {
        pass(cx.core, None);
    }
    Ok(())
}

fn tokens(agent: &str, plan: &str, used: Option<u64>) -> Option<PlanUsage> {
    Some(PlanUsage {
        run: None,
        agent: agent.into(),
        plan: plan.into(),
        unit: "tokens".into(),
        used: used? as f64,
        limit: None,
        resets: None,
    })
}

/// What a hook tells the service at a turn's end: the session file to read
/// on, and limits its payload carries. Claude Code and Codex name their
/// transcript at `Stop`, Antigravity reports quota through its title command
/// and names its transcript when idle.
pub(crate) fn turn_from_hook(agent: &str, _args: &[String], payload: &[u8]) -> Option<TurnUsage> {
    let p: Value = serde_json::from_slice(payload).ok()?;
    let transcript = p["transcript_path"].as_str().map(str::to_owned);
    match agent {
        "claude" | "codex" if p["hook_event_name"] == "Stop" && p["agent_id"].is_null() => {
            Some(TurnUsage {
                transcript,
                ..Default::default()
            })
        }
        "agy" => {
            let limits = limits::agy_quota(&p, effects::wall());
            let ended = p["agent_state"] == "idle"
                && p["conversation_id"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty());
            (ended || !limits.is_empty()).then_some(TurnUsage {
                transcript: transcript.filter(|_| ended),
                session: None,
                limits,
            })
        }
        _ => None,
    }
}

/// What Claude Code's status line input says of its limits, for the hook
/// Align52 gives a run as its status line when `get_usage` failed.
pub(crate) fn from_status_line(payload: &[u8]) -> Option<TurnUsage> {
    let p: Value = serde_json::from_slice(payload).ok()?;
    let limits = limits::status_line(&p, Time::ZERO);
    (!limits.is_empty()).then(|| TurnUsage {
        limits,
        ..Default::default()
    })
}

/// Quiet per-agent hook diagnostic file inside the service's data folder.
pub const HOOK_DIAGNOSTIC: &str = "hook-diagnostic.json";

/// Reduces a JSON value to field names and value types only (never any scalar
/// value), bounded in depth and breadth so the diagnostic file stays small.
pub(crate) fn value_shape(v: &Value) -> Value {
    shape_at(v, 0)
}

fn shape_at(v: &Value, depth: usize) -> Value {
    match v {
        Value::Null => Value::String("null".into()),
        Value::Bool(_) => Value::String("bool".into()),
        Value::Number(_) => Value::String("number".into()),
        Value::String(_) => Value::String("string".into()),
        Value::Array(items) => {
            if items.is_empty() || depth >= 4 {
                Value::String("array".into())
            } else {
                Value::Array(vec![shape_at(&items[0], depth + 1)])
            }
        }
        Value::Object(map) => {
            if depth >= 4 {
                return Value::String("object".into());
            }
            let mut out = serde_json::Map::new();
            for (k, val) in map.iter().take(64) {
                out.insert(k.clone(), shape_at(val, depth + 1));
            }
            Value::Object(out)
        }
    }
}

fn format_utc(ms: u64) -> Option<String> {
    let nanos = i128::from(ms) * 1_000_000;
    let dt = time::OffsetDateTime::from_unix_timestamp_nanos(nanos).ok()?;
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        dt.year(),
        dt.month() as u8,
        dt.day(),
        dt.hour(),
        dt.minute(),
        dt.second(),
    ))
}

/// Quietly records per-agent hook and status-payload diagnostic timestamps (and
/// for a status payload with no readable limit windows, its field names and
/// value types only) into `<data>/hook-diagnostic.json`. Never fails a hook.
pub(crate) fn record_hook_diagnostic(agent: &str, args: &[String], payload: &[u8]) {
    let Some(data) = std::env::var_os("ALIGN52_DATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os(crate::roles::SOCKET)
                .and_then(|s| Path::new(&s).parent().map(Path::to_path_buf))
        })
    else {
        return;
    };
    let now = effects::wall();
    record_hook_diagnostic_at(&data, agent, args, payload, now);
}

pub(crate) fn record_hook_diagnostic_at(
    data: &Path,
    agent: &str,
    args: &[String],
    payload: &[u8],
    now: Time,
) {
    let parsed = serde_json::from_slice::<Value>(payload).ok();
    let (is_status, limits_read) = match agent {
        "agy" => (
            true,
            parsed
                .as_ref()
                .is_some_and(|p| !limits::agy_quota(p, now).is_empty()),
        ),
        "claude" if args.first().is_some_and(|a| a == "status-line") => (
            true,
            parsed
                .as_ref()
                .is_some_and(|p| !limits::status_line(p, Time::ZERO).is_empty()),
        ),
        _ => {
            let status_like = parsed.as_ref().is_some_and(|p| {
                p.as_object()
                    .is_some_and(|o| o.contains_key("quota") || o.contains_key("rate_limits"))
            });
            (status_like, false)
        }
    };
    let unreadable_shape = (is_status && !limits_read).then(|| match &parsed {
        Some(p) => value_shape(p),
        None => Value::String("non-json".into()),
    });

    let Ok(lock_file) = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("hook-diagnostic.lock"))
    else {
        return;
    };
    if lock_file.lock().is_err() {
        return;
    }

    let path = data.join(HOOK_DIAGNOSTIC);
    let mut root = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    let agents = root
        .as_object_mut()
        .expect("object")
        .entry("agents")
        .or_insert_with(|| serde_json::json!({}));
    if !agents.is_object() {
        *agents = serde_json::json!({});
    }
    let entry = agents
        .as_object_mut()
        .expect("object")
        .entry(agent.to_owned())
        .or_insert_with(|| serde_json::json!({}));
    if !entry.is_object() {
        *entry = serde_json::json!({});
    }
    let obj = entry.as_object_mut().expect("object");
    let ms = now.get();
    let at = format_utc(ms);
    obj.insert("last_hook_ms".into(), Value::from(ms));
    if let Some(ref ts) = at {
        obj.insert("last_hook_at".into(), Value::from(ts.clone()));
    }
    if is_status {
        obj.insert("last_status_ms".into(), Value::from(ms));
        if let Some(ref ts) = at {
            obj.insert("last_status_at".into(), Value::from(ts.clone()));
        }
        if limits_read {
            obj.insert("last_limits_ms".into(), Value::from(ms));
            if let Some(ref ts) = at {
                obj.insert("last_limits_at".into(), Value::from(ts.clone()));
            }
        } else if let Some(shape) = unreadable_shape {
            obj.insert("last_unreadable_status_ms".into(), Value::from(ms));
            if let Some(ref ts) = at {
                obj.insert("last_unreadable_status_at".into(), Value::from(ts.clone()));
            }
            obj.insert("last_unreadable_status_shape".into(), shape);
        }
    }

    let Ok(bytes) = serde_json::to_vec_pretty(&root) else {
        return;
    };
    let tmp = data.join(format!("{HOOK_DIAGNOSTIC}.{}.tmp", std::process::id()));
    if std::fs::write(&tmp, bytes).is_ok() && std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    drop(lock_file);
}

/// The readings an agent's hook payload carries itself, for the agents
/// whose own files the service does not read, and Antigravity's context.
pub(crate) fn from_hook(agent: &str, payload: &[u8]) -> Vec<PlanUsage> {
    let mut rows = readings(agent, payload);
    let Some(row) = rows.iter_mut().find(|row| row.unit == "tokens") else {
        return rows;
    };
    let Ok(p) = serde_json::from_slice::<Value>(payload) else {
        return rows;
    };
    let reading = match agent {
        "pi" => p["sessionTokens"].as_u64().map(|n| ("session", n)),
        "opencode" => p["id"].as_str().map(|id| (id, row.used as u64)),
        _ => None,
    };
    row.run = reading.map(|(id, tokens)| align52_proto::RunUsage {
        reading: id.into(),
        tokens,
    });
    rows
}

fn readings(agent: &str, payload: &[u8]) -> Vec<PlanUsage> {
    let Ok(p) = serde_json::from_slice::<Value>(payload) else {
        return vec![];
    };
    let row = match agent {
        // `context_window.total_input_tokens` is the conversation's context
        // as it stands (its `used_percentage` is that over the window's
        // size), not what the conversation used; its consumption is read
        // from the transcript.
        "agy" => tokens(
            agent,
            "Context in use",
            p["context_window"]["total_input_tokens"].as_u64(),
        ),
        "pi" if p["event"] == "agent_settled" => {
            tokens(agent, "Last request", p["totalTokens"].as_u64())
        }
        "opencode" if p["type"] == "session.step.ended" => {
            let u = &p["data"]["tokens"];
            let total = [
                "/input",
                "/output",
                "/reasoning",
                "/cache/read",
                "/cache/write",
            ]
            .into_iter()
            .try_fold(0u64, |n, path| n.checked_add(u.pointer(path)?.as_u64()?));
            tokens(agent, "Last step", total)
        }
        _ => None,
    };
    row.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_line_of_the_persons_own_is_never_replaced() {
        let dir = std::env::temp_dir().join(format!("tt-statusline-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, text: &str| {
            let path = dir.join(name);
            std::fs::write(&path, text).unwrap();
            path
        };
        let none = file("none.json", r#"{"hooks":{},"statusLine":null}"#);
        let own = file(
            "own.json",
            r#"{"statusLine":{"type":"command","command":"x"}}"#,
        );
        let broken = file("broken.json", "{not json");
        let missing = dir.join("missing.json");
        assert!(!has_status_line(&[none.clone(), missing.clone()]));
        assert!(has_status_line(&[none.clone(), own]));
        assert!(has_status_line(&[none, broken]));
    }

    #[test]
    fn days_follow_the_zone() {
        // 2026-11-30T23:30:00Z is 1 December in Berlin and 30 November in New York.
        let ms = 1_796_081_400_000;
        assert_eq!(day_name(day_index(ms, 60)), "2026-12-01");
        assert_eq!(day_name(day_index(ms, -300)), "2026-11-30");
        let berlin = day_parse("2026-12-01").unwrap();
        assert_eq!(day_start(berlin, 60), 1_796_079_600_000);
        assert_eq!(day_parse("2026-13-01"), None);
    }

    #[test]
    fn a_window_is_named_by_its_plan_and_period() {
        let w = |kind, name: &str| UsageLimit {
            kind,
            name: name.into(),
            state: LimitState::Absent,
            read: Time::ZERO,
            source: LimitSource::Rollout,
            elsewhere: None,
        };
        assert_eq!(
            label(Some("pro"), &w(LimitKind::Weekly, "codex")),
            "pro / Weekly"
        );
        assert_eq!(label(None, &w(LimitKind::Model, "opus")), "opus");
        assert_eq!(
            label(Some("max"), &w(LimitKind::FiveHour, "five_hour")),
            "max / 5 hours"
        );
    }

    #[test]
    fn a_turns_end_names_the_file_to_read_on() {
        let stop = br#"{"hook_event_name":"Stop","transcript_path":"/t/s.jsonl"}"#;
        assert_eq!(
            turn_from_hook("claude", &[], stop)
                .unwrap()
                .transcript
                .as_deref(),
            Some("/t/s.jsonl")
        );
        let sub = br#"{"hook_event_name":"Stop","agent_id":"a","transcript_path":"/t/s.jsonl"}"#;
        assert!(turn_from_hook("claude", &[], sub).is_none());
        let agy = include_bytes!("../tests/fixtures/agents/agy/state-idle.json");
        let named = turn_from_hook("agy", &[], agy).unwrap();
        assert_eq!(named.limits.len(), 1);
        assert!(named.transcript.is_some());
        let working = include_bytes!("../tests/fixtures/agents/agy/state-working.json");
        let live = turn_from_hook("agy", &[], working).unwrap();
        assert_eq!(live.limits.len(), 1);
        assert!(live.transcript.is_none());
        let ready = include_bytes!("../tests/fixtures/agents/agy/state-ready.json");
        assert!(turn_from_hook("agy", &[], ready).is_none());
    }

    #[test]
    fn antigravity_says_its_context_and_no_session_total() {
        let rows = from_hook(
            "agy",
            include_bytes!("../tests/fixtures/agents/agy/state-idle.json"),
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].plan.as_str(), rows[0].used),
            ("Context in use", 13526.)
        );
        assert!(rows[0].run.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn get_usage_is_asked_of_a_short_process_without_a_model_request() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("tt-getusage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("claude");
        // Answers the control request it reads, as Claude Code does, and
        // fails if it is given anything after it.
        std::fs::write(
            &fake,
            "#!/bin/sh\nread line\ncase \"$line\" in *get_usage*) ;; *) exit 3;; esac\n\
             echo '{\"type\":\"system\",\"subtype\":\"init\"}'\n\
             echo '{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"align52-usage\",\"response\":{\"rate_limits\":{\"five_hour\":null,\"seven_day\":{\"utilization\":21}},\"subscription_type\":\"max\"}}}'\n\
             if read more; then exit 4; fi\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let answer = ask_claude(fake.to_str().unwrap(), &dir.join("cwd")).unwrap();
        let reading = limits::claude_reading(&answer, Time::ZERO).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("max"));
        assert_eq!(reading.windows[0].state, LimitState::Absent);
        assert!(ask_claude(dir.join("none").to_str().unwrap(), &dir).is_err());
    }

    #[test]
    fn hook_diagnostic_records_times_and_field_types_without_values() {
        let dir = std::env::temp_dir().join(format!("tt-diag-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let no_quota = serde_json::json!({
            "cwd": "/secret/path",
            "email": "private@example.com",
            "agent_state": "authenticating",
            "context_window": {
                "total_input_tokens": 12345,
                "current_usage": null
            },
            "sandbox": {"enabled": false},
            "subagents": [{"name": "hidden", "status": "running"}]
        });
        let t1 = Time::new(1_800_000_000_000).unwrap();
        record_hook_diagnostic_at(
            &dir,
            "agy",
            &[],
            &serde_json::to_vec(&no_quota).unwrap(),
            t1,
        );

        let raw = std::fs::read_to_string(dir.join(HOOK_DIAGNOSTIC)).unwrap();
        assert!(!raw.contains("/secret/path"));
        assert!(!raw.contains("private@example.com"));
        assert!(!raw.contains("authenticating"));
        assert!(!raw.contains("12345"));
        assert!(!raw.contains("hidden"));
        let doc: Value = serde_json::from_str(&raw).unwrap();
        let agy = &doc["agents"]["agy"];
        assert_eq!(agy["last_hook_ms"], t1.get());
        assert_eq!(agy["last_status_ms"], t1.get());
        assert_eq!(agy["last_unreadable_status_ms"], t1.get());
        assert_eq!(agy["last_unreadable_status_shape"]["cwd"], "string");
        assert_eq!(agy["last_unreadable_status_shape"]["email"], "string");
        assert_eq!(
            agy["last_unreadable_status_shape"]["sandbox"]["enabled"],
            "bool"
        );
        assert_eq!(
            agy["last_unreadable_status_shape"]["context_window"]["total_input_tokens"],
            "number"
        );
        assert_eq!(
            agy["last_unreadable_status_shape"]["context_window"]["current_usage"],
            "null"
        );
        assert_eq!(
            agy["last_unreadable_status_shape"]["subagents"][0]["name"],
            "string"
        );

        let with_quota = serde_json::json!({
            "agent_state": "idle",
            "quota": {"gemini-weekly": {"remaining_fraction": 0.8}}
        });
        let t2 = Time::new(1_800_000_060_000).unwrap();
        record_hook_diagnostic_at(
            &dir,
            "agy",
            &[],
            &serde_json::to_vec(&with_quota).unwrap(),
            t2,
        );
        let doc: Value =
            serde_json::from_slice(&std::fs::read(dir.join(HOOK_DIAGNOSTIC)).unwrap()).unwrap();
        let agy = &doc["agents"]["agy"];
        assert_eq!(agy["last_hook_ms"], t2.get());
        assert_eq!(agy["last_status_ms"], t2.get());
        assert_eq!(agy["last_limits_ms"], t2.get());
        assert_eq!(agy["last_unreadable_status_ms"], t1.get());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Two accounts for one agent, with made-up accounts and figures only.
#[cfg(test)]
mod kept_usage {
    use super::*;

    fn t(ms: u64) -> Time {
        Time::new(ms).unwrap()
    }

    fn store(name: &str) -> (std::path::PathBuf, crate::store::Store) {
        let dir = std::env::temp_dir().join(format!("tt-kept-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (store, _) = crate::store::Store::open(&dir.join("core.db"), t(1)).unwrap();
        (dir, store)
    }

    /// A sandbox's usage leaves with its numbers only, is kept under the real project, and kept again replaces it.
    #[test]
    fn a_sandboxs_usage_is_kept_once_under_its_real_project() {
        let (one, mut sandbox) = store("sandbox");
        let (two, mut here) = store("here");
        let tokens = Tokens {
            input: Some(100),
            output: Some(20),
            total: 120,
            ..Default::default()
        };
        let turn = UsageTurn {
            time: t(1_000),
            end: t(2_000),
            model: Some("claude-x".into()),
            sub_agent: false,
            tokens: tokens.clone(),
            writes: vec![],
        };
        {
            let tx = sandbox.begin().unwrap();
            tx.usage_add_turn("claude", "s1", "a", &turn).unwrap();
            tx.usage_add_turn("claude", "s1", "b", &turn).unwrap();
            let mut s = tx
                .usage_session("claude", "s1")
                .unwrap()
                .unwrap_or_else(|| UsageSession {
                    agent: "claude".into(),
                    session: "s1".into(),
                    terminal: None,
                    folder: Some("/work".into()),
                    project: Some(ProjectId::mint()),
                    models: vec!["claude-x".into()],
                    first: t(1_000),
                    last: t(2_000),
                    tokens: Default::default(),
                    sub_agents: Default::default(),
                    agent_cost_usd: None,
                    value_usd: None,
                    known: Known::Measured,
                    note: None,
                    read: t(2_000),
                    turns: vec![],
                    more_turns: 0,
                    unread: 0,
                    waits: vec![],
                    worker: false,
                });
            s.tokens.add(&tokens);
            s.tokens.add(&tokens);
            tx.usage_put_session(&s).unwrap();
            tx.commit().unwrap();
        }
        let export = exported(&sandbox.begin().unwrap()).unwrap();
        assert_eq!(export.sessions.len(), 1);
        assert_eq!(export.sessions[0].turns.len(), 2);
        assert_eq!(
            (
                export.sessions[0].session.folder.as_deref(),
                export.sessions[0].session.project
            ),
            (None, None)
        );
        let project = ProjectId::mint();
        let args = KeepUsage {
            project,
            source: "sb1".into(),
            sessions: export.sessions,
        };
        for _ in 0..2 {
            let tx = here.begin().unwrap();
            kept(&tx, &args).unwrap();
            tx.commit().unwrap();
        }
        let tx = here.begin().unwrap();
        let s = tx
            .usage_session("claude", "sandbox-sb1-s1")
            .unwrap()
            .unwrap();
        assert_eq!(
            (s.project, s.folder.clone(), s.tokens.total),
            (Some(project), None, 240)
        );
        let turns = tx.usage_session_turns("claude", "sandbox-sb1-s1").unwrap();
        assert_eq!(
            turns.iter().map(|(_, t)| t.tokens.total).sum::<u64>(),
            240,
            "kept twice, counted once"
        );
        assert_eq!(tx.usage_turns(0, 10_000).unwrap().len(), 2);
        drop(tx);
        let _ = std::fs::remove_dir_all(one);
        let _ = std::fs::remove_dir_all(two);
    }
}

#[cfg(test)]
mod accounts {
    use super::*;

    fn t(ms: u64) -> Time {
        Time::new(ms).unwrap()
    }

    fn account(email: &str) -> UsageAccount {
        let status = format!(r#"{{"loggedIn":true,"authMethod":"claude.ai","email":"{email}"}}"#);
        limits::claude_account(&status).unwrap()
    }

    fn weekly(percent: f64, resets: u64, read: u64, source: LimitSource) -> UsageLimit {
        UsageLimit {
            kind: LimitKind::Weekly,
            name: "seven_day".into(),
            state: LimitState::Used {
                percent,
                resets: Some(t(resets)),
            },
            read: t(read),
            source,
            elsewhere: None,
        }
    }

    fn store(name: &str) -> (std::path::PathBuf, crate::store::Store) {
        let dir = std::env::temp_dir().join(format!("tt-acct-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (store, _) = crate::store::Store::open(&dir.join("core.db"), t(1)).unwrap();
        (dir, store)
    }

    /// Claude Code's own reading of one window, read with whom it named
    /// (`who`), as `refresh_claude` keeps it.
    fn keep(store: &mut crate::store::Store, who: Option<&UsageAccount>, w: UsageLimit) {
        let tx = store.begin().unwrap();
        let source = Some(w.source).filter(|s| *s == LimitSource::GetUsage);
        let reading = limits::Reading {
            windows: vec![w],
            ..Default::default()
        };
        kept_as_read(&tx, "claude", who.cloned(), reading, source).unwrap();
        tx.commit().unwrap();
    }

    /// A session's reading of one window, which cannot say whose it is,
    /// kept where [`whose`] says to keep it.
    fn session(store: &mut crate::store::Store, w: UsageLimit, may_ask: bool) -> Whose {
        let tx = store.begin().unwrap();
        let got = whose(&tx, "claude", std::slice::from_ref(&w), may_ask).unwrap();
        if let Whose::Keep(account) = &got {
            merge_limits(
                &tx,
                "claude",
                account.clone(),
                None,
                None,
                vec![w],
                None,
                None,
            )
            .unwrap();
        }
        tx.commit().unwrap();
        got
    }

    fn of<'a>(rows: &'a [AgentLimits], x: &UsageAccount) -> &'a AgentLimits {
        rows.iter().find(|l| l.account.as_ref() == Some(x)).unwrap()
    }

    fn share(l: &AgentLimits) -> f64 {
        match l.windows[0].state {
            LimitState::Used { percent, .. } => percent,
            _ => panic!("no share"),
        }
    }

    #[test]
    fn the_account_is_the_email_and_never_a_key_sign_in() {
        let a = account("Someone@Example.com");
        assert_eq!(a.name, "Someone@Example.com");
        assert_eq!(a.key, account("someone@example.com").key);
        assert_eq!(a.key.len(), 16);
        assert!(!a.key.contains("example"));
        for status in [
            r#"{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}"#,
            r#"{"loggedIn":true,"apiProvider":"bedrock","email":""}"#,
            r#"{"loggedIn":false,"email":"someone@example.com"}"#,
            "not json",
        ] {
            assert_eq!(limits::claude_account(status), None, "{status}");
        }
    }

    #[test]
    fn two_accounts_alternating_in_one_folder_are_kept_apart_and_the_nameless_row_adopted() {
        let (dir, mut store) = store("alternate");
        let (a, b) = (account("first@example.com"), account("second@example.com"));
        let line = LimitSource::StatusLine;
        let asked = LimitSource::GetUsage;
        // Before anyone was named: one nameless row, as today.
        assert_eq!(
            session(&mut store, weekly(10., 900_000, 1_000, line), true),
            Whose::Keep(None)
        );
        let rows = store.begin().unwrap().usage_limits().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].account, None);
        // The first named reading takes it, with its history: no second account.
        keep(&mut store, Some(&a), weekly(12., 900_000, 2_000, asked));
        let tx = store.begin().unwrap();
        let rows = tx.usage_limits().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].account.as_ref(), Some(&a));
        let hist = tx
            .usage_limit_history("claude", &a.key, LimitKind::Weekly, "seven_day")
            .unwrap();
        assert_eq!(
            hist.iter().map(|r| r.read).collect::<Vec<_>>(),
            [1_000, 2_000]
        );
        drop(tx);
        // Signed in to the other account: a row of its own.
        keep(&mut store, Some(&b), weekly(50., 700_000, 3_000, asked));
        // A session's reading of its window going on is the account's
        // signed in last.
        assert_eq!(
            session(&mut store, weekly(55., 700_000, 4_000, line), true),
            Whose::Keep(Some(b.clone()))
        );
        // And back.
        keep(&mut store, Some(&a), weekly(14., 900_000, 5_000, asked));
        let tx = store.begin().unwrap();
        let rows = tx.usage_limits().unwrap();
        assert_eq!(rows.len(), 2);
        let of = |x: &UsageAccount| rows.iter().find(|l| l.account.as_ref() == Some(x)).unwrap();
        assert_eq!(share(of(&a)), 14.);
        assert_eq!(share(of(&b)), 55.);
        assert!(rows.iter().all(|l| !l.current));
        assert_eq!(signed_in(&tx, "claude").unwrap(), Some(a.clone()));
        // A reading whose account is not known never makes a nameless row
        // beside the named ones.
        drop(tx);
        session(&mut store, weekly(15., 900_000, 6_000, line), false);
        let rows = store.begin().unwrap().usage_limits().unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|l| l.account.is_some()));
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_session_reading_that_cannot_be_the_last_accounts_is_asked_about_and_kept_as_answered() {
        let (dir, mut store) = store("switch");
        let (a, b) = (account("first@example.com"), account("second@example.com"));
        let asked = LimitSource::GetUsage;
        let line = LimitSource::StatusLine;
        keep(&mut store, Some(&a), weekly(80., 900_000, 1_000, asked));
        let tx = store.begin().unwrap();
        let decide = |w: UsageLimit, may_ask| whose(&tx, "claude", &[w], may_ask).unwrap();
        // The same window going on is the last account's.
        let going_on = weekly(81., 900_000, 2_000, line);
        assert_eq!(decide(going_on, true), Whose::Keep(Some(a.clone())));
        // Another reset time, or a share that fell, cannot be: asked about;
        // while asking waits, kept nowhere.
        let other = || weekly(5., 400_000, 2_000, line);
        assert_eq!(decide(other(), true), Whose::Ask);
        assert_eq!(decide(weekly(20., 900_000, 2_000, line), true), Whose::Ask);
        assert_eq!(decide(other(), false), Whose::Leave);
        // Answered with the other account: the reading is its.
        assert!(kept_as_answered(&tx, "claude", Some(b.clone()), vec![other()]).unwrap());
        // Answered with nobody (a key, signed out, no answer): kept nowhere.
        let later = weekly(9., 400_000, 3_000, line);
        assert!(!kept_as_answered(&tx, "claude", None, vec![later]).unwrap());
        tx.commit().unwrap();
        let rows = store.begin().unwrap().usage_limits().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((share(of(&rows, &a)), share(of(&rows, &b))), (80., 5.));
        let tx = store.begin().unwrap();
        assert_eq!(signed_in(&tx, "claude").unwrap(), Some(b));
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_limits_reading_that_names_nobody_keeps_nothing_in_a_named_row_and_none_is_current() {
        let (dir, mut store) = store("nobody");
        let a = account("first@example.com");
        let asked = LimitSource::GetUsage;
        keep(&mut store, Some(&a), weekly(30., 900_000, 1_000, asked));
        // Read while signed in with a key, or with no answer: nothing in a's row.
        keep(&mut store, None, weekly(70., 400_000, 2_000, asked));
        let tx = store.begin().unwrap();
        let rows = tx.usage_limits().unwrap();
        assert_eq!((rows.len(), share(&rows[0])), (1, 30.));
        assert_eq!(signed_in(&tx, "claude").unwrap(), None);
        let mut shown = rows.clone();
        listed(&mut shown, &HashMap::from([("claude".to_owned(), None)]));
        assert!(shown.iter().all(|l| !l.current));
        assert!(!listed_now(&tx, &rows[0]).unwrap());
        // A session's reading has no account to go to: asked about, or left.
        let w = || weekly(31., 900_000, 3_000, LimitSource::StatusLine);
        assert_eq!(whose(&tx, "claude", &[w()], true).unwrap(), Whose::Ask);
        assert_eq!(whose(&tx, "claude", &[w()], false).unwrap(), Whose::Leave);
        // Named again, a reading that failed is that account's, as one
        // account's is today.
        let failed = UsageLimit {
            state: LimitState::Unknown {
                why: "The reading failed.".into(),
            },
            ..weekly(0., 900_000, 4_000, asked)
        };
        let reading = limits::Reading {
            windows: vec![failed],
            ..Default::default()
        };
        assert!(kept_as_read(&tx, "claude", Some(a.clone()), reading, None).unwrap());
        assert_eq!(signed_in(&tx, "claude").unwrap(), Some(a));
        let rows = tx.usage_limits().unwrap();
        assert!(matches!(
            rows[0].windows[0].state,
            LimitState::Unknown { .. }
        ));
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_tells_the_account_signed_in_now_by_its_key() {
        let (dir, mut store) = store("settings");
        let a = account("Someone@Example.com");
        keep(
            &mut store,
            Some(&a),
            weekly(30., 900_000, 1_000, LimitSource::GetUsage),
        );
        let tx = store.begin().unwrap();
        // The same account, its email written otherwise in a later answer.
        let otherwise = account("someone@example.com");
        assert_eq!(otherwise.key, a.key);
        answered_as(&tx, "claude", Some(&otherwise)).unwrap();
        let row = tx.usage_limits().unwrap().remove(0);
        assert_eq!(row.account.as_ref(), Some(&a));
        assert!(listed_now(&tx, &row).unwrap());
        // Another account's are not listed.
        answered_as(&tx, "claude", Some(&account("second@example.com"))).unwrap();
        assert!(!listed_now(&tx, &row).unwrap());
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn after_an_answer_that_names_nobody_the_folder_is_not_asked_again_for_a_while() {
        let mut backoffs = HashMap::new();
        let folder = || "made-up-folder".to_owned();
        let min = 60_000;
        let waits =
            |b: &HashMap<String, Backoff>, at| b.get(&folder()).is_some_and(|x| x.waits(at));
        assert!(!waits(&backoffs, 0));
        // Each answer that names nobody waits a little longer: 2, 4, 6, 8,
        // then 10 minutes at most.
        let mut at = 0;
        for wait in [2, 4, 6, 8, 10, 10] {
            note_answer(&mut backoffs, folder(), false, at);
            assert!(waits(&backoffs, at + wait * min - 1), "{wait}");
            assert!(!waits(&backoffs, at + wait * min), "{wait}");
            at += wait * min;
        }
        // Another folder is asked at once.
        assert!(!backoffs.get("another").is_some_and(|x| x.waits(at)));
        // An answer that names an account ends it.
        note_answer(&mut backoffs, folder(), true, at);
        assert!(!waits(&backoffs, at + 1));
        note_answer(&mut backoffs, folder(), false, at + 1);
        assert!(!waits(&backoffs, at + 1 + 2 * min));
    }

    #[test]
    fn loop_repair_bounds_pending_sign_in_readings() {
        let mut held = None;
        let mut folders = HashMap::new();
        for i in 1..=512 {
            let mut l = weekly(5., 400_000, i, LimitSource::StatusLine);
            l.name = i.to_string();
            hold(&mut held, vec![l]);
            note_answer(&mut folders, i.to_string(), false, i);
        }
        let limits = held.unwrap();
        assert_eq!(limits.len(), 128);
        assert!(limits.iter().all(|l| l.read.get() > 384));
        assert_eq!(folders.len(), 64);
        assert!(folders.contains_key("512"));
    }

    #[test]
    fn one_sign_in_check_runs_at_a_time_and_a_reading_meanwhile_waits_for_its_answer() {
        let line = LimitSource::StatusLine;
        let mut held = None;
        // The first reading that looks like another account's starts the check.
        assert!(hold(&mut held, vec![weekly(5., 400_000, 2_000, line)]));
        // Readings while it runs start none; the newest of the window waits.
        for read in [3_000, 4_000] {
            assert!(!hold(&mut held, vec![weekly(6., 400_000, read, line)]));
        }
        let waiting = held.take().unwrap();
        assert_eq!(
            (waiting.len(), waiting[0].read, share_of(&waiting[0])),
            (1, t(4_000), 6.)
        );
        // Answered, the next starts one again.
        assert!(hold(&mut held, vec![weekly(7., 400_000, 5_000, line)]));
    }

    fn share_of(w: &UsageLimit) -> f64 {
        match w.state {
            LimitState::Used { percent, .. } => percent,
            _ => panic!("no share"),
        }
    }

    #[test]
    fn the_estimate_never_spans_another_accounts_time() {
        let (dir, mut store) = store("estimate");
        let (a, b) = (account("first@example.com"), account("second@example.com"));
        let asked = LimitSource::GetUsage;
        keep(&mut store, Some(&a), weekly(10., 900_000, 1_000, asked));
        keep(&mut store, Some(&b), weekly(40., 700_000, 2_000, asked));
        keep(&mut store, Some(&a), weekly(30., 900_000, 3_000, asked));
        keep(&mut store, Some(&a), weekly(35., 900_000, 4_000, asked));
        let tx = store.begin().unwrap();
        let hist = tx
            .usage_limit_history("claude", &a.key, LimitKind::Weekly, "seven_day")
            .unwrap();
        let others = tx.usage_other_accounts_read("claude", &a.key).unwrap();
        assert_eq!(others, [2_000]);
        // No turn on this machine: the rise from 10 to 30 spans the other
        // account's time and is not counted; 30 to 35 is.
        assert_eq!(limits::elsewhere(&hist, 4_000, 35., &[], &others), Some(5.));
        // Counted as one account's, both rises would be elsewhere.
        assert_eq!(limits::elsewhere(&hist, 4_000, 35., &[], &[]), Some(25.));
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_agent_without_an_identity_keeps_one_row_as_before() {
        let (dir, mut store) = store("codex");
        for (read, percent) in [(1_000, 10.), (2_000, 20.)] {
            let tx = store.begin().unwrap();
            let w = UsageLimit {
                kind: LimitKind::FiveHour,
                name: "codex".into(),
                ..weekly(percent, 900_000, read, LimitSource::Rollout)
            };
            let got = whose(&tx, "codex", std::slice::from_ref(&w), true).unwrap();
            assert_eq!(got, Whose::Keep(None));
            merge_limits(&tx, "codex", None, None, None, vec![w], None, None).unwrap();
            tx.commit().unwrap();
        }
        let tx = store.begin().unwrap();
        let rows = tx.usage_limits().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].account.as_ref(), rows[0].current), (None, false));
        let hist = tx
            .usage_limit_history("codex", "", LimitKind::FiveHour, "codex")
            .unwrap();
        assert_eq!(hist.len(), 2);
        drop(tx);
        // Claude Code signed in with a key or not answering, with no account
        // ever named: its readings are kept without one, as before; a session's
        // that looks like another window is not even asked about.
        keep(
            &mut store,
            None,
            weekly(40., 900_000, 3_000, LimitSource::GetUsage),
        );
        let line = || weekly(5., 400_000, 4_000, LimitSource::StatusLine);
        assert_eq!(session(&mut store, line(), true), Whose::Keep(None));
        let tx = store.begin().unwrap();
        let claude: Vec<_> = (tx.usage_limits().unwrap().into_iter())
            .filter(|l| l.agent == "claude")
            .collect();
        assert_eq!(claude.len(), 1);
        assert_eq!((claude[0].account.as_ref(), share(&claude[0])), (None, 5.));
        assert!(listed_now(&tx, &claude[0]).unwrap());
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn limits_of_the_old_table_are_kept_as_the_agents_nameless_ones() {
        let dir = std::env::temp_dir().join(format!("tt-acct-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("core.db");
        let accounts = crate::store::MIGRATIONS
            .iter()
            .position(|m| *m == crate::store::SCHEMA_USAGE_ACCOUNTS)
            .unwrap();
        let before = &crate::store::MIGRATIONS[..accounts];
        drop(crate::store::Store::open_with(&db, before, t(1)).unwrap());
        {
            let old = AgentLimits {
                agent: "claude".into(),
                plan: Some("max".into()),
                limited: Some(true),
                windows: vec![weekly(21., 900_000, 1_000, LimitSource::GetUsage)],
                reading: false,
                provider: None,
                account: None,
                current: false,
            };
            let mut data = serde_json::to_value(&old).unwrap();
            // As an older build wrote it.
            data.as_object_mut().unwrap().remove("current");
            let c = rusqlite::Connection::open(&db).unwrap();
            c.execute(
                "INSERT INTO usage_limits(agent, data) VALUES ('claude', ?1)",
                [data.to_string()],
            )
            .unwrap();
            c.execute(
                "INSERT INTO usage_limit_history(agent, kind, name, read, percent, resets)
                 VALUES ('claude', 'weekly', 'seven_day', 1000, 21.0, 900000)",
                [],
            )
            .unwrap();
        }
        let (mut store, _) = crate::store::Store::open(&db, t(2)).unwrap();
        let tx = store.begin().unwrap();
        let rows = tx.usage_limits().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].account.as_ref(), share(&rows[0])), (None, 21.));
        let hist = tx
            .usage_limit_history("claude", "", LimitKind::Weekly, "seven_day")
            .unwrap();
        assert_eq!(hist.len(), 1);
        drop(tx);
        // The first named reading takes them.
        let a = account("first@example.com");
        keep(
            &mut store,
            Some(&a),
            weekly(22., 900_000, 2_000, LimitSource::GetUsage),
        );
        let rows = store.begin().unwrap().usage_limits().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].account.as_ref(), Some(&a));
        assert_eq!(rows[0].plan.as_deref(), Some("max"));
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_account_with_nothing_known_left_is_not_listed() {
        let (a, b) = (account("first@example.com"), account("second@example.com"));
        let row = |who: Option<&UsageAccount>, state: LimitState| AgentLimits {
            agent: "claude".into(),
            plan: None,
            limited: None,
            windows: vec![UsageLimit {
                state,
                ..weekly(1., 2, 1, LimitSource::GetUsage)
            }],
            reading: false,
            provider: None,
            account: who.cloned(),
            current: false,
        };
        let gone = || LimitState::Unknown {
            why: "The window started again after the last reading.".into(),
        };
        let used = || LimitState::Used {
            percent: 3.,
            resets: None,
        };
        let now = HashMap::from([("claude".to_owned(), Some(a.clone()))]);
        // Used months ago: its windows have started again since, and it is
        // not the one signed in now.
        let mut limits = vec![row(Some(&a), used()), row(Some(&b), gone())];
        listed(&mut limits, &now);
        assert_eq!(limits.len(), 1);
        assert_eq!(
            (limits[0].account.as_ref(), limits[0].current),
            (Some(&a), true)
        );
        // With a share still known it is listed beside the other.
        let mut limits = vec![row(Some(&a), used()), row(Some(&b), used())];
        listed(&mut limits, &now);
        assert_eq!(limits.iter().filter(|l| l.current).count(), 1);
        assert_eq!(limits.len(), 2);
        // The one signed in now, and an agent's only one, stay as today.
        let mut limits = vec![row(Some(&a), gone()), row(Some(&b), gone())];
        listed(&mut limits, &now);
        assert_eq!(limits.len(), 1);
        let mut limits = vec![row(Some(&b), gone())];
        listed(&mut limits, &now);
        assert_eq!(limits.len(), 1);
        let mut limits = vec![row(None, gone())];
        listed(&mut limits, &HashMap::new());
        assert_eq!((limits.len(), limits[0].current), (1, false));
    }

    #[test]
    fn the_sign_in_words_of_a_start_command_are_the_agents_own_its_sessions_get() {
        let words = |w: &[&str]| w.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let abs = if cfg!(windows) {
            r"C:\work\claude-b"
        } else {
            "/work/claude-b"
        };
        let folder = format!("CLAUDE_CONFIG_DIR={abs}");
        let claude = crate::agents::find("claude").unwrap();
        let mut got = crate::agents::sign_in_named(
            claude,
            &words(&[
                &folder,
                "CLAUDE_CODE_OAUTH_TOKEN=made-up-1",
                "OTHER=x",
                "CLAUDE_CODE_OAUTH_TOKEN=made-up-2",
                "ANTHROPIC_API_KEY=made-up-key",
                "claude",
                "ANTHROPIC_API_KEY=after-the-program",
            ]),
        );
        got.sort();
        let pair = |k: &str, v: &str| (k.to_owned(), v.to_owned());
        assert_eq!(
            got,
            [
                pair("ANTHROPIC_API_KEY", "made-up-key"),
                pair("CLAUDE_CODE_OAUTH_TOKEN", "made-up-2"),
                pair("CLAUDE_CONFIG_DIR", abs),
            ]
        );
        // A relative folder is not taken; the token still is.
        let got = crate::agents::sign_in_named(
            claude,
            &words(&[
                "CLAUDE_CONFIG_DIR=rel",
                "CLAUDE_CODE_OAUTH_TOKEN=t",
                "claude",
            ]),
        );
        assert_eq!(got, [pair("CLAUDE_CODE_OAUTH_TOKEN", "t")]);
        // Codex's own, not Claude Code's.
        let codex = crate::agents::find("codex").unwrap();
        let got = crate::agents::sign_in_named(
            codex,
            &words(&["OPENAI_API_KEY=k", "ANTHROPIC_API_KEY=a", "codex"]),
        );
        assert_eq!(got, [pair("OPENAI_API_KEY", "k")]);
    }

    #[test]
    fn the_folder_of_a_start_command_is_a_whole_path_named_before_its_program() {
        let words = |w: &[&str]| w.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        let abs = if cfg!(windows) {
            r"C:\work\claude-b"
        } else {
            "/work/claude-b"
        };
        let named = format!("CLAUDE_CONFIG_DIR={abs}");
        let got = crate::agents::folder_named("claude", &words(&[&named, "claude"]));
        assert_eq!(got, Some(("CLAUDE_CONFIG_DIR", PathBuf::from(abs))));
        let codex = format!("CODEX_HOME={abs}");
        let got = crate::agents::folder_named("codex", &words(&["A=1", &codex, "codex"]));
        assert_eq!(got, Some(("CODEX_HOME", PathBuf::from(abs))));
        // A relative folder, another agent's variable or none: the usual place.
        let none = [
            ("claude", words(&["CLAUDE_CONFIG_DIR=rel", "claude"])),
            ("claude", words(&[&codex, "claude"])),
            ("claude", words(&["claude", &named])),
            ("agy", words(&[&named, "agy"])),
        ];
        for (id, w) in none {
            assert_eq!(crate::agents::folder_named(id, &w), None, "{w:?}");
        }
    }
}

#[cfg(test)]
#[test]
fn loop_repair_bounds_repeat_transcripts_during_a_pass() {
    let mut state = State {
        running: true,
        ..Default::default()
    };
    for n in 0..2048 {
        let w = Wanted {
            kind: Kind::Claude,
            path: format!("{}.jsonl", n % 512).into(),
            from: None,
        };
        state.queue(w);
    }
    assert!(state.again.len() <= 256, "{} queued", state.again.len());
    assert!(state.whole_again);
}
