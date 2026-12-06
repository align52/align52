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

fn git(root: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let output = Command::new("git")
        .current_dir(root)
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        .output()
        .ok()?;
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
        if git(root, &["rev-parse", "--is-inside-work-tree"]).is_some() {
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
