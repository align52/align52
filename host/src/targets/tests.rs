use super::*;
use align52_proto::{
    mux::{self as wire, Kind},
    target::Runtime,
};
use std::io::{Read, Write};

#[test]
fn ssh_scratch_keeps_the_destination_project_with_or_without_a_start_command() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let mut saved = store::Store::load(data).unwrap();
    let target = saved.add(data, "Development".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap();
    let scratch = align52_proto::ProjectId::mint();
    let capture = json!({"agent":"claude", "project_id":scratch, "text":"hello"});
    let mut call =
        align52_proto::Request { id: align52_proto::CallId(1), name: "thought.capture".into(), args: capture.clone() };
    assert!(!Manager::new(data.into()).launch_frame(target, &mut call).unwrap());
    assert_eq!(call.args, capture);

    saved.set_command(data, target, "claude", "claude --verbose").unwrap();
    let manager = Manager::new(data.into());
    let mut active = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
    active.start_calls.push("remote.agent_capture".into());
    manager.inner.lock().unwrap().active.insert(target, active);
    assert!(manager.launch_frame(target, &mut call).unwrap());
    assert_eq!(call.name, "remote.agent_capture");
    assert_eq!(call.args["capture"], capture);
}

#[test]
fn masked_start_commands_belong_to_one_environment_until_it_is_removed() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let mut store = store::Store::load(data).unwrap();
    let id = store.add(data, "Development".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap();
    let other = store.add(data, "Staging".into(), vec![Hop::Ssh { host: "staging".into() }]).unwrap();
    let value = Uuid::new_v4().simple().to_string();
    store.set_command(data, id, "claude", &format!("MARK={value} claude")).unwrap();
    let mut store = store::Store::load(data).unwrap();
    assert_eq!(store.masked_commands(id).unwrap()["claude"], "MARK=•••• claude");
    assert!(store.command(other, "claude").is_none());
    store.set_command(data, id, "claude", "MARK=•••• ~/bin/claude").unwrap();
    assert!(align52_core::agents::split(store.command(id, "claude").unwrap()).unwrap()[0] == format!("MARK={value}"));
    store.remove(data, id).unwrap();
    assert!(store::Store::load(data).unwrap().command(id, "claude").is_none());
    assert!(!std::fs::read_to_string(data.join("environments.json")).unwrap().contains(&value));
}

