//! Arguments and results of the Phase 1 calls that are not records themselves.
//!
//! An optional argument may be left out or sent as `null`.

use crate::ids::{
    AttemptId, CardId, Invalid, LookId, Offset, ProjectId, QuestionId, Rev, Secret, SessionId,
    TerminalId, ThoughtId, Time,
};
use crate::records::{
    Collection, Isolate, Mode, MotionAmbient, PrefKey, PrefValue, Question, QuestionSource,
    SessionRows, Set, Shortcut, Source, Stroke, TextSize, Thought, TurnResult,
};
use crate::{MAX_LINE, MAX_TEXT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

/// Arguments of a call that takes none: `{}`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Empty {}

/// Arguments that name one record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Ref<I> {
    pub id: I,
}

/// `sub`: a second one replaces the first; an empty list ends it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Subscribe {
    pub collections: Vec<Collection>,
}

/// The revision a snapshot was taken at, or a write committed at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Revision {
    pub rev: Rev,
}

/// `put`: writes plain data. Fields the state machine owns cannot be named
/// here: a patch with a field it does not have is `invalid`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Put {
    #[serde(flatten)]
    pub target: PutTarget,
    /// Refused with `conflict` unless the row is still at this revision.
    pub if_rev: Option<Rev>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "c", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum PutTarget {
    Prefs(PrefPatch),
    Layouts {
        id: ProjectId,
        patch: LayoutPatch,
    },
    Projects {
        id: ProjectId,
        patch: ProjectPatch,
    },
    /// What the person corrects of what Align52 knows of a project.
    Cards {
        id: CardId,
        patch: CardPatch,
    },
    /// A look switched on or off: an agent's history is read only while on.
    Looks {
        id: LookId,
        patch: LookPatch,
    },
    /// The text of a thought that is captured and never started: a note,
    /// an idea, or one undone before its launch; the core refuses any other.
    Thoughts {
        id: ThoughtId,
        patch: NotePatch,
    },
}

