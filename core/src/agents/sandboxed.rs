//! An agent's start inside a sandbox (`design/agent-setup/NOTES.md` §7).
//!
//! A sandbox's home is made when it starts and thrown away with it
//! (`sandbox/container.rs`), so an agent there starts as on a machine it has
//! never seen: its first-run screens, the question whether its folder is
//! trusted, its warning before it works without asking, and an update of
//! itself into the sandbox's memory. Align52 made the sandbox and put its one
//! folder there, so before an agent starts in one it writes into that home
//! what answers them. Only there: never on this computer and never on a WSL
//! or SSH environment, whose home is a person's own.
//!
//! | Agent | In the home | In the run's environment |
//! | --- | --- | --- |
//! | Claude Code | `.claude.json`: `hasCompletedOnboarding`, and `hasTrustDialogAccepted` for the run's folder. `.claude/settings.json`: `skipDangerousModePermissionPrompt` | `DISABLE_AUTOUPDATER=1`, and as root `IS_SANDBOX=1`, without which it refuses to work without asking |
//! | Codex | `.codex/config.toml`: `check_for_update_on_startup = false`, and `trust_level = "trusted"` for the run's folder | |
//!
//! Nothing for the other agents: what they ask in a fresh home was not
//! measured (`design/agent-setup/proofs/sandbox-agents/RESULT.md`).
//!
//! A file that is there is added to and never replaced: a person's setup may
//! have been copied into the home, and what it says stays as it says it. One
//! that is not what the agent would read is left alone, and so is one that
//! cannot be written: the agent starts, and asks.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

/// The home every sandbox is given (`HOME` in `sandbox/container.rs`).
const HOME: &str = "/var/tmp/align52-home";

/// The throwaway home of the sandbox this process runs in.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Home {
    folder: PathBuf,
    /// The sandbox runs as root, as one does whose image has no ordinary user.
    root: bool,
}

impl Home {
    /// The home of the sandbox this process runs in; none anywhere else.
    pub(crate) fn here() -> Option<Self> {
        let sandbox = std::env::var("ALIGN52_SANDBOX").ok();
        let home = std::env::var_os("HOME");
        Self::of(sandbox.as_deref(), home.as_deref(), user()?)
    }

    /// [`Home::here`] from what the process was given. Both must say it: the
    /// variable a sandbox's start sets, and the home that start made, which
    /// is no person's. So a machine that only calls itself a sandbox has
    /// nothing written into the home of whoever works on it.
    fn of(sandbox: Option<&str>, home: Option<&OsStr>, user: u32) -> Option<Self> {
        (sandbox == Some("1") && home == Some(OsStr::new(HOME))).then(|| Self {
            folder: HOME.into(),
            root: user == 0,
        })
    }

    /// Variables a run of `agent` is given in the sandbox.
    pub(crate) fn environment(&self, agent: &str) -> Vec<(&'static str, String)> {
        let mut env = Vec::new();
        if agent == "claude" {
            // Next to itself it cannot write, so it would download itself
            // into the sandbox's memory, in every sandbox again.
            env.push(("DISABLE_AUTOUPDATER", "1".to_owned()));
            if self.root {
                env.push(("IS_SANDBOX", "1".to_owned()));
            }
        }
        env
    }

    /// Writes what a run of `agent` in `folder` reads at its start. Nothing
    /// here fails the run.
    pub(crate) fn prepare(&self, agent: &str, folder: &Path) {
        self.prepare_with(agent, folder, kept(agent));
    }

