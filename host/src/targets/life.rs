//! What runs on an environment, for Settings › Environments: the build of the core that serves it, its live
//! sessions, and a stop for one that hangs. An environment's older core is retired the way this computer's is
//! (`core.rs`, `Link::open`): only a strictly newer app asks, and only to end once no session is left, so the
//! sessions that run on it keep it until they end. Only a workspace window of this computer reaches these calls.
use super::{arg, rpc, timed_call, Manager};
use crate::core::Link;
use align52_proto::{install::is_newer, Code, Outcome, Uuid};
use serde_json::{json, Value};
use std::time::Duration;

/// How long this computer waits for an environment to remove Align52 before it says the outcome is not known.
const REMOVING: Duration = Duration::from_secs(30 * 60);

/// Whether this computer may connect to an environment now. Never while Align52 is being removed from it, by itself
/// or when asked: connecting sets Align52 up there again. When the outcome of a removal is not known, only when the
/// person asks; every other connection (after a drop, at a start, for a page or a window) is refused.
pub(super) fn may_connect(removing: bool, unsure: bool, asked: bool) -> Result<(), &'static str> {
    if removing {
        return Err("Align52 is being removed from this environment.");
    }
    if unsure && !asked {
        return Err("It is not known whether Align52 was removed from this environment. Connect to it from Settings.");
    }
    Ok(())
}

/// Whether a request for an environment goes ahead: one the person `asked` for in Settings, or one that `joins` the
/// connection the person asked for while it is still being made (it waits for that connection and uses it if it
/// succeeds). Without either, [`may_connect`] decides alone.
pub(super) fn may_join(removing: bool, unsure: bool, asked: bool, joins: bool) -> Result<(), &'static str> {
    may_connect(removing, unsure, asked || joins)
}

/// Whether the mark that a removal's outcome is not known stays, for a connection the person asked for that has
/// `connected` or not (yet): it goes only once that connection has succeeded. While it is being made, and when it
/// fails, connections by themselves stay refused ([`may_connect`]).
pub(super) fn still_unsure(unsure: bool, connected: bool) -> bool {
    unsure && !connected
}

/// Whether this app, of build `ours`, asks an environment's core of build `theirs` to end once idle.
pub(super) fn retires(ours: &str, theirs: &str) -> bool {
    is_newer(ours, theirs)
}

/// Asks an older core to end once its last session has ended; the connection is made again then, and the
/// environment's start runs this app's own build. The answer is not awaited: a core that refuses keeps serving.
pub(super) fn retire_when_idle(link: &Link) {
    link.call("core.retire", json!({"when": "idle"}), |_| {});
}

impl Manager {
    /// The live sessions of an environment, each with its terminal; refused in a sentence when it is offline.
    pub(super) fn environment_sessions(&self, args: &Value) -> Result<Value, String> {
        let id = arg(args, "target")?;
        let link = self.link(id)?;
        let sessions = link.board_sessions.lock().unwrap().iter().map(|(_, row)| row.clone()).collect::<Vec<_>>();
        Ok(json!({ "sessions": sessions }))
    }

    /// Stops one live session of an environment, named by its terminal. Only a terminal the environment's core
    /// listed as a live session is stopped, so this call cannot be used to end anything else there.
    pub(super) fn environment_session_stop(&self, args: &Value) -> Result<Value, String> {
        let id = arg(args, "target")?;
        let terminal = args["terminal"].as_str().ok_or("Choose a session.")?;
        let link = self.link(id)?;
        let listed = link.board_sessions.lock().unwrap().iter().any(|(_, row)| row["terminal"] == json!(terminal));
        if !listed {
            return Err("The session has already ended.".into());
        }
        rpc(&link, "terminal.stop", json!({ "id": terminal }))?;
        Ok(json!({}))
    }

    /// What removing Align52 from a saved environment takes away and keeps, read before the question is asked.
    pub(super) fn environment_removal(&self, args: &Value) -> Result<Value, String> {
        let id = self.removable(args)?;
        let link = self.link(id)?;
        rpc(&link, "remote.remove", json!({ "apply": false }))
    }

    /// Removes Align52 from a saved environment once the person answered: its sessions end, but only when they are
    /// still the ones the question counted. From now on this computer connects to it by itself no more
    /// ([`may_connect`]); the caller forgets it once removed (`Some`), or the next connection would set it up again.
    /// `None`: the connection ended, or the removal ran past [`REMOVING`], before the environment answered, so what it
    /// did is not known; it stays in the list and connects only when the person asks. An error is the environment's
    /// own answer: refused before anything was removed, or it could not finish (then it too connects only on asking).
    pub(super) fn environment_remove_align52(
        &self,
        app: &tauri::AppHandle,
        args: &Value,
    ) -> Result<Option<Value>, String> {
        let id = self.removable(args)?;
        let set = args["terminal_set"].as_str().ok_or("Look at what is removed first.")?;
        super::store::can_remove(&self.data, id)?;
        let link = self.link(id)?;
        self.inner.lock().unwrap().removing.insert(id);
        // Other windows may already offer this machine while remote.remove is running.
        let _ = self.emit_environments(app);
        let asked = json!({ "apply": true, "expected_terminal_set": set });
        let outcome = timed_call(&link, "remote.remove", asked, REMOVING);
        let mut s = self.inner.lock().unwrap();
        match outcome {
            Outcome::Ok(removal) => Ok(Some(removal)),
            Outcome::Err(e) => {
                s.removing.remove(&id);
                if e.code != Code::Conflict {
                    s.saved.as_mut().map_err(|e| e.clone())?.set_unsure(&self.data, id, true)?;
                }
                match e.code {
                    Code::Gone => Ok(None),
                    _ => Err(e.message),
                }
            }
        }
    }

