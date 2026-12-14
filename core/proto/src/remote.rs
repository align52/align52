//! Additive calls for an authenticated target (remote-contract.md).
use crate::{Uuid, mux::KeyUse};
use serde::{Deserialize, Serialize};

pub const GRANT_LIFETIME: std::time::Duration = std::time::Duration::from_secs(90);

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ListFolders {
    pub path: Option<String>,
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FolderPage {
    pub path: String,
    pub entries: Vec<FolderEntry>,
    pub next: Option<String>,
}

/// `remote.remove`: what removing Align52 from this environment takes away and what stays, and with `apply`, the
/// removal itself. `apply` ends the sessions first, and only when they are still `expected_terminal_set`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Remove {
    #[serde(default)]
    pub apply: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_terminal_set: Option<String>,
}

/// What `remote.remove` found or did. `remove` lists what goes (or went, once applied); `keep` the worktrees with
/// work not kept elsewhere, which stay; `left` what stays because Align52 did not make it, it is a link, or removing
/// it failed. `terminals` counts the sessions that end (or ended).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Removal {
    pub applied: bool,
    pub terminals: u32,
    pub terminal_set: Option<String>,
    pub remove: Vec<String>,
    pub keep: Vec<String>,
    pub left: Vec<String>,
    /// What Align52 wrote into the person's projects here, which the removal leaves there, read before its records
    /// of it go.
    #[serde(default)]
    pub projects: Vec<ProjectLeft>,
    /// A record of what Align52 wrote into projects could not be read: what stays there is not all listed.
    #[serde(default)]
    pub projects_unlisted: bool,
}

/// Align52's entries in one project's folder: `guide` (the guide files in `.align52/`), `instructions` (its block in
/// AGENTS.md or CLAUDE.md), `hooks` (page hooks) and `permissions` (board permissions).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectLeft {
    pub folder: String,
    pub kinds: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Bind {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Grant {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub grant: Uuid,
    pub usage: KeyUse,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct KeyStream {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
    pub input: String,
    pub credit: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct OpenFolder {
    pub path: String,
}

/// `remote.page`: a program in a session on an environment asked for a
/// browser. The address goes to the laptop, which alone decides whether it
/// opens (`host/src/targets/pages.rs`). It carries one-time values, so it is
/// never printed: not in a log, and not by `Debug`.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct OpenPage {
    pub address: String,
    /// The program that asked, as the stand-in opener found it. Only shown.
    pub program: Option<String>,
}

impl std::fmt::Debug for OpenPage {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.debug_struct("OpenPage")
            .field("program", &self.program)
            .finish_non_exhaustive()
    }
}

/// The ordinary command and a presence bit suffice on a remote environment.
/// Only an explicitly selected agent in a registered sandbox can receive a prefix.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct LaunchCommand {
    pub agent: String,
    pub command: String,
    pub omitted: bool,
}

impl std::fmt::Debug for LaunchCommand {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.debug_struct("LaunchCommand")
            .field("agent", &self.agent)
            .field("omitted", &self.omitted)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RemoteCapture {
    pub capture: crate::Capture,
    pub commands: Vec<LaunchCommand>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RemoteTerminal {
    pub terminal: crate::OpenTerminal,
    pub commands: Vec<LaunchCommand>,
}