    /// [`Home::prepare`] with the agent's kept place, if the sandbox gives it one
    /// (`sandbox/signin.rs`). That place holds what the agent wrote itself, its
    /// sign-in among it, so no file there is ever opened: what answers its
    /// questions is put there only where nothing is yet, as a new file. Its
    /// first-run screens are left to it, sign-in included; once answered, they
    /// are kept with the rest.
    fn prepare_with(&self, agent: &str, folder: &Path, kept: Option<PathBuf>) {
        let folder = folder.to_string_lossy();
        if let Some(kept) = kept {
            match agent {
                "claude" => {
                    create(&kept.join(".claude.json"), kept_claude_state(&folder));
                    create(&kept.join("settings.json"), claude_settings(None));
                }
                "codex" => create(&kept.join("config.toml"), codex_config(None, &folder)),
                _ => {}
            }
            return;
        }
        let file = |name: &str| self.folder.join(name);
        match agent {
            "claude" => {
                merge(&file(".claude.json"), |text| claude_state(text, &folder));
                merge(&file(".claude/settings.json"), claude_settings);
            }
            "codex" => merge(&file(".codex/config.toml"), |text| {
                codex_config(text, &folder)
            }),
            _ => {}
        }
    }
}

/// This process's user, which is its agents' too.
#[cfg(unix)]
#[allow(unsafe_code)]
fn user() -> Option<u32> {
    // SAFETY: geteuid takes no arguments and returns this process's user.
    Some(unsafe { libc::geteuid() })
}

/// None on Windows, where no sandbox runs.
#[cfg(not(unix))]
fn user() -> Option<u32> {
    None
}

/// The kept place of `agent` in this sandbox: its variable as Align52 set it,
/// naming the place's own folder.
fn kept(agent: &str) -> Option<PathBuf> {
    let agent = crate::sandbox::signin::Agent::of_id(agent)?;
    (std::env::var(agent.variable()).as_deref() == Ok(agent.folder()))
        .then(|| agent.folder().into())
}

/// Writes `text` as `file` when no file of that name is there; one that is
/// there is not opened.
fn create(file: &Path, text: Option<String>) {
    let Some(text) = text else { return };
    let made = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file);
    if let Ok(mut made) = made {
        let _ = std::io::Write::write_all(&mut made, text.as_bytes());
    }
}

/// Claude Code's `.claude.json` in its kept place, before it wrote one: the
/// run's folder trusted, and nothing else, so its own first-run screens and
/// sign-in come next.
fn kept_claude_state(folder: &str) -> Option<String> {
    let mut state = Map::new();
    add(
        child(child(&mut state, "projects")?, folder)?,
        "hasTrustDialogAccepted",
    );
    Some(written(state))
}

/// Puts what `with` makes of `file`'s text, none when it is not there, in
/// its place, whole or not at all; `with` says none to leave it as it is.
fn merge(file: &Path, with: impl FnOnce(Option<&str>) -> Option<String>) {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => Some(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return,
    };
    let Some(new) = with(text.as_deref()) else {
        return;
    };
    let folder = file.parent().unwrap_or(file);
    // A file that is there keeps who may read it: a person's `.claude.json`
    // can hold a key.
    let kept = std::fs::metadata(file).map(|m| m.permissions());
    let written =
        std::fs::create_dir_all(folder).and_then(|()| super::checks::whole(file, new.as_bytes()));
    if let (Ok(()), Ok(kept)) = (written, kept) {
        let _ = std::fs::set_permissions(file, kept);
    }
}

/// Claude Code's `~/.claude.json` with its first-run screens done and
/// `folder` trusted; none when it says both already, or is not its file.
fn claude_state(text: Option<&str>, folder: &str) -> Option<String> {
    let mut state = object(text)?;
    let mut added = add(&mut state, "hasCompletedOnboarding");
    let project = child(child(&mut state, "projects")?, folder)?;
    added |= add(project, "hasTrustDialogAccepted");
    added.then(|| written(state))
}

/// Claude Code's `~/.claude/settings.json` with its warning before it works
/// without asking accepted, as [`claude_state`].
fn claude_settings(text: Option<&str>) -> Option<String> {
    let mut settings = object(text)?;
    add(&mut settings, "skipDangerousModePermissionPrompt").then(|| written(settings))
}

/// A JSON file's object: an empty one for no file, none for anything else.
fn object(text: Option<&str>) -> Option<Map<String, Value>> {
    let Some(text) = text else {
        return Some(Map::new());
    };
    match serde_json::from_str(text).ok()? {
        Value::Object(object) => Some(object),
        _ => None,
    }
}

