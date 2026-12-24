//! A record is the last file published for an action. Until it exists, each
//! participating project folder keeps the old text needed to undo a stopped writer.
use super::*;
use serde::{Deserialize, Serialize};

const JOURNAL: &str = ".pending-edit.json";

#[derive(Serialize, Deserialize)]
struct Journal {
    receipt: String,
    receipt_in_project: bool,
    files: Vec<Original>,
}

#[derive(Serialize, Deserialize)]
struct Original {
    name: String,
    before: Option<String>,
    after_hash: Option<String>,
}

fn hash(text: Option<&str>) -> Option<String> {
    text.map(|s| agreement::digest(s.as_bytes()))
}

fn file(root: &Path, name: &str) -> Result<PathBuf, Error> {
    files::valid_relative(name)?;
    files::path(root, &format!("{DIR}/{name}"))
}

pub(super) fn require_settled(root: &Path) -> Result<(), Error> {
    // Whether it is there, not its stamp: a system without file stamps
    // (Windows) has an unfinished edit all the same.
    match file(root, JOURNAL)?.symlink_metadata() {
        Ok(_) => Err(Error::new(Code::Busy, "A board edit is unfinished.")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(files::read_err(e)),
    }
}

pub(super) fn recover(project: &Path, root: &Path) -> Result<(), Error> {
    let journal = file(root, JOURNAL)?;
    let Some(raw) = files::optional(&journal)? else {
        return Ok(());
    };
    let pending: Journal = serde_json::from_str(&raw).map_err(|e| {
        Error::diagnostic(
            format!(
                "Restore {} from a backup and reopen the project.",
                journal.display()
            ),
            e,
        )
    })?;
    let owner = if pending.receipt_in_project {
        project
    } else {
        root
    };
    let receipt = file(owner, &pending.receipt)?;
    let cleanup = |path: &Path| match fs::remove_file(files::staged_name(path, &pending.receipt)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(files::write_err(e)),
    };
    // Release staged bytes before restoring old files, including on a full disk.
    cleanup(&receipt)?;
    for saved in &pending.files {
        let path = file(root, &saved.name)?;
        let staged = files::staged_name(&path, &pending.receipt);
        for displaced in [staged.clone(), staged.with_extension("previous")] {
            {
                let bytes = match fs::read(&displaced) {
                    Ok(bytes) => bytes,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(files::read_err(e)),
                };
                let digest = agreement::digest(&bytes);
                if Some(&digest) != saved.after_hash.as_ref()
                    && Some(&digest) != hash(saved.before.as_deref()).as_ref()
                {
                    // A crash after exchange may have left an outside edit at the
                    // staging name. Preserve those actual bytes before recovery.
                    let actual = match fs::read(&path) {
                        Ok(bytes) => Some(bytes),
                        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                        Err(e) => return Err(files::read_err(e)),
                    };
                    let candidate = actual.as_ref().map(|b| agreement::digest(b));
                    if candidate.is_none() || candidate == saved.after_hash {
                        let edit = files::Replacement {
                            path: path.clone(),
                            before: None,
                            after: actual.and_then(|b| String::from_utf8(b).ok()),
                        };
                        files::restore_displaced(&displaced, &edit)?;
                        files::remove_synced(&displaced)?;
                    } else {
                        fs::rename(
                            &displaced,
                            path.with_file_name(format!(
                                ".align52-recovered-{}",
                                BoardId::mint().uuid()
                            )),
                        )
                        .map_err(files::write_err)?;
                    }
                    files::sync_parent(&path)?;
                } else {
                    files::remove_synced(&displaced)?;
                }
            }
        }
    }
    if !receipt.try_exists().map_err(files::read_err)? {
        for saved in pending.files.into_iter().rev() {
            let path = file(root, &saved.name)?;
            // Binary content from an outside editor cannot match a text edit.
            let current = match fs::read(&path) {
                Ok(bytes) => match String::from_utf8(bytes) {
                    Ok(text) => Some(text),
                    Err(_) => continue,
                },
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(files::read_err(format!("{}: {e}", path.display()))),
            };
            // Someone may have saved the file in an editor after the crash.
            if current != saved.before && hash(current.as_deref()) == saved.after_hash {
                files::commit(&[files::Replacement {
                    path,
                    before: current,
                    after: saved.before,
                }])?;
            }
        }
    }
    files::remove_synced(&journal)
}

pub(super) fn commit(plan: &Plan, edits: &[files::Replacement]) -> Result<(), Error> {
    let disk = pages::compat::replacements(plan, edits)?;
    let edits = disk.as_deref().unwrap_or(edits);
    let mut extended;
    let edits = if let Some(receipt) = plan.remote_receipt()? {
        extended = edits.to_vec();
        extended.insert(extended.len().saturating_sub(1), receipt);
        &extended[..]
    } else {
        edits
    };
    let mut metered;
    let edits = if let Some(charge) = plan.quota_edit(edits)? {
        metered = edits.to_vec();
        metered.insert(metered.len().saturating_sub(1), charge);
        &metered[..]
    } else {
        edits
    };
    let Some(last) = edits.last() else {
        return Ok(());
    };
    let roots = [Some(plan.root.as_path())];
    let relative = |root: &Path, path: &Path| {
        path.strip_prefix(root.join(DIR))
            .ok()
            .and_then(Path::to_str)
            .map(|s| s.replace(std::path::MAIN_SEPARATOR, "/"))
    };
    let (owner, receipt) = roots
        .iter()
        .flatten()
        .find_map(|root| relative(root, &last.path).map(|name| (*root, name)))
        .ok_or_else(|| files::write_err("missing project record"))?;
    if last.before.is_some() || last.after.is_none() || !receipt.starts_with("record/") {
        return Err(files::write_err("the edit needs its record"));
    }
    let mut journals = Vec::new();
    for root in roots.into_iter().flatten() {
        let mut originals = Vec::new();
        for edit in edits
            .iter()
            .filter(|e| e.path != last.path && e.before != e.after)
        {
            if let Some(name) = relative(root, &edit.path) {
                originals.push(Original {
                    name,
                    before: edit.before.clone(),
                    after_hash: hash(edit.after.as_deref()),
                });
            }
        }
        if !originals.is_empty() {
            let pending = Journal {
                receipt: receipt.clone(),
                receipt_in_project: owner == plan.root,
                files: originals,
            };
            journals.push((
                root,
                file(root, JOURNAL)?,
                serde_json::to_vec(&pending).map_err(files::write_err)?,
            ));
        }
    }
    // Check the whole action before writing anything. Each rename checks its
    // own old value again in case an editor saved during preparation.
    for edit in edits {
        if files::optional(&edit.path)? != edit.before {
            return Err(conflict());
        }
    }
    for (_, path, data) in &journals {
        files::atomic(path, data)?;
    }
    let result = files::commit_for(edits, files::Publication::PlanEdit(&receipt));
    for (root, path, _) in journals {
        if result.is_ok() {
            files::remove_synced(&path)?;
        } else {
            recover(&plan.root, root)?;
        }
    }
    result
}
