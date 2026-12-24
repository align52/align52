//! Additive calls for an authenticated target (remote-contract.md).
use crate::{Uuid, mux::KeyUse};
use serde::{Deserialize, Serialize};

pub const GRANT_LIFETIME: std::time::Duration = std::time::Duration::from_secs(90);

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct ListFolders {
    pub path: Option<String>,
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct FolderPage {
    pub path: String,
    pub entries: Vec<FolderEntry>,
    pub next: Option<String>,
}

/// `remote.remove`: what removing Align52 from this environment takes away and what stays, and with `apply`, the
/// removal itself. `apply` ends the sessions first, and only when they are still `expected_terminal_set`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Remove {
    #[serde(default)]
    pub apply: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_terminal_set: Option<String>,
}

/// What `remote.remove` found or did. `remove` lists what goes (or went, once applied); `keep` the worktrees with
/// work not kept elsewhere, which stay; `left` what stays because Align52 did not make it, it is a link, or removing
/// it failed. `terminals` counts the sessions that end (or ended).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct Removal {
    pub applied: bool,
    pub terminals: u32,
    pub terminal_set: Option<String>,
    pub remove: Vec<String>,
    pub keep: Vec<String>,
    pub left: Vec<String>,
    /// What Align52 wrote into the person's projects here, which the removal leaves there, read before its records
    /// of it go.
    #[serde(default)]
    pub projects: Vec<ProjectLeft>,
    /// A record of what Align52 wrote into projects could not be read: what stays there is not all listed.
    #[serde(default)]
    pub projects_unlisted: bool,
}

/// Align52's entries in one project's folder: `guide` (the guide files in `.align52/`), `instructions` (its block in
/// AGENTS.md or CLAUDE.md), `hooks` (page hooks) and `permissions` (board permissions).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ProjectLeft {
    pub folder: String,
    pub kinds: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Bind {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Grant {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
    #[cfg_attr(test, ts(type = "string"))]
    pub grant: Uuid,
    pub usage: KeyUse,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct KeyStream {
    #[cfg_attr(test, ts(type = "string"))]
    pub link: Uuid,
    pub input: String,
    pub credit: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct OpenFolder {
    pub path: String,
}

/// `remote.page`: a program in a session on an environment asked for a
/// browser. The address goes to the laptop, which alone decides whether it
/// opens (`host/src/targets/pages.rs`). It carries one-time values, so it is
/// never printed: not in a log, and not by `Debug`.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct OpenPage {
    pub address: String,
    /// The program that asked, as the stand-in opener found it. Only shown.
    pub program: Option<String>,
}

impl std::fmt::Debug for OpenPage {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.debug_struct("OpenPage")
            .field("program", &self.program)
            .finish_non_exhaustive()
    }
}

/// The ordinary command and a presence bit suffice on a remote environment.
/// Only an explicitly selected agent in a registered sandbox can receive a prefix.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct LaunchCommand {
    pub agent: String,
    pub command: String,
    pub omitted: bool,
}

impl std::fmt::Debug for LaunchCommand {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.debug_struct("LaunchCommand")
            .field("agent", &self.agent)
            .field("omitted", &self.omitted)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RemoteCapture {
    pub capture: crate::Capture,
    pub commands: Vec<LaunchCommand>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RemoteTerminal {
    pub terminal: crate::OpenTerminal,
    pub commands: Vec<LaunchCommand>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CreateFolder {
    pub path: String,
    pub name: String,
}

impl CreateFolder {
    // Checked before the host sends the request and again where it is received.
    // The destination's rules apply even if the laptop uses another filesystem.
    pub fn validate(&self, windows: bool) -> Result<(), &'static str> {
        let name = self.name.as_str();
        if name.trim().is_empty()
            || matches!(name, "." | "..")
            || name.starts_with('-')
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err("Choose a single folder name.");
        }
        if name.len() > 255 {
            return Err("The folder name is longer than 255 bytes.");
        }
        if windows {
            let stem = name
                .split('.')
                .next()
                .unwrap_or_default()
                .trim_end_matches(' ')
                .to_ascii_uppercase();
            let device = matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            ) || ["COM", "LPT"].iter().any(|prefix| {
                matches!(
                    stem.strip_prefix(prefix),
                    Some(
                        "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                )
            });
            if device
                || name.ends_with(['.', ' '])
                || name.contains(['<', '>', ':', '"', '|', '?', '*'])
            {
                return Err("Windows cannot use this folder name.");
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod folder_tests {
    use super::CreateFolder;

    #[test]
    fn one_component_in_utf8_bytes_on_the_destination() {
        let valid = |name: &str, windows| {
            CreateFolder {
                path: String::new(),
                name: name.into(),
            }
            .validate(windows)
            .is_ok()
        };
        for windows in [false, true] {
            for bad in [
                "",
                " ",
                ".",
                "..",
                "-p",
                "a/b",
                r"a\b",
                "a\nb",
                "a\rb",
                "a\tb",
                "a\0b",
                "\u{7f}",
                "\u{85}",
                &"a".repeat(256),
                &"é".repeat(128),
            ] {
                assert!(!valid(bad, windows), "{bad:?}");
            }
            for good in [
                ".config",
                "COM10",
                "console",
                "a.b",
                " Sam's %VAR% & friends; $(touch X)",
                &("é".repeat(127) + "x"),
            ] {
                assert!(valid(good, windows), "{good:?}");
            }
        }
        for bad in [
            "<",
            ">",
            "a:b",
            "\"",
            "a|b",
            "?",
            "*",
            "x.",
            "x ",
            "con",
            "PrN.md",
            "AUX",
            "nul .txt",
            "COM1",
            "CoM9.tar.gz",
            "lpt2",
            "LPT9.txt",
            "LPT¹",
            "Com³",
            "CONOUT$",
        ] {
            assert!(valid(bad, false), "{bad:?}");
            assert!(!valid(bad, true), "{bad:?}");
        }
    }
}
