//! Shared board identity and the closed vocabulary of calls carried by a board link.
use crate::{ProjectId, SessionId, TerminalId, Uuid, call::Name};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

// An unchanged subscription is renewed by the owner before the forwarding
// deadline. Leave time for anchor checks and the reply to travel back.
pub const RENEW_AFTER: std::time::Duration = std::time::Duration::from_secs(90);
pub const FORWARD_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

pub fn service_unavailable() -> crate::Error {
    crate::Error::new(crate::Code::Gone, "Board unavailable.")
}
pub fn transferring() -> crate::Error {
    crate::Error::new(crate::Code::Busy, "The board is changing owners.")
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Member {
    #[cfg_attr(test, ts(type = "string"))]
    pub target: Uuid,
    pub project_id: ProjectId,
    pub checkout: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectBoard {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub owner: Uuid,
    pub epoch: u32,
    pub members: Vec<Member>,
}
impl ProjectBoard {
    pub fn member(&self, target: Uuid) -> Option<&Member> {
        self.members.iter().find(|m| m.target == target)
    }
    /// Only the first folder on the owner machine holds the board.
    pub fn owns(&self, target: Uuid, id: ProjectId) -> bool {
        target == self.owner && self.member(target).is_some_and(|m| m.project_id == id)
    }
    pub fn place(&self, target: Uuid, id: ProjectId) -> Option<&Member> {
        self.members
            .iter()
            .find(|m| m.target == target && m.project_id == id)
    }
    pub fn valid(&self) -> bool {
        let mut places = HashSet::new();
        let mut paths = HashSet::new();
        !self.project.is_nil()
            && self.epoch > 0
            && self.member(self.owner).is_some()
            && self.members.iter().all(|m| {
                places.insert((m.target, m.project_id))
                    && paths.insert((m.target, &m.checkout))
                    && !m.checkout.is_empty()
            })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectBind {
    /// Only the requests explicitly discarded while this runner was away.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(type = "string[]"))]
    pub discard_waiting: Vec<Uuid>,
    pub project_id: ProjectId,
    pub owner_project_id: ProjectId,
    #[cfg_attr(test, ts(type = "string"))]
    pub member_target: Uuid,
    #[serde(flatten)]
    pub board: ProjectBoard,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "snake_case", deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum BoardActor {
    Session {
        session: SessionId,
        terminal: TerminalId,
        agent: String,
    },
    Device,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardForward {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    pub epoch: u32,
    #[cfg_attr(test, ts(type = "string"))]
    pub request: Uuid,
    pub member_project_id: ProjectId,
    pub actor: BoardActor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub approval: Option<Vec<u8>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<AnchorSample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub checkout: Option<String>,
    #[cfg_attr(test, ts(type = "string | null"))]
    pub upload_group: Option<Uuid>,
    pub name: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub args: serde_json::Value,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardApply {
    #[cfg_attr(test, ts(type = "string"))]
    pub origin_target: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub validation: Option<BoardValidation>,
    #[serde(flatten)]
    pub forward: BoardForward,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "unknown"))]
#[serde(transparent)]
pub struct BoardResult {
    pub result: serde_json::Value,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum BoardReceipt {
    Applied {
        #[cfg_attr(test, ts(type = "unknown"))]
        result: serde_json::Value,
    },
    Queued {
        #[cfg_attr(test, ts(type = "string"))]
        request: Uuid,
    },
}

#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum BoardRoute {
    Read,
    Upload,
    Edit,
    Journal,
    Cell,
    Give,
    Hook,
    Settings,
}
impl BoardRoute {
    pub fn for_name(name: Name) -> Option<Self> {
        Some(match name {
            Name::PagesList
            | Name::PagesContent
            | Name::PagesAnchorNotes
            | Name::PagesAnswerRead
            | Name::PagesAnswerSketch => Self::Read,
            Name::PagesRecord | Name::PagesTakeBack => Self::Journal,
            Name::PagesUpload => Self::Upload,
            Name::PagesEdit | Name::PagesAnswer => Self::Edit,
            Name::PagesCell => Self::Cell,
            Name::PagesGive => Self::Give,
            Name::SessionPageHook => Self::Hook,
            Name::SettingsProject => Self::Settings,
            _ => return None,
        })
    }
}
pub fn pending_upload_or_edit(name: &str, args: &serde_json::Value) -> bool {
    name == "pages.upload"
        || name == "pages.edit"
            && matches!(
                args["edit"]["kind"].as_str(),
                Some(
                    "show"
                        | "paper"
                        | "chosen"
                        | "built"
                        | "note"
                        | "save_note"
                        | "still_true"
                        | "order"
                        | "place"
                        | "place_note"
                        | "place_area"
                )
            )
}
impl BoardForward {
    pub fn authorized(&self, board: &ProjectBoard, origin: Uuid, window: bool) -> bool {
        let Some(name) = Name::parse(&self.name) else {
            return false;
        };
        if BoardRoute::for_name(name).is_none()
            || self.project != board.project
            || self.epoch != board.epoch
            || self.request.is_nil()
            || board.place(origin, self.member_project_id).is_none()
        {
            return false;
        }
        let role = match &self.actor {
            BoardActor::Device if window => crate::Identity::Device,
            BoardActor::Session { agent, .. }
                if !agent.is_empty() && agent != "you" && agent.len() <= 128 =>
            {
                crate::Identity::Session
            }
            _ => return false,
        };
        if role == crate::Identity::Session
            && name == Name::PagesEdit
            && !matches!(
                self.args["edit"]["kind"].as_str(),
                Some("show" | "chosen" | "built" | "note" | "bin" | "still_true")
            )
        {
            return false;
        }
        name.access().permits(role)
            && self
                .args
                .get("project_id")
                .filter(|p| !p.is_null())
                .is_none_or(|value| {
                    serde_json::from_value::<ProjectId>(value.clone()).ok()
                        == Some(self.member_project_id)
                })
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardGive {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    pub epoch: u32,
    pub give: crate::GivePage,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardMove {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub transfer: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub from: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub to: Uuid,
    pub epoch: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardAsset {
    pub path: String,
    pub digest: String,
    pub bytes: crate::Offset,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum MoveStep {
    Freeze,
    Level,
    SetLevel {
        level: crate::BoardLevel,
    },
    Manifest {
        after: Option<String>,
    },
    Read {
        file: BoardAsset,
        offset: crate::Offset,
    },
    Write {
        file: BoardAsset,
        offset: crate::Offset,
        bytes: Vec<u8>,
    },
    Verify {
        digest: String,
    },
    Install {
        digest: String,
    },
    Publish,
    Release,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardTransfer {
    #[serde(flatten)]
    pub movement: BoardMove,
    #[serde(flatten)]
    pub step: MoveStep,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AnchorSample {
    pub anchor: String,
    pub file: Option<String>,
    pub symbol: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AnchorCheck {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    pub project_id: ProjectId,
    pub epoch: u32,
    pub checkout: String,
    pub anchors: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardPending {
    #[serde(default)]
    pub settle: bool,
    pub project_id: ProjectId,
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    pub epoch: u32,
    #[cfg_attr(test, ts(type = "string | null"))]
    pub discard: Option<Uuid>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PendingEdit {
    #[cfg_attr(test, ts(type = "string"))]
    pub request: Uuid,
    pub conflict: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BoardValidation {
    pub version: String,
    pub readings: Vec<CheckoutReading>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CheckoutReading {
    pub member: Member,
    pub samples: Vec<AnchorSample>,
}

/// Remove all named checkouts on one machine together, without touching their files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectUnbind {
    #[cfg_attr(test, ts(type = "string"))]
    pub project: Uuid,
    pub epoch: u32,
    pub folders: Vec<ProjectId>,
    #[serde(default)]
    pub check_only: bool,
}
