//! “Statistics” (`docs/build/many-views-statistics-service.md`): what the
//! statistics views draw beyond tokens and limits. Which part each turn wrote
//! to, joined from the project's record; when each wait on the person began
//! and ended; lines added and removed per part from git and from the package
//! worktrees; and every live session of Align52's, now.
//!
//! The page index, its record and git are read in the background pass, on a thread
//! of its own, never per turn: git once per new head, only the commits it
//! has not read, which are kept. A join is made when a view reads.

use super::*;

use align52_proto::{
    Change, Collection, Joined, LinesFrom, NowState, ProjectUsage, QuestionSource, QuestionState,
    SessionId, SessionState, Set, SubAgentSpent, TurnWrite, UsageLines, UsageNow, UsagePart,
    UsageShare, UsageSpan, UsageSpent, WaitSource, WriteCoverage,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};

/// How long after a turn's last record a write still counts in it.
const GRACE: u64 = 30_000;
/// How far back the project’s record and git are read.
const KEEP: u64 = (DAYS + 1) * DAY;
/// How old a project's facts may be when a view narrowed to it reads.
const STALE: u64 = 30_000;
/// Sessions given per project, to keep the answer small.
const SPENT: usize = 60;

/// A wait of an agent on the person, as kept.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Wait {
    /// The question that opened it.
    #[serde(default)]
    pub question: Option<String>,
    #[serde(default)]
    pub session: Option<SessionId>,
    pub agent: String,
    /// The agent's own id of the session, where it was known.
    #[serde(default)]
    pub agent_session: Option<String>,
    #[serde(default)]
    pub project: Option<ProjectId>,
    pub source: WaitSource,
    pub start: Time,
    #[serde(default)]
    pub end: Option<Time>,
}

/// One commit's numbers, as git gave them.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Commit {
    /// When it was committed, in milliseconds.
    pub time: u64,
    /// The one agent its co-author lines name.
    #[serde(default)]
    pub agent: Option<String>,
    pub files: Vec<Changed>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Changed {
    pub path: String,
    /// None for a binary file.
    pub added: Option<u64>,
    pub removed: Option<u64>,
    /// A fixture's part, in place of the registry's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
}

/// One line of an agent's in a project's record.
#[derive(Clone, Debug)]
struct Write {
    when: u64,
    page: bool,
    who: String,
    session: Option<SessionId>,
    terminal: Option<TerminalId>,
    /// A fixture's agent session id, in place of the record's session.
    agent_session: Option<String>,
    place: String,
}

/// What the background pass found of one project.
#[derive(Default)]
pub(crate) struct Facts {
    /// The page areas in index order, with their names.
    parts: Vec<(String, String)>,
    /// Each entry's part.
    part_of: HashMap<String, String>,
    /// Each entry's name.
    names: HashMap<String, String>,
    /// The lines of agents in its retained page record, oldest first.
    writes: Vec<Write>,
    owners: HashMap<String, String>,
    /// Why git's numbers are not known.
    no_lines: Option<String>,
    read: u64,
}

impl Facts {
    /// What a view would draw differently when it changes.
    fn print(&self) -> impl PartialEq + use<> {
        (
            self.parts.clone(),
            self.part_of.len(),
            self.names.len(),
            self.writes.len(),
            self.writes.last().map(|w| w.when),
            self.no_lines.clone(),
        )
    }

    fn part(&self, key: &str) -> Option<String> {
        self.part_of.get(key).cloned()
    }
}

/// Where the statistics stand.
#[derive(Default)]
pub(crate) struct Stats {
    facts: HashMap<ProjectId, Facts>,
    running: bool,
    again: bool,
    /// When each live session of Align52's entered its state, as this
    /// service saw it.
    states: HashMap<SessionId, (SessionState, Time)>,
    touch: bool,
    /// A view has read the statistics: only then is a change of theirs news.
    asked: bool,
    #[cfg(feature = "fixtures")]
    fixture: align52_proto::FixtureUsage,
}

/// Figures a view reads again on changed: a deferred `glance.usage`, so that
/// a change seen in the middle of publishing another publishes after it.
pub(crate) fn touched(core: &mut Core) {
    if !core.usage.stats.asked || std::mem::replace(&mut core.usage.stats.touch, true) {
        return;
    }
    let me = core.me.clone();
    tokio::task::spawn_local(async move {
        let Some(core) = me.upgrade() else { return };
        let mut core = core.borrow_mut();
        core.usage.stats.touch = false;
        changed(&mut core);
    });
}

/// Every commit passes here: a question or a permission of a session that
/// opens begins a wait, one that closes ends it; a session that changes its
/// state is seen doing so. `glance.usage` follows in the same step.
pub(crate) fn observe(core: &mut Core, change: &Change) {
    let now = core.seams.now();
    let mut began = vec![];
    let mut ended = vec![];
    let mut moved = false;
    for set in &change.sets {
        match set {
            Set::Questions(rows) => {
                for q in &rows.put {
                    let Some(session) = q.session_id else {
                        continue;
                    };
                    let id = q.id.uuid().to_string();
                    if q.state == QuestionState::Open {
                        let source = match q.source {
                            QuestionSource::Agent => WaitSource::Question,
                            QuestionSource::Permission => WaitSource::Permission,
                        };
                        began.push((id, session, source));
                    } else {
                        ended.push(id);
                    }
                }
                ended.extend(rows.del.iter().map(|id| id.uuid().to_string()));
            }
            Set::Sessions(rows) => {
                let states = &mut core.usage.stats.states;
                for s in &rows.put {
                    if s.state == SessionState::Ended {
                        moved |= states.remove(&s.id).is_some();
                    } else if states.get(&s.id).map(|(state, _)| *state) != Some(s.state) {
                        states.insert(s.id, (s.state, now));
                        moved = true;
                    }
                }
                for id in &rows.del {
                    moved |= states.remove(id).is_some();
                }
            }
            _ => {}
        }
    }
    if !began.is_empty() || !ended.is_empty() {
        let written = effects::write(core, |tx| {
            let mut any = false;
            for (id, session, source) in &began {
                let s = tx.session(*session).map_err(effects::stored)?;
                let wait = Wait {
                    question: Some(id.clone()),
                    session: Some(*session),
                    agent: s.as_ref().map(|s| s.agent.clone()).unwrap_or_default(),
                    agent_session: s.as_ref().and_then(|s| s.resume.clone()),
                    project: s.as_ref().map(|s| s.project_id),
                    source: *source,
                    start: now,
                    end: None,
                };
                any |= tx.usage_wait_began(id, &wait).map_err(effects::stored)?;
            }
            for id in &ended {
                any |= tx.usage_wait_ended(id, now).map_err(effects::stored)?;
            }
            Ok(any)
        });
        moved |= written.unwrap_or(false);
    }
    if moved && core.usage.stats.asked {
        // `published` sets `glance` from it right after.
        core.usage.changed = now.max(Time::new(core.usage.changed.get() + 1).unwrap_or(now));
    }
}

