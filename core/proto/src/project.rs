//! Workspace settings, page journal and usage records.
use crate::*;
use serde::{Deserialize, Serialize};

/// “Package 28. Record”. A stable place and its name at the time of the action.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target: Option<String>,
    /// “Record”. Inverse data for an atomic write, absent on legacy or informational rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub blocks: Option<Vec<RecordedBlock>>,
    pub id: String,
    pub when: Time,
    pub who: String,
    pub tool: String,
    pub action: String,
    pub thing: String,
    pub place: String,
    pub decision: bool,
    pub replaces: Option<String>,
    /// “Same page”: the session that wrote from a Align52 terminal, and that terminal. Absent for the person,
    /// the helper, an outside agent and lines written before this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub session: Option<SessionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub terminal: Option<TerminalId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ReadRecord {
    pub project_id: Option<ProjectId>,
    pub before: Option<String>,
    #[serde(default)]
    pub decisions: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RecordPage {
    pub lines: Vec<ProjectRecord>,
    pub next: Option<String>,
}

/// What an answering hook observed. The caller's token identifies the run and project.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum PageHook {
    PageBegin,
    PageShellBegin {
        call: String,
    },
    PageShellEnd {
        call: String,
    },
    PageWrites {
        paths: Vec<String>,
        cwd: Option<String>,
    },
    PageEnd {
        quiet: bool,
    },
    Start,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PageHookAnswer {
    pub context: Option<String>,
}

/// “Settings › Agents”. A run can report its own usage figures.
/// “Vision and Build”. An identified token reading from a single worker session.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RunUsage {
    pub reading: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub tokens: u64,
}

/// “Home”: a missing agent reports no usage. A missing limit is unknown.
/// The unit and the reporting period belong to the agent's own plan.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlanUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub run: Option<RunUsage>,
    pub agent: String,
    pub plan: String,
    pub unit: String,
    pub used: f64,
    pub limit: Option<f64>,
    pub resets: Option<Time>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum BoardLevel {
    Off,
    #[default]
    Mention,
    Remind,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub dev_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub preview_address: Option<String>,
    pub agents_md: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub board_level: Option<BoardLevel>,
}

impl ProjectSettings {
    pub fn level(&self) -> BoardLevel {
        self.board_level.unwrap_or(if self.agents_md {
            BoardLevel::Mention
        } else {
            BoardLevel::Off
        })
    }
}

/// No `set` reads the values. A write returns the values the core kept.

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ProjectOptions {
    pub project_id: ProjectId,
    pub set: Option<ProjectSettings>,
}

/// Each folder keeps its own launch and preview choices.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FolderSettings {
    pub isolate: Isolate,
    pub dev_command: Option<String>,
    pub preview_address: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FolderOptions {
    pub project_id: ProjectId,
    pub set: Option<FolderSettings>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FolderInfo {
    pub settings: FolderSettings,
    pub branch: Option<String>,
    /// Unknown when there is no local upstream reference. Never fetch to fill these.
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SharedSettings {
    pub board_level: BoardLevel,
    pub sandbox_network: SandboxNetwork,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct SharedOptions {
    pub project_id: ProjectId,
    pub set: Option<SharedSettings>,
}

/// Host-only request on a machine's authenticated link. With neither action, probe
/// the machine without creating a checkout or starting a container.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlaceSandbox {
    pub start: Option<StartPlaceSandbox>,
    pub manage: Option<ManagePlaceSandbox>,
}
/// The parent service owns every resource. The child service only runs work.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ManagePlaceSandbox {
    #[cfg_attr(test, ts(type = "string"))]
    pub id: Uuid,
    pub project_id: ProjectId,
    pub action: PlaceSandboxAction,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlaceSandboxAction {
    Read,
    Title { title: String },
    End { title: Option<String> },
    CancelSignIn,
    Diff { path: Option<String>, offset: u32 },
    Settle { keep: bool },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StartPlaceSandbox {
    #[cfg_attr(test, ts(type = "string"))]
    pub id: Uuid,
    pub agent: Option<String>,
    pub project_id: ProjectId,
    pub source: Option<ProjectId>,
    pub image: String,
    pub network: SandboxNetwork,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlaceRuntime {
    pub runtime: Option<String>,
    /// Whether that runtime answers: one that is installed may be stopped. Absent from an older
    /// machine, and where nothing was asked of it.
    pub running: Option<bool>,
    /// The version of a Git that is too old to review a sandbox made with it, empty on a machine
    /// without Git: no sandbox starts there. Absent where Git will do, from an older machine, and
    /// where nothing was asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub git: Option<String>,
    pub container: Option<String>,
    /// The same summary or review the host supplies for a local sandbox.
    #[cfg_attr(test, ts(type = "unknown"))]
    pub result: serde_json::Value,
}
