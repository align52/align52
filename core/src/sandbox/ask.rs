//! `session.sandbox`: an agent a person runs outside a sandbox asks for one
//! (`align52 sandbox`; design/agent-setup/NOTES.md §7, "An agent outside").
//!
//! The core starts nothing. It decides whether the request may be passed
//! on, and says it once on the session's row; the workspace window that
//! shows the session asks the person, and only once they agree starts the
//! sandbox with the code path of its New session sheet
//! (ui/src/workspace/sandbox-ask.ts). So the host's rule stands: only a
//! workspace window manages sandboxes. A running sandbox is never changed,
//! and neither is the project's stored network.

use align52_proto::call::{Code, Error};
use align52_proto::{
    AskSandbox, Project, ProjectKind, SandboxAsk, SandboxAsked, Session, SessionId, Uuid,
};

use crate::calls::{Caller, Cx};
use crate::effects::{self, stored};

/// What a core inside a sandbox answers. Nothing inside a sandbox opens,
/// changes or widens one.
pub(crate) const INSIDE: &str = "Sandboxes are managed from outside a sandbox.";
/// What a core on a WSL or SSH environment answers.
pub(crate) const ENVIRONMENT: &str =
    "Sandboxes are opened from a session on the computer Align52 runs on, not from an environment.";
const NO_AGENT: &str = "No agent runs in this terminal. Run the command from an agent’s session.";
const NO_GIT: &str = "Sandboxes require a Git repository.";
const NO_WINDOW: &str =
    "No Align52 window is open to start the sandbox. Open Align52 and run the command again.";

/// Where this core runs, as its own process was started: a sandbox's core
/// has `ALIGN52_SANDBOX=1` from its container's start, an environment's
/// core is a remote service. Neither is read from the call, from the
/// asking command's environment or from anything else a session can set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Place {
    pub sandbox: bool,
    pub environment: bool,
}

impl Place {
    pub(crate) fn here() -> Place {
        Place {
            sandbox: std::env::var("ALIGN52_SANDBOX").as_deref() == Ok("1"),
            environment: crate::secrets::remote(),
        }
    }
}

/// Whether a request is passed on, and as what: the session it is said
/// on, and what the asking command is told. A sandbox's core is a remote
/// service too, so the sandbox is looked at first.
pub(crate) fn decide(
    place: Place,
    session: Option<&Session>,
    project: Option<&Project>,
    ask: AskSandbox,
) -> Result<(SessionId, SandboxAsked), Error> {
    if place.sandbox {
        return Err(Error::new(Code::Denied, INSIDE));
    }
    if place.environment {
        return Err(Error::new(Code::Denied, ENVIRONMENT));
    }
    let session = session
        .filter(|s| !s.agent.trim().is_empty())
        .ok_or_else(|| Error::new(Code::Invalid, NO_AGENT))?;
    let project = project
        .filter(|p| p.kind == ProjectKind::Folder && p.git)
        .ok_or_else(|| Error::new(Code::Invalid, NO_GIT))?;
    if project
        .sandbox_image
        .as_deref()
        .is_none_or(|image| image.trim().is_empty())
    {
        let why = format!(
            "Set a sandbox image for {} in Settings first.",
            project.name
        );
        return Err(Error::new(Code::Invalid, why));
    }
    let asked = SandboxAsked {
        project: project.name.clone(),
        // For this one sandbox: the project's own setting is not written.
        network: ask.network.or(project.sandbox_network).unwrap_or_default(),
    };
    Ok((session.id, asked))
}

