//! Keys in the system's credential store (design §8, "Keys"): the macOS
//! Keychain through `/usr/bin/security`, the Windows Credential Manager
//! through its own calls (`sys.rs`), the Secret Service on Linux through
//! `secret-tool` where it is installed. A key is set, read and removed by
//! name, and this is the only code that touches one at rest: none is ever
//! written to the core's database, a record, a reply or a log.
//!
//! Every method blocks for a moment (a tool is started, or the store is
//! asked), so the core calls them off its thread.

use std::sync::Arc;

/// The service the core's keys are stored under: another for a build made
/// to try beside the person's own app (`host/scripts/build-review.sh`), so
/// that it never reads or replaces that app's keys.
pub const SERVICE: &str = match option_env!("ALIGN52_KEY_SERVICE") {
    Some(service) => service,
    None => "Align52",
};

/// A store of keys by name.
pub trait Vault: Send + Sync {
    /// Stores `key` under `name`, in place of any before.
    fn set(&self, name: &str, key: &str) -> Result<(), String>;
    /// The key under `name`, or none.
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    /// Removes the key under `name`; none there is no failure.
    fn remove(&self, name: &str) -> Result<(), String>;
}

/// Whether `text` can be a name or a key: 1 to 512 printable ASCII
/// characters, none a space, a quote or a backslash, so that it needs no
/// escaping wherever it is written (a tool's command, curl's
/// configuration) and reads back as it was stored.
pub fn plain(text: &str) -> bool {
    let fits = |b: u8| b.is_ascii_graphic() && b != b'"' && b != b'\\';
    (1..=512).contains(&text.len()) && text.bytes().all(fits)
}

/// The store this core keeps its keys in: the system's, or in a build with
/// the test fixtures one in memory, so that no test reaches the real one.
pub fn vault() -> Arc<dyn Vault> {
    if remote() {
        return Arc::new(Laptop);
    }
    #[cfg(feature = "fixtures")]
    return Arc::new(Memory::default());
    #[cfg(not(feature = "fixtures"))]
    Arc::new(System(SERVICE))
}

pub(crate) fn remote() -> bool {
    cfg!(unix) && std::env::var_os("ALIGN52_REMOTE_SERVICE").is_some_and(|v| v == "1")
}

struct Laptop;
impl Vault for Laptop {
    fn set(&self, _: &str, _: &str) -> Result<(), String> {
        Err("Manage this key on the connected laptop.".into())
    }
    fn get(&self, _: &str) -> Result<Option<String>, String> {
        Err("This operation needs permission to use a key on the connected laptop.".into())
    }
    fn remove(&self, _: &str) -> Result<(), String> {
        Err("Manage this key on the connected laptop.".into())
    }
}

/// Keys in memory, gone with the process: what the tests use. It keeps
/// nothing while the file `ALIGN52_VAULT_REFUSES` names is there, as a
/// store that is locked or full.
#[cfg(feature = "fixtures")]
#[derive(Default)]
pub struct Memory(std::sync::Mutex<std::collections::HashMap<String, String>>);

#[cfg(feature = "fixtures")]
impl Vault for Memory {
    fn set(&self, name: &str, key: &str) -> Result<(), String> {
        let refuses = std::env::var_os("ALIGN52_VAULT_REFUSES");
        if refuses.is_some_and(|file| std::path::Path::new(&file).exists()) {
            return Err("the credential store refused to keep it (a test's refusal)".into());
        }
        let mut keys = self.0.lock().map_err(|e| e.to_string())?;
        keys.insert(name.into(), key.into());
        Ok(())
    }

    fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().map_err(|e| e.to_string())?.get(name).cloned())
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        self.0.lock().map_err(|e| e.to_string())?.remove(name);
        Ok(())
    }
}