/// A preference write: `{id, patch}`, where the key fixes the value's type.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "id", content = "patch", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum PrefPatch {
    Hold(u32),
    MotionAmbient(MotionAmbient),
    TerminalFont(#[serde(deserialize_with = "crate::within::<MAX_FONT, _, _>")] String),
    TerminalSize(#[serde(deserialize_with = "ranged::<8, 32, _, _>")] u8),
    TerminalLineHeight(#[serde(deserialize_with = "ranged::<100, 200, _, _>")] u16),
    SpeechBy(Option<crate::records::SpeechBy>),
    SpeechLanguages(#[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")] Vec<String>),
    /// Refused by the core with the sentence of [`Shortcut::refused`].
    CaptureKey(Option<Shortcut>),
    TalkKey(Option<Shortcut>),
    QuestionKey(Option<Shortcut>),
    KeepDays(#[serde(deserialize_with = "kept")] u16),
    TerminalBoldBright(bool),
    TerminalContrast(bool),
    Theme(crate::WindowTheme),
    TextSize(TextSize),
    SessionRows(SessionRows),
    SessionDefaults(
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        Vec<crate::records::SessionDefault>,
    ),
    /// Deprecated. A and C remove the Before ending a running session preference.
    AgentFullPermissions(bool),
    AgentBoardPermissions(bool),
    AgentOptions(#[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")] Vec<String>),
    /// Refused by the core unless each is as [`crate::records::OwnAgent`] says.
    OwnAgents(
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        Vec<crate::records::OwnAgent>,
    ),
    SetupHidden(bool),
    UpdateChecks(bool),
    /// Refused by the core unless each is as [`crate::records::AgentCommand`] says.
    AgentCommands(
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        Vec<crate::records::AgentCommand>,
    ),
}

/// A font family's name, as JSON, is at most this many bytes.
const MAX_FONT: usize = 128;

/// The longest `keep_days`: ten years.
pub const MAX_KEEP_DAYS: u16 = 3650;

/// For `deserialize_with`: days to keep what is finished, 0 for ever.
fn kept<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u16, D::Error> {
    let days = <u16 as serde::Deserialize>::deserialize(d)?;
    match days <= MAX_KEEP_DAYS {
        true => Ok(days),
        false => Err(serde::de::Error::custom(format_args!(
            "Finished tasks are kept for 1 to {MAX_KEEP_DAYS} days, or for ever with 0"
        ))),
    }
}

/// For `deserialize_with`: a whole number from `LO` to `HI`.
fn ranged<'de, const LO: u16, const HI: u16, D, T>(d: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de> + Copy + Into<u16>,
{
    let value = T::deserialize(d)?;
    if (LO..=HI).contains(&value.into()) {
        Ok(value)
    } else {
        Err(serde::de::Error::custom(format_args!(
            "outside {LO} to {HI}"
        )))
    }
}

impl From<PrefPatch> for PrefValue {
    fn from(patch: PrefPatch) -> Self {
        match patch {
            PrefPatch::Hold(seconds) => PrefValue::Hold(seconds),
            PrefPatch::MotionAmbient(v) => PrefValue::MotionAmbient(v),
            PrefPatch::TerminalFont(v) => PrefValue::TerminalFont(v),
            PrefPatch::TerminalSize(v) => PrefValue::TerminalSize(v),
            PrefPatch::TerminalLineHeight(v) => PrefValue::TerminalLineHeight(v),
            PrefPatch::SpeechBy(v) => PrefValue::SpeechBy(v),
            PrefPatch::SpeechLanguages(v) => PrefValue::SpeechLanguages(v),
            PrefPatch::CaptureKey(v) => PrefValue::CaptureKey(v),
            PrefPatch::TalkKey(v) => PrefValue::TalkKey(v),
            PrefPatch::QuestionKey(v) => PrefValue::QuestionKey(v),
            PrefPatch::KeepDays(v) => PrefValue::KeepDays(v),
            PrefPatch::TerminalBoldBright(v) => PrefValue::TerminalBoldBright(v),
            PrefPatch::TerminalContrast(v) => PrefValue::TerminalContrast(v),
            PrefPatch::Theme(v) => PrefValue::Theme(v),
            PrefPatch::TextSize(v) => PrefValue::TextSize(v),
            PrefPatch::SessionDefaults(v) => PrefValue::SessionDefaults(v),
            PrefPatch::SessionRows(v) => PrefValue::SessionRows(v),
            PrefPatch::AgentFullPermissions(v) => PrefValue::AgentFullPermissions(v),
            PrefPatch::AgentBoardPermissions(v) => PrefValue::AgentBoardPermissions(v),
            PrefPatch::AgentOptions(v) => PrefValue::AgentOptions(v),
            PrefPatch::OwnAgents(v) => PrefValue::OwnAgents(v),
            PrefPatch::SetupHidden(v) => PrefValue::SetupHidden(v),
            PrefPatch::UpdateChecks(v) => PrefValue::UpdateChecks(v),
            PrefPatch::AgentCommands(v) => PrefValue::AgentCommands(v),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct LayoutPatch {
    #[cfg_attr(test, ts(type = "unknown"))]
    pub tree: Value,
}

/// The editable fields of a project; a missing one is left as it is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ProjectPatch {
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub name: Option<String>,
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub color: Option<String>,
    pub isolate: Option<Isolate>,
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub sandbox_images: Option<Vec<String>>,
    #[serde(default)]
    pub sandbox_network: Option<crate::SandboxNetwork>,
}

/// What the person corrects of a card; a missing field is left as it is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct CardPatch {
    /// The names the person gives it, beside its own.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub names: Option<Vec<String>>,
    /// Not a project: never offered, never placed into.
    pub hidden: Option<bool>,
    /// This copy is the project, not another of its copies.
    pub main: Option<bool>,
    /// Where its agent works: kept on the card, and given to its workspace
    /// too, now or when it is made.
    pub isolate: Option<Isolate>,
}

/// What the person changes of a look.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct LookPatch {
    pub on: Option<bool>,
}

/// The editable fields of a note; a missing one is left as it is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct NotePatch {
    #[serde(default, deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: Option<String>,
    #[serde(default, deserialize_with = "crate::drawn")]
    pub strokes: Option<Vec<Stroke>>,
}

/// `delete`: removes plain data, a preview, and a terminal that is not
/// running with its history and its previews, the only way history is
/// removed by hand; one a session refers to is `conflict`. Deleting a
/// preference restores its default.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "c", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Delete {
    Prefs {
        id: PrefKey,
    },
    Layouts {
        id: ProjectId,
    },
    Thoughts {
        id: ThoughtId,
    },
    Terminals {
        id: TerminalId,
    },
    /// Closes a preview.
    Previews {
        id: crate::ids::PreviewId,
    },
    /// Forgets a project Align52 knows: a later look may find it again,
    /// unless the person said it is not one (`hidden`).
    Cards {
        id: CardId,
    },
    /// Stops looking in a folder, and forgets what only it found.
    Looks {
        id: LookId,
    },
}

/// `history`: finished thoughts older than `before`, newest first; with
/// `after`, first the questions and results of `before` after that id.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct History {
    pub before: Option<ThoughtId>,
    #[cfg_attr(test, ts(as = "Option<String>"))]
    pub after: Option<Uuid>,
    pub limit: Limit,
}

/// A page size from 1 to 100, which bounds every history reply.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "number"))]
pub struct Limit(u8);

impl Limit {
    pub const MAX: Limit = Limit(100);

    pub fn new(n: u32) -> Option<Self> {
        (1..=100).contains(&n).then_some(Self(n as u8))
    }

    pub const fn get(self) -> u32 {
        self.0 as u32
    }
}

impl TryFrom<u32> for Limit {
    type Error = Invalid;
    fn try_from(n: u32) -> Result<Self, Invalid> {
        Self::new(n).ok_or(Invalid("a history limit is 1 to 100"))
    }
}

impl From<Limit> for u32 {
    fn from(limit: Limit) -> u32 {
        limit.get()
    }
}

/// Thoughts that left the live set, each with its questions and results,
/// cut where the rows stop fitting one snapshot chunk: a short page is not
/// the end, an empty one is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HistoryPage {
    pub thoughts: Vec<Thought>,
    pub questions: Vec<Question>,
    pub results: Vec<TurnResult>,
    /// Set when the page was cut among a thought's questions and results:
    /// the id of the last it holds, in id order (nil for none). The next
    /// page asks with it as `after` and that thought as `before`: the last
    /// in `thoughts`, or the `before` this page was asked with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    pub after: Option<Uuid>,
}

/// `thought.capture`. A project or session given here is the person's own
/// pick, which routes the thought without asking the router.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Capture {
    pub id: ThoughtId,
    #[serde(deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: String,
    #[serde(default, deserialize_with = "crate::drawn")]
    pub strokes: Vec<Stroke>,
    pub source: Source,
    pub mode: Option<Mode>,
    pub project_id: Option<ProjectId>,
    /// A project Align52 knows that is not open, picked by the person: it
    /// opens when the thought starts there, not before.
    #[serde(default)]
    pub card_id: Option<CardId>,
    pub session_id: Option<SessionId>,
    /// The agent a new run of the thought uses, by the id `agents.detect`
    /// lists; without one, the last session’s agent, else the first agent
    /// this core has. The agent named runs the thought or nobody does: one
    /// its row of the `agents` collection says is not installed, or not
    /// signed in, is refused as `failed` with that for a message, and one
    /// no build has as `invalid`. A follow-up uses its session's agent,
    /// whatever is named here.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agent: Option<String>,
    /// The model a new run asks its agent for; without one, the agent's own default.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub model: Option<String>,
    /// The reasoning effort a new run asks its agent for; without one, the
    /// agent's own default.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::within::<MAX_LINE, _, _>"
    )]
    pub effort: Option<String>,
    /// The session the person was in when they captured, which the router
    /// sends the thought on to unless its text names another project. Not
    /// a pick: unlike `session_id`, the router still decides (design §8).
    #[serde(default)]
    pub current: Option<SessionId>,
    /// The workspace in view when the thought was said in Align52's window
    /// (the one its capture sheet was opened in). There, with `current`, the
    /// names decide where they are sure, as before a model decided every
    /// task (the chip says the session or the project); a model decides
    /// where the chip says Auto, and is told the view. Not a pick either.
    #[serde(default)]
    pub view: Option<ProjectId>,
    /// The chip says Auto in Align52's window (chosen, or nothing else
    /// says a place): a model decides, also where the names are sure.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub auto: bool,
    /// The person pressed Return on the target they saw while writing (a
    /// `route.preview` of exactly these words): the choice they took, from
    /// 0, among those that preview gave. The model is not asked again; its
    /// answer to the preview stands. Without it, or where the preview is not
    /// there any more, the model is asked as for any task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub taken: Option<u8>,
}

