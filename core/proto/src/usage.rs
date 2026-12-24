//! “Usage”: the tokens the agents on this machine recorded, and the limits
//! their providers last reported (`docs/build/usage-service.md`).
//!
//! Every document here reads with the fields it does not know ignored, and
//! a counter or a window an agent does not report is absent, never zero.

use crate::ids::{ProjectId, SessionId, TerminalId, Time};
use serde::{Deserialize, Serialize};

/// How a figure is known.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Known {
    /// Read from what the agent itself recorded.
    Measured,
    /// The agent's own estimate, or a figure derived from others.
    Estimated,
    /// Not recorded anywhere the service reads.
    Unknown,
}

/// Token counters. A counter the agent does not record is absent.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Tokens {
    /// Input not read from a cache.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub input: Option<u64>,
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub output: Option<u64>,
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub cache_read: Option<u64>,
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub cache_write: Option<u64>,
    /// The part of `output` the agent counts as reasoning.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub reasoning: Option<u64>,
    /// Every token the agent counted: input, output and both caches, as
    /// the agent itself totals them where it does.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number"))]
    pub total: u64,
}

impl Tokens {
    /// Adds `other` counter by counter; a counter known on either side is known.
    pub fn add(&mut self, other: &Tokens) {
        fn sum(a: &mut Option<u64>, b: Option<u64>) {
            *a = match (*a, b) {
                (Some(x), Some(y)) => Some(x.saturating_add(y)),
                (x, y) => x.or(y),
            };
        }
        sum(&mut self.input, other.input);
        sum(&mut self.output, other.output);
        sum(&mut self.cache_read, other.cache_read);
        sum(&mut self.cache_write, other.cache_write);
        sum(&mut self.reasoning, other.reasoning);
        self.total = self.total.saturating_add(other.total);
    }

    pub fn is_empty(&self) -> bool {
        self.total == 0
    }
}

/// One turn of a session, or one part of it on one model: for Copilot,
/// which records its counts only when a run of it ends, one run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageTurn {
    /// When its first counted record was written.
    pub time: Time,
    /// When its last counted record was written.
    pub end: Time,
    pub model: Option<String>,
    /// A sub-agent's turn, counted in its parent session.
    #[serde(default)]
    pub sub_agent: bool,
    pub tokens: Tokens,
    /// Its writes to its project's plan, oldest first: each record line of
    /// the writer's agent made while this turn was under way. A sub-agent's
    /// turn takes those made while its own session's thread was in no turn.
    /// Empty in a stored row.
    #[serde(default)]
    pub writes: Vec<TurnWrite>,
}

/// How a write to the plan was tied to the turn that made it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Joined {
    /// The record line names the session or its terminal, and the write fell
    /// in this turn of it.
    Session,
    /// The record line names neither; this turn was the only one of the
    /// writer's agent in the project under way at that time.
    Time,
}

/// One write to the plan in a turn.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TurnWrite {
    pub time: Time,
    /// The part of the entry written (`part/<name>`); absent for an entry of
    /// the whole project and for one no longer in the plan.
    pub part: Option<String>,
    pub joined: Joined,
}

/// What made an agent wait on the person.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum WaitSource {
    /// It asked a question.
    Question,
    /// It needed a permission.
    Permission,
}

/// One wait of a session on the person: from when its question or its
/// permission opened until it was answered or withdrawn.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageWait {
    pub start: Time,
    /// Absent while it still waits.
    pub end: Option<Time>,
    pub source: WaitSource,
}

/// One session's usage as a core keeps it, with every turn under its own key: only numbers, ids, model names and
/// times, never what was said. A sandbox's core gives them up (`usage.export`) before its container goes, and this
/// computer's core keeps them under the sandbox's real project (`usage.keep`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageKept {
    pub session: UsageSession,
    pub turns: Vec<UsageKeptTurn>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageKeptTurn {
    pub turn: String,
    pub usage: UsageTurn,
}

/// Every session a core has usage of (`usage.export`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageExport {
    pub sessions: Vec<UsageKept>,
}

/// A sandbox's usage, kept by this computer's core under the sandbox's real project once its container goes
/// (`usage.keep`). `source` names the sandbox: keeping it again replaces what was kept, so nothing counts twice.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct KeepUsage {
    pub project: ProjectId,
    pub source: String,
    pub sessions: Vec<UsageKept>,
}

