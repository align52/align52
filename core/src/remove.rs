//! `remote.remove`: Align52 taken off the environment this core serves (the calls' table offers it only to a core
//! that serves an environment). Without `apply` it says what would go and what stays; with it, the sessions end, the
//! core's own entries go, and the core ends once the answer is written. What goes is decided by `remove.sh`: only
//! entries the core made, each named there, no link followed, and no worktree with work kept nowhere else.
use crate::calls::{Cx, off_thread};
use align52_proto::{
    Code, Control, Error, ProjectKind, When,
    call::{self, Call as _},
    remote::{ProjectLeft, Removal, Remove},
};
use std::collections::{BTreeMap, BTreeSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("remove.sh");

/// What Align52 wrote into the projects' folders, which the removal leaves there, by project: the guide files in
/// `.align52/` and its block in AGENTS.md or CLAUDE.md, found in the folders of `roots`, and the page hooks and board
/// permissions its records in the data folder name. True besides when something could not be read, so that the list
/// is not all there is.
fn in_projects(data: &Path, roots: Option<&[PathBuf]>) -> (Vec<ProjectLeft>, bool) {
    #[derive(serde::Deserialize)]
    struct Record {
        root: PathBuf,
    }
    let mut unlisted = roots.is_none();
    let mut found = BTreeMap::<PathBuf, BTreeSet<&str>>::new();
    for root in roots.into_iter().flatten() {
        if root.join(".align52/guide.md").is_file() || root.join(".align52/kit.css").is_file() {
            found.entry(root.clone()).or_default().insert("guide");
        }
        for file in crate::plan::Plan::INSTRUCTIONS {
            match std::fs::read_to_string(root.join(file)) {
                Ok(text) if text.contains("<!-- align52:project -->") => {
                    found
                        .entry(root.clone())
                        .or_default()
                        .insert("instructions");
                }
                Err(e) if e.kind() != ErrorKind::NotFound => unlisted = true,
                _ => {}
            }
        }
    }
    for (folder, kind) in [
        ("page-hook-owners", "hooks"),
        ("board-permissions", "permissions"),
    ] {
        let entries = match std::fs::read_dir(data.join(folder)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => {
                unlisted = true;
                continue;
            }
        };
        for entry in entries {
            let Ok(path) = entry.map(|e| e.path()) else {
                unlisted = true;
                continue;
            };
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let record = std::fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice::<Record>(&b).ok());
            match record {
                Some(r) => {
                    found.entry(r.root).or_default().insert(kind);
                }
                None => unlisted = true,
            }
        }
    }
    let projects = found.into_iter().map(|(folder, kinds)| ProjectLeft {
        folder: folder.to_string_lossy().into_owned(),
        kinds: kinds.into_iter().map(String::from).collect(),
    });
    (projects.collect(), unlisted)
}

pub(crate) fn call(cx: &mut Cx, args: Remove) -> Option<Control> {
    let terminals = cx.core.terminals();
    let set = cx.core.terminals.identity();
    if args.apply {
        if args.expected_terminal_set.as_deref() != Some(set.as_str()) {
            let changed = "The running sessions changed. Look at what is removed again.";
            return Some(call::RemoteRemove::reply(
                cx.id,
                Err(Error::new(Code::Conflict, changed)),
            ));
        }
        crate::terminal::stop_all(cx.core);
    }
    let data = cx.core.terminals.data().to_owned();
    let apply = args.apply;
    // The projects' folders, for what Align52 wrote into them; none read means they cannot all be listed.
    let roots = crate::effects::read(cx.core, |tx| tx.projects())
        .ok()
        .map(|projects| {
            let folders = projects
                .into_iter()
                .filter(|p| p.kind == ProjectKind::Folder);
            folders.map(|p| PathBuf::from(p.folder)).collect::<Vec<_>>()
        });
    off_thread::<call::RemoteRemove, _>(
        cx,
        move || {
            // Read before the script removes the records of what Align52 wrote into projects.
            let (projects, projects_unlisted) = in_projects(&data, roots.as_deref());
            run(&data, apply).map(|found| Removal {
                projects,
                projects_unlisted,
                ..found
            })
        },
        move |core, found| {
            // Once applied the sessions were ended and nothing more is written to the data folder, so this core ends
            // whatever the removal managed; the next connection starts afresh.
            if apply {
                core.retire = Some(When::Now);
                core.events.notify_one();
            }
            let found = found?;
            Ok(Removal {
                applied: apply,
                terminals,
                terminal_set: Some(set),
                ..found
            })
        },
    )
}