/// The system's credential store, under a service's name.
pub struct System(pub &'static str);

impl System {
    fn checked(name: &str, key: Option<&str>) -> Result<(), String> {
        match plain(name) && key.is_none_or(plain) {
            true => Ok(()),
            false => Err("a key and its name are 1 to 512 printable characters, \
                 none a space, a quote or a backslash"
                .into()),
        }
    }
}

impl Vault for System {
    fn set(&self, name: &str, key: &str) -> Result<(), String> {
        System::checked(name, Some(key))?;
        store::set(self.0, name, key)?;
        // Read back: the Mac's tool reports no failure of its own.
        match store::get(self.0, name)?.map(crate::wiped::Wiped::new) {
            Some(kept) if kept.reveal() == key => Ok(()),
            _ => Err("the system's credential store did not keep the key".into()),
        }
    }

    fn get(&self, name: &str) -> Result<Option<String>, String> {
        System::checked(name, None)?;
        store::get(self.0, name)
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        System::checked(name, None)?;
        store::remove(self.0, name)
    }
}

/// Runs one of the system's credential tools, within 10 s, and returns its
/// exit code and what it printed.
#[cfg(not(windows))]
fn tool(program: &str, args: &[&str], input: String) -> Result<(Option<i32>, String), String> {
    use crate::command::{Failed, run};
    let mut command = std::process::Command::new(program);
    command.args(args);
    let limit = std::time::Duration::from_secs(10);
    match run(
        command,
        input.into_bytes(),
        limit,
        4096,
        std::sync::mpsc::channel(),
    ) {
        Ok(ran) => credential_reply(program, ran),
        Err(Failed::Missing) => Err(format!(
            "This system has no credential store Align52 can use ({program} is not installed)"
        )),
        Err(Failed::Slow) => Err("The system's credential store did not answer within 10 s; \
             it may be locked or waiting for you"
            .into()),
        Err(why) => Err(format!("{program} could not be used: {why:?}")),
    }
}

#[cfg(not(windows))]
fn credential_reply(
    program: &str,
    ran: crate::command::Ran,
) -> Result<(Option<i32>, String), String> {
    // secret-tool uses a silent 1 for an absent entry, but also exits 1 when
    // the Secret Service refuses a request. Its diagnostics can contain user data.
    if program == "secret-tool"
        && ran.code != Some(0)
        && !(ran.code == Some(1) && ran.out.is_empty() && ran.err.is_empty())
    {
        return Err("The Secret Service refused the request. Unlock the credential store or reconnect it, then try again.".into());
    }
    Ok((ran.code, text(ran.out)))
}

/// What a store answered, as text: in its own buffer when it is text, so
/// that no copy of a key is left behind, and otherwise copied, the bytes it
/// came from overwritten.
fn text(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(not_text) => {
            let bytes = not_text.into_bytes();
            let text = String::from_utf8_lossy(&bytes).into_owned();
            crate::wiped::wipe(bytes);
            text
        }
    }
}

#[cfg(all(test, unix))]
#[test]
fn secret_service_reports_a_failed_clear_without_repeating_its_diagnostics() {
    let result = |code, err: &str| {
        credential_reply(
            "secret-tool",
            crate::command::Ran {
                code,
                out: Vec::new(),
                err: err.into(),
            },
        )
    };
    assert!(result(Some(0), "").is_ok() && result(Some(1), "").is_ok());
    for refused in [
        result(Some(1), "private account data"),
        result(Some(2), ""),
        result(None, ""),
    ] {
        let message = refused.unwrap_err();
        assert!(message.contains("try again") && !message.contains("private account data"));
    }
}

/// The Keychain, through the tool macOS ships. An entry it makes is its
/// own, so it reads it back without a dialog whatever build of the core
/// asks, which an entry the core made itself would not allow an ad-hoc
/// signed app after an update (design §8).
#[cfg(target_os = "macos")]
mod store {
    use super::tool;

    const SECURITY: &str = "/usr/bin/security";
    /// What `security` exits with when the Keychain has no such entry.
    const NOT_FOUND: i32 = 44;

