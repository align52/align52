//! Remove project-local board command permissions written by earlier releases.
//! Ownership is kept in the service's data, outside the agent's checkout.
use crate::config_text::{Addition, Document};
use crate::plan::files::{self, Replacement};
use align52_proto::{Code, Error};
use serde::{Deserialize, Serialize};
use serde_json::json;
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

pub(crate) const AGENTS: &[&str] = &[
    "claude",
    "codex",
    "opencode",
    "qwen",
    "droid",
    "cursor-agent",
];

pub(crate) fn filename(agent: &str) -> Option<&'static str> {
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
pub(crate) struct Receipt {
    pub(crate) root: PathBuf,
    pub(crate) agent: String,
    pub(crate) created: bool,
    pub(crate) additions: Vec<Addition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) codex_block: Option<String>,
}

fn invalid(s: impl std::fmt::Display) -> Error {
    Error::new(
        Code::Invalid,
        format!("Could not update project command permissions: {s}"),
    )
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

fn receipt_path(data: &Path, root: &Path, agent: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(root.as_os_str().as_encoded_bytes());
    let key: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    data.join("board-permissions")
        .join(format!("{key}-{agent}.json"))
}

/// Read and validate Align52's board-permissions receipt for `agent` in the worktree at
/// `raw_root` (whose physical path is `real_root`). Fails closed on symlinks, corrupt
/// JSON, mismatched roots, or empty receipts.
pub(crate) fn read_receipt(
    data: &Path,
    raw_root: &Path,
    real_root: &Path,
    agent: &str,
) -> Result<Option<Receipt>, ()> {
    let dir = data.join("board-permissions");
    match dir.symlink_metadata() {
        Ok(m) if m.is_dir() => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(()),
    }
    let mut candidate = receipt_path(data, real_root, agent);
    if matches!(
        candidate.symlink_metadata(),
        Err(ref e) if e.kind() == std::io::ErrorKind::NotFound
    ) && raw_root != real_root
    {
        candidate = receipt_path(data, raw_root, agent);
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
    let valid_shape = if agent == "codex" {
        receipt.codex_block.as_ref().is_some_and(|b| !b.is_empty()) && receipt.additions.is_empty()
    } else {
        !receipt.additions.is_empty() && receipt.codex_block.is_none()
    };
    if !valid_shape {
        return Err(());
    }
    Ok(Some(receipt))
}

/// Remove any receipt-backed 4.0.x launch configuration before Git snapshots a
/// worker result, taking the checkout lock through `with_lock` unconditionally
/// (Decision E) so an interrupted board transaction is recovered or rejected
/// before Keep. Never strips or restores instruction blocks.
pub fn finish_worker(data: &Path, root: &Path) -> Result<bool, Error> {
    let had_pending = root.join(".align52/project/.pending-edit.json").exists();
    let mut removed = crate::plan::with_lock(root, |root| {
        let mut removed = had_pending;
        for agent in [
            "claude",
            "codex",
            "opencode",
            "qwen",
            "droid",
            "cursor-agent",
        ] {
            if receipt_path(data, root, agent).is_file() {
                remove_in_checkout(data, root, agent)?;
                removed = true;
            }
        }
        Ok(removed)
    })?;
    if crate::agents::page_hooks::finish_worker(data, root)? {
        removed = true;
    }
    Ok(removed)
}

fn remove_in_checkout(data: &Path, root: &Path, agent: &str) -> Result<(), Error> {
    let rel = filename(agent).ok_or_else(|| invalid("unknown agent"))?;
    let ledger = receipt_path(data, root, agent);
    let old = files::optional(&ledger)?;
    let Some(text) = &old else {
        return Ok(());
    };
    let path = files::path(root, rel)?;
    let before = files::optional(&path)?;
    let receipt: Receipt = serde_json::from_str(text).map_err(invalid)?;
    let after = if agent == "codex" {
        let block = codex_block();
        before
            .as_ref()
            .map(|s| remove_codex_block(s, receipt.codex_block.as_deref().unwrap_or(&block)))
            .transpose()?
    } else {
        let mut doc = Document::new(before.as_deref(), matches!(agent, "opencode" | "qwen"));
        if before.is_some() {
            for item in receipt.additions.iter().rev() {
                doc.remove(item).map_err(invalid)?;
            }
        }
        before.is_some().then_some(doc.text)
    };
    let after = after.filter(|s| !receipt.created || !matches!(s.trim(), "" | "{}"));
    // Each ignore block has its own owner. Removing one agent preserves every other agent and user line.
    let mark = format!("# align52:permissions:{agent}");
    let end = format!("# /align52:permissions:{agent}");
    let ignore = files::managed_edit(root, ".gitignore", &mark, &end, None)?;
    let config = Replacement {
        path,
        before,
        after,
    };
    let owner = Replacement {
        path: ledger,
        before: old,
        after: None,
    };
    files::commit(&[config, ignore, owner])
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
                        remove_in_checkout(data, &receipt.root, &receipt.agent)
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
pub(crate) fn install_for_test(data: &Path, root: &Path, agent: &str) -> Result<(), Error> {
    let Some(rel) = filename(agent) else {
        return Ok(());
    };
    let ledger = receipt_path(data, root, agent);
    let old = files::optional(&ledger)?;
    let path = files::path(root, rel)?;
    let before = files::optional(&path)?;
    let mut receipt = Receipt {
        root: root.into(),
        agent: agent.into(),
        created: before.is_none(),
        additions: vec![],
        codex_block: None,
    };
    let after = if agent == "codex" {
        let block = codex_block();
        let text = before.as_deref().unwrap_or("");
        receipt.codex_block = Some(block.clone());
        Some(format!("{block}{text}"))
    } else {
        let mut doc = Document::new(before.as_deref(), matches!(agent, "opencode" | "qwen"));
        for full in COMMANDS.iter().rev() {
            let command = format!("align52 {full}");
            if agent == "claude" {
                doc.insert(
                    &["permissions", "allow"],
                    json!(format!("Bash({command} *)")),
                    true,
                    &mut receipt.additions,
                )
                .map_err(invalid)?;
            } else if agent == "opencode" {
                for resource in [&command, &format!("{command} *")] {
                    doc.insert(
                        &["permissions"],
                        json!({"action":"shell", "resource":resource, "effect":"allow"}),
                        true,
                        &mut receipt.additions,
                    )
                    .map_err(invalid)?;
                }
            }
        }
        for probe in PROBES {
            if agent == "claude" {
                doc.insert(
                    &["permissions", "allow"],
                    json!(format!("Bash({probe})")),
                    true,
                    &mut receipt.additions,
                )
                .map_err(invalid)?;
            } else if agent == "opencode" {
                doc.insert(
                    &["permissions"],
                    json!({"action":"shell", "resource":probe, "effect":"allow"}),
                    true,
                    &mut receipt.additions,
                )
                .map_err(invalid)?;
            }
        }
        Some(doc.text)
    };
    let mark = format!("# align52:permissions:{agent}");
    let end = format!("# /align52:permissions:{agent}");
    let ignore = files::managed_edit(root, ".gitignore", &mark, &end, Some(format!("/{rel}")))?;
    let config = Replacement {
        path,
        before,
        after,
    };
    let owner = Replacement {
        path: ledger,
        before: old,
        after: Some(serde_json::to_string(&receipt).unwrap()),
    };
    files::commit(&[owner, ignore, config])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removal_preserves_changes_inside_codex_markers() {
        let root = align52_test_folder::root();
        let data = root.join("service");
        install_for_test(&data, &root, "codex").unwrap();
        let rules = root.join(filename("codex").unwrap());
        let installed = std::fs::read_to_string(&rules).unwrap();
        let own = "prefix_rule(pattern=[\"ls\"], decision=\"prompt\")\n# keep this note\n";
        std::fs::write(
            &rules,
            installed.replace("# /align52:board", &format!("{own}# /align52:board")),
        )
        .unwrap();
        remove_in_checkout(&data, &root, "codex").unwrap();
        assert_eq!(std::fs::read_to_string(rules).unwrap(), own);
    }

    #[test]
    fn foreign_settings_survive_removal() {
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
            install_for_test(&data, &root, agent).unwrap();
            assert_ne!(std::fs::read_to_string(&path).unwrap(), original);
            assert!(finish_worker(&data, &root).unwrap());
            assert!(!finish_worker(&data, &root).unwrap());
            assert!(!root.join(".gitignore").exists());
            assert_eq!(std::fs::read_to_string(path).unwrap(), original, "{agent}");
        }
    }

    /// Decision 2: a worker scaffold creating `AGENTS.md` with a fenced marker
    /// example (where `AGENTS.md` is not in the index) keeps it untouched on
    /// `finish_worker`.
    #[test]
    fn worker_scaffold_creating_agents_md_with_fenced_markers_keeps_it_on_finish_worker() {
        let dir = align52_test_folder::root();
        let repo = dir.join("worker");
        let data = dir.join("data");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        let run_git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "git {args:?}");
        };
        run_git(&["init", "-qb", "main"]);
        std::fs::write(repo.join("README.md"), "# Worker\n").unwrap();
        run_git(&["add", "README.md"]);
        run_git(&["commit", "-qm", "init"]);

        let scaffolded = "# Docs\n\n```markdown\n<!-- align52:project -->\nPersonal scaffold documentation.\n<!-- /align52:project -->\n```\n";
        std::fs::write(repo.join("AGENTS.md"), scaffolded).unwrap();

        assert!(!finish_worker(&data, &repo).unwrap());
        assert_eq!(
            std::fs::read_to_string(repo.join("AGENTS.md")).unwrap(),
            scaffolded
        );
    }

    /// Decision E (N2): `finish_worker` takes `with_lock` unconditionally even
    /// on a fresh installation with zero receipt directories, recovering a valid
    /// interrupted board transaction (returning `Ok(true)` so Keep refreshes Git
    /// status) and rejecting a malformed pending journal.
    #[test]
    fn finish_worker_recovers_and_rejects_pending_board_edits_without_receipts() {
        let dir = align52_test_folder::root();
        let data = dir.join("fresh-data");
        std::fs::create_dir_all(&data).unwrap();

        // Case 1: valid interrupted journal (receipt never published -> undo
        // restores the previous file bytes and removes `.pending-edit.json`).
        let repo_recover = dir.join("worker-recover");
        let project_dir = repo_recover.join(".align52/project");
        std::fs::create_dir_all(&project_dir).unwrap();
        let target = project_dir.join("pages.json");
        let before = "{\"pages\":[]}\n";
        let after = "{\"pages\":[\"incomplete\"]}\n";
        std::fs::write(&target, after).unwrap();
        let after_hash = crate::plan::file_digest(&target).unwrap();
        let journal = serde_json::json!({
            "receipt": "record/0001-never-published.jsonl",
            "receipt_in_project": false,
            "files": [{
                "name": "pages.json",
                "before": before,
                "after_hash": after_hash,
            }]
        });
        let pending_path = project_dir.join(".pending-edit.json");
        std::fs::write(&pending_path, journal.to_string()).unwrap();

        let refreshed = finish_worker(&data, &repo_recover).unwrap();
        assert!(
            refreshed,
            "finish_worker must return true when it recovered a pending edit so Keep refreshes Git status"
        );
        assert!(
            !pending_path.exists(),
            "recovered .pending-edit.json must be removed before Keep commits"
        );
        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            before,
            "interrupted edit must be rolled back to its saved before content"
        );

        // Case 2: malformed pending journal -> finish_worker returns Err so Keep
        // refuses to stage or commit the damaged state.
        let repo_bad = dir.join("worker-malformed");
        let bad_dir = repo_bad.join(".align52/project");
        std::fs::create_dir_all(&bad_dir).unwrap();
        std::fs::write(bad_dir.join(".pending-edit.json"), "{not-valid-json").unwrap();
        let err = finish_worker(&data, &repo_bad).unwrap_err();
        assert!(
            err.message.contains("Restore") || err.message.contains(".pending-edit.json"),
            "malformed pending journal must fail finish_worker: {err:?}"
        );
    }
}
