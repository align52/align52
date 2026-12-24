//! Only a workspace can attach this computer's saved command to a new run.
//! The destination comes from the authenticated page writer.
use super::*;

impl Manager {
    pub(super) fn launch_frame(&self, target: Uuid, call: &mut align52_proto::Request) -> Result<bool, String> {
        if target.is_nil() {
            return Ok(false);
        }
        if matches!(call.name.as_str(), "remote.capture" | "remote.terminal" | "remote.agent_capture") {
            return Err("The host prepares the start command for this environment.".into());
        }
        match call.name.as_str() {
            "thought.capture" if call.args["mode"] != "note" && call.args["session_id"].is_null() => {}
            "terminal.open"
                if call.args["start"].is_object()
                    && call.args["start"]["argv"].as_array().is_none_or(Vec::is_empty) => {}
            "put" if call.args["c"] == "prefs" && call.args["id"] == "agent_commands" => {}
            _ => return Ok(false),
        }
        let state = self.inner.lock().unwrap();
        // A sandbox running on another machine may never inherit the
        // laptop's private command prefix.
        let sandbox = state.sandboxes.get(&target).filter(|s| s.parent.is_nil()).map(|s| s.agent.clone());
        if sandbox.is_none() {
            if call.name == "put" {
                return Err("Save the start command on this computer.".into());
            }
            if call.name != "thought.capture" {
                return Ok(false);
            }
            let Some(agent) = call.args["agent"].as_str() else { return Ok(false) };
            let Some(command) = state.saved.as_ref().map_err(Clone::clone)?.command(target, agent) else {
                return Ok(false);
            };
            if !state
                .active
                .get(&target)
                .is_some_and(|a| a.start_calls.iter().any(|name| name == "remote.agent_capture"))
            {
                return Err("Update the running Align52 core on this environment to use its start command.".into());
            }
            call.args =
                serde_json::json!({"capture":call.args,"commands":[{"agent":agent,"command":command,"omitted":false}]});
            call.name = "remote.agent_capture".into();
            return Ok(true);
        }
        drop(state);
        let prepared = align52_core::store::Store::prepare_target_start(
            &self.data,
            call,
            sandbox.is_some(),
            sandbox.flatten().as_deref(),
        )?;
        if prepared
            && !self.inner.lock().unwrap().active.get(&target).is_some_and(|a| a.start_calls.contains(&call.name))
        {
            return Err("Update the environment’s running Align52 core to use this computer’s start command.".into());
        }
        Ok(prepared)
    }
}
