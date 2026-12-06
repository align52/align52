//! Enroll the current checkout. The receipt contains only the members or exact
//! plugin text that Align52 installed. Edited plugins remain the person's files.
use crate::{
    config_text::{Addition, Document},
    plan::files::{self, Replacement},
};
use align52_proto::{BoardLevel, Code, Error};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};

const DIR: &str = "page-hook-owners";
const AGENTS: &[&str] = &["claude", "codex", "agy", "opencode", "pi"];

#[derive(Serialize, Deserialize)]
struct Receipt {
    root: PathBuf,
    agent: String,
    created: bool,
    additions: Vec<Addition>,
    plugin: Option<String>,
    #[serde(default)]
    shell_events: Vec<Addition>,
}

fn invalid(e: impl std::fmt::Display) -> Error {
    Error::new(Code::Failed, format!("Could not update page hooks: {e}"))
}
fn location(agent: &str) -> Option<&'static str> {
    Some(match agent {
        "claude" => ".claude/settings.local.json",
        "codex" => ".codex/hooks.json",
        "agy" => ".agents/hooks.json",
        "opencode" => ".opencode/plugins/align52-pages.js",
        "pi" => ".pi/extensions/align52-pages.js",
        _ => return None,
    })
}

fn ledger(data: &Path, root: &Path, agent: &str) -> PathBuf {
    let digest = super::digest(&[root.as_os_str().as_encoded_bytes()]);
    data.join(DIR).join(format!("{digest}-{agent}.json"))
}

fn command(agent: &str) -> String {
    if cfg!(windows) {
        format!(
            r#"if defined ALIGN52_TOKEN if defined ALIGN52_PAGES_EXE "%ALIGN52_PAGES_EXE%" hook {agent} pages"#
        )
    } else {
        format!(
            r#"if [ -n "${{ALIGN52_TOKEN:-}}" ] && [ -n "${{ALIGN52_PAGES_EXE:-}}" ]; then "$ALIGN52_PAGES_EXE" hook {agent} pages; fi"#
        )
    }
}

// Run-scoped hooks also deliver page context when a client skips project hooks.
// Removing the checkout registration disables both entry points.
pub(crate) fn registered(cwd: &Path, agent: &str) -> bool {
    let Some(file) = location(agent) else {
        return false;
    };
    let expected = command(agent);
    for dir in cwd.ancestors() {
        let path = dir.join(file);
        if let Ok(raw) = std::fs::read(path)
            && let Ok(doc) = serde_json::from_slice::<serde_json::Value>(&raw)
            && doc
                .pointer("/hooks/Stop")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .flat_map(|group| group["hooks"].as_array().into_iter().flatten())
                .any(|handler| handler["command"].as_str() == Some(&expected))
        {
            return true;
        }
        if dir.join(".git").exists() {
            break;
        }
    }
    false
}

fn configure(agent: &str, doc: &mut Document, additions: &mut Vec<Addition>) -> Result<(), Error> {
    if agent == "agy" {
        let command = if cfg!(windows) {
            r#"if defined ALIGN52_TOKEN if defined ALIGN52_AGY_HOOK "%ALIGN52_AGY_HOOK%" hook agy startup"#
        } else {
            r#"if [ -n "${ALIGN52_TOKEN:-}" ] && [ -n "${ALIGN52_AGY_HOOK:-}" ]; then "$ALIGN52_AGY_HOOK" hook agy startup; fi"#
        };
        doc.insert(
            &["align52", "SessionStart"],
            serde_json::json!({"type":"command","command":command}),
            true,
            additions,
        )
        .map_err(invalid)?;
    }
    let command = command(agent);
    let begin = if agent == "agy" {
        "PreInvocation"
    } else {
        "UserPromptSubmit"
    };
    for event in [begin, "PostToolUse", "Stop"] {
        let handler = json!({"type":"command","command":command});
        let (group, item) = match agent {
            "agy" if event == "PostToolUse" => {
                ("align52-pages", json!({"matcher":".*","hooks":[handler]}))
            }
            "agy" => ("align52-pages", handler),
            _ => ("hooks", json!({"hooks":[handler]})),
        };
        doc.insert(&[group, event], item, true, additions)
            .map_err(invalid)?;
    }
    Ok(())
}

// A person may insert lines inside an installed extension. For a level change
// only its flag changes. On removal keep the inserted lines byte for byte.
fn edit_plugin(current: &str, installed: &str, replacement: Option<&str>) -> Option<String> {
    if current.contains(installed) {
        return Some(current.replacen(installed, replacement.unwrap_or(""), 1));
    }
    fn body(s: &str) -> Option<&str> {
        s.strip_suffix("\r\n").or_else(|| s.strip_suffix('\n'))
    }
    let mut owned = installed.split_inclusive('\n').peekable();
    let mut updated = replacement.map(|text| text.split_inclusive('\n'));
    let mut result = String::new();
    for line in current.split_inclusive('\n') {
        if owned
            .peek()
            .is_some_and(|next| line == *next || (body(line).is_some() && body(line) == body(next)))
        {
            owned.next();
            if let Some(lines) = &mut updated {
                let next = lines.next()?;
                if let Some(text) = body(next) {
                    result.push_str(text);
                    result.push_str(if line.ends_with("\r\n") { "\r\n" } else { "\n" });
                } else {
                    result.push_str(next);
                }
            }
        } else {
            result.push_str(line);
        }
    }
    if owned.next().is_some() || updated.is_some_and(|mut lines| lines.next().is_some()) {
        return None;
    }
    Some(result)
}

