//! The call table (design §1, §2): one match from a call's name to its
//! handler, and the one place a call is authorized.
//!
//! A package adds a call with one arm in [`handler`]. From then on `welcome`
//! lists it, and the protocol crate's access rule for it is checked before
//! it runs.

use crate::conn::{Link, Peer};
use crate::effects::{self, stored};
use crate::handshake::SUPPORTED;
use crate::serve::{BUILD, Core};
use crate::state::{self, Event};
use crate::store::AttemptKind;
use crate::{questions, records, terminal};
use align52_proto::call::{self, Call, Code, Error, Name};
use align52_proto::{
    AddProject, Agents, CallId, Control, CoreStatus, DetectAgents, DeviceId, Empty, Identity,
    Isolate, MAX_LINE, NO_SHARED_VERSION, Outcome, PrefValue, Project, ProjectId, ProjectKind, Ref,
    Reply, Request, Retire, Rev, TerminalId, When, json_len,
};
use serde_json::Value;
use std::path::PathBuf;
use std::rc::Rc;

/// Who made a call, as the handshake established it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Caller {
    /// A local peer with neither a device key nor a session token.
    Anonymous,
    Device(DeviceId),
    /// A session token: the terminal it was minted for.
    Session(TerminalId),
}

impl Caller {
    pub fn identity(self) -> Identity {
        match self {
            Caller::Anonymous => Identity::Anonymous,
            Caller::Device(_) => Identity::Device,
            Caller::Session(_) => Identity::Session,
        }
    }
}

/// What a handler is given.
pub struct Cx<'a> {
    pub core: &'a mut Core,
    /// The caller's connection. A handler that answers later keeps it and `id`.
    pub link: &'a Rc<Link>,
    pub who: Caller,
    pub id: CallId,
}

/// The reply to send now, or `None` from a handler that kept `cx.link` and
/// `cx.id` to send it later (a waiting `session.hook_prompt`); until then the call
/// counts toward the connection's pending calls.
pub type Handler = fn(&mut Cx, Value) -> Option<Control>;

