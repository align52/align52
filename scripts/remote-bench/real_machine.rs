// Included only by the Unix host test binary. The parent owns a private Unix socket
// and reads the readiness line before opening any inner links.
use super::*;
use std::net::{Shutdown, TcpStream};
use std::os::unix::net::{UnixListener, UnixStream};
use std::time::Instant;

#[test]
#[ignore = "requires an explicitly supplied SSH configuration and alias"]
fn real_machine_discovery() {
    let home = PathBuf::from(std::env::var_os("A52RT_DISCOVERY_HOME").unwrap());
    let alias = std::env::var("A52RT_SSH_HOST").unwrap();
    assert!(discovery::ssh_hosts(&home).unwrap().contains(&alias));
}

#[test]
#[ignore = "scripts/remote-bench/real-machine.py supplies an isolated SSH transport"]
fn real_machine_link() {
    let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
    let home = path("HOME");
    let resources = path("A52RT_ARTIFACTS");
    let config = home.join("config");
    let manifest: Value = serde_json::from_slice(&std::fs::read(resources.join("manifest.json")).unwrap()).unwrap();
    let build = manifest["build"].as_str().unwrap();
    let alias = std::env::var("A52RT_SSH_HOST").unwrap();
    let mut hops = vec![Hop::Ssh { host: alias.clone() }];
    if let Ok(container) = std::env::var("A52RT_CONTAINER") {
        assert!(container.starts_with("a52rt-"));
        hops.push(Hop::Docker { runtime: Runtime::Docker, container });
    }
    let exe = path("A52RT_CORE");
    let core = Arc::new(Core::prepare(home.join("laptop-data"), &exe, build.into()).unwrap());
    let life = Arc::new(rollout::Lifetime::default());
    let start = Instant::now();
    let uploaded = std::cell::Cell::new(0);
    let connection =
        rollout::Start { dir: &resources, build, data: &home, hops: &hops, helper: &exe, ssh_config: Some(&config) }
            .run(
                life.clone(),
                |phase, sent, _, _| {
                    if phase == "push" {
                        uploaded.set(sent)
                    }
                },
                |_, _| None,
            )
            .unwrap();
    let mux = connection.mux;
    assert_eq!(mux.machine["arch"], "x86_64");
    assert_eq!(mux.machine["home"], std::env::var("A52RT_EXPECT_HOME").unwrap());
    let pump = mux.clone();
    let mut input = connection.input;
    std::thread::spawn(move || {
        while let Ok(Some(frame)) = wire::Frame::read(&mut input) {
            if pump.accept(frame, |_| Err(io::Error::other("unexpected reverse operation"))).is_err() {
                break;
            }
        }
        pump.stop();
    });
    let listen = UnixListener::bind(home.join("link")).unwrap();
    let delays =
        std::iter::successors(Some(1), |s| Some(backoff(*s))).take(6).map(|s| s.to_string()).collect::<Vec<_>>();
    println!("A52RT RETRY {}", delays.join(" "));
    println!("A52RT READY {} {}", uploaded.get(), start.elapsed().as_millis());
    let commands = if std::env::var_os("A52RT_E1").is_some() {
        let manager = Arc::new(Manager::new(home.clone()));
        let mut state = manager.inner.lock().unwrap();
        let store = state.saved.as_mut().unwrap();
        let id = store.add(&home, alias, hops.clone()).unwrap();
        for agent in ["claude", "codex"] {
            store.set_command(&home, id, agent, &format!("A52_MARK=1 {agent}")).unwrap();
        }
        let mut active = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
        active.start_calls = host_channel(&core, id, &mux).unwrap().2;
        state.active.insert(id, active);
        drop(state);
        Some((manager, id))
    } else {
        None
    };
    for incoming in listen.incoming() {
        let mut socket = incoming.unwrap();
        let mut op = [0];
        socket.read_exact(&mut op).unwrap();
        if op == *b"Q" {
            break;
        }
        let mux = mux.clone();
        let core = core.clone();
        let commands = commands.clone();
        std::thread::spawn(move || -> io::Result<()> {
            match op[0] {
                b'H' | b'P' => {
                    let channel = if op == *b"P" {
                        let (channel, first, _) = authenticated(&core, Uuid::nil(), &mux, Role::Page)?;
                        socket.write_all(&first)?;
                        channel
                    } else {
                        mux.open(None)?
                    };
                    bridge(socket, channel, commands.filter(|_| op == *b"P"))
                }
                b'V' => {
                    let mut port = [0; 2];
                    socket.read_exact(&mut port)?;
                    let mut id = [0; 16];
                    socket.read_exact(&mut id)?;
                    let preview: PreviewId = serde_json::from_value(json!(Uuid::from_bytes(id)))?;
                    let url = format!("http://127.0.0.1:{}/", u16::from_be_bytes(port));
                    let (mut channel, link, _, _) = host_channel(&core, Uuid::nil(), &mux).map_err(io::Error::other)?;
                    let (events, updates) = mpsc::channel();
                    let reader = link.clone();
                    std::thread::spawn(move || {
                        let _ = reader.read(&mut channel, &mut Decoder::new(), &|_| {}, &|_| {}, &|heard| {
                            if let core::Heard::Previews(put, del) = heard {
                                let _ = events.send((put, del));
                            }
                        });
                        reader.disconnected();
                    });
                    link.remote_subscribe(|_| {});
                    let (put, _) = updates.recv_timeout(Duration::from_secs(8)).map_err(io::Error::other)?;
                    assert!(put.contains(&(preview, url.clone())));
                    let tunnel = preview::Tunnel::start(mux, &url)?;
                    let proxy = tunnel.proxy.as_ref().unwrap();
                    let mut browser = TcpStream::connect(("127.0.0.1", proxy.port))?;
                    browser.set_read_timeout(Some(Duration::from_secs(8)))?;
                    use base64::Engine;
                    let credential =
                        base64::engine::general_purpose::STANDARD.encode(format!("preview:{}", proxy.password));
                    write!(
                        browser,
                        "GET {} HTTP/1.1\r\nHost: {}\r\nProxy-Authorization: Basic {}\r\nConnection: close\r\n\r\n",
                        proxy.url,
                        &proxy.url[url::Position::BeforeHost..url::Position::AfterPort],
                        credential
                    )?;
                    let mut reply = Vec::new();
                    browser.take(65536).read_to_end(&mut reply)?;
                    // Keep a second authenticated browser connection open so teardown
                    // has an observable end state even if the OS recycles its port.
                    let mut held = TcpStream::connect(("127.0.0.1", proxy.port))?;
                    held.set_read_timeout(Some(Duration::from_secs(8)))?;
                    let authority = &proxy.url[url::Position::BeforeHost..url::Position::AfterPort];
                    write!(held, "CONNECT {authority} HTTP/1.1\r\nProxy-Authorization: Basic {credential}\r\n\r\n")?;
                    let mut accepted = [0; 39];
                    held.read_exact(&mut accepted)?;
                    assert_eq!(&accepted, b"HTTP/1.1 200 Connection Established\r\n\r\n");
                    socket.write_all(&(reply.len() as u32).to_be_bytes())?;
                    socket.write_all(&reply)?;
                    let deadline = Instant::now() + Duration::from_secs(25);
                    loop {
                        let (_, del) = updates
                            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                            .map_err(io::Error::other)?;
                        if del.contains(&preview) {
                            break;
                        }
                    }
                    drop(tunnel);
                    let mut end = [0];
                    assert_eq!(held.read(&mut end)?, 0);
                    socket.write_all(b"X")?;
                    Ok(())
                }
                _ => Err(io::ErrorKind::InvalidInput.into()),
            }
        });
    }
    life.cancel();
    mux.stop();
}

fn bridge(socket: UnixStream, mut channel: mux::Channel, commands: Option<(Arc<Manager>, Uuid)>) -> io::Result<()> {
    let mut outgoing = socket.try_clone()?;
    let mut sender = channel.clone();
    std::thread::spawn(move || {
        if let Some((manager, id)) = commands {
            while let Ok(mut bytes) = core::read_frame(&mut outgoing) {
                let mut decoder = Decoder::new();
                decoder.push(&bytes);
                if let Ok(Some(Frame::Control(Control::Call(mut call)))) = decoder.next_frame() {
                    match manager.launch_frame(id, &mut call) {
                        Ok(true) => {
                            bytes.clear();
                            if align52_proto::encode_control(&Control::Call(call), &mut bytes).is_err() {
                                break;
                            }
                        }
                        Ok(false) => {}
                        Err(_) => break,
                    }
                }
                if sender.write_all(&bytes).is_err() {
                    break;
                }
            }
        } else {
            let _ = io::copy(&mut outgoing, &mut sender);
        }
        sender.close();
    });
    let mut incoming = socket;
    let result = io::copy(&mut channel, &mut incoming);
    let _ = incoming.shutdown(Shutdown::Both);
    result.map(|_| ())
}
