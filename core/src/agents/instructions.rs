//! Instruction channels supported by the launch form of each adapter.
use super::Agent;

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Channel {
    Append,
    Hook,
    OpenCode,
    #[cfg(feature = "fixtures")]
    Fixture,
    Message,
}

impl Channel {
    pub fn of(agent: &dyn Agent) -> Self {
        match agent.id() {
            "claude" | "pi" => Self::Append,
            "codex" => Self::Hook,
            "opencode" => Self::OpenCode,
            #[cfg(feature = "fixtures")]
            "fixture" | "fixture-probed" | "fixture-silent" => Self::Fixture,
            _ => Self::Message,
        }
    }

    pub fn configure(
        self,
        instructions: &str,
        argv: &mut Vec<String>,
        env: &mut Vec<(&'static str, String)>,
    ) {
        if instructions.is_empty() {
            return;
        }
        match self {
            Self::Append => {
                argv.splice(1..1, ["--append-system-prompt".into(), instructions.into()]);
            }
            #[cfg(feature = "fixtures")]
            Self::Fixture => {
                let message = argv.len() - 1;
                argv.splice(
                    message..message,
                    ["--instructions".into(), instructions.into()],
                );
            }
            Self::OpenCode => env.push(("ALIGN52_START_INSTRUCTIONS", instructions.into())),
            Self::Hook | Self::Message => {}
        }
    }
}
