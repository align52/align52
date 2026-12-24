//! The one table of calls (design §1, §2), client abilities and test fixtures.
//!
//! Each call is a type here, named for the call (`thought.capture` is
//! `call::ThoughtCapture`), that ties its name to its
//! argument type, its result type and who may make it, so code that makes or
//! answers a call never writes the name as text.

use crate::args::{
    AddProject, Adopt, Agents, Capture, CloseProject, DetectAgents, Diff, Empty, FixtureLog, Hint,
    HistoryPage, OpenTerminal, ReadChanges, Ref, ResizeTerminal, Revision, Route, Settle, Start,
    Subscribe,
};
use crate::bootstrap::{Identity, Retire};
use crate::frame::{Control, Outcome, Reply, Request};
use crate::ids::{CallId, DeviceId, ProjectId, QuestionId, SessionId, TerminalId, ThoughtId};
use crate::project::*;
use crate::writes::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;

macro_rules! table {
    ($($(#[doc = $doc:literal])* $marker:ident $name:literal $access:ident ($args:ty) -> $result:ty;)*) => {
        /// A call name this crate knows.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum Name { $($marker),* }

        impl Name {
            pub const ALL: &'static [Name] = &[$(Name::$marker),*];

            pub fn as_str(self) -> &'static str {
                match self { $(Name::$marker => $name),* }
            }

            /// `None` for a name this crate does not know; the core answers it with `unknown`.
            pub fn parse(name: &str) -> Option<Name> {
                match name { $($name => Some(Name::$marker),)* _ => None }
            }

            pub fn access(self) -> Access {
                match self { $(Name::$marker => Access::$access),* }
            }
        }

        $(
            $(#[doc = $doc])*
            #[doc = concat!("`", $name, "`")]
            pub enum $marker {}

            impl Call for $marker {
                const NAME: Name = Name::$marker;
                const DOC: &'static str = concat!($($doc),*);
                type Args = $args;
                type Result = $result;
            }
        )*

        #[cfg(test)]
        pub(crate) fn each(v: &mut impl Visit) {
            $(v.call::<$marker>();)*
        }
    };
}

table! {
    // Records
    Sub "sub" Device (Subscribe) -> Revision;
    Put "put" Device (crate::args::Put) -> Revision;
    Delete "delete" Device (crate::args::Delete) -> Revision;
    History "history" Device (crate::args::History) -> HistoryPage;
    // Thoughts
    ThoughtCapture "thought.capture" Device (Capture) -> ();
    ThoughtStart "thought.start" Device (Start) -> ();
    ThoughtStop "thought.stop" Device (Ref<ThoughtId>) -> ();
    ThoughtRetry "thought.retry" Device (Ref<ThoughtId>) -> ();
    ThoughtSettle "thought.settle" Device (Settle) -> ();
    ThoughtRead "thought.read" Device (Ref<ThoughtId>) -> ();
    ThoughtChanges "thought.changes" Device (ReadChanges) -> Diff;
    // Questions
    QuestionFocus "question.focus" Device (Ref<QuestionId>) -> ();
    // Sessions
    SessionEvent "session.event" Session (crate::args::SessionEvent) -> ();
    SessionFullPermissions "session.full_permissions" Session (crate::FullPermissions) -> bool;
    SessionWriteHint "session.write_hint" Session (Empty) -> bool;
    SessionAdopt "session.adopt" Session (Adopt) -> SessionId;
    SessionSandbox "session.sandbox" Session (crate::AskSandbox) -> crate::SandboxAsked;
    SessionSandboxDiff "session.sandbox_diff" Session (crate::ReadSandboxDiff) -> crate::SandboxDiffReply;
    SessionResume "session.resume" Device (Ref<SessionId>) -> TerminalId;
    // Routing and agents
    RouteHint "route.hint" Device (Hint) -> Route;
    RouteGuess "route.guess" Device (Hint) -> crate::args::Guess;
    RoutePreview "route.preview" Device (crate::args::PreviewWords) -> crate::args::Previewed;
    RouteTerms "route.terms" Device (Empty) -> crate::args::RouteTerms;
    PlacingsCount "placings.count" Device (Empty) -> u32;
    PlacingsClear "placings.clear" Device (Empty) -> ();
    AgentsDetect "agents.detect" Device (DetectAgents) -> Agents;
    // A device only: a session never updates the program it runs on.
    AgentsUpdate "agents.update" Device (crate::args::UpdateAgent) -> ();
    // Bring my setup (agent-setup §3): this computer's core reads Claude
    // Code's setup and makes the plan, a part a call; an environment's core
    // applies a part. A device only: a session must neither read the
    // person's setup nor write one.
    SetupPlan "setup.plan" Device (crate::setup::PlanPart) -> crate::setup::PlanPage;
    SetupBring "setup.bring" Device (crate::setup::BringPlan) -> crate::setup::Brought;
    // Terminals
    TerminalOpen "terminal.open" Device (OpenTerminal) -> crate::frame::Opened;
    TerminalResize "terminal.resize" Device (ResizeTerminal) -> ();
    TerminalStop "terminal.stop" Device (Ref<TerminalId>) -> ();
    TerminalRuns "terminal.runs" Device (Ref<TerminalId>) -> crate::args::Runs;
    // Projects
    ProjectAdd "project.add" Device (AddProject) -> ProjectId;
    ProjectScan "project.scan" Device (Empty) -> ();
    ProjectClose "project.close" Device (CloseProject) -> ();
    // Rebuild plan 2, “The contract”. The device alone takes a proposal or seals an element.
    PagesList "pages.list" Either (crate::ListPages) -> crate::PageIndex;
    PagesUpload "pages.upload" Either (crate::UploadPage) -> ();
    PagesEdit "pages.edit" Either (crate::EditPage) -> String;
    PagesAnchorNotes "pages.anchor_notes" Either (crate::PageAnchorNotes) -> Vec<String>;
    PagesContent "pages.content" Either (crate::FetchPage) -> crate::PageContent;
    PagesGive "pages.give" Device (crate::GivePage) -> ();
    PagesAnswerRead "pages.answer_read" Device (crate::ReadPageAnswer) -> crate::PageAnswer;
    PagesAnswer "pages.answer" Device (crate::EditPageAnswer) -> crate::PageAnswer;
    PagesAnswerSketch "pages.answer_sketch" Device (crate::FetchAnswerSketch) -> crate::AnswerSketchContent;
    PagePublication "device.publication" Device (crate::PagePublication) -> String;
    PagesRunReceipt "device.page_run" Device (crate::PageRunReceipt) -> bool;
    PagesCell "pages.cell" Device (crate::PageCell) -> Option<crate::CellOutput>;
    SessionPageHook "session.page_hook" Session (PageHook) -> PageHookAnswer;
    PagesRecord "pages.record" Device (ReadRecord) -> RecordPage;
    SessionUsage "session.usage" Session (crate::PlanUsage) -> ();
    SessionTurnUsage "session.turn_usage" Session (crate::TurnUsage) -> ();
    SettingsProject "settings.project" Device (ProjectOptions) -> ProjectSettings;
    PagesTakeBack "pages.take_back" Device (TakeBackWrite) -> WriteReceipt;
    AgentsUsage "agents.usage" Device (Empty) -> Vec<crate::PlanUsage>;
    UsageRead "usage.read" Device (crate::ReadUsage) -> crate::UsageView;
    UsageExport "usage.export" Device (Empty) -> crate::UsageExport;
    UsageKeep "usage.keep" Device (crate::KeepUsage) -> ();
    ProjectStartup "project.startup" Device (StartupProject) -> Option<ProjectId>;
    // What Align52 knows of the person's projects (docs/projects-design.md)
    LookAdd "look.add" Device (crate::args::AddLook) -> crate::ids::LookId;
    ProjectsOffer "projects.offer" Device (Empty) -> crate::args::Offer;
    ProjectsLook "projects.look" Device (Empty) -> crate::args::Looked;
    ProjectsFind "projects.find" Device (crate::args::Find) -> crate::args::Finds;
    // Files and previews (design §9)
    FsList "fs.list" Device (crate::remote::ListFolders) -> crate::remote::FolderPage;
    FsMkdir "fs.mkdir" Device (crate::remote::CreateFolder) -> crate::remote::FolderEntry;
    SettingsFolder "settings.folder" Device (crate::FolderOptions) -> crate::FolderInfo;
    SettingsShared "settings.shared" Device (crate::SharedOptions) -> crate::SharedSettings;
    RemotePlaceSandbox "remote.place_sandbox" Device (crate::PlaceSandbox) -> crate::PlaceRuntime;
    RemoteProjectUnbind "remote.project_unbind" Device (crate::board::ProjectUnbind) -> ();
    RemoteProjectBind "remote.project_bind" Device (crate::board::ProjectBind) -> ();
    RemoteBoardApply "remote.board_apply" Device (crate::board::BoardApply) -> crate::board::BoardResult;
    RemoteBoardAnchor "remote.board_anchor" Device (crate::board::AnchorCheck) -> Vec<crate::board::AnchorSample>;
    RemoteBoardTransfer "remote.board_transfer" Device (crate::board::BoardTransfer) -> crate::board::BoardResult;
    RemoteBoardPending "remote.board_pending" Device (crate::board::BoardPending) -> Vec<crate::board::PendingEdit>;
    RemoteBoardGive "remote.board_give" Device (crate::board::BoardGive) -> ();
    HostBoardForward "host.board_forward" Ability (crate::board::BoardForward) -> crate::board::BoardReceipt;
    RemoteAgentCapture "remote.agent_capture" Device (crate::remote::RemoteCapture) -> ();
    RemoteCapture "remote.capture" Device (crate::remote::RemoteCapture) -> ();
    RemoteTerminal "remote.terminal" Device (crate::remote::RemoteTerminal) -> crate::frame::Opened;
    RemoteBind "remote.bind" Device (crate::remote::Bind) -> ();
    RemoteKeyGrant "remote.key_grant" Device (crate::remote::Grant) -> ();
    RemoteKeyInput "remote.key_input" Device (crate::remote::KeyStream) -> crate::frame::Opened;
    RemoteKeyOutput "remote.key_output" Device (crate::remote::KeyStream) -> crate::frame::Opened;
    RemoteRemove "remote.remove" Device (crate::remote::Remove) -> crate::remote::Removal;
    RemoteOpen "remote.open" Anyone (crate::remote::OpenFolder) -> ();
    // A stand-in opener's request, with its terminal's session token: the
    // laptop is asked to open a page, and decides alone. (A doc comment here
    // would mark the call deprecated in protocol.ts.)
    RemotePage "remote.page" Session (crate::remote::OpenPage) -> ();
    FileRead "file.read" Device (crate::args::ReadFile) -> crate::args::FileRead;
    PreviewOpen "preview.open" Either (crate::args::OpenPreview) -> crate::ids::PreviewId;
    // Speech (design §8)
    DictationStart "dictation.start" Device (crate::args::StartDictation) -> crate::args::Listening;
    DictationReport "dictation.report" Device (crate::args::ReportDictation) -> ();
    DictationFinish "dictation.finish" Device (crate::args::FinishDictation) -> ();
    DictationCancel "dictation.cancel" Device (Ref<crate::ids::DictationId>) -> ();
    SpeechTerms "speech.terms" Device (Empty) -> crate::args::SpeechTerms;
    KeySet "key.set" Device (crate::args::SetKey) -> ();
    KeyRemove "key.remove" Device (crate::args::Server) -> ();
    // Devices and service; the last two are the frozen bootstrap calls, which
    // with no shared version anyone the user check admits may make (bootstrap.rs).
    DeviceRevoke "device.revoke" Device (Ref<DeviceId>) -> ();
    CoreStatus "core.status" Anyone (Empty) -> crate::bootstrap::CoreStatus;
    CoreRetire "core.retire" Device (Retire) -> ();
    // The shim's ability (design §7): the core calls it on a shim.
    ShimHold "shim.hold" Ability (crate::args::ShimHold) -> ();
    // The host's ability (design §12): the core tells it a question opened.
    HostNotify "host.notify" Ability (crate::args::HostNotify) -> ();
    // Fixtures (design §13): only a core built with its test fixtures answers these.
    FixtureStream "fixture.stream" Device (crate::args::FixtureStream) -> crate::frame::Opened;
    FixtureScript "fixture.script" Device (crate::args::FixtureScript) -> FixtureLog;
    FixtureCopyCompleted "fixture.copy_completed" Device (Settle) -> ();
    FixtureClock "fixture.clock" Device (crate::args::FixtureClock) -> ();
    FixtureRecords "fixture.records" Device (crate::args::FixtureRecords) -> Revision;
    FixtureUsage "fixture.usage" Device (crate::FixtureUsage) -> ();
}

/// Who may make a call (design §2): authorization is per call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Access {
    /// Any local peer that passed the user check: the bootstrap calls.
    Anyone,
    Device,
    /// A session token, acting only for its own session.
    Session,
    /// A device, or a session token acting only for its own terminal and project.
    Either,
    /// A call the core makes on a client that offered it in `hello`; no
    /// client may make it.
    Ability,
}

impl Access {
    pub fn permits(self, who: Identity) -> bool {
        match self {
            Access::Anyone => true,
            Access::Device => who == Identity::Device,
            Access::Session => who == Identity::Session,
            Access::Either => who != Identity::Anonymous,
            Access::Ability => false,
        }
    }
}

/// Every protocol type: JSON both ways, and TypeScript when generating it.
#[cfg(not(test))]
pub trait Wire: Serialize + DeserializeOwned {}
#[cfg(not(test))]
impl<T: Serialize + DeserializeOwned> Wire for T {}
#[cfg(test)]
pub trait Wire: Serialize + DeserializeOwned + ts_rs::TS + 'static {}
#[cfg(test)]
impl<T: Serialize + DeserializeOwned + ts_rs::TS + 'static> Wire for T {}

pub trait Call {
    const NAME: Name;
    const DOC: &'static str;
    type Args: Wire;
    type Result: Wire;

    fn request(id: CallId, args: &Self::Args) -> Control {
        let name = Self::NAME.as_str().to_owned();
        Control::Call(Request {
            id,
            name,
            args: to_value(args),
        })
    }

    /// Decodes a call's arguments; the wrong shape is `invalid`.
    fn args(args: Value) -> Result<Self::Args, Error> {
        serde_json::from_value(args).map_err(|e| Error::new(Code::Invalid, e.to_string()))
    }

    fn reply(id: CallId, result: Result<Self::Result, Error>) -> Control {
        let outcome = match result {
            Ok(value) => Outcome::Ok(to_value(&value)),
            Err(e) => Outcome::Err(e.for_action(Self::NAME)),
        };
        Control::Reply(Reply { id, outcome })
    }

    /// Decodes a reply; a result of the wrong shape is `invalid`.
    fn result(outcome: Outcome) -> Result<Self::Result, Error> {
        match outcome {
            Outcome::Ok(value) => {
                serde_json::from_value(value).map_err(|e| Error::new(Code::Invalid, e.to_string()))
            }
            Outcome::Err(e) => Err(e),
        }
    }
}

fn to_value(value: &impl Serialize) -> Value {
    // Every protocol type has string keys and checked integers, so this cannot fail.
    serde_json::to_value(value).expect("protocol types serialize to JSON")
}

#[cfg(test)]
pub(crate) trait Visit {
    fn call<C: Call>(&mut self);
}

/// The one error shape of every failed call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Error {
    pub code: Code,
    pub message: String,
    /// Operating-system diagnostics for Details when the action has a shorter message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub details: Option<String>,
}

