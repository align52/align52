//! Remembering live terminals continuously on disk and reopening them on the
//! next boot after any stop (retirement, SIGTERM, crash, SIGKILL, or reboot).
//!
//! `<data>/relaunch.json` is kept current while the core runs and cleared once
//! no terminal should come back. At boot, [`begin`] marks the manifest on disk
//! as attempted before any terminal is reopened, and the boot clears the file
//! once relaunching finishes, so a core that dies while relaunching never
//! replays the same list endlessly.

use std::path::Path;

use align52_proto::{ProjectId, SessionId, TerminalId, Time};
use serde::{Deserialize, Serialize};

const FILE: &str = "relaunch.json";

/// What the core remembers for the next boot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Manifest {
    pub boot: u64,
    pub at: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempted: Option<u64>,
    pub terminals: Vec<Remembered>,
}

/// One live terminal to reopen on the next boot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Remembered {
    pub id: TerminalId,
    pub project_id: Option<ProjectId>,
    pub folder: String,
    pub shell: String,
    pub title: String,
    pub cols: u16,
    pub rows: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<RememberedSession>,
}

/// The live agent session running in a remembered terminal, when its agent
/// supports resume and has reported a handle.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RememberedSession {
    pub id: SessionId,
    pub agent: String,
    pub resume: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// An awaited `session.adopt` in a shell terminal that continues an ended
/// session (after a restart or `session.resume`) instead of minting a new one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingResume {
    pub session: SessionId,
    pub agent: String,
}

/// Writes `manifest` atomically to `<data>/relaunch.json`, or removes any
/// existing manifest when there is nothing to relaunch.
pub(crate) fn save(data: &Path, manifest: &Manifest) {
    if manifest.terminals.is_empty() {
        clear(data);
        return;
    }
    let _ = write_manifest(data, manifest);
}