/// The calls this build answers.
fn handler(name: Name) -> Option<Handler> {
    let handler: Handler = match name {
        Name::SettingsFolder => {
            |cx, args| later::<call::SettingsFolder>(cx, args, crate::plan::places::folder)
        }
        Name::SettingsShared => {
            |cx, args| now::<call::SettingsShared>(cx, args, crate::plan::places::shared)
        }
        Name::RemotePlaceSandbox => {
            |cx, args| later::<call::RemotePlaceSandbox>(cx, args, crate::sandbox::place::call)
        }
        Name::RemoteProjectUnbind => {
            |cx, args| now::<call::RemoteProjectUnbind>(cx, args, crate::plan::board::unbind)
        }
        Name::RemoteProjectBind => {
            |cx, args| now::<call::RemoteProjectBind>(cx, args, crate::plan::board::bind)
        }
        Name::RemoteBoardApply => {
            |cx, args| later::<call::RemoteBoardApply>(cx, args, crate::plan::board::apply)
        }
        Name::RemoteBoardAnchor => |cx, args| {
            ordered::<call::RemoteBoardAnchor, _>(cx, args, crate::plan::board::check_anchor)
        },
        Name::RemoteBoardTransfer => {
            |cx, args| later::<call::RemoteBoardTransfer>(cx, args, crate::plan::board::transfer)
        }
        Name::RemoteBoardPending => {
            |cx, args| later::<call::RemoteBoardPending>(cx, args, crate::plan::board::pending)
        }
        Name::RemoteBoardGive => {
            |cx, args| later::<call::RemoteBoardGive>(cx, args, crate::plan::board::give)
        }
        Name::HostBoardForward => return None,
        Name::SetupPlan => {
            |cx, args| later::<call::SetupPlan>(cx, args, crate::agents::setup::plan_call)
        }
        Name::SetupBring => {
            |cx, args| later::<call::SetupBring>(cx, args, crate::agents::setup::bring_call)
        }
        Name::FsList => |cx, args| {
            later::<call::FsList>(cx, args, |cx, args| {
                off_thread::<call::FsList, _>(
                    cx,
                    move || crate::folders::list(args),
                    |_, result| result,
                )
            })
        },
        Name::FsMkdir => |cx, args| {
            later::<call::FsMkdir>(cx, args, |cx, args| {
                off_thread::<call::FsMkdir, _>(
                    cx,
                    move || crate::folders::create(args),
                    |_, result| result,
                )
            })
        },
        #[cfg(unix)]
        Name::RemoteBind => |cx, args| later::<call::RemoteBind>(cx, args, crate::remote::bind),
        #[cfg(unix)]
        Name::RemoteKeyGrant => {
            |cx, args| now::<call::RemoteKeyGrant>(cx, args, crate::remote::grant)
        }
        #[cfg(unix)]
        Name::RemoteKeyInput => {
            |cx, args| now::<call::RemoteKeyInput>(cx, args, crate::remote::input)
        }
        #[cfg(unix)]
        Name::RemoteKeyOutput => {
            |cx, args| now::<call::RemoteKeyOutput>(cx, args, crate::remote::output)
        }
        Name::RemoteRemove => |cx, args| later::<call::RemoteRemove>(cx, args, crate::remove::call),
        #[cfg(unix)]
        Name::RemoteOpen => |cx, args| later::<call::RemoteOpen>(cx, args, crate::remote::open),
        #[cfg(unix)]
        Name::RemotePage => |cx, args| later::<call::RemotePage>(cx, args, crate::remote::page),
        #[cfg(not(unix))]
        Name::RemoteBind
        | Name::RemoteKeyGrant
        | Name::RemoteKeyInput
        | Name::RemoteKeyOutput
        | Name::RemoteOpen
        | Name::RemotePage => return None,
        Name::Sub => |cx, args| now::<call::Sub>(cx, args, records::sub),
        Name::Put => |cx, args| {
            let network = args
                .get("sandbox_network")
                .cloned()
                .map(serde_json::from_value::<align52_proto::SandboxNetwork>)
                .transpose();
            now::<call::Put>(cx, args, |cx, put| {
                records::put(
                    cx,
                    put,
                    network.map_err(|_| {
                        Error::new(Code::Invalid, "Choose a valid sandbox network.")
                    })?,
                )
            })
        },
        Name::Delete => |cx, args| now::<call::Delete>(cx, args, records::delete),
        Name::History => |cx, args| now::<call::History>(cx, args, records::history),
        Name::CoreStatus => |cx, args| now::<call::CoreStatus>(cx, args, status),
        Name::CoreRetire => |cx, args| now::<call::CoreRetire>(cx, args, retire),
        Name::DeviceRevoke => |cx, args| now::<call::DeviceRevoke>(cx, args, revoke),
        Name::ThoughtCapture => {
            |cx, args| now::<call::ThoughtCapture>(cx, args, |cx, c| capture(cx.core, c))
        }
        Name::RemoteAgentCapture => |cx, args| {
            now::<call::RemoteAgentCapture>(cx, args, |cx, start| {
                let [command] = start.commands.as_slice() else {
                    return Err(Error::new(
                        Code::Invalid,
                        "Choose one agent for the environment command.",
                    ));
                };
                if !crate::secrets::remote()
                    || !crate::agents::omits_environment()
                    || start.capture.session_id.is_some()
                    || start.capture.mode == Some(align52_proto::Mode::Note)
                    || start.capture.agent.as_ref() != Some(&command.agent)
                    || command.omitted
                {
                    return Err(Error::new(
                        Code::Invalid,
                        "Choose a new agent session on this environment.",
                    ));
                }
                let agent = crate::agents::find(&command.agent)
                    .ok_or_else(|| Error::new(Code::Invalid, "Choose an installed agent."))?;
                crate::agents::judge(agent, &command.command).map_err(|_| {
                    Error::new(Code::Invalid, "The environment start command is invalid.")
                })?;
                let id = start.capture.id;
                // Repeating a receipt cannot replace the first command, even during isolation.
                if effects::read(cx.core, |tx| tx.thought(id))?.is_some() {
                    return capture(cx.core, start.capture);
                }
                cx.core.environment_starts.insert(id, command.clone());
                let result = capture(cx.core, start.capture);
                if result.is_err() {
                    cx.core.environment_starts.remove(&id);
                }
                result
            })
        },
        Name::RemoteCapture => |cx, args| {
            now::<call::RemoteCapture>(cx, args, |cx, start| {
                validate_launch_commands(&start.commands, start.capture.agent.as_deref())?;
                capture_with(cx.core, start.capture, start.commands)
            })
        },
        Name::RemoteTerminal => |cx, args| {
            now::<call::RemoteTerminal>(cx, args, |cx, start| {
                let selected = start.terminal.start.as_ref().ok_or_else(|| {
                    Error::new(
                        Code::Invalid,
                        "The new terminal is missing its start settings.",
                    )
                })?;
                validate_launch_commands(&start.commands, selected.agent.as_deref())?;
                terminal::open(cx, start.terminal, &start.commands)
            })
        },
        Name::ThoughtStart => return None,
        Name::ThoughtStop => {
            |cx, args| event::<call::ThoughtStop>(cx, args, |r| Event::Stop { thought: r.id })
        }
        Name::ThoughtRetry => {
            |cx, args| event::<call::ThoughtRetry>(cx, args, |r| Event::Retry { thought: r.id })
        }
        Name::ThoughtSettle => |cx, args| effects::settle_call(cx, args, false),
        // Git race tests deliver a completed copy at a controlled instant.
        #[cfg(feature = "fixtures")]
        Name::FixtureCopyCompleted => |cx, args| effects::settle_call(cx, args, true),
        Name::ThoughtChanges => |cx, args| later::<call::ThoughtChanges>(cx, args, changes),
        Name::ThoughtRead => {
            |cx, args| event::<call::ThoughtRead>(cx, args, |r| Event::Read { thought: r.id })
        }
        Name::SessionEvent => {
            |cx, args| now::<call::SessionEvent>(cx, args, effects::session_event)
        }
        Name::SessionFullPermissions => |cx, args| {
            now::<call::SessionFullPermissions>(cx, args, crate::shim::full_permissions_call)
        },
        Name::SessionWriteHint => return None,
        Name::SessionAdopt => |cx, args| later::<call::SessionAdopt>(cx, args, crate::shim::adopt),
        Name::SessionSandbox => {
            |cx, args| now::<call::SessionSandbox>(cx, args, crate::sandbox::ask::ask)
        }
        Name::SessionSandboxDiff => {
            |cx, args| later::<call::SessionSandboxDiff>(cx, args, crate::sandbox::review::diff)
        }
        Name::SessionResume => {
            |cx, args| now::<call::SessionResume>(cx, args, terminal::resume_session)
        }
        Name::RouteHint
        | Name::RouteGuess
        | Name::RoutePreview
        | Name::RouteTerms
        | Name::PlacingsCount
        | Name::PlacingsClear => return None,
        Name::AgentsDetect => |cx, args| later::<call::AgentsDetect>(cx, args, detect),
        Name::AgentsUpdate => |cx, args| later::<call::AgentsUpdate>(cx, args, update),
        // The core makes this call; it never answers it.
        Name::ShimHold | Name::HostNotify => return None,
        Name::QuestionFocus => return None,
        Name::DictationStart => {
            |cx, args| now::<call::DictationStart>(cx, args, crate::speech::start)
        }
        Name::DictationReport => {
            |cx, args| now::<call::DictationReport>(cx, args, crate::speech::report)
        }
        Name::DictationFinish => {
            |cx, args| now::<call::DictationFinish>(cx, args, crate::speech::finish)
        }
        Name::DictationCancel => {
            |cx, args| now::<call::DictationCancel>(cx, args, crate::speech::cancel)
        }
        Name::SpeechTerms => |cx, args| now::<call::SpeechTerms>(cx, args, crate::speech::terms),
        Name::KeySet => |cx, args| later::<call::KeySet>(cx, args, crate::speech::set_key),
        Name::KeyRemove => |cx, args| later::<call::KeyRemove>(cx, args, crate::speech::remove_key),
        Name::ProjectAdd => |cx, args| later::<call::ProjectAdd>(cx, args, add_project),
        Name::ProjectScan => return None,
        Name::ProjectClose => {
            |cx, args| now::<call::ProjectClose>(cx, args, terminal::close_project)
        }
        Name::PagesTakeBack => {
            |cx, args| now::<call::PagesTakeBack>(cx, args, crate::plan::take_back)
        }
        Name::AgentsUsage => |cx, args| now::<call::AgentsUsage>(cx, args, crate::usage::usage),
        Name::UsageRead => |cx, args| ordered::<call::UsageRead, _>(cx, args, crate::usage::view),
        Name::UsageExport => {
            |cx, args| ordered::<call::UsageExport, _>(cx, args, crate::usage::export)
        }
        Name::UsageKeep => |cx, args| now::<call::UsageKeep>(cx, args, crate::usage::keep),
        Name::ProjectStartup => |cx, args| now::<call::ProjectStartup>(cx, args, startup_project),
        Name::PagesList => {
            |cx, args| later::<call::PagesList>(cx, args, crate::plan::pages::service::list)
        }
        Name::PagesGive => |cx, args| later::<call::PagesGive>(cx, args, crate::shim::give_page),
        Name::PagePublication => {
            |cx, args| later::<call::PagePublication>(cx, args, crate::plan::pages::publish::apply)
        }
        Name::PagesRunReceipt => |cx, args| {
            now::<call::PagesRunReceipt>(cx, args, crate::plan::pages::service::run_receipt)
        },
        Name::PagesCell => {
            |cx, args| later::<call::PagesCell>(cx, args, crate::plan::pages::run::cell)
        }
        Name::PagesAnchorNotes => |cx, args| {
            ordered::<call::PagesAnchorNotes, _>(
                cx,
                args,
                crate::plan::pages::service::prepare_notes,
            )
        },
        Name::PagesContent => {
            |cx, args| later::<call::PagesContent>(cx, args, crate::plan::pages::service::content)
        }
        Name::PagesEdit => {
            |cx, args| now::<call::PagesEdit>(cx, args, crate::plan::pages::service::edit)
        }
        Name::PagesUpload => {
            |cx, args| now::<call::PagesUpload>(cx, args, crate::plan::pages::service::upload)
        }
        Name::PagesAnswerRead => |cx, args| {
            later::<call::PagesAnswerRead>(cx, args, crate::plan::pages::answers::read_call)
        },
        Name::PagesAnswer => {
            |cx, args| now::<call::PagesAnswer>(cx, args, crate::plan::pages::answers::edit_call)
        }
        Name::PagesAnswerSketch => |cx, args| {
            later::<call::PagesAnswerSketch>(cx, args, crate::plan::pages::answers::sketch_call)
        },
        Name::PagesRecord => {
            |cx, args| later::<call::PagesRecord>(cx, args, crate::plan::record::read)
        }
        Name::SessionPageHook => {
            |cx, args| now::<call::SessionPageHook>(cx, args, crate::plan_runs::answer)
        }
        Name::SessionUsage => |cx, args| now::<call::SessionUsage>(cx, args, crate::usage::report),
        Name::SessionTurnUsage => {
            |cx, args| now::<call::SessionTurnUsage>(cx, args, crate::usage::turn)
        }
        Name::SettingsProject => {
            |cx, args| now::<call::SettingsProject>(cx, args, crate::plan::settings)
        }
        Name::LookAdd | Name::ProjectsOffer | Name::ProjectsLook | Name::ProjectsFind => {
            return None;
        }
        Name::TerminalOpen => {
            |cx, args| now::<call::TerminalOpen>(cx, args, |cx, open| terminal::open(cx, open, &[]))
        }
        Name::TerminalResize => |cx, args| now::<call::TerminalResize>(cx, args, terminal::resize),
        Name::TerminalStop => |cx, args| now::<call::TerminalStop>(cx, args, terminal::stop_call),
        Name::TerminalRuns => |cx, args| now::<call::TerminalRuns>(cx, args, terminal::runs_call),
        Name::FileRead => |cx, args| later::<call::FileRead>(cx, args, read_file),
        Name::PreviewOpen => |cx, args| later::<call::PreviewOpen>(cx, args, open_preview),
        #[cfg(feature = "fixtures")]
        Name::FixtureStream => {
            |cx, args| now::<call::FixtureStream>(cx, args, crate::stream::fixture)
        }
        #[cfg(feature = "fixtures")]
        Name::FixtureScript => |cx, args| now::<call::FixtureScript>(cx, args, effects::script),
        #[cfg(feature = "fixtures")]
        Name::FixtureClock => |cx, args| now::<call::FixtureClock>(cx, args, effects::clock),
        #[cfg(feature = "fixtures")]
        Name::FixtureRecords => |cx, args| now::<call::FixtureRecords>(cx, args, records::fixture),
        #[cfg(feature = "fixtures")]
        Name::FixtureUsage => {
            |cx, args| now::<call::FixtureUsage>(cx, args, crate::usage::stats::fixture)
        }
        #[cfg(not(feature = "fixtures"))]
        _ => return None,
    };
    Some(handler)
}

