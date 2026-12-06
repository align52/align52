//! Rebuild plan 2, “The contract”. A write receipt names the Record line both
//! sides use to acknowledge or undo exactly what was displayed.
use crate::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WriteReceipt {
    pub rev: Rev,
    pub at: String,
    pub record: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct TakeBackWrite {
    pub project_id: Option<ProjectId>,
    pub record: String,
}

/// The previous Markdown block or pin JSON and its sibling position. A null
/// previous block means insertion. A null digest means the write removed it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RecordedBlock {
    pub at: String,
    pub file: String,
    pub previous: Option<String>,
    pub previous_after: Option<String>,
    pub written_digest: Option<String>,
}

/// The window remembers its last selection on this device. The core checks
/// that the folder is still open before the shell restores it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct StartupProject {
    pub last: Option<ProjectId>,
}