/// The object under `key`, an empty one put there when nothing is; none
/// when something else is there.
fn child<'a>(of: &'a mut Map<String, Value>, key: &str) -> Option<&'a mut Map<String, Value>> {
    of.entry(key)
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
}

/// Says `key` is true where `of` does not say it; whether it did.
fn add(of: &mut Map<String, Value>, key: &str) -> bool {
    if of.contains_key(key) {
        return false;
    }
    of.insert(key.to_owned(), Value::Bool(true));
    true
}

fn written(object: Map<String, Value>) -> String {
    let mut text = serde_json::to_string_pretty(&Value::Object(object)).unwrap_or_default();
    text.push('\n');
    text
}

const UPDATES: &str = "check_for_update_on_startup";
const TRUST: &str = "trust_level";

/// Codex's `~/.codex/config.toml` with its check for an update off and
/// `folder` trusted; none when nothing is to add, or it is not read with
/// certainty ([`Config::read`]). A line is added only where the file stays
/// TOML and no line of the person's changes its meaning: the root table's
/// key first of all, the folder's table at the end, or its key under the
/// table's own heading.
fn codex_config(text: Option<&str>, folder: &str) -> Option<String> {
    let old = text.unwrap_or_default();
    let said = Config::read(old, folder)?;
    let end = if old.contains("\r\n") { "\r\n" } else { "\n" };
    let mut new = String::new();
    if !said.updates {
        new.push_str(&format!("{UPDATES} = false{end}"));
    }
    let trusted = format!("{TRUST} = \"trusted\"{end}");
    match said.trust {
        Trust::Leave => new.push_str(old),
        Trust::Under(heading) => {
            for (n, line) in old.split_inclusive('\n').enumerate() {
                new.push_str(line);
                if n == heading {
                    if !line.ends_with('\n') {
                        new.push_str(end);
                    }
                    new.push_str(&trusted);
                }
            }
        }
        Trust::Absent => {
            new.push_str(old);
            if !(old.is_empty() || old.ends_with('\n')) {
                new.push_str(end);
            }
            let table = super::codex::toml(folder);
            new.push_str(&format!("{end}[projects.{table}]{end}{trusted}"));
        }
    }
    (new != old).then_some(new)
}

/// What a `config.toml` says of the two settings.
struct Config {
    /// Its root table says whether Codex checks for an update.
    updates: bool,
    trust: Trust,
}

/// What a `config.toml` says of the folder's trust.
enum Trust {
    /// Nothing: the folder's table can be added at the end.
    Absent,
    /// Its table is there without the key, its heading on this line.
    Under(usize),
    /// It is said, or `projects` is written so that no line can be added.
    Leave,
}

/// Where a line of a `config.toml` is.
#[derive(Clone, Copy)]
enum Table {
    Root,
    Projects,
    Folder,
    Other,
}

