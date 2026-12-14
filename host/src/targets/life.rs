//! What runs on an environment, for Settings › Environments: the build of the core that serves it, its live
//! sessions, and a stop for one that hangs. An environment's older core is retired the way this computer's is
//! (`core.rs`, `Link::open`): only a strictly newer app asks, and only to end once no session is left, so the
//! sessions that run on it keep it until they end. Only a workspace window of this computer reaches these calls.
use super::{arg, rpc, timed_call, Manager};
use crate::core::Link;
use align52_proto::{install::is_newer, Outcome, Uuid};
use serde_json::{json, Value};
use std::time::Duration;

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
    /// still the ones the question counted. The caller then forgets the environment on this computer, or the next
    /// connection would set it up again.
    pub(super) fn environment_remove_align52(&self, args: &Value) -> Result<Value, String> {
        let id = self.removable(args)?;
        let set = args["terminal_set"].as_str().ok_or("Look at what is removed first.")?;
        super::store::can_remove(&self.data, id)?;
        let link = self.link(id)?;
        let asked = json!({ "apply": true, "expected_terminal_set": set });
        match timed_call(&link, "remote.remove", asked, Duration::from_secs(60)) {
            Outcome::Ok(removal) => Ok(removal),
            Outcome::Err(e) => Err(e.message),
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
    use super::retires;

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
