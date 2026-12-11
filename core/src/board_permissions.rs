//! Install project-local exceptions only for the board operations named here.
//! Ownership is kept in the service's data, outside the agent's checkout.
use crate::config_text::{Addition, Document};
use crate::plan::files::{self, Replacement};
use crate::{effects, serve::Core};
use align52_proto::{BoardLevel, Code, Error, PrefKey, PrefValue, ProjectId, ProjectKind};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const COMMANDS: &[&str] = &[
    "show",
    "chosen",
    "built",
    "read",
    "still-true",
    "bin",
    "note",
];

const PROBES: &[&str] = &[
    "align52",
    "align52 --help",
    "align52 help",
    "which align52",
    "command -v align52",
];

fn filename(agent: &str) -> Option<&'static str> {
    Some(match agent {
        "claude" => ".claude/settings.local.json",
        "codex" => ".codex/rules/align52-board.rules",
        "cursor-agent" => ".cursor/cli.json",
        "opencode" => "opencode.jsonc",
        "qwen" => ".qwen/settings.json",
        "droid" => ".factory/settings.local.json",
        _ => return None,
    })
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    root: PathBuf,
    agent: String,
    created: bool,
    additions: Vec<Addition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    codex_block: Option<String>,
}

fn invalid(s: impl std::fmt::Display) -> Error {
    Error::new(
        Code::Invalid,
        format!("Could not update project command permissions: {s}"),
    )
}

fn tracked(root: &Path, file: &str) -> Result<bool, Error> {
    if !root.ancestors().any(|p| p.join(".git").exists()) {
        return Ok(false);
    }
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(root)
        .args(["-c", "core.fsmonitor=false", "ls-files", "-z", "--", file])
        .stdin(std::process::Stdio::null());
    crate::sys::no_window(&mut cmd);
    let out = cmd.output().map_err(invalid)?;
    if !out.status.success() {
        return Err(invalid("Git could not check the settings file."));
    }
    Ok(!out.stdout.is_empty())
}