fn write_manifest(data: &Path, manifest: &Manifest) -> bool {
    let Ok(bytes) = serde_json::to_vec(manifest) else {
        return false;
    };
    let path = data.join(FILE);
    let tmp = data.join(format!("{FILE}.tmp.{}", std::process::id()));
    if std::fs::write(&tmp, bytes).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

/// Removes any relaunch manifest on disk.
pub(crate) fn clear(data: &Path) {
    let _ = std::fs::remove_file(data.join(FILE));
}

/// Reads `<data>/relaunch.json` for `boot` and marks the attempt on disk
/// before returning its remembered terminals. Rejects and removes any
/// manifest that is corrupt, empty, already attempted, or from an older boot.
pub(crate) fn begin(data: &Path, boot: u64) -> Vec<Remembered> {
    let path = data.join(FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    let Ok(mut manifest) = serde_json::from_slice::<Manifest>(&bytes) else {
        clear(data);
        return Vec::new();
    };
    if manifest.attempted.is_some()
        || manifest.boot.checked_add(1) != Some(boot)
        || manifest.terminals.is_empty()
    {
        clear(data);
        return Vec::new();
    }
    manifest.attempted = Some(boot);
    if !write_manifest(data, &manifest) {
        clear(data);
        return Vec::new();
    }
    manifest.terminals
}

/// Whether `handle` is safe to remember and pass to an agent's resume flag.
pub(crate) fn valid_handle(handle: &str) -> bool {
    !handle.is_empty() && !handle.chars().any(char::is_control)
}

/// Whether `model` is safe to pass to `--model`.
pub(crate) fn valid_model(model: &str) -> bool {
    !model.is_empty() && !model.starts_with('-') && !model.chars().any(char::is_control)
}

/// Formats `argv` as one line safe to type into `shell`. Returns `None` if
/// `argv` is empty or any word contains a control character.
pub(crate) fn shell_command(argv: &[String], shell: &str) -> Option<String> {
    if argv.is_empty() || argv.iter().any(|w| w.chars().any(char::is_control)) {
        return None;
    }
    let base = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    let lower = base.to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    let kind = match stem {
        "fish" => Syntax::Fish,
        "cmd" => Syntax::Cmd,
        "powershell" | "pwsh" => Syntax::PowerShell,
        "" if cfg!(windows) => Syntax::Cmd,
        _ => Syntax::Posix,
    };
    let words: Vec<String> = argv.iter().map(|w| quote(w, kind)).collect();
    Some(words.join(" "))
}

#[derive(Clone, Copy)]
enum Syntax {
    Posix,
    Fish,
    Cmd,
    PowerShell,
}

fn quote(word: &str, syntax: Syntax) -> String {
    let safe = !word.is_empty()
        && word.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'-' | b'_' | b'.' | b'/' | b':' | b'@' | b'+' | b'=')
        });
    if safe {
        return word.to_owned();
    }
    match syntax {
        Syntax::Cmd => format!("\"{}\"", word.replace('"', "\\\"")),
        Syntax::PowerShell => format!("'{}'", word.replace('\'', "''")),
        Syntax::Fish => {
            let escaped = word.replace('\\', "\\\\").replace('\'', "\\'");
            format!("'{escaped}'")
        }
        Syntax::Posix => format!("'{}'", word.replace('\'', "'\\''")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_command_leaves_safe_args_bare_and_quotes_special_ones() {
        let argv = vec!["claude".into(), "--resume".into(), "4f1c2e9a-1234".into()];
        assert_eq!(
            shell_command(&argv, "/bin/zsh").as_deref(),
            Some("claude --resume 4f1c2e9a-1234")
        );
        let tricky = vec!["agy".into(), "--conversation".into(), "a b'c$d".into()];
        assert_eq!(
            shell_command(&tricky, "/bin/zsh").as_deref(),
            Some("agy --conversation 'a b'\\''c$d'")
        );
        assert_eq!(
            shell_command(&tricky, "/opt/homebrew/bin/fish").as_deref(),
            Some("agy --conversation 'a b\\'c$d'")
        );
        assert_eq!(
            shell_command(&tricky, r"C:\Windows\System32\cmd.exe").as_deref(),
            Some("agy --conversation \"a b'c$d\"")
        );
        assert_eq!(
            shell_command(
                &tricky,
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
            )
            .as_deref(),
            Some("agy --conversation 'a b''c$d'")
        );
        assert_eq!(
            shell_command(&tricky, r"C:\Program Files\Git\bin\bash.exe").as_deref(),
            Some("agy --conversation 'a b'\\''c$d'")
        );
        let injected = vec!["claude".into(), "--resume".into(), "abc\nrm -rf /".into()];
        assert_eq!(shell_command(&injected, "/bin/zsh"), None);
    }

    #[test]
    fn manifest_is_attempted_once_and_only_for_the_next_boot() {
        let dir = align52_test_folder::root();
        let entry = Remembered {
            id: TerminalId::mint(),
            project_id: None,
            folder: "/tmp".into(),
            shell: "/bin/sh".into(),
            title: "sh".into(),
            cols: 80,
            rows: 24,
            session: None,
        };
        let t0 = Time::new(1_000_000).unwrap();
        let manifest = Manifest {
            boot: 3,
            at: t0,
            attempted: None,
            terminals: vec![entry.clone()],
        };
        save(&dir, &manifest);
        // Wrong boot number rejects and clears it.
        assert!(begin(&dir, 5).is_empty());
        assert!(!dir.join(FILE).exists());

        // Matching next boot returns it once, marks the attempt on disk, and
        // refuses a second attempt if the boot dies before clearing.
        save(&dir, &manifest);
        assert_eq!(begin(&dir, 4), vec![entry.clone()]);
        let marked: Manifest =
            serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(marked.attempted, Some(4));
        assert!(begin(&dir, 4).is_empty());
        assert!(!dir.join(FILE).exists());

        // Next boot after a crash during relaunch also refuses the marked file.
        save(&dir, &manifest);
        assert_eq!(begin(&dir, 4), vec![entry]);
        assert!(begin(&dir, 5).is_empty());
        assert!(!dir.join(FILE).exists());
    }
}
