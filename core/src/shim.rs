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

/// Margin kept inside the shim's `WAIT` admission budget so adoption replies
/// before the shim gives up.
pub(crate) const ADMISSION_PREP_MARGIN: Duration = Duration::from_secs(1);

/// Computes the folder-lock preparation deadline from the instant the shim's
/// `session.adopt` request arrived at the core (Decision D).
pub(crate) fn admission_prep_deadline(arrived: std::time::Instant) -> std::time::Instant {
    arrived + crate::roles::WAIT.saturating_sub(ADMISSION_PREP_MARGIN)
}

const UNHELD: &str = "the agent no longer runs in its shell, so the follow-up was not typed";

struct Adopted {
    session: SessionId,
    link: Rc<Link>,
    agent: String,
    level: align52_proto::BoardLevel,
    /// True once `session.full_permissions` has finalized the shim's board
    /// delivery channel; prevents a later call from injecting or rearming fallback.
    finalized: bool,
}

#[derive(Default)]
pub struct Shims {
    pub(crate) changed: tokio::sync::watch::Sender<()>,
    /// Each adopted session with the connection of the shim that adopted it.
    adopted: Vec<Adopted>,
    /// Set by `fixture.script`'s `pause`: follow-ups not typed yet, each
    /// with the shim that holds its terminal, if its session is adopted.
    #[cfg(feature = "fixtures")]
    paused: Option<Vec<(Deliver, Option<Rc<Link>>)>>,
}

