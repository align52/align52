//! `agents.update` through a real core, with made-up programs: a stub named
//! `claude` whose version is a line in a file, which its own `update`
//! changes, refuses to change, or asks about. No real agent, no network.
#![cfg(unix)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use align52_proto::{
    AgentHealth, Agents, Capture, Code, DetectAgents, Session, SessionState, ThoughtId,
    UpdateAgent, UpdateState, call,
};
use common::*;

/// The stub: what it is asked goes to `asked`, and `update` runs the script
/// in the file `update`.
const STUB: &str = r#"#!/bin/sh
at="$HOME/stub"
case "$1" in
  --version) echo "$(cat "$at/version") (Claude Code)" ;;
  auth) echo '{"loggedIn": true, "email": "someone@example.test"}' ;;
  update) echo "$*" >>"$at/asked"; env >"$at/env"; . "$at/update" ;;
  *) exec sleep 600 ;;
esac
"#;

struct Machine {
    core: Core,
    home: PathBuf,
    bin: PathBuf,
}

fn runnable(file: &Path, text: &str) {
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, text).unwrap();
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// A core whose PATH has the stub at 2.1.80. `versions`: installed as its
/// maker does it, a file per version and a link to one of them.
fn machine(data: &Folder, versions: bool) -> Machine {
    let home = data.0.join("home");
    let bin = data.0.join("bin");
    std::fs::create_dir_all(home.join("stub")).unwrap();
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(home.join("stub/version"), "2.1.80\n").unwrap();
    if versions {
        let file = data.0.join("share/claude/versions/2.1.80");
        runnable(&file, STUB);
        std::os::unix::fs::symlink(file, bin.join("claude")).unwrap();
    } else {
        runnable(&bin.join("claude"), STUB);
    }
    let path = path_with(&bin);
    let core = Core::start_env(&data.0, &[], &[("PATH", &path)]);
    Machine { core, home, bin }
}

impl Machine {
    fn updates_by(&self, script: &str) {
        std::fs::write(self.home.join("stub/update"), script).unwrap();
    }
}

fn look(unchecked: bool) -> DetectAgents {
    DetectAgents {
        agents: Some(vec!["claude".into()]),
        unchecked,
    }
}

fn ask(agent: &str) -> UpdateAgent {
    UpdateAgent {
        agent: agent.into(),
    }
}

fn claude(model: &Model) -> &AgentHealth {
    &model.agents["claude"]
}

/// The state of its update, and the line that says why.
fn said(row: &AgentHealth) -> (Option<UpdateState>, Option<&str>) {
    let run = row.update.as_ref().and_then(|u| u.run.as_ref());
    (run.map(|r| r.state), run.and_then(|r| r.why.as_deref()))
}

#[test]
fn an_update_runs_the_makers_command_and_the_row_says_what_becomes_of_it() {
    let data = Folder::new("au");
    let m = machine(&data, false);
    let mut w = m.core.watch();
    // What nobody has looked at is not updated: nothing is known of it.
    let e = w.refused::<call::AgentsUpdate>(&ask("claude"));
    assert_eq!(e.code, Code::Conflict, "{e}");
    let Agents { agents } = w.ok::<call::AgentsDetect>(&look(false));
    assert_eq!(agents[0].version.as_deref(), Some("2.1.80"));
    let way = agents[0].update.as_ref().expect("it can be updated");
    assert_eq!(
        (way.command.as_str(), way.keeps_sessions),
        ("claude update", false)
    );

    // It holds at a file of the test's, so that the running state is seen.
    m.updates_by(
        "echo Checking; while [ ! -e \"$at/go\" ]; do sleep 0.02; done; \
         echo 2.1.201 >\"$at/version\"; echo 'Updated to 2.1.201'",
    );
    w.ok::<call::AgentsUpdate>(&ask("claude"));
    w.until("the update runs", |m| {
        said(claude(m)).0 == Some(UpdateState::Running)
    });
    // Asked again it goes on as it is, and a look meanwhile leaves it.
    w.ok::<call::AgentsUpdate>(&ask("claude"));
    let row = w.ok::<call::AgentsDetect>(&look(false)).agents.remove(0);
    assert_eq!(said(&row).0, Some(UpdateState::Running));
    std::fs::write(m.home.join("stub/go"), "").unwrap();
    w.until("the new version is read", |m| {
        claude(m).version.as_deref() == Some("2.1.201")
    });
    // The version and the end of the update came in one change.
    assert_eq!(said(claude(&w.model)), (None, None));
    let asked = std::fs::read_to_string(m.home.join("stub/asked")).unwrap();
    assert_eq!(asked, "update\n", "once, and with nothing else");
    // Nothing of Align52's own is in its environment.
    let env = std::fs::read_to_string(m.home.join("stub/env")).unwrap();
    assert!(env.contains("PATH="));
    assert!(!env.contains("ALIGN52_"), "{env}");

    // An agent without a command of its maker's that Align52 knows, and one
    // Align52 does not have.
    for agent in ["pi", "nobody"] {
        w.call::<call::AgentsDetect>(&DetectAgents {
            agents: Some(vec!["pi".into()]),
            unchecked: true,
        })
        .unwrap();
        let e = w.refused::<call::AgentsUpdate>(&ask(agent));
        assert_eq!(e.code, Code::Invalid, "{agent}: {e}");
    }
}

