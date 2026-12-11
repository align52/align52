//! Agents a person started by hand in a Align52 shell (design §4, §7), as the
//! core sees them; the shim itself is `roles::shim`.
//!
//! `session.adopt` makes such an agent a session of the shell's terminal. The
//! session belongs to the shim's connection: when that ends before the shim
//! reported the agent's exit, the session ends with it. A follow-up is typed
//! into that terminal only while the shim holds it (`shim.hold`): the shim has
//! confirmed its agent still runs in the foreground and keeps the terminal
//! until the text is written, so the text never reaches the shell beneath.

use std::rc::Rc;
use std::time::Duration;

use align52_proto::call::{self, Code, Error};
use align52_proto::{Adopt, Call, Outcome, SessionId, ShimHold};

use crate::calls::{Caller, Cx};
use crate::conn::Link;
use crate::effects;
use crate::serve::Core;
use crate::state::{self, Deliver, Event};

/// Longest a shim may take to answer `shim.hold`.
const ANSWER: Duration = Duration::from_secs(5);

const UNHELD: &str = "the agent no longer runs in its shell, so the follow-up was not typed";

#[derive(Default)]
pub struct Shims {
    pub(crate) changed: tokio::sync::watch::Sender<()>,
    /// Each adopted session with the connection of the shim that adopted it.
    adopted: Vec<(SessionId, Rc<Link>)>,
    /// Set by `fixture.script`'s `pause`: follow-ups not typed yet, each
    /// with the shim that holds its terminal, if its session is adopted.
    #[cfg(feature = "fixtures")]
    paused: Option<Vec<(Deliver, Option<Rc<Link>>)>>,
}

/// `session.adopt`: a new session in the caller's shell, owned by this connection.
pub fn adopt(cx: &mut Cx, args: Adopt) -> Result<SessionId, Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(Code::Denied, "only a shell's token adopts"));
    };
    if crate::agents::live(&args.agent).is_none() {
        return Err(Error::new(Code::Invalid, "This agent is unavailable."));
    }
    let resuming = cx.core.terminals.peek_resume(terminal, &args.agent);
    let session = match resuming {
        Some(id) => id,
        None => state::fresh(cx.core.seams.now()).map_err(effects::stored)?,
    };
    let project = effects::read(cx.core, |tx| {
        if let Some(id) = resuming
            && let Some(existing) = tx.session(id)?
        {
            return Ok(Some(existing.project_id));
        }
        let shell = tx.terminal(terminal)?;
        match shell.and_then(|t| t.project_id) {
            Some(id) => Ok(Some(id)),
            None => Ok(tx.scratch()?.map(|p| p.id)),
        }
    })?
    .ok_or_else(|| Error::new(Code::Gone, "The project has closed."))?;
    let brief = crate::plan_runs::start_text(
        cx.core,
        project,
        std::path::Path::new(&args.cwd),
        &args.agent,
    );
    if let Err(error) = crate::board_permissions::start(
        cx.core,
        project,
        std::path::Path::new(&args.cwd),
        &args.agent,
    ) {
        crate::terminal::run_note(
            cx.core,
            terminal,
            &format!("{} The agent’s own permissions apply.\r\n", error.message),
        );
    }
    let adapter = crate::agents::live(&args.agent).unwrap();
    let event = Event::Adopt {
        session,
        terminal,
        agent: args.agent,
        cwd: args.cwd,
    };
    if let Err(r) = effects::run(cx.core, event) {
        let why = effects::refusal("session.adopt", r);
        return Err(why.unwrap_or_else(|| Error::new(Code::Conflict, "session.adopt repeated")));
    }
    crate::terminal::watch(cx.core, terminal, session, adapter, false);
    cx.core.terminals.clear_resume(terminal);
    crate::terminal::schedule_relaunch(cx.core);

    cx.core.plan_runs.adopt(session, brief.into());
    cx.core.shims.adopted.push((session, cx.link.clone()));
    Ok(session)
}

pub(crate) fn full_permissions(core: &mut Core) -> Result<bool, Error> {
    Ok(effects::read(core, |tx| {
        tx.pref(align52_proto::PrefKey::AgentFullPermissions)
    })?
    .is_some_and(|p| {
        matches!(
            p.value,
            align52_proto::PrefValue::AgentFullPermissions(true)
        )
    }))
}

/// A connection ended: the sessions its shim adopted end with it. One whose
/// exit the shim reported has ended already, and this changes nothing. Not
/// while the core shuts down: the core ended it, not its agent, and the next
/// start recovers it as lost without binning its draft pages.
pub fn left(core: &mut Core, link: &Rc<Link>) {
    let mut ended = Vec::new();
    core.shims.adopted.retain(|(session, l)| {
        let mine = Rc::ptr_eq(l, link);
        if mine {
            ended.push(*session);
        }
        !mine
    });
    if core.terminals.is_closing() {
        return;
    }
    for session in ended {
        let event = Event::Exited {
            session,
            code: None,
            silent: false,
        };
        let _ = effects::run(core, event);
    }
}