/// Reads each open project’s page index, record and new commits on a thread of its
/// own; one reading at a time, another after it when asked meanwhile.
pub(crate) fn gather(core: &mut Core) {
    let s = &mut core.usage.stats;
    if s.running {
        s.again = true;
        return;
    }
    let Ok((projects, heads)) = effects::read(core, |tx| {
        let projects: Vec<Project> = (tx.projects()?.into_iter())
            .filter(|p| p.open && p.available)
            .collect();
        let heads = (projects.iter())
            .map(|p| tx.usage_head(p.id))
            .collect::<crate::store::Result<Vec<_>>>()?;
        Ok((projects, heads))
    }) else {
        return;
    };
    core.usage.stats.running = true;
    let now = core.seams.now().get();
    let jobs: Vec<_> = (projects.into_iter().zip(heads))
        .map(|(p, head)| (p.id, PathBuf::from(p.folder), head))
        .collect();
    aside(
        core,
        move || {
            // A project whose folder is not there has nothing to read.
            (jobs.into_iter())
                .filter(|(_, root, _)| root.is_dir())
                .map(|(id, root, head)| (id, gathered(&root, head, now)))
                .collect::<Vec<_>>()
        },
        |core, found| {
            let now = core.seams.now();
            let mut any = false;
            for (id, (facts, git)) in found.unwrap_or_default() {
                if let Git::New {
                    head,
                    commits,
                    replace,
                } = git
                {
                    any |= replace || !commits.is_empty();
                    let _ = effects::write(core, |tx| {
                        (tx.usage_put_commits(
                            id,
                            &format!("months/{head}"),
                            now,
                            replace,
                            &commits,
                        ))
                        .map_err(effects::stored)
                    });
                }
                let old = core.usage.stats.facts.insert(id, facts);
                any |= old.is_none_or(|old| old.print() != core.usage.stats.facts[&id].print());
            }
            core.usage.stats.running = false;
            if any && core.usage.stats.asked {
                changed(core);
            }
            if std::mem::take(&mut core.usage.stats.again) {
                gather(core);
            }
        },
    );
}

/// Reads again when a view narrowed to a project finds its facts old.
fn fresh(core: &mut Core, project: ProjectId) {
    let now = core.seams.now().get();
    let old =
        (core.usage.stats.facts.get(&project)).is_none_or(|f| now.saturating_sub(f.read) > STALE);
    if old && !core.usage.stats.running {
        gather(core);
    }
}

enum Git {
    Same,
    New {
        head: String,
        commits: Vec<(String, Commit)>,
        replace: bool,
    },
    Unknown(String),
}

fn gathered(root: &Path, head: Option<String>, now: u64) -> (Facts, Git) {
    let mut facts = Facts {
        read: now,
        ..Facts::default()
    };
    let cutoff = now.saturating_sub(KEEP);
    if let Ok(index) = crate::plan::with_lock(root, crate::plan::pages::index) {
        for area in index.areas {
            facts.parts.push((area.clone(), area));
        }
        for page in index.pages {
            let at = crate::plan::pages::key(&page);
            for anchor in &page.anchors {
                facts.owners.insert(anchor.path.clone(), at.clone());
            }
            if let Some(area) = page.area {
                facts.part_of.insert(at.clone(), area);
            }
            facts.names.insert(at, page.title);
        }
    }
    if crate::plan::board::can_read(root) {
        facts.writes = record(root, cutoff);
    }

    let git = git(
        root,
        head.and_then(|head| head.strip_prefix("months/").map(str::to_owned)),
        cutoff,
    );
    if let Git::Unknown(why) = &git {
        facts.no_lines = Some(why.clone());
    }
    (facts, git)
}

/// The lines of agents in the project's record since `cutoff`. Only the
/// time, the writer, its session and terminal and the place are read.
fn record(root: &Path, cutoff: u64) -> Vec<Write> {
    #[derive(Deserialize)]
    struct Line {
        #[serde(default)]
        when: Option<u64>,
        #[serde(default)]
        who: String,
        #[serde(default)]
        session: Option<SessionId>,
        #[serde(default)]
        terminal: Option<TerminalId>,
        #[serde(default)]
        place: String,
        #[serde(default)]
        tool: String,
    }
    let Ok(dir) = std::fs::read_dir(root.join(".align52/project/record")) else {
        return vec![];
    };
    let mut out = vec![];
    for e in dir.flatten() {
        let name = e.file_name();
        let Some(stem) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")) else {
            continue;
        };
        // A line's file is named by its time.
        let Some(ms) = stem.split('-').next().and_then(|t| t.parse::<u64>().ok()) else {
            continue;
        };
        if ms < cutoff {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(e.path()) else {
            continue;
        };
        let Ok(line) = serde_json::from_str::<Line>(raw.lines().next().unwrap_or_default()) else {
            continue;
        };
        // The person's, the helper's and an unnamed writer's lines are no
        // agent's; a run's line says that a run ended, not what it wrote.
        if matches!(
            line.who.as_str(),
            "" | "you" | "helper" | "outside" | "external"
        ) || line.tool == "Run"
            || line.place.is_empty()
        {
            continue;
        }
        out.push(Write {
            when: line.when.unwrap_or(ms),
            page: line.tool == "Page",
            who: line.who,
            session: line.session,
            terminal: line.terminal,
            agent_session: None,
            place: line.place,
        });
    }
    out.sort_by_key(|w| w.when);
    out
}

fn run_git(root: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null());
    // A git the service was started under names no repository here.
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        cmd.env_remove(name);
    }
    crate::sys::no_window(&mut cmd);
    cmd.output()
        .map_err(|e| format!("Git could not be asked: {e}"))
}

/// The commits since `cutoff` that the kept ones lack: those after the kept
/// head when it is still in the history, otherwise all again.
fn git(root: &Path, kept: Option<String>, cutoff: u64) -> Git {
    if !root.ancestors().any(|p| p.join(".git").exists()) {
        return Git::Unknown("The project's folder is no git checkout.".into());
    }
    let head = match run_git(root, &["rev-parse", "--verify", "-q", "HEAD"]) {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_owned(),
        Ok(_) => return Git::Unknown("The checkout has no commit yet.".into()),
        Err(why) => return Git::Unknown(why),
    };
    if kept.as_deref() == Some(head.as_str()) {
        return Git::Same;
    }
    let after = kept.filter(|old| {
        run_git(root, &["merge-base", "--is-ancestor", old, &head])
            .is_ok_and(|o| o.status.success())
    });
    let since = format!("--since=@{}", cutoff / 1000);
    let not = after.as_ref().map(|old| format!("^{old}"));
    let mut args = vec![
        "log",
        "--numstat",
        "-z",
        "--no-color",
        "--no-show-signature",
        "--format=%x1e%H%x1f%ct%x1f%(trailers:key=co-authored-by,valueonly,separator=%x1d)",
        &since,
        &head,
    ];
    args.extend(not.as_deref());
    match run_git(root, &args) {
        Ok(o) if o.status.success() => Git::New {
            commits: commits(&o.stdout),
            head,
            replace: after.is_none(),
        },
        Ok(o) => Git::Unknown(format!(
            "Git refused its log: {}",
            String::from_utf8_lossy(&o.stderr)
                .lines()
                .next()
                .unwrap_or_default()
        )),
        Err(why) => Git::Unknown(why),
    }
}

