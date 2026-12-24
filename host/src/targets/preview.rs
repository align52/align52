//! Listeners belong to one window, preview record and connection generation.
use super::mux::{Channel, Mux};
use super::preview_proxy::{PreviewProxy, Request};
use align52_proto::{web, Web};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::num::NonZeroU16;
use std::sync::{Arc, Mutex};
use tauri::Url;

#[derive(Default)]
struct Clients {
    closed: bool,
    next: u64,
    sockets: std::collections::HashMap<u64, (TcpStream, Option<Channel>)>,
}
struct Client {
    id: u64,
    clients: Arc<Mutex<Clients>>,
}
impl Client {
    fn attach(&self, channel: &Channel) -> bool {
        let mut clients = self.clients.lock().unwrap();
        let Some((_, held)) = clients.sockets.get_mut(&self.id) else {
            return false;
        };
        *held = Some(channel.clone());
        true
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        self.clients.lock().unwrap().sockets.remove(&self.id);
    }
}
pub struct Tunnel {
    pub url: String,
    pub proxy: Option<PreviewProxy>,
    virtual_origin: Option<socket2::Socket>,
    port: u16,
    worker: Option<std::thread::JoinHandle<()>>,
    clients: Arc<Mutex<Clients>>,
}
impl Tunnel {
    fn listen(
        listener: TcpListener,
        url: String,
        serve: impl Fn(TcpStream, Client) + Send + Sync + 'static,
    ) -> io::Result<Self> {
        let port = listener.local_addr()?.port();
        let clients = Arc::new(Mutex::new(Clients::default()));
        let held = clients.clone();
        let serve = Arc::new(serve);
        let worker = std::thread::spawn(move || {
            for socket in listener.incoming() {
                let Ok(socket) = socket else {
                    break;
                };
                let mut clients = held.lock().unwrap();
                if clients.closed {
                    break;
                }
                if clients.sockets.len() >= align52_proto::mux::MAX_CHANNELS {
                    continue;
                }
                let Ok(stop) = socket.try_clone() else {
                    continue;
                };
                clients.next += 1;
                let id = clients.next;
                clients.sockets.insert(id, (stop, None));
                drop(clients);
                let client = Client { id, clients: held.clone() };
                let serve = serve.clone();
                std::thread::spawn(move || serve(socket, client));
            }
        });
        Ok(Self { url, proxy: None, virtual_origin: None, port, clients, worker: Some(worker) })
    }
    pub fn start(mux: Arc<Mux>, address: &str) -> io::Result<Self> {
        if web(address) != Web::Local {
            return Err(io::Error::other("The preview needs an environment loopback address."));
        }
        let mut url = Url::parse(address).map_err(io::Error::other)?;
        let port = NonZeroU16::new(url.port_or_known_default().ok_or(io::ErrorKind::InvalidInput)?)
            .ok_or(io::ErrorKind::InvalidInput)?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let local = listener.local_addr()?.port();
        // Network.framework bypasses its proxy for numeric loopback and localhost.
        // This reserved local name reaches only the private view's proxy.
        #[cfg(target_os = "macos")]
        let tls_name = url.host_str().unwrap().trim_matches(['[', ']']).to_owned();
        #[cfg(target_os = "macos")]
        url.set_host(Some("preview.localhost")).map_err(io::Error::other)?;
        let virtual_origin = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None)?;
        virtual_origin.bind(&std::net::SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into())?;
        let visible = virtual_origin.local_addr()?.as_socket().ok_or(io::ErrorKind::InvalidInput)?.port();
        url.set_port(Some(visible)).map_err(|_| io::ErrorKind::InvalidInput)?;
        // Prove the remote listener exists before presenting the origin.
        mux.open(Some(port))?.close();
        let proxy = PreviewProxy {
            url: url.clone(),
            port: local,
            #[cfg(target_os = "macos")]
            tls_name,
            password: align52_proto::Uuid::new_v4().simple().to_string(),
        };
        let gate = proxy.clone();
        let mut tunnel = Self::listen(listener, url.to_string(), move |mut socket, client| {
            let _ = socket.set_read_timeout(Some(std::time::Duration::from_secs(5)));
            let Ok(request) = gate.request(&mut socket) else { return };
            let _ = socket.set_read_timeout(None);
            let Ok(mut channel) = mux.open(Some(port)) else {
                return;
            };
            if !client.attach(&channel) {
                return;
            }
            let Ok(mut from_browser) = socket.try_clone() else {
                return;
            };
            let mut to_remote = channel.clone();
            let upload = match request {
                Request::Connect => {
                    if socket.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").is_err() {
                        return;
                    }
                    std::thread::spawn(move || {
                        let _ = io::copy(&mut from_browser, &mut to_remote);
                        to_remote.close();
                    })
                }
                Request::Http { head, body } => std::thread::spawn(move || {
                    if to_remote.write_all(&head).is_err()
                        || io::copy(&mut from_browser.take(body), &mut to_remote).is_err()
                    {
                        to_remote.close();
                    }
                }),
            };
            let _ = channel.forward(|frame| socket.write_all(&frame));
            let _ = socket.shutdown(Shutdown::Both);
            channel.close();
            let _ = upload.join();
        })?;
        tunnel.proxy = Some(proxy);
        tunnel.virtual_origin = Some(virtual_origin);
        Ok(tunnel)
    }
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        let mut clients = self.clients.lock().unwrap();
        clients.closed = true;
        let sockets = std::mem::take(&mut clients.sockets);
        drop(clients);
        for (_, (socket, channel)) in sockets {
            let _ = socket.shutdown(Shutdown::Both);
            if let Some(channel) = channel {
                channel.close();
            }
        }
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port));
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Tunnel {
    pub fn files(core: Arc<crate::core::Core>, id: align52_proto::Uuid, mux: Arc<Mux>) -> io::Result<Self> {
        use std::io::Read;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let host = format!("127.0.0.1:{port}");
        let token = align52_proto::Uuid::new_v4().simple().to_string();
        let url = format!("http://{host}/{token}");
        Self::listen(listener, url, move |mut socket, client| {
            let _ = socket.set_read_timeout(Some(std::time::Duration::from_secs(3)));
            let _ = socket.set_write_timeout(Some(std::time::Duration::from_secs(5)));
            let mut head = Vec::new();
            let mut buf = [0; 2048];
            while head.len() < 16 << 10 && !head.windows(4).any(|s| s == b"\r\n\r\n") {
                match socket.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => head.extend_from_slice(&buf[..n]),
                }
            }
            let head = String::from_utf8_lossy(&head);
            let named = head
                .lines()
                .skip(1)
                .filter_map(|line| line.split_once(':'))
                .any(|(k, v)| k.eq_ignore_ascii_case("host") && v.trim() == host);
            let path = crate::frames::asked_posix(&head, &token);
            let pdf = head.split_whitespace().nth(1).is_some_and(|s| s.ends_with("?pdf"));
            let result = (|| -> Option<(String, Vec<u8>)> {
                let path = path.filter(|s| s.starts_with('/') && named)?;
                let mut transfer = super::stream::Transfer::new(&core, id, &mux).ok()?;
                if !client.attach(&transfer.channel()) {
                    return None;
                }
                let result = transfer.call("file.read", serde_json::json!({"path":path,"credit":65536})).ok()?;
                let file: align52_proto::FileRead = serde_json::from_value(result).ok()?;
                if file.cut || file.size > align52_proto::MAX_FILE as u64 {
                    return None;
                }
                let bytes = transfer.receive(file.stream?, file.size as usize).ok()?;
                if bytes.len() as u64 != file.size {
                    return None;
                }
                Some((path, bytes))
            })();
            if let Some((path, bytes)) = result {
                let kind = if bytes.starts_with(b"%PDF-") {
                    "application/pdf"
                } else {
                    crate::frames::kind(std::path::Path::new(&path))
                };
                crate::frames::reply(&mut socket, "200 OK", kind, &bytes, pdf);
            } else {
                crate::frames::reply(&mut socket, "404 Not Found", "text/plain", b"Nothing is here", false);
            }
        })
    }
}