/// `session.adopt`: a new session in the caller's shell, owned by this connection.
/// Prepares the project's `.align52/` files off the core's event loop before
/// adopting so adoption never blocks the loop.
pub fn adopt(cx: &mut Cx, args: Adopt) -> Option<align52_proto::Control> {
    // Decision D: capture one admission deadline as soon as the shim's request
    // arrives and carry it through lookup and preparation.
    let prep_deadline = admission_prep_deadline(std::time::Instant::now());
    let reply = |res: Result<SessionId, Error>| Some(call::SessionAdopt::reply(cx.id, res));
    let Caller::Session(terminal) = cx.who else {
        return reply(Err(Error::new(Code::Denied, "only a shell's token adopts")));
    };
    if crate::agents::live(&args.agent).is_none() {
        return reply(Err(Error::new(Code::Invalid, "This agent is unavailable.")));
    }
    let resuming = cx.core.terminals.peek_resume(terminal, &args.agent);
    let session = match resuming {
        Some(id) => id,
        None => match state::fresh(cx.core.seams.now()).map_err(effects::stored) {
            Ok(id) => id,
            Err(e) => return reply(Err(e)),
        },
    };
    let project = match effects::read(cx.core, |tx| {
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
    }) {
        Ok(Some(id)) => id,
        Ok(None) => return reply(Err(Error::new(Code::Gone, "The project has closed."))),
        Err(e) => return reply(Err(e)),
    };
    let lookup_meta = match effects::read(cx.core, |tx| {
        let project_row = tx.project(project)?;
        let options = tx.plan_settings(project)?;
        Ok(project_row
            .filter(|p| p.kind == align52_proto::ProjectKind::Folder)
            .map(|p| (std::path::PathBuf::from(p.folder), options.level())))
    }) {
        Ok(meta) => meta,
        Err(e) => {
            crate::serve::say(format_args!("Project kit setup: {}", e.message));
            None
        }
    };
    let runner = cx.core.boards.runner(project);
    let data = cx.core.terminals.data().to_owned();
    let weak = cx.core.me.clone();
    let link = cx.link.clone();
    let call_id = cx.id;
    let typed_via_hook = args.board_via_hook == Some(true);
    let cwd_for_bg = std::path::PathBuf::from(&args.cwd);
    crate::serve::slow::spawn("session.adopt", async move {
        let checkout_plan = if let Some((root, level)) = lookup_meta {
            let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let cancel_bg = cancel.clone();
            let mut prep = tokio::task::spawn_blocking(move || {
                crate::plan_runs::prepare_checkout_with_lookup(
                    move || {
                        crate::plan::pages::turns::checkout(&root, &cwd_for_bg).map(|checkout| {
                            crate::plan_runs::CheckoutPlan {
                                checkout: checkout.to_path_buf(),
                                level,
                                runner,
                            }
                        })
                    },
                    prep_deadline,
                    &cancel_bg,
                )
            });
            loop {
                tokio::select! {
                    res = &mut prep => break res.ok().flatten(),
                    _ = tokio::time::sleep(Duration::from_millis(15)) => {
                        let gone = weak.upgrade().is_none_or(|live| {
                            let core = live.borrow();
                            link.is_closing()
                                || !core.links.iter().any(|l| Rc::ptr_eq(l, &link))
                        });
                        if gone {
                            cancel.store(true, std::sync::atomic::Ordering::Release);
                            // Always join `prep` so no detached writer can outlive adoption.
                            break prep.await.ok().flatten();
                        }
                    }
                }
            }
        } else {
            None
        };
        let Some(live) = weak.upgrade() else {
            return;
        };
        let mut core = live.borrow_mut();
        // Do not adopt if the requesting shim connection disconnected or its
        // shell terminal ended while preparation was in flight (Finding 17).
        let requester_live = !link.is_closing() && core.links.iter().any(|l| Rc::ptr_eq(l, &link));
        let terminal_live = effects::read(&mut core, |tx| tx.terminal(terminal))
            .ok()
            .flatten()
            .is_some_and(|t| t.state == align52_proto::TerminalState::Running);
        if !requester_live || !terminal_live {
            return;
        }
        let Some(adapter) = crate::agents::live(&args.agent) else {
            link.send(&call::SessionAdopt::reply(
                call_id,
                Err(Error::new(Code::Invalid, "This agent is unavailable.")),
            ));
            return;
        };
        let agent_id = args.agent.clone();
        // Query ONLY the separately stored program string during adoption —
        // never read the private `session-environment` file before admission.
        let saved_via_hook = if agent_id == "agy" {
            false
        } else {
            effects::read(&mut core, |tx| {
                tx.adopted_terminal_program(terminal, &agent_id)
            })
            .ok()
            .flatten()
            .and_then(|program| crate::agents::judge(adapter, &program).ok())
            .is_some_and(|words| {
                let (_, cmd_words) = crate::agents::command_parts(&words);
                let opts = crate::agents::instructions::scan_tokens(&agent_id, cmd_words);
                let saved_batch = cfg!(windows)
                    && cmd_words.first().is_some_and(|p| {
                        crate::agents::instructions::is_windows_batch(std::path::Path::new(p))
                    });
                opts.sentence_option || saved_batch
            })
        };
        let event = Event::Adopt {
            session,
            terminal,
            agent: args.agent,
            cwd: args.cwd,
        };
        if let Err(r) = effects::run(&mut core, event) {
            let why = effects::refusal("session.adopt", r);
            link.send(&call::SessionAdopt::reply(
                call_id,
                Err(why.unwrap_or_else(|| Error::new(Code::Conflict, "session.adopt repeated"))),
            ));
            return;
        }
        let board_level = checkout_plan
            .as_ref()
            .map_or(align52_proto::BoardLevel::Off, |plan| plan.level);
        let kit_ready = core.kit_ready;
        let fallback_sentence = if (typed_via_hook || saved_via_hook) && agent_id != "agy" {
            (board_level != align52_proto::BoardLevel::Off)
                .then(|| {
                    let delivery = crate::plan_runs::delivery_for_kit(
                        &agent_id,
                        board_level,
                        &data,
                        kit_ready,
                    );
                    if agent_id == "claude" {
                        // Plugin availability is confirmed on `session.full_permissions`;
                        // until then use the path-free CLI-help sentence.
                        delivery.sentence_without_plugin()
                    } else {
                        delivery.sentence
                    }
                })
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        core.plan_runs
            .record_board_fallback(session, fallback_sentence);
        crate::terminal::watch(&mut core, terminal, session, adapter, false);
        core.terminals.clear_resume(terminal);
        crate::terminal::schedule_relaunch(&mut core);
        core.shims.adopted.push(Adopted {
            session,
            link: link.clone(),
            agent: agent_id,
            level: board_level,
            finalized: false,
        });
        link.send(&call::SessionAdopt::reply(call_id, Ok(session)));
    });
    None
}

pub(crate) fn full_permissions_call(
    cx: &mut Cx,
    args: align52_proto::FullPermissions,
) -> Result<bool, Error> {
    // Finalize the adopting shim's post-probe / post-budget board channel choice
    // strictly once on the adopting connection before `Start` speaks (Decision B).
    if let Some(entry) = cx
        .core
        .shims
        .adopted
        .iter_mut()
        .find(|entry| Rc::ptr_eq(&entry.link, cx.link))
        && !entry.finalized
        && !cx.core.plan_runs.board_spoken.contains(&entry.session)
    {
        entry.finalized = true;
        let session = entry.session;
        let agent = entry.agent.clone();
        let level = entry.level;
        match args.board_via_hook {
            Some(true) if agent != "agy" && level != align52_proto::BoardLevel::Off => {
                let data = cx.core.terminals.data().to_owned();
                let delivery =
                    crate::plan_runs::delivery_for_kit(&agent, level, &data, cx.core.kit_ready);
                let sentence = if agent == "claude" {
                    if args.plugin_loaded == Some(true) && delivery.plugin_dir.is_some() {
                        delivery.sentence
                    } else {
                        delivery.sentence_without_plugin()
                    }
                } else {
                    delivery.sentence
                };
                cx.core
                    .plan_runs
                    .record_board_fallback(session, (!sentence.is_empty()).then_some(sentence));
            }
            Some(false) => {
                cx.core.plan_runs.record_board_fallback(session, None);
            }
            _ => {}
        }
    }
    full_permissions(cx.core)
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
    core.shims.adopted.retain(|entry| {
        let mine = Rc::ptr_eq(&entry.link, link);
        if mine {
            ended.push(entry.session);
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
        .find(|entry| entry.session == session && entry.link.peer().is_some_and(|p| p.holds))
        .map(|entry| entry.link.clone())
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
    crate::serve::slow::spawn("shim.hold", async move {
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
                let held = shim
                    .as_ref()
                    .map(|link| crate::launch::Holder(link.pid.get()));
                let typing = crate::launch::send_to_prompt(
                    &mut live.borrow_mut(),
                    args.session_id,
                    held.as_ref(),
                    args.bracketed,
                    |_| args.text.clone(),
                )?;
                drop(live);
                if let Some(typing) = typing
                    && effects::written(typing, shim.is_some()).await?
                {
                    return Ok(());
                }
                // Something covers the prompt again: the shim lets go until it stands.
                if let Some(link) = &shim {
                    link.call::<call::ShimHold>(&ShimHold {
                        hold: false,
                        stop: false,
                    });
                    acquired = false;
                }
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
    crate::serve::slow::spawn("shim.deliver", async move {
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
    let shim =
        core.shims.adopted.iter().find(|entry| {
            entry.session == session && entry.link.peer().is_some_and(|peer| peer.holds)
        });
    if let Some(entry) = shim {
        let stop = ShimHold {
            hold: false,
            stop: true,
        };
        entry.link.call::<call::ShimHold>(&stop);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::time::Instant;

    /// Item 6 (Decision D): a single admission deadline captured when the shim's
    /// request arrives spans BOTH checkout lookup and bounded lock wait, so time
    /// spent in lookup shrinks the remaining lock wait instead of starting a
    /// fresh 4-second allowance after lookup.
    #[test]
    fn r6_item_6_admission_deadline_carried_through_lookup_and_preparation() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::terminal::folder(std::fs::canonicalize(dir.path()).unwrap());
        let arrived = Instant::now();
        assert_eq!(
            admission_prep_deadline(arrived).duration_since(arrived),
            crate::roles::WAIT.saturating_sub(ADMISSION_PREP_MARGIN)
        );

        // Hold the exclusive folder lock on `root` for the whole call.
        let held = crate::plan::open_folder_lock(&root).unwrap();
        held.lock().unwrap();

        // Simulate a 450ms lookup inside a 700ms remaining prep deadline.
        // Because `prep_deadline` was taken at arrival BEFORE lookup, only ~250ms
        // remains for the lock wait; total elapsed must stay well under 1000ms
        // (whereas a fresh deadline after lookup would take 450ms + 700ms = 1150ms+).
        let prep_deadline = arrived + Duration::from_millis(700);
        let cancel = AtomicBool::new(false);
        let checkout = root.clone();
        let plan = crate::plan_runs::prepare_checkout_with_lookup(
            move || {
                std::thread::sleep(Duration::from_millis(450));
                Some(crate::plan_runs::CheckoutPlan {
                    checkout,
                    level: align52_proto::BoardLevel::Mention,
                    runner: false,
                })
            },
            prep_deadline,
            &cancel,
        );
        let elapsed = arrived.elapsed();
        assert!(plan.is_some());
        assert!(
            elapsed >= Duration::from_millis(650) && elapsed < Duration::from_millis(1000),
            "lock wait must use what remains of the arrival deadline after lookup (elapsed {elapsed:?})"
        );
        assert!(
            !root.join(".align52/kit.css").exists(),
            "expired bounded lock must skip writing .align52/kit.css"
        );
    }
}