impl Error {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }
    pub fn diagnostic(message: impl Into<String>, cause: impl fmt::Display) -> Self {
        Self {
            code: Code::Failed,
            message: message.into(),
            details: Some(cause.to_string()),
        }
    }

    // Older adapters pass io::Error through strings (including paths and OS
    // numbers). Keep their diagnostic available to Details at the wire seam.
    fn for_action(mut self, name: Name) -> Self {
        let legacy = self.message.contains("(os error ");
        let detail = self.details.as_deref().unwrap_or(&self.message);
        if detail.contains("(os error ")
            && (legacy || matches!(name, Name::PagesEdit | Name::PagesList))
        {
            let action = match name {
                Name::PagesEdit => "save the board change".into(),
                Name::PagesList => "read the page index".into(),
                Name::TerminalOpen => "open the terminal".into(),
                Name::ProjectAdd => "open the project folder".into(),
                other => {
                    let (thing, verb) = other
                        .as_str()
                        .split_once('.')
                        .unwrap_or(("record", other.as_str()));
                    format!(
                        "complete the {} {}",
                        thing.replace('_', " "),
                        verb.replace('_', " ")
                    )
                }
            };
            // ERROR_TOO_MANY_OPEN_FILES is 4 on Windows. Unix uses EMFILE
            // (24) and ENFILE (23). The same numbers have other meanings across OSes.
            let exhausted = if cfg!(windows) {
                detail.contains("(os error 4)")
            } else {
                detail.contains("(os error 24)") || detail.contains("(os error 23)")
            };
            let retry = if exhausted {
                "Close an unused terminal and try again."
            } else {
                "Try again."
            };
            let previous = std::mem::replace(
                &mut self.message,
                format!("Align52 could not {action}. {retry}"),
            );
            self.details.get_or_insert(previous);
        }
        self
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for Error {}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self::new(Code::Failed, message)
    }
}