    pub fn set(service: &str, name: &str, key: &str) -> Result<(), String> {
        // The command is read from standard input (`-i`), so the key is in
        // no argument and no process list. Neither value needs escaping:
        // `plain` allows no quote and no backslash.
        let command =
            format!("add-generic-password -U -s \"{service}\" -a \"{name}\" -w \"{key}\"\n");
        tool(SECURITY, &["-i"], command).map(|_| ())
    }

    pub fn get(service: &str, name: &str) -> Result<Option<String>, String> {
        let args = ["find-generic-password", "-s", service, "-a", name, "-w"];
        match tool(SECURITY, &args, String::new())? {
            // Cut in place, so that no copy is left behind.
            (Some(0), mut key) => {
                key.truncate(key.trim_end_matches('\n').len());
                Ok(Some(key))
            }
            (Some(NOT_FOUND), _) => Ok(None),
            (code, _) => Err(format!(
                "the Keychain refused (security exited with {code:?})"
            )),
        }
    }

    pub fn remove(service: &str, name: &str) -> Result<(), String> {
        let args = ["delete-generic-password", "-s", service, "-a", name];
        match tool(SECURITY, &args, String::new())? {
            (Some(0 | NOT_FOUND), _) => Ok(()),
            (code, _) => Err(format!(
                "the Keychain refused (security exited with {code:?})"
            )),
        }
    }
}

/// The Secret Service, through libsecret's tool where it is installed.
#[cfg(all(unix, not(target_os = "macos")))]
mod store {
    use super::tool;

    const TOOL: &str = "secret-tool";

    pub fn set(service: &str, name: &str, key: &str) -> Result<(), String> {
        let label = format!("{service}: {name}");
        let args = [
            "store", "--label", &label, "service", service, "account", name,
        ];
        // The key is read from standard input.
        match tool(TOOL, &args, key.to_owned())? {
            (Some(0), _) => Ok(()),
            (code, _) => Err(format!(
                "the Secret Service refused (secret-tool exited with {code:?})"
            )),
        }
    }

    pub fn get(service: &str, name: &str) -> Result<Option<String>, String> {
        let args = ["lookup", "service", service, "account", name];
        match tool(TOOL, &args, String::new())? {
            // Cut in place, so that no copy is left behind.
            (Some(0), mut key) if !key.is_empty() => {
                key.truncate(key.trim_end_matches('\n').len());
                Ok(Some(key))
            }
            // It exits with 1 and prints nothing when there is no such entry.
            (Some(0 | 1), _) => Ok(None),
            (code, _) => Err(format!(
                "the Secret Service refused (secret-tool exited with {code:?})"
            )),
        }
    }

    pub fn remove(service: &str, name: &str) -> Result<(), String> {
        let args = ["clear", "service", service, "account", name];
        tool(TOOL, &args, String::new()).map(|_| ())
    }
}

/// The Credential Manager: a generic credential named `<service>:<name>`.
#[cfg(windows)]
mod store {
    use crate::sys::credential;

    fn target(service: &str, name: &str) -> String {
        format!("{service}:{name}")
    }

