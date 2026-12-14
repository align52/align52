//! Exercise the real CLI and compose/bootstrap shared by R1 and R2. The
//! ignored case is run explicitly inside scripts/remote-bench's lifetime.
#![cfg(unix)]
mod common;

use align52_proto::{
    mux::{self, Frame, Kind, Message},
    rollout::{self, Probe},
    target::{self, Hop, Runtime},
};
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct Wire {
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    _guard: common::Watchdog,
}

impl Wire {
    fn start(cmd: &mut Command) -> Self {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let guard = common::Watchdog::new(&child, Default::default());
        Self {
            input: child.stdin.take(),
            output: BufReader::new(child.stdout.take().unwrap()),
            child,
            _guard: guard,
        }
    }
    fn send(&mut self, frame: Frame) {
        frame.write(self.input.as_mut().unwrap()).unwrap();
    }
    fn next(&mut self) -> Frame {
        Frame::read(&mut self.output)
            .unwrap()
            .expect("proxy closed before its reply")
    }
    fn hello(&mut self) -> String {
        self.send(
            mux::Control::encode(Message::Hello {
                build: "test".into(),
            })
            .unwrap(),
        );
        let Message::Machine {
            build,
            capabilities,
            ..
        } = mux::Control::decode(&self.next()).unwrap()
        else {
            panic!("expected machine")
        };
        assert!(capabilities.iter().any(|name| name == "core"));
        build
    }
    fn core_hello(&mut self, build: &str) {
        use align52_proto as p;
        self.send(Frame::empty(1, Kind::Open));
        let mut bytes = vec![];
        p::encode_control(
            &p::Control::Hello(p::Hello {
                v: p::Versions(1, 1),
                role: p::Role::Cli,
                client: "remote-test".into(),
                auth: None,
                abilities: vec![],
            }),
            &mut bytes,
        )
        .unwrap();
        self.send(Frame {
            channel: 1,
            kind: Kind::Data,
            payload: bytes,
        });
        let mut decoder = p::Decoder::new();
        loop {
            let frame = self.next();
            assert_eq!(frame.channel, 1);
            if frame.kind == Kind::Ack {
                continue;
            }
            assert_eq!(frame.kind, Kind::Data);
            decoder.push(&frame.payload);
            self.send(Frame::empty(1, Kind::Ack));
            if let Some(reply) = decoder.next_frame().unwrap() {
                let p::Frame::Control(p::Control::Welcome(w)) = reply else {
                    panic!("expected core welcome")
                };
                assert_eq!(w.build, build);
                assert_eq!(w.v, 1);
                break;
            }
        }
        self.send(Frame::empty(1, Kind::Close));
        assert_eq!(self.next().kind, Kind::Close);
    }
    fn ended(&mut self, success: bool) {
        self.input.take();
        assert_eq!(self.child.wait().unwrap().success(), success);
    }
}