/// `git log --numstat -z` with the format of [`git`].
fn commits(out: &[u8]) -> Vec<(String, Commit)> {
    let text = String::from_utf8_lossy(out);
    let mut found = vec![];
    for chunk in text.split('\u{1e}').skip(1) {
        let (head, rest) = chunk.split_once('\0').unwrap_or((chunk, ""));
        let mut fields = head.split('\u{1f}');
        let (Some(hash), Some(Ok(secs))) = (
            fields.next(),
            fields.next().map(|t| t.trim().parse::<u64>()),
        ) else {
            continue;
        };
        let agent = agent_of(fields.next().unwrap_or_default());
        let mut files = vec![];
        let mut tokens = rest.split('\0');
        while let Some(token) = tokens.next() {
            let token = token.trim_start_matches('\n');
            let mut f = token.splitn(3, '\t');
            let (Some(added), Some(removed), Some(path)) = (f.next(), f.next(), f.next()) else {
                continue;
            };
            // A moved file names where it was and where it is.
            let path = if path.is_empty() {
                tokens.next();
                tokens.next().unwrap_or_default()
            } else {
                path
            };
            files.push(Changed {
                path: path.to_owned(),
                added: added.parse().ok(),
                removed: removed.parse().ok(),
                part: None,
            });
        }
        found.push((
            hash.to_owned(),
            Commit {
                time: secs * 1000,
                agent,
                files,
            },
        ));
    }
    found
}

/// The one agent a commit's co-author lines name.
fn agent_of(trailers: &str) -> Option<String> {
    let named: BTreeSet<&str> = (trailers.split('\u{1d}'))
        .filter_map(|t| {
            let t = t.to_ascii_lowercase();
            [
                (["claude", "anthropic"], "claude"),
                (["codex", "openai"], "codex"),
                (["antigravity", "gemini"], "agy"),
                (["copilot", "github copilot"], "copilot"),
            ]
            .into_iter()
            .find(|(words, _)| words.iter().any(|w| t.contains(w)))
            .map(|(_, agent)| agent)
        })
        .collect();
    (named.len() == 1).then(|| named.into_iter().next().unwrap_or_default().to_owned())
}

/// A turn as a view counts it: its 15-minute parts on one model joined.
struct Whole {
    agent: String,
    session: String,
    /// `base|model`.
    key: String,
    /// The prompt it answers: a sub-agent's names its parent's.
    prompt: String,
    /// The sub-agent's own id.
    tag: Option<String>,
    sub_agent: bool,
    time: u64,
    end: u64,
    tokens: Tokens,
}

/// The turns the rows make, and the turn of each row.
fn wholes(turns: &[crate::store::UsageTurnRow]) -> (Vec<Whole>, Vec<usize>) {
    let mut at: HashMap<(&str, &str, &str), usize> = HashMap::new();
    let mut out: Vec<Whole> = vec![];
    let mut of_row = Vec::with_capacity(turns.len());
    for (agent, session, key, t) in turns {
        let key = key.rsplit_once('@').map_or(key.as_str(), |(k, _)| k);
        match at.get(&(agent.as_str(), session.as_str(), key)) {
            Some(&i) => {
                of_row.push(i);
                let w = &mut out[i];
                w.tokens.add(&t.tokens);
                w.time = w.time.min(t.time.get());
                w.end = w.end.max(t.end.get());
            }
            None => {
                let base = key.rsplit_once('|').map_or(key, |(b, _)| b);
                let (tag, prompt) = match base.split_once(':') {
                    Some((tag, prompt)) if t.sub_agent => (Some(tag.to_owned()), prompt),
                    _ => (None, base),
                };
                at.insert((agent, session, key), out.len());
                of_row.push(out.len());
                out.push(Whole {
                    agent: agent.clone(),
                    session: session.clone(),
                    key: key.to_owned(),
                    prompt: prompt.to_owned(),
                    tag,
                    sub_agent: t.sub_agent,
                    time: t.time.get(),
                    end: t.end.get(),
                    tokens: t.tokens.clone(),
                });
            }
        }
    }
    (out, of_row)
}

/// What a read narrowed to a project, or the overview, needs of the joins.
pub(crate) struct Joins {
    /// Each turn's writes, by agent, session and `base|model`.
    pub writes: HashMap<(String, String, String), Vec<TurnWrite>>,
}

/// The writes of the projects asked for, each tied to the turn under way
/// when it was made: in the session its line names, or, for a line that
/// names none, in the only session of its agent in the project that was in a
/// turn then. Within a session the turn of its own thread comes first; a
/// sub-agent's turn takes a write made while its own thread was in none, as a
/// sub-agent left working in the background does.
fn join(
    tx: &crate::store::Tx,
    wholes: &[Whole],
    sessions: &HashMap<(String, String), UsageSession>,
    writes: &[(ProjectId, &Facts, Write)],
) -> crate::store::Result<Vec<Tie>> {
    let mut by_session: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
    for (i, w) in wholes.iter().enumerate() {
        by_session
            .entry((w.agent.as_str(), w.session.as_str()))
            .or_default()
            .push(i);
    }
    let mut resumes: HashMap<SessionId, Option<String>> = HashMap::new();
    let mut out = vec![];
    for (project, _, w) in writes {
        // The session's turn under way at the write: its own thread's, else
        // a sub-agent's; the latest begun.
        let under_way = |turns: &[usize]| {
            let within = |i: &&usize| {
                let t = &wholes[**i];
                t.time <= w.when && w.when <= t.end + GRACE
            };
            let latest = |sub: bool| {
                (turns.iter())
                    .filter(within)
                    .filter(|i| wholes[**i].sub_agent == sub)
                    .max_by_key(|i| wholes[**i].time)
                    .copied()
            };
            latest(false).or_else(|| latest(true))
        };
        let named = match (&w.agent_session, w.session) {
            (Some(own), _) => Some(own.clone()),
            (None, Some(id)) => match resumes.entry(id) {
                std::collections::hash_map::Entry::Occupied(e) => e.get().clone(),
                std::collections::hash_map::Entry::Vacant(e) => {
                    e.insert(tx.session(id)?.and_then(|s| s.resume)).clone()
                }
            },
            (None, None) => None,
        };
        let joined = if let Some(own) = named {
            (by_session.get(&(w.who.as_str(), own.as_str())))
                .and_then(|turns| under_way(turns))
                .map(|i| (i, Joined::Session))
        } else {
            let found: Vec<usize> = (by_session.iter())
                .filter(|((agent, session), _)| {
                    *agent == w.who
                        && sessions
                            .get(&(agent.to_string(), session.to_string()))
                            .is_some_and(|s| {
                                s.project == Some(*project)
                                    && w.terminal.is_none_or(|t| s.terminal == Some(t))
                            })
                })
                .filter_map(|(_, turns)| under_way(turns))
                .collect();
            let by = if w.terminal.is_some() {
                Joined::Session
            } else {
                Joined::Time
            };
            match found[..] {
                [i] => Some((i, by)),
                _ => None,
            }
        };
        out.push(joined);
    }
    Ok(out)
}