words! {
    pub enum Code {
        /// No call by that name.
        Unknown,
        /// Arguments of the wrong shape, or a value the call refuses.
        Invalid,
        /// The caller may not make this call.
        Denied,
        /// The state changed under the caller, or an id was reused with other arguments.
        Conflict,
        /// The thing named no longer exists or is settled.
        Gone,
        /// Git has kept the code and plan, and the copy still needs removal.
        KeptCopyRemains,
        /// A registered rebuild contract whose handler is still due in package A.
        NotBuilt,
        /// The destination advanced while a checkout kept its old files.
        KeptCheckoutChanged,
        /// Git merged on a different branch after the checkout switched.
        KeptOtherBranch,
        /// A process still has the working copy open.
        CopyInUse,
        /// The bounded board worker queue has reached its limit.
        Busy,
        Failed,
    }
}

#[cfg(test)]
mod failure_tests {
    use super::*;

    #[test]
    fn a_board_refusal_names_the_action_and_keeps_the_platform_cause() {
        let number = if cfg!(windows) { 4 } else { 24 };
        let cause = std::io::Error::from_raw_os_error(number).to_string();
        let error =
            Error::diagnostic("Could not save the page.", &cause).for_action(Name::PagesEdit);
        assert_eq!(
            error.message,
            "Align52 could not save the board change. Close an unused terminal and try again."
        );
        assert_eq!(error.details.as_deref(), Some(cause.as_str()));
        let unrelated = if cfg!(windows) { 24 } else { 4 };
        let error = Error::new(
            Code::Failed,
            std::io::Error::from_raw_os_error(unrelated).to_string(),
        )
        .for_action(Name::PagesEdit);
        assert_eq!(
            error.message,
            "Align52 could not save the board change. Try again."
        );
    }
}
