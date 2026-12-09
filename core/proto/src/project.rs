//! Workspace settings, page journal and usage records.
use crate::*;
use serde::{Deserialize, Serialize};

/// “Package 28. Record”. A stable place and its name at the time of the action.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectRecord {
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

/// “Settings › Models”: the existing sign-in and local-server calls own
/// their connection details. Only the person's choices below are writable.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ModelSettings {
    pub chatgpt: Option<ChatGpt>,
    pub local: Option<OwnModel>,
    pub choices: ModelChoices,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ModelChoices {
    pub agents_model: Option<String>,
    /// Eligible agents are enabled initially. These ids were switched off.
    pub disabled_agents: Vec<String>,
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
pub struct SettingsValues<T> {
    pub set: Option<T>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ProjectOptions {
    pub project_id: ProjectId,
    pub set: Option<ProjectSettings>,
}
