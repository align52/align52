//! Authority for a provider call comes from the selected laptop window. Only
//! the result crosses the link. A second request cannot spend the same grant.
use super::{arg, rpc, stream::Transfer, Manager};
use align52_core::remote_provider::Transcription;
use align52_proto::{
    mux::{self, ErrorCode, KeyUse},
    Uuid,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io;
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Manager as _};

#[derive(Default)]
pub(super) struct Grants {
    unused: HashMap<Uuid, (Instant, Transcription)>,
    pending: HashSet<u32>,
}
impl Grants {
    pub(super) fn reserve(&mut self, id: u32) -> bool {
        self.unused.retain(|_, (end, _)| *end > Instant::now());
        self.unused.len() + self.pending.len() < 32 && self.pending.insert(id)
    }
    pub(super) fn release(&mut self, id: u32) -> bool {
        self.pending.remove(&id)
    }
    fn issue(&mut self, service: Transcription, now: Instant) -> Result<Uuid, String> {
        self.unused.retain(|_, (end, _)| *end > now);
        if self.unused.len() + self.pending.len() >= 32 {
            return Err("The environment has too many pending provider requests.".into());
        }
        let grant = Uuid::new_v4();
        self.unused.insert(grant, (now + align52_proto::remote::GRANT_LIFETIME, service));
        Ok(grant)
    }
    fn take(&mut self, id: u32, grant: Uuid, configured: Option<Transcription>, now: Instant) -> Option<Transcription> {
        if self.pending.contains(&id) {
            return None;
        }
        let (end, service) = self.unused.remove(&grant)?;
        if end <= now || configured.as_ref() != Some(&service) {
            return None;
        }
        self.pending.insert(id);
        Some(service)
    }
}
impl Manager {
    pub(super) fn grant(&self, app: &AppHandle, page: &str, args: &Value) -> Result<Value, String> {
        let id = arg(args, "target")?;
        let usage: KeyUse =
            serde_json::from_value(args["usage"].clone()).map_err(|_| "Choose a configured speech service.")?;
        let host = app.state::<crate::Host>();
        let provider = host
            .link
            .get()
            .and_then(|l| l.provider(&usage))
            .ok_or("The laptop has no configured key for this service.")?;
        let (link, grant, remote, attempt) = {
            let mut s = self.inner.lock().unwrap();
            if s.pages.get(page) != Some(&id) {
                return Err("Select this environment before authorizing a provider request.".into());
            }
            let a = s
                .active
                .get_mut(&id)
                .filter(|a| a.online && a.bound)
                .ok_or("The environment credential broker is unavailable.")?;
            let mux = a
                .mux
                .as_ref()
                .filter(|m| m.supports("key_use"))
                .ok_or("The environment cannot use the laptop’s provider.")?;
            let remote = arg(&mux.machine, "link")?;
            (a.link.clone().unwrap(), a.grants.issue(provider, Instant::now())?, remote, a.attempt)
        };
        if let Err(why) = rpc(&link, "remote.key_grant", json!({"link":remote,"grant":grant,"usage":usage})) {
            self.attempt(id, attempt, |a| a.grants.unused.remove(&grant));
            return Err(why);
        }
        Ok(json!({}))
    }
    #[allow(clippy::too_many_arguments)]
    pub(super) fn key(
        self: &Arc<Self>,
        app: &AppHandle,
        id: Uuid,
        attempt: Uuid,
        mux: &Arc<super::mux::Mux>,
        request: u32,
        grant: Uuid,
        usage: KeyUse,
        input: String,
    ) -> io::Result<()> {
        let host = app.state::<crate::Host>();
        let configured = host.link.get().and_then(|l| l.provider(&usage));
        let service = self
            .attempt(id, attempt, |a| {
                if a.online {
                    a.grants.take(request, grant, configured, Instant::now())
                } else {
                    None
                }
            })
            .flatten();
        let Some(service) = service else {
            return mux.error(request, ErrorCode::Denied);
        };
        let core = host.core.get().unwrap().clone();
        let me = self.clone();
        let mux = mux.clone();
        std::thread::spawn(move || {
            let result = (|| {
                let mut stream = Transfer::new(&core, id, &mux).ok()?;
                let fields = json!({"link":mux.machine["link"],"input":input,"credit":65536});
                let opened = serde_json::from_value(stream.call("remote.key_input", fields.clone()).ok()?).ok()?;
                let bytes = stream.receive(opened, service.limit()).ok()?;
                drop(stream);
                if !me.attempt(id, attempt, |a| a.online && a.grants.pending.contains(&request)).unwrap_or(false) {
                    return None;
                }
                let vault = align52_core::secrets::System(crate::NAME);
                let text = service.call(&bytes, &vault)?;
                if mux::Control::encode(mux::Message::KeyResult { id: request, result: text.clone() }).is_ok() {
                    return Some(text);
                }
                let mut stream = Transfer::new(&core, id, &mux).ok()?;
                let opened = serde_json::from_value(stream.call("remote.key_output", fields).ok()?).ok()?;
                stream.upload(opened, text.as_bytes()).ok()?;
                Some(String::new())
            })();
            if me.attempt(id, attempt, |a| a.grants.pending.remove(&request)) == Some(true) {
                let _ = match result {
                    Some(text) => mux.key_result(request, text),
                    None => mux.error(request, ErrorCode::Unavailable),
                };
            }
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grants_expire_are_scoped_to_service_and_are_spent_once() {
        let now = Instant::now();
        let model =
            Transcription(align52_proto::SpeechBy { server: "http://localhost:5000".into(), model: "fixture".into() });
        let speech =
            Transcription(align52_proto::SpeechBy { server: "https://example.test".into(), model: "audio".into() });
        let mut grants = Grants::default();
        let issue = grants.issue(model.clone(), now).unwrap();
        assert!(grants.take(1, issue, Some(speech), now).is_none());
        let issue = grants.issue(model.clone(), now).unwrap();
        assert!(grants.take(1, issue, Some(model.clone()), now + align52_proto::remote::GRANT_LIFETIME).is_none());
        let issue = grants.issue(model.clone(), now).unwrap();
        assert!(Grants::default().take(1, issue, Some(model.clone()), now).is_none());
        assert!(grants.take(1, issue, Some(model.clone()), now).is_some());
        assert!(grants.take(2, issue, Some(model), now).is_none());
    }
}
