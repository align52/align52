//! Placing by a model at an address the person names (design §8, "Your own
//! model"): setting it up, the question it is asked and the answers it gives,
//! what it is allowed to reach and what a key may do, through the real binary.
//!
//! No test reaches a real model: the server is one of this file on this
//! machine, which answers in the chat-completions form and writes down every
//! request it gets, its headers among them. The credential store of a core
//! built with its fixtures is in memory. A key is built from parts, as the
//! secret-shaped strings of tests are, since GitHub refuses a push that holds
//! one.

mod common;

use common::*;
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use align52_proto::{
    Code, Empty, FixtureClock, ListModels, OwnModel, PrefKey, PrefValue, SetOwnModel, call,
};

/// One request the server got.
#[derive(Clone, Debug)]
struct Seen {
    path: String,
    authorization: Option<String>,
}

#[derive(Default)]
struct State {
    seen: Vec<Seen>,
    models: Vec<&'static str>,
    /// It answers a list of models with this status.
    list_status: Option<u16>,
}

struct Server {
    base: String,
    st: Arc<Mutex<State>>,
}

impl Server {
    fn start() -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let st: Arc<Mutex<State>> = Default::default();
        let shared = st.clone();
        std::thread::spawn(move || {
            for conn in listener.incoming().flatten() {
                let st = shared.clone();
                std::thread::spawn(move || serve(conn, &st));
            }
        });
        Server { base, st }
    }

    /// The address a model is at on this server.
    fn address(&self) -> String {
        format!("{}/v1", self.base)
    }

    fn with<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        f(&mut self.st.lock().unwrap())
    }
}

fn serve(mut conn: TcpStream, st: &Mutex<State>) {
    let (mut data, mut chunk) = (Vec::new(), [0; 16 << 10]);
    let split = loop {
        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        match conn.read(&mut chunk) {
            Ok(n @ 1..) => data.extend_from_slice(&chunk[..n]),
            _ => return,
        }
    };
    let head = String::from_utf8_lossy(&data[..split]).into_owned();
    let header = |name: &str| {
        (head.lines().skip(1))
            .find_map(|l| {
                l.split_once(':')
                    .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            })
            .map(|(_, v)| v.trim().to_owned())
    };
    let path = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or_default();
    let (status, text) = {
        let mut state = st.lock().unwrap();
        state.seen.push(Seen {
            path: path.into(),
            authorization: header("authorization"),
        });
        if path == "/v1/models" {
            let data: Vec<_> = state
                .models
                .iter()
                .map(|model| json!({"id":model,"object":"model"}))
                .collect();
            (
                state.list_status.unwrap_or(200),
                json!({"object":"list","data":data}).to_string(),
            )
        } else {
            (404, "{}".to_string())
        }
    };
    let head = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        text.len()
    );
    let _ = conn.write_all(head.as_bytes());
    let _ = conn.write_all(text.as_bytes());
}

/// A key as a service's are shaped, built from parts.
const KEY: &str = concat!("sk", "-", "proj", "-", "Zq81mXp0aLd7", "TeSt", "kEy99");

/// A core with two projects, its clock standing still, and a server of this
/// file to place with.
struct Placing {
    // First, so the core ends before its folder is removed.
    _core: Core,
    w: Watch,
    data: Folder,
    server: Server,
}

impl Placing {
    fn new(prefix: &str) -> Placing {
        Placing::with(prefix, &[])
    }

    /// The same, the core told `env` (name, value).
    fn with(prefix: &str, env: &[(&str, &str)]) -> Placing {
        let data = Folder::new(prefix);
        let server = Server::start();
        let path = path_with(&agents(&data.0));
        let mut all = vec![("PATH", path.as_str())];
        all.extend_from_slice(env);
        let core = Core::start_patient(&data.0, &[], &all, Duration::from_secs(90));
        let mut w = core.watch();
        w.ok::<call::FixtureClock>(&FixtureClock {
            now: time(wall_ms()),
        });
        Placing {
            _core: core,
            w,
            data,
            server,
        }
    }