/// `route.hint`: where a capture would go, asked while it is typed (the
/// destination chip). The same match the router makes, with no effect.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Hint {
    #[serde(deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: String,
    /// As `thought.capture`'s `current`.
    #[serde(default)]
    pub current: Option<SessionId>,
    /// As `thought.capture`'s `view`: said in Align52's window.
    #[serde(default)]
    pub view: Option<ProjectId>,
}

/// `route.guess`: where a task being written would go by the core's ranking
/// alone, which asks and sends no one (the quiet target).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Guess {
    pub to: Option<Place>,
}

/// `route.preview`: the model that places tasks is asked about the words
/// written so far, which starts nothing and makes no task. `task` is the id
/// the task will have; at most [`PREVIEWS`](crate::PREVIEWS) are sent for it, and
/// a newer one drops the answer of an older.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct PreviewWords {
    pub task: ThoughtId,
    #[serde(deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: String,
    /// As `thought.capture`'s `current` and `view`: a preview is made for no
    /// task said in Align52's window, so the core sends nothing for one.
    #[serde(default)]
    pub current: Option<SessionId>,
    #[serde(default)]
    pub view: Option<ProjectId>,
}

/// What a preview found: where the model puts the task, its first choice
/// first, or the places it is torn between; none where there is nothing to
/// show (nothing sent, the model had no answer, or it is for the person to say).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Previewed {
    pub choices: Vec<Place>,
    /// The model was asked with exactly the words sent: the choices stand for
    /// them, and Return may take one. False where a last word was held back
    /// (it looked like the start of a key): they stand for fewer words.
    pub whole: bool,
}

/// `thought.start`. The attempt is committed before anything is spawned, so
/// repeating this call never launches twice.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Start {
    pub id: ThoughtId,
    pub attempt: AttemptId,
}

/// “Keeping work”. A person can discard a pending copy or reverse a kept result
/// once its session has ended. The attempt makes a repeat answer from its record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Settle {
    pub id: ThoughtId,
    pub attempt: AttemptId,
}

/// A permission request or question an agent asks in its terminal.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Ask {
    /// The asker's key, kept per session and turn: reporting again with it
    /// reaches the same question.
    pub request: String,
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub prompt: String,
    /// What asks: `permission` for a permission request; without it, `agent`,
    /// a question of the agent's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<QuestionSource>,
}

/// `session.adopt`: an agent a person started by hand in a Align52 shell
/// becomes a session of that shell's terminal (design §4). The token names
/// the terminal; the reply is the new session. The session belongs to the
/// connection that adopted it and ends with it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Adopt {
    /// The agent's name, as `align52 hook <agent>` takes it.
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agent: String,
    /// The folder the person started it in.
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub cwd: String,
    /// The shim checked its shell's actual PATH, including user shell initialization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub project_command_on_path: Option<bool>,
    /// The person passed their own start option on the board channel (or a
    /// platform launcher constraint kept the shim from passing it), so the core
    /// records the static board sentence for the session's start hook during
    /// adoption.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub board_via_hook: Option<bool>,
}

