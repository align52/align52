//! A browser configured to use this private proxy must authenticate before a
//! PortDial. The proxy consumes its credential locally, including on HTTP.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{self, BufRead, Read, Write};
use tauri::Url;

#[derive(Clone)]
pub(crate) struct PreviewProxy {
    pub url: Url,
    pub port: u16,
    pub password: String,
    #[cfg(target_os = "macos")]
    pub tls_name: String,
}

pub(super) enum Request {
    Connect,
    Http { head: Vec<u8>, body: u64 },
}

impl PreviewProxy {
    pub(super) fn request(&self, socket: &mut std::net::TcpStream) -> io::Result<Request> {
        let mut bytes = Vec::new();
        // Preserve any HTTP body bytes read with the headers. A CONNECT client
        // waits for the 200 before sending its tunnel payload.
        let mut reader = io::BufReader::new(&mut *socket);
        while bytes.len() < 16384 {
            if reader.by_ref().take((16384 - bytes.len()) as u64).read_until(b'\n', &mut bytes)? == 0 {
                break;
            }
            if bytes.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        let buffered = reader.buffer().to_vec();
        let invalid = || io::Error::other("The preview proxy refused the request.");
        let head = std::str::from_utf8(&bytes).map_err(|_| invalid())?.strip_suffix("\r\n\r\n").ok_or_else(invalid)?;
        let mut lines = head.split("\r\n");
        let mut first = lines.next().unwrap_or("").split(' ');
        let (method, at) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
        if first.next() != Some("HTTP/1.1") || first.next().is_some() {
            return Err(invalid());
        }
        let mut headers = Vec::new();
        let mut proof = None;
        let mut length = None;
        for line in lines {
            let (name, value) = line.split_once(':').ok_or_else(invalid)?;
            if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                return Err(invalid());
            }
            match name.to_ascii_lowercase().as_str() {
                "proxy-authorization" => {
                    if proof.replace(value.trim()).is_some() {
                        return Err(invalid());
                    }
                }
                "proxy-connection" | "connection" | "host" => {}
                "transfer-encoding" | "upgrade" => return Err(invalid()),
                "content-length" => {
                    if length.replace(value.trim().parse::<u64>().map_err(|_| invalid())?).is_some() {
                        return Err(invalid());
                    }
                    headers.push(line);
                }
                _ => headers.push(line),
            }
        }
        let credential = format!("Basic {}", STANDARD.encode(format!("preview:{}", self.password)));
        if proof != Some(credential.as_str()) {
            socket.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Align52 preview\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")?;
            return Err(invalid());
        }
        let authority = &self.url[url::Position::BeforeHost..url::Position::AfterPort];
        if method == "CONNECT" && at == authority && buffered.is_empty() {
            return Ok(Request::Connect);
        }
        if !crate::frames::preview_loads(&self.url, at)
            || !method.bytes().all(|b| b.is_ascii_uppercase())
            || method.is_empty()
        {
            return Err(invalid());
        }
        let url = Url::parse(at).map_err(|_| invalid())?;
        let length = length.unwrap_or(0);
        if url.scheme() != "http" || buffered.len() as u64 > length {
            return Err(invalid());
        }
        let path = &url[url::Position::BeforePath..url::Position::AfterQuery];
        let mut head = format!("{method} {path} HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\n").into_bytes();
        for line in headers {
            head.extend_from_slice(line.as_bytes());
            head.extend_from_slice(b"\r\n");
        }
        head.extend_from_slice(b"\r\n");
        head.extend_from_slice(&buffered);
        Ok(Request::Http { head, body: length - buffered.len() as u64 })
    }
}