/// All that works without a shared version (design §2).
const BOOTSTRAP: [Name; 2] = [Name::CoreStatus, Name::CoreRetire];

fn offered(name: Name, v: u32) -> bool {
    if matches!(
        name,
        Name::RemoteProjectBind
            | Name::RemoteProjectUnbind
            | Name::RemoteBoardPending
            | Name::RemoteBoardApply
            | Name::RemoteBoardGive
            | Name::RemoteBoardTransfer
            | Name::RemoteBoardAnchor
    ) {
        return v != NO_SHARED_VERSION;
    }
    if matches!(name, Name::FsList | Name::FsMkdir) && !crate::secrets::remote_service() {
        return false;
    }
    if name.as_str().starts_with("remote.") && !crate::secrets::remote() {
        return false;
    }
    v != NO_SHARED_VERSION || BOOTSTRAP.contains(&name)
}

/// Who may make a call: who its access names, except that with no shared
/// version the bootstrap calls are anyone's (`bootstrap.rs`).
fn permitted(name: Name, peer: &Peer) -> bool {
    name.access().permits(peer.who.identity())
        || (peer.v == NO_SHARED_VERSION && BOOTSTRAP.contains(&name))
}

/// What `welcome` lists: the calls this build answers at version `v`.
pub fn supported(v: u32) -> Vec<String> {
    let names = Name::ALL.iter().copied();
    names
        .filter(|&n| offered(n, v) && handler(n).is_some())
        .map(|n| n.as_str().to_owned())
        .collect()
}

/// Answers one call. Authorization happens here, before any handler runs,
/// and nowhere else.
pub fn call(core: &mut Core, link: &Rc<Link>, peer: Peer, request: Request) {
    let Request { id, name, args } = request;
    let parsed = Name::parse(&name);
    let label = match parsed {
        Some(Name::SessionPageHook) => match args.get("kind").and_then(Value::as_str) {
            Some("page_begin") => "page_begin",
            Some("page_shell_begin") => "page_shell_begin",
            Some("page_shell_end") => "page_shell_end",
            Some("page_writes") => "page_writes",
            Some("page_end") => "page_end",
            Some("start") => "session.start",
            _ => "session.page_hook",
        },
        Some(n) => n.as_str(),
        None => "unknown",
    };
    crate::serve::slow::label(label);
    let reply = match parsed.filter(|&n| offered(n, peer.v)) {
        None => Some(refuse(id, Code::Unknown, format!("no call {name}"))),
        Some(n) if !permitted(n, &peer) => Some(refuse(
            id,
            Code::Denied,
            format!("{name} is not for this caller"),
        )),
        Some(Name::KeySet | Name::KeyRemove) if crate::secrets::remote() => Some(refuse(
            id,
            Code::Denied,
            "Manage credentials on the connected laptop.".into(),
        )),
        Some(n) => match handler(n) {
            None => Some(refuse(
                id,
                Code::Unknown,
                format!("{name} is not in this build"),
            )),
            Some(handler) => {
                let who = peer.who;
                crate::plan::board::route(
                    &mut Cx {
                        core,
                        link,
                        who,
                        id,
                    },
                    n,
                    args,
                    handler,
                )
            }
        },
    };
    if let Some(reply) = reply {
        link.send(&reply);
    }
}

fn refuse(id: CallId, code: Code, message: String) -> Control {
    let outcome = Outcome::Err(Error::new(code, message));
    Control::Reply(Reply { id, outcome })
}

