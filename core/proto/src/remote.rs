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