fn holder(core: &Core, session: SessionId) -> Option<Rc<Link>> {
    core.shims
        .adopted
        .iter()
        .find(|(id, link)| *id == session && link.peer().is_some_and(|p| p.holds))
        .map(|(_, link)| link.clone())
}

pub(crate) async fn wait_for_prompt(
    me: &std::rc::Weak<std::cell::RefCell<Core>>,
    session: SessionId,
) -> Result<(), String> {
    let core = me.upgrade().ok_or(UNHELD)?;
    let mut changes = core.borrow().shims.changed.subscribe();
    if !crate::launch::prompt_blocked(&mut core.borrow_mut(), session)? {
        return Ok(());
    }
    core.borrow_mut()
        .prompt_waiting(session, true)
        .map_err(|e| e.to_string())?;
    drop(core);
    let result = loop {
        if changes.changed().await.is_err() {
            break Err(UNHELD.to_owned());
        }
        let Some(core) = me.upgrade() else {
            return Err(UNHELD.into());
        };
        match crate::launch::prompt_blocked(&mut core.borrow_mut(), session) {
            Ok(true) => continue,
            other => break other.map(|_| ()),
        }
    };
    if let Some(core) = me.upgrade() {
        core.borrow_mut()
            .prompt_waiting(session, false)
            .map_err(|e| e.to_string())?;
    }
    result
}

/// The device addresses a session, even when its terminal subsequently returns
/// to a login shell. A successful reply means its PTY writer accepted the line.
pub fn give_page(cx: &mut Cx, args: align52_proto::GivePage) -> Option<align52_proto::Control> {
    let checked = effects::read(cx.core, |tx| tx.session(args.session_id)).and_then(|row| {
        let session = row
            .filter(|s| {
                s.project_id == args.project_id && s.state != align52_proto::SessionState::Ended
            })
            .ok_or_else(|| Error::new(Code::Gone, "The session has closed."))?;
        if args.text.is_empty() || args.text.chars().any(char::is_control) {
            return Err(Error::new(Code::Invalid, "Expected one prompt line."));
        }
        if session.adopted {
            holder(cx.core, session.id)
                .map(Some)
                .ok_or_else(|| Error::new(Code::Gone, UNHELD))
        } else {
            Ok(None)
        }
    });
    let shim = match checked {
        Ok(shim) => shim,
        Err(e) => return Some(call::PagesGive::reply(cx.id, Err(e))),
    };
    let (core, device, id) = (cx.core.me.clone(), cx.link.clone(), cx.id);
    tokio::task::spawn_local(async move {
        let mut acquired = false;
        let send = async {
            loop {
                wait_for_prompt(&core, args.session_id).await?;
                let live = core.upgrade().ok_or(UNHELD)?;
                if let Some(link) = &shim {
                    acquired = true;
                    let yes = link.call::<call::ShimHold>(&ShimHold {
                        hold: true,
                        stop: false,
                    });
                    if !matches!(
                        tokio::time::timeout(ANSWER, yes).await,
                        Ok(Ok(Outcome::Ok(_)))
                    ) {
                        return Err(UNHELD.to_owned());
                    }
                }
                if let Some(link) = &shim
                    && crate::launch::prompt_blocked(&mut live.borrow_mut(), args.session_id)?
                {
                    link.call::<call::ShimHold>(&ShimHold {
                        hold: false,
                        stop: false,
                    });
                    acquired = false;
                    continue;
                }
                let core = live;
                let held = shim
                    .as_ref()
                    .map(|link| crate::launch::Holder(link.pid.get()));
                let typing = crate::launch::send_to_prompt(
                    &mut core.borrow_mut(),
                    args.session_id,
                    held.as_ref(),
                    args.bracketed,
                    |_| args.text,
                )?;
                break effects::written(typing, shim.is_some()).await;
            }
        }
        .await;
        if acquired && let Some(link) = shim {
            link.call::<call::ShimHold>(&ShimHold {
                hold: false,
                stop: false,
            });
        }
        device.send(&call::PagesGive::reply(
            id,
            send.map_err(|why| Error::new(Code::Failed, why)),
        ));
    });
    None
}