impl Config {
    /// Reads `text` line by line, with as much of TOML as that takes: keys,
    /// headings, comments, strings on one line and values in brackets over
    /// several. None for anything else, a string over several lines among
    /// it: a file that is not understood is not written to.
    fn read(text: &str, folder: &str) -> Option<Self> {
        if text.contains("\"\"\"") || text.contains("'''") || text.starts_with('\u{feff}') {
            return None;
        }
        let (mut updates, mut trust) = (false, Trust::Absent);
        let (mut table, mut depth) = (Table::Root, 0);
        for (n, line) in text.lines().enumerate() {
            let line = line.trim();
            if depth > 0 {
                depth = value(line, depth)?;
                continue;
            }
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some(heading) = line.strip_prefix('[') else {
                let (path, rest) = key(line)?;
                depth = value(rest.strip_prefix('=')?, 0)?;
                match (table, path[0].as_str()) {
                    (Table::Root, UPDATES) => updates = true,
                    // `projects` as one value, or with dotted keys: a table
                    // of the folder's own after it would say it twice.
                    (Table::Root, "projects") => trust = Trust::Leave,
                    (Table::Projects, name) if name == folder => trust = Trust::Leave,
                    (Table::Folder, TRUST) => trust = Trust::Leave,
                    _ => {}
                }
                continue;
            };
            let (list, heading) = match heading.strip_prefix('[') {
                Some(heading) => (true, heading),
                None => (false, heading),
            };
            let (path, rest) = key(heading)?;
            let rest = rest
                .strip_prefix(if list { "]]" } else { "]" })?
                .trim_start();
            if !(rest.is_empty() || rest.starts_with('#')) {
                return None;
            }
            let path: Vec<&str> = path.iter().map(String::as_str).collect();
            table = match path.as_slice() {
                // A list where Codex reads a table.
                ["projects", ..] if list => {
                    trust = Trust::Leave;
                    Table::Other
                }
                ["projects"] => Table::Projects,
                ["projects", name] if *name == folder => {
                    trust = match trust {
                        Trust::Absent => Trust::Under(n),
                        _ => Trust::Leave,
                    };
                    Table::Folder
                }
                _ => Table::Other,
            };
        }
        (depth == 0).then_some(Self { updates, trust })
    }
}

/// The key `text` starts with, part by part where it is dotted, and what
/// follows it. None where it is none, or one of its parts has an escape
/// beyond a quote's and a backslash's.
fn key(text: &str) -> Option<(Vec<String>, &str)> {
    let mut parts = Vec::new();
    let mut rest = text.trim_start();
    loop {
        let (part, after) = match rest.chars().next()? {
            '\'' => {
                let (part, after) = rest[1..].split_once('\'')?;
                (part.to_owned(), after)
            }
            '"' => {
                let mut part = String::new();
                let mut chars = rest[1..].char_indices();
                let after = loop {
                    match chars.next()? {
                        (at, '"') => break &rest[at + 2..],
                        (_, '\\') => match chars.next()?.1 {
                            c @ ('"' | '\\') => part.push(c),
                            _ => return None,
                        },
                        (_, c) => part.push(c),
                    }
                };
                (part, after)
            }
            _ => {
                let bare = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
                let end = rest.find(|c| !bare(c)).unwrap_or(rest.len());
                if end == 0 {
                    return None;
                }
                (rest[..end].to_owned(), &rest[end..])
            }
        };
        parts.push(part);
        rest = after.trim_start();
        match rest.strip_prefix('.') {
            Some(more) => rest = more.trim_start(),
            None => return Some((parts, rest)),
        }
    }
}