/// `session.full_permissions`: asks whether full permissions are enabled for
/// adopted agents, and communicates the adopting shim's final per-run board
/// channel choice (after probe and command-budget checks) in the same request.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FullPermissions {
    /// Final board-channel choice from the adopting shim: `Some(true)` means
    /// the shim omitted the board CLI/env option and relies on the session
    /// hook; `Some(false)` means the shim attached the board option on CLI/env;
    /// `None` preserves what `session.adopt` recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub board_via_hook: Option<bool>,
    /// For Claude Code when `board_via_hook == Some(true)`: whether the shim
    /// passed `--plugin-dir`, so the hook names the skill rather than CLI help.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin_loaded: Option<bool>,
}

/// `agents.detect`: whether each agent this core can run is installed on the
/// PATH its terminals get and signed in, as the agent itself says. Without
/// `agents`, every one. Each check runs the agent's own commands, each at
/// most 4 s. A core runs them only here and the first time in its life that
/// a thought is given to the agent, never as it starts: a client calls this
/// when the person looks at their agents, picks one, or asks to check again.
/// With `unchecked`, only the agents whose commands this core has not run
/// yet are checked, so the call may be made each time the person looks.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct DetectAgents {
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agents: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unchecked: bool,
}

/// The reply of `agents.detect`: the rows of the agents asked about, as
/// they are now, in the order the core lists its agents.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Agents {
    pub agents: Vec<AgentHealth>,
}

/// One agent as found on this computer, and what its runs can do: a row of
/// the in-memory `agents` collection, and of the reply of `agents.detect`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentHealth {
    /// Its id, as a capture and `align52 hook` name it.
    pub id: String,
    /// Its name, as every sentence about it says it.
    pub name: String,
    /// The program that starts it, as a person types it: what the person's
    /// command for it names (the `agent_commands` preference). A core of
    /// 2.0.0 names none, and takes no command of the person's.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    pub program: String,
    /// Typing its program into a Align52 shell adopts the terminal as an agent session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub shell_observer: Option<bool>,
    /// It runs on this system. One that does not yet is listed, and runs nothing.
    pub supported: bool,
    /// The revision of the change that last put the row.
    pub rev: crate::ids::Rev,
    /// When its commands last said what follows; zero while they never have.
    pub checked: crate::ids::Time,
    /// The person added it (the `own_agents` preference): it can be changed
    /// and removed.
    pub own: bool,
    /// What a person should know of it that nothing else here says.
    pub note: Option<String>,
    /// Its own commands say whether it is signed in. One whose do not is
    /// never shown as signed in or out: `signed_in` stays none.
    pub checks: bool,
    /// What the person can let it do beyond its default (the
    /// `agent_options` preference).
    pub options: Vec<AgentOption>,
    /// Its program is on the PATH the core's terminals get; where the
    /// person starts it their own way, the first word of their command is,
    /// or names a file that may be run.
    pub installed: bool,
    /// Why the person's command for it does not start it, as a sentence:
    /// Align52 finds no program by its first word, this build refuses it, or
    /// asked for the agent's version it did not start the agent.
    pub command_fails: Option<String>,
    /// As it reports its version.
    pub version: Option<String>,
    /// Whether it is signed in; none when it could not be told.
    pub signed_in: Option<bool>,
    /// Whom it is signed in as, or how, as it says.
    pub identity: Option<String>,
    /// What follows is what its commands said at `checked` and not since:
    /// this core has not run them yet and a core before it kept their answer,
    /// or they could not say this time whether it is signed in.
    pub stale: bool,
    /// Its tool said, asked to place a thought, that the person's plan or
    /// key has reached its usage limit: it is not asked again before this
    /// time (design §8). Kept for the next core.
    pub limited: Option<crate::ids::Time>,
    /// Its runs report through hooks; one that does not reports by exiting.
    pub events: bool,
    /// A new run can continue an ended session's conversation.
    pub resume: bool,
    /// Models and effort levels read live from the installed agent; none when
    /// nothing could be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub choices: Option<AgentChoices>,
    /// How it is updated here; none where Align52 does not update it: its
    /// maker has no command for it that Align52 knows, the person starts it
    /// with a command of their own, or this is a sandbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub update: Option<AgentUpdate>,
}

/// How an agent is updated where it runs, and the update last asked for
/// there (`agents.update`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentUpdate {
    /// Its maker's own command, as a person types it: `claude update`.
    pub command: String,
    /// Its running sessions are known to keep their program through an
    /// update. Where they are not, it is not updated while one runs.
    pub keeps_sessions: bool,
    /// The update that runs, or what became of the last one while the agent
    /// is still the version it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub run: Option<UpdateRun>,
}

/// An update of an agent that was asked for and has not made it another
/// version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateRun {
    pub state: UpdateState,
    /// The version it is and was before: with another one nothing is left to
    /// say of the update.
    pub from: Option<String>,
    /// The line of the command that says why, as it printed it.
    pub why: Option<String>,
}

words! {
    pub enum UpdateState {
        /// The command runs.
        Running,
        /// It asked something and was ended: only a terminal can answer.
        Asks,
        Failed,
        /// It ended well, and the agent is the version it was.
        Unchanged,
    }
}

/// `agents.update`: runs the maker's own update command of one agent where
/// this core runs, and answers at once. What becomes of it is in the agent's
/// row (`AgentHealth.update`), whose version, models and efforts are read
/// again as the command ends. Asked while it runs, it changes nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct UpdateAgent {
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agent: String,
}

/// Models and reasoning effort levels read live from an installed agent.
/// A model's own `efforts` win over the agent-wide `efforts`; when both are
/// empty, no effort is offered.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentChoices {
    pub models: Vec<ModelChoice>,
    #[serde(default)]
    pub efforts: Vec<String>,
    pub default_model: Option<String>,
    pub default_effort: Option<String>,
    pub read: crate::ids::Time,
}

