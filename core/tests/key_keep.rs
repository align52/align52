//! A provider's key this computer keeps for its sandboxes
//! (`core/src/sandbox/key_keep.rs`): kept in the credential store under an
//! entry of its own, removed, and told only as there or not. A fixtures
//! build's store is in memory. One test, run by hand, makes the one real
//! round trip through the system's store.

mod common;

use align52_proto::{Code, SandboxKey, SandboxKeyProvider, call};
use common::*;
use std::path::Path;

/// A made-up key, another for each run.
fn made_up() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("a52dev-keyproxy-made-up-{nanos:x}{:x}", std::process::id())
}

fn anthropic() -> SandboxKeyProvider {
    SandboxKeyProvider {
        provider: "anthropic".into(),
    }
}

fn key(provider: &str, key: &str) -> SandboxKey {
    SandboxKey {
        provider: provider.into(),
        key: key.into(),
    }
}

/// Every file under `root` whose bytes hold `what`.
fn holding(root: &Path, what: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut folders = vec![root.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(path),
                Ok(kind) if kind.is_file() => {
                    let bytes = std::fs::read(&path).unwrap_or_default();
                    if bytes.windows(what.len()).any(|w| w == what.as_bytes()) {
                        found.push(path.display().to_string());
                    }
                }
                _ => {}
            }
        }
    }
    found
}

#[test]
fn a_key_for_sandboxes_is_kept_removed_and_never_told() {
    let data = Folder::new("sandbox-key");
    let made_up = made_up();
    let core = Core::start_env(&data.0, &[], &[]);
    let mut c = core.device();
    let stored = |c: &mut align52_core::client::Client| {
        c.call::<call::SandboxKeyStored>(&anthropic())
            .unwrap()
            .unwrap()
    };
    assert!(!stored(&mut c));
    let kept = c.call::<call::SandboxKeyKeep>(&key("anthropic", &made_up));
    assert_eq!(kept.unwrap(), Ok(()));
    assert!(stored(&mut c));
    assert_eq!(
        c.call::<call::SandboxKeyRemove>(&anthropic()).unwrap(),
        Ok(())
    );
    assert!(!stored(&mut c));
    // Removing what is not there is no failure.
    assert_eq!(
        c.call::<call::SandboxKeyRemove>(&anthropic()).unwrap(),
        Ok(())
    );
    // Only a provider the route serves, and only a key the store can keep as it is.
    let other = c.call::<call::SandboxKeyKeep>(&key("openai", &made_up));
    assert_eq!(other.unwrap().unwrap_err().code, Code::Invalid);
    let spaced = c.call::<call::SandboxKeyKeep>(&key("anthropic", "made up key"));
    let refused = spaced.unwrap().unwrap_err();
    assert_eq!(refused.code, Code::Invalid);
    assert!(!refused.message.contains("made up key"));
    assert!(!stored(&mut c));
    assert!(!last_words(&core.said).contains(&made_up));
    assert_eq!(holding(&data.0, &made_up), Vec::<String>::new());
}

#[test]
fn a_store_that_refuses_the_key_is_named_without_it() {
    let data = Folder::new("sandbox-key-refused");
    let made_up = made_up();
    let refuses = data.0.join("refuses");
    std::fs::write(&refuses, b"").unwrap();
    let refuses = refuses.to_string_lossy().into_owned();
    let core = Core::start_env(&data.0, &[], &[("ALIGN52_VAULT_REFUSES", refuses.as_str())]);
    let mut c = core.device();
    let failed = c
        .call::<call::SandboxKeyKeep>(&key("anthropic", &made_up))
        .unwrap()
        .unwrap_err();
    assert!(
        failed
            .message
            .starts_with("The system's credential store: "),
        "{}",
        failed.message
    );
    assert!(!failed.message.contains(&made_up));
    assert!(!last_words(&core.said).contains(&made_up));
}

#[test]
fn an_environments_and_a_sandboxs_core_keep_no_key_for_sandboxes() {
    let made_up = made_up();
    let mut cores = vec![("ALIGN52_SANDBOX", "1")];
    if cfg!(unix) {
        cores.push(("ALIGN52_REMOTE_SERVICE", "1"));
    }
    for there in cores {
        let data = Folder::new("sandbox-key-there");
        let core = Core::start_env(&data.0, &[], &[there]);
        let mut c = core.device();
        for refused in [
            c.call::<call::SandboxKeyKeep>(&key("anthropic", &made_up))
                .unwrap(),
            c.call::<call::SandboxKeyRemove>(&anthropic()).unwrap(),
            c.call::<call::SandboxKeyStored>(&anthropic())
                .unwrap()
                .map(|_| ()),
        ] {
            let refused = refused.unwrap_err();
            assert_eq!(refused.code, Code::Denied, "{there:?}");
            assert_eq!(
                refused.message,
                "A key for sandboxes is kept on this computer only."
            );
        }
    }
}

/// The one real round trip through the system's credential store: a
/// made-up key under a service whose name begins `a52dev-keyproxy-test-` and
/// the entry name a key for sandboxes has, read back as the host reads it at
/// a sandbox's start, removed and proven gone.
#[test]
#[ignore = "touches the system's credential store: run by hand"]
fn the_systems_store_keeps_and_removes_a_key_for_sandboxes() {
    use align52_core::sandbox::key_keep;
    use align52_core::secrets::{System, Vault};
    let service: &'static str =
        Box::leak(format!("a52dev-keyproxy-test-{:x}", std::process::id()).into_boxed_str());
    let store = System(service);
    let entry = key_keep::entry("anthropic").unwrap();
    let made_up = made_up();
    assert_eq!(store.get(&entry), Ok(None));
    assert!(key_keep::for_sandbox(&store, "anthropic").is_none());
    store.set(&entry, &made_up).unwrap();
    let handed = key_keep::for_sandbox(&store, "anthropic").expect("read back");
    assert_eq!(handed.provider(), "anthropic");
    assert_eq!(format!("{handed:?}"), "Handed(..)");
    store.remove(&entry).unwrap();
    assert_eq!(store.get(&entry), Ok(None));
    assert!(key_keep::for_sandbox(&store, "anthropic").is_none());
    println!("{service}:{entry} set, read back, removed and gone");
}
