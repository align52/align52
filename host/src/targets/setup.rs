//! Setting an agent up on an environment (design/agent-setup, "Install an
//! agent"). Whether Align52 offers it, and what would run, is decided here,
//! on this computer: the command comes from the table this build ships
//! (`align52_core::agents::install`) and never from the environment.

use align52_core::agents::{self, install};
use align52_proto::target::Hop;
use serde_json::{json, Value};

/// What `host.environment_agent_setup` answers for the agent named `agent`
/// on the saved environment whose route is `hops`: the maker's installer
/// under `setup`, or none there. An agent is set up on a WSL distribution
/// and on a machine reached over SSH; a container is left as it is, and so
/// is anything this computer has not saved (a sandbox has its agents
/// already). `shared` is the environment's switch "Other people use this
/// machine", which gets no setup; nothing stores it yet, so every caller
/// passes false.
pub fn offer(hops: Option<&[Hop]>, shared: bool, agent: &str) -> Value {
    let machine = matches!(hops.and_then(<[Hop]>::last), Some(Hop::Wsl { .. } | Hop::Ssh { .. }));
    let found = agents::find(agent).zip(install::of(agent)).filter(|_| machine && !shared);
    json!({ "setup": found.map(|(agent, installer)| json!({
        "agent": agent.id(),
        "name": agent.name(),
        "command": installer.command,
        "argv": installer.argv(),
        "refusal": install::REFUSAL,
    })) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::target::Runtime;

    #[test]
    fn an_agent_is_set_up_on_wsl_and_ssh_machines_with_this_computers_command() {
        let ssh = [Hop::Ssh { host: "build-box".into() }];
        let wsl = [Hop::Wsl { distro: "Ubuntu-24.04".into() }];
        for hops in [&ssh[..], &wsl[..]] {
            let setup = &offer(Some(hops), false, "claude")["setup"];
            assert_eq!(setup["name"], "Claude Code");
            assert_eq!(
                setup["command"],
                "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash"
            );
            assert_eq!(setup["argv"][0], "sh");
            assert!(setup["argv"][2].as_str().unwrap().ends_with(
                "sh -c 'curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash'"
            ));
            assert_eq!(setup["refusal"], install::REFUSAL);
        }
        // Every agent with an installer is offered; one with none, or unknown, is not.
        for installer in install::INSTALLERS {
            assert_eq!(offer(Some(&ssh), false, installer.agent)["setup"]["command"], installer.command);
        }
        assert!(offer(Some(&ssh), false, "nobody")["setup"].is_null());
    }

    #[test]
    fn a_container_a_sandbox_and_a_shared_machine_get_no_setup() {
        let container =
            [Hop::Ssh { host: "build-box".into() }, Hop::Docker { container: "api".into(), runtime: Runtime::Docker }];
        assert!(offer(Some(&container), false, "claude")["setup"].is_null());
        // Not saved on this computer: a sandbox, or an identity it does not know.
        assert!(offer(None, false, "claude")["setup"].is_null());
        assert!(offer(Some(&[]), false, "claude")["setup"].is_null());
        assert!(offer(Some(&[Hop::Ssh { host: "build-box".into() }]), true, "claude")["setup"].is_null());
    }
}