/// Runs a handler that answers at once.
fn now<C: Call>(
    cx: &mut Cx,
    args: Value,
    handler: impl FnOnce(&mut Cx, C::Args) -> Result<C::Result, Error>,
) -> Option<Control> {
    let result = C::args(args).and_then(|args| handler(cx, args));
    Some(C::reply(cx.id, result))
}

fn startup_project(
    cx: &mut Cx,
    args: align52_proto::StartupProject,
) -> Result<Option<ProjectId>, Error> {
    let projects = effects::read(cx.core, |tx| tx.projects())?;
    Ok(projects
        .iter()
        .filter(|p| p.open && p.kind == ProjectKind::Folder)
        .max_by_key(|p| (Some(p.id) == args.last, p.id))
        .map(|p| p.id))
}

/// Runs a handler that may answer later, as [`off_thread`] does.
fn later<C: Call>(
    cx: &mut Cx,
    args: Value,
    handler: fn(&mut Cx, C::Args) -> Option<Control>,
) -> Option<Control> {
    match C::args(args) {
        Ok(args) => handler(cx, args),
        Err(e) => Some(C::reply(cx.id, Err(e))),
    }
}

/// Keep the synchronous dispatch boundary for large read-only answers.
/// Authentication and capture of live inputs happen before yielding.
fn ordered<C: Call, F>(
    cx: &mut Cx,
    args: Value,
    prepare: impl FnOnce(&mut Cx, C::Args) -> Result<F, Error>,
) -> Option<Control>
where
    F: FnOnce(&dyn Fn() -> bool) -> Result<C::Result, Error> + Send + 'static,
{
    match C::args(args).and_then(|a| prepare(cx, a)) {
        Err(e) => Some(C::reply(cx.id, Err(e))),
        Ok(work) => {
            cx.link.ordered::<C>(cx.id, true, work);
            None
        }
    }
}

/// Folder checks running at once.
const CHECKS: usize = 4;

/// Answers a call that needs the file system: `look` runs on a short-lived
/// thread, since a folder on a stalled network mount blocks for as long as
/// the system lets it, and `then` answers on the core's thread once it
/// reports. With [`CHECKS`] running, the call is refused.
pub(crate) fn off_thread<C: Call, T: Send + 'static>(
    cx: &mut Cx,
    look: impl FnOnce() -> T + Send + 'static,
    then: impl FnOnce(&mut Core, T) -> Result<C::Result, Error> + 'static,
) -> Option<Control> {
    if cx.core.checks == CHECKS {
        let busy = Error::new(Code::Failed, "too many checks are running");
        return Some(C::reply(cx.id, Err(busy)));
    }
    cx.core.checks += 1;
    let (link, id) = (cx.link.clone(), cx.id);
    aside(cx.core, look, move |core, found| {
        core.checks -= 1;
        let lost = || Error::new(Code::Failed, "the folder check ended without an answer");
        let result = found.ok_or_else(lost).and_then(|found| then(core, found));
        link.send(&C::reply(id, result));
    });
    None
}

/// Runs `work` on a short-lived thread, since the file system may block
/// for as long as the system lets it (a stalled network mount), and then
/// `then` on the core's thread with what it returned, or with nothing when
/// the thread ended without an answer. The folder checks, a launch's search
/// for its program and the saving of a terminal's history run so. In a
/// build with the test fixtures `--check-ms` has each wait first.
pub fn aside<T: Send + 'static>(
    core: &Core,
    work: impl FnOnce() -> T + Send + 'static,
    then: impl FnOnce(&mut Core, Option<T>) + 'static,
) {
    #[cfg(feature = "fixtures")]
    let slow = core.fixture_check;
    let (found, report) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        #[cfg(feature = "fixtures")]
        std::thread::sleep(slow);
        let _ = found.send(work());
    });
    let me = core.me.clone();
    crate::serve::slow::spawn("worker.reply", async move {
        let found = report.await.ok();
        let Some(core) = me.upgrade() else { return };
        then(&mut core.borrow_mut(), found);
    });
}

/// The host attaches launch settings only to device calls starting work. Discard
/// them before decoding the public call or hashing a persisted attempt.
fn validate_launch_commands(
    commands: &[crate::store::LaunchCommand],
    selected: Option<&str>,
) -> Result<(), Error> {
    let invalid = || Error::new(Code::Invalid, "The laptop start command is invalid.");
    if commands.len() > crate::agents::all().len() {
        return Err(invalid());
    }
    for (i, c) in commands.iter().enumerate() {
        let adapter = crate::agents::find(&c.agent).ok_or_else(invalid)?;
        let words = crate::agents::judge(adapter, &c.command).map_err(|_| invalid())?;
        if commands[..i].iter().any(|a| a.agent == c.agent)
            || selected.is_some_and(|id| id != c.agent)
            || (!crate::agents::command_parts(&words).0.is_empty()
                && (crate::agents::omits_environment()
                    || selected.is_none() && commands.len() != 1))
        {
            return Err(invalid());
        }
        crate::agents::check_sandbox_command(
            &words,
            std::env::var("ALIGN52_SANDBOX_NETWORK").ok().as_deref(),
        )
        .map_err(|why| Error::new(Code::Invalid, why))?;
    }
    Ok(())
}

/// `thought.capture`, naming the agent a new run of the thought would use:
/// the one the capture names, else the one `fixture.script` names in a
/// fixtures build, else the last session’s agent, else the registry's first.
/// An earlier session naming an agent this build lacks is passed over. A
/// dictation's transcript is captured here too (design §8).
pub fn capture(core: &mut Core, capture: align52_proto::Capture) -> Result<(), Error> {
    capture_with(core, capture, vec![])
}

fn capture_with(
    core: &mut Core,
    capture: align52_proto::Capture,
    commands: Vec<crate::store::LaunchCommand>,
) -> Result<(), Error> {
    check_capture(core, &capture, &commands)?;
    // The destination owns its Scratch folder. It may have been cleared since
    // the store was seeded, including while a remote service stayed running.
    if let Some(id) = capture.project_id
        && let Some(p) = effects::read(core, |tx| tx.project(id))?
        && p.kind == ProjectKind::Scratch
    {
        std::fs::create_dir_all(p.folder)
            .map_err(|e| Error::new(Code::Failed, format!("Cannot open Scratch: {e}")))?;
    }
    let preferred = effects::read(core, |tx| tx.last_agent())?
        .filter(|name| crate::agents::live(name).is_some());
    let agent = (capture.agent.clone())
        .or_else(|| core.seams.agent())
        .or(preferred)
        .unwrap_or_else(|| crate::agents::all()[0].id().into());
    if capture.session_id.is_none()
        && let Some(effort) = capture.effort.as_deref()
        && let Some(adapter) = crate::agents::find(&agent)
    {
        let choices = core.detected(&agent).and_then(|h| h.choices.as_ref());
        crate::agents::choices::validate_effort(adapter, choices, capture.model.as_deref(), effort)
            .map_err(|why| Error::new(Code::Invalid, why))?;
    }
    look(core, &agent);
    let id = capture.id;
    effects::call_with(
        core,
        "thought.capture",
        Event::Capture { capture, agent },
        |tx| {
            if !commands.is_empty() && tx.thought(id)?.is_none() {
                tx.save_launch_commands("thought", id.uuid(), &commands)?;
            }
            Ok(())
        },
    )
}