/// Takes a follow-up for an adopted session and types it once its shim holds
/// the terminal; reports a failure instead when it cannot hold it. Any other
/// follow-up is handed back for the launcher, unless paused.
pub fn deliver(core: &mut Core, d: Deliver) -> Option<Deliver> {
    let session = effects::read(core, |tx| tx.session(d.session));
    if !session.ok().flatten().is_some_and(|s| s.adopted) {
        #[cfg(feature = "fixtures")]
        if let Some(paused) = &mut core.shims.paused {
            paused.push((d, None));
            return None;
        }
        return Some(d);
    }
    let Some(link) = holder(core, d.session) else {
        effects::failed(core, d.attempt, UNHELD.into());
        return None;
    };
    let held = link.call::<call::ShimHold>(&ShimHold {
        hold: true,
        stop: false,
    });
    let me = core.me.clone();
    tokio::task::spawn_local(async move {
        let held = tokio::time::timeout(ANSWER, held).await;
        let Some(core) = me.upgrade() else { return };
        let mut core = core.borrow_mut();
        if !matches!(held, Ok(Ok(Outcome::Ok(_)))) {
            // A late yes must not keep the shim waiting for a release.
            link.call::<call::ShimHold>(&ShimHold {
                hold: false,
                stop: false,
            });
            effects::failed(&mut core, d.attempt, UNHELD.into());
            return;
        }
        #[cfg(feature = "fixtures")]
        if let Some(paused) = &mut core.shims.paused {
            paused.push((d, Some(link)));
            return;
        }
        type_held(&mut core, d, link);
    });
    None
}

/// Has the shim of an adopted session end its agent, whose session the
/// state machine has ended (`thought.stop`). A shim that cannot be asked,
/// having offered no `shim.hold`, leaves its agent running unobserved.
pub fn stop(core: &mut Core, session: SessionId) {
    let shim = core
        .shims
        .adopted
        .iter()
        .find(|(s, link)| *s == session && link.peer().is_some_and(|peer| peer.holds));
    if let Some((_, link)) = shim {
        let stop = ShimHold {
            hold: false,
            stop: true,
        };
        link.call::<call::ShimHold>(&stop);
    }
}

/// Types a follow-up while its shim holds the terminal, and lets the shim
/// go once the text is written, or none of it is still to come.
fn type_held(core: &mut Core, d: Deliver, link: Rc<Link>) {
    let held = effects::Held {
        by: crate::launch::Holder(link.pid.get()),
        release: Box::new(move |_| {
            link.call::<call::ShimHold>(&ShimHold {
                hold: false,
                stop: false,
            });
        }),
    };
    effects::typed(core, d, Some(held));
}

/// `fixture.script`'s `pause`: follow-ups wait untyped until a script
/// without it, which has the launcher type each one, and one held by its
/// shim only while that shim is still connected. A shim that left gave up
/// the terminal, so its text is dropped.
#[cfg(feature = "fixtures")]
pub fn pause(core: &mut Core, pause: bool) {
    let waiting = core.shims.paused.take();
    if pause {
        core.shims.paused = Some(waiting.unwrap_or_default());
        return;
    }
    for (d, link) in waiting.unwrap_or_default() {
        match link {
            None => drop(effects::typed(core, d, None)),
            Some(link) if core.links.iter().any(|l| Rc::ptr_eq(l, &link)) => {
                type_held(core, d, link);
            }
            Some(_) => drop(effects::failed(core, d.attempt, UNHELD.into())),
        }
    }
}

/// The follow-ups waiting while paused.
#[cfg(feature = "fixtures")]
pub fn held(core: &Core) -> Vec<align52_proto::ThoughtId> {
    let paused = core.shims.paused.iter().flatten();
    paused.map(|(d, _)| d.thought).collect()
}

/// `serve --fixture-token`: the token of a shell terminal that has a record
/// and no process, so tests can adopt agents before the core runs shells.
#[cfg(feature = "fixtures")]
pub fn fixture_shell(
    store: &mut crate::store::Store,
    token: &align52_proto::Secret,
    now: align52_proto::Time,
) -> crate::store::Result<()> {
    use align52_proto::{Offset, Rev, Terminal, TerminalKind, TerminalState};
    let hash = crate::handshake::hash(token);
    let mut tx = store.begin()?;
    match tx.terminal_by_token(&hash)? {
        // Recovery marked it lost with the boot before.
        Some(mut shell) => {
            shell.state = TerminalState::Running;
            tx.update_terminal(&shell)?;
        }
        None => {
            let shell = Terminal {
                agent: None,
                id: state::fresh(now)?,
                rev: Rev::ZERO,
                project_id: None,
                kind: TerminalKind::Shell,
                title: "shell".into(),
                cwd: String::new(),
                argv: Vec::new(),
                cols: 80,
                rows: 24,
                state: TerminalState::Running,
                exit: None,
                offset: Offset::ZERO,
            };
            tx.insert_terminal(&shell, Some(&hash))?;
        }
    }
    tx.commit().map(drop)
}