/// The turn a write was tied to, by its index among the turns, and how.
type Tie = Option<(usize, Joined)>;
/// Lines by part, agent and session.
type LineKey = (Option<String>, Option<String>, Option<String>);
type Shares<'a> = BTreeMap<Option<ProjectId>, (UsageShare, HashSet<(&'a str, &'a str)>)>;
type Spent<'a> = BTreeMap<(&'a str, &'a str), (UsageSpent, HashMap<String, SubAgentSpent>)>;

/// What `usage.read` adds to the overview and to the view of one project.
pub(crate) struct Read<'a> {
    pub now: Time,
    pub period: (u64, u64),
    pub day: (u64, u64),
    pub today: (u64, u64),
    pub project: Option<ProjectId>,
    pub turns: &'a [crate::store::UsageTurnRow],
    pub sessions: &'a HashMap<(String, String), UsageSession>,
}

/// Today's working spans of one live session from its turns; `open_start`
/// begins an in-progress turn whose `end` is `None`.
fn live_spans(
    turns: &[(String, UsageTurn)],
    today: (u64, u64),
    open_start: Option<u64>,
) -> Vec<UsageSpan> {
    let mut joined: HashMap<&str, (u64, u64)> = HashMap::new();
    for (key, t) in turns {
        let whole = key.rsplit_once('@').map_or(key.as_str(), |(k, _)| k);
        let (start, end) = (t.time.get(), t.end.get().max(t.time.get()));
        joined
            .entry(whole)
            .and_modify(|(s, e)| {
                *s = (*s).min(start);
                *e = (*e).max(end);
            })
            .or_insert((start, end));
    }
    let mut clipped: Vec<(u64, u64)> = joined
        .into_values()
        .filter(|(s, e)| *e >= today.0 && *s < today.1)
        .map(|(s, e)| (s.max(today.0), e.min(today.1)))
        .collect();
    clipped.sort_unstable();
    let mut merged: Vec<(u64, u64)> = Vec::new();
    for (s, e) in clipped {
        if let Some(last) = merged.last_mut()
            && s <= last.1
        {
            last.1 = last.1.max(e);
        } else {
            merged.push((s, e));
        }
    }
    let mut spans: Vec<UsageSpan> = merged
        .into_iter()
        .map(|(s, e)| UsageSpan {
            start: Time::new(s).unwrap_or(Time::ZERO),
            end: Some(Time::new(e).unwrap_or(Time::ZERO)),
        })
        .collect();
    if let Some(open) = open_start {
        let open = open.max(today.0);
        if let Some(idx) = spans
            .iter()
            .position(|sp| sp.end.is_some_and(|e| e.get() >= open))
        {
            let start = spans[idx].start.get().min(open);
            spans.truncate(idx);
            spans.push(UsageSpan {
                start: Time::new(start).unwrap_or(Time::ZERO),
                end: None,
            });
        } else {
            spans.push(UsageSpan {
                start: Time::new(open).unwrap_or(Time::ZERO),
                end: None,
            });
        }
    }
    spans
}

pub(crate) struct Found {
    pub joins: Joins,
    pub waits: HashMap<(String, String), Vec<UsageWait>>,
    pub workers: HashSet<TerminalId>,
    pub now: Vec<UsageNow>,
    pub projects: Vec<UsageShare>,
    pub project: Option<ProjectUsage>,
}

