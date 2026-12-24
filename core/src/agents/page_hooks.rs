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
pub(crate) const AGENTS: &[&str] = &["claude", "codex", "agy", "opencode", "pi"];

#[derive(Serialize, Deserialize)]
pub(crate) struct Receipt {
    pub(crate) root: PathBuf,
    pub(crate) agent: String,
    pub(crate) created: bool,
    pub(crate) additions: Vec<Addition>,
    pub(crate) plugin: Option<String>,
    #[serde(default)]
    pub(crate) shell_events: Vec<Addition>,
}

fn invalid(e: impl std::fmt::Display) -> Error {
    Error::new(Code::Failed, format!("Could not update page hooks: {e}"))
}
pub(crate) fn location(agent: &str) -> Option<&'static str> {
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

/// Read and validate Align52's page-hooks receipt for `agent` in the worktree at
/// `raw_root` (whose physical path is `real_root`). Fails closed on symlinks, corrupt
/// JSON, mismatched roots, or empty receipts.
pub(crate) fn read_receipt(
    data: &Path,
    raw_root: &Path,
    real_root: &Path,
    agent: &str,
) -> Result<Option<Receipt>, ()> {
    let dir = data.join(DIR);
    match dir.symlink_metadata() {
        Ok(m) if m.is_dir() => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(()),
    }
    let mut candidate = ledger(data, real_root, agent);
    if matches!(
        candidate.symlink_metadata(),
        Err(ref e) if e.kind() == std::io::ErrorKind::NotFound
    ) && raw_root != real_root
    {
        candidate = ledger(data, raw_root, agent);
    }
    match candidate.symlink_metadata() {
        Ok(m) if m.is_file() => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(()),
    }
    let bytes = std::fs::read(&candidate).map_err(|_| ())?;
    let receipt: Receipt = serde_json::from_slice(&bytes).map_err(|_| ())?;
    if receipt.agent != agent {
        return Err(());
    }
    let same_root = receipt.root == real_root
        || receipt.root == raw_root
        || std::fs::canonicalize(&receipt.root)
            .ok()
            .map(crate::terminal::folder)
            .as_deref()
            == Some(real_root);
    if !same_root {
        return Err(());
    }
    let valid_shape = if matches!(agent, "opencode" | "pi") {
        receipt.plugin.as_ref().is_some_and(|p| !p.is_empty())
            && receipt.additions.is_empty()
            && receipt.shell_events.is_empty()
    } else {
        (!receipt.additions.is_empty() || !receipt.shell_events.is_empty())
            && receipt.plugin.is_none()
    };
    if !valid_shape {
        return Err(());
    }
    Ok(Some(receipt))
}

/// Codex identifies project handlers by file, event, group index and handler index.
pub(super) fn codex_keys(data: &Path, root: &Path) -> std::collections::BTreeSet<String> {
    let mut keys = std::collections::BTreeSet::new();
    let Ok(bytes) = std::fs::read(ledger(data, root, "codex")) else {
        return keys;
    };
    let Ok(owner) = serde_json::from_slice::<Receipt>(&bytes) else {
        return keys;
    };
    if owner.root != root || owner.agent != "codex" {
        return keys;
    }
    let Ok(path) = files::path(root, ".codex/hooks.json") else {
        return keys;
    };
    let Some(doc) = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
    else {
        return keys;
    };
    for (event, wire) in [
        ("PreToolUse", "pre_tool_use"),
        ("PostToolUse", "post_tool_use"),
        ("UserPromptSubmit", "user_prompt_submit"),
        ("Stop", "stop"),
    ] {
        let handler = json!({"command":command("codex"), "type":"command"});
        let group = if event == "PreToolUse" {
            json!({"matcher":"exec_command","hooks":[handler]})
        } else {
            json!({"hooks":[handler]})
        };
        if !owner
            .additions
            .iter()
            .chain(&owner.shell_events)
            .any(|a| a.list_item(&["hooks", event]) == Some(&group))
        {
            continue;
        }
        if let Some(groups) = doc["hooks"][event].as_array() {
            let mut matching = groups.iter().enumerate().filter(|(_, g)| *g == &group);
            if let Some((index, _)) = matching.next()
                && matching.next().is_none()
            {
                keys.insert(format!("{}:{wire}:{index}:0", path.display()));
            }
        }
    }
    keys
}