/// One model offered by an agent, with its own effort levels when they vary
/// by model.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ModelChoice {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub efforts: Vec<String>,
    /// True when the agent places this model under a secondary "More models"
    /// section (such as Claude Code's `overflow` catalog section).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub more: bool,
}

/// Something an agent does only when the person lets it: a switch in its
/// row, off until they turn it on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AgentOption {
    /// Its name in the `agent_options` preference, after the agent's id and a dot.
    pub id: String,
    /// The switch's name.
    pub name: String,
    /// What turning it on allows, as a sentence for the person.
    pub allows: String,
}

/// `shim.hold`, which the core calls on the shim of an adopted session before
/// it types a follow-up into the shell's terminal (design §7). With `hold` the
/// shim confirms its agent runs in the foreground and keeps the terminal
/// until a call without it, sent once the text is written; a shim whose agent
/// has ended answers `gone`. With `stop` the shim ends its agent, as
/// `thought.stop` stops a run, and never the shell it runs in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ShimHold {
    pub hold: bool,
    #[serde(default)]
    pub stop: bool,
}

/// A question opened, or (`thought` in its place) a thought a model was
/// torn about waits for the person's key. `title` and `body` are the
/// words a system notification says; `session` is the session whose
/// terminal shows the question (a click brings the window there), none for
/// the router's question and a waiting thought, which Home shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct HostNotify {
    #[serde(default)]
    pub question: Option<QuestionId>,
    #[serde(default)]
    pub thought: Option<ThoughtId>,
    pub title: String,
    pub body: String,
    pub session: Option<SessionId>,
    /// The thought waits no more: what was shown of it is taken back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub withdrawn: bool,
    /// Said once as a host comes (the app started, or the core did), before
    /// each one's own: every thought that waits for the person now. What
    /// was shown of any other is taken back, also from an earlier run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub waiting: Option<Vec<ThoughtId>>,
}

/// `session.event`: what the session's agent reports, in the core's one vocabulary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct SessionEvent {
    /// The sender's own id for this event; the core ignores a repeat.
    pub id: String,
    /// The session's turn the event belongs to, when the sender knows it; a
    /// turn start names the turn it begins. The core ignores an event for
    /// another turn (design §5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<u32>,
    /// Sent for one of the agent's sub-agents, whose events the core ignores.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub subagent: bool,
    /// The agent's own handle for continuing this conversation in a later
    /// run, when its report carries one; the session keeps the latest.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::within::<MAX_LINE, _, _>"
    )]
    pub resume: Option<String>,
    #[serde(flatten)]
    pub event: Event,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub enum Event {
    Ready,
    /// `prompt` is set for a turn the person typed by hand; it becomes a thought.
    TurnStarted {
        #[serde(default, deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
        prompt: Option<String>,
    },
    Activity {
        text: String,
    },
    /// The agent went on after a permission request or question in its terminal.
    Continued,
    TurnFinished {
        answer: Option<String>,
    },
    TurnFailed {
        #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        error: Option<String>,
    },
    TurnInterrupted,
    /// The agent asked in its terminal and waits there, not on the core: a
    /// terminal-only question (design §6), bound to the session's turn and
    /// keyed by the session, the turn and `request`, the agent's own id for
    /// the call.
    Question {
        question: Ask,
    },
    /// The agent a shim adopted has exited (design §4). Only the shim of an
    /// adopted session sends it: the core sees a launched agent exit itself.
    Exited {
        code: Option<u32>,
    },
}

/// `fixture.stream`: a stream of known bytes with no terminal behind it, for
/// tests and measurement (design §13). Only a core built with its test
/// fixtures answers it. The reply is the stream.
///
/// Both directions carry the fixture's bytes from offset 0: byte `i` is the
/// top byte of the 32-bit product `(i mod 65521) × 0x9E3779B1`. The core
/// closes the stream with `done` once it sent `send` bytes and took
/// `receive` bytes, or with `denied` at the first byte taken that differs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureStream {
    /// What the caller grants the core on this stream at once.
    pub credit: u32,
    /// Bytes the core sends.
    #[serde(default)]
    pub send: Offset,
    /// Bytes the core takes. It never grants more than are still to come.
    #[serde(default)]
    pub receive: Offset,
    /// Most bytes the core puts in one data frame, and the credit it keeps
    /// granted toward it; up to `MAX_CREDIT`.
    pub chunk: u32,
    /// Offsets of the sent bytes where the core puts a plain mark, ascending.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<Offset>,
}

impl FixtureStream {
    /// A prime, so no frame size lines up with the pattern.
    pub const PERIOD: u64 = 65521;

    /// Byte `at` of the fixture's bytes.
    pub const fn byte(at: u64) -> u8 {
        ((at % Self::PERIOD) as u32)
            .wrapping_mul(0x9E37_79B1)
            .to_be_bytes()[0]
    }
}

