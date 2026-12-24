//! How an agent that is missing is installed: with its maker's own
//! installer, as the person, with no administrator rights. The table below
//! is the one place that names an installer. It is read on the person's own
//! computer and the command goes from there to the machine it runs on: a
//! machine never says what is run on it. Each command is the one its maker
//! documents, as it ran in `design/agent-setup/proofs/installers`.

use std::path::{Path, PathBuf};

/// One agent's official installer.
#[derive(Debug, PartialEq, Eq)]
pub struct Installer {
    /// The agent's id ([`super::Agent::id`]).
    pub agent: &'static str,
    /// What its maker says to run, as one line for a shell.
    pub command: &'static str,
    /// The folders below the home folder where it puts the agent's program.
    /// A machine's PATH may not name them until its next sign-in, so the
    /// agent is looked for there as well ([`placed`]).
    pub places: &'static [&'static str],
}

/// Every installer Align52 runs, one per agent.
pub const INSTALLERS: &[Installer] = &[
    Installer {
        agent: "claude",
        command: "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash",
        places: &[".local/bin"],
    },
    Installer {
        agent: "codex",
        command: "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://chatgpt.com/codex/install.sh | sh",
        places: &[".local/bin"],
    },
    Installer {
        agent: "opencode",
        command: "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://opencode.ai/v2/install | bash",
        places: &[".opencode/bin"],
    },
    Installer {
        agent: "agy",
        command: "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://antigravity.google/cli/install.sh | bash",
        places: &[".local/bin"],
    },
    Installer {
        agent: "pi",
        command: "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://pi.dev/install.sh | sh",
        places: &[".local/bin"],
    },
];

/// The agents Align52 knows that it installs nowhere: the stand-ins of its
/// own tests, which are this program under another name.
pub const NONE: &[&str] = &["fixture", "fixture-silent", "fixture-probed"];

/// What an installer reads when it asks for administrator rights: the
/// stand-in that is in the place of `sudo` says it and fails, so the reason
/// is among the installer's last lines.
pub const REFUSAL: &str = "Align52 gives an installer no administrator rights.";

/// What the stand-in for `sudo` exits with.
const REFUSED: u8 = 77;

/// The installer of the agent named `agent`; none for one Align52 installs
/// nowhere.
pub fn of(agent: &str) -> Option<&'static Installer> {
    INSTALLERS.iter().find(|i| i.agent == agent)
}

/// `word` as one word of a POSIX shell.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

impl Installer {
    /// What a terminal on the machine runs to install the agent: the
    /// maker's command, shown first as the person would have typed it, with
    /// a `sudo` and a `doas` before the machine's own that refuse
    /// ([`REFUSAL`]). They are in a folder of their own that is gone when
    /// the installer ends, however it ends.
    pub fn script(&self) -> String {
        let stand_in = format!(
            "printf '%s\\n' '#!/bin/sh' {} 'exit {REFUSED}' >\"$d/$n\" && chmod +x \"$d/$n\" || exit 1",
            quoted(&format!("echo \"{REFUSAL}\" >&2")),
        );
        [
            "cd \"$HOME\" || exit 1".to_owned(),
            "d=$(mktemp -d) || exit 1".to_owned(),
            "trap 'rm -rf \"$d\"' EXIT".to_owned(),
            "trap 'exit 129' HUP INT TERM".to_owned(),
            "for n in sudo doas; do".to_owned(),
            stand_in,
            "done".to_owned(),
            format!("printf '$ %s\\n' {}", quoted(self.command)),
            format!("PATH=\"$d:$PATH\" sh -c {}", quoted(self.command)),
        ]
        .join("\n")
    }

    /// The program and arguments of the terminal that installs the agent
    /// (`terminal.open`, `start.argv`): a shell that runs [`Self::script`].
    pub fn argv(&self) -> Vec<String> {
        vec!["sh".into(), "-c".into(), self.script()]
    }
}

