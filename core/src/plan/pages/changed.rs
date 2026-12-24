//! Only a reported write can be attributed to this session. Keep the clean
//! Git baseline by object id, so beginning a turn doesn't read the whole tree.
use super::*;
use std::process::Command;

#[derive(Default)]
pub(super) struct Baseline {
    git: bool,
    head: Option<String>,
    exceptions: BTreeMap<String, Option<String>>,
}

fn inside_git(root: &Path) -> bool {
    root.ancestors().any(|p| p.join(".git").exists())
}

pub(crate) fn git(root: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null());
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        cmd.env_remove(name);
    }
    crate::sys::no_window(&mut cmd);
    let output = cmd.output().ok()?;
    output.status.success().then_some(output.stdout)
}
fn project_file(root: &Path, name: &str) -> Option<PathBuf> {
    if name
        .split('/')
        .any(|p| matches!(p, ".align52" | ".git" | ".tasktap"))
    {
        return None;
    }
    files::path(root, name).ok()
}
fn digest(root: &Path, name: &str) -> Option<String> {
    file_digest(&project_file(root, name)?).ok()
}

impl Baseline {
    pub(super) fn take(root: &Path) -> Option<Self> {
        let mut baseline = Self::default();
        if inside_git(root) && git(root, &["rev-parse", "--is-inside-work-tree"]).is_some() {
            baseline.git = true;
            baseline.head = git(root, &["rev-parse", "--verify", "HEAD"])
                .and_then(|b| String::from_utf8(b).ok())
                .map(|s| s.trim().to_owned());
            let mut paths = git(root, &["ls-files", "-z", "--others", "--exclude-standard"])?;
            if let Some(head) = &baseline.head {
                paths.extend(git(
                    root,
                    &[
                        "diff",
                        "--no-ext-diff",
                        "--no-renames",
                        "--relative",
                        "--name-only",
                        "-z",
                        head,
                        "--",
                        ".",
                    ],
                )?);
            } else {
                paths.extend(git(root, &["ls-files", "-z", "--cached"])?);
            }
            for raw in paths.split(|&b| b == 0).filter(|p| !p.is_empty()) {
                let Ok(name) = std::str::from_utf8(raw) else {
                    continue;
                };
                baseline.exceptions.insert(name.into(), digest(root, name));
            }
        } else {
            let mut pending = vec![root.to_owned()];
            while let Some(dir) = pending.pop() {
                for entry in fs::read_dir(dir).ok()? {
                    let entry = entry.ok()?;
                    let path = entry.path();
                    let name = path
                        .strip_prefix(root)
                        .ok()?
                        .to_str()?
                        .replace(std::path::MAIN_SEPARATOR, "/");
                    if project_file(root, &name).is_none() {
                        continue;
                    }
                    let kind = entry.file_type().ok()?;
                    if kind.is_dir() {
                        pending.push(path);
                    } else if kind.is_file() {
                        baseline
                            .exceptions
                            .insert(name.clone(), digest(root, &name));
                    }
                }
            }
        }
        Some(baseline)
    }

    pub(super) fn changed_during_shell(&self, root: &Path) -> Vec<PathBuf> {
        let Some(now) = Self::take(root) else {
            return vec![];
        };
        let mut candidates: BTreeSet<_> = self
            .exceptions
            .keys()
            .chain(now.exceptions.keys())
            .cloned()
            .collect();
        if self.head == now.head {
            candidates.retain(|name| self.exceptions.get(name) != now.exceptions.get(name));
        } else {
            let paths = match &self.head {
                Some(head) => git(
                    root,
                    &[
                        "diff",
                        "--relative",
                        "--no-renames",
                        "--no-ext-diff",
                        "--name-only",
                        "-z",
                        head,
                        "--",
                        ".",
                    ],
                ),
                None => git(root, &["ls-files", "-z", "--cached"]),
            };
            if let Some(paths) = paths {
                candidates.extend(
                    paths
                        .split(|&b| b == 0)
                        .filter(|p| !p.is_empty())
                        .filter_map(|p| std::str::from_utf8(p).ok())
                        .map(str::to_owned),
                );
            }
        }
        candidates
            .into_iter()
            .map(|name| root.join(name))
            .filter(|p| self.changed(root, p).is_some())
            .collect()
    }
    pub(super) fn changed(&self, root: &Path, path: &Path) -> Option<String> {
        let name = path
            .strip_prefix(root)
            .ok()?
            .to_str()?
            .replace(std::path::MAIN_SEPARATOR, "/");
        project_file(root, &name)?;
        if self.git && git(root, &["check-ignore", "-q", "--", &name]).is_some() {
            return None;
        }
        let current = digest(root, &name);
        let before = match self.exceptions.get(&name) {
            Some(before) => before.clone(),
            None => self.head.as_ref().and_then(|head| {
                git(root, &["cat-file", "blob", &format!("{head}:./{name}")])
                    .map(|b| agreement::digest(&b))
            }),
        };
        if before == current {
            return None;
        }
        // A clean checkout can have different bytes from its blob (e.g. CRLF).
        // Git applies the project's conversion rules when comparing the two.
        if !self.exceptions.contains_key(&name)
            && before.is_some()
            && let Some(head) = &self.head
            && git(
                root,
                &["diff", "--quiet", "--no-ext-diff", head, "--", &name],
            )
            .is_some()
        {
            return None;
        }
        Some(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inside_git_finds_only_real_git_markers_and_plain_folders_stay_local() {
        let dir = tempfile::tempdir().unwrap();
        let plain = dir.path().join("plain");
        let nested = plain.join("sub");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("timer.ts"), "one\r\n").unwrap();
        assert!(!inside_git(&nested));
        let baseline = Baseline::take(&plain).unwrap();
        assert!(!baseline.git);
        assert_eq!(baseline.changed(&plain, &nested.join("timer.ts")), None);
        fs::write(nested.join("timer.ts"), "two\r\n").unwrap();
        assert_eq!(
            baseline
                .changed(&plain, &nested.join("timer.ts"))
                .as_deref(),
            Some("sub/timer.ts")
        );

        let repo = dir.path().join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(repo.join("src")).unwrap();
        assert!(inside_git(&repo.join("src")));

        let worktree = dir.path().join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), "gitdir: ../repo/.git/worktrees/w\n").unwrap();
        assert!(inside_git(&worktree));
    }
}