    pub fn set(service: &str, name: &str, key: &str) -> Result<(), String> {
        credential::write(&target(service, name), key.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn get(service: &str, name: &str) -> Result<Option<String>, String> {
        let found = credential::read(&target(service, name)).map_err(|e| e.to_string())?;
        Ok(found.map(super::text))
    }

    pub fn remove(service: &str, name: &str) -> Result<(), String> {
        credential::delete(&target(service, name)).map_err(|e| e.to_string())
    }
}

/// What stands in a text sent to a model where a word looked like a secret.
pub const LEFT_OUT: &str = "[left out]";

/// A text as a model is sent it: each word that looks like a secret (a
/// key, a token, a password) replaced by [`LEFT_OUT`], the rest as it is,
/// so a task or a session keeps the words that place it. A wrong match
/// costs a few words, so it leans towards leaving out, but never an
/// everyday word of a coding task ("the key handler", "the token count",
/// "the password field"):
///
/// - after a password word (password, Passwort, passphrase; pass, pw and
///   pin too) joined by "is", "to", "ist", "lautet", ":" or "=", every word
///   to the end of the sentence or the line, six at most; right after one,
///   a word with a digit or a sign in it ("password hunter2"); after one
///   and "for", "of" and the like, the joiner up to five words on in the
///   same sentence ("the password for staging is hunter2"), never a noun
///   it names ("the password reset email is broken");
/// - after `-u` or `--user` on a command line, a `user:password`;
/// - after key, token or secret, only a word that looks like a secret by
///   itself; after Bearer, also a long one; after a "/" standing alone
///   ("admin / hunter2"), one with a digit or a sign;
/// - a value given to a name of a secret, written in capitals or of parts
///   (`PGPASSWORD=…`, `DB_PASS=…`, `x-api-key: …`, `token=…`, `pw: …`);
///   a word that names a secret itself is never taken for the value
///   ("ssh key passphrase: …");
/// - in a web address, a user's password, and the value of a query's
///   parameter that names a secret (key, token, secret, pass, pwd, sig,
///   auth, code) or looks like one by its shape; `?q=invoice+export` and
///   `?page=2` stay; a webhook's address whole;
/// - a word with a known key's beginning (`sk-`, `ghp_`, `xoxb-`, `AKIA`,
///   `eyJ`, …), also inside it;
/// - a long run of letters and digits, or of letters in mixed case.
pub fn redact(text: &str) -> String {
    // PEM wraps one credential across lines. A short final line and a truncated
    // file excerpt are still part of that credential.
    let mut out = String::new();
    let mut rest = text;
    for (start, marker) in text.match_indices("-----BEGIN ") {
        let header = &text[start + marker.len()..];
        let Some(label) = header
            .lines()
            .next()
            .and_then(|line| line.split_once("-----"))
            .map(|(label, _)| label)
        else {
            continue;
        };
        let consumed = text.len() - rest.len();
        if start < consumed || !(label == "PRIVATE KEY" || label.ends_with(" PRIVATE KEY")) {
            continue;
        }
        redact_words(&rest[..start - consumed], &mut out);
        out.push_str(LEFT_OUT);
        let end = format!("-----END {label}-----");
        let Some((_, tail)) = header.split_once(&end) else {
            return out;
        };
        rest = tail;
    }
    redact_words(rest, &mut out);
    out
}

fn redact_words(text: &str, out: &mut String) {
    // What the words before said follows.
    let mut after: Option<Want> = None;
    let mut rest = text;
    while !rest.is_empty() {
        let space = rest
            .find(|c: char| !c.is_whitespace())
            .unwrap_or(rest.len());
        // A line ends what a password word said, once it took a word, and
        // the search for its joiner.
        let ended = matches!(after, Some(Want::Rest(n)) if n < REST)
            || matches!(after, Some(Want::Seek(_)));
        if rest[..space].contains('\n') && ended {
            after = None;
        }
        out.push_str(&rest[..space]);
        rest = &rest[space..];
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        if end == 0 {
            break;
        }
        let word = &rest[..end];
        rest = &rest[end..];
        let edge = |c: char| "\"'`()[]{}<>,;.!?".contains(c);
        let bare = word.trim_matches(edge);
        // A web address: its query's values and a user's password go, the
        // rest stays to place the task; a webhook's goes whole.
        if bare.contains("://") && !shaped(bare) {
            let start = word.len() - word.trim_start_matches(edge).len();
            out.push_str(&word[..start]);
            out.push_str(&address(bare));
            out.push_str(&word[start + bare.len()..]);
            after = None;
            continue;
        }
        let lower = bare.to_lowercase();
        let (name, value, joined) = match bare.split_once(['=', ':']) {
            Some((n, v)) => (n, v, true),
            None => (bare, "", false),
        };
        // What the word says of the next. A label ("passphrase:", "key")
        // is never taken for the value: it says the next word is.
        let own = (value.is_empty()).then(|| wants(name, joined)).flatten();
        let plain = [PASSWORD, PASS, MAYBE, &["bearer", "/", "-u", "--user"]]
            .iter()
            .any(|l| l.contains(&lower.as_str()));
        let label = own.is_some() && (joined || plain);
        let connects = CONNECT.contains(&lower.as_str());
        // "pass to", "pin to": verbs too, so joined by the other words only.
        let joins = |of: Of| connects && !(of == Of::Pass && lower == "to");
        // A user's password given to `--user=`.
        let user = name == "--user" && value.contains(':');
        let secret = shaped(bare)
            || user
            || (!value.is_empty() && holds(name))
            || match after {
                _ if label => false,
                Some(Want::Seek(_)) => false,
                Some(Want::User) => bare.contains(':'),
                Some(Want::Rest(_)) => true,
                Some(Want::Next) => !connects,
                Some(Want::Long) => !connects && (looks(bare) || bare.chars().count() >= 16),
                Some(Want::Looks(of)) => !joins(of) && looks(bare),
                None => false,
            };
        out.push_str(if secret { LEFT_OUT } else { word });
        let ends = word
            .trim_end_matches(['"', '\'', '`', ')', ']'])
            .ends_with(['.', '!', '?']);
        // A key's or a token's word does not stop the search for the joiner
        // ("the passphrase for the gpg key is …"); a password's does.
        let passes = matches!(
            own,
            None | Some(Want::Looks(Of::Key) | Want::Next | Want::Long)
        );
        let colon = joined && value.is_empty();
        after = match after {
            Some(Want::Seek(_)) if passes && (connects || colon) => Some(Want::Rest(REST)),
            Some(Want::Seek(n)) if passes && n > 1 && !ends => Some(Want::Seek(n - 1)),
            Some(Want::Seek(_)) if passes => None,
            _ if label || (own.is_some() && !secret) => own,
            // "password is", "Passwort lautet": the rest of the sentence.
            Some(Want::Looks(of @ (Of::Password | Of::Pass))) if joins(of) => {
                Some(Want::Rest(REST))
            }
            // "the password for staging is …": the joiner a few words on.
            Some(Want::Looks(Of::Password)) if FOR.contains(&lower.as_str()) && !ends => {
                Some(Want::Seek(SEEK))
            }
            Some(Want::Rest(n)) if secret && n > 1 && !ends => Some(Want::Rest(n - 1)),
            Some(w @ (Want::Looks(Of::Key) | Want::Next | Want::Long)) if connects => Some(w),
            _ => None,
        };
    }
}

/// What the words before a word said of it ([`redact`]).
#[derive(Clone, Copy, PartialEq)]
enum Want {
    /// A word that looks like a secret by itself (a digit or a sign in
    /// it), after the word [`Of`] says; after a password word a joining
    /// word turns it into [`Want::Rest`].
    Looks(Of),
    /// After Bearer: also a long one.
    Long,
    /// After a name of a secret given its value (`API_TOKEN: …`): the next
    /// word, whatever it is.
    Next,
    /// After a password word and a joining word: every word to the end of
    /// the sentence or the line, this many at most.
    Rest(u8),
    /// After a password word and "for", "of" and the like: a joining word
    /// within this many words more, in the same sentence, turns it into
    /// [`Want::Rest`].
    Seek(u8),
    /// After `-u` or `--user`: a `user:password`.
    User,
}

/// The word a [`Want::Looks`] came after.
#[derive(Clone, Copy, PartialEq)]
enum Of {
    /// password, Passwort, passphrase, a password's name (`DB_PASS`).
    Password,
    /// pass, pw, pin, credentials: a password's words, and verbs or nouns
    /// of every task too ("pass to", "pin to"), so "to" does not join them.
    Pass,
    /// key, token, secret, a "/" alone: words of every task.
    Key,
}

/// How many words a password word and a joining word leave out at most.
const REST: u8 = 6;
/// How many words after "password for" a joining word is looked for: up
/// to five after the password word.
const SEEK: u8 = 4;
/// Words after a password word that say which one it is, before its
/// joiner: "the password for staging is …", "das Passwort für …".
const FOR: &[&str] = &[
    "for", "of", "on", "in", "at", "from", "für", "von", "vom", "zu", "zum", "bei", "auf",
];

/// Words that say a password follows them, and those that may say a key
/// or a token does.
const PASSWORD: &[&str] = &[
    "password",
    "passwords",
    "passwort",
    "passphrase",
    "passwd",
    "kennwort",
];
const PASS: &[&str] = &["pass", "pw", "pin", "credentials"];
const MAYBE: &[&str] = &[
    "secret", "secrets", "token", "tokens", "key", "keys", "apikey",
];
/// Words between the one that says a secret follows and the secret.
const CONNECT: &[&str] = &["is", "to", "ist", "lautet", "=", ":"];

/// What a word says of the word after it, `joined` where it ends in ":" or
/// "=" ("Passwort:", `API_TOKEN=`): a password word, a key's word, Bearer,
/// a "/" alone, or a name of a secret ([`named`]).
fn wants(name: &str, joined: bool) -> Option<Want> {
    let lower = name.to_lowercase();
    let password = PASSWORD.contains(&lower.as_str());
    let pass = PASS.contains(&lower.as_str());
    match named(name) {
        _ if (password || pass) && joined => Some(Want::Rest(REST)),
        _ if password => Some(Want::Looks(Of::Password)),
        _ if pass => Some(Want::Looks(Of::Pass)),
        _ if MAYBE.contains(&lower.as_str()) || name == "/" => Some(Want::Looks(Of::Key)),
        _ if !joined && (name == "-u" || name == "--user") => Some(Want::User),
        _ if lower == "bearer" => Some(Want::Long),
        Some(true) if joined => Some(Want::Rest(REST)),
        Some(true) => Some(Want::Looks(Of::Password)),
        Some(false) if joined => Some(Want::Next),
        Some(false) => Some(Want::Looks(Of::Key)),
        None => None,
    }
}

/// Whether a name given a value right after it (`token=…`, `PGPASSWORD=…`)
/// is one of a secret.
fn holds(name: &str) -> bool {
    let lower = name.to_lowercase();
    [PASSWORD, PASS, MAYBE]
        .iter()
        .any(|l| l.contains(&lower.as_str()))
        || named(name).is_some()
}

/// Whether a name is one of a secret, written as a name is: in capitals
/// with pass, pwd, secret, token or key anywhere in it (`PGPASSWORD`,
/// `SMTPPASS`), or of parts one of which is one (`db_pass`, `x-api-key`,
/// never `blue-monkey`); `true` where it is a password's (pass, pwd, pw,
/// pin).
fn named(name: &str) -> Option<bool> {
    let lower = name.to_lowercase();
    let parts: Vec<&str> = (lower.split(['_', '-', '.']))
        .filter(|p| !p.is_empty())
        .collect();
    let caps =
        name.chars().any(|c| c.is_ascii_uppercase()) && !name.chars().any(char::is_lowercase);
    if parts.len() < 2 && !caps {
        return None;
    }
    let has = |stems: &[&str]| {
        (parts.iter()).any(|p| {
            (stems.iter()).any(|s| match caps {
                true => p.contains(s),
                false => p.starts_with(s) || (*s == "key" && p.ends_with("apikey")),
            })
        })
    };
    if has(&["pass", "pwd"]) || parts.iter().any(|p| matches!(*p, "pw" | "pin")) {
        Some(true)
    } else if has(&["secret", "token", "key"]) || parts.contains(&"auth") {
        Some(false)
    } else {
        None
    }
}

/// A web address as a model is sent it: a user's password and the values
/// of its query that name or look like a secret left out, the rest as it
/// is.
fn address(word: &str) -> String {
    let Some(at) = word.find("://") else {
        return word.to_owned();
    };
    let (scheme, rest) = word.split_at(at + 3);
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (host, tail) = rest.split_at(end);
    let mut out = scheme.to_owned();
    match host.rfind('@') {
        Some(i) if host[..i].contains(':') => {
            out.push_str(LEFT_OUT);
            out.push_str(&host[i..]);
        }
        _ => out.push_str(host),
    }
    let (path, query) = match tail.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (tail, None),
    };
    out.push_str(path);
    if let Some(query) = query {
        let (query, fragment) = query.split_at(query.find('#').unwrap_or(query.len()));
        // Only what names a secret, or looks like one by its shape: a
        // search's words and a page's number place the task.
        const NAMES: &[&str] = &[
            "key", "token", "secret", "pass", "pwd", "sig", "auth", "code",
        ];
        let values: Vec<String> = (query.split('&'))
            .map(|pair| match pair.split_once('=') {
                Some((name, value))
                    if !value.is_empty()
                        && (NAMES.iter().any(|n| name.to_lowercase().contains(n))
                            || shaped(value)) =>
                {
                    format!("{name}={LEFT_OUT}")
                }
                _ => pair.to_owned(),
            })
            .collect();
        out.push('?');
        out.push_str(&values.join("&"));
        out.push_str(fragment);
    }
    out
}

/// Whether a word looks like a secret by itself, beside a word that says
/// one may follow: a digit or a sign in it (an apostrophe is none:
/// "handler's", nor a label's ":"), or the shape of one.
fn looks(word: &str) -> bool {
    let word = word.trim_end_matches([':', '=']);
    word.chars()
        .any(|c| !c.is_alphabetic() && !matches!(c, '\'' | '\u{2019}'))
        || shaped(word)
}

/// Whether a word looks like a secret by its shape alone ([`redact`]).
fn shaped(word: &str) -> bool {
    // A key's beginning, at the word's start.
    const START: &[&str] = &[
        "sk-", "sk_", "pk_live_", "rk_live_", "whsec_", "npm_", "pypi-", "hf_", "dop_v1_",
    ];
    // One that is a key's wherever it stands in a word, as written.
    const INSIDE: &[&str] = &[
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xapp-",
        "shpat_",
        "AKIA",
        "ASIA",
        "AIza",
        "eyJ",
    ];
    const HOOKS: &[&str] = &[
        "hooks.slack.com/",
        "discord.com/api/webhooks/",
        "discordapp.com/api/webhooks/",
        "webhook.office.com/",
        "outlook.office.com/webhook",
    ];
    let lower = word.to_lowercase();
    if HOOKS.iter().any(|h| lower.contains(h)) || lower.contains("-----begin") {
        return true;
    }
    let long = |from: usize| word.len() - from >= 8;
    let started = START.iter().any(|k| lower.starts_with(k) && long(k.len()));
    let inside = INSIDE
        .iter()
        .any(|k| word.match_indices(k).any(|(at, _)| long(at + k.len())));
    let count = word.chars().count();
    let digits = word.chars().any(|c| c.is_ascii_digit());
    let letters = word.chars().any(|c| c.is_ascii_alphabetic());
    let mixed = word.chars().any(|c| c.is_ascii_uppercase())
        && word.chars().any(|c| c.is_ascii_lowercase());
    let plain = word
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "_-+=".contains(c));
    let base64 = word
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c));
    started
        || inside
        || (plain && digits && letters && count >= 24)
        || (plain && mixed && count >= 32)
        || (base64 && digits && mixed && count >= 40)
}