#[test]
fn environments_survive_restart_and_newer_files_survive_a_refused_edit() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = store::Store::load(dir.path()).unwrap();
    let id = store.add(dir.path(), "Dev".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap();
    let file = dir.path().join("environments.json");
    assert_eq!(store::Store::load(dir.path()).unwrap().environments[0].id, id);
    assert!(!std::fs::read_to_string(&file).unwrap().contains("state"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
    }
    store.set_command(dir.path(), id, "claude", "MARK=fixture claude").unwrap();
    assert!(!store.update(dir.path(), id, "New name".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap());
    assert!(store.command(id, "claude").is_some());
    assert!(store.update(dir.path(), id, "New name".into(), vec![Hop::Ssh { host: "other".into() }]).unwrap());
    assert!(store.masked_commands(id).unwrap().is_empty());
    assert!(store::Store::load(dir.path()).unwrap().command(id, "claude").is_none());
    let saved = store::Store::load(dir.path()).unwrap();
    assert_eq!(saved.environments[0].id, id);
    assert_eq!(saved.environments[0].name, "New name");
    store.remove(dir.path(), id).unwrap();
    assert!(store::Store::load(dir.path()).unwrap().environments.is_empty());
    let future = br#"{"v":99,"environments":[]}"#;
    std::fs::write(&file, future).unwrap();
    assert!(store::Store::load(dir.path()).is_err());
    assert_eq!(std::fs::read(file).unwrap(), future);
}
#[test]
fn config_includes_quotes_globs_and_cycles_leave_only_concrete_host_names() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = dir.path().join(".ssh");
    std::fs::create_dir_all(ssh.join("config d")).unwrap();
    std::fs::write(ssh.join("config"), "Include \"config d/*.conf\"\nHost=two wildcard? !no *.net\n").unwrap();
    let a = ssh.join("config d/a.conf");
    let contents = "Host one two\nInclude config\n";
    std::fs::write(&a, contents).unwrap();
    assert_eq!(discovery::ssh_hosts(dir.path()).unwrap(), ["one", "two"]);
    assert_eq!(std::fs::read_to_string(a).unwrap(), contents);
}
/// A person's SSH configuration starts programs by name (a ProxyCommand such as cloudflared). The app opened from the
/// Dock has a PATH without the folders they are installed in. The SSH client itself stays the one of the app's own PATH:
/// another build of it may refuse the configuration.
#[cfg(unix)]
#[test]
fn what_an_ssh_configuration_starts_by_name_is_found_as_in_a_terminal() {
    use std::os::unix::fs::PermissionsExt;
    const CHILD: &str = "A52RT_SSH_HELPER";
    if std::env::var_os(CHILD).is_some() {
        let mut ssh = discovery::command("ssh");
        for option in ["ProxyCommand=a52-reach", "BatchMode=yes", "IdentityFile=none", "UserKnownHostsFile=/dev/null"] {
            ssh.arg("-o").arg(option);
        }
        let said = ssh.args(["-F", "/dev/null", "proof.invalid"]).stdin(std::process::Stdio::null()).output().unwrap();
        assert!(!said.status.success(), "nothing is connected to");
        return;
    }
    let home = tempfile::tempdir().unwrap();
    let bin = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    for name in ["a52-reach", "ssh"] {
        let file = bin.join(name);
        std::fs::write(&file, format!("#!/bin/sh\necho {name} >> \"$HOME/ran\"\nexit 1\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "--nocapture"])
        .arg("targets::tests::what_an_ssh_configuration_starts_by_name_is_found_as_in_a_terminal")
        .env(CHILD, "1")
        .env("HOME", home.path())
        .env("SHELL", "/bin/sh")
        .env("PATH", "/usr/bin:/bin")
        .status()
        .unwrap();
    assert!(status.success());
    assert_eq!(std::fs::read_to_string(home.path().join("ran")).unwrap_or_default(), "a52-reach\n");
}
#[test]
fn wsl_verbose_utf16_preserves_names_and_explains_version_one() {
    let data = include_bytes!("fixtures/wsl-list-verbose.bin");
    let rows = discovery::wsl_listing(data).unwrap();
    assert!(rows[0].default);
    discovery::check_distro(&rows, "Ubuntu-20.04").unwrap();
    assert_eq!(rows[1].name, "Ubuntu-20.04");
    assert!(discovery::check_distro(&rows, "Ubuntu").unwrap_err().contains("Convert it to WSL 2"));
    assert!(discovery::check_distro(&rows, "missing").is_err());
    assert!(discovery::wsl_listing(&data[1..]).is_err());
}
#[test]
fn every_windows_drive_letter_is_named_and_nothing_else() {
    for (path, drive) in [
        ("/mnt/c", Some('C')),
        ("/mnt/c/", Some('C')),
        ("/mnt/d/work/app", Some('D')),
        ("/mnt/z/x", Some('Z')),
        ("//mnt//e/./src", Some('E')),
        ("/home/ada/../../mnt/f/app", Some('F')),
        ("/mnt/c/..", None),
        ("/mnt/cache", None),
        ("/mnt/C/app", None),
        ("/mnt/1/app", None),
        ("/mnt/wsl/docker", None),
        ("/mnt", None),
        ("/mnt/", None),
        ("mnt/c/app", None),
        ("/home/ada/mnt/c/app", None),
        ("C:\\Users\\ada\\app", None),
        ("\\\\wsl$\\Ubuntu\\mnt\\c\\app", None),
        ("\\\\wsl.localhost\\Ubuntu\\home\\ada", None),
        ("", None),
    ] {
        assert_eq!(discovery::windows_drive(path), drive, "{path}");
    }
    assert_eq!(
        discovery::windows_drive_words("/mnt/d/work/app/").unwrap(),
        "/mnt/d is the Windows drive D:, where an agent works slowly. A WSL folder such as ~/app is faster."
    );
    assert_eq!(
        discovery::windows_drive_words("/mnt/c").unwrap(),
        "/mnt/c is the Windows drive C:, where an agent works slowly. A WSL folder is faster."
    );
    // Said every time, not once ever.
    assert!(
        discovery::windows_drive_words("/mnt/c/x").is_some() && discovery::windows_drive_words("/mnt/c/x").is_some()
    );
    assert!(discovery::windows_drive_words("/home/ada/app").is_none());
}
#[cfg(windows)]
#[test]
#[ignore = "requires a named distribution on a real Windows laptop with WSL 2"]
fn live_wsl2_discovery_checks_the_selected_distribution() {
    let name = std::env::var("ALIGN52_PROOF_DISTRO").expect("set ALIGN52_PROOF_DISTRO to the disposable proof target");
    let rows = discovery::distros().expect("Windows must return its actual WSL distribution list");
    discovery::check_distro(&rows, &name).unwrap();
    for row in rows.iter().filter(|row| row.version == 1) {
        assert_eq!(
            discovery::check_distro(&rows, &row.name).unwrap_err(),
            "This distribution uses WSL 1. Convert it to WSL 2 to connect."
        );
    }
}
#[cfg(windows)]
#[test]
#[ignore = "requires a named distribution on a real Windows laptop with WSL 2"]
fn live_wsl2_route_starts_its_command_in_the_private_home_without_a_terminal() {
    let distro =
        std::env::var("ALIGN52_PROOF_DISTRO").expect("set ALIGN52_PROOF_DISTRO to the disposable proof target");
    // WSL 3.0.5 gives a process the account's home whatever WSLENV asks. The folder need not exist: nothing is written.
    let home = "/tmp/align52 proof ü";
    let run = |script: &str, home: Option<&str>| {
        let command = ["sh", "-c", script, "name", "it's \"x\"", "β"].map(str::to_owned);
        let argv = rollout::route(&[Hop::Wsl { distro: distro.clone() }], &command, home).unwrap();
        // The app starts the route the same way: no window, pipes, and no terminal of its own.
        let mut child = discovery::command(&argv[0]);
        child.args(&argv[1..]).stdin(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
        let mut child = child.stdout(std::process::Stdio::piped()).spawn().unwrap();
        // A command that ends at once may leave nobody to read this.
        let _ = child.stdin.take().unwrap().write_all(b"sent in");
        let output = child.wait_with_output().unwrap();
        (output.status.code(), String::from_utf8(output.stdout).unwrap())
    };
    assert_eq!(
        run(r#"printf '%s|%s|%s|' "$HOME" "$1" "$2"; cat"#, Some(home)),
        (Some(0), format!("{home}|it's \"x\"|β|sent in"))
    );
    // WSL 3.0.5 hands a piped command a controlling terminal. The route leaves it none, and the
    // core's own question, an interactive login shell in a process group of its own, is answered.
    let terminal = r#"if (: </dev/tty) 2>/dev/null; then printf terminal; else printf none; fi"#;
    assert_eq!(run(terminal, None), (Some(0), "none".into()));
    assert_eq!(run("exit 77", None).0, Some(77));
}
#[test]
fn a_wsl_route_starts_in_its_own_session_with_the_home_it_was_given_and_no_other_route_changes() {
    use align52_proto::target::compose;
    let command = ["sh", "-c", "true"].map(str::to_owned);
    let session = r#"command -v setsid >/dev/null 2>&1 || exec "$@"; setsid "$@"; exit $?"#;
    let start = ["wsl.exe", "--distribution", "Dev Space", "--exec", "sh", "-c", session, "align52-session"];
    let wsl = Hop::Wsl { distro: "Dev Space".into() };
    let alone = std::slice::from_ref(&wsl);
    assert_eq!(rollout::route(alone, &command, None).unwrap(), [&start[..], &["sh", "-c", "true"][..]].concat());
    assert_eq!(
        rollout::route(alone, &command, Some("/home/dev/.proof ü")).unwrap(),
        [&start[..], &["env", "HOME=/home/dev/.proof ü", "sh", "-c", "true"][..]].concat()
    );
    // A further hop starts inside the distribution: its SSH client reads the private home too.
    let onward = [Hop::Wsl { distro: "Dev Space".into() }, Hop::Ssh { host: "box".into() }];
    let argv = rollout::route(&onward, &command, Some("/p")).unwrap();
    assert_eq!(argv[..11], [&start[..], &["env", "HOME=/p", "ssh"][..]].concat());
    assert_eq!(argv[10..], compose(&onward[1..], &command).unwrap());
    assert_eq!(rollout::route(&onward, &command, None).unwrap()[8..], compose(&onward[1..], &command).unwrap());
    let ssh = [Hop::Ssh { host: "box".into() }];
    assert_eq!(rollout::route(&ssh, &command, Some("/p")).unwrap(), compose(&ssh, &command).unwrap());
    assert_eq!(rollout::route(&[], &command, Some("/p")).unwrap(), compose(&[], &command).unwrap());
    let twice = [Hop::Wsl { distro: "One".into() }, Hop::Wsl { distro: "Two".into() }];
    assert_eq!(rollout::route(&twice, &command, Some("/p")), compose(&twice, &command));
    assert_eq!(rollout::route(&twice, &command, None), Err("WSL must be the first hop"));
    assert_eq!(rollout::route(alone, &[], None), compose(alone, &[]));

    // Only the push counts bytes, so the page still holds a first connection's count when it is ready.
    assert_eq!(
        progress_payload("push", 5, 9, Some("x86_64")),
        json!({"phase":"push","sent":5,"total":9,"os":"linux","arch":"x86_64"})
    );
    assert_eq!(progress_payload("start", 0, 0, Some("x86_64")), json!({"phase":"start","os":"linux","arch":"x86_64"}));
    assert_eq!(progress_payload("probe", 0, 0, None), json!({"phase":"probe","os":null,"arch":null}));

    let given = |value: &str| rollout::private_home(Some(value.into()));
    assert_eq!(rollout::private_home(None), Ok(None));
    assert_eq!(given("/home/dev/.proof ü"), Ok(Some("/home/dev/.proof ü".into())));
    for refused in ["", "home/dev", "~/proof", "C:\\Users\\dev", "/home/dev\n/elsewhere"] {
        assert_eq!(given(refused).unwrap_err(), "ALIGN52_WSL_HOME must be an absolute Linux path.");
    }
}
#[test]
fn an_environment_that_will_not_serve_is_told_apart_from_a_lost_connection() {
    use align52_proto::mux::{ErrorCode, Message};
    let refusal = Message::Error { id: None, channel: None, code: ErrorCode::Unsupported };
    assert_eq!(rollout::first(refusal).map(|_| ()).unwrap_err().kind(), std::io::ErrorKind::Unsupported);
    // An error about one call or one channel is not the environment's refusal, and any other answer passes.
    for passed in [
        Message::Error { id: Some(1), channel: None, code: ErrorCode::Unsupported },
        Message::Error { id: None, channel: Some(1), code: ErrorCode::Unsupported },
        Message::Error { id: None, channel: None, code: ErrorCode::Denied },
        Message::Hello { build: "b".into() },
    ] {
        assert!(rollout::first(passed).is_ok());
    }
    assert!(rollout::NO_PRIVATE_FOLDER.contains("as on a Windows drive under WSL"));
}
#[test]
fn a_stalled_channel_keeps_its_own_credit_and_close_drains_accepted_bytes() {
    let (tx, rx) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(tx, json!({"capabilities":["core"]}));
    let mut a = mux.open(None).unwrap();
    let mut b = mux.open(None).unwrap();
    let id = rx.recv().unwrap().channel;
    let other = rx.recv().unwrap().channel;
    let receive = |frame| mux.accept(frame, |_| unreachable!());
    for _ in 0..4 {
        a.write_all(b"a").unwrap();
        receive(wire::Frame { kind: Kind::Data, channel: id, payload: vec![42] }).unwrap();
        assert_eq!(rx.recv().unwrap().kind, Kind::Data);
    }
    assert!(receive(wire::Frame { kind: Kind::Data, channel: id, payload: vec![43] }).is_err());
    assert!(receive(wire::Frame::empty(other, Kind::Ack)).is_err());
    b.write_all(b"b").unwrap();
    assert_eq!(rx.recv().unwrap().channel, other);
    receive(wire::Frame::empty(id, Kind::Close)).unwrap();
    let mut bytes = Vec::new();
    a.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, [42; 4]);
    assert!(a.write_all(b"x").is_err());
    assert!(receive(wire::Frame::empty(other + 1, Kind::Close)).is_err());
    assert!(receive(wire::Control::encode(wire::Message::Hello { build: "reverse".into() }).unwrap()).is_err());
    mux.stop();
}
#[test]
fn unexpected_key_requests_cannot_select_a_laptop_service() {
    let (tx, rx) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(tx, json!({"capabilities":["core"]}));
    let f = wire::Control::encode(wire::Message::KeyRequest {
        id: 1,
        usage: wire::KeyUse::SpeechTranscription,
        grant: Uuid::new_v4(),
        input: "ignored".into(),
    })
    .unwrap();
    mux.accept(f, |_| panic!("unadvertised reverse operation")).unwrap();
    assert!(matches!(
        wire::Control::decode(&rx.recv().unwrap()).unwrap(),
        wire::Message::Error { code: wire::ErrorCode::Denied, .. }
    ));
}
#[test]
fn preview_requires_a_registered_loopback_service_and_forwards_the_browser_bytes() {
    let (tx, rx) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(tx, json!({"capabilities":["port"]}));
    assert!(preview::Tunnel::start(mux.clone(), "http://example.org/").is_err());
    let peer = mux.clone();
    let task = std::thread::spawn(move || {
        for expected in [1, 2] {
            let f = loop {
                let f = rx.recv_timeout(Duration::from_secs(3)).unwrap();
                if f.kind == Kind::PortDial {
                    break f;
                }
            };
            let wire::Message::PortDial { channel, port } = wire::Control::decode(&f).unwrap() else { panic!() };
            assert_eq!((channel, port.get()), (expected, 5173));
            peer.accept(wire::Control::encode(wire::Message::PortOpened { channel }).unwrap(), |_| unreachable!())
                .unwrap();
        }
        let bytes = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(bytes.payload, b"request");
        peer.accept(wire::Frame { channel: 2, kind: Kind::Data, payload: b"response".to_vec() }, |_| unreachable!())
            .unwrap();
        loop {
            let frame = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            if frame.channel == 2 && frame.kind == Kind::Close {
                break;
            }
        }
    });
    let tunnel = preview::Tunnel::start(mux.clone(), "http://localhost:5173/start").unwrap();
    let url = tauri::Url::parse(&tunnel.url).unwrap();
    assert_eq!(url.path(), "/start");
    assert_eq!(url.host_str(), Some(if cfg!(target_os = "macos") { "preview.localhost" } else { "localhost" }));
    let proxy = tunnel.proxy.as_ref().unwrap();
    let port = proxy.port;
    let connect = || {
        let s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        s
    };
    use base64::Engine;
    let proof = base64::engine::general_purpose::STANDARD.encode(format!("preview:{}", proxy.password));
    let authority = &url[url::Position::BeforeHost..url::Position::AfterPort];
    for (destination, credential) in [(authority, "unrelated"), ("localhost:1", &proof)] {
        let mut socket = connect();
        write!(socket, "CONNECT {destination} HTTP/1.1\r\nProxy-Authorization: Basic {credential}\r\n\r\n").unwrap();
        let mut reply = String::new();
        socket.read_to_string(&mut reply).unwrap();
        assert!(!reply.contains("200 Connection Established"));
    }
    let mut socket = connect();
    write!(socket, "CONNECT {authority} HTTP/1.1\r\nProxy-Authorization: Basic {proof}\r\n\r\n").unwrap();
    let mut accepted = [0; 39];
    socket.read_exact(&mut accepted).unwrap();
    assert_eq!(&accepted, b"HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.write_all(b"request").unwrap();
    let mut reply = [0; 8];
    socket.read_exact(&mut reply).unwrap();
    assert_eq!(&reply, b"response");
    let address = (std::net::Ipv4Addr::LOCALHOST, url.port().unwrap());
    assert_eq!(std::net::TcpListener::bind(address).unwrap_err().kind(), io::ErrorKind::AddrInUse);
    // Observe both ends of this tunnel. Another process can claim a freed port
    // immediately, so binding or connecting to that number after drop is ambiguous.
    drop(tunnel);
    assert_eq!(socket.read(&mut reply).unwrap(), 0);
    task.join().unwrap();
    mux.stop();
}
#[test]
#[ignore = "run inside scripts/remote-bench/host.sh"]
fn real_transports() {
    let folder = tempfile::tempdir().unwrap();
    let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
    let artifacts = path("A52RT_ARTIFACTS");
    let helper = path("A52RT_HOST_APP");
    let manifest: Value = serde_json::from_slice(&std::fs::read(artifacts.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap();
    let core = Core::prepare(folder.path().join("data"), &helper, build.into()).unwrap();
    let ssh = |host: &str| Hop::Ssh { host: host.to_owned() };
    let docker = |name: &str| Hop::Docker { runtime: Runtime::Docker, container: std::env::var(name).unwrap() };
    let original = std::fs::read_to_string(path("A52RT_SSH_CONFIG")).unwrap();
    let password_file = path("A52RT_PASSWORD_FILE");
    // Two independent failed uploads. The runner must finish cleaning its stage
    // and publish no executable in either build directory.
    let alpine = std::env::var("A52RT_ALPINE").unwrap();
    assert!(alpine.starts_with("a52rt-"));
    for interrupt in [false, true] {
        let bad = if interrupt { "fixture-interrupted" } else { "fixture-invalid-digest" };
        let images = tempfile::tempdir().unwrap();
        let mut fixture = manifest.clone();
        fixture["build"] = json!(bad);
        for image in fixture["targets"].as_object_mut().unwrap().values_mut() {
            let file = image["gzip"]["file"].as_str().unwrap();
            std::fs::copy(artifacts.join(file), images.path().join(file)).unwrap();
            if !interrupt {
                image["binary"]["sha256"] = json!("0".repeat(64));
            }
        }
        std::fs::write(images.path().join("manifest.json"), fixture.to_string()).unwrap();
        let life = Arc::new(rollout::Lifetime::default());
        let hops = [docker("A52RT_ALPINE")];
        let error = rollout::Start {
            dir: images.path(),
            data: folder.path(),
            build: bad,
            hops: &hops,
            helper: &helper,
            ssh_config: None,
        }
        .run(
            life.clone(),
            |phase, sent, total, _| {
                if interrupt && phase == "push" && sent > 0 && sent < total {
                    life.cancel();
                }
            },
            |_, _| None,
        )
        .err()
        .unwrap();
        assert!(error.contains("upload"));
        life.cancel();
        let clean=std::process::Command::new("docker").args(["exec",&alpine,"sh","-ec",
            r#"cd "$HOME/.local/share/align52/bin/$1"; n=0; while [ -n "$(find . -name '.push.*' -print -quit)" ]; do n=$((n+1)); [ "$n" -lt 100 ]; sleep .05; done; test -z "$(find . -type f -print -quit)"; test ! -L align52"#,
            "fixture",bad]).status().unwrap();
        assert!(clean.success());
    }
    let otp = Uuid::new_v4().simple().to_string();
    let answer = otp.clone();
    let broker = askpass::Broker::new(folder.path(), true, move |kind, _| {
        assert_eq!(kind, "challenge");
        Some(answer.clone())
    })
    .unwrap();
    let mut challenge = std::process::Command::new(&helper);
    broker.configure(&mut challenge, &helper);
    let reply = challenge.arg("Verification code:").output().unwrap();
    assert!(reply.status.success() && reply.stderr.is_empty() && reply.stdout == format!("{otp}\n").as_bytes());
    drop(broker);
    let direct = Uuid::new_v4();
    let second_laptop = Core::prepare(folder.path().join("second laptop"), &helper, build.into()).unwrap();
    assert!(core.remote_hello(direct, Role::Page).unwrap() != second_laptop.remote_hello(direct, Role::Page).unwrap());
    let mut first_connection = None;
    let mut previous_core = None;
    let tests = [
        (vec![ssh("a52rt-ssh")], "password", true, false),
        (vec![ssh("a52rt-ssh")], "publickey", false, false),
        (vec![ssh("a52rt-ssh")], "passphrase", false, false),
        (vec![ssh("a52rt-ssh")], "unknown", false, false),
        (vec![ssh("a52rt-inside")], "publickey", true, false),
        (vec![docker("A52RT_DEBIAN")], "", true, true),
        (vec![docker("A52RT_SSH"), ssh("a52rt-nested")], "", false, false),
        (vec![docker("A52RT_SSH")], "", true, false),
        (vec![ssh("a52rt-jump"), ssh("a52rt-inside")], "publickey", false, false),
    ];
    for (i, (hops, auth, cold, drop_host)) in tests.into_iter().enumerate() {
        let config = folder.path().join(format!("config-{i}"));
        let options = if auth == "passphrase" {
            format!(
                "PreferredAuthentications publickey\n IdentityFile \"{}\"",
                path("A52RT_SSH_CONFIG").with_file_name("encrypted").display()
            )
        } else if auth == "unknown" {
            let known = folder.path().join("first-hosts");
            std::fs::write(&known, b"").unwrap();
            format!("PreferredAuthentications publickey\n UserKnownHostsFile \"{}\"", known.display())
        } else {
            format!("PreferredAuthentications {auth}")
        };
        std::fs::write(&config, format!("Host *\n {options}\n{original}")).unwrap();
        let life = Arc::new(rollout::Lifetime::default());
        let progress = Mutex::new(Vec::new());
        let prompts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let p = prompts.clone();
        let file = password_file.clone();
        let signed_in = folder.path().join("laptop data");
        std::fs::create_dir_all(&signed_in).unwrap();
        let started = rollout::Start {
            dir: &artifacts,
            data: &signed_in,
            build,
            hops: &hops,
            helper: &helper,
            ssh_config: Some(&config),
        }
        .run(
            life.clone(),
            |phase, sent, total, _| progress.lock().unwrap().push((phase.to_owned(), sent, total)),
            move |kind, label| {
                if auth == "unknown" {
                    assert_eq!(kind, "host_key");
                    assert!(label.contains("SHA256:"));
                    p.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    return Some("yes".into());
                }
                assert_eq!(kind, if auth == "passphrase" { "passphrase" } else { "password" });
                p.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Some(std::fs::read_to_string(&file).unwrap().trim().into())
            },
        )
        .unwrap();
        assert_eq!(
            prompts.load(std::sync::atomic::Ordering::SeqCst),
            usize::from(matches!(auth, "password" | "unknown" | "passphrase"))
        );
        assert_eq!(progress.lock().unwrap().iter().any(|(phase, s, t)| phase == "push" && *s > 0 && s == t), cold);
        let mux = started.mux;
        let m = mux.clone();
        let mut input = started.input;
        let pump = std::thread::spawn(move || {
            while let Ok(Some(f)) = wire::Frame::read(&mut input) {
                if m.accept(f, |_| unreachable!()).is_err() {
                    break;
                }
            }
            m.stop();
        });
        if i == 0 {
            let error =
                mux.open(std::num::NonZeroU16::new(22)).err().expect("sshd belongs to root, the runner to bench");
            assert_eq!(error.to_string(), "Another user owns the environment preview socket.");
        }
        if i == 7 {
            // The same server socket is owned by this container-root route.
            let mut socket = mux.open(std::num::NonZeroU16::new(22)).unwrap();
            let mut banner = [0; 8];
            socket.read_exact(&mut banner).unwrap();
            assert_eq!(&banner, b"SSH-2.0-");
            socket.close();
        }
        let id = if i < 4 { direct } else { Uuid::new_v4() };
        let laptop = if i == 1 { &second_laptop } else { &core };
        let (mut host_channel, link, _, _) = host_channel(laptop, id, &mux).unwrap();
        let subscribed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let snapshot = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let observed = subscribed.clone();
        let heard = snapshot.clone();
        let stop = host_channel.clone();
        link.remote_subscribe(move |r| {
            observed.store(
                matches!(r, Outcome::Ok(_)) && heard.load(std::sync::atomic::Ordering::SeqCst),
                std::sync::atomic::Ordering::SeqCst,
            );
            stop.close();
        });
        link.read(&mut host_channel, &mut Decoder::new(), &|_| {}, &|_| {}, &|e| {
            if matches!(e, core::Heard::Snapshot) {
                snapshot.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        })
        .unwrap();
        assert!(subscribed.load(std::sync::atomic::Ordering::SeqCst));
        let (mut channel, _, hello) = authenticated(laptop, id, &mux, Role::Page).unwrap();
        assert_eq!(hello.build, build);
        if i < 4 {
            if let Some(previous) = previous_core.replace(hello.core) {
                assert_eq!(previous, hello.core);
            }
        }
        if i == 0 {
            first_connection = Some((life, pump, mux));
            continue;
        }
        if let Some((first_life, first_pump, first_mux)) = first_connection.take() {
            let mut first = stream::Transfer::new(&core, id, &first_mux).unwrap();
            let mut second = stream::Transfer::new(&second_laptop, id, &mux).unwrap();
            let a = first.call("core.status", json!({})).unwrap();
            let b = second.call("core.status", json!({})).unwrap();
            assert_eq!(a["terminals"], b["terminals"]);
            drop(first);
            first_life.cancel();
            first_pump.join().unwrap();
        }
        if drop_host {
            assert!(std::process::Command::new("docker")
                .args(["stop", "-t", "1", &std::env::var("A52RT_DEBIAN").unwrap()])
                .status()
                .unwrap()
                .success());
            assert_eq!(channel.read(&mut [0]).unwrap(), 0);
        }
        life.cancel();
        pump.join().unwrap();
    }
    // A changed pinned key must fail even if the user's config allows changes.
    let known = folder.path().join("changed-hosts");
    let before = std::fs::read_to_string(path("A52RT_SSH_CONFIG").with_file_name("known_hosts")).unwrap();
    let other = before.lines().find(|line| line.starts_with("jump ")).unwrap();
    std::fs::write(&known, format!("ssh {}\n", other.split_once(' ').unwrap().1)).unwrap();
    let config = folder.path().join("changed-config");
    std::fs::write(
        &config,
        format!("Host *\n StrictHostKeyChecking no\n UserKnownHostsFile \"{}\"\n{original}", known.display()),
    )
    .unwrap();
    let hops = [ssh("a52rt-ssh")];
    let life = Arc::new(rollout::Lifetime::default());
    let prompted = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let p = prompted.clone();
    let result = rollout::Start {
        dir: &artifacts,
        data: folder.path(),
        build,
        hops: &hops,
        helper: &helper,
        ssh_config: Some(&config),
    }
    .run(
        life.clone(),
        |_, _, _, _| {},
        move |_, _| {
            p.store(true, std::sync::atomic::Ordering::SeqCst);
            None
        },
    );
    assert!(result.is_err());
    assert!(!prompted.load(std::sync::atomic::Ordering::SeqCst));
    life.cancel();
}

#[test]
fn discovery_replies_are_request_scoped_and_board_owners_cannot_be_forgotten() {
    let (tx, rx) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(tx, json!({"capabilities":["containers"]}));
    let m = mux.clone();
    let task = std::thread::spawn(move || m.containers(Runtime::Podman).unwrap());
    let wire::Message::Containers { id, runtime: Runtime::Podman } =
        wire::Control::decode(&rx.recv_timeout(Duration::from_secs(2)).unwrap()).unwrap()
    else {
        panic!()
    };
    let containers = vec![wire::Container { id: "12".into(), name: "web".into(), image: "alpine".into() }];
    mux.accept(wire::Control::encode(wire::Message::ContainerList { id, containers }).unwrap(), |_| unreachable!())
        .unwrap();
    assert_eq!(task.join().unwrap()["containers"][0]["name"], "web");
    mux.stop();
    let dir = tempfile::tempdir().unwrap();
    let owner = Uuid::new_v4();
    std::fs::write(
        dir.path().join("project-environments.json"),
        json!({"v":1,"projects":[{"owner":owner}]}).to_string(),
    )
    .unwrap();
    assert!(store::can_remove(dir.path(), owner).is_err());
    store::can_remove(dir.path(), Uuid::new_v4()).unwrap();
}

#[test]
fn ssh_challenges_keep_host_key_identity_and_reject_changed_keys() {
    assert_eq!(askpass::kind("Enter passphrase for key '/fixture':", "", true), Some("passphrase"));
    for v in ["OpenSSH_8.2p1", "OpenSSH_8.3p1", "", "Unknown 9.0"] {
        assert_eq!(
            askpass::kind("Enter passphrase for key '/fixture':", "", askpass::prefixed_challenges(v.as_bytes())),
            Some("passphrase")
        );
    }
    for hint in ["confirm", "none"] {
        assert_eq!(askpass::kind("Enter passphrase for key '/fixture':", hint, false), None);
    }
    for v in ["OpenSSH_8.4p1, LibreSSL", "OpenSSH_for_Windows_9.5p1"] {
        assert!(askpass::prefixed_challenges(v.as_bytes()));
    }
    for label in [
        "(sam@dev) Enter passphrase for key '/fixture':",
        "(sam@dev) Password:",
        " Enter passphrase for key '/fixture':",
        "Enter passphrase for key '/fixture': again",
        "Enter passphrase for key '':",
        "Enter passphrase for key 'one' 'two':",
    ] {
        assert_eq!(askpass::kind(label, "", true), Some("challenge"));
    }
    assert_eq!(askpass::kind("One-time code:", "", true), Some("challenge"));
    assert_eq!(
        askpass::kind(
            "The authenticity of host 'dev' is unknown. Its fingerprint is SHA256:fixture. Continue connecting?",
            "",
            true
        ),
        Some("host_key")
    );
    assert_eq!(askpass::kind("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!", "confirm", true), None);
}

#[test]
fn the_local_vault_and_endpoint_are_selected_before_remote_input_arrives() {
    use align52_core::{remote_provider::Transcription, secrets::Vault};
    use std::io::{BufRead, BufReader};
    struct Fixture(String, String);
    impl Vault for Fixture {
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            unreachable!()
        }
        fn remove(&self, _: &str) -> Result<(), String> {
            unreachable!()
        }
        fn get(&self, name: &str) -> Result<Option<String>, String> {
            assert_eq!(name, self.0);
            Ok(Some(self.1.clone()))
        }
    }
    {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let address = base;
        let key = Uuid::new_v4().to_string();
        let vault = Fixture(address.clone(), key.clone());
        let service = Transcription(align52_proto::SpeechBy { server: address, model: "fixture".into() });
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut reader = BufReader::new(&socket);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut headers).unwrap() > 0 && headers.len() < 8192);
            }
            let path = "/v1/audio/transcriptions";
            assert!(headers.starts_with(&format!("POST {path} ")));
            assert!(headers.lines().any(|l| l.eq_ignore_ascii_case(&format!("Authorization: Bearer {key}"))));
            let size = headers
                .lines()
                .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:")?.trim().parse::<usize>().ok())
                .unwrap();
            assert!(size < 8192);
            let mut data = vec![0; size];
            reader.read_exact(&mut data).unwrap();
            assert_eq!(data.windows(4).filter(|s| *s == b"RIFF").count(), 1);
            let reply = json!({"text":"heard"}).to_string();
            write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{reply}", reply.len())
                .unwrap();
        });
        let audio = b"RIFF\x32\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x0e\0\0\0fixture input ";
        let result = service.call(audio, &vault);
        assert!(result.as_deref() == Some("heard"));
        server.join().unwrap();
    }
}

#[test]
fn lost_links_retry_at_bounded_intervals() {
    assert_eq!(
        std::iter::successors(Some(1), |s| Some(backoff(*s))).take(8).collect::<Vec<_>>(),
        [1, 2, 4, 8, 16, 30, 30, 30]
    );
}

#[test]
fn shortcuts_and_tray_items_keep_the_target_even_when_terminal_ids_collide() {
    let dir = tempfile::tempdir().unwrap();
    let manager = Manager::new(dir.path().into());
    let saved = Uuid::new_v4();
    let offline = Uuid::new_v4();
    let question = QuestionId::mint();
    let status = crate::tray::Status {
        prompts: vec![crate::tray::Prompt::new("term".into(), "Tool", "Project", "Ready?")],
        level: None,
    };
    // Keep a receiver for the channel's open and close frames.
    let (out, frames) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(out, json!({}));
    let link = Link::remote(mux.open(None).unwrap());
    for id in [saved, offline] {
        let mut a = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
        a.online = id == saved;
        a.question = Some(question);
        a.link = Some(link.clone());
        a.status = status.clone();
        manager.inner.lock().unwrap().active.insert(id, a);
    }
    let all = manager.status(status);
    assert_eq!(
        all.prompts.iter().map(|p| p.terminal.clone()).collect::<Vec<_>>(),
        ["term".to_owned(), format!("{saved}/term")]
    );
    let (target, q, connection) = manager.question().unwrap();
    assert!(target == saved && q == question && Arc::ptr_eq(&connection, &link));
    manager.stop();
    mux.stop();
    drop(frames);
}

#[test]
fn remote_folders_share_one_raise_per_environment_and_keep_the_keyboard() {
    let target = Uuid::new_v4();
    let mut pages = HashMap::from([("workspace".into(), target), ("ws-other".into(), target)]);
    assert_eq!(folder_page(&pages, target, "ws-project").as_deref(), Some("workspace"));
    pages.insert("ws-project".into(), target);
    assert_eq!(folder_page(&pages, target, "ws-project").as_deref(), Some("ws-project"));
    assert_eq!(folder_page(&pages, Uuid::new_v4(), "ws-project"), None);
    let now = Instant::now();
    let mut a = FolderRequests::default();
    let mut b = FolderRequests::default();
    assert!(a.begin(now));
    assert!(b.begin(now));
    assert!(!a.begin(now + Duration::from_secs(20)));
    a.finish(now + Duration::from_secs(20));
    assert!(!a.begin(now + Duration::from_millis(24999)));
    assert!(a.begin(now + Duration::from_secs(25)));
}

#[test]
fn remote_subscription_rejects_an_extra_preview_before_publishing_it() {
    let (out, _rx) = mpsc::sync_channel(4);
    let mux = mux::Mux::new(out, json!({}));
    let link = Link::remote(mux.open(None).unwrap());
    let mut bytes = Vec::new();
    let terminal = align52_proto::TerminalId::mint();
    for _ in 0..=core::REMOTE_ROWS {
        let c = serde_json::from_value(json!({"t":"change","rev":1,"sets":[{"c":"previews","put":[{
            "id":PreviewId::mint(),"rev":1,"terminal_id":terminal,"project_id":align52_proto::ProjectId::mint(),
            "target":"http://localhost:3000","title":"Fixture","by":"person","kind":"web"
        }]}]}))
        .unwrap();
        align52_proto::encode_control(&c, &mut bytes).unwrap();
    }
    let published = std::cell::Cell::new(0);
    let result = link.read(&mut bytes.as_slice(), &mut Decoder::new(), &|_| {}, &|_| {}, &|heard| {
        if let core::Heard::Previews(put, _) = heard {
            published.set(published.get() + put.len());
        }
    });
    assert_eq!(result, Err("invalid_frame"));
    assert_eq!(published.get(), core::REMOTE_ROWS);
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "scripts/remote-bench/webkit-policy.sh builds the detached WebKit reader"]
fn detached_webkit_uses_the_authenticated_preview_and_only_its_origin() {
    use std::process::{Command, Stdio};
    let other = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let forbidden = format!("http://{}/fixture", other.local_addr().unwrap());
    let (tx, rx) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(tx, json!({"capabilities":["port"]}));
    let peer = mux.clone();
    let serve = std::thread::spawn(move || {
        let mut requests = HashMap::<u32, Vec<u8>>::new();
        while let Ok(f) = rx.recv_timeout(Duration::from_secs(20)) {
            match f.kind {
                Kind::PortDial => {
                    let wire::Message::PortDial { channel, .. } = wire::Control::decode(&f).unwrap() else {
                        unreachable!()
                    };
                    peer.accept(
                        wire::Control::encode(wire::Message::PortOpened { channel }).unwrap(),
                        |_| unreachable!(),
                    )
                    .unwrap();
                }
                Kind::Data => {
                    let req = requests.entry(f.channel).or_default();
                    req.extend(f.payload);
                    if !req.windows(4).any(|w| w == b"\r\n\r\n") {
                        continue;
                    }
                    if req.starts_with(b"GET /socket ") {
                        use base64::Engine;
                        let headers = std::str::from_utf8(req).unwrap();
                        let header = |name: &str| {
                            headers
                                .lines()
                                .filter_map(|s| s.split_once(':'))
                                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                                .map(|(_, v)| v.trim())
                                .unwrap()
                        };
                        assert!(header("Upgrade").eq_ignore_ascii_case("websocket"));
                        assert!(!headers.to_ascii_lowercase().contains("proxy-authorization"));
                        let mut digest = Command::new("/usr/bin/openssl")
                            .args(["dgst", "-sha1", "-binary"])
                            .stdin(Stdio::piped())
                            .stdout(Stdio::piped())
                            .spawn()
                            .unwrap();
                        write!(
                            digest.stdin.take().unwrap(),
                            "{}258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
                            header("Sec-WebSocket-Key")
                        )
                        .unwrap();
                        let digest = digest.wait_with_output().unwrap();
                        assert!(digest.status.success());
                        let accept = base64::engine::general_purpose::STANDARD.encode(digest.stdout);
                        let mut payload = format!("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").into_bytes();
                        payload.extend_from_slice(b"\x81\x02ok");
                        peer.accept(wire::Frame { kind: Kind::Data, channel: f.channel, payload }, |_| unreachable!())
                            .unwrap();
                        break;
                    }
                    let (kind, body) = if req.starts_with(b"GET /asset ") {
                        ("text/plain", "fixture asset".to_owned())
                    } else {
                        ("text/html", format!("<body data-other='{forbidden}'>fixture</body>"))
                    };
                    let payload = format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).into_bytes();
                    peer.accept(wire::Frame { kind: Kind::Data, channel: f.channel, payload }, |_| unreachable!())
                        .unwrap();
                    peer.accept(wire::Frame::empty(f.channel, Kind::Close), |_| unreachable!()).unwrap();
                }
                _ => {}
            }
        }
    });
    let tunnel = preview::Tunnel::start(mux.clone(), "http://127.0.0.1:5173/").unwrap();
    let proxy = tunnel.proxy.as_ref().unwrap();
    let files = tempfile::tempdir().unwrap();
    let mut child =
        Command::new(std::env::var_os("A52RT_WEBKIT_READER").unwrap()).stdin(Stdio::piped()).spawn().unwrap();
    serde_json::to_writer(child.stdin.take().unwrap(), &json!({
        "url":tunnel.url, "port":proxy.port, "password":proxy.password,
        "rules":crate::frames::preview_rules(&proxy.url), "store":tauri::Url::from_directory_path(files.path()).unwrap().as_str(),
    })).unwrap();
    let status = child.wait().unwrap();
    drop(tunnel);
    mux.stop();
    serve.join().unwrap();
    assert!(status.success(), "Detached WebKit exited with {status}.");
    other.set_nonblocking(true).unwrap();
    assert_eq!(other.accept().unwrap_err().kind(), io::ErrorKind::WouldBlock);
}

#[test]
#[ignore = "run against the disposable SSH endpoint with scripts/remote-bench/windows-ssh.py"]
fn one_ssh_endpoint_accepts_a_cold_and_a_warm_host() {
    let path = |name| PathBuf::from(std::env::var_os(name).unwrap());
    let images = path("A52RT_ARTIFACTS");
    let dir = tempfile::tempdir_in(images.parent().unwrap()).unwrap();
    let helper = path("A52RT_HOST_APP");
    let config = path("A52RT_SSH_CONFIG");
    let secret = path("A52RT_PASSWORD_FILE");
    let manifest: Value = serde_json::from_slice(&std::fs::read(images.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap();
    let core = Core::prepare(dir.path().join("laptop"), &helper, build.into()).unwrap();
    let hops = [Hop::Ssh { host: "a52rt-ssh".into() }];
    let target = Uuid::new_v4();
    let mut previous = None;
    for cold in [true, false] {
        let life = Arc::new(rollout::Lifetime::default());
        let key_config = std::env::var_os("A52RT_KEY_CONFIG").filter(|_| !cold).map(PathBuf::from);
        let password_login = key_config.is_none();
        let ssh_config = key_config.as_ref().unwrap_or(&config);
        let prompts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen = prompts.clone();
        let pushed = Mutex::new((0, false));
        let file = secret.clone();
        let launch = rollout::Start {
            dir: &images,
            data: dir.path(),
            build,
            hops: &hops,
            helper: &helper,
            ssh_config: Some(ssh_config),
        }
        .run(
            life.clone(),
            |phase, sent, total, _| {
                if phase == "push" {
                    *pushed.lock().unwrap() = (sent, sent > 0 && sent == total);
                }
            },
            move |kind, _| {
                seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                assert_eq!(kind, "password");
                Some(std::fs::read_to_string(&file).unwrap().trim().into())
            },
        )
        .unwrap();
        #[cfg(windows)]
        {
            // The console observation must run in a separate process because
            // AttachConsole changes the console of its caller.
            use std::os::windows::process::CommandExt;
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
                .args(["--exact", "targets::tests::inspect_the_live_ssh_console", "--ignored"])
                .env("A52RT_SSH_PID", life.child_id().to_string())
                .output()
                .unwrap();
            let report = String::from_utf8_lossy(&output.stdout);
            assert!(output.status.success() && report.contains("1 passed; 0 failed;"), "{report}");
        }
        let mux = launch.mux;
        let reader = mux.clone();
        let mut input = launch.input;
        let pump = std::thread::spawn(move || {
            while let Ok(Some(frame)) = wire::Frame::read(&mut input) {
                if reader.accept(frame, |_| Err(io::Error::other("Unexpected reverse request."))).is_err() {
                    break;
                }
            }
            reader.stop();
        });
        let result = authenticated(&core, target, &mux, Role::Page);
        life.cancel();
        pump.join().unwrap();
        let (_, _, welcome) = result.unwrap();
        assert_eq!(welcome.build, build);
        let (bytes, complete) = *pushed.lock().unwrap();
        assert_eq!(complete, cold);
        assert_eq!(bytes > 0, cold);
        assert_eq!(prompts.load(std::sync::atomic::Ordering::SeqCst), usize::from(password_login));
        println!("{} authenticated, {bytes} bytes pushed.", if password_login { "Password" } else { "Key" });
        if let Some(first) = previous.replace(welcome.core) {
            assert_eq!(first, welcome.core);
        }
    }
    if let Some(changed) = std::env::var_os("A52RT_CHANGED_CONFIG") {
        let changed = PathBuf::from(changed);
        let prompted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = prompted.clone();
        let refused = rollout::Start {
            dir: &images,
            data: dir.path(),
            build,
            hops: &hops,
            helper: &helper,
            ssh_config: Some(&changed),
        }
        .run(
            Arc::new(rollout::Lifetime::default()),
            |phase, _, _, _| assert!(matches!(phase, "auth" | "probe")),
            move |_, _| {
                seen.store(true, std::sync::atomic::Ordering::SeqCst);
                None
            },
        );
        assert!(!prompted.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(refused.err().as_deref(), Some("The probe failed while connecting or starting the target shell."));
        println!("Changed host key refused before upload.");
    }
}

#[cfg(windows)]
#[test]
#[ignore = "the Windows transport test supplies its running SSH process"]
fn inspect_the_live_ssh_console() {
    use windows_sys::Win32::Foundation::ERROR_INVALID_HANDLE;
    use windows_sys::Win32::System::Console::{AttachConsole, FreeConsole, GetConsoleWindow};
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
    let pid = std::env::var("A52RT_SSH_PID").unwrap().parse::<u32>().unwrap();
    // SAFETY: this dedicated helper releases only its own console. The live
    // SSH child stays owned by the parent until this observation completes.
    unsafe {
        FreeConsole();
        if AttachConsole(pid) == 0 {
            assert_eq!(io::Error::last_os_error().raw_os_error(), Some(ERROR_INVALID_HANDLE as i32));
        } else {
            let window = GetConsoleWindow();
            assert!(window.is_null() || IsWindowVisible(window) == 0);
            FreeConsole();
        }
    }
}

#[test]
fn a_stalled_board_channel_retires_when_its_write_deadline_expires() {
    let (tx, rx) = std::sync::mpsc::sync_channel(16);
    let mux = mux::Mux::new(tx, json!({}));
    let channel = mux.open(None).unwrap();
    rx.recv().unwrap();
    let deadline = std::time::Instant::now();
    for _ in 0..align52_proto::mux::WINDOW {
        channel.write_before(b"record", deadline).unwrap();
        rx.recv().unwrap();
    }
    assert!(channel.write_before(b"record", deadline).is_err());
    assert_eq!(rx.recv().unwrap().kind, align52_proto::mux::Kind::Close);
}

/// A port that nothing listens on at this moment, on either loopback of this computer, and that no other test of this
/// run is given.
fn free_loopback_port() -> u16 {
    answer::free_port()
}

#[test]
fn an_opened_page_carries_its_answer_only_where_needed_until_a_newer_page_or_the_stop() {
    use answer::{Answer, Refused};
    use std::net::{Ipv4Addr, TcpListener};
    let page =
        |port: u16| format!("https://auth.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback");
    let ssh = [Hop::Ssh { host: "build-box".into() }];
    let wsl = [Hop::Wsl { distro: "Ubuntu".into() }];
    let (first, second) = (free_loopback_port(), free_loopback_port());
    let mut a = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
    // Every page here is asked for by one terminal.
    let terminal = Uuid::new_v4();
    let opened = |a: &Active, hops: &[Hop], address: &str| {
        a.page_opener(Uuid::nil(), terminal)
            .map_or(Answer::NotCarried, |opener| opener.opened(hops, false, address, |_| {}))
    };
    // Not connected: there is nothing to carry it over.
    assert_eq!(opened(&a, &ssh, &page(first)), Answer::NotCarried);
    let (out, frames) = mpsc::sync_channel(32);
    a.mux = Some(mux::Mux::new(out, json!({"capabilities":["port"]})));
    // This computer itself, and WSL alone, whose loopback the browser reaches by itself: no listener here.
    assert_eq!(opened(&a, &[], &page(first)), Answer::NotCarried);
    assert_eq!(opened(&a, &wsl, &page(first)), Answer::NotCarried);
    assert_eq!(a.answers.carrying(), Vec::<u16>::new());
    // A page without a return port carries nothing either.
    assert_eq!(opened(&a, &ssh, "https://github.example/login/device"), Answer::NotCarried);
    assert_eq!(a.answers.carrying(), Vec::<u16>::new());
    // An SSH machine needs it.
    assert_eq!(opened(&a, &ssh, &page(first)), Answer::Carried(first));
    assert_eq!(a.answers.carrying(), vec![first]);
    // A newer page of the same terminal takes its place, and the older port is free again.
    assert_eq!(opened(&a, &ssh, &page(second)), Answer::Carried(second));
    assert_eq!(a.answers.carrying(), vec![second]);
    drop(TcpListener::bind((Ipv4Addr::LOCALHOST, first)).unwrap());
    // Another program has the port on this computer: only the pasted code is left, and the strip says so.
    let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, first)).unwrap();
    assert_eq!(opened(&a, &ssh, &page(first)), Answer::PasteOnly(first, Refused::Taken));
    drop(taken);
    // The end of the connection ends the carry, without waiting for its port: that is free again shortly after.
    assert_eq!(opened(&a, &ssh, &page(second)), Answer::Carried(second));
    a.stop();
    assert_eq!(a.answers.carrying(), Vec::<u16>::new());
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while TcpListener::bind((Ipv4Addr::LOCALHOST, second)).is_err() {
        assert!(std::time::Instant::now() < until, "The port of a stopped connection's carry is still held.");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    drop(frames);
}

#[test]
fn a_record_set_of_a_million_ended_terminals_holds_the_managers_lock_for_one_hand_over_only() {
    let mut a = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
    let ended: Vec<Uuid> = (0..1_000_000u128).map(|n| Uuid::from_u128(n + 1)).collect();
    // What `hear` does is all that happens under the Manager's lock: the far end sized the set, so it is only taken
    // along, and the look-ups happen once that lock is let go.
    let began = std::time::Instant::now();
    let ending = a.hear(core::Heard::Terminals { ended, running: Vec::new() });
    assert!(began.elapsed() < std::time::Duration::from_millis(50), "{:?}", began.elapsed());
    assert!(ending.is_some());
}

#[test]
fn the_stop_of_a_sign_in_heard_from_the_environments_records_frees_its_port() {
    use align52_proto::TerminalId;
    use answer::Answer;
    use serde_json::Value;
    use std::net::{Ipv4Addr, TcpListener};
    let ssh = [Hop::Ssh { host: "build-box".into() }];
    let port = free_loopback_port();
    let page = format!("https://auth.example/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback");
    let mut a = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
    let (out, frames) = mpsc::sync_channel(32);
    let mux = mux::Mux::new(out, json!({"capabilities":["port"]}));
    a.mux = Some(mux.clone());
    let link = Link::remote(mux.open(None).unwrap());
    let (signing, shell, gone) = (TerminalId::mint(), TerminalId::mint(), TerminalId::mint());
    // What the environment's core says of its terminals, as this connection's own subscription hears it.
    let hear = |a: &mut Active, sets: Value| {
        let mut bytes = Vec::new();
        let change = serde_json::from_value(json!({"t":"change","rev":2,"sets":sets})).unwrap();
        align52_proto::encode_control(&change, &mut bytes).unwrap();
        let heard = std::cell::RefCell::new(Vec::new());
        link.read(&mut bytes.as_slice(), &mut Decoder::new(), &|_| {}, &|_| {}, &|h| heard.borrow_mut().push(h))
            .unwrap();
        for h in heard.into_inner() {
            if let Some(ending) = a.hear(h) {
                ending.run();
            }
        }
    };
    let row = |id: TerminalId, state: &str| {
        json!({"id":id,"rev":2,"project_id":null,"kind":"shell","title":"Sign in to Claude Code","cwd":"/home/ada",
            "argv":["sh"],"cols":80,"rows":24,"state":state,"exit":null,"offset":0})
    };
    hear(&mut a, json!([{"c":"terminals","put":[row(signing, "running"), row(shell, "running")],"del":[]}]));
    let opened = a.page_opener(Uuid::nil(), signing.uuid()).unwrap().opened(&ssh, false, &page, |_| {});
    assert_eq!(opened, Answer::Carried(port));
    // Another terminal there is stopped, lost or gone: the sign-in's carry stays.
    hear(&mut a, json!([{"c":"terminals","put":[row(shell, "exited")],"del":[gone]}]));
    hear(&mut a, json!([{"c":"terminals","put":[row(gone, "lost")],"del":[]}]));
    assert_eq!(a.answers.carrying(), vec![port]);
    assert!(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err());
    // The person pressed Stop: the core ends the command, and its row says the terminal exited with no code.
    hear(&mut a, json!([{"c":"terminals","put":[row(signing, "exited")],"del":[]}]));
    assert_eq!(a.answers.carrying(), Vec::<u16>::new());
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err() {
        assert!(std::time::Instant::now() < until, "The port of a stopped sign-in is still held.");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    // A page the stopped terminal asked for that opens only now, by its key, carries nothing.
    let late = a.page_opener(Uuid::nil(), signing.uuid()).unwrap().opened(&ssh, false, &page, |_| {});
    assert_eq!(late, Answer::NotCarried);
    drop(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap());
    drop(frames);
}

#[test]
fn registered_sandbox_reports_its_real_project_id_in_environment_list() {
    let dir = tempfile::tempdir().unwrap();
    let manager = Manager::new(dir.path().to_path_buf());
    let project_id = align52_proto::ProjectId::mint();
    let sandbox_id = Uuid::new_v4();
    assert!(!manager.is_sandbox(sandbox_id));
    manager.register_sandbox(
        project_id,
        Target {
            id: sandbox_id,
            name: "sandbox-abcdef".into(),
            hops: vec![Hop::Docker { container: "align52-sb-abcdef".into(), runtime: Runtime::Docker }],
        },
        "node:22-bookworm".into(),
        align52_proto::SandboxNetwork::Providers,
        Some("claude".into()),
        true,
    );
    assert!(manager.is_sandbox(sandbox_id));
    let listed = manager.list().unwrap();
    let env = listed["environments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == json!(sandbox_id))
        .expect("sandbox environment listed");
    assert_eq!(env["sandbox"], json!(true));
    assert_eq!(env["sandbox_project_id"], json!(project_id));
    assert_eq!(env["sandbox_image"], json!("node:22-bookworm"));
}

#[cfg(unix)]
#[path = "../../../scripts/remote-bench/real_machine.rs"]
mod real_machine;
#[cfg(unix)]
mod signin_live;

#[test]
fn the_folder_name_is_only_data_on_the_connected_route() {
    let ssh = Hop::Ssh { host: "dev".into() };
    let wsl = Hop::Wsl { distro: "Ubuntu".into() };
    let container = Hop::Docker { runtime: Runtime::Docker, container: "work".into() };
    for (route, os, parent) in [
        (vec![ssh.clone()], "linux", "/home/sam"),
        (vec![ssh.clone()], "macos", "/Users/sam"),
        (vec![ssh.clone()], "windows", r"C:\Users\Sam"),
        (vec![wsl.clone()], "linux", "/home/sam"),
        (vec![container.clone()], "linux", "/work"),
        (vec![wsl, ssh, container], "linux", "/work"),
    ] {
        let windows = os == "windows";
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into());
        let target = Uuid::new_v4();
        let (out, frames) = mpsc::sync_channel(8);
        let mux = mux::Mux::new(out, json!({"os":os}));
        let link = Link::remote(mux.open(None).unwrap());
        let channel = frames.recv_timeout(Duration::from_secs(2)).unwrap().channel;
        let mut active = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
        active.online = true;
        active.can_create_folder = true;
        active.link = Some(link.clone());
        active.mux = Some(mux);
        {
            let mut s = manager.inner.lock().unwrap();
            s.saved.as_mut().unwrap().environments.push(Target { id: target, name: "dev".into(), hops: route });
            s.active.insert(target, active);
        }

        for name in ["Sam's $(touch marker) `touch marker`; %TEMP% & stuff", "a\"b", "AUX.txt", "a\nb", "a/b"] {
            let args = json!({"target":target,"path":parent,"name":name});
            if name.contains(['\n', '/']) || windows && (name.contains('"') || name == "AUX.txt") {
                assert!(manager.create_folder(&args).is_err());
                assert!(frames.try_recv().is_err());
                continue;
            }
            std::thread::scope(|scope| {
                let sent = scope.spawn(|| manager.create_folder(&args));
                let frame = frames.recv_timeout(Duration::from_secs(2)).unwrap();
                assert_eq!((frame.channel, frame.kind), (channel, Kind::Data));
                let mut decoder = Decoder::new();
                decoder.push(&frame.payload);
                let Some(Frame::Control(Control::Call(call))) = decoder.next_frame().unwrap() else { panic!() };
                assert_eq!(call.name, "fs.mkdir");
                assert_eq!(call.args, json!({"path":parent, "name":name}));
                assert!(decoder.next_frame().unwrap().is_none());

                let path = format!("{parent}{}{name}", if windows { '\\' } else { '/' });
                let outcome = Outcome::Ok(json!({"path":path, "name":name}));
                let reply = Control::Reply(align52_proto::Reply { id: call.id, outcome });
                let mut bytes = vec![];
                align52_proto::encode_control(&reply, &mut bytes).unwrap();
                let _ = link.read(&mut bytes.as_slice(), &mut Decoder::new(), &|_| {}, &|_| {}, &|_| {});
                assert_eq!(sent.join().unwrap().unwrap(), json!({"path":path}));
                assert!(frames.try_recv().is_err());
            });
        }
    }
}

#[test]
fn a_folder_refusal_never_repeats_a_remote_diagnostic_or_opens_another_path() {
    use align52_proto::{remote::CreateFolder, Code, Error};
    let args = CreateFolder { path: "/projects".into(), name: "lap-times".into() };
    for (code, refusal) in [(Code::Conflict, "exists"), (Code::Denied, "permission"), (Code::Failed, "failed")] {
        let result = folder_reply(&args, false, Outcome::Err(Error::new(code, "private output")));
        assert_eq!(result, json!({"refusal":refusal}));
    }
    let result = folder_reply(&args, false, Outcome::Ok(json!({"name":"lap-times","path":"/elsewhere"})));
    assert_eq!(result, json!({"refusal":"failed"}));
}

#[test]
fn machine_choices_see_why_a_connection_must_wait_even_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    let mut saved = store::Store::load(data).unwrap();
    let id = saved.add(data, "Development".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap();
    let manager = Manager::new(data.into());
    assert!(manager.list().unwrap()["environments"][0].get("removal").is_none());
    manager.inner.lock().unwrap().removing.insert(id);
    assert_eq!(manager.list().unwrap()["environments"][0]["removal"], "removing");
    manager.removal_ended(id, false);
    let restarted = Manager::new(data.into());
    assert_eq!(restarted.list().unwrap()["environments"][0]["removal"], "unknown");
}

#[test]
fn closing_a_channel_interrupts_a_writer_even_when_the_mux_output_is_full() {
    let (tx, rx) = mpsc::sync_channel(1);
    let mux = mux::Mux::new(tx, json!({}));
    let channel = mux.open(None).unwrap(); // Open fills the only slot.
    let mut writer = channel.clone();
    let (began, started) = mpsc::channel();
    let writing = std::thread::spawn(move || {
        began.send(()).unwrap();
        writer.write_all(b"input")
    });
    started.recv().unwrap();
    let (done, ended) = mpsc::channel();
    let closing = std::thread::spawn(move || {
        channel.close();
        done.send(()).unwrap();
    });
    if ended.recv_timeout(std::time::Duration::from_secs(10)).is_err() {
        drop(rx);
        let _ = closing.join();
        let _ = writing.join();
        panic!("close blocked on mux output");
    }
    closing.join().unwrap();
    assert!(writing.join().unwrap().is_err());
    assert_eq!(rx.recv().unwrap().kind, Kind::Open);
    mux.room();
    assert_eq!(rx.recv().unwrap().kind, Kind::Close);
}