pub(crate) fn read(
    core: &mut Core,
    r: Read,
    instrument: &mut UsageInstrument,
) -> Result<Found, Error> {
    core.usage.stats.asked = true;
    if let Some(p) = r.project {
        fresh(core, p);
    }

    let stats = &core.usage.stats;
    let empty = Facts::default();
    let facts = |p: &ProjectId| stats.facts.get(p).unwrap_or(&empty);
    let mut writes: Vec<(ProjectId, &Facts, Write)> = vec![];
    for (p, f) in &stats.facts {
        if r.project.is_none_or(|asked| asked == *p) {
            writes.extend(
                f.writes
                    .iter()
                    .filter(|w| {
                        (r.period.0 <= w.when && w.when < r.period.1)
                            || (r.day.0 <= w.when && w.when < r.day.1)
                    })
                    .map(|w| (*p, f, w.clone())),
            );
        }
    }
    #[cfg(feature = "fixtures")]
    for w in &stats.fixture.writes {
        if r.project.is_none_or(|asked| asked == w.project) {
            writes.push((
                w.project,
                facts(&w.project),
                Write {
                    when: w.time.get(),
                    page: true,
                    who: w.agent.clone(),
                    session: None,
                    terminal: None,
                    agent_session: w.session.clone(),
                    place: w.place.clone(),
                },
            ));
        }
    }
    writes.sort_by_key(|(_, _, w)| w.when);
    let (wholes, of_row) = wholes(r.turns);
    let tx = core.store.begin().map_err(effects::stored)?;
    let stored = effects::stored;
    let joined = join(&tx, &wholes, r.sessions, &writes).map_err(stored)?;
    let mut by_turn: HashMap<usize, Vec<TurnWrite>> = HashMap::new();
    for ((_, f, w), j) in writes.iter().zip(&joined) {
        if let Some((i, by)) = j {
            by_turn.entry(*i).or_default().push(TurnWrite {
                time: Time::new(w.when).unwrap_or(Time::ZERO),
                part: f.part(&w.place),
                joined: *by,
            });
        }
    }
    let joins = Joins {
        writes: (by_turn.iter())
            .map(|(i, ws)| {
                let t = &wholes[*i];
                (
                    (t.agent.clone(), t.session.clone(), t.key.clone()),
                    ws.clone(),
                )
            })
            .collect(),
    };

    // Waits on the day, on the agent's own session.
    let mut waits: HashMap<(String, String), Vec<UsageWait>> = HashMap::new();
    for w in tx.usage_waits(r.day.0, r.day.1).map_err(stored)? {
        let own = match (&w.agent_session, w.session) {
            (Some(own), _) => Some(own.clone()),
            (None, Some(id)) => tx.session(id).map_err(stored)?.and_then(|s| s.resume),
            _ => None,
        };
        if let Some(own) = own {
            waits.entry((w.agent, own)).or_default().push(UsageWait {
                start: w.start,
                end: w.end,
                source: w.source,
            });
        }
    }

    // Which terminals are workers' panes.
    let mut workers = HashSet::new();
    let mut seen = HashSet::new();
    let terminals = (r.sessions.values().filter_map(|s| s.terminal)).collect::<Vec<_>>();
    let live = match tx.live(Collection::Sessions).map_err(stored)? {
        Some(Set::Sessions(rows)) => rows.put,
        _ => vec![],
    };
    for t in terminals
        .into_iter()
        .chain(live.iter().filter_map(|s| s.terminal_id))
    {
        if seen.insert(t)
            && tx
                .terminal_session(t)
                .map_err(stored)?
                .and_then(|s| s.thought_id)
                .map(|id| tx.thought(id))
                .transpose()
                .map_err(stored)?
                .flatten()
                .is_some_and(|thought| thought.workdir.is_some())
        {
            workers.insert(t);
        }
    }

    // Now: every live session of Align52's.
    let open = tx.open_questions().map_err(stored)?;
    let open_waits = tx
        .usage_waits(r.now.get(), i64::MAX as u64)
        .map_err(stored)?;
    let mut now = vec![];
    for s in live.iter().filter(|s| s.state != SessionState::Ended) {
        let waiting =
            (open.iter()).any(|q| q.session_id == Some(s.id) && q.state == QuestionState::Open);
        let state = match s.state {
            _ if waiting => NowState::Waiting,
            SessionState::Starting => NowState::Starting,
            SessionState::Working => NowState::Working,
            _ => NowState::Prompt,
        };
        let usage = match &s.resume {
            Some(own) => tx.usage_session(&s.agent, own).map_err(stored)?,
            None => s.terminal_id.and_then(|tid| {
                r.sessions
                    .values()
                    .find(|u| u.agent == s.agent && u.terminal == Some(tid))
                    .cloned()
            }),
        };
        let own_id = s
            .resume
            .as_deref()
            .or_else(|| usage.as_ref().map(|u| u.session.as_str()));
        let mut session_turns = match own_id {
            Some(own) => tx.usage_session_turns(&s.agent, own).map_err(stored)?,
            None => vec![],
        };
        let any_excluded = session_turns
            .iter()
            .any(|(_, t)| super::models::excluded_turn(&s.agent, t.model.as_deref()));
        if any_excluded {
            session_turns
                .retain(|(_, t)| !super::models::excluded_turn(&s.agent, t.model.as_deref()));
        }
        let (now_tokens, tokens_at) = if any_excluded {
            let mut total = Tokens::default();
            let mut last: Option<Time> = None;
            for (_, t) in &session_turns {
                total.add(&t.tokens);
                last = Some(last.map_or(t.end, |l| l.max(t.end)));
            }
            (total, last)
        } else {
            (
                usage.as_ref().map(|u| u.tokens.clone()).unwrap_or_default(),
                usage.as_ref().map(|u| u.last),
            )
        };
        let seen = (stats.states.get(&s.id))
            .filter(|(state, _)| *state == s.state)
            .map(|(_, t)| *t);
        let since = match state {
            NowState::Waiting => (open_waits.iter())
                .filter(|w| w.session == Some(s.id) && w.end.is_none())
                .map(|w| w.start)
                .min(),
            NowState::Prompt => seen.or(tokens_at),
            _ => seen,
        };
        let open_start = match state {
            NowState::Working => Some(seen.unwrap_or(r.now).get()),
            NowState::Waiting if s.state == SessionState::Working => {
                Some(seen.or(since).unwrap_or(r.now).get())
            }
            _ => None,
        };

        now.push(UsageNow {
            session: s.id,
            agent: s.agent.clone(),
            agent_session: s.resume.clone(),
            project: s.project_id,
            terminal: s.terminal_id,
            state,

            since,
            tokens: now_tokens,
            tokens_at,
            spans: live_spans(&session_turns, r.today, open_start),
            worker: s.terminal_id.is_some_and(|t| workers.contains(&t)),
        });
    }
    #[cfg(feature = "fixtures")]
    now.extend(stats.fixture.now.iter().cloned());

    // Shares per project over the period.
    let in_period = |t: u64| r.period.0 <= t && t < r.period.1;
    let mut shares: Shares = BTreeMap::new();
    for (agent, session, _, t) in r
        .turns
        .iter()
        .filter(|(_, _, _, t)| in_period(t.time.get()))
    {
        let project = (r.sessions.get(&(agent.clone(), session.clone()))).and_then(|s| s.project);
        let (share, seen) = shares.entry(project).or_insert_with(|| {
            (
                UsageShare {
                    project,
                    tokens: Tokens::default(),
                    sub_agents: Tokens::default(),
                    sessions: 0,
                },
                HashSet::new(),
            )
        });
        share.tokens.add(&t.tokens);
        if t.sub_agent {
            share.sub_agents.add(&t.tokens);
        }
        seen.insert((agent, session));
    }
    let mut projects: Vec<UsageShare> = (shares.into_values())
        .map(|(mut s, seen)| {
            s.sessions = seen.len() as u32;
            s
        })
        .collect();
    projects.sort_by_key(|s| std::cmp::Reverse(s.tokens.total));

    let ids = match r.project {
        Some(id) => vec![id],
        None => tx
            .projects()
            .map_err(stored)?
            .into_iter()
            .map(|p| p.id)
            .chain(projects.iter().filter_map(|s| s.project))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
    };
    let mut project = None;
    let mut areas = BTreeMap::new();
    instrument.page_writes = writes
        .iter()
        .filter(|(_, _, w)| w.page && in_period(w.when))
        .count() as u32;
    for id in ids {
        let details = project_view(
            &tx,
            id,
            facts(&id),
            &r,
            &wholes,
            &of_row,
            &writes,
            &joined,
            &workers,
            &mut areas,
            #[cfg(feature = "fixtures")]
            &stats.fixture.commits,
        )?;
        instrument.lines_incomplete |= details.lines_known == Known::Unknown;
        if r.project == Some(id) {
            project = Some(details);
        }
    }
    if r.project.is_none() {
        for (agent, session, _, t) in r.turns {
            if in_period(t.time.get())
                && r.sessions
                    .get(&(agent.clone(), session.clone()))
                    .is_none_or(|s| s.project.is_none())
            {
                let area = areas.entry(None).or_default();
                *area.by_agent.entry(agent.clone()).or_default() += t.tokens.total as f64;
            }
        }
    }
    instrument.areas = areas.into_values().collect();
    Ok(Found {
        joins,
        waits,
        workers,
        now,
        projects,
        project,
    })
}

