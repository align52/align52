//! “Settings, About”. A failed restart keeps the installed version available to restart on its own.
use serde::{Deserialize, Serialize};

pub const HOST_UPDATE: &str = "host.update";
pub const HOST_RESTART: &str = "host.restart";

#[derive(Debug, Default, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HostUpdateArgs {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub look: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub now: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub install: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum RestartOperation {
    Restart,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum UpdateFailureOperation {
    Check,
    Download,
    Install,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum HostUpdate {
    /// This build does not update itself.
    Off,
    /// Not looked yet.
    Unknown,
    Looking,
    /// Nothing newer than this version.
    Current {
        version: String,
    },
    Available {
        version: String,
        notes: String,
        /// Short first line of the release notes for the sidebar notice, when it fits on one line.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        headline: Option<String>,
    },
    Downloading {
        version: String,
        percent: Option<u8>,
    },
    /// Downloaded and checked; being put in place (on Windows the installer takes over).
    Installing {
        version: String,
    },
    /// Put in place on disk; waiting for the person to restart (macOS two-step update).
    Installed {
        version: String,
    },
    Restarting {
        version: String,
    },
    RestartFailed {
        operation: RestartOperation,
        version: String,
        /// Short failure label for the one-line sidebar failed row.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        kind: Option<String>,
        why: String,
        details: String,
    },
    Failed {
        operation: UpdateFailureOperation,
        /// Short failure label for the one-line sidebar failed row.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        kind: Option<String>,
        details: String,
        why: String,
        version: Option<String>,
    },
}