/// Whether a capture names an agent this core has, which is neither
/// missing nor signed out as far as detection knows, and a model an agent
/// can be given. The agent a capture names is the one that runs it or
/// nobody: it is refused here rather than run by another.
pub fn check(core: &Core, capture: &align52_proto::Capture) -> Result<(), Error> {
    check_capture(core, capture, &[])
}

fn check_capture(
    core: &Core,
    capture: &align52_proto::Capture,
    commands: &[crate::store::LaunchCommand],
) -> Result<(), Error> {
    let invalid = |why: String| Error::new(Code::Invalid, why);
    if capture.card_id.is_some() {
        return Err(invalid("Choose an open project.".into()));
    }
    if let Some(name) = &capture.agent {
        let agent = crate::agents::find(name)
            .ok_or_else(|| invalid(format!("Align52 has no agent {name}")))?;
        // A follow-up keeps its session's agent, whatever the capture names.
        if capture.session_id.is_none() {
            crate::agents::usable(
                agent,
                core.detected(name)
                    .filter(|_| !commands.iter().any(|c| &c.agent == name)),
            )
            .map_err(|why| Error::new(Code::Failed, why))?;
        }
    }
    if let Some(model) = &capture.model {
        // As 1.2 checked a model: a word an agent takes as its value, never as a flag.
        let fits = !model.is_empty() && model.len() <= 250 && !model.starts_with('-');
        if !fits || model.chars().any(char::is_control) {
            return Err(invalid(
                "a model is 1 to 250 characters, none a control, not starting with -".into(),
            ));
        }
    }
    if let Some(effort) = &capture.effort {
        let fits = !effort.is_empty() && effort.len() <= 64 && !effort.starts_with('-');
        if !fits || effort.chars().any(char::is_control) {
            return Err(invalid(
                "an effort is 1 to 64 characters, none a control, not starting with -".into(),
            ));
        }
    }
    Ok(())
}

fn event<C: Call<Result = ()>>(
    cx: &mut Cx,
    args: Value,
    event: fn(C::Args) -> Event,
) -> Option<Control> {
    let name = C::NAME.as_str();
    let result = C::args(args).and_then(|args| effects::call(cx.core, name, event(args)));
    Some(C::reply(cx.id, result))
}

fn status(cx: &mut Cx, _: Empty) -> Result<CoreStatus, Error> {
    Ok(CoreStatus {
        build: BUILD.to_owned(),
        v: SUPPORTED,
        terminals: cx.core.terminals(),
        terminal_set: Some(cx.core.terminals.identity()),
    })
}

/// `now` stops the terminals and exits once the reply is written; `idle`
/// once no terminal is alive, whoever is connected (design §3).
fn retire(cx: &mut Cx, args: Retire) -> Result<(), Error> {
    if args.when == When::Now
        && args
            .expected_terminal_set
            .as_ref()
            .is_some_and(|seen| seen != &cx.core.terminals.identity())
    {
        return Err(Error::new(
            Code::Conflict,
            "The running sessions changed. Review the sessions before restarting Align52.",
        ));
    }
    if cx.core.retire != Some(When::Now) {
        cx.core.retire = Some(args.when);
    }
    let _ = args.relaunch;
    questions::refresh(cx.core);
    cx.core.events.notify_one();
    Ok(())
}

/// Marks the device revoked and drops its connections at once.
fn revoke(cx: &mut Cx, args: Ref<DeviceId>) -> Result<(), Error> {
    let failed = |e: crate::store::Error| Error::new(Code::Failed, e.to_string());
    let mut tx = cx.core.store.begin().map_err(failed)?;
    let Some((mut device, _)) = tx.device(args.id).map_err(failed)? else {
        return Err(Error::new(Code::Gone, "no such device"));
    };
    if !device.revoked {
        device.revoked = true;
        tx.update_device(&device).map_err(failed)?;
    }
    let change = tx.commit().map_err(failed)?;
    cx.core.publish(change);
    let revoked = Caller::Device(args.id);
    for link in &cx.core.links {
        if link.peer().is_some_and(|p| p.who == revoked) {
            link.close(false);
        }
    }
    Ok(())
}

/// `project.add`: the project that holds the folder, added now unless one
/// does already. The client's id makes it idempotent: the same id for
/// another folder is `conflict`.
fn add_project(cx: &mut Cx, args: AddProject) -> Option<Control> {
    let folder = args.folder.clone();
    let create = args.create;
    let look = move || {
        // A new project the person said yes to: its folder first, inside
        // one that is there, as a folder panel makes one. One that cannot be
        // made says where and why; one there already is that folder.
        let made = match create.then(|| std::fs::create_dir(&folder)) {
            Some(Ok(())) => Ok(true),
            Some(Err(e)) if e.kind() != std::io::ErrorKind::AlreadyExists => {
                Err(format!("Align52 could not make the folder {folder}: {e}"))
            }
            _ => Ok(false),
        };
        // The folder as a person knows it: canonical, and on Windows without
        // the `\\?\` a canonical path begins with there, which no person
        // types and few programs take. It is the path the pages show, the
        // one a terminal starts in and the one agents are told.
        let path = std::fs::canonicalize(folder)
            .ok()
            .filter(|path| path.is_dir())
            .map(crate::terminal::folder);
        let git = path.as_ref().is_some_and(|path| path.join(".git").exists());
        (path, git, made)
    };
    off_thread::<call::ProjectAdd, _>(cx, look, |core, (path, git, made)| {
        let made = made.map_err(|why| Error::new(Code::Failed, why))?;
        let project = add_found(core, args, (path, git))?;
        // Made here for a task: Undo takes it back while it is still empty.
        if made && !core.seams.made.contains(&project) {
            core.seams.made.push(project);
        }
        if let Ok(Some(row)) = effects::read(core, |tx| tx.project(project)) {
            crate::plan::watch::existing(core, &row);
        }
        Ok(project)
    })
}