impl Drop for Wire {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn a_link_waiting_for_credit_leaves_another_link_free() {
    use std::os::unix::net::UnixListener;
    let folder = common::Folder::new("remote");
    let listener = UnixListener::bind(folder.0.join("core.sock")).unwrap();
    let mut wire = Wire::start(
        Command::new(common::EXE)
            .arg("proxy")
            .arg("--data")
            .arg(&folder.0)
            .arg("--mux")
            .env("HOME", &folder.0),
    );
    wire.hello();
    let peer = std::thread::spawn(move || {
        let (mut stalled, _) = listener.accept().unwrap();
        // One byte at a time, synchronised by the test. No socket chunking assumption.
        for n in 0..=mux::WINDOW {
            let mut byte = [0];
            stalled.read_exact(&mut byte).unwrap();
            assert_eq!(byte, [n as u8]);
            stalled.write_all(&byte).unwrap();
        }
        let (mut other, _) = listener.accept().unwrap();
        other.write_all(b"independent").unwrap();
        let mut end = vec![];
        other.read_to_end(&mut end).unwrap();
        assert_eq!(end, b"last");
    });
    wire.send(Frame::empty(1, Kind::Open));
    for n in 0..=mux::WINDOW {
        wire.send(Frame {
            channel: 1,
            kind: Kind::Data,
            payload: vec![n as u8],
        });
        let mut ack = false;
        let mut data = false;
        while !ack || (n < mux::WINDOW && !data) {
            let f = wire.next();
            assert_eq!(f.channel, 1);
            match f.kind {
                Kind::Ack => ack = true,
                Kind::Data if n < mux::WINDOW => {
                    assert_eq!(f.payload, [n as u8]);
                    data = true;
                }
                _ => panic!("sent beyond its credit"),
            }
        }
    }
    wire.send(Frame::empty(2, Kind::Open));
    let f = wire.next();
    assert_eq!(
        (f.channel, f.kind, &f.payload[..]),
        (2, Kind::Data, &b"independent"[..])
    );
    wire.send(Frame::empty(1, Kind::Ack));
    assert_eq!(wire.next().payload, [mux::WINDOW as u8]);
    wire.send(Frame {
        channel: 2,
        kind: Kind::Data,
        payload: b"last".to_vec(),
    });
    wire.send(Frame::empty(2, Kind::Close));
    peer.join().unwrap();
    wire.ended(true);
}

#[test]
fn truncated_mux_input_fails_the_proxy() {
    let folder = common::Folder::new("remote");
    let mut wire = Wire::start(
        Command::new(common::EXE)
            .arg("proxy")
            .arg("--data")
            .arg(&folder.0)
            .arg("--mux")
            .env("HOME", &folder.0),
    );
    wire.hello();
    wire.input
        .as_mut()
        .unwrap()
        .write_all(&[0, 0, 0, 1, 1])
        .unwrap();
    wire.ended(false);
}

/// A data folder that cannot hold the proxy's socket. Here its path is longer than a socket's
/// name may be: a stand-in for a folder on a Windows drive under WSL, which holds none at all.
#[test]
fn a_data_folder_that_cannot_hold_a_socket_is_refused_with_its_reason() {
    let folder = common::Folder::new("remote");
    let data = folder.0.join("d".repeat(120));
    let mut wire = Wire::start(
        Command::new(common::EXE)
            .arg("proxy")
            .arg("--data")
            .arg(&data)
            .arg("--mux")
            .env("HOME", &folder.0),
    );
    wire.send(
        mux::Control::encode(Message::Hello {
            build: "test".into(),
        })
        .unwrap(),
    );
    assert!(matches!(
        mux::Control::decode(&wire.next()).unwrap(),
        Message::Error {
            id: None,
            channel: None,
            code: mux::ErrorCode::Unsupported,
        }
    ));
    wire.ended(false);
}

#[test]
#[ignore = "scripts/remote-bench/check-linux.sh builds both cores and owns the containers"]
fn rollout_through_shells_and_fish_ssh_reaches_a_real_core() {
    use sha2::{Digest, Sha256};
    let dir = std::env::var("A52RT_ARTIFACTS").unwrap();
    let dir = Path::new(&dir);
    let manifest: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap();
    let artifact = |arch| &manifest["targets"][format!("{arch}-unknown-linux-musl")];
    let x86 = artifact("x86_64")["binary"]["sha256"].as_str().unwrap();
    let arm = artifact("aarch64")["binary"]["sha256"].as_str().unwrap();
    let transport = |hop: &Hop, command: &[String]| {
        let argv = target::compose(std::slice::from_ref(hop), command).unwrap();
        let mut cmd = Command::new(&argv[0]);
        if matches!(hop, Hop::Ssh { .. }) {
            cmd.args(["-F", &std::env::var("A52RT_SSH_CONFIG").unwrap()]);
        }
        cmd.args(&argv[1..]);
        cmd
    };
    let start = |hop: &Hop, name: &str, x: &str, a: &str| {
        Wire::start(&mut transport(hop, &rollout::command(name, x, a)))
    };
    let unpublished = |hop: &Hop| {
        let command = [
            "sh",
            "-ec",
            r#"
            dir="$HOME/.local/share/align52/bin/$1"
            [ ! -e "$dir/align52" ] && [ ! -L "$dir/align52" ] || exit 1
            set -- "$dir"/.push.*
            [ ! -e "$1" ]"#,
            "check",
            build,
        ]
        .map(str::to_owned);
        assert!(transport(hop, &command).status().unwrap().success());
    };
    let upload = |wire: &mut Wire, marker: Probe, truncate: bool| {
        let arch = match marker {
            Probe::NeedArm => "aarch64",
            Probe::NeedX86 => "x86_64",
            _ => panic!("expected upload"),
        };
        let gz = &artifact(arch)["gzip"];
        let bytes = std::fs::read(dir.join(gz["file"].as_str().unwrap())).unwrap();
        assert_eq!(
            Sha256::digest(&bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>(),
            gz["sha256"].as_str().unwrap()
        );
        let pipe = wire.input.as_mut().unwrap();
        pipe.write_all(&(bytes.len() as u64).to_be_bytes()).unwrap();
        pipe.write_all(if truncate {
            &bytes[..bytes.len() / 2]
        } else {
            &bytes
        })
        .unwrap();
    };
    for hop in [
        Hop::Docker {
            container: std::env::var("A52RT_ALPINE").unwrap(),
            runtime: Runtime::Docker,
        },
        Hop::Docker {
            container: std::env::var("A52RT_DEBIAN").unwrap(),
            runtime: Runtime::Docker,
        },
        Hop::Ssh {
            host: "a52rt-inside".into(),
        },
        Hop::Ssh {
            host: "a52rt-jump".into(),
        },
    ] {
        let mut short = start(&hop, build, x86, arm);
        let marker = rollout::probe(&mut short.output).unwrap();
        upload(&mut short, marker, true);
        short.ended(false);
        unpublished(&hop);
        let wrong = "0".repeat(64);
        let mut mismatch = start(&hop, build, &wrong, &wrong);
        let marker = rollout::probe(&mut mismatch.output).unwrap();
        upload(&mut mismatch, marker, false);
        mismatch.ended(false);
        unpublished(&hop);

        let mut a = start(&hop, build, x86, arm);
        let mut b = start(&hop, build, x86, arm);
        // Both have committed to a miss before either receives any payload.
        let ma = rollout::probe(&mut a.output).unwrap();
        let mb = rollout::probe(&mut b.output).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| upload(&mut a, ma, false));
            upload(&mut b, mb, false);
        });
        for wire in [&mut a, &mut b] {
            assert_eq!(rollout::probe(&mut wire.output).unwrap(), Probe::Ready);
            assert_eq!(wire.hello(), build);
            wire.core_hello(build);
            wire.ended(true);
        }
        let mut warm = start(&hop, build, x86, arm);
        assert_eq!(rollout::probe(&mut warm.output).unwrap(), Probe::Ready);
        assert_eq!(warm.hello(), build);
        warm.ended(true);
    }
}