fn run(data: &Path, apply: bool) -> Result<Removal, Error> {
    let failed = |why: &str| Error::new(Code::Failed, why);
    let out = std::process::Command::new("sh")
        .args([
            "-c",
            SCRIPT,
            "align52-remove",
            if apply { "apply" } else { "list" },
        ])
        .arg(data)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|_| failed("The environment could not run its removal."))?;
    match out.status.code() {
        Some(0) => Ok(parse(&String::from_utf8_lossy(&out.stdout))),
        Some(64 | 65) => Err(failed(
            "Align52 removes itself only from the folder its start made, and not when that folder is a link.",
        )),
        _ => Err(failed(
            "The environment could not finish its removal. Look at what is left before trying again.",
        )),
    }
}

/// The script's lines, one path each: GO or GONE goes, KEEP is a worktree with work, STAY or LEFT stays.
fn parse(text: &str) -> Removal {
    let mut found = Removal::default();
    for line in text.lines() {
        let Some((what, path)) = line.split_once(' ') else {
            continue;
        };
        let into = match what {
            "GO" | "GONE" => &mut found.remove,
            "KEEP" => &mut found.keep,
            "STAY" | "LEFT" => &mut found.left,
            _ => continue,
        };
        into.push(path.to_owned());
    }
    found
}

#[cfg(test)]
mod tests {
    #[test]
    fn what_stays_in_projects_is_listed_by_project_and_kind_and_an_unread_record_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let (data, project, other) = (
            dir.path().join("data"),
            dir.path().join("project"),
            dir.path().join("other"),
        );
        std::fs::create_dir_all(project.join(".align52")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(project.join(".align52/guide.md"), "guide").unwrap();
        std::fs::write(
            project.join("AGENTS.md"),
            "mine\n<!-- align52:project -->\nx\n<!-- /align52:project -->\n",
        )
        .unwrap();
        std::fs::write(other.join("CLAUDE.md"), "mine only\n").unwrap();
        std::fs::create_dir_all(data.join("page-hook-owners")).unwrap();
        std::fs::create_dir_all(data.join("board-permissions")).unwrap();
        let record = |root: &std::path::Path| {
            serde_json::json!({"root": root, "agent": "claude"}).to_string()
        };
        std::fs::write(
            data.join("page-hook-owners/a-claude.json"),
            record(&project),
        )
        .unwrap();
        std::fs::write(data.join("board-permissions/b-claude.json"), record(&other)).unwrap();
        let roots = [project.clone(), other.clone()];
        let (found, unlisted) = super::in_projects(&data, Some(&roots));
        let kinds = |p: &std::path::Path| {
            found
                .iter()
                .find(|l| l.folder == p.to_string_lossy())
                .map(|l| l.kinds.clone())
        };
        assert_eq!(kinds(&project).unwrap(), ["guide", "hooks", "instructions"]);
        assert_eq!(kinds(&other).unwrap(), ["permissions"]);
        assert!(!unlisted);
        std::fs::write(data.join("board-permissions/c-codex.json"), "not a record").unwrap();
        assert!(super::in_projects(&data, Some(&roots)).1);
        assert!(
            super::in_projects(&data, None).1,
            "projects that could not be read are not all listed"
        );
    }

    /// A terminal that ends during or after the removal would write its history and make the data folder again.
    #[test]
    fn once_align52_is_being_removed_no_history_is_written_and_nothing_starts() {
        let dir = tempfile::tempdir().unwrap();
        let mut terminals = crate::terminal::Terminals::new(dir.path()).unwrap();
        let id = align52_proto::TerminalId::mint();
        assert!(terminals.history_to_write(id).is_some());
        terminals.removing();
        assert_eq!(terminals.history_to_write(id), None);
        assert!(terminals.is_closing());
    }

    #[test]
    fn the_scripts_lines_become_what_goes_what_is_kept_and_what_stays() {
        let found = super::parse(
            "GONE /h/.local/share/align52/bin\nKEEP /h/.local/share/align52/worktrees/0123456789ab\n\
             STAY /h/.local/share/align52/notes.txt\nLEFT /h/.local/share/align52/core.db\nnoise\n",
        );
        assert_eq!(found.remove, ["/h/.local/share/align52/bin"]);
        assert_eq!(
            found.keep,
            ["/h/.local/share/align52/worktrees/0123456789ab"]
        );
        assert_eq!(
            found.left,
            [
                "/h/.local/share/align52/notes.txt",
                "/h/.local/share/align52/core.db"
            ]
        );
    }
}
