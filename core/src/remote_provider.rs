//! The laptop’s per-use transcription. Only locally selected configuration
//! reaches the vault or the HTTP client. The runner supplies a bounded WAV recording.
use crate::{http, secrets::Vault, speech};
use align52_proto::SpeechBy;
use serde_json::Value;
use std::{io::Write, sync::mpsc, time::Duration};

#[derive(Clone, PartialEq, Eq)]
pub struct Transcription(pub SpeechBy);

impl Transcription {
    pub fn limit(&self) -> usize {
        speech::CAP + 44
    }
    pub fn call(&self, input: &[u8], vault: &dyn Vault) -> Option<String> {
        let s = &self.0;
        if input.len() <= 44
            || input.len() > self.limit()
            || !input.len().is_multiple_of(2)
            || input[..44] != speech::wav((input.len() - 44) as u32)
            || speech::consented(s).is_err()
        {
            return None;
        }
        let address = &s.server;
        let key = vault.get(address).ok()??;
        if !crate::secrets::plain(&key) {
            return None;
        }
        let url = format!("{}/v1/audio/transcriptions", address.trim_end_matches('/'));
        let post = |body| {
            http::send(
                &http::Request {
                    url: &url,
                    key: Some(&key),
                    body,
                    limit: Duration::from_secs(90),
                },
                mpsc::channel(),
            )
            .ok()
        };
        let dir = tempfile::Builder::new()
            .prefix("align52-audio-")
            .tempdir()
            .ok()?;
        let name = "recording.wav";
        let mut file = std::fs::File::create_new(dir.path().join(name)).ok()?;
        file.write_all(input).ok()?;
        drop(file);
        let fields = [("model", s.model.as_str()), ("response_format", "json")];
        let reply = post(http::Body::Form(
            &fields,
            (dir.path(), name, "audio.wav", "audio/wav"),
        ))?;
        if !(200..300).contains(&reply.status) {
            return None;
        }
        let json: Value = serde_json::from_slice(&reply.body).ok()?;
        let text = json.get("text")?.as_str()?;
        (!text.contains(&key)).then(|| text.to_owned())
    }
}
