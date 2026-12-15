//! A key through Align52: this computer's side (design/agent-setup/NOTES.md,
//! "Where a design like this breaks", 2). The person gives a provider's API
//! key once; this computer's core keeps it in the system's credential store
//! under an entry of its own (`sandbox-key:<provider>`, never a speech
//! server's), removes it, and answers whether
//! it is there, yes or no. No call returns it, and an environment's core and
//! a sandbox's refuse all three: a key for sandboxes is kept on this computer
//! only. The host reads the entry itself when it starts a sandbox on this
//! computer and hands it to that sandbox's companion (`key_route`).

use crate::calls::Cx;
use crate::secrets::Vault;
use crate::wiped::Wiped;
use align52_proto::call::{self, Call};
use align52_proto::{Code, Control, Error, SandboxKey, SandboxKeyProvider};

/// Refused but on this computer's own core.
fn on_this_computer() -> Result<(), Error> {
    match crate::secrets::remote() || super::in_sandbox() {
        true => Err(Error::new(
            Code::Denied,
            "A key for sandboxes is kept on this computer only.",
        )),
        false => Ok(()),
    }
}

/// The entry a provider's key for sandboxes is kept under.
pub fn entry(provider: &str) -> Option<String> {
    let provider = super::key_route::provider(provider)?;
    Some(format!("{}{}", super::key_route::ENTRY, provider.id))
}

fn kept(provider: &str) -> Result<String, Error> {
    on_this_computer()?;
    entry(provider).ok_or_else(|| {
        Error::new(
            Code::Invalid,
            "Only an Anthropic key goes through Align52 for now.",
        )
    })
}

/// `sandbox_key.keep`: the key goes into the system's credential store. The
/// answer is that it was kept, or why not, never with the key.
pub(crate) fn keep(cx: &mut Cx, args: SandboxKey) -> Option<Control> {
    let SandboxKey { provider, key } = args;
    // From here the key is overwritten when it is let go, kept or not.
    let key = Wiped::new(key);
    let reply = |cx: &Cx, e| Some(call::SandboxKeyKeep::reply(cx.id, Err(e)));
    let entry = match kept(&provider) {
        Ok(entry) => entry,
        Err(e) => return reply(cx, e),
    };
    if !crate::secrets::plain(key.reveal().trim()) {
        let e = Error::new(
            Code::Invalid,
            "This is not a key Align52 can keep: 1 to 512 characters, no spaces or quotes.",
        );
        return reply(cx, e);
    }
    ask::<call::SandboxKeyKeep>(cx, entry, move |vault, entry| {
        let key = key;
        let given = key.reveal().trim();
        vault
            .set(entry, given)
            .map_err(|why| match why.contains(given) {
                // A store's own words never carry the key on.
                true => "it refused".to_owned(),
                false => why,
            })
    })
}

/// `sandbox_key.remove`: the entry leaves the credential store.
pub(crate) fn remove(cx: &mut Cx, args: SandboxKeyProvider) -> Option<Control> {
    match kept(&args.provider) {
        Ok(entry) => ask::<call::SandboxKeyRemove>(cx, entry, |vault, entry| vault.remove(entry)),
        Err(e) => Some(call::SandboxKeyRemove::reply(cx.id, Err(e))),
    }
}

/// `sandbox_key.stored`: whether the entry is there; never what it holds.
pub(crate) fn stored(cx: &mut Cx, args: SandboxKeyProvider) -> Option<Control> {
    match kept(&args.provider) {
        Ok(entry) => ask::<call::SandboxKeyStored>(cx, entry, |vault, entry| {
            Ok(vault.get(entry)?.map(Wiped::new).is_some())
        }),
        Err(e) => Some(call::SandboxKeyStored::reply(cx.id, Err(e))),
    }
}

/// Asks the credential store off the core's thread.
fn ask<C: Call>(
    cx: &mut Cx,
    entry: String,
    work: impl FnOnce(&dyn Vault, &str) -> Result<C::Result, String> + Send + 'static,
) -> Option<Control>
where
    C::Result: Send + 'static,
{
    let vault = cx.core.speech.vault();
    let (link, id) = (cx.link.clone(), cx.id);
    crate::calls::aside(
        cx.core,
        move || work(&*vault, &entry),
        move |_, done| {
            let lost = || Err("the credential store ended without an answer".to_owned());
            let result = done.unwrap_or_else(lost).map_err(|why| {
                Error::new(
                    Code::Failed,
                    format!("The system's credential store: {why}"),
                )
            });
            link.send(&C::reply(id, result));
        },
    );
    None
}

/// The key this computer keeps for `provider`'s sandboxes, read by the host
/// when it starts one on this computer: from `vault`, the system's store
/// under the app's service. None when none is kept or it cannot be read.
pub fn for_sandbox(vault: &dyn Vault, provider: &str) -> Option<super::key_route::Handed> {
    let kept = Wiped::new(vault.get(&entry(provider)?).ok()??);
    super::key_route::Handed::new(provider, kept.reveal())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_for_sandboxes_has_an_entry_of_its_own() {
        assert_eq!(entry("anthropic").as_deref(), Some("sandbox-key:anthropic"));
        assert!(entry("openai").is_none());
        // Never a speech server's name.
        let name = entry("anthropic").unwrap();
        assert!(!name.starts_with("http"));
    }
}