    fn set_up(&mut self, address: &str, model: &str, key: Option<&str>) {
        let args = SetOwnModel {
            address: address.into(),
            model: model.into(),
            key: key.map(Into::into),
        };
        self.w.ok::<call::OwnModelSet>(&args);
        self.w.sync();
    }

    fn own(&self) -> Option<OwnModel> {
        match self.w.model.prefs.get(&PrefKey::OwnModel) {
            Some(PrefValue::OwnModel(own)) => own.clone(),
            _ => None,
        }
    }

    fn keys(&self) -> Vec<String> {
        match self.w.model.prefs.get(&PrefKey::Keys) {
            Some(PrefValue::Keys(keys)) => keys.clone(),
            _ => Vec::new(),
        }
    }

    /// The key is in no file of the data folder and no record the pages got.
    fn key_kept_nowhere(&self, key: &str) {
        let fixture = |path: &std::path::Path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            path.parent() == Some(&*self.data.0.join("agents")) && name.starts_with("fixture-agent")
        };
        let mut files = vec![self.data.0.clone()];
        let mut texts = Vec::new();
        while let Some(path) = files.pop() {
            match std::fs::read_dir(&path) {
                Ok(dir) => files.extend(dir.flatten().map(|e| e.path())),
                Err(_) if fixture(&path) => {}
                Err(_) => texts.push((path.clone(), std::fs::read(&path).unwrap_or_default())),
            }
        }
        let records = json!({ "stored": self.w.model.stored(),
            "prefs": self.w.model.prefs.values().collect::<Vec<_>>() });
        texts.push(("records".into(), records.to_string().into_bytes()));
        for (path, bytes) in &texts {
            assert!(
                !bytes.windows(key.len()).any(|w| w == key.as_bytes()),
                "the key is in {}",
                path.display()
            );
        }
    }
}

#[test]
fn plain_http_goes_only_to_this_machine_or_a_private_network_and_a_key_only_over_https_or_here() {
    let mut p = Placing::new("own-reach");
    let set = |address: &str, key: Option<&str>| SetOwnModel {
        address: address.into(),
        model: "tiny".into(),
        key: key.map(Into::into),
    };
    for address in [
        "http://example.com/v1",
        "https://api.example.com/v1",
        "http://8.8.8.8/v1",
        "http://172.32.0.1/v1",
        "http://[2001:db8::1]/v1",
        "ftp://127.0.0.1/v1",
        "127.0.0.1/v1",
        "http://127.0.0.1:11434/v1/",
        "http://127.0.0.1:11434/v1?x=1",
        "http://user@127.0.0.1/v1",
        // curl would take these for patterns, and call several hosts.
        "https://{a.com,b.com}/v1",
        "https://api[1-9].example.com/v1",
        "https://api.example.com/{v1,v2}",
        "http://[1-9]/v1",
        "http://[127.0.0.1]/v1",
    ] {
        let refused = p.w.refused::<call::OwnModelSet>(&set(address, None));
        assert_eq!(refused.code, Code::Invalid, "{address}");
        let listed = ListModels {
            address: address.into(),
        };
        assert_eq!(
            p.w.refused::<call::OwnModelList>(&listed).code,
            Code::Invalid,
            "{address}"
        );
    }
    assert_eq!(p.own(), None);
    for address in [
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434/v1",
        "http://[::1]:11434/v1",
        "http://10.1.2.3:8000/v1",
        "http://172.16.0.9/v1",
        "http://192.168.1.20:1234/v1",
        "http://169.254.1.1/v1",
        "http://[fd00::1]:8080/v1",
        "https://192.168.1.20/v1",
    ] {
        p.w.ok::<call::OwnModelSet>(&set(address, None));
    }
    // A key goes over https or to this machine, not over a network's plain http.
    let lan =
        p.w.refused::<call::OwnModelSet>(&set("http://192.168.1.20:1234/v1", Some(KEY)));
    assert_eq!(lan.code, Code::Invalid);
    assert!(!lan.message.contains(KEY));
    p.w.ok::<call::OwnModelSet>(&set("https://192.168.1.20/v1", Some(KEY)));
    p.w.ok::<call::OwnModelSet>(&set("http://127.0.0.1:11434/v1", Some(KEY)));
    // A name that is no model's.
    let odd = SetOwnModel {
        model: "two words".into(),
        ..set("http://127.0.0.1:11434/v1", None)
    };
    assert_eq!(p.w.refused::<call::OwnModelSet>(&odd).code, Code::Invalid);
    // A key with a space is no key.
    let spaced =
        p.w.refused::<call::OwnModelSet>(&set("http://127.0.0.1:11434/v1", Some("two words")));
    assert_eq!(spaced.code, Code::Invalid);
}