    /// Ends the reconnecting of an environment whose connection dropped when it may not connect by itself
    /// ([`may_connect`]): it stays offline until the person asks.
    pub(super) fn stops_reconnecting(&self, app: &tauri::AppHandle, id: Uuid, attempt: Uuid) -> bool {
        let mut s = self.inner.lock().unwrap();
        let unsure = s.saved.as_ref().is_ok_and(|saved| saved.unsure(id));
        // The person asked for it again while it waited to reconnect (`Manager::connect`).
        let asked = s.active.get(&id).is_some_and(|a| a.attempt == attempt && a.asked);
        if may_connect(s.removing.contains(&id), unsure, asked).is_ok() {
            return false;
        }
        if s.active.get(&id).is_some_and(|a| a.attempt == attempt) {
            if let Some(mut a) = s.active.remove(&id) {
                a.stop();
            }
        }
        drop(s);
        super::refresh(app);
        true
    }

    /// Done once the environment was forgotten, or could not be: then it connects only when the person asks.
    pub(super) fn removal_ended(&self, id: Uuid, forgotten: bool) {
        let mut s = self.inner.lock().unwrap();
        s.removing.remove(&id);
        if !forgotten {
            if let Ok(saved) = s.saved.as_mut() {
                let _ = saved.set_unsure(&self.data, id, true);
            }
        }
    }

    fn removable(&self, args: &Value) -> Result<Uuid, String> {
        let id = arg(args, "target")?;
        if self.inner.lock().unwrap().sandboxes.contains_key(&id) {
            return Err("A sandbox is removed by ending it.".into());
        }
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::{may_connect, may_join, retires, still_unsure};

    #[test]
    fn nothing_connects_while_align52_is_removed_and_after_an_unknown_outcome_only_on_asking() {
        assert!(may_connect(false, false, false).is_ok(), "an environment otherwise connects by itself");
        assert!(may_connect(true, false, false).is_err(), "not by itself while it is being removed");
        assert!(may_connect(true, false, true).is_err(), "nor when asked while it is being removed");
        assert!(may_connect(false, true, false).is_err(), "an unknown outcome: not by itself");
        assert!(may_connect(false, true, true).is_ok(), "an unknown outcome: when the person asks");
    }

    #[test]
    fn an_unknown_outcome_is_cleared_only_once_the_connection_the_person_asked_for_has_succeeded() {
        // The person pressed the environment's name: the connection is being made, and then it fails.
        let unsure = still_unsure(true, false);
        assert!(unsure, "asking alone keeps the mark");
        assert!(may_connect(false, unsure, false).is_err(), "after a failed asked connection, none by itself");
        assert!(may_connect(false, unsure, true).is_ok(), "the person may ask again");
        // The person asked again, and it connected.
        let unsure = still_unsure(unsure, true);
        assert!(!unsure, "the mark goes once connected");
        assert!(may_connect(false, unsure, false).is_ok(), "then it reconnects by itself after a drop");
        assert!(!still_unsure(false, false), "no mark, none made");
    }

    #[test]
    fn while_the_persons_connection_is_made_other_requests_join_it_and_after_it_failed_they_are_refused() {
        let unsure = true;
        // Nothing the person asked for is under way: a window, a row or a page is refused.
        assert!(may_join(false, unsure, false, false).is_err());
        // The person pressed the environment's name; while that connection is made, a window asks for it too.
        assert!(may_join(false, unsure, true, false).is_ok());
        assert!(may_join(false, unsure, false, true).is_ok(), "the window joins the connection being made");
        // That connection failed: nothing is under way, the mark stays, and the next request by itself is refused.
        let unsure = still_unsure(unsure, false);
        assert!(may_join(false, unsure, false, false).is_err());
        // Never while Align52 is being removed, joined or asked.
        assert!(may_join(true, false, false, true).is_err());
        assert!(may_join(true, false, true, false).is_err());
    }

    #[test]
    fn only_a_strictly_newer_app_retires_an_environments_core() {
        assert!(retires("4.2.0+bbbbbbbbbbbb", "4.1.9+aaaaaaaaaaaa"));
        assert!(
            !retires("4.2.0+bbbbbbbbbbbb", "4.2.0+aaaaaaaaaaaa"),
            "the same version of another build keeps serving"
        );
        assert!(!retires("4.1.0+bbbbbbbbbbbb", "4.2.0+aaaaaaaaaaaa"), "an older app never retires a newer core");
        assert!(!retires("4.2.0+bbbbbbbbbbbb", "nonsense"), "a build that cannot be read is never retired");
    }
}