/// Where an installer put the program named `program`, when no folder of
/// the PATH has it: the first runnable file of that name in the places of
/// the installers below `home`. A new line in a start-up file does not
/// reach a core that is already running, and this only looks: nothing is
/// run. None for a program no installer brings.
pub fn placed_in(home: &Path, program: &str) -> Option<PathBuf> {
    if home.as_os_str().is_empty() {
        return None;
    }
    let installer = of(program)?;
    let folders = installer.places.iter().map(|place| home.join(place));
    let path = std::env::join_paths(folders).ok()?;
    crate::roles::shim::find(program, &path, |_, _| true)
}

/// [`placed_in`] the person's home folder.
pub fn placed(program: &str) -> Option<PathBuf> {
    placed_in(&crate::terminal::home(), program)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every agent the app knows has an installer or is named as having
    /// none, and never both; every installer is for an agent it knows.
    #[test]
    fn every_agent_has_an_installer_or_is_named_as_having_none() {
        for agent in crate::agents::all() {
            let id = agent.id();
            assert_ne!(
                of(id).is_some(),
                NONE.contains(&id),
                "{id} needs one entry: an installer, or its name in NONE"
            );
        }
        for installer in INSTALLERS {
            let agent = crate::agents::find(installer.agent);
            let agent = agent.unwrap_or_else(|| panic!("{} is no agent", installer.agent));
            // An installer is found by its agent's program ([`placed_in`]).
            assert_eq!(agent.program(), installer.agent);
            let entries = INSTALLERS.iter().filter(|i| i.agent == installer.agent);
            assert_eq!(entries.count(), 1, "{} has one installer", installer.agent);
        }
    }

    /// The commands are the makers' own, as the notes' table has them.
    #[test]
    fn the_commands_are_the_makers_own() {
        let commands: Vec<_> = INSTALLERS.iter().map(|i| (i.agent, i.command)).collect();
        assert_eq!(
            commands,
            [
                (
                    "claude",
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash"
                ),
                (
                    "codex",
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://chatgpt.com/codex/install.sh | sh"
                ),
                (
                    "opencode",
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://opencode.ai/v2/install | bash"
                ),
                (
                    "agy",
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://antigravity.google/cli/install.sh | bash"
                ),
                (
                    "pi",
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://pi.dev/install.sh | sh"
                ),
            ]
        );
    }

    /// No installer is run with administrator rights, each is fetched over
    /// https, and each is one line a person can read before it runs.
    #[test]
    fn no_installer_asks_for_administrator_rights() {
        for installer in INSTALLERS {
            let command = installer.command;
            let words: Vec<_> = command.split_whitespace().collect();
            assert!(!words.iter().any(|w| matches!(*w, "sudo" | "doas" | "su")));
            assert!(
                command.starts_with(
                    "curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://"
                ),
                "{command}"
            );
            assert!(!command.contains(['\n', '\'', ';', '&', '$', '`']));
            assert!(installer.places.iter().all(|p| !p.starts_with('/')));
        }
    }

    /// Every installer refuses non-HTTPS schemes, HTTP redirect downgrades,
    /// and TLS older than 1.2.
    #[test]
    fn every_installer_refuses_anything_but_https_and_tls12() {
        for installer in INSTALLERS {
            let cmd = installer.command;
            assert!(cmd.contains("--proto =https"), "{cmd}");
            assert!(cmd.contains("--proto-redir =https"), "{cmd}");
            assert!(cmd.contains("--tlsv1.2"), "{cmd}");
        }
    }

    /// The terminal runs the maker's command, word for word, behind the
    /// stand-ins that refuse administrator rights.
    #[test]
    fn the_terminal_runs_the_makers_command_with_no_administrator_rights() {
        let claude = of("claude").unwrap();
        let argv = claude.argv();
        assert_eq!(&argv[..2], ["sh", "-c"]);
        let script = &argv[2];
        assert!(script.ends_with(
            "\nPATH=\"$d:$PATH\" sh -c 'curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash'"
        ));
        assert!(script.contains(
            "printf '$ %s\\n' 'curl -fsSL --proto =https --proto-redir =https --tlsv1.2 https://claude.ai/install.sh | bash'"
        ));
        assert!(script.contains("for n in sudo doas; do"));
        assert!(script.contains(&format!("'echo \"{REFUSAL}\" >&2' 'exit 77'")));
        assert!(script.contains("trap 'rm -rf \"$d\"' EXIT"));
        assert_eq!(quoted("it's"), r"'it'\''s'");
        assert!(of("fixture").is_none());
    }

    /// A real shell runs the script: what stands in the place of the
    /// installer here asks for administrator rights, is refused with the
    /// reason, and the folder of the stand-ins is gone afterwards.
    #[cfg(unix)]
    #[test]
    fn an_installer_that_asks_for_administrator_rights_is_refused_with_the_reason() {
        let folder = align52_test_folder::root().join(format!("tt-install-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let asks = Installer {
            agent: "claude",
            command: "echo \"$PATH\" | cut -d: -f1 >kept; sudo true",
            places: &[],
        };
        let ran = std::process::Command::new("sh")
            .args(["-c", &asks.script()])
            .current_dir(&folder)
            .env("HOME", &folder)
            .output()
            .unwrap();
        assert_eq!(ran.status.code(), Some(77));
        let said = String::from_utf8_lossy(&ran.stderr);
        assert!(said.contains(REFUSAL), "{said}");
        let shown = String::from_utf8_lossy(&ran.stdout);
        assert!(shown.starts_with("$ echo "), "{shown}");
        let stand_ins = std::fs::read_to_string(folder.join("kept")).unwrap();
        assert!(!Path::new(stand_ins.trim()).exists());
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// An agent its installer just put in its place is found there, though
    /// no folder of the PATH names it; a program no installer brings is not.
    #[cfg(unix)]
    #[test]
    fn an_agent_is_found_where_its_installer_puts_it() {
        use std::os::unix::fs::PermissionsExt;
        let home = align52_test_folder::root().join(format!("tt-placed-{}", std::process::id()));
        let bin = home.join(".opencode/bin");
        std::fs::create_dir_all(&bin).unwrap();
        assert_eq!(placed_in(&home, "opencode"), None);
        for name in ["opencode", "git"] {
            std::fs::write(bin.join(name), "#!/bin/sh\n").unwrap();
            let run = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(bin.join(name), run).unwrap();
        }
        assert_eq!(placed_in(&home, "opencode"), Some(bin.join("opencode")));
        assert_eq!(placed_in(&home, "git"), None);
        assert_eq!(placed_in(&home, "claude"), None);
        assert_eq!(placed_in(Path::new(""), "opencode"), None);
        // Claude Code's installer puts a link there to the version it unpacked
        // (as a real run of it showed).
        let versions = home.join(".local/share/claude/versions");
        std::fs::create_dir_all(&versions).unwrap();
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        std::fs::write(versions.join("2.1.346"), "#!/bin/sh\n").unwrap();
        let run = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(versions.join("2.1.346"), run).unwrap();
        let link = home.join(".local/bin/claude");
        std::os::unix::fs::symlink(versions.join("2.1.346"), &link).unwrap();
        assert_eq!(placed_in(&home, "claude"), Some(link));
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Installers change to the person's home folder before running, so a hostile
    /// project folder cannot supply project-scoped config files in cwd.
    #[cfg(unix)]
    #[test]
    fn installers_start_in_home_folder_not_project() {
        for installer in INSTALLERS {
            let script = installer.script();
            let cd_pos = script
                .find("cd \"$HOME\"")
                .unwrap_or_else(|| panic!("{} script missing cd \"$HOME\"", installer.agent));
            let exec_pos = script.find("sh -c").unwrap();
            assert!(cd_pos < exec_pos, "{script}");
        }
        let root =
            align52_test_folder::root().join(format!("tt-install-cwd-{}", std::process::id()));
        let home = root.join("home");
        let project = root.join("project");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        let probe = Installer {
            agent: "claude",
            command: "pwd -P",
            places: &[],
        };
        let ran = std::process::Command::new("sh")
            .args(["-c", &probe.script()])
            .current_dir(&project)
            .env("HOME", &home)
            .output()
            .unwrap();
        assert!(ran.status.success());
        let out = String::from_utf8_lossy(&ran.stdout);
        let actual_cwd = out.lines().last().unwrap_or("");
        assert_eq!(
            std::fs::canonicalize(actual_cwd).unwrap(),
            std::fs::canonicalize(&home).unwrap()
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