#[test]
fn a_remote_fixture_keeps_its_question_and_session_through_reconnect() {
    use align52_core::store::Store;
    use align52_proto::{AgentCommand, CallId, PrefValue, Request, Time, Uuid};
    use serde_json::json;

    if !cfg!(target_os = "macos") && std::env::var_os("A52RT_REMOTE_SESSION_CONTAINERS").is_none() {
        return;
    }
    let laptop = common::Folder::new("laptop-command");
    let (mut store, _) = Store::open(&laptop.0.join("core.db"), Time::ZERO).unwrap();
    let value = Uuid::new_v4().simple().to_string();
    let name = "S1B_FIXTURE_KEY";
    let mut tx = store.begin().unwrap();
    tx.put_pref(&PrefValue::AgentCommands(vec![AgentCommand {
        agent: "fixture".into(),
        command: format!("{name}='{value}' fixture print:ordinary-argument"),
    }]))
    .unwrap();
    tx.commit().unwrap();
    let mut start = Request {
        id: CallId(0),
        name: "terminal.open".into(),
        args: json!({"start":{"agent":"fixture"},"cols":110,"rows":30,"credit":400000}),
    };
    assert!(!Store::prepare_target_start(&laptop.0, &mut start, false, None).unwrap());
    let mut managed = Request {
        id: CallId(0),
        name: "thought.capture".into(),
        args: json!({"agent":"fixture","source":"typed","strokes":[],"text":""}),
    };
    assert!(!Store::prepare_target_start(&laptop.0, &mut managed, false, None).unwrap());
    // The test driver receives its two canaries on a private pipe. Only the
    // request produced by the production laptop code goes to the target.
    let mut python = Command::new("python3");
    python.arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/remote_session.py"));
    if std::env::var_os("A52RT_REMOTE_SESSION_CONTAINERS").is_none() {
        python.arg(common::EXE);
    }
    let mut driver = python.stdin(Stdio::piped()).spawn().unwrap();
    serde_json::to_writer(
        driver.stdin.take().unwrap(),
        &json!({"request":start, "managed":managed, "name":name,"value":value}),
    )
    .unwrap();
    assert!(driver.wait().unwrap().success());
}