pub(super) fn command(agent: &str) -> String {
    command_on(agent, cfg!(windows))
}

/// [`command`] as a core on Windows (`windows`) or on another system writes it.
fn command_on(agent: &str, windows: bool) -> String {
    if windows {
        format!(
            r#"if defined ALIGN52_TOKEN if defined ALIGN52_PAGES_EXE "%ALIGN52_PAGES_EXE%" hook {agent} pages"#
        )
    } else {
        format!(
            r#"if [ -n "${{ALIGN52_TOKEN:-}}" ] && [ -n "${{ALIGN52_PAGES_EXE:-}}" ]; then "$ALIGN52_PAGES_EXE" hook {agent} pages; fi"#
        )
    }
}

fn configure(
    agent: &str,
    doc: &mut Document,
    additions: &mut Vec<Addition>,
    windows: bool,
) -> Result<(), Error> {
    if agent == "agy" {
        let command = if windows {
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
    let command = command_on(agent, windows);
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

fn update(data: &Path, root: &Path, agent: &str, level: BoardLevel) -> Result<bool, Error> {
    update_on(data, root, agent, level, cfg!(windows))
}

/// [`update`] as a core on Windows (`windows`) or on another system makes it.
#[cfg_attr(not(test), allow(dead_code))]
fn update_on(
    data: &Path,
    root: &Path,
    agent: &str,
    level: BoardLevel,
    windows: bool,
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
            configure(agent, &mut doc, &mut owner.additions, windows)?;
            let handler = json!({"type":"command","command":command_on(agent, windows)});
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

// Its one caller, a removal test, runs on Mac and Linux.
#[cfg(all(unix, test))]
pub(crate) fn install_for_test(
    data: &Path,
    root: &Path,
    agent: &str,
    level: BoardLevel,
    windows: bool,
) -> Result<bool, Error> {
    update_on(data, root, agent, level, windows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_receipted_canonical_codex_handler_has_a_trust_key() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("checkout");
        let data = dir.path().join("data");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        update(&data, &root, "codex", BoardLevel::Off).unwrap();
        update(&data, &root, "codex", BoardLevel::Mention).unwrap();
        let keys = codex_keys(&data, &root);
        assert_eq!(keys.len(), 4);
        let path = root.join(".codex/hooks.json");
        let probe_flags = || {
            use crate::agents::Agent;
            let exe = Path::new("/fixture/align52");
            let mut probe = crate::agents::codex::Codex
                .probe(exe, &root, Some(&data))
                .unwrap();
            assert!(!probe.argv.iter().any(|a| a.starts_with("projects=")));
            let mut recorded: serde_json::Value = serde_json::from_str(include_str!(
                "../../tests/fixtures/agents/codex/hooks-list.json"
            ))
            .unwrap();
            let hooks = recorded["result"]["data"][0]["hooks"]
                .as_array_mut()
                .unwrap();
            for hook in hooks.iter_mut() {
                hook["command"] = json!(format!("{} hook codex", crate::agents::quoted(exe)));
            }
            for (provider, wire, matcher) in [
                ("preToolUse", "pre_tool_use", Some("exec_command")),
                ("postToolUse", "post_tool_use", None),
                ("userPromptSubmit", "user_prompt_submit", None),
                ("stop", "stop", None),
            ] {
                hooks.push(json!({"key":format!("{}:{wire}:0:0",path.display()),
                    "currentHash":format!("board-{wire}"),"source":"project","sourcePath":path,
                    "eventName":provider,"matcher":matcher,"handlerType":"command",
                    "command": command("codex"), "trustStatus":"untrusted"}));
            }
            (probe.read)(&recorded.to_string()).unwrap().unwrap()[1].clone()
        };
        assert_eq!(probe_flags().matches("board-").count(), 4);
        let mut doc: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        doc["hooks"]["Stop"][0]["hooks"][0]["timeout"] = json!(123);
        std::fs::write(&path, doc.to_string()).unwrap();
        assert_eq!(probe_flags().matches("board-").count(), 3);
        assert_eq!(codex_keys(&data, &root).len(), 3);
        std::fs::remove_file(ledger(&data, &root, "codex")).unwrap();
        assert!(codex_keys(&data, &root).is_empty());
        assert!(!probe_flags().contains("board-"));
    }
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