/// One session of an agent on this machine, with its sub-agents.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageSession {
    pub agent: String,
    /// The agent's own id of the session.
    pub session: String,
    /// The terminal of Align52's that ran it, when one did.
    #[serde(default)]
    pub terminal: Option<TerminalId>,
    /// The folder it worked in, when the agent records one.
    #[serde(default)]
    pub folder: Option<String>,
    /// The project of Align52's that holds `folder`.
    #[serde(default)]
    pub project: Option<ProjectId>,
    #[serde(default)]
    pub models: Vec<String>,
    pub first: Time,
    pub last: Time,
    pub tokens: Tokens,
    /// The part of `tokens` its sub-agents used.
    #[serde(default)]
    pub sub_agents: Tokens,
    /// What the agent itself estimated the session cost, in US dollars:
    /// its own estimate, never a bill. Absent where the agent records none.
    #[serde(default)]
    pub agent_cost_usd: Option<f64>,
    /// API value at list prices in US dollars; absent where any counted model
    /// has no price.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub value_usd: Option<f64>,
    pub known: Known,
    /// Why its figures can be short.
    #[serde(default)]
    pub note: Option<String>,
    /// Its records that should have named their counts and did not; they
    /// are not in these figures.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number"))]
    pub unread: u64,
    /// When the service last read its files.
    pub read: Time,
    /// Its turns on the day asked for, newest last; empty in a stored row.
    #[serde(default)]
    pub turns: Vec<UsageTurn>,
    /// Turns on that day left out of `turns` to keep the answer small.
    #[serde(default)]
    pub more_turns: u32,
    /// Its waits on the person that overlap the day asked for, oldest first;
    /// empty in a stored row.
    #[serde(default)]
    pub waits: Vec<UsageWait>,
    /// It ran as a worker in a pane of Align52's. The service sets it from its
    /// own terminals; only a fixture session's given value stands.
    #[serde(default)]
    pub worker: bool,
}

/// The tokens of one agent, model and project on one day.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageDay {
    /// `YYYY-MM-DD` in the zone asked for, by when each turn began.
    pub day: String,
    pub agent: String,
    pub model: Option<String>,
    pub project: Option<ProjectId>,
    pub tokens: Tokens,
    /// The part of `tokens` sub-agents used.
    pub sub_agents: Tokens,
    pub known: Known,
    /// API value at list prices in US dollars; absent where the model has no
    /// price.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub value_usd: Option<f64>,
}

/// The window a limit counts over.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LimitKind {
    FiveHour,
    Weekly,
    /// A window of one model or group of models.
    Model,
    /// Money the account may spend beyond its plan.
    Spend,
    /// Another window; its name says which.
    Other,
}

/// What the provider said of one window.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LimitState {
    /// The share of the window used, 0 to 100, and when it starts again.
    Used { percent: f64, resets: Option<Time> },
    /// The provider reported that the account has no such window.
    Absent,
    /// The service could not read it.
    Unknown { why: String },
}

/// Where a limit was read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LimitSource {
    /// Claude Code's `get_usage` control request.
    GetUsage,
    /// Claude Code's status line input.
    StatusLine,
    /// A Codex session file, as its server last told it.
    Rollout,
    /// Antigravity's status, as its title script is told it.
    StatusPayload,
}

/// One window of an agent's limits, as last read.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageLimit {
    pub kind: LimitKind,
    /// The provider's own name of the window: a limit id, a model, a bucket.
    pub name: String,
    pub state: LimitState,
    /// When the provider said it.
    pub read: Time,
    pub source: LimitSource,
    /// Percentage points of the window's used share that this device's own use
    /// does not explain; absent until two readings exist in the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub elsewhere: Option<f64>,
}

/// An agent's limits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentLimits {
    pub agent: String,
    /// The plan of the account, as the agent names it.
    #[serde(default)]
    pub plan: Option<String>,
    /// Whether the account has a subscription's limits at all; absent
    /// while not known.
    #[serde(default)]
    pub limited: Option<bool>,
    #[serde(default)]
    pub windows: Vec<UsageLimit>,
    /// A reading is under way.
    #[serde(default)]
    pub reading: bool,
    /// Claude Code's own reading of the week, as the provider's figures and
    /// words; absent where the provider gave none.
    #[serde(default)]
    pub provider: Option<ProviderReading>,
    /// Whose limits these are, where the agent says who is signed in; absent while not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub account: Option<UsageAccount>,
    /// The account this machine's agent is signed in to now. Only meaningful with `account`.
    #[serde(default)]
    pub current: bool,
}

/// An account of an agent's, as the agent names who is signed in. The
/// limits list holds one entry per account of an agent; an entry without
/// one is the only one of its agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageAccount {
    /// Opaque and stable: the same on every machine for the same account;
    /// never a secret and never made from one.
    pub key: String,
    /// What a person knows the account by: for Claude Code its email.
    pub name: String,
}