fn codex_block() -> String {
    let rules = COMMANDS
        .iter()
        .map(|verb| format!("align52 {verb}"))
        // Codex supports prefixes only. A bare align52 prefix would grant every role.
        .chain(
            PROBES
                .iter()
                .filter(|s| **s != "align52")
                .map(|s| s.to_string()),
        )
        .map(|command| {
            let pattern: Vec<_> = command.split_ascii_whitespace().collect();
            format!(
                "prefix_rule(pattern={}, decision=\"allow\")",
                json!(pattern)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!("# align52:board\n{rules}\n# /align52:board\n")
}

/// Retain comments and personal rules added inside our block after installation.
fn remove_codex_block(text: &str, block: &str) -> Result<String, Error> {
    if text.contains(block) {
        return Ok(text.replacen(block, "", 1));
    }
    let mut inside = false;
    let mut result = String::new();
    for line in text.split_inclusive('\n') {
        let content = line.trim_end_matches(['\r', '\n']);
        match content {
            "# align52:board" if !inside => inside = true,
            "# /align52:board" if inside => inside = false,
            "# align52:board" | "# /align52:board" => {
                return Err(invalid("Check the markers in the Codex board rules file."));
            }
            _ if inside && block.lines().any(|ours| ours == content) => (),
            _ => result.push_str(line),
        }
    }
    if inside {
        return Err(invalid(
            "The Codex board rules block needs its closing marker.",
        ));
    }
    Ok(result)
}

fn retired_project_permission(addition: &Addition) -> bool {
    addition
        .list_item(&["permissions", "allow"])
        .and_then(Value::as_str)
        .is_some_and(|s| s.starts_with("Bash(align52 project "))
        || addition
            .list_item(&["permissions"])
            .and_then(|v| v["resource"].as_str())
            .is_some_and(|s| s.starts_with("align52 project "))
}

fn install_json(
    agent: &str,
    doc: &mut Document,
    changes: &mut Vec<Addition>,
) -> Result<(), String> {
    for full in COMMANDS.iter().rev() {
        let command = format!("align52 {full}");
        match agent {
            "claude" => doc.insert(
                &["permissions", "allow"],
                json!(format!("Bash({command} *)")),
                true,
                changes,
            )?,
            "opencode" => {
                for resource in [&command, &format!("{command} *")] {
                    doc.insert(
                        &["permissions"],
                        json!({"action":"shell", "resource":resource, "effect":"allow"}),
                        true,
                        changes,
                    )?;
                }
            }
            _ => unreachable!(),
        }
    }
    for probe in PROBES {
        match agent {
            "claude" => doc.insert(
                &["permissions", "allow"],
                json!(format!("Bash({probe})")),
                true,
                changes,
            )?,
            "opencode" => doc.insert(
                &["permissions"],
                json!({"action":"shell", "resource":probe, "effect":"allow"}),
                true,
                changes,
            )?,
            _ => unreachable!(),
        }
    }
    Ok(())
}

pub fn start(core: &mut Core, project: ProjectId, cwd: &Path, agent: &str) -> Result<(), Error> {
    if crate::agents::live(agent).is_none() {
        return Ok(());
    }
    let (project, pref, options) = effects::read(core, |tx| {
        Ok((
            tx.project(project)?,
            tx.pref(PrefKey::AgentBoardPermissions)?,
            tx.plan_settings(project)?,
        ))
    })?;
    let Some(project) = project.filter(|p| p.kind == ProjectKind::Folder) else {
        return Ok(());
    };
    let on = !pref.is_some_and(|p| p.value == PrefValue::AgentBoardPermissions(false));
    let main = Path::new(&project.folder);
    // Adoption can report an arbitrary cd. Only edit the enrolled project or its worker checkout.
    let Some(root) = crate::plan::pages::turns::checkout(main, cwd) else {
        return Ok(());
    };
    let setup = |root: &Path| configure(core.terminals.data(), root, agent, options.level(), on);
    if core.boards.runner(project.id) {
        crate::plan::folder_lock(root, setup)
    } else {
        crate::plan::with_lock(root, setup)
    }
}

/// The caller holds the project lock. Remove grants first since Claude shares
/// its file with the hooks and their receipt owns the original empty file.
pub(crate) fn configure(
    data: &Path,
    root: &Path,
    agent: &str,
    level: BoardLevel,
    allow: bool,
) -> Result<(), Error> {
    let on = level != BoardLevel::Off;
    if on {
        crate::agents::page_hooks::update(data, root, agent, level)?;
    }
    if let Some(file) = filename(agent) {
        let grant = on
            && allow
            && !tracked(root, file)?
            && !overlaps_other_config(root, agent, &crate::terminal::home())?;
        update(data, root, agent, grant)?;
    }
    if !on {
        crate::agents::page_hooks::update(data, root, agent, BoardLevel::Off)?;
    }
    Ok(())
}

/// Keep project exceptions out of the way of settings that this client's merge
/// would shadow. Only read the other layer, never copy it into the checkout.
fn overlaps_other_config(root: &Path, agent: &str, home: &Path) -> Result<bool, Error> {
    let read = |path: PathBuf, jsonc| -> Result<Value, Error> {
        let text = files::optional(&path)?;
        Document::new(text.as_deref(), jsonc)
            .value()
            .map_err(invalid)
    };
    match agent {
        "opencode" => {
            // Different configuration files load in precedence order. A restrictive
            // shell rule in a lower layer must retain its decision.
            if std::env::var_os("OPENCODE_CONFIG").is_some()
                || std::env::var_os("OPENCODE_CONFIG_CONTENT").is_some()
            {
                return Ok(true);
            }
            let global = std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"))
                .join("opencode");
            for dir in root.ancestors().chain(std::iter::once(global.as_path())) {
                for file in [
                    "opencode.json",
                    "opencode.jsonc",
                    ".opencode/opencode.json",
                    ".opencode/opencode.jsonc",
                ] {
                    if dir == root && file == "opencode.jsonc" {
                        continue;
                    }
                    let other = read(dir.join(file), true)?;
                    if other.get("permission").is_some() || other.get("permissions").is_some() {
                        return Ok(true);
                    }
                }
            }
            Ok(false)
        }
        _ => Ok(false),
    }
}

fn receipt_path(data: &Path, root: &Path, agent: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(root.as_os_str().as_encoded_bytes());
    let key: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    data.join("board-permissions")
        .join(format!("{key}-{agent}.json"))
}

/// Remove this checkout's launch-only configuration before Git snapshots a worker result.
pub fn finish_worker(data: &Path, root: &Path) -> Result<bool, Error> {
    // A worker's startup block is a checkout overlay. Before keeping its work
    // restore the indexed block, preserving edits to the rest of each file.
    let mut removed = crate::plan::with_lock(root, |root| {
        let mut edits = Vec::new();
        for file in crate::plan::Plan::INSTRUCTIONS {
            let path = files::path(root, file)?;
            let Some(current) = files::optional(&path)? else {
                continue;
            };
            let start = "<!-- align52:project -->";
            let end = "<!-- /align52:project -->";
            if !current.lines().any(|line| line == start) {
                continue;
            }
            let mut cmd = std::process::Command::new("git");
            cmd.current_dir(root)
                .args(["-c", "core.fsmonitor=false", "show", &format!(":./{file}")])
                .stdin(std::process::Stdio::null());
            crate::sys::no_window(&mut cmd);
            let output = cmd.output().map_err(invalid)?;
            let indexed = String::from_utf8_lossy(&output.stdout);
            let block = indexed
                .lines()
                .skip_while(|line| *line != start)
                .skip(1)
                .take_while(|line| *line != end)
                .collect::<Vec<_>>()
                .join("\n");
            edits.push(files::managed_edit(
                root,
                file,
                start,
                end,
                (!block.is_empty()).then_some(block),
            )?);
        }
        let changed = edits.iter().any(|e| e.before != e.after);
        files::commit(&edits)?;
        Ok(changed)
    })?;
    for agent in [
        "claude",
        "codex",
        "opencode",
        "qwen",
        "droid",
        "cursor-agent",
    ] {
        if receipt_path(data, root, agent).is_file() {
            crate::plan::with_lock(root, |_| update(data, root, agent, false))?;
            removed = true;
        }
    }
    Ok(crate::agents::page_hooks::finish_worker(data, root)? || removed)
}

fn update(data: &Path, root: &Path, agent: &str, on: bool) -> Result<(), Error> {
    let rel = filename(agent).ok_or_else(|| invalid("unknown agent"))?;
    let ledger = receipt_path(data, root, agent);
    let old = files::optional(&ledger)?;
    if !on && old.is_none() {
        return Ok(());
    }
    let path = files::path(root, rel)?;
    let before = files::optional(&path)?;
    // A user may introduce a legacy restriction after a previous launch installed our rules.
    let on = on
        && (agent != "opencode"
            || Document::new(before.as_deref(), true)
                .value()
                .map_err(invalid)?
                .get("permission")
                .is_none());
    let mut receipt: Receipt = match &old {
        Some(text) => serde_json::from_str(text).map_err(invalid)?,
        None if on => Receipt {
            root: root.into(),
            agent: agent.into(),
            created: before.is_none(),
            additions: vec![],
            codex_block: None,
        },
        None => return Ok(()),
    };
    let after = if agent == "codex" {
        let block = codex_block();
        let text = before.as_deref().unwrap_or("");
        if on {
            if old.is_none() && text.contains("# align52:board") {
                return Ok(());
            }
            let previous = receipt.codex_block.replace(block.clone());
            if let Some(previous) = previous
                && previous != block
                && text.contains("# align52:board")
            {
                Some(format!("{block}{}", remove_codex_block(text, &previous)?))
            } else if text.contains(&block) {
                before.clone()
            } else if text.contains("# align52:board") {
                return Ok(());
            } else {
                Some(format!("{block}{text}"))
            }
        } else {
            before
                .as_ref()
                .map(|s| remove_codex_block(s, receipt.codex_block.as_deref().unwrap_or(&block)))
                .transpose()?
        }
    } else {
        let mut doc = Document::new(before.as_deref(), matches!(agent, "opencode" | "qwen"));
        if on {
            // Earlier releases recorded exceptions for the retired project CLI.
            // Remove only entries we inserted, using the original receipt.
            for addition in &receipt.additions {
                if retired_project_permission(addition) {
                    doc.remove(addition).map_err(invalid)?;
                }
            }
            receipt.additions.retain(|a| !retired_project_permission(a));
            install_json(agent, &mut doc, &mut receipt.additions)
                .map_err(|why| invalid(format!("{rel}: {why}")))?;
            if receipt.additions.is_empty() && old.is_none() {
                return Ok(());
            }
        } else if before.is_some() {
            for item in receipt.additions.iter().rev() {
                doc.remove(item).map_err(invalid)?;
            }
        }
        before
            .is_some()
            .then_some(())
            .or(on.then_some(()))
            .map(|_| doc.text)
    };
    let after = after.filter(|s| on || !receipt.created || !matches!(s.trim(), "" | "{}"));
    let saved = on.then(|| serde_json::to_string(&receipt).unwrap());
    // Each ignore block has its own owner. Removing one agent preserves every other agent and user line.
    let mark = format!("# align52:permissions:{agent}");
    let end = format!("# /align52:permissions:{agent}");
    let ignore = files::managed_edit(
        root,
        ".gitignore",
        &mark,
        &end,
        on.then(|| format!("/{rel}")),
    )?;
    let config = Replacement {
        path,
        before,
        after,
    };
    let owner = Replacement {
        path: ledger,
        before: old,
        after: saved,
    };
    // Persist ownership before installing a grant, and clear it last when removing one.
    if on {
        files::commit(&[owner, ignore, config])
    } else {
        files::commit(&[config, ignore, owner])
    }
}

pub fn remove_all(data: &Path) -> Result<(), Error> {
    let dir = data.join("board-permissions");
    if !dir.is_dir() {
        return Ok(());
    }
    let mut failures = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(invalid)? {
        let revoke = || -> Result<(), Error> {
            let path = entry.map_err(invalid)?.path();
            if path.extension().is_some_and(|x| x == "json") {
                let receipt: Receipt =
                    serde_json::from_slice(&std::fs::read(&path).map_err(invalid)?)
                        .map_err(invalid)?;
                // An unmounted project may come back; keep its receipt.
                if receipt.root.is_dir() {
                    crate::plan::with_lock(&receipt.root, |_| {
                        update(data, &receipt.root, &receipt.agent, false)
                    })?;
                }
            }
            Ok(())
        };
        if let Err(error) = revoke() {
            failures.push(error.message);
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(invalid(failures.join("\n")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn install_page_commands_and_narrow_help_probes() {
        let rules = codex_block();
        assert_eq!(
            rules
                .lines()
                .filter(|l| l.starts_with("prefix_rule"))
                .count(),
            11
        );
        for agent in ["claude", "opencode"] {
            let mut doc = Document::new(None, false);
            install_json(agent, &mut doc, &mut Vec::new()).unwrap();
            let value = doc.value().unwrap();
            let permissions = if agent == "claude" {
                &value["permissions"]["allow"]
            } else {
                &value["permissions"]
            };
            let rows = permissions.as_array().unwrap();
            let mut expected = Vec::new();
            for verb in [
                "show",
                "chosen",
                "built",
                "read",
                "still-true",
                "bin",
                "note",
            ] {
                assert!(rules.contains(&format!(r#"["align52","{verb}"]"#)));
                if agent == "claude" {
                    expected.push(json!(format!("Bash(align52 {verb} *)")));
                } else {
                    for resource in [format!("align52 {verb}"), format!("align52 {verb} *")] {
                        expected
                            .push(json!({"action":"shell", "resource":resource, "effect":"allow"}));
                    }
                }
            }
            for probe in PROBES {
                expected.push(if agent == "claude" {
                    json!(format!("Bash({probe})"))
                } else {
                    json!({"action":"shell", "resource":probe, "effect":"allow"})
                });
                let pattern: Vec<_> = probe.split_ascii_whitespace().collect();
                assert_eq!(
                    rules.contains(&format!("pattern={}", json!(pattern))),
                    *probe != "align52"
                );
            }
            assert_eq!(rows.len(), expected.len());
            assert!(expected.iter().all(|v| rows.contains(v)));
        }
    }

    #[test]
    fn four_command_receipts_upgrade_to_include_probes_and_uninstall_cleanly() {
        let dir = align52_test_folder::root();
        for agent in ["claude", "codex", "opencode"] {
            let root = dir.join(agent);
            let data = dir.join("service");
            let path = root.join(filename(agent).unwrap());
            let mut receipt = Receipt {
                root: root.clone(),
                agent: agent.into(),
                created: true,
                additions: vec![],
                codex_block: None,
            };
            let text = if agent == "codex" {
                let mut block = String::from("# align52:board\n");
                for verb in COMMANDS {
                    block.push_str(&format!(
                        "prefix_rule(pattern=[\"align52\",\"{verb}\"], decision=\"allow\")\n"
                    ));
                }
                block.push_str("# /align52:board\n");
                receipt.codex_block = Some(block.clone());
                block
            } else {
                let mut doc = Document::new(None, agent == "opencode");
                for verb in COMMANDS {
                    if agent == "claude" {
                        doc.insert(
                            &["permissions", "allow"],
                            json!(format!("Bash(align52 {verb} *)")),
                            true,
                            &mut receipt.additions,
                        )
                        .unwrap();
                    } else {
                        for resource in [format!("align52 {verb}"), format!("align52 {verb} *")] {
                            doc.insert(
                                &["permissions"],
                                json!({"action":"shell", "resource":resource, "effect":"allow"}),
                                true,
                                &mut receipt.additions,
                            )
                            .unwrap();
                        }
                    }
                }
                doc.text
            };
            let ledger = receipt_path(&data, &root, agent);
            for file in [&path, &ledger] {
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            }
            std::fs::write(&path, text).unwrap();
            std::fs::write(&ledger, serde_json::to_string(&receipt).unwrap()).unwrap();
            update(&data, &root, agent, true).unwrap();
            let installed = std::fs::read_to_string(&path).unwrap();
            for probe in ["--help", "which", "command", "still-true"] {
                assert!(installed.contains(probe), "{agent}: {probe}");
            }
            update(&data, &root, agent, false).unwrap();
            assert!(!path.exists() && !ledger.exists(), "{agent}");
        }
    }

    #[test]
    fn upgrading_permissions_removes_only_retired_entries_that_we_installed() {
        let dir = align52_test_folder::root();
        for agent in ["claude", "opencode", "codex"] {
            let root = dir.join(agent);
            let data = dir.join("service");
            update(&data, &root, agent, true).unwrap();
            let ledger = receipt_path(&data, &root, agent);
            let mut receipt: Receipt =
                serde_json::from_str(&std::fs::read_to_string(&ledger).unwrap()).unwrap();
            let file = root.join(filename(agent).unwrap());
            let mut text = std::fs::read_to_string(&file).unwrap();
            if agent == "codex" {
                let retired =
                    "prefix_rule(pattern=[\"align52\",\"project\",\"read\"], decision=\"allow\")\n";
                let old = codex_block()
                    .replace("# /align52:board", &format!("{retired}# /align52:board"));
                receipt.codex_block = Some(old.clone());
                text = old.replace("# /align52:board", "# personal note\n# /align52:board");
            } else {
                let mut doc = Document::new(Some(&text), agent == "opencode");
                let (path, old, personal): (&[&str], _, _) = if agent == "claude" {
                    (
                        &["permissions", "allow"],
                        json!("Bash(align52 project read *)"),
                        json!("Bash(align52 project personal *)"),
                    )
                } else {
                    (
                        &["permissions"],
                        json!({"action":"shell","resource":"align52 project read *","effect":"allow"}),
                        json!({"action":"shell","resource":"align52 project personal *","effect":"deny"}),
                    )
                };
                doc.insert(path, old, true, &mut receipt.additions).unwrap();
                doc.insert(path, personal, true, &mut Vec::new()).unwrap();
                text = doc.text;
            }
            std::fs::write(&ledger, serde_json::to_string(&receipt).unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
            update(&data, &root, agent, true).unwrap();
            let new = std::fs::read_to_string(&file).unwrap();
            assert!(new.contains("personal") && new.contains("still-true"));
            assert!(!new.contains("project read") && !new.contains(r#""project","read""#));
        }
    }

    #[test]
    fn removal_preserves_changes_inside_codex_markers() {
        let root = align52_test_folder::root();
        let data = root.join("service");
        update(&data, &root, "codex", true).unwrap();
        let rules = root.join(filename("codex").unwrap());
        let installed = std::fs::read_to_string(&rules).unwrap();
        let own = "prefix_rule(pattern=[\"ls\"], decision=\"prompt\")\n# keep this note\n";
        std::fs::write(
            &rules,
            installed.replace("# /align52:board", &format!("{own}# /align52:board")),
        )
        .unwrap();
        update(&data, &root, "codex", false).unwrap();
        assert_eq!(std::fs::read_to_string(rules).unwrap(), own);
    }

    #[test]
    fn foreign_settings_survive_two_starts_and_removal() {
        let dir = align52_test_folder::root();
        for agent in ["claude", "codex", "opencode"] {
            let root = dir.join(agent);
            let path = root.join(filename(agent).unwrap());
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let original = match agent {
                "codex" => "# existing rule\nprefix_rule(pattern=[\"ls\"], decision=\"prompt\")\n",
                "opencode" => {
                    "{// retain order\n\"unknown\":42,\"permissions\":[{\"action\":\"shell\",\"effect\":\"deny\",\"resource\":\"*\"},],}"
                }
                _ => {
                    "{\"unknown\":42,\"permissions\":{\"deny\":[\"Shell(*)\"],\"allow\":[\"personal\"]}}"
                }
            };
            std::fs::write(&path, original).unwrap();
            let data = dir.join("data");
            update(&data, &root, agent, true).unwrap();
            let first = std::fs::read_to_string(&path).unwrap();
            assert_ne!(first, original);
            update(&data, &root, agent, true).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), first);
            assert!(finish_worker(&data, &root).unwrap());
            assert!(!finish_worker(&data, &root).unwrap());
            assert!(!root.join(".gitignore").exists());
            assert_eq!(std::fs::read_to_string(path).unwrap(), original, "{agent}");
        }
    }
}