/// Adds the project once its folder was looked at.
fn add_found(
    core: &mut Core,
    args: AddProject,
    (path, git): (Option<PathBuf>, bool),
) -> Result<ProjectId, Error> {
    let invalid = |why: String| Error::new(Code::Invalid, why);
    let path = path.ok_or_else(|| invalid(format!("{} is not a folder", args.folder)))?;
    let folder = (path.to_str())
        .ok_or_else(|| invalid("the folder's path is not text".into()))?
        .to_owned();
    // Its canonical form may be longer than what was given.
    if json_len(&folder) > MAX_LINE {
        return Err(invalid(format!(
            "{folder} is a longer path than a folder may have"
        )));
    }
    let name = (args.name.clone())
        .or_else(|| Some(path.file_name()?.to_string_lossy().into_owned()))
        .unwrap_or_else(|| folder.clone());
    let now = core.seams.now();
    effects::write(core, |tx| {
        // The id first: the same id with other arguments is a conflict even
        // when another project holds the folder.
        let kind = AttemptKind::Project(args.id);
        match state::create(tx, now, kind, &args) {
            Ok(None) => {}
            Ok(Some(record)) => tx.insert_attempt(&record).map_err(stored)?,
            Err(state::Error::Store(e)) => return Err(stored(e)),
            Err(e) => return Err(Error::new(Code::Conflict, e.to_string())),
        }
        // A project made otherwise, such as the scratch, keeps its folder.
        match tx.project(args.id).map_err(stored)? {
            Some(p) if p.folder == folder => return reopen(tx, p),
            Some(_) => {
                let why = "the id was used for another folder";
                return Err(Error::new(Code::Conflict, why));
            }
            None => {}
        }
        if let Some(p) = tx.project_by_folder(&folder).map_err(stored)? {
            return reopen(tx, p);
        }
        // Carry over the working folder choice from the discovered card.
        let card = tx.card_by_folder(&folder).map_err(stored)?;
        let project = Project {
            id: args.id,
            rev: Rev::ZERO,
            name,
            folder,
            kind: ProjectKind::Folder,
            color: String::new(),
            git,
            isolate: card.map_or(Isolate::Busy, |c| c.isolate),
            sandbox_images: Vec::new(),
            sandbox_network: None,
            open: true,
            available: true,
        };
        tx.insert_project(&project).map_err(stored)?;
        Ok(args.id)
    })
}

/// Adding a project closed with `project.close` opens it again.
fn reopen(tx: &mut crate::store::Tx, mut p: Project) -> Result<ProjectId, Error> {
    if !p.open {
        p.open = true;
        tx.update_project(&p).map_err(stored)?;
    }
    Ok(p.id)
}

/// Diffs held by open `thought.changes` and `session.sandbox_diff` streams at
/// once, each at most `MAX_DIFF` bytes: what they may hold together is bounded.
pub(crate) const DIFFS: usize = 4;

/// `thought.changes`: the changes of a thought's worktree not settled yet,
/// read off the core's thread as a folder check is: the files in the reply,
/// as many as fit it, and the diff as a stream.
fn changes(cx: &mut Cx, args: align52_proto::ReadChanges) -> Option<Control> {
    let found = effects::read(cx.core, |tx| {
        let Some(t) = tx.thought(args.id)? else {
            return Ok(None);
        };
        let open = |w: &align52_proto::Workdir| {
            matches!(
                w.changes,
                align52_proto::Changes::Clean
                    | align52_proto::Changes::Pending
                    | align52_proto::Changes::Kept
            )
        };
        let project = t.project_id.map(|p| tx.project(p)).transpose()?.flatten();
        Ok(project.zip(t.workdir.filter(open)))
    });
    let (project, workdir) = match found {
        Ok(Some(found)) => found,
        Ok(None) => {
            let gone = "The task has no working copy or kept result to review.";
            return Some(call::ThoughtChanges::reply(
                cx.id,
                Err(Error::new(Code::Gone, gone)),
            ));
        }
        Err(e) => return Some(call::ThoughtChanges::reply(cx.id, Err(e))),
    };
    if cx.core.diffs.get() >= DIFFS {
        let busy = Error::new(
            Code::Failed,
            "too many diffs are being sent; try again soon",
        );
        return Some(call::ThoughtChanges::reply(cx.id, Err(busy)));
    }
    let data = cx.core.terminals.data().to_owned();
    let repo = PathBuf::from(project.folder);
    let (link, path, credit) = (cx.link.clone(), args.path, args.credit);
    let only = path.clone();
    let look = move || {
        let git = crate::isolate::Git::new(&data, Vec::new())?;
        git.list(&repo, &workdir, Some(only.as_deref()))
    };
    off_thread::<call::ThoughtChanges, _>(cx, look, move |core, listed| {
        let listed = listed.map_err(|e| Error::new(Code::Failed, e))?;
        let cut = listed.size > listed.diff.len() as u64;
        let mut files = listed.files;
        let mut room = MAX_LINE * 32;
        let fit = files.iter().take_while(|f| {
            room = room.saturating_sub(json_len(f));
            room > 0
        });
        let fit = fit.count();
        let more = (files.len() - fit) as u32;
        files.truncate(fit);
        let stream = crate::stream::bytes(&link, credit, listed.diff, &core.diffs)?;
        Ok(align52_proto::Diff {
            stream,
            files,
            more,
            size: listed.size,
            cut,
        })
    })
}

/// Files `file.read` holds at once, each at most `MAX_FILE` bytes: those
/// being read and those a stream still has to send.
const FILES: usize = 4;

/// Where Align52 reads files, shows them and opens them: the folders the
/// person opened, and the copies Align52 made of them for its runs.
fn roots(core: &mut Core) -> Result<Vec<PathBuf>, Error> {
    let folders = effects::read(core, |tx| tx.folders())?;
    let mut roots: Vec<PathBuf> = folders.into_iter().map(PathBuf::from).collect();
    roots.push(core.terminals.data().join(crate::isolate::FOLDER));
    Ok(roots)
}

/// `file.read`: a file's bytes as a stream, read off the core's thread as
/// a folder check is, under the one rule of what may be read (design §12).
fn read_file(cx: &mut Cx, args: align52_proto::ReadFile) -> Option<Control> {
    let refuse = |e| Some(call::FileRead::reply(cx.id, Err(e)));
    if cx.core.files.get() >= FILES {
        let busy = "too many files are being sent; try again soon";
        return refuse(Error::new(Code::Failed, busy));
    }
    let roots = match roots(cx.core) {
        Ok(roots) => roots,
        Err(e) => return refuse(e),
    };
    let files = cx.core.files.clone();
    files.set(files.get() + 1);
    let (link, credit) = (cx.link.clone(), args.credit);
    let mut roots = roots;
    roots.push(cx.core.terminals.data().join("package-pictures"));
    let look = move || crate::files::read(&args.path, &roots, args.unless.as_deref());
    let refused = off_thread::<call::FileRead, _>(cx, look, move |core, found| {
        // The read is over: from here its stream counts what it holds.
        core.files.set(core.files.get() - 1);
        let found = found?;
        let bytes = |bytes| crate::stream::bytes(&link, credit, bytes, &core.files);
        Ok(align52_proto::FileRead {
            stream: found.bytes.map(bytes).transpose()?,
            size: found.size,
            kind: found.kind,
            encoding: found.encoding,
            cut: found.cut,
            stamp: found.stamp,
        })
    });
    // Nothing was read: too many checks were running.
    if refused.is_some() {
        files.set(files.get() - 1);
    }
    refused
}