/// What `get_usage` says of the week beyond its windows, read by field name;
/// every figure and word here is the provider's.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderReading {
    /// When the provider said it.
    pub read: Time,
    /// When the weekly window the shares count in began.
    #[serde(default)]
    pub window_started: Option<Time>,
    /// `seven_day_breakdown.rows`: the share of the weekly window's use per
    /// surface (Claude Code, chats, Cowork, other).
    #[serde(default)]
    pub surfaces: Vec<ProviderShare>,
    /// `weekly_scoped_shares`: how much of the weekly allowance a model's
    /// own window may take and has taken.
    #[serde(default)]
    pub models: Vec<ProviderModelShare>,
    /// `behaviors.day`: today.
    #[serde(default)]
    pub day: Option<ProviderHabits>,
    /// `behaviors.week`: the last seven days.
    #[serde(default)]
    pub week: Option<ProviderHabits>,
}

/// One surface's part of the weekly window.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderShare {
    /// The provider's key: `claude_code`, `chat`, `cowork`, `other`.
    pub key: String,
    /// The provider's own name of it.
    pub name: Option<String>,
    /// Its share of the window's use, 0 to 100.
    pub percent: Option<f64>,
    /// Its use as a share of the weekly limit, 0 to 100.
    pub percent_of_limit: Option<f64>,
}

/// One model's own window measured against the weekly allowance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderModelShare {
    /// The model or group the window is scoped to, by the provider's name.
    pub name: String,
    /// What it has taken of the weekly allowance, 0 to 100.
    pub used_percent_of_weekly: Option<f64>,
    /// What it may take of the weekly allowance, 0 to 100.
    pub allowance_percent_of_weekly: Option<f64>,
}

/// The provider's reading of one period's use.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderHabits {
    #[cfg_attr(test, ts(type = "number | null"))]
    pub requests: Option<u64>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub sessions: Option<u64>,
    /// Which habits drive the use (`subagent_heavy`, `long_context`,
    /// `cron` for sessions active over many hours), by the provider's keys.
    #[serde(default)]
    pub habits: Vec<ProviderHabit>,
    /// The provider's advice, each with its own short title.
    #[serde(default)]
    pub advice: Vec<ProviderAdvice>,
    /// Which kinds of sub-agent, skill, plugin and tool server took what share.
    #[serde(default)]
    pub agents: Vec<ProviderNamed>,
    #[serde(default)]
    pub skills: Vec<ProviderNamed>,
    #[serde(default)]
    pub plugins: Vec<ProviderNamed>,
    #[serde(default)]
    pub mcp_servers: Vec<ProviderNamed>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderHabit {
    pub key: String,
    /// The share of the use it drives, 0 to 100.
    pub percent: Option<f64>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub count: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderAdvice {
    pub key: String,
    pub percent: Option<f64>,
    /// The provider's short title.
    pub title: String,
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProviderNamed {
    pub name: String,
    pub percent: Option<f64>,
}

/// How the service knows one agent's figures.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageSource {
    pub agent: String,
    pub tokens: Known,
    /// Its figures come per turn.
    pub turns: bool,
    pub limits: Known,
    /// What a reader of its figures should know.
    pub note: Option<String>,
    /// Whether its figures name its sub-agents' tokens: unknown where it
    /// reports none.
    pub sub_agents: Known,
    /// Its own count can run short of what it used, so a view says it beside
    /// the figure.
    pub short: bool,
}

/// `usage.read`: everything a usage view draws.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadUsage {
    /// The day whose sessions to give, `YYYY-MM-DD` in `zone`; today when absent.
    #[serde(default)]
    pub day: Option<String>,
    /// The caller's offset from UTC in minutes, east positive.
    #[serde(default)]
    pub zone: i32,
    /// Read the limits again now, where an agent allows it.
    #[serde(default)]
    pub refresh: bool,
    /// Narrows `sessions` to this project and adds its view (`project`).
    #[serde(default)]
    pub project: Option<ProjectId>,
    /// The first and last day `days`, `projects`, `project` and (when `day` is
    /// absent) `sessions` count, `YYYY-MM-DD` in `zone`, inclusive, within the
    /// retained months; the seven days ending today when absent.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

/// Days, `YYYY-MM-DD` in the zone asked for, inclusive.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsagePeriod {
    pub from: String,
    pub to: String,
}

/// Where a live session stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum NowState {
    Starting,
    Working,
    /// It waits on the person: a question or a permission is open.
    Waiting,
    /// At its prompt, its turn ended.
    Prompt,
}

