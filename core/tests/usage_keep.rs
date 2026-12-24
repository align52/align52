//! `usage.export` and `usage.keep` (design, “Project workspace”): only Align52's own host gives up a sandbox's usage or
//! keeps it, here on the real binary over its socket. A window, the command line, a session or a connection with no
//! key is refused; what the host keeps twice counts once.

use align52_core::client::{self, Client};
use align52_proto::call::{self, Code};
use align52_proto::{
    Auth, DeviceId, Empty, Hello, Identity, KeepUsage, Known, ProjectId, Register, Role, Secret,
    Tokens, UsageKept, UsageKeptTurn, UsageSession, UsageTurn, VERSION, Versions,
};

mod common;

use common::*;

/// A connection in `role` as a newly registered device, or with no key at all.
fn connect(core: &Core, role: Role, device: bool) -> Client {
    let stream = client::connect(&core.data).unwrap();
    #[cfg(unix)]
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(20)))
        .unwrap();
    let auth = device.then(|| Auth::Device {
        device: DeviceId::mint(),
        key: Secret([3; 32]),
        register: Some(Register {
            name: "test".into(),
        }),
    });
    let hello = Hello {
        v: Versions(VERSION, VERSION),
        role,
        client: "test".into(),
        auth,
        abilities: Vec::new(),
    };
    Client::hello(stream, hello).unwrap().unwrap()
}

fn sandbox_usage(project: ProjectId) -> KeepUsage {
    let tokens = Tokens {
        input: Some(30),
        output: Some(12),
        total: 42,
        ..Default::default()
    };
    let at = |ms| align52_proto::Time::new(ms).unwrap();
    KeepUsage {
        project,
        source: "019a8b6c-7d10-7000-8000-00000000a52a".into(),
        sessions: vec![UsageKept {
            session: UsageSession {
                agent: "claude".into(),
                session: "7f3a".into(),
                terminal: None,
                folder: None,
                project: None,
                models: vec!["claude-opus".into()],
                first: at(1_000),
                last: at(2_000),
                tokens: tokens.clone(),
                sub_agents: Tokens::default(),
                agent_cost_usd: None,
                value_usd: None,
                known: Known::Measured,
                note: None,
                unread: 0,
                read: at(2_000),
                turns: vec![],
                more_turns: 0,
                waits: vec![],
                worker: false,
            },
            turns: vec![UsageKeptTurn {
                turn: "msg_01".into(),
                usage: UsageTurn {
                    time: at(1_000),
                    end: at(2_000),
                    model: Some("claude-opus".into()),
                    sub_agent: false,
                    tokens,
                    writes: vec![],
                },
            }],
        }],
    }
}

#[test]
fn only_the_host_gives_up_or_keeps_a_sandboxs_usage() {
    let data = Folder::new("tt");
    let core = Core::start(&data);
    let project = ProjectId::mint();
    let usage = sandbox_usage(project);

    // A window, the command line, and a connection with no key: refused, and nothing is kept.
    for (role, device) in [(Role::Page, true), (Role::Cli, true), (Role::Host, false)] {
        let mut c = connect(&core, role, device);
        let export = c.call::<call::UsageExport>(&Empty {}).unwrap();
        let keep = c.call::<call::UsageKeep>(&usage).unwrap();
        assert_eq!(export.err().map(|e| e.code), Some(Code::Denied), "{role:?}");
        assert_eq!(keep.err().map(|e| e.code), Some(Code::Denied), "{role:?}");
    }

    // The host keeps it, twice: it is kept once, under the real project, and given up with its figures only.
    let mut host = connect(&core, Role::Host, true);
    assert_eq!(host.welcome.identity, Identity::Device);
    host.call::<call::UsageKeep>(&usage).unwrap().unwrap();
    host.call::<call::UsageKeep>(&usage).unwrap().unwrap();
    let export = host.call::<call::UsageExport>(&Empty {}).unwrap().unwrap();
    let kept: Vec<_> = export
        .sessions
        .iter()
        .filter(|k| k.session.session == "sandbox-019a8b6c-7d10-7000-8000-00000000a52a-7f3a")
        .collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].turns.len(), 1);
    assert_eq!(
        kept[0].turns[0].usage.tokens.total, 42,
        "kept twice, counted once"
    );
    assert_eq!(
        (kept[0].session.folder.as_deref(), kept[0].session.terminal),
        (None, None)
    );
}