#[allow(clippy::too_many_arguments)]
fn project_view(
    tx: &crate::store::Tx,
    p: ProjectId,
    f: &Facts,
    r: &Read,
    wholes: &[Whole],
    of_row: &[usize],
    writes: &[(ProjectId, &Facts, Write)],
    joined: &[Tie],
    workers: &HashSet<TerminalId>,
    areas: &mut BTreeMap<Option<String>, align52_proto::UsageArea>,
    #[cfg(feature = "fixtures")] fixture_commits: &[align52_proto::FixtureCommit],
) -> Result<ProjectUsage, Error> {
    let stored = effects::stored;
    let (from, to) = r.period;
    let in_period = |t: u64| from <= t && t < to;
    let mine = |agent: &str, session: &str| {
        (r.sessions.get(&(agent.to_owned(), session.to_owned())))
            .is_some_and(|s| s.project == Some(p))
    };

    // Writes per turn, and the coverage of the record.
    let mut coverage = WriteCoverage::default();
    let mut turn_writes: HashMap<usize, Vec<Option<String>>> = HashMap::new();
    let mut part_writes: HashMap<Option<String>, u32> = HashMap::new();
    for ((project, _, w), j) in writes.iter().zip(joined) {
        if *project != p || !in_period(w.when) {
            continue;
        }
        coverage.writes += 1;
        let part = f.part(&w.place);
        *part_writes.entry(part.clone()).or_default() += 1;
        match j {
            Some((i, Joined::Session)) => {
                coverage.by_session += 1;
                turn_writes.entry(*i).or_default().push(part);
            }
            Some((i, Joined::Time)) => {
                coverage.by_time += 1;
                turn_writes.entry(*i).or_default().push(part);
            }
            None => {}
        }
    }

    // A turn's tokens, its sub-agents' with it, go to its parts by its writes:
    // each of its rows in the period, as the period's shares count them.
    let mut tokens: HashMap<Option<String>, (f64, f64, HashSet<usize>)> = HashMap::new();
    let mut main_of: HashMap<(&str, &str, &str), Vec<usize>> = HashMap::new();
    for (i, w) in wholes.iter().enumerate().filter(|(_, w)| !w.sub_agent) {
        main_of
            .entry((w.agent.as_str(), w.session.as_str(), w.prompt.as_str()))
            .or_default()
            .push(i);
    }
    let mut spans: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
    for (i, w) in wholes.iter().enumerate().filter(|(_, w)| !w.sub_agent) {
        spans
            .entry((w.agent.as_str(), w.session.as_str()))
            .or_default()
            .push(i);
    }
    for ((_, _, _, row), &i) in r.turns.iter().zip(of_row) {
        let w = &wholes[i];
        let owned = mine(&w.agent, &w.session);
        let wrote_here = turn_writes.contains_key(&i);
        if !in_period(row.time.get()) || !(owned || wrote_here) {
            continue;
        }
        // The turn of its own thread a sub-agent's turn belongs to: by its
        // prompt, or by time.
        let (main, by_time) = if w.sub_agent {
            let by_prompt =
                (main_of.get(&(w.agent.as_str(), w.session.as_str(), w.prompt.as_str())))
                    .and_then(|m| m.first().copied());
            match by_prompt {
                Some(m) => (Some(m), false),
                None => {
                    let around = (spans.get(&(w.agent.as_str(), w.session.as_str())))
                        .into_iter()
                        .flatten()
                        .copied()
                        .filter(|m| wholes[*m].time <= w.time && w.time <= wholes[*m].end + GRACE)
                        .max_by_key(|m| wholes[*m].time);
                    (around, around.is_some())
                }
            }
        } else {
            (Some(i), false)
        };
        // A sub-agent's turn that wrote itself goes by its own writes.
        let main = if turn_writes.contains_key(&i) {
            Some(i)
        } else {
            main
        };
        let by_time = by_time && main != Some(i);
        let parts = main.and_then(|m| turn_writes.get(&m));
        let total = row.tokens.total as f64;
        let mut allocate = |part: &Option<String>, amount: f64| {
            // Match the session ownership used for headline and chart totals. A linked
            // write in a second project must not count the same tokens twice on the device.
            if !owned {
                return;
            }
            let area = areas.entry(part.clone()).or_default();
            area.name.clone_from(part);
            *area.by_agent.entry(w.agent.clone()).or_default() += amount;
        };
        match parts {
            Some(parts) if !parts.is_empty() => {
                let many = parts.iter().collect::<HashSet<_>>().len() > 1;
                for part in parts {
                    let share = total / parts.len() as f64;
                    allocate(part, share);
                    let e = tokens.entry(part.clone()).or_default();
                    e.0 += share;
                    if many || by_time {
                        e.1 += share;
                    }
                    if let Some(m) = main {
                        e.2.insert(m);
                    }
                }
            }
            _ => {
                allocate(&None, total);
                tokens.entry(None).or_default().0 += total;
            }
        }
    }
    let mut parts = vec![];
    let mut listed = HashSet::new();
    let row = |part: Option<String>, name: Option<String>| {
        let (t, e, turns) = tokens.get(&part).cloned().unwrap_or_default();
        UsagePart {
            writes: part_writes.get(&part).copied().unwrap_or(0),
            part,
            name,
            tokens: t.round() as u64,
            estimated: e.round() as u64,
            turns: turns.len() as u32,
        }
    };
    for (key, name) in &f.parts {
        listed.insert(Some(key.clone()));
        parts.push(row(Some(key.clone()), Some(name.clone())));
    }

    // Lines from the commits, by part and, where certain, by session.
    let mut lines: BTreeMap<LineKey, UsageLines> = BTreeMap::new();
    let mut counted: HashMap<LineKey, HashSet<usize>> = HashMap::new();
    #[allow(unused_mut)]
    let mut commits = tx.usage_commits(p, from, to).map_err(stored)?;
    #[cfg(feature = "fixtures")]
    commits.extend(
        (fixture_commits.iter())
            .filter(|c| c.project == p && in_period(c.time.get()))
            .map(|c| Commit {
                time: c.time.get(),
                agent: c.agent.clone(),
                files: (c.files.iter())
                    .map(|x| Changed {
                        path: x.path.clone(),
                        added: x.added,
                        removed: x.removed,
                        part: x.part.clone(),
                    })
                    .collect(),
            }),
    );
    for (n, c) in commits.iter().enumerate() {
        let session = c.agent.as_deref().and_then(|agent| {
            let found: HashSet<&str> = (spans.iter())
                .filter(|((a, s), _)| *a == agent && mine(a, s))
                .filter(|(_, turns)| {
                    turns.iter().any(|m| {
                        let t = &wholes[*m];
                        t.time <= c.time && c.time <= t.end + GRACE
                    })
                })
                .map(|((_, s), _)| *s)
                .collect();
            (found.len() == 1).then(|| found.into_iter().next().unwrap_or_default().to_owned())
        });
        let mut commit_areas = HashSet::new();
        for x in &c.files {
            let (Some(added), Some(removed)) = (x.added, x.removed) else {
                continue;
            };
            let part = (x.part.clone()).or_else(|| f.owners.get(&x.path).and_then(|at| f.part(at)));
            let area = areas.entry(part.clone()).or_default();
            area.name.clone_from(&part);
            area.added += added;
            area.removed += removed;
            if commit_areas.insert(part.clone()) {
                area.commits += 1;
            }
            let agent = session.as_ref().and(c.agent.clone());
            let key = (part.clone(), agent.clone(), session.clone());
            let l = lines.entry(key.clone()).or_insert_with(|| UsageLines {
                part,
                from: LinesFrom::Commits,

                joined: session.as_ref().map(|_| Joined::Time),
                agent,
                session: session.clone(),
                added: 0,
                removed: 0,
                files: 0,
                commits: 0,
            });
            l.added += added;
            l.removed += removed;
            l.files += 1;
            counted.entry(key).or_default().insert(n);
        }
    }
    let lines: Vec<UsageLines> = (lines.into_iter())
        .map(|(key, mut l)| {
            l.commits = counted.get(&key).map_or(0, |c| c.len() as u32);
            l
        })
        .collect();

    // Areas no longer in the index that turns or lines name, then no part.
    let gone: BTreeSet<String> = (tokens.keys().cloned())
        .chain(part_writes.keys().cloned())
        .chain(lines.iter().map(|l| l.part.clone()))
        .flatten()
        .filter(|k| !listed.contains(&Some(k.clone())))
        .collect();
    for key in gone {
        parts.push(row(Some(key.clone()), f.names.get(&key).cloned()));
    }
    parts.push(row(None, None));

    // Where each session's tokens went: its own thread and each sub-agent.
    let mut spent: Spent = BTreeMap::new();
    for ((_, _, _, row), &i) in r.turns.iter().zip(of_row) {
        let w = &wholes[i];
        if r.project.is_none() {
            break;
        }
        if !in_period(row.time.get()) || !mine(&w.agent, &w.session) {
            continue;
        }
        let s = &r.sessions[&(w.agent.clone(), w.session.clone())];
        let (e, subs) = spent
            .entry((w.agent.as_str(), w.session.as_str()))
            .or_insert_with(|| {
                (
                    UsageSpent {
                        agent: w.agent.clone(),
                        session: w.session.clone(),
                        terminal: s.terminal,
                        worker: s.worker || s.terminal.is_some_and(|t| workers.contains(&t)),
                        first: row.time,
                        last: row.end,
                        tokens: Tokens::default(),
                        main: Tokens::default(),
                        sub_agents: vec![],
                        more_sub_agents: 0,
                    },
                    HashMap::new(),
                )
            });
        e.tokens.add(&row.tokens);
        e.first = e.first.min(row.time);
        e.last = e.last.max(row.end);
        if w.sub_agent {
            let id = w.tag.as_ref().unwrap_or(&w.prompt);
            let sub = subs.entry(id.clone()).or_insert_with(|| SubAgentSpent {
                id: id.clone(),
                name: None,
                models: vec![],
                tokens: 0,
            });
            sub.tokens += row.tokens.total;
            if let Some(model) = &row.model
                && !sub.models.contains(model)
            {
                sub.models.push(model.clone());
            }
        } else {
            e.main.add(&row.tokens);
        }
    }
    let files = tx.usage_follows().map_err(stored)?;
    for file in files.values() {
        let Some(session) = &file.session else {
            continue;
        };
        let Some((_, subs)) = spent.get_mut(&(file.agent.as_str(), session.as_str())) else {
            continue;
        };
        // A task from the parent takes precedence regardless of which file was read first.
        if let Some(sub) = file.tag.as_ref().and_then(|id| subs.get_mut(id))
            && sub.name.is_none()
        {
            sub.name.clone_from(&file.label);
        }
        for (id, task) in &file.assignments {
            if let Some(sub) = subs.get_mut(id) {
                sub.name = Some(task.clone());
            }
        }
    }
    let mut sessions: Vec<UsageSpent> = (spent.into_values())
        .map(|(mut s, subs)| {
            let mut subs: Vec<_> = subs.into_values().collect();
            subs.sort_by(|a, b| b.tokens.cmp(&a.tokens).then(a.id.cmp(&b.id)));
            s.sub_agents = subs;
            s
        })
        .collect();
    sessions.sort_by(|a, b| {
        b.tokens
            .total
            .cmp(&a.tokens.total)
            .then(a.first.cmp(&b.first))
    });
    let more_sessions = sessions.len().saturating_sub(SPENT) as u32;
    sessions.truncate(SPENT);

    let lines_read = tx.usage_commits_read(p).map_err(stored)?;
    let (lines_known, lines_note) = match &f.no_lines {
        Some(why) => (Known::Unknown, Some(why.clone())),
        None if lines_read.is_none() && f.read == 0 => (
            Known::Unknown,
            Some("Git's numbers are being read.".to_owned()),
        ),
        None => (Known::Measured, None),
    };
    Ok(ProjectUsage {
        project: p,
        parts,
        writes: coverage,
        lines,
        lines_known,
        lines_note,
        lines_read,

        sessions,
        more_sessions,
        registry: !f.owners.is_empty(),
    })
}