/// One working span of a live session today.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageSpan {
    pub start: Time,
    /// Absent for the open turn.
    #[serde(default)]
    pub end: Option<Time>,
}

/// One live session of Align52's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageNow {
    pub session: SessionId,
    pub agent: String,
    /// The agent's own id of the session, once its hooks named it.
    pub agent_session: Option<String>,
    pub project: ProjectId,
    pub terminal: Option<TerminalId>,
    pub state: NowState,
    /// Since when it is in `state`: when its wait began, when the service saw
    /// it start working, or when its last turn ended; absent where the
    /// service did not see the change.
    pub since: Option<Time>,
    /// Its tokens with its sub-agents so far in this session.
    #[serde(default)]
    pub tokens: Tokens,
    /// When that turn ended.
    pub tokens_at: Option<Time>,
    /// Today's working spans of this session from its turns; `end` is absent
    /// for the open turn.
    #[serde(default)]
    pub spans: Vec<UsageSpan>,
    /// It runs as a worker in a pane of Align52's.
    pub worker: bool,
}

/// One project's tokens over the period.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageShare {
    /// Absent for the sessions whose folder is in no project.
    pub project: Option<ProjectId>,
    pub tokens: Tokens,
    /// The part of `tokens` sub-agents used.
    pub sub_agents: Tokens,
    pub sessions: u32,
}

/// One part's tokens and writes over the period. A turn's tokens, its
/// sub-agents' included, go to the parts it wrote to in the share of its
/// writes there; a turn that wrote to no part goes to the row without one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsagePart {
    /// `part/<name>`; absent for the turns that wrote to no part.
    pub part: Option<String>,
    /// Its name in the plan; absent for a part no longer in it.
    pub name: Option<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub tokens: u64,
    /// The part of `tokens` that is estimated: from turns that wrote to more
    /// than one part, or sub-agents tied to a turn by time. The rest is
    /// measured.
    #[cfg_attr(test, ts(type = "number"))]
    pub estimated: u64,
    pub writes: u32,
    pub turns: u32,
}

/// Where counted lines come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum LinesFrom {
    /// Git's own numbers of the commits in the project's folder.
    Commits,
}

/// Lines added and removed, measured, by part and, where certain, by session.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageLines {
    /// The part the files belong to: through the project's code registry
    /// for commits, the package's part for a worktree. Absent for files no
    /// part holds.
    pub part: Option<String>,
    pub from: LinesFrom,
    /// The agent and its own id of the session the lines are attributed to:
    /// for commits, only when a commit names one agent as its co-author and
    /// one session of that agent in the project was in a turn at the commit's
    /// time; for a worktree, its worker's session.
    pub agent: Option<String>,
    pub session: Option<String>,
    pub joined: Option<Joined>,
    #[cfg_attr(test, ts(type = "number"))]
    pub added: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub removed: u64,
    /// Files whose lines were counted; a binary file counts none.
    pub files: u32,
    /// Commits counted; none for a worktree.
    pub commits: u32,
}

/// One sub-agent's tokens in a session.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SubAgentSpent {
    /// The agent's own id of the sub-agent (its file or thread).
    pub id: String,
    /// The recorded task, or the agent's recorded name or kind.
    #[serde(default)]
    pub name: Option<String>,
    /// Models seen in its counted turns during this period.
    #[serde(default)]
    pub models: Vec<String>,
    #[cfg_attr(test, ts(type = "number"))]
    pub tokens: u64,
}

/// Where one session's tokens went over the period: its own thread and
/// each sub-agent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageSpent {
    pub agent: String,
    pub session: String,
    pub terminal: Option<TerminalId>,
    pub worker: bool,
    pub first: Time,
    pub last: Time,
    /// Its tokens in the period, sub-agents included.
    pub tokens: Tokens,
    /// The part of `tokens` its own thread used.
    pub main: Tokens,
    /// Its sub-agents, the largest first.
    pub sub_agents: Vec<SubAgentSpent>,
    /// Earlier services capped the list. This service always sends zero.
    pub more_sub_agents: u32,
}

/// How many of the period's writes of agents to the plan were tied to a turn.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WriteCoverage {
    /// Every line of an agent's in the project's record in the period.
    pub writes: u32,
    pub by_session: u32,
    pub by_time: u32,
}