/// `preview.open`: a file or a web address of this machine shown beside
/// a terminal, the device's choice or the agent's own. What may be shown
/// is decided here, never by the caller: a web address only when it is
/// this machine's, a path only when it is a file inside a folder the
/// person opened (design §12).
fn open_preview(cx: &mut Cx, args: align52_proto::OpenPreview) -> Option<Control> {
    use align52_proto::{PreviewBy, PreviewKind, Web};
    let refuse =
        |code, why: &str| Some(call::PreviewOpen::reply(cx.id, Err(Error::new(code, why))));
    let (terminal, by) = match (cx.who, args.terminal) {
        (Caller::Session(own), None) => (own, PreviewBy::Agent),
        (Caller::Session(own), Some(named)) if named == own => (own, PreviewBy::Agent),
        (Caller::Session(_), Some(_)) => {
            let why = "an agent shows a preview beside its own terminal only";
            return refuse(Code::Denied, why);
        }
        (_, Some(named)) => (named, PreviewBy::Person),
        (_, None) => {
            let why = "preview.open needs the terminal the preview is shown beside";
            return refuse(Code::Invalid, why);
        }
    };
    let target = args.target;
    match align52_proto::web(&target) {
        Web::No => {}
        Web::Local => {
            // Its host and port: what stands between the scheme and the path.
            let from = target.find("://").map_or(0, |at| at + 3);
            let title = target[from..]
                .split(['/', '?', '#'])
                .next()
                .unwrap_or_default();
            let shown = (PreviewKind::Web, target.clone(), title.to_owned());
            let opened = opened(cx.core, terminal, shown, by);
            return Some(call::PreviewOpen::reply(cx.id, opened));
        }
        Web::Remote => {
            let why =
                "A preview shows web addresses of this machine only: this one opens in the browser";
            return refuse(Code::Invalid, why);
        }
        Web::Broken => return refuse(Code::Invalid, "That is not a web address Align52 can show"),
    }
    let found = effects::read(cx.core, |tx| tx.terminal(terminal));
    let cwd = match found {
        Ok(Some(t)) => args.cwd.unwrap_or(t.cwd),
        Ok(None) => return refuse(Code::Gone, "no such terminal"),
        Err(e) => return Some(call::PreviewOpen::reply(cx.id, Err(e))),
    };
    let roots = match roots(cx.core) {
        Ok(roots) => roots,
        Err(e) => return Some(call::PreviewOpen::reply(cx.id, Err(e))),
    };
    off_thread::<call::PreviewOpen, _>(
        cx,
        move || crate::files::resolve(&target, Some(&cwd), &roots),
        move |core, found| {
            let path = found?;
            let title = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| Error::new(Code::Invalid, "The file name is not text."))?;
            opened(
                core,
                terminal,
                (
                    PreviewKind::File,
                    path.to_string_lossy().into_owned(),
                    title.into(),
                ),
                by,
            )
        },
    )
}

/// Writes the preview once its target is one that may be shown.
pub(crate) fn opened(
    core: &mut Core,
    terminal: TerminalId,
    shown: (align52_proto::PreviewKind, String, String),
    by: align52_proto::PreviewBy,
) -> Result<align52_proto::PreviewId, Error> {
    let now = core.seams.now();
    effects::write(core, |tx| {
        state::preview(tx, now, terminal, shown, by).map_err(|e| match e {
            state::Error::Store(e) => stored(e),
            state::Error::Gone => Error::new(Code::Gone, "no such terminal"),
            state::Error::Conflict(why) => Error::new(Code::Conflict, why),
            e => Error::new(Code::Failed, e.to_string()),
        })
    })
}

/// `agents.detect`: each agent asked for, or every one, as its own commands
/// find it, each agent on a thread of its own; with `unchecked`, only those
/// whose commands this core has not run yet. What it finds goes to the
/// `agents` collection, and the reply is the rows of the agents asked for.
fn detect(cx: &mut Cx, args: DetectAgents) -> Option<Control> {
    let all = crate::agents::all();
    let named: Vec<_> = match &args.agents {
        // Those it lists: in a build with the test fixtures not the real ones.
        None => crate::agents::at_start(),
        Some(names) => {
            let found: Option<Vec<_>> = names.iter().map(|n| crate::agents::live(n)).collect();
            let Some(found) = found else {
                let e = Error::new(
                    Code::Invalid,
                    "agents.detect names an agent Align52 does not have",
                );
                return Some(call::AgentsDetect::reply(cx.id, Err(e)));
            };
            found
        }
    };
    let looked = &mut cx.core.looked;
    let mut asked = named.clone();
    asked.retain(|a| !(args.unchecked && looked.contains(&a.id())));
    looked.extend(asked.iter().map(|a| a.id()));
    let refresh_named = named.clone();
    let before: Vec<_> = (named.iter())
        .filter(|a| !asked.iter().any(|b| b.id() == a.id()))
        .copied()
        .collect();
    replaced(cx.core, before);
    let rows = move |core: &Core| -> Vec<_> {
        let named = |id: &str| named.iter().any(|a| a.id() == id);
        let rows = all.iter().filter_map(|a| core.detected(a.id()));
        rows.filter(|row| named(&row.id)).cloned().collect()
    };
    if asked.is_empty() {
        crate::agents::choices::refresh(cx.core, &refresh_named, false);
        let agents = rows(cx.core);
        return Some(call::AgentsDetect::reply(cx.id, Ok(Agents { agents })));
    }
    let force_choices = !args.unchecked;
    let look = move || (prints(&asked), crate::agents::checks::detect_all(&asked));
    off_thread::<call::AgentsDetect, _>(cx, look, move |core, (prints, found)| {
        core.prints.extend(prints);
        core.set_agents(found).map_err(effects::stored)?;
        crate::agents::choices::refresh(core, &refresh_named, force_choices);
        Ok(Agents { agents: rows(core) })
    })
}