fn local_proxy(folder: &Path) -> Wire {
    let mut wire = Wire::start(
        Command::new(common::EXE)
            .args(["proxy", "--data"])
            .arg(folder)
            .arg("--mux")
            .env("HOME", folder)
            .env("PATH", folder),
    );
    wire.hello();
    wire
}

#[test]
#[cfg(not(target_os = "linux"))]
fn a_runner_without_socket_ownership_information_refuses_the_port() {
    let folder = common::Folder::new("preview-owner");
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let mut wire = local_proxy(&folder.0);
    let port = listener.local_addr().unwrap().port().try_into().unwrap();
    wire.send(mux::Control::encode(Message::PortDial { channel: 1, port }).unwrap());
    assert!(matches!(
        mux::Control::decode(&wire.next()).unwrap(),
        Message::Error {
            channel: Some(1),
            code: mux::ErrorCode::Unsupported,
            ..
        }
    ));
    wire.ended(true);
}

#[test]
#[cfg(target_os = "linux")]
fn port_channels_drain_close_and_share_the_limit_on_both_loopbacks() {
    use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};
    let folder = common::Folder::new("ports");
    let mut wire = local_proxy(&folder.0);
    let mut held = Vec::new();
    for channel in 1..=mux::MAX_CHANNELS as u32 {
        let listener = if channel % 2 == 0 {
            TcpListener::bind((Ipv6Addr::LOCALHOST, 0))
        } else {
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        }
        .unwrap();
        let port = listener.local_addr().unwrap().port().try_into().unwrap();
        // The proxy reads who owns the server's side once the server has taken the connection:
        // until then the kernel names nobody. So the server takes it while the dial is answered.
        let taken = std::thread::spawn(move || listener.accept().unwrap().0);
        wire.send(mux::Control::encode(Message::PortDial { channel, port }).unwrap());
        assert!(
            matches!(mux::Control::decode(&wire.next()).unwrap(), Message::PortOpened{channel:id} if id == channel)
        );
        held.push(taken.join().unwrap());
    }
    let overflow = mux::MAX_CHANNELS as u32 + 1;
    wire.send(
        mux::Control::encode(Message::PortDial {
            channel: overflow,
            port: 80u16.try_into().unwrap(),
        })
        .unwrap(),
    );
    assert!(
        matches!(mux::Control::decode(&wire.next()).unwrap(), Message::Error{channel:Some(id),code:mux::ErrorCode::Busy,..} if id == overflow)
    );
    wire.send(Frame {
        channel: 1,
        kind: Kind::Data,
        payload: b"last bytes".to_vec(),
    });
    wire.send(Frame::empty(1, Kind::Close));
    assert_eq!(wire.next().kind, Kind::Ack);
    assert_eq!(wire.next().kind, Kind::Close);
    let mut received = Vec::new();
    held[0].read_to_end(&mut received).unwrap();
    assert_eq!(&received, b"last bytes");
    held[1].write_all(b"response").unwrap();
    let data = wire.next();
    assert_eq!(
        (data.channel, data.kind, data.payload),
        (2, Kind::Data, b"response".to_vec())
    );
    wire.send(Frame::empty(2, Kind::Ack));
    wire.ended(true);
    assert_eq!(held[1].read(&mut [0]).unwrap(), 0);
}