/// One project's figures over the period.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectUsage {
    pub project: ProjectId,
    /// Every part of the plan in its order, then the parts no longer in it
    /// that turns wrote to, then the turns that wrote to no part.
    pub parts: Vec<UsagePart>,
    pub writes: WriteCoverage,
    /// Lines per part, source and session.
    pub lines: Vec<UsageLines>,
    /// Whether the lines were read: unknown with the reason in
    /// `lines_note` when the folder is no git checkout or git could not be
    /// asked.
    pub lines_known: Known,
    pub lines_note: Option<String>,
    /// When git's numbers were last read.
    pub lines_read: Option<Time>,
    /// The sessions with turns in the period, the largest first.
    pub sessions: Vec<UsageSpent>,
    /// Sessions left out of `sessions` to keep the answer small.
    pub more_sessions: u32,
    /// The project has a code registry that maps at least one file or folder
    /// to an element; false says no file of the project is mapped to a part,
    /// whatever its commits changed.
    pub registry: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub instrument: Option<UsageInstrument>,
    /// When the service last finished reading the agents' folders.
    pub read: Option<Time>,
    /// A reading of the agents' folders is under way.
    pub reading: bool,
    pub sources: Vec<UsageSource>,
    pub limits: Vec<AgentLimits>,
    /// Daily totals, oldest first. Honours `from`..=`to` when given; the
    /// default read includes the last 30 days.
    pub days: Vec<UsageDay>,
    /// The sessions with turns on `day` when given, in `from`..=`to` when a
    /// range is given without `day`, or today otherwise; of the project asked
    /// for only, where one is.
    pub sessions: Vec<UsageSession>,
    /// Session details omitted from a range. Daily totals and shares are complete.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub more_sessions: Option<u32>,
    /// The days `projects` and `project` count.
    pub period: UsagePeriod,
    /// Every live session of Align52's, across projects.
    pub now: Vec<UsageNow>,
    /// Tokens per project over the period, the largest first.
    pub projects: Vec<UsageShare>,
    /// The project asked for.
    pub project: Option<ProjectUsage>,
}

/// Range totals used by the Statistics dashboard. Hours are indexed from local midnight
/// on the first day and supplied only for ranges of up to seven days.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageInstrument {
    #[cfg_attr(test, ts(type = "Record<string, number[]>"))]
    pub hours: std::collections::BTreeMap<String, Vec<u64>>,
    #[cfg_attr(test, ts(type = "number"))]
    pub previous: u64,
    pub earliest_month: String,
    pub areas: Vec<UsageArea>,
    pub page_writes: u32,
    pub lines_incomplete: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UsageArea {
    pub name: Option<String>,
    #[cfg_attr(test, ts(type = "Record<string, number>"))]
    pub by_agent: std::collections::BTreeMap<String, f64>,
    #[cfg_attr(test, ts(type = "number"))]
    pub added: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub removed: u64,
    pub commits: u32,
}

/// `fixture.usage`: figures a page check gives the service instead of an
/// agent's files, git and the plan's record. Only a core built with its test
/// fixtures answers it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureUsage {
    /// Sessions with their turns, stored as a reading would.
    #[serde(default)]
    pub sessions: Vec<UsageSession>,
    #[serde(default)]
    pub limits: Vec<AgentLimits>,
    #[serde(default)]
    pub waits: Vec<FixtureWait>,
    #[serde(default)]
    pub writes: Vec<FixtureWrite>,
    #[serde(default)]
    pub commits: Vec<FixtureCommit>,
    /// Live sessions given as they are.
    #[serde(default)]
    pub now: Vec<UsageNow>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureWait {
    pub agent: String,
    /// The agent's own id of the session.
    pub session: String,
    pub start: Time,
    pub end: Option<Time>,
    pub source: WaitSource,
}

/// A record line of an agent's: when it wrote and where in the plan.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureWrite {
    pub project: ProjectId,
    pub agent: String,
    /// The agent's own id of the session, as a line from a Align52 terminal
    /// names it; absent as from an outside agent.
    pub session: Option<String>,
    pub time: Time,
    /// The entry's key; `part/<name>` is that part.
    pub place: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureCommit {
    pub project: ProjectId,
    pub time: Time,
    /// The agent its co-author line names.
    pub agent: Option<String>,
    pub files: Vec<FixtureFile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureFile {
    pub path: String,
    /// The part, in place of the code registry's.
    pub part: Option<String>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub added: Option<u64>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub removed: Option<u64>,
}

/// `session.turn_usage`: a session's turn ended, or its agent reported
/// limits. The service reads the session's files from where it stopped.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct TurnUsage {
    /// The file the agent keeps the session in, as its hook names it.
    #[serde(default)]
    pub transcript: Option<String>,
    /// The agent's own id of the session, where its file is found by it.
    #[serde(default)]
    pub session: Option<String>,
    /// Limits the hook's payload carried.
    #[serde(default)]
    pub limits: Vec<UsageLimit>,
}