#[test]
fn an_update_that_fails_asks_or_changes_nothing_says_so_until_the_version_changes() {
    let data = Folder::new("af");
    let m = machine(&data, false);
    let mut w = m.core.watch();
    w.ok::<call::AgentsDetect>(&look(false));
    let ends = [
        (
            "echo 'npm error code EACCES' >&2; exit 243",
            (Some(UpdateState::Failed), Some("npm error code EACCES")),
        ),
        (
            "printf '[sudo] password for sam: '; read word || exit 1",
            (Some(UpdateState::Asks), Some("[sudo] password for sam:")),
        ),
        (
            "echo 'Claude Code is up to date (2.1.80)'",
            (
                Some(UpdateState::Unchanged),
                Some("Claude Code is up to date (2.1.80)"),
            ),
        ),
    ];
    for (script, end) in ends {
        m.updates_by(script);
        w.ok::<call::AgentsUpdate>(&ask("claude"));
        w.until("the update runs", |m| {
            said(claude(m)).0 == Some(UpdateState::Running)
        });
        w.until("it has ended", |m| {
            said(claude(m)).0 != Some(UpdateState::Running)
        });
        assert_eq!(said(claude(&w.model)), end);
        assert_eq!(claude(&w.model).version.as_deref(), Some("2.1.80"));
        // A look that finds the same version leaves it said.
        let row = w.ok::<call::AgentsDetect>(&look(false)).agents.remove(0);
        assert_eq!(said(&row), end);
    }
    // Updated in a terminal meanwhile: the next look ends it.
    std::fs::write(m.home.join("stub/version"), "2.1.201\n").unwrap();
    let row = w.ok::<call::AgentsDetect>(&look(false)).agents.remove(0);
    assert_eq!(row.version.as_deref(), Some("2.1.201"));
    assert_eq!(said(&row), (None, None));
}

/// A program that is another file now is looked at again without being asked
/// for, though this core ran its commands before.
#[test]
fn an_agent_that_updated_itself_is_read_again_at_the_next_look() {
    let data = Folder::new("ar");
    let m = machine(&data, false);
    let mut w = m.core.watch();
    w.ok::<call::AgentsDetect>(&look(false));
    std::fs::write(m.home.join("stub/version"), "2.1.201\n").unwrap();
    // The same program: its commands do not run again.
    let row = w.ok::<call::AgentsDetect>(&look(true)).agents.remove(0);
    assert_eq!(row.version.as_deref(), Some("2.1.80"));
    // Put in its place as an installer does.
    let next = data.0.join("next");
    runnable(&next, STUB);
    std::fs::rename(&next, m.bin.join("claude")).unwrap();
    w.ok::<call::AgentsDetect>(&look(true));
    w.until("the new version is read", |m| {
        claude(m).version.as_deref() == Some("2.1.201")
    });
}

#[test]
fn an_agent_with_running_sessions_is_updated_only_where_they_keep_their_program() {
    for versions in [false, true] {
        let data = Folder::new(if versions { "av" } else { "as" });
        let m = machine(&data, versions);
        m.updates_by("echo 2.1.201 >\"$at/version\"");
        let mut s = Scene::on(m.core, data).running("claude");
        let row = s.w.ok::<call::AgentsDetect>(&look(false)).agents.remove(0);
        assert_eq!(row.update.unwrap().keeps_sessions, versions);
        s.w.ok::<call::ThoughtCapture>(&Capture {
            project_id: Some(s.project),
            agent: Some("claude".into()),
            ..typed(ThoughtId::mint(), "")
        });
        s.w.until("its session runs", |m| {
            let runs = |s: &Session| s.agent == "claude" && s.terminal_id.is_some();
            m.sessions.values().any(runs)
        });
        if versions {
            s.w.ok::<call::AgentsUpdate>(&ask("claude"));
            s.w.until("the new version is read", |m| {
                claude(m).version.as_deref() == Some("2.1.201")
            });
            // The session went on.
            let on = |s: &Session| s.state != SessionState::Ended;
            assert!(s.w.model.sessions.values().all(on));
        } else {
            let e = s.w.refused::<call::AgentsUpdate>(&ask("claude"));
            assert_eq!(e.code, Code::Conflict);
            assert_eq!(
                e.message,
                "One Claude Code session runs. End it before the update."
            );
            assert!(!m.home.join("stub/asked").exists());
        }
    }
}