#[test]
fn a_dial_refuses_a_network_address_and_consumes_the_number() {
    let folder = common::Folder::new("dial");
    let mut wire = local_proxy(&folder.0);
    wire.send(Frame {
        channel: 0,
        kind: Kind::PortDial,
        payload: br#"{"v":1,"op":"port_dial","channel":1,"port":80,"host":"192.0.2.1"}"#.to_vec(),
    });
    assert!(matches!(
        mux::Control::decode(&wire.next()).unwrap(),
        Message::Error {
            channel: Some(1),
            code: mux::ErrorCode::Denied,
            ..
        }
    ));
    wire.send(Frame::empty(1, Kind::Open));
    wire.ended(false);
}

#[test]
fn container_discovery_uses_the_named_runtime_and_bounds_its_reply() {
    use std::os::unix::fs::PermissionsExt;
    let folder = common::Folder::new("discovery");
    let program = folder.0.join("docker");
    std::fs::write(&program, "#!/bin/sh\n[ \"$#\" = 3 ] && [ \"$1\" = ps ] && [ \"$2\" = --format ] || exit 1\nprintf 'id\\tapp\\tdev-image\\n'\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut wire = local_proxy(&folder.0);
    let request = |wire: &mut Wire, id, runtime| {
        wire.send(mux::Control::encode(Message::Containers { id, runtime }).unwrap());
        mux::Control::decode(&wire.next()).unwrap()
    };
    assert!(
        matches!(request(&mut wire,1,Runtime::Docker),Message::ContainerList{id:1,containers} if containers.len()==1 && containers[0].id=="id" && containers[0].name=="app" && containers[0].image=="dev-image")
    );
    assert!(matches!(
        request(&mut wire, 2, Runtime::Podman),
        Message::Error {
            id: Some(2),
            code: mux::ErrorCode::Unavailable,
            ..
        }
    ));
    std::fs::write(
        &program,
        "#!/bin/sh\nexec /usr/bin/head -c 65537 /dev/zero\n",
    )
    .unwrap();
    assert!(matches!(
        request(&mut wire, 3, Runtime::Docker),
        Message::Error {
            id: Some(3),
            code: mux::ErrorCode::Busy,
            ..
        }
    ));
    wire.ended(true);
}

#[test]
fn a_channel_cannot_acknowledge_unsent_bytes() {
    let folder = common::Folder::new("credit");
    let _peer = std::os::unix::net::UnixListener::bind(folder.0.join("core.sock")).unwrap();
    let mut wire = local_proxy(&folder.0);
    wire.send(Frame::empty(1, Kind::Open));
    wire.send(Frame::empty(1, Kind::Ack));
    wire.ended(false);
}

#[test]
fn the_proxy_rejects_an_unlisted_operation_and_a_reply_from_the_wrong_direction() {
    for request in [
        br#"{"v":1,"op":"ui.do","action":"open"}"#.as_slice(),
        br#"{"v":1,"op":"open_folder","id":9,"path":"/"}"#.as_slice(),
        // A page is asked for by the environment, never sent to it.
        br#"{"v":1,"op":"open_page","id":9,"terminal":"8f2b1c3e-0d4a-4b6e-9a51-2c7d8e9f0a1b","address":"https://example.com/"}"#.as_slice(),
    ] {
        let home = common::Folder::new("remote-direction");
        let mut wire = local_proxy(&home.0);
        wire.send(Frame {
            channel: 0,
            kind: Kind::Control,
            payload: request.to_vec(),
        });
        wire.ended(false);
    }
}