pub(crate) fn update(
    data: &Path,
    root: &Path,
    agent: &str,
    level: BoardLevel,
) -> Result<bool, Error> {
    let on = level != BoardLevel::Off;
    let Some(rel) = location(agent) else {
        return Ok(false);
    };
    let ledger = ledger(data, root, agent);
    let old = files::optional(&ledger)?;
    if !on && old.is_none() {
        return Ok(false);
    }
    let path = files::path(root, rel)?;
    let before = files::optional(&path)?;
    let mut owner: Receipt = match &old {
        Some(text) => serde_json::from_str(text).map_err(invalid)?,
        None => Receipt {
            agent: agent.into(),
            root: root.into(),
            created: before.is_none(),
            additions: vec![],
            shell_events: vec![],
            plugin: None,
        },
    };
    let after = if matches!(agent, "opencode" | "pi") {
        let plugin = [
            "const watchShell = true;",
            include_str!("page-hook.js"),
            if agent == "pi" {
                include_str!("pi-pages.js")
            } else {
                include_str!("opencode-pages.js")
            },
        ]
        .join("\n");
        if before.is_some() && before != owner.plugin {
            let edited =
                before
                    .as_ref()
                    .zip(owner.plugin.as_ref())
                    .and_then(|(current, installed)| {
                        edit_plugin(current, installed, on.then_some(&plugin))
                    });
            if edited.is_some() {
                owner.plugin = on.then_some(plugin);
                edited.filter(|s| on || !owner.created || !s.is_empty())
            } else if on {
                return Ok(false);
            } else {
                before.clone()
            }
        } else if on {
            owner.plugin = Some(plugin.clone());
            Some(plugin)
        } else {
            None
        }
    } else {
        let mut doc = Document::new(before.as_deref(), false);
        if on {
            configure(agent, &mut doc, &mut owner.additions)?;
            let handler = json!({"type":"command","command":command(agent)});
            let (group, entry) = if agent == "agy" {
                (
                    "align52-pages",
                    json!({"matcher":"run_command","hooks":[handler]}),
                )
            } else {
                (
                    "hooks",
                    json!({"matcher":if agent == "claude" {"Bash"} else {"exec_command"},"hooks":[handler]}),
                )
            };
            doc.insert(&[group, "PreToolUse"], entry, true, &mut owner.shell_events)
                .map_err(invalid)?;
        } else {
            for item in owner.shell_events.drain(..).rev() {
                doc.remove(&item).map_err(invalid)?;
            }
        }
        if on {
            if owner.additions.is_empty() && owner.shell_events.is_empty() {
                return Ok(false);
            }
        } else if before.is_some() {
            for addition in owner.additions.iter().rev() {
                doc.remove(addition).map_err(invalid)?;
            }
        }
        (on || (before.is_some() && (!owner.created || doc.text.trim() != "{}")))
            .then_some(doc.text)
    };
    let config = Replacement {
        path,
        before,
        after,
    };
    let receipt = Replacement {
        path: ledger,
        before: old,
        after: on.then(|| serde_json::to_string(&owner).unwrap()),
    };
    let ignore = files::managed_edit(
        root,
        ".gitignore",
        &format!("# align52:page-hooks:{agent}"),
        &format!("# /align52:page-hooks:{agent}"),
        on.then(|| format!("/{rel}")),
    )?;
    if on {
        files::commit(&[receipt, ignore, config])?
    } else {
        files::commit(&[config, ignore, receipt])?
    }
    Ok(true)
}

pub(crate) fn finish_worker(data: &Path, root: &Path) -> Result<bool, Error> {
    if !data.join(DIR).is_dir() {
        return Ok(false);
    }
    crate::plan::with_lock(root, |root| {
        let mut removed = false;
        for agent in AGENTS {
            removed |= update(data, root, agent, BoardLevel::Off)?;
        }
        Ok(removed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edited_plugin_keeps_personal_crlf_lines_and_the_checkouts_line_endings() {
        let installed = "flag=true\nrun()\n";
        let current = "// mine\r\nflag=true\r\n// keep\r\nrun()\r\n";
        assert_eq!(
            edit_plugin(current, installed, Some("flag=false\nrun()\n")).as_deref(),
            Some("// mine\r\nflag=false\r\n// keep\r\nrun()\r\n")
        );
        assert_eq!(
            edit_plugin(current, installed, None).as_deref(),
            Some("// mine\r\n// keep\r\n")
        );
    }

    #[test]
    fn install_reinstall_and_remove_preserve_personal_hooks_and_plugins() {
        for agent in AGENTS {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("project");
            let data = dir.path().join("service");
            let path = root.join(location(agent).unwrap());
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let json = path.extension().unwrap() == "json";
            let personal = "{\n  \"person\": 47\n}\n";
            if json {
                std::fs::write(&path, personal).unwrap();
            }
            update(&data, &root, agent, BoardLevel::Remind).unwrap();
            let once = std::fs::read_to_string(&path).unwrap();
            update(&data, &root, agent, BoardLevel::Remind).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), once);
            if json {
                assert!(once.contains("Stop") && once.contains("47"));
                update(&data, &root, agent, BoardLevel::Off).unwrap();
                assert_eq!(std::fs::read_to_string(&path).unwrap(), personal);
            } else {
                let edited = once.replacen("function pages(", "// inserted\nfunction pages(", 1)
                    + "\n// person\n";
                std::fs::write(&path, &edited).unwrap();
                update(&data, &root, agent, BoardLevel::Mention).unwrap();
                let downgraded = std::fs::read_to_string(&path).unwrap();
                assert!(downgraded.contains("const watchShell = true;"));
                assert!(downgraded.ends_with("// person\n"));
                update(&data, &root, agent, BoardLevel::Off).unwrap();
                assert_eq!(
                    std::fs::read_to_string(&path).unwrap(),
                    "// inserted\n\n// person\n"
                );
            }
        }
    }
}