#[test]
fn the_models_a_server_lists_are_listed_for_the_chooser_with_no_key() {
    let mut p = Placing::new("own-models");
    let address = p.server.address();
    p.server
        .with(|s| s.models = vec!["llama3.1:8b", "qwen2.5-coder:7b"]);
    let list = |address: &str| ListModels {
        address: address.into(),
    };
    let models = p.w.ok::<call::OwnModelList>(&list(&address)).models;
    assert_eq!(models, ["llama3.1:8b", "qwen2.5-coder:7b"]);
    assert_eq!(p.server.with(|s| s.seen[0].path.clone()), "/v1/models");
    // The address may be half typed: no key is sent with a look, not even
    // the one stored for this very address.
    p.set_up(&address, "llama3.1:8b", Some(KEY));
    p.w.ok::<call::OwnModelList>(&list(&address));
    assert_eq!(
        p.server.with(|s| s.seen.last().unwrap().path.clone()),
        "/v1/models"
    );
    assert!(
        p.server
            .with(|s| s.seen.iter().all(|r| r.authorization.is_none()))
    );
    // A server that refuses, and one nobody listens at, say so.
    p.server.with(|s| s.list_status = Some(401));
    let refused = p.w.refused::<call::OwnModelList>(&list(&address));
    assert_eq!(refused.code, Code::Failed);
    assert!(!refused.message.contains(KEY));
    let none =
        p.w.refused::<call::OwnModelList>(&list("http://127.0.0.1:9/v1"));
    assert_eq!(none.code, Code::Failed);
    p.key_kept_nowhere(KEY);
}

/// The agreement as it stands: `(agent, model, on)` of each row.
#[test]
fn a_key_kept_for_speech_at_the_address_stays_when_the_own_model_is_set_up_or_removed() {
    let mut p = Placing::new("own-shared-key");
    let address = p.server.address();
    let key = align52_proto::SetKey {
        server: address.clone(),
        key: KEY.into(),
    };
    p.w.ok::<call::KeySet>(&key);
    let by = align52_proto::SpeechBy {
        server: address.clone(),
        model: "whisper".into(),
    };
    let target = align52_proto::PutTarget::Prefs(align52_proto::PrefPatch::SpeechBy(Some(by)));
    p.w.ok::<call::Put>(&align52_proto::Put {
        target,
        if_rev: None,
    });
    // Set up with no key typed, the address stays among the keys.
    p.set_up(&address, "tiny", None);
    p.w.sync();
    assert_eq!(p.keys(), std::slice::from_ref(&address));
    // So does it when the own model's key goes with a removal.
    p.set_up(&address, "tiny", Some(KEY));
    p.w.ok::<call::OwnModelRemove>(&Empty {});
    p.w.sync();
    assert_eq!(p.keys(), std::slice::from_ref(&address));
    // Another address, left for this one, takes its key and nothing more.
    let elsewhere = Server::start();
    p.set_up(&elsewhere.address(), "tiny", Some(KEY));
    p.set_up(&address, "tiny", None);
    assert_eq!(p.keys(), std::slice::from_ref(&address));
}