/// `fixture.script`: selects the fixture router and launcher, which a core
/// built with its test fixtures has instead of the real ones (design §13), and
/// scripts them. Until it is called such a core has neither, like a release
/// build. The reply is everything they were asked since.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FixtureScript {
    /// What the router answers for every thought from now on.
    pub route: Route,
    /// The launcher refuses every launch, delivery and settle with this.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub refuse: Option<String>,
    /// The launcher starts each run in a terminal the store refuses (one of a
    /// project that does not exist), so recording the launch fails.
    #[serde(default)]
    pub unrecordable: bool,
    /// A follow-up waits untyped, one to an adopted session held by its
    /// shim, until a script without `pause` arrives.
    #[serde(default)]
    pub pause: bool,
    /// Runs start for real: new captures name this agent, and the core's
    /// launcher starts them in terminals. Without it the fixture launcher
    /// only records what it is asked, as `refuse` and `unrecordable` say.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agent: Option<String>,
    /// An agent whose historical events a stand-in launcher is replaying.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::within::<MAX_LINE, _, _>"
    )]
    pub record_as: Option<String>,
}

/// `route.terms`: what placing by a model sends and to whom (design §8),
/// retained for readers of the earlier protocol.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RouteTerms {
    /// The instructions the model gets with every thought, in full.
    pub instructions: String,
    /// What is sent with them, one line for each kind of field.
    pub sends: Vec<String>,
    /// How much of each text is sent, in one sentence; a core of 2.0.0 says none.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<String>", optional))]
    pub cuts: String,
    /// The version of these terms, which an agreement names: one to an
    /// older version covers nothing.
    pub terms: u32,
    /// The agents whose tool can be asked, in the order Align52 proposes:
    /// those that cost the person nothing more first, then the fastest.
    pub tools: Vec<PlaceTool>,
}

/// An agent that can place thoughts, as `route.terms` lists it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlaceTool {
    /// The agent, by the id `agents.detect` lists.
    pub agent: String,
    /// The model its tool is asked for.
    pub model: String,
    /// What a placing costs the person, as far as Align52 can tell.
    pub pays: crate::records::Pays,
    /// About how long it takes to place a spoken thought, in milliseconds,
    /// as measured; none where it was not.
    pub ms: Option<u32>,
}

/// Where a router sends a thought (design §8): the answer of `route.hint`,
/// and what `fixture.script` has the fixture router answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "confidence", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Route {
    /// One destination; `brief` is what the run is told. `said`: the
    /// words that named the project, when they are not its name as written
    /// ("queue grid" for `cuegrid`).
    Clear {
        to: Place,
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        brief: String,
        #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        said: Option<String>,
    },
    Ambiguous {
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        prompt: String,
        #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
        candidates: Vec<Candidate>,
    },
    /// Nowhere: the thought stays an idea.
    Unknown,
}

/// Where a thought goes: a new run in a project, or a follow-up to a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Place {
    Project(ProjectId),
    Session(SessionId),
    /// A project Align52 knows that is not open: a new run there opens it.
    Card(CardId),
}

/// One choice of an ambiguous route, as its question shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Candidate {
    pub label: String,
    pub to: Place,
    /// Why it is a choice, in a few words; empty when nothing says.
    #[serde(default)]
    pub why: String,
}

/// What the fixture launcher and host were asked, oldest first.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureLog {
    pub launched: Vec<FixtureLaunch>,
    /// The thoughts of the follow-ups handed to a running session.
    pub delivered: Vec<ThoughtId>,
    /// Follow-ups that `pause` keeps untyped, one to an adopted session while
    /// its shim holds the terminal for it.
    #[serde(default)]
    pub held: Vec<ThoughtId>,
    pub killed: Vec<TerminalId>,
    pub settled: Vec<ThoughtId>,
    /// The questions the host would have been told about.
    pub notified: Vec<QuestionId>,
    /// The thoughts it would have been told wait for the person's key.
    #[serde(default)]
    pub waited: Vec<ThoughtId>,
}

/// One launch: the terminal it started takes the session's id, and carries
/// the session token a real launch puts in the agent's environment.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureLaunch {
    pub thought: ThoughtId,
    pub session: SessionId,
    pub prompt: String,
    pub token: Secret,
}

/// `fixture.clock`: from now on the core's clock reads `now` and moves only
/// when called again; every hold that has ended by then ends before the reply.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureClock {
    pub now: Time,
}

/// `fixture.records`: writes rows only the state machine writes otherwise, so
/// records can be proven without it (design §13): the thoughts and projects
/// given are inserted or replaced and the questions, with their answers,
/// and results inserted, in one
/// transaction published like a `put`'s. Other collections are `invalid`.
/// Only a core built with its test fixtures answers it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FixtureRecords {
    pub sets: Vec<Set>,
}

/// `project.add`. The reply is the id of the project that holds the folder,
/// which is an older one when the folder was already added.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct AddProject {
    pub id: ProjectId,
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub folder: String,
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub name: Option<String>,
    /// Make the folder first, inside a folder that is there: a new project
    /// a model proposed and the person said yes to.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub create: bool,
}

/// `terminal.open`: attaches to terminal `id` and replies with a stream of
/// its output, which also carries input to it. With `start`, a terminal no
/// record has yet is started first; the same id with the same `start`
/// attaches, with another is `conflict`. Without `start`, an id no record
/// has is `gone`. A terminal is never started twice: one that exited or was
/// lost is replayed from its history (design §3, §9).
///
/// The stream starts at `from` while that offset is still in the
/// terminal's ring; otherwise with a `gap` mark and a replay from the ring's
/// start, and at the ring's start when `from` is left out. The reply's
/// `from` says where it started. Then come a size mark with the size in
/// effect there, the bytes, a size mark at each later resize, a `live` mark
/// where the ring ended at the time of opening, an `exit` mark after the
/// last byte, and the close, `done`. `cols` and `rows` resize a running
/// terminal: the last caller wins. Input is accepted while the process runs,
/// from at most `MAX_TERMINAL_CLIENTS` clients attached at once: one more
/// open of a running terminal is `conflict` until one closes its stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct OpenTerminal {
    pub id: TerminalId,
    #[serde(default)]
    pub start: Option<StartTerminal>,
    pub cols: u16,
    pub rows: u16,
    /// The terminal offset the caller has everything before.
    #[serde(default)]
    pub from: Option<Offset>,
    /// What the caller grants the core on this stream at once.
    pub credit: u32,
}