/// The file the program of each of `agents` is now.
fn prints(
    agents: &[&'static dyn crate::agents::Agent],
) -> Vec<(&'static str, crate::agents::update::Print)> {
    let print =
        |a: &&'static dyn crate::agents::Agent| Some((a.id(), crate::agents::update::print(*a)?));
    agents.iter().filter_map(print).collect()
}

/// Runs the commands of those of `agents` once more whose program is another
/// file than when they last ran: agents update themselves too, and what a
/// core said of one for weeks would not be its version any more. It only
/// looks at the files, off this thread, and says what it finds in the rows.
fn replaced(core: &mut Core, agents: Vec<&'static dyn crate::agents::Agent>) {
    let known: Vec<_> = (agents.into_iter())
        .filter_map(|a| Some((a, core.prints.get(a.id())?.clone())))
        .collect();
    if known.is_empty() {
        return;
    }
    let look = move || {
        let moved = |(agent, was): &(&'static dyn crate::agents::Agent, _)| {
            crate::agents::update::print(*agent)
                .is_some_and(|now| now != *was)
                .then_some(*agent)
        };
        let moved: Vec<_> = known.iter().filter_map(moved).collect();
        let found = (prints(&moved), crate::agents::checks::detect_all(&moved));
        (moved, found)
    };
    aside(core, look, |core, found| {
        let Some((moved, (prints, found))) = found.filter(|(moved, _)| !moved.is_empty()) else {
            return;
        };
        core.prints.extend(prints);
        let _ = core.set_agents(found);
        crate::agents::choices::refresh(core, &moved, true);
    });
}

/// `agents.update`: the maker's own update command of one agent, run off
/// this thread (`agents::update`). It answers as soon as the command runs;
/// the agent's row says the rest, for every window and for one that comes
/// back after the connection was lost.
fn update(cx: &mut Cx, args: align52_proto::UpdateAgent) -> Option<Control> {
    let started = start_update(cx.core, &args.agent);
    Some(call::AgentsUpdate::reply(cx.id, started))
}

fn start_update(core: &mut Core, agent: &str) -> Result<(), Error> {
    let Some(agent) = crate::agents::live(agent) else {
        let why = "agents.update names an agent Align52 does not have";
        return Err(Error::new(Code::Invalid, why));
    };
    let (id, name) = (agent.id(), agent.name());
    let Some(row) = core.detected(id).cloned() else {
        let why = format!("Align52 has not looked at {name} on this computer yet");
        return Err(Error::new(Code::Conflict, why));
    };
    let Some(way) = &row.update else {
        let why = format!("Align52 knows no command that updates {name} on this computer");
        return Err(Error::new(Code::Invalid, why));
    };
    let running = |run: &align52_proto::UpdateRun| run.state == align52_proto::UpdateState::Running;
    if way.run.as_ref().is_some_and(running) {
        return Ok(());
    }
    let sessions = effects::read(core, |tx| tx.running_sessions_of(id))?;
    if sessions > 0 && !way.keeps_sessions {
        let why = match sessions {
            1 => format!("One {name} session runs. End it before the update."),
            n => format!("{n} {name} sessions run. End them before the update."),
        };
        return Err(Error::new(Code::Conflict, why));
    }
    core.agent_updates(id).map_err(effects::stored)?;
    let work = move || {
        let ended = crate::agents::update::run(agent);
        (
            prints(&[agent]),
            crate::agents::checks::detect(agent),
            ended,
        )
    };
    aside(core, work, move |core, done| {
        let before = row.version.as_deref();
        let run = match &done {
            Some((_, found, ended)) => crate::agents::update::settled(ended.clone(), before, found),
            None => Some(align52_proto::UpdateRun {
                state: align52_proto::UpdateState::Failed,
                from: row.version.clone(),
                why: Some("The update ended without an answer".into()),
            }),
        };
        core.agent_updated(id, run);
        let found = match done {
            Some((prints, found, _)) => {
                core.prints.extend(prints);
                found
            }
            None => row,
        };
        let _ = core.set_agents(vec![found]);
        crate::agents::choices::refresh(core, &[agent], true);
        // Nothing may hold the core any more.
        core.events.notify_one();
    });
    Ok(())
}

/// Looks at an agent by its own commands the first time in this core's life
/// that it is given a thought, beside the run and not before it: what it
/// finds is for the next thought and for the person, who sees it in Settings.
fn look(core: &mut Core, agent: &str) {
    let own = crate::agents::at_start();
    let agent = own.into_iter().find(|a| a.id() == agent);
    let Some(agent) = agent.filter(|a| core.looks && !core.looked.contains(&a.id())) else {
        return;
    };
    core.looked.push(agent.id());
    let look = move || (prints(&[agent]), crate::agents::checks::detect(agent));
    aside(core, look, move |core, found| {
        let Some((prints, found)) = found else { return };
        core.prints.extend(prints);
        let _ = core.set_agents(vec![found]);
        crate::agents::choices::refresh(core, &[agent], false);
    });
}

/// Takes the agents the person added (the `own_agents` preference) as they
/// are now, when the core starts and when the preference changed, and then
/// lists them: whether each one's program is on the PATH, off this thread.
pub fn own_agents(core: &mut Core) {
    let kept = effects::read(core, |tx| tx.pref(align52_proto::PrefKey::OwnAgents));
    let own = match kept.ok().flatten().map(|pref| pref.value) {
        Some(PrefValue::OwnAgents(own)) => own,
        _ => Vec::new(),
    };
    // Checked when it was put: one a newer build refuses stays out.
    if crate::agents::set_own(&own).is_err() {
        return;
    }
    let own = crate::agents::all().into_iter().filter(|a| a.own());
    let own: Vec<_> = own.collect();
    let look = move || -> Vec<_> {
        own.iter()
            .map(|a| crate::agents::checks::found(*a))
            .collect()
    };
    aside(core, look, |core, found| {
        let _ = core.put_own_agents(found.unwrap_or_default());
    });
}

/// Takes how the person starts the core's agents (the `agent_commands`
/// preference) as it is now, when the core starts and, with `changed`, when
/// the preference changed; then it looks again, off this thread, at the
/// agents whose command changed: by their own commands where this core may
/// run them by itself, else only whether their program is there. As the
/// core starts, its first look sees them.
pub fn agent_commands(core: &mut Core, changed: bool) -> Result<(), Error> {
    let list = effects::read(core, |tx| tx.start_commands())?;
    let agents = crate::agents::set_commands(&list);
    if !changed || agents.is_empty() {
        return Ok(());
    }
    let (looks, asked) = (core.looks, crate::agents::at_start());
    let refresh_agents = agents.clone();
    let look = move || {
        let detect = |a: &dyn crate::agents::Agent| looks && asked.iter().any(|b| b.id() == a.id());
        (agents.into_iter())
            .map(|a| match detect(a) {
                true => crate::agents::checks::detect(a),
                false => crate::agents::checks::found(a),
            })
            .collect::<Vec<_>>()
    };
    aside(core, look, move |core, found| {
        let _ = core.set_agents(found.unwrap_or_default());
        crate::agents::choices::refresh(core, &refresh_agents, true);
    });
    Ok(())
}

/// Lists the agents once as the core starts, off its thread, so the
/// `agents` collection is filled before a page asks (design §7): which are
/// installed, by their programs on the PATH, and what their own commands
/// said when a core last ran them. No program of theirs runs here. It keeps
/// nothing alive: a core that idles out meanwhile ends without the rows.
pub fn agents_at_start(core: &Core) {
    let agents = crate::agents::at_start();
    if agents.is_empty() {
        return;
    }
    let data = core.terminals.data().to_owned();
    let look = move || -> Vec<_> {
        use crate::agents::checks::{found, said};
        let said = said(&data);
        let row = |agent: &&'static dyn crate::agents::Agent| {
            let found = found(*agent);
            match said.iter().find(|said| said.id == found.id) {
                Some(said) => said.onto(found),
                None => found,
            }
        };
        agents.iter().map(row).collect()
    };
    // Memory only: a revision not taken leaves the collection as it was.
    aside(core, look, |core, found| {
        let _ = core.put_agents(found.unwrap_or_default(), false);
        let at_start = crate::agents::at_start();
        crate::agents::choices::refresh(core, &at_start, false);
    });
}
