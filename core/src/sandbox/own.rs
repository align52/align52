//! What Align52 itself puts into a sandbox's copy of the project (`.align52/`
//! board (restored by `Git::restore_sandbox_board`), guide, stylesheet and `.align52/.gitignore`), taken out of the copy again
//! once the sandbox has ended (`Manager::end`), so that its review, the count
//! of its changes and Keep hold only what the agent or the person changed there.
//!
//! Sandboxes exist only from this release on and never receive anything outside
//! `.align52/`, so settlement touches only `.align52/` and never alters or
//! deletes any file outside it.

use std::path::Path;

use crate::plan::files::{self, Replacement};
use crate::project_guide::{GITIGNORE_END, GITIGNORE_START};

/// The lines of `text` between `start` and `end`, as a marked block holds them (`files::managed_edit`); `None` when
/// `text` has no such block.
fn block_in(text: &str, start: &str, end: &str) -> Option<String> {
    let mut lines = text.lines().map(|line| line.trim_end_matches('\r'));
    lines.by_ref().find(|line| *line == start)?;
    let mut inside = Vec::new();
    for line in lines {
        if line == end {
            return Some(inside.join("\n"));
        }
        inside.push(line);
    }
    None
}

/// Takes Align52's own `.align52/` files out of the copy at `root`, putting back what `committed` says the file held in
/// the commit the copy started from (`None`: no such file). Files outside `.align52/` are never touched.
pub(super) fn take_out(
    _scratch: &Path,
    root: &Path,
    committed: &dyn Fn(&str) -> Option<String>,
) -> Result<(), String> {
    let mut failed = None;
    let mut note = |result: Result<(), align52_proto::Error>| {
        if let Err(why) = result {
            failed.get_or_insert(why.message);
        }
    };
    // The guide's files, which the guide's block in `.align52/.gitignore` names as Align52's, before that block goes.
    let guide = files::path(root, ".align52/.gitignore")
        .and_then(|path| files::optional(&path))
        .ok()
        .flatten()
        .is_some_and(|text| block_in(&text, GITIGNORE_START, GITIGNORE_END).is_some());
    if guide {
        for rel in [".align52/guide.md", ".align52/kit.css"] {
            if rel == ".align52/guide.md" && !crate::project_guide::generated(root, rel) {
                continue;
            }
            note((|| {
                let path = files::path(root, rel)?;
                let before = files::optional(&path)?;
                files::commit(&[Replacement {
                    path,
                    before,
                    after: committed(rel),
                }])
            })());
        }
    }
    note((|| {
        let Some(current) = files::optional(&files::path(root, ".align52/.gitignore")?)? else {
            return Ok(());
        };
        if !current
            .lines()
            .any(|line| line.trim_end_matches('\r') == GITIGNORE_START)
        {
            return Ok(());
        }
        let was = committed(".align52/.gitignore")
            .and_then(|text| block_in(&text, GITIGNORE_START, GITIGNORE_END));
        files::commit(&[files::managed_edit(
            root,
            ".align52/.gitignore",
            GITIGNORE_START,
            GITIGNORE_END,
            was,
        )?])
    })());
    failed.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isolate::Git;
    use crate::state::Worktree;
    use std::path::PathBuf;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args([
                "-c",
                "user.name=Proof",
                "-c",
                "user.email=proof@example.invalid",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    /// A project whose commit holds `files`, a sandbox's copy of it as `Manager::create` makes one, and what this
    /// release's core actually writes into the copy: only `.align52/`.
    fn copy(files: &[(&str, &str)]) -> (tempfile::TempDir, PathBuf, align52_proto::Workdir, Git) {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-qb", "main"]);
        for (file, text) in files {
            let dest = repo.join(file);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(dest, text).unwrap();
        }
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-qm", "base", "--allow-empty"]);
        let data = temp.path().join("data");
        let made = Git::sandbox(&data, &repo, "HEAD").unwrap();
        let w = made
            .prepare(
                &repo,
                &Worktree::New {
                    name: "123456789abc".into(),
                },
            )
            .unwrap();
        let work = Git::sandbox(&data, &repo, &w.base).unwrap();
        let root = Path::new(&w.path);
        crate::project_guide::install(root).unwrap();
        (temp, repo, w, work)
    }

    fn take(temp: &tempfile::TempDir, repo: &Path, w: &align52_proto::Workdir, work: &Git) {
        let committed = |rel: &str| work.committed(repo, &w.base, rel);
        take_out(&temp.path().join("scratch"), Path::new(&w.path), &committed).unwrap();
    }

    fn listed(work: &Git, repo: &Path, w: &align52_proto::Workdir) -> (Vec<String>, String) {
        let listed = work.list(repo, w, Some(None)).unwrap();
        (
            listed.files.into_iter().map(|f| f.path).collect(),
            String::from_utf8(listed.diff).unwrap(),
        )
    }

    /// Decision 1: a sandbox whose setup script creates `{}\n` in `.claude/settings.local.json`
    /// keeps it intact through settlement, review, change count, and Keep.
    #[test]
    fn sandbox_setup_script_creating_empty_claude_settings_keeps_it_through_review_and_keep() {
        // Explicit negation isolates the test from any machine-level global gitignore.
        let (temp, repo, w, work) = copy(&[
            ("README.md", "A project.\n"),
            (".gitignore", "!.claude/settings.local.json\n"),
        ]);
        let root = Path::new(&w.path);
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(root.join(".claude/settings.local.json"), "{}\n").unwrap();
        // Even an agent file containing marker examples or empty hooks stays untouched.
        std::fs::write(
            root.join("AGENTS.md"),
            "```md\n<!-- align52:project -->\nPersonal example.\n<!-- /align52:project -->\n```\n",
        )
        .unwrap();

        take(&temp, &repo, &w, &work);

        assert_eq!(
            std::fs::read_to_string(root.join(".claude/settings.local.json")).unwrap(),
            "{}\n"
        );
        assert!(!root.join(".align52/guide.md").exists());
        assert!(!root.join(".align52/kit.css").exists());
        assert!(!root.join(".align52/.gitignore").exists());

        let (files, _) = listed(&work, &repo, &w);
        assert_eq!(files, [".claude/settings.local.json", "AGENTS.md"]);
        let found = work.survey(&repo, &w).unwrap();
        assert_eq!(found.files, 2);
        assert!(!found.spare);

        assert!(work.keep(&repo, &w, "Sandbox (test)").is_ok());
        assert_eq!(
            git(&repo, &["show", "main:.claude/settings.local.json"]),
            "{}\n"
        );
        assert!(git(&repo, &["show", "main:AGENTS.md"]).contains("Personal example."));
    }

    /// The agent wrote a line in `CLAUDE.md`, a line in `.gitignore`, and a file of its own.
    /// Settlement removes only Align52's `.align52/` files, leaving only the agent's three files.
    #[test]
    fn a_sandboxs_review_its_count_and_keep_hold_only_the_agents_work() {
        let (temp, repo, w, work) = copy(&[
            ("CLAUDE.md", "The person's notes.\n"),
            (".gitignore", "/target\n"),
        ]);
        let root = Path::new(&w.path);
        let append = |file: &str, line: &str| {
            let text = std::fs::read_to_string(root.join(file)).unwrap();
            std::fs::write(root.join(file), format!("{text}{line}\n")).unwrap();
        };
        append("CLAUDE.md", "The agent's note.");
        append(".gitignore", "/agent-cache");
        std::fs::write(root.join("made.txt"), "Made by the agent.\n").unwrap();
        take(&temp, &repo, &w, &work);

        let (files, diff) = listed(&work, &repo, &w);
        assert_eq!(files, [".gitignore", "CLAUDE.md", "made.txt"]);
        assert!(
            diff.contains("+The agent's note.") && diff.contains("+/agent-cache"),
            "{diff}"
        );
        assert!(!diff.contains("align52"), "{diff}");
        let found = work.survey(&repo, &w).unwrap();
        assert_eq!((found.files, found.insertions, found.deletions), (3, 3, 0));
        assert!(!found.spare);

        assert!(work.keep(&repo, &w, "Sandbox (test)").is_ok());
        let kept = |file: &str| git(&repo, &["show", &format!("main:{file}")]);
        assert_eq!(
            kept("CLAUDE.md"),
            "The person's notes.\nThe agent's note.\n"
        );
        assert_eq!(kept(".gitignore"), "/target\n/agent-cache\n");
        assert_eq!(kept("made.txt"), "Made by the agent.\n");
        let tree = git(&repo, &["ls-tree", "-r", "--name-only", "main"]);
        assert_eq!(tree, ".gitignore\nCLAUDE.md\nmade.txt\n");
    }

    fn write_board_record(root: &Path) {
        let row =
            crate::plan::record::line("", "Terminal", "ended", "a terminal task", "session/test");
        files::commit(&[crate::plan::record::replacement(root, &row).unwrap()]).unwrap();
    }

    #[test]
    fn only_a_terminal_record_ends_without_a_review() {
        use super::super::{Manager, SandboxRecord, SandboxState};
        use align52_proto::{ProjectId, SandboxNetwork, Uuid, target::Runtime};
        let (temp, repo, w, work) = copy(&[("README.md", "Project\n")]);
        let root = PathBuf::from(&w.path);
        write_board_record(&root);
        let manager = Manager::new(temp.path().join("data"), PathBuf::new()).unwrap();
        let record = SandboxRecord {
            id: Uuid::new_v4(),
            name: "sandbox-test".into(),
            project_id: ProjectId::mint(),
            project_name: "Project".into(),
            repo: repo.clone(),
            workdir: w.clone(),
            image: "debian:bookworm".into(),
            runtime: Runtime::Docker,
            network: SandboxNetwork::None,
            container: "a52dev-test".into(),
            checks_each_address: false,
            proxy_container: None,
            refused_hosts: Vec::new(),
            internal_network: None,
            agent: None,
            title: None,
            state: SandboxState::Running,
            created: 1,
        };
        manager.store.lock().unwrap().sandboxes.push(record.clone());
        assert_eq!(work.survey(&repo, &w).unwrap().files, 0);
        assert!(manager.review_stopped(record.clone()).unwrap().is_none());
        assert!(manager.get(record.id).is_none());
        assert!(!root.exists());
    }

    #[test]
    fn board_files_neither_hide_project_edits_nor_follow_them_into_keep() {
        let board = ".align52/project/record/old.jsonl";
        let (temp, repo, w, work) = copy(&[(board, "original\n")]);
        let root = Path::new(&w.path);
        write_board_record(root);
        std::fs::write(root.join(board), "edited\n").unwrap();
        std::fs::write(root.join("feature.txt"), "feature\n").unwrap();
        take(&temp, &repo, &w, &work);
        let (files, patch) = listed(&work, &repo, &w);
        assert_eq!(files, ["feature.txt"]);
        assert!(!patch.contains(".align52"));
        assert_eq!(work.survey(&repo, &w).unwrap().files, 1);
        work.restore_sandbox_board(&repo, &w).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join(board)).unwrap(),
            "original\n"
        );
        // Even a record left by an older sandbox cannot be added by Keep.
        write_board_record(root);
        work.keep(&repo, &w, "Sandbox").unwrap();
        assert_eq!(
            git(&repo, &["ls-tree", "-r", "--name-only", "main"]),
            format!("{board}\nfeature.txt\n")
        );
        assert_eq!(
            git(&repo, &["show", &format!("main:{board}")]),
            "original\n"
        );
    }

    /// Nothing but Align52's `.align52/` wrote there: nothing is left to review, and the copy can go as it is.
    #[test]
    fn a_copy_only_align52_wrote_to_has_nothing_to_review() {
        let (temp, repo, w, work) = copy(&[("README.md", "A project.\n")]);
        take(&temp, &repo, &w, &work);
        assert_eq!(listed(&work, &repo, &w).0, Vec::<String>::new());
        let found = work.survey(&repo, &w).unwrap();
        assert_eq!(found.files, 0);
        assert!(found.spare);
        let root = Path::new(&w.path);
        for gone in [
            ".align52/guide.md",
            ".align52/kit.css",
            ".align52/.gitignore",
        ] {
            assert!(!root.join(gone).exists(), "{gone}");
        }
    }

    /// Committed blocks in `AGENTS.md`, `.gitignore`, and `.align52/.gitignore` stay as committed.
    #[test]
    fn committed_blocks_come_back_as_they_were() {
        let block = "<!-- align52:project -->\nAn older block.\n<!-- /align52:project -->\n";
        let ignore = "# align52:page-hooks:claude\n/.claude/settings.local.json\n# /align52:page-hooks:claude\n";
        let (temp, repo, w, work) = copy(&[
            ("AGENTS.md", &format!("Mine.\n{block}")),
            (".gitignore", ignore),
            (".align52/.gitignore", "/custom.tmp\n"),
        ]);
        take(&temp, &repo, &w, &work);
        assert_eq!(listed(&work, &repo, &w).0, Vec::<String>::new());
        let root = Path::new(&w.path);
        assert_eq!(
            std::fs::read_to_string(root.join("AGENTS.md")).unwrap(),
            format!("Mine.\n{block}")
        );
        assert_eq!(
            std::fs::read_to_string(root.join(".gitignore")).unwrap(),
            ignore
        );
        assert_eq!(
            std::fs::read_to_string(root.join(".align52/.gitignore")).unwrap(),
            "/custom.tmp\n"
        );
    }

    /// A `.align52/.gitignore` block whose closing marker the agent broke is left and reported.
    #[test]
    fn a_broken_block_stays_in_the_review() {
        let (temp, repo, w, work) = copy(&[]);
        let root = Path::new(&w.path);
        let text = std::fs::read_to_string(root.join(".align52/.gitignore")).unwrap();
        std::fs::write(
            root.join(".align52/.gitignore"),
            text.replace(GITIGNORE_END, ""),
        )
        .unwrap();
        let committed = |rel: &str| work.committed(&repo, &w.base, rel);
        assert!(take_out(&temp.path().join("scratch"), root, &committed).is_err());
        assert!(root.join(".align52/.gitignore").exists());
    }

    /// Item 8: a custom `.align52/guide.md` created in a sandbox survives
    /// settlement into review/Keep, while an untouched legacy generated
    /// `.align52/guide.md` is still recognized and removed.
    #[test]
    fn custom_guide_md_in_sandbox_survives_settlement_while_legacy_generated_goes() {
        // 1. Custom `.align52/guide.md` survives settlement.
        let (temp, repo, w, work) = copy(&[("README.md", "Hi\n")]);
        let root = Path::new(&w.path);
        assert!(!root.join(".align52/guide.md").exists());
        std::fs::write(
            root.join(".align52/guide.md"),
            "# My custom project notes\n",
        )
        .unwrap();
        take(&temp, &repo, &w, &work);
        assert_eq!(
            std::fs::read_to_string(root.join(".align52/guide.md")).unwrap(),
            "# My custom project notes\n"
        );
        let (files, _) = listed(&work, &repo, &w);
        assert_eq!(files, [".align52/guide.md"]);

        // 2. Untouched legacy generated `.align52/guide.md` is recognized and removed.
        let (temp2, repo2, w2, work2) = copy(&[("README.md", "Hi\n")]);
        let root2 = Path::new(&w2.path);
        std::fs::write(
            root2.join(".align52/guide.md"),
            crate::project_guide::guide(),
        )
        .unwrap();
        take(&temp2, &repo2, &w2, &work2);
        assert!(!root2.join(".align52/guide.md").exists());
        assert_eq!(listed(&work2, &repo2, &w2).0, Vec::<String>::new());
    }
}