/// What a new terminal runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct StartTerminal {
    /// The open project whose folder it runs in; without one it runs in the
    /// person's home folder and belongs to no project.
    #[serde(default)]
    pub project: Option<ProjectId>,
    /// The program and its arguments, started directly with no shell around
    /// it; empty starts the person's login shell.
    #[serde(default, deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub argv: Vec<String>,
    /// By default the program's name.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub title: Option<String>,
    /// The agent started in this terminal, if any.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::within::<MAX_LINE, _, _>"
    )]
    pub agent: Option<String>,
}

/// `terminal.resize`: one size per terminal, the last caller's. It reaches
/// the process and becomes a size mark at the offset where it happened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ResizeTerminal {
    pub id: TerminalId,
    pub cols: u16,
    pub rows: u16,
}

/// `thought.changes`: the changes of a thought's worktree against the
/// commit it started from, committed on its branch or not. The reply lists
/// the files; the stream carries the diff, the whole or one file's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ReadChanges {
    pub id: ThoughtId,
    /// What the caller grants the core on the stream at once.
    pub credit: u32,
    /// One file's diff instead of the whole: a path the list names.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub path: Option<String>,
}

/// The reply of `thought.changes`: the files, and the stream of the diff
/// as `git diff` prints it, which ends once all of it is sent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Diff {
    pub stream: crate::frame::Opened,
    /// The files changed, by path, as many as fit a reply.
    pub files: Vec<ChangedFile>,
    /// Files changed that `files` leaves out.
    pub more: u32,
    /// Bytes of the diff. The stream carries at most [`MAX_DIFF`] of them.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
    /// The stream ends before the diff does.
    pub cut: bool,
}

/// Most bytes of a diff `thought.changes` streams.
pub const MAX_DIFF: usize = 4 << 20;

/// `file.read`: the bytes of a file inside a folder the person opened in
/// Align52, or inside a copy Align52 made of one, as a stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ReadFile {
    /// The file's whole path. Links on the way to it are followed before
    /// the rule is applied.
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub path: String,
    /// What the caller grants the core on the stream at once.
    pub credit: u32,
    /// The `stamp` of an earlier reply: when the file still has it, nothing
    /// is read and the reply has no stream. How a preview asks whether its
    /// file changed.
    #[serde(default, deserialize_with = "crate::within::<64, _, _>")]
    pub unless: Option<String>,
}

/// The reply of `file.read`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FileRead {
    /// The file's bytes from its first, which ends once all of them are
    /// sent, or at the cut. None when there is nothing to send: the file
    /// still has the stamp `unless` named, or it is of the kind `other`.
    pub stream: Option<crate::frame::Opened>,
    /// Bytes in the file.
    #[cfg_attr(test, ts(type = "number"))]
    pub size: u64,
    pub kind: crate::records::FileKind,
    /// For text of every kind (text, markdown, html, svg): how to decode it.
    pub encoding: Option<crate::records::Encoding>,
    /// The stream ends before the file does: text of more than
    /// [`MAX_FILE_TEXT`] bytes is cut there, between two characters.
    pub cut: bool,
    /// Changes whenever the file does: its size and when it was last
    /// written. To be handed back as `unless`.
    pub stamp: String,
}

/// The largest file `file.read` streams whole: an image or a PDF. A
/// larger one is refused, since half of one shows nothing. The core holds a
/// file it streams in memory until the client took it, four at a time at
/// most, so this bounds what previews can cost: 64 MiB. Screenshots, the
/// reports and the PDFs agents write are well below it; films are not, and
/// are opened in their own app.
pub const MAX_FILE: usize = 16 << 20;
/// Most bytes of a text file `file.read` streams, as 1.2 read: the rest is
/// cut, and the reply says so.
pub const MAX_FILE_TEXT: usize = 2 << 20;

/// `preview.open`: shows a file, or a web address of this machine, beside
/// a terminal. The same target beside the same terminal again is the
/// preview it already has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct OpenPreview {
    /// The terminal it is shown beside. A device names it; an agent's is
    /// the terminal of its token, and it may name no other.
    pub terminal: Option<TerminalId>,
    /// A path, whole, from `cwd` or from the home folder with `~/`; or a
    /// web address.
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub target: String,
    /// The folder a path that is not whole is taken from; without it, the
    /// folder the terminal started in.
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub cwd: Option<String>,
}

/// One file of a worktree's changes. A binary file counts no lines.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChangedFile {
    pub path: String,
    pub change: FileChange,
    pub insertions: Option<u32>,
    pub deletions: Option<u32>,
}

words! {
    /// `type`: a file became a link, or the reverse.
    pub enum FileChange { Added, Modified, Deleted, Type }
}