/// How many brackets a value leaves open after `line`, with `depth` open
/// before it. None where a string does not end on the line, or a bracket
/// closes none.
fn value(line: &str, mut depth: usize) -> Option<usize> {
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '#' => break,
            '"' => loop {
                match chars.next()? {
                    '\\' => {
                        chars.next()?;
                    }
                    '"' => break,
                    _ => {}
                }
            },
            '\'' => {
                chars.find(|c| *c == '\'')?;
            }
            '[' | '{' => depth += 1,
            ']' | '}' => depth = depth.checked_sub(1)?,
            _ => {}
        }
    }
    Some(depth)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const WORK: &str = "/work";

    fn home(folder: &Path, root: bool) -> Home {
        Home {
            folder: folder.into(),
            root,
        }
    }

    fn read(file: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    #[test]
    fn only_a_sandbox_with_the_home_its_start_made_is_one() {
        let throwaway = Some(OsStr::new(HOME));
        let sandbox = Home::of(Some("1"), throwaway, 1000).unwrap();
        assert_eq!(sandbox, home(Path::new(HOME), false));
        assert!(Home::of(Some("1"), throwaway, 0).unwrap().root);
        // This computer, and a WSL or SSH environment: no variable.
        assert_eq!(Home::of(None, Some(OsStr::new("/home/ada")), 1000), None);
        assert_eq!(Home::of(None, throwaway, 0), None);
        assert_eq!(Home::of(Some("0"), throwaway, 0), None);
        assert_eq!(Home::of(Some(""), throwaway, 0), None);
        // A machine that calls itself a sandbox keeps its person's home.
        assert_eq!(
            Home::of(Some("1"), Some(OsStr::new("/home/ada")), 1000),
            None
        );
        assert_eq!(Home::of(Some("1"), Some(OsStr::new("/root")), 0), None);
        assert_eq!(Home::of(Some("1"), None, 0), None);
    }

    #[test]
    fn claude_code_is_told_it_is_in_a_sandbox_only_as_root() {
        let folder = Path::new(HOME);
        assert_eq!(
            home(folder, true).environment("claude"),
            [
                ("DISABLE_AUTOUPDATER", "1".to_owned()),
                ("IS_SANDBOX", "1".to_owned())
            ]
        );
        assert_eq!(
            home(folder, false).environment("claude"),
            [("DISABLE_AUTOUPDATER", "1".to_owned())]
        );
        // Codex is set up in its file, and the others were not measured.
        for agent in ["codex", "opencode", "pi", "agy", "fixture"] {
            assert!(home(folder, true).environment(agent).is_empty(), "{agent}");
        }
    }

    #[test]
    fn a_fresh_home_gets_what_each_measured_agent_reads_at_its_start() {
        let dir = tempfile::tempdir().unwrap();
        let sandbox = home(dir.path(), false);
        sandbox.prepare("claude", Path::new(WORK));
        assert_eq!(
            read(&dir.path().join(".claude.json")),
            json!({
                "hasCompletedOnboarding": true,
                "projects": { "/work": { "hasTrustDialogAccepted": true } },
            })
        );
        assert_eq!(
            read(&dir.path().join(".claude/settings.json")),
            json!({ "skipDangerousModePermissionPrompt": true })
        );
        assert!(!dir.path().join(".codex").exists());
        sandbox.prepare("codex", Path::new(WORK));
        assert_eq!(
            std::fs::read_to_string(dir.path().join(".codex/config.toml")).unwrap(),
            "check_for_update_on_startup = false\n\n[projects.\"/work\"]\ntrust_level = \"trusted\"\n"
        );
        // A second start finds it all said and writes nothing.
        assert_eq!(claude_state(Some(&written_state(dir.path())), WORK), None);
        let config = std::fs::read_to_string(dir.path().join(".codex/config.toml")).unwrap();
        assert_eq!(codex_config(Some(&config), WORK), None);
    }

    /// With a kept place, the answers go there and only as new files: a file
    /// the agent wrote there is never replaced, nor read, and the throwaway
    /// home gets nothing the agent would not read.
    #[test]
    fn a_kept_place_gets_the_answers_only_where_nothing_is_yet() {
        let home_dir = tempfile::tempdir().unwrap();
        let kept = tempfile::tempdir().unwrap();
        let sandbox = home(home_dir.path(), false);
        sandbox.prepare_with("claude", Path::new(WORK), Some(kept.path().into()));
        assert_eq!(
            read(&kept.path().join(".claude.json")),
            json!({ "projects": { "/work": { "hasTrustDialogAccepted": true } } })
        );
        assert_eq!(
            read(&kept.path().join("settings.json")),
            json!({ "skipDangerousModePermissionPrompt": true })
        );
        assert!(!home_dir.path().join(".claude.json").exists());
        sandbox.prepare_with("codex", Path::new(WORK), Some(kept.path().into()));
        assert!(
            std::fs::read_to_string(kept.path().join("config.toml"))
                .unwrap()
                .contains("trust_level = \"trusted\"")
        );
        // What the agent wrote stays as it wrote it, byte for byte, whatever it holds.
        let theirs = b"{ made-up, not even JSON";
        for name in [".claude.json", "settings.json", "config.toml"] {
            std::fs::write(kept.path().join(name), theirs).unwrap();
        }
        sandbox.prepare_with("claude", Path::new(WORK), Some(kept.path().into()));
        sandbox.prepare_with("codex", Path::new(WORK), Some(kept.path().into()));
        for name in [".claude.json", "settings.json", "config.toml"] {
            assert_eq!(
                std::fs::read(kept.path().join(name)).unwrap(),
                theirs,
                "{name}"
            );
        }
        assert!(!home_dir.path().join(".codex").exists());
    }

    fn written_state(home: &Path) -> String {
        std::fs::read_to_string(home.join(".claude.json")).unwrap()
    }

    #[test]
    fn agents_that_were_not_measured_get_nothing() {
        let dir = tempfile::tempdir().unwrap();
        for agent in ["opencode", "pi", "agy", "fixture"] {
            home(dir.path(), true).prepare(agent, Path::new(WORK));
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn what_a_file_says_already_stays_as_it_says_it() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join(".claude.json");
        let settings = dir.path().join(".claude/settings.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(
            &state,
            r#"{"theme":"dark","mcpServers":{"notes":{"command":"notes"}},
                "projects":{"/work":{"allowedTools":["Read"]},"/other":{"hasTrustDialogAccepted":false}}}"#,
        )
        .unwrap();
        std::fs::write(&settings, r#"{"model":"made-up","hooks":{}}"#).unwrap();
        home(dir.path(), false).prepare("claude", Path::new(WORK));
        assert_eq!(
            read(&state),
            json!({
                "theme": "dark",
                "mcpServers": { "notes": { "command": "notes" } },
                "hasCompletedOnboarding": true,
                "projects": {
                    "/work": { "allowedTools": ["Read"], "hasTrustDialogAccepted": true },
                    "/other": { "hasTrustDialogAccepted": false },
                },
            })
        );
        assert_eq!(
            read(&settings),
            json!({ "model": "made-up", "hooks": {}, "skipDangerousModePermissionPrompt": true })
        );

        // An answer that is there is the file's, whatever it is: nothing is
        // written, not even the file again.
        let theirs = r#"{"hasCompletedOnboarding":false,"projects":{"/work":{"hasTrustDialogAccepted":false}}}"#;
        assert_eq!(claude_state(Some(theirs), WORK), None);
        assert_eq!(
            claude_settings(Some(r#"{"skipDangerousModePermissionPrompt":false}"#)),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_is_there_keeps_who_may_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join(".claude.json");
        std::fs::write(&state, r#"{"theme":"dark"}"#).unwrap();
        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o600)).unwrap();
        home(dir.path(), false).prepare("claude", Path::new(WORK));
        assert_eq!(read(&state)["hasCompletedOnboarding"], json!(true));
        let mode = std::fs::metadata(&state).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_codex_file_keeps_every_line_and_gains_only_what_it_lacks() {
        let theirs = "# Mine\nmodel = \"made-up\" # [not a heading]\n\n[mcp_servers.notes]\nargs = [\n  \"[projects]\",\n  ['a'],\n]\n\n[projects.\"/work\"] # here\nsandbox = \"x\"\n\n[projects.'/other']\ntrust_level = \"untrusted\"\n";
        let merged = codex_config(Some(theirs), WORK).unwrap();
        assert_eq!(
            merged,
            "check_for_update_on_startup = false\n# Mine\nmodel = \"made-up\" # [not a heading]\n\n[mcp_servers.notes]\nargs = [\n  \"[projects]\",\n  ['a'],\n]\n\n[projects.\"/work\"] # here\ntrust_level = \"trusted\"\nsandbox = \"x\"\n\n[projects.'/other']\ntrust_level = \"untrusted\"\n"
        );
        assert_eq!(codex_config(Some(&merged), WORK), None);

        // No table of the folder's: it goes at the end, after a last line
        // with no end, in the file's own line endings.
        assert_eq!(
            codex_config(
                Some("check_for_update_on_startup = true\r\n[tui]\r\ntheme = 'x'"),
                WORK
            )
            .unwrap(),
            "check_for_update_on_startup = true\r\n[tui]\r\ntheme = 'x'\r\n\r\n[projects.\"/work\"]\r\ntrust_level = \"trusted\"\r\n"
        );
        // Its answers are its own, in whichever quotes.
        for said in [
            "check_for_update_on_startup = true\n[projects.'/work']\ntrust_level = \"untrusted\"\n",
            "\"check_for_update_on_startup\" = true\n[ projects . \"/work\" ]\ntrust_level = 'untrusted'\n",
        ] {
            assert_eq!(codex_config(Some(said), WORK), None, "{said}");
        }
        // A table below the folder's is not the folder's.
        let below =
            "check_for_update_on_startup = false\n[projects.\"/work\".more]\ntrust_level = 1\n";
        assert_eq!(
            codex_config(Some(below), WORK).unwrap(),
            format!("{below}\n[projects.\"/work\"]\ntrust_level = \"trusted\"\n")
        );
    }

    #[test]
    fn projects_written_another_way_get_no_second_table() {
        // Each of these says `projects` so that a table of the folder's own
        // would say it twice, which Codex refuses to start with.
        for theirs in [
            "projects = { \"/work\" = { trust_level = \"untrusted\" } }\n",
            "projects.\"/work\".trust_level = \"untrusted\"\n",
            "[projects]\n\"/work\" = { trust_level = \"untrusted\" }\n",
            "[projects]\n'/work'.trust_level = \"untrusted\"\n",
            "[[projects]]\nname = \"x\"\n",
            "[projects.\"/work\"]\n[projects.\"/work\"]\n",
        ] {
            let merged = codex_config(Some(theirs), WORK).unwrap();
            assert_eq!(
                merged,
                format!("check_for_update_on_startup = false\n{theirs}")
            );
        }
    }

    #[test]
    fn a_file_that_is_not_what_the_agent_reads_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let sandbox = home(dir.path(), true);
        let state = dir.path().join(".claude.json");
        let settings = dir.path().join(".claude/settings.json");
        let config = dir.path().join(".codex/config.toml");
        for file in [&settings, &config] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        }
        let unread = |file: &Path, text: &[u8], agent: &str| {
            std::fs::write(file, text).unwrap();
            sandbox.prepare(agent, Path::new(WORK));
            assert_eq!(std::fs::read(file).unwrap(), text, "{}", file.display());
        };
        for text in [
            &b"{ \"theme\": "[..],
            b"",
            b"[]",
            b"\xff\xfe",
            b"{\"projects\":\"none\"}",
            b"{\"projects\":{\"/work\":true}}",
        ] {
            unread(&state, text, "claude");
        }
        // With a comment it is not JSON.
        unread(
            &settings,
            b"{\n  // mine\n  \"model\": \"made-up\"\n}\n",
            "claude",
        );
        for text in [
            &b"instructions = \"\"\"\nBe kind.\n\"\"\"\n"[..],
            b"notes = '''\n[projects.\"/work\"]\n'''\n",
            b"[projects.\"/work\"\n",
            b"[projects.\"\\u002Fwork\"]\n",
            b"model = \"made-up\n",
            b"args = [\n  \"a\",\n",
            b"args = ]\n",
            b"model\n",
            b"= 1\n",
            b"[tui] theme = 1\n",
            b"\xff\xfe",
        ] {
            unread(&config, text, "codex");
        }
        // One file left alone does not keep the other from being written.
        std::fs::write(&state, b"not json").unwrap();
        std::fs::remove_file(&settings).unwrap();
        sandbox.prepare("claude", Path::new(WORK));
        assert_eq!(std::fs::read(&state).unwrap(), b"not json");
        assert_eq!(
            read(&settings),
            json!({ "skipDangerousModePermissionPrompt": true })
        );
        // A folder where the file belongs is not read, and not replaced.
        let elsewhere = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(elsewhere.path().join(".claude.json")).unwrap();
        home(elsewhere.path(), true).prepare("claude", Path::new(WORK));
        assert!(elsewhere.path().join(".claude.json").is_dir());
    }
}