/// `session.sandbox`.
pub(crate) fn ask(cx: &mut Cx, args: AskSandbox) -> Result<SandboxAsked, Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(
            Code::Denied,
            "session.sandbox needs a session token",
        ));
    };
    let place = Place::here();
    // Refused there before anything of the session is read.
    let (session, project) = if place.sandbox || place.environment {
        (None, None)
    } else {
        effects::read(cx.core, |tx| {
            let session = tx.terminal_session(terminal)?;
            let project = match &session {
                Some(s) => tx.project(s.project_id)?,
                None => None,
            };
            Ok((session, project))
        })?
    };
    let (session, asked) = decide(place, session.as_ref(), project.as_ref(), args)?;
    let ask = SandboxAsk {
        id: Uuid::now_v7(),
        network: asked.network,
    };
    match cx.core.say_sandbox_ask(session, ask).map_err(stored)? {
        true => Ok(asked),
        false => Err(Error::new(Code::Gone, NO_WINDOW)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::{Isolate, ProjectId, Rev, SandboxNetwork, SessionState};

    const HERE: Place = Place {
        sandbox: false,
        environment: false,
    };

    fn session(agent: &str) -> Session {
        let project_id = ProjectId::mint();
        Session {
            id: SessionId::mint(),
            rev: Rev::ZERO,
            project_id,
            agent: agent.into(),
            terminal_id: None,
            adopted: false,
            state: SessionState::Working,
            thought_id: None,
            turn: 1,
            resume: None,
            name: None,
            named_at: None,
            model: None,
            cwd: "/home/someone/web-shop".into(),
            exit: None,
            error: None,
            lost: false,
            activity: Vec::new(),
            sandbox_ask: None,
        }
    }

    fn project(git: bool, image: Option<&str>, network: Option<SandboxNetwork>) -> Project {
        Project {
            id: ProjectId::mint(),
            rev: Rev::ZERO,
            name: "web-shop".into(),
            folder: "/home/someone/web-shop".into(),
            kind: ProjectKind::Folder,
            color: String::new(),
            aliases: Vec::new(),
            git,
            isolate: Isolate::default(),
            sandbox_image: image.map(Into::into),
            sandbox_network: network,
            open: true,
            available: true,
        }
    }

    fn why(place: Place, session: Option<&Session>, project: Option<&Project>) -> (Code, String) {
        let e = decide(place, session, project, AskSandbox::default()).unwrap_err();
        (e.code, e.message)
    }

    #[test]
    fn a_request_takes_the_projects_network_unless_it_names_one_and_never_writes_it() {
        let s = session("codex");
        let p = project(true, Some("node:22-bookworm"), Some(SandboxNetwork::Full));
        let (said_on, asked) = decide(HERE, Some(&s), Some(&p), AskSandbox::default()).unwrap();
        assert_eq!(said_on, s.id);
        assert_eq!(
            (asked.project.as_str(), asked.network),
            ("web-shop", SandboxNetwork::Full)
        );
        // Named for this one sandbox: the project's row is only read.
        let none = AskSandbox {
            network: Some(SandboxNetwork::None),
        };
        let before = p.clone();
        let (_, asked) = decide(HERE, Some(&s), Some(&p), none).unwrap();
        assert_eq!(asked.network, SandboxNetwork::None);
        assert_eq!(p, before);
        // A project that never chose reaches model providers only.
        let unset = project(true, Some("node:22-bookworm"), None);
        let (_, asked) = decide(HERE, Some(&s), Some(&unset), AskSandbox::default()).unwrap();
        assert_eq!(asked.network, SandboxNetwork::Providers);
    }

    #[test]
    fn nothing_inside_a_sandbox_or_on_an_environment_opens_one() {
        let s = session("claude");
        let p = project(true, Some("debian:bookworm"), None);
        let inside = Place {
            sandbox: true,
            // A sandbox's core is a remote service too: it is told about the sandbox.
            environment: true,
        };
        assert_eq!(
            why(inside, Some(&s), Some(&p)),
            (Code::Denied, INSIDE.into())
        );
        let environment = Place {
            sandbox: false,
            environment: true,
        };
        assert_eq!(
            why(environment, Some(&s), Some(&p)),
            (Code::Denied, ENVIRONMENT.into())
        );
        // The network asked for changes neither answer.
        let full = AskSandbox {
            network: Some(SandboxNetwork::Full),
        };
        assert_eq!(
            decide(inside, Some(&s), Some(&p), full)
                .unwrap_err()
                .message,
            INSIDE
        );
    }

    #[test]
    fn a_request_needs_an_agent_a_git_project_and_its_sandbox_image() {
        let s = session("codex");
        let p = project(true, Some("node:22-bookworm"), None);
        assert_eq!(why(HERE, None, Some(&p)), (Code::Invalid, NO_AGENT.into()));
        assert_eq!(
            why(HERE, Some(&session(" ")), Some(&p)),
            (Code::Invalid, NO_AGENT.into())
        );
        assert_eq!(why(HERE, Some(&s), None), (Code::Invalid, NO_GIT.into()));
        let plain = project(false, Some("node:22-bookworm"), None);
        assert_eq!(
            why(HERE, Some(&s), Some(&plain)),
            (Code::Invalid, NO_GIT.into())
        );
        let scratch = Project {
            kind: ProjectKind::Scratch,
            ..p.clone()
        };
        assert_eq!(
            why(HERE, Some(&s), Some(&scratch)),
            (Code::Invalid, NO_GIT.into())
        );
        for image in [None, Some("  ")] {
            let bare = project(true, image, None);
            assert_eq!(
                why(HERE, Some(&s), Some(&bare)),
                (
                    Code::Invalid,
                    "Set a sandbox image for web-shop in Settings first.".into()
                )
            );
        }
    }
}