/// `fixture.usage`.
#[cfg(feature = "fixtures")]
pub(crate) fn fixture(cx: &mut Cx, args: align52_proto::FixtureUsage) -> Result<(), Error> {
    use align52_proto::FixtureUsage;
    let core = &mut *cx.core;
    effects::write(core, |tx| {
        let stored = effects::stored;
        for s in &args.sessions {
            for (i, t) in s.turns.iter().enumerate() {
                let base = match t.sub_agent {
                    true => format!("fixture-sub{i}:none"),
                    false => format!("fixture-{i}"),
                };
                let key = format!(
                    "{base}|{}@{}",
                    t.model.as_deref().unwrap_or_default(),
                    t.time.get() / read::PART
                );
                (tx.usage_add_turn(&s.agent, &s.session, &key, t)).map_err(stored)?;
            }
            let stored_row = UsageSession {
                turns: vec![],
                waits: vec![],
                more_turns: 0,
                ..s.clone()
            };
            tx.usage_put_session(&stored_row).map_err(stored)?;
        }
        for l in &args.limits {
            tx.usage_put_limits(l).map_err(stored)?;
            // An account given as signed in now is the one its agent's
            // folder was last answered to be signed in as.
            if let Some(account) = l.account.as_ref().filter(|_| l.current) {
                tx.usage_put_account(&l.agent, &super::folder_key(&l.agent), account)
                    .map_err(stored)?;
            }
            for w in &l.windows {
                if let LimitState::Used { percent, resets } = w.state {
                    tx.usage_record_limit_reading(
                        &l.agent,
                        l.account.as_ref().map_or("", |a| a.key.as_str()),
                        w.kind,
                        &w.name,
                        w.read.get(),
                        percent,
                        resets.map(Time::get),
                    )
                    .map_err(stored)?;
                }
            }
        }
        for (i, w) in args.waits.iter().enumerate() {
            let wait = Wait {
                question: Some(format!("fixture-{i}")),
                session: None,
                agent: w.agent.clone(),
                agent_session: Some(w.session.clone()),
                project: None,
                source: w.source,
                start: w.start,
                end: w.end,
            };
            tx.usage_wait_began(&format!("fixture-{i}"), &wait)
                .map_err(stored)?;
        }
        Ok(())
    })?;
    let FixtureUsage {
        writes,
        commits,
        now,
        ..
    } = args;
    let f = &mut core.usage.stats.fixture;
    f.writes.extend(writes);
    f.commits.extend(commits);
    f.now.extend(now);
    changed(core);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_log_reads_as_commits_with_their_files_and_one_agent() {
        let out = b"\x1eaaa\x1f1796196519\x1fClaude Opus 5.5 <noreply@anthropic.com>\0\n92\t0\tdocs/a.md\0\x1ebbb\x1f1796196400\x1f\0\n3\t3\tsite/x\0-\t-\timg.webp\0\x30\t2\t\0old/b.rs\0new/b.rs\0\x1eccc\x1f1796196300\x1fCodex <c@openai.com>\x1dClaude <n@anthropic.com>\0\n";
        let got = commits(out);
        assert_eq!(got.len(), 3);
        assert_eq!(got[0].0, "aaa");
        assert_eq!(got[0].1.time, 1_796_196_519_000);
        assert_eq!(got[0].1.agent.as_deref(), Some("claude"));
        let files: Vec<_> = (got[1].1.files.iter())
            .map(|f| (f.path.as_str(), f.added, f.removed))
            .collect();
        assert_eq!(
            files,
            [
                ("site/x", Some(3), Some(3)),
                ("img.webp", None, None),
                ("new/b.rs", Some(0), Some(2)),
            ]
        );
        assert_eq!(got[1].1.agent, None);
        // Two agents named: none is certain.
        assert_eq!(got[2].1.agent, None);
        assert!(got[2].1.files.is_empty());
    }

    #[test]
    fn a_write_joins_the_turn_of_its_session_and_an_unnamed_one_only_when_one_session_ran() {
        let turn = |time: u64, end: u64, sub: bool| UsageTurn {
            time: Time::new(time).unwrap(),
            end: Time::new(end).unwrap(),
            model: Some("m".into()),
            sub_agent: sub,
            tokens: Tokens {
                total: 100,
                ..Tokens::default()
            },
            writes: vec![],
        };
        let row = |s: &str, key: &str, t| ("claude".to_owned(), s.to_owned(), key.to_owned(), t);
        let turns = vec![
            row("a", "p1|m@1", turn(1_000, 5_000, false)),
            row("a", "agent-x:p1|m@1", turn(2_000, 3_000, true)),
            row("b", "q1|m@1", turn(4_000, 9_000, false)),
            // A sub-agent left working after its parent's turn ended.
            row("a", "agent-y:p2|m@1", turn(100_000, 120_000, true)),
        ];
        let (w, _) = wholes(&turns);
        assert_eq!(
            (w[1].tag.as_deref(), w[1].prompt.as_str()),
            (Some("agent-x"), "p1")
        );
        let p = ProjectId::mint();
        let session = |id: &str| UsageSession {
            agent: "claude".into(),
            session: id.into(),
            terminal: None,
            folder: None,
            project: Some(p),
            models: vec![],
            first: Time::ZERO,
            last: Time::ZERO,
            tokens: Tokens::default(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: Time::ZERO,
            turns: vec![],
            more_turns: 0,
            waits: vec![],
            worker: false,
        };
        let sessions: HashMap<_, _> = ["a", "b"]
            .map(|s| (("claude".to_owned(), s.to_owned()), session(s)))
            .into_iter()
            .collect();
        let facts = Facts::default();
        let write = |when: u64, own: Option<&str>| Write {
            page: true,
            when,
            who: "claude".into(),
            session: None,
            terminal: None,
            agent_session: own.map(str::to_owned),
            place: "part/core".into(),
        };
        let writes = vec![
            (p, &facts, write(2_500, None)),
            (p, &facts, write(4_500, None)),
            (p, &facts, write(4_500, Some("a"))),
            (p, &facts, write(9_500, Some("b"))),
            (p, &facts, write(60_000, None)),
            (p, &facts, write(110_000, None)),
        ];
        let dir = std::env::temp_dir().join(format!("tt-join-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (mut store, _) = crate::store::Store::open(&dir.join("t.db"), Time::ZERO).unwrap();
        let tx = store.begin().unwrap();
        let joined = join(&tx, &w, &sessions, &writes).unwrap();
        let said: Vec<_> = (joined.iter())
            .map(|j| j.map(|(i, by)| (w[i].session.as_str(), by)))
            .collect();
        assert_eq!(
            said,
            [
                // Only session a was in a turn.
                Some(("a", Joined::Time)),
                // Both were: not certain.
                None,
                Some(("a", Joined::Session)),
                // Within the grace after its last record.
                Some(("b", Joined::Session)),
                None,
                Some(("a", Joined::Time)),
            ]
        );
        assert!(w[joined[5].unwrap().0].sub_agent);
        // Its own thread's turn comes before a sub-agent's under way with it.
        assert!(!w[joined[0].unwrap().0].sub_agent);
        drop(tx);
        drop(store);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn live_spans_clips_to_today_merges_overlaps_and_keeps_open_turn_unclosed() {
        let day0 = 10_000_000u64;
        let day1 = day0 + DAY;
        let t = |ms: u64| Time::new(ms).unwrap();
        let make = |key: &str, start: u64, end: u64| {
            (
                key.to_owned(),
                UsageTurn {
                    time: t(start),
                    end: t(end),
                    model: None,
                    sub_agent: false,
                    tokens: Tokens::default(),
                    writes: vec![],
                },
            )
        };
        let turns = vec![
            // Yesterday only: excluded.
            make("old|m@0", day0 - 50_000, day0 - 10_000),
            // Spans midnight into today: clipped to day0.
            make("cross|m@1", day0 - 5_000, day0 + 3_000),
            // Two 15-min parts of one turn + overlapping sub-agent turn: merged into one span.
            make("p1|m@2", day0 + 20_000, day0 + 30_000),
            make("p1|m@3", day0 + 31_000, day0 + 40_000),
            make("sub:p1|m@2", day0 + 25_000, day0 + 35_000),
        ];
        let closed = live_spans(&turns, (day0, day1), None);
        assert_eq!(
            closed,
            vec![
                UsageSpan {
                    start: t(day0),
                    end: Some(t(day0 + 3_000)),
                },
                UsageSpan {
                    start: t(day0 + 20_000),
                    end: Some(t(day0 + 40_000)),
                },
            ]
        );
        // Open turn starting after the last finished turn appends an unclosed span.
        let open = live_spans(&turns, (day0, day1), Some(day0 + 60_000));
        assert_eq!(open.len(), 3);
        assert_eq!(
            open[2],
            UsageSpan {
                start: t(day0 + 60_000),
                end: None,
            }
        );
        // Open turn overlapping an already-recorded in-progress turn uncloses it cleanly.
        let in_progress = live_spans(&turns, (day0, day1), Some(day0 + 18_000));
        assert_eq!(
            in_progress,
            vec![
                UsageSpan {
                    start: t(day0),
                    end: Some(t(day0 + 3_000)),
                },
                UsageSpan {
                    start: t(day0 + 18_000),
                    end: None,
                },
            ]
        );
    }
}