/// `terminal.runs`: what runs in a terminal, as the core sees it when asked,
/// which is when the person closes it; nothing watches it meanwhile.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Runs {
    pub state: RunState,
    /// What runs, by name, what has the terminal's foreground first: an
    /// agent's live session by its agent's name, a program by its command
    /// line, a job left in the background by its own.
    pub what: Vec<String>,
    /// The live session of an agent in it, idle or not.
    pub session: Option<SessionId>,
}

words! {
    /// `idle`: a shell with nothing running in it, waiting for a command;
    /// `running`: a program, a job or an agent's session (`what`); `ended`:
    /// its program exited; `unknown`: the system does not say.
    pub enum RunState { Idle, Running, Ended, Unknown }
}

/// `project.close`: no terminal starts in the project until `project.add`
/// names its folder again. With `stop`, its running terminals are stopped in
/// the same step, as `terminal.stop` does; without, they keep running.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CloseProject {
    pub id: ProjectId,
    #[serde(default)]
    pub stop: bool,
}

/// `dictation.start` (design §8): the caller records, and is the only one
/// that may finish the dictation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StartDictation {
    pub id: crate::ids::DictationId,
    pub target: crate::records::DictationTarget,
    /// The caller can transcribe by itself when no speech service is set up.
    pub local: bool,
}

/// The reply to `dictation.start`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Listening {
    /// Where the samples go, 16 kHz, one channel, signed 16-bit
    /// little-endian, when the core transcribes; none: the caller
    /// transcribes and reports with `dictation.report`.
    pub stream: Option<crate::frame::Opened>,
    /// The longest a recording lasts.
    pub seconds: u32,
}

/// `dictation.finish`: the recording is over. With `as: "text"` a
/// dictation started for a new thought ends as words only, as one started
/// with the `text` target does: the person let go and wants to read or
/// edit before sending, so nothing is captured and the words are in its
/// row once it is `heard`. It counts until the thought is captured: also
/// in a second finish while the words are still on their way.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FinishDictation {
    pub id: crate::ids::DictationId,
    #[serde(default, rename = "as")]
    pub words: Option<FinishAs>,
}

words! {
    /// What `dictation.finish` may turn a dictation into: only the words.
    pub enum FinishAs { Text }
}

/// `dictation.report`, from a recorder that transcribes: while recording,
/// the transcript so far and the level; once finished, the transcript.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ReportDictation {
    pub id: crate::ids::DictationId,
    #[serde(default, deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: Option<String>,
    /// 0 to 100.
    #[serde(default)]
    pub level: Option<u8>,
}

/// `key.set`: stores the key of a server in the system's credential
/// store. No call returns a key.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SetKey {
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub server: String,
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub key: String,
}

impl std::fmt::Debug for SetKey {
    /// Without the key, so that printing the arguments never shows it.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SetKey")
            .field("server", &self.server)
            .finish_non_exhaustive()
    }
}

/// `key.remove`: the server whose key goes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Server {
    #[serde(deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub server: String,
}

/// `speech.terms`: what a speech service is sent (design §8), for the
/// person to read before they consent with the `speech_by` preference.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SpeechTerms {
    /// What is sent, one line for each thing.
    pub sent: Vec<String>,
    /// What is added to the server's address: where it is sent.
    pub path: String,
    /// The longest recording, which is the most that is sent at once.
    pub seconds: u32,
}

/// `look.add`: a folder the person keeps projects in, or an agent's
/// history (`agent`), as a look; read at once unless `on` is false
/// (the person said "Not now"). The reply names the look, an older one
/// when that folder or agent has one already, which is then switched as
/// `on` says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct AddLook {
    pub id: LookId,
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub folder: Option<String>,
    #[serde(default, deserialize_with = "crate::within::<MAX_LINE, _, _>")]
    pub agent: Option<String>,
    #[serde(default)]
    pub on: Option<bool>,
}

/// `projects.offer`: what Align52 can look at, found by `stat` alone,
/// with nothing inside read: the agents whose history is on this machine
/// and the folders a person may keep projects in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Offer {
    pub agents: Vec<OfferedAgent>,
    pub places: Vec<OfferedPlace>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct OfferedAgent {
    /// By the id `agents.detect` lists.
    pub agent: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct OfferedPlace {
    /// Canonical.
    pub folder: String,
    /// The projects Align52 knows directly in it: a folder derived from
    /// them has some; one of the usual names (`~/projects`) may have none.
    pub projects: u32,
}

/// `projects.look`: every look that is on, read again; what it found is
/// in the `looks` and `cards` records.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Looked {
    /// The projects Align52 knows now, copies not counted.
    pub projects: u32,
    /// Milliseconds the looking took.
    pub ms: u32,
}

/// `projects.find`: the projects a text names or points at, the likeliest
/// first: by name as written, as speech writes it, and by the line about
/// each. With no text, the most recently used.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Find {
    #[serde(deserialize_with = "crate::within::<MAX_TEXT, _, _>")]
    pub text: String,
    /// At most 8; 3 without.
    #[serde(default)]
    pub limit: Option<u32>,
    /// `text` is a whole thought: the places its own words name or
    /// describe. Otherwise it is typed into a field to find a project: the
    /// projects whose names it matches.
    #[serde(default)]
    pub thought: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Finds {
    pub found: Vec<Found>,
}

/// One project `projects.find` found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Found {
    /// A workspace, or a project Align52 knows that is not open.
    pub to: Place,
    pub name: String,
    /// Its folder as a person reads it: `~/work/cuegrid`.
    pub folder: String,
    /// Why it is found, in a few words.
    pub why: String,
}
