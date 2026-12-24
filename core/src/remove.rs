//! `remote.remove`: Align52 taken off the environment this core serves (the calls' table offers it only to a core
//! that serves an environment). Without `apply` it says what would go and what stays; with it, the sessions end, the
//! core's own entries go, and the core ends once the answer is written. What goes is decided by `remove.sh`: only
//! entries the core made, each named there, no link followed, and no worktree with work kept nowhere else.
use crate::agents::page_hooks;
use crate::board_permissions;
use crate::calls::{Cx, off_thread};
use crate::config_text::Document;
use crate::plan::files::{self, Replacement};
use align52_proto::{
    Code, Control, Error, ProjectKind, When,
    call::{self, Call as _},
    remote::{ProjectLeft, Removal, Remove},
};
use std::collections::{BTreeMap, BTreeSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("remove.sh");

#[cfg(target_os = "macos")]
fn is_macos_system_alias(path: &Path) -> bool {
    matches!(path.to_str(), Some("/var" | "/tmp" | "/etc"))
}

#[cfg(not(target_os = "macos"))]
fn is_macos_system_alias(_path: &Path) -> bool {
    false
}

/// Returns true if `path` or any non-system prefix component is a symlink, or
/// if `path` itself is not a real directory.
fn has_redirected_data_dir(path: &Path) -> bool {
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if is_macos_system_alias(&current) {
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return true;
        }
    }
    !path.symlink_metadata().is_ok_and(|m| m.is_dir())
}

/// Validates that `data` is `$HOME/.local/share/align52` and is a real,
/// non-symlink directory with no symlinked ancestors BEFORE stopping sessions
/// or running removal (review-3 R3).
fn validate_data_dir(home: Option<&Path>, data: &Path) -> Result<(), Error> {
    let failed = || {
        Error::new(
            Code::Failed,
            "Align52 removes itself only from the folder its start made, and not when that folder is a link.",
        )
    };
    let Some(home) = home else {
        return Err(failed());
    };
    #[cfg(unix)]
    if !home.is_absolute() {
        return Err(failed());
    }
    if data != home.join(".local/share/align52") {
        return Err(failed());
    }
    if has_redirected_data_dir(data) {
        return Err(failed());
    }
    Ok(())
}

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
    let worktrees = data.join("worktrees");
    let canonical_worktrees = std::fs::canonicalize(&worktrees).ok();
    let is_internal_worktree = |root: &Path| {
        root.starts_with(&worktrees)
            || canonical_worktrees
                .as_ref()
                .is_some_and(|w| root.starts_with(w))
    };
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
                Some(r) if !is_internal_worktree(&r.root) => {
                    found.entry(r.root).or_default().insert(kind);
                }
                Some(_) => {}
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
    let data = cx.core.terminals.data().to_owned();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if let Err(e) = validate_data_dir(home.as_deref(), &data) {
        return Some(call::RemoteRemove::reply(cx.id, Err(e)));
    }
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
            validate_data_dir(home.as_deref(), &data)?;
            // Read before the script removes the records of what Align52 wrote into projects.
            let (projects, projects_unlisted) = in_projects(&data, roots.as_deref());
            run_with_home(home.as_deref(), &data, apply).map(|found| Removal {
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

fn run_with_home(home: Option<&Path>, data: &Path, apply: bool) -> Result<Removal, Error> {
    let failed = |why: &str| Error::new(Code::Failed, why);
    validate_data_dir(home, data)?;
    let own_clean = prepare_own_worktrees(home, data, apply);

    // Remove verified unmodified `<data>/kit` files individually rather than `rm -rf` (review-3 R12).
    let kit_path = crate::project_guide::kit_plugin_dir(data);
    let kit_str = kit_path.to_string_lossy().into_owned();
    let kit_existed = kit_path.symlink_metadata().is_ok();
    let kit_clean_in_list = !apply
        && kit_existed
        && crate::project_guide::inspect_data_kit(data)
            .foreign_or_modified
            .is_empty();
    let mut pre_removed = Vec::new();
    if apply && kit_existed {
        let after = crate::project_guide::remove_data_kit_verified(data);
        if !after.exists {
            pre_removed.push(kit_str.clone());
        }
    }

    let mut cmd = std::process::Command::new("sh");
    cmd.args([
        "-c",
        SCRIPT,
        "align52-remove",
        if apply { "apply" } else { "list" },
    ])
    .arg(data);
    if !apply && !own_clean.is_empty() {
        cmd.arg(own_clean.join(" "));
    }
    cmd.stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(home) = home {
        cmd.env("HOME", home);
    }
    let out = cmd
        .output()
        .map_err(|_| failed("The environment could not run its removal."))?;
    let mut removal = match out.status.code() {
        Some(0) => parse(&String::from_utf8_lossy(&out.stdout)),
        Some(64 | 65) => {
            return Err(failed(
                "Align52 removes itself only from the folder its start made, and not when that folder is a link.",
            ));
        }
        _ => {
            return Err(failed(
                "The environment could not finish its removal. Look at what is left before trying again.",
            ));
        }
    };
    if kit_clean_in_list {
        removal.left.retain(|p| p != &kit_str);
        if !removal.remove.contains(&kit_str) {
            removal.remove.push(kit_str);
        }
        let data_str = data.to_string_lossy().into_owned();
        if removal.left.is_empty() && removal.keep.is_empty() && !removal.remove.contains(&data_str)
        {
            removal.remove.push(data_str);
        }
    }
    for path in pre_removed {
        if !removal.remove.contains(&path) {
            removal.remove.push(path);
        }
    }
    Ok(removal)
}

struct WorktreeReceipts {
    page_hooks: BTreeMap<&'static str, page_hooks::Receipt>,
    board_permissions: BTreeMap<&'static str, board_permissions::Receipt>,
}

struct WorktreePlan {
    edits: Vec<Replacement>,
    verified_rels: Vec<String>,
    clean_dirs: BTreeSet<PathBuf>,
    has_guide_dir: bool,
}

fn is_worktree_name(name: &str) -> bool {
    name.len() == 12 && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Inspects candidate worktrees under `$data/worktrees` whose only dirty entries in Git
/// are files Align52 itself wrote (verified byte for byte against the guide bytes,
/// board-permissions / page-hook-owner receipts, and managed blocks).
///
/// In `list` mode, nothing is modified or deleted on disk; returns the validated 12-hex
/// worktree names to pass as a preview verdict to `remove.sh`.
/// In `apply` mode, waits up to 10 s for any busy candidate worktree, re-verifies it,
/// strips only the verified Align52-owned files so `remove.sh` sees a clean worktree
/// without `--force`, and returns an empty verdict list.
fn prepare_own_worktrees(home: Option<&Path>, data: &Path, apply: bool) -> Vec<String> {
    let Some(home) = home else {
        return Vec::new();
    };
    #[cfg(unix)]
    if !home.is_absolute() {
        return Vec::new();
    }
    if data != home.join(".local/share/align52") {
        return Vec::new();
    }
    if !data.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Vec::new();
    }
    let Ok(real) = std::fs::canonicalize(data).map(crate::terminal::folder) else {
        return Vec::new();
    };
    let wt_dir = data.join("worktrees");
    if !wt_dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Vec::new();
    }
    let ceiling = real.join("worktrees");
    let Ok(entries) = std::fs::read_dir(&wt_dir) else {
        return Vec::new();
    };

    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !is_worktree_name(&name) {
            continue;
        }
        let raw_wt = entry.path();
        if !raw_wt.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let Ok(here) = std::fs::canonicalize(&raw_wt).map(crate::terminal::folder) else {
            continue;
        };
        if mounted(&here) {
            continue;
        }
        if plan_worktree_cleanup(data, &real, &ceiling, &raw_wt, &here).is_some() {
            candidates.push((name, raw_wt, here));
        }
    }

    if !apply {
        candidates.sort_by(|a, b| a.0.cmp(&b.0));
        return candidates.into_iter().map(|(name, _, _)| name).collect();
    }

    if candidates.is_empty() {
        return Vec::new();
    }

    // Sessions were just asked to end: give exiting processes in candidate worktrees up to
    // 10 s to leave, matching `remove.sh`, before modifying anything inside them.
    for _ in 0..10 {
        if !candidates.iter().any(|(_, _, here)| busy(here)) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }

    for (_, raw_wt, here) in candidates {
        if busy(&here) || mounted(&here) {
            continue;
        }
        let Some(plan) = plan_worktree_cleanup(data, &real, &ceiling, &raw_wt, &here) else {
            continue;
        };
        apply_worktree_plan(&here, &plan);
    }
    Vec::new()
}

fn apply_worktree_plan(here: &Path, plan: &WorktreePlan) {
    // Re-verify every target path is still a regular file reached through no symlinks.
    for rel in &plan.verified_rels {
        let Ok(path) = files::path(here, rel) else {
            return;
        };
        if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return;
        }
    }
    if files::commit(&plan.edits).is_err() {
        return;
    }
    // Remove only empty directories we created/own, deepest first, never following links.
    if plan.has_guide_dir {
        let guide_dir = here.join(".align52/guide");
        if guide_dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            let _ = std::fs::remove_dir(&guide_dir);
        }
    }
    let mut dirs: Vec<&PathBuf> = plan.clean_dirs.iter().collect();
    dirs.sort_by(|a, b| {
        b.components()
            .count()
            .cmp(&a.components().count())
            .then_with(|| b.cmp(a))
    });
    for dir in dirs {
        if dir != here && dir.starts_with(here) && dir.symlink_metadata().is_ok_and(|m| m.is_dir())
        {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

fn mounted(path: &Path) -> bool {
    let Ok(mountinfo) = std::fs::read("/proc/self/mountinfo") else {
        return false;
    };
    let mut esc = Vec::new();
    for &b in path.as_os_str().as_encoded_bytes() {
        match b {
            b'\\' => esc.extend_from_slice(b"\\134"),
            b' ' => esc.extend_from_slice(b"\\040"),
            b'\t' => esc.extend_from_slice(b"\\011"),
            b'\n' => esc.extend_from_slice(b"\\012"),
            _ => esc.push(b),
        }
    }
    let mut prefix = esc.clone();
    prefix.push(b'/');
    mountinfo.split(|&b| b == b'\n').any(|line| {
        line.split(|b| b.is_ascii_whitespace())
            .filter(|part| !part.is_empty())
            .nth(4)
            .is_some_and(|at| at == esc.as_slice() || at.starts_with(&prefix))
    })
}

fn busy(path: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return false;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(text) = name.to_str() else {
                continue;
            };
            if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            if let Ok(cwd) = std::fs::read_link(entry.path().join("cwd"))
                && (cwd == path || cwd.starts_with(path))
            {
                return true;
            }
        }
        false
    }
    #[cfg(target_os = "macos")]
    {
        crate::sys::in_use(path, &[]).unwrap_or(false)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = path;
        false
    }
}

fn safe_git_output(
    ceiling: &Path,
    cwd: &Path,
    filter_args: &[String],
    args: &[&str],
) -> Option<std::process::Output> {
    let mut cmd = std::process::Command::new("git");
    for var in [
        "CDPATH",
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_CONFIG_PARAMETERS",
        "GIT_CONFIG_COUNT",
        "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    ] {
        cmd.env_remove(var);
    }
    cmd.env("LC_ALL", "C")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_CEILING_DIRECTORIES", ceiling)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "core.pager=cat",
            "-c",
            "gc.auto=0",
            "-c",
            "maintenance.auto=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            "filter.lfs.process=",
            "-c",
            "filter.lfs.clean=",
            "-c",
            "filter.lfs.smudge=",
        ])
        .args(filter_args)
        .arg("-C")
        .arg(cwd)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::sys::no_window(&mut cmd);
    cmd.output().ok()
}

fn collect_filter_args(ceiling: &Path, here: &Path) -> Option<Vec<String>> {
    let out = safe_git_output(
        ceiling,
        here,
        &[],
        &[
            "config",
            "--includes",
            "--null",
            "--name-only",
            "--get-regexp",
            "^filter\\..*\\.(clean|smudge|process)$",
        ],
    )?;
    match out.status.code() {
        Some(1) => return Some(Vec::new()),
        Some(0) => {}
        _ => return None,
    }
    let mut args = Vec::new();
    for raw in out.stdout.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let key = std::str::from_utf8(raw).ok()?;
        if matches!(
            key,
            "filter.lfs.clean" | "filter.lfs.smudge" | "filter.lfs.process"
        ) {
            continue;
        }
        let rest = key.strip_prefix("filter.")?;
        let driver = rest
            .strip_suffix(".clean")
            .or_else(|| rest.strip_suffix(".smudge"))
            .or_else(|| rest.strip_suffix(".process"))?;
        if driver.is_empty()
            || driver.starts_with('.')
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return None;
        }
        args.push("-c".to_owned());
        args.push(format!("{key}="));
    }
    Some(args)
}

fn trim_newline(bytes: &[u8]) -> &[u8] {
    let bytes = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    bytes.strip_suffix(b"\r").unwrap_or(bytes)
}

#[cfg(unix)]
fn bytes_to_path(bytes: &[u8]) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(bytes)))
}

#[cfg(not(unix))]
fn bytes_to_path(bytes: &[u8]) -> Option<PathBuf> {
    std::str::from_utf8(bytes).ok().map(PathBuf::from)
}

fn validate_worktree_git(
    data: &Path,
    real: &Path,
    ceiling: &Path,
    raw_wt: &Path,
    here: &Path,
) -> Option<Vec<String>> {
    if !raw_wt
        .join(".git")
        .symlink_metadata()
        .is_ok_and(|m| m.is_file())
    {
        return None;
    }
    if !matches!(
        raw_wt.join(".gitmodules").symlink_metadata(),
        Err(e) if e.kind() == ErrorKind::NotFound
    ) {
        return None;
    }
    let top = safe_git_output(ceiling, here, &[], &["rev-parse", "--show-toplevel"])?;
    if !top.status.success() {
        return None;
    }
    let top = crate::terminal::folder(bytes_to_path(trim_newline(&top.stdout))?);
    if top != here {
        return None;
    }
    let own_out = safe_git_output(ceiling, here, &[], &["rev-parse", "--git-dir"])?;
    if !own_out.status.success() {
        return None;
    }
    let own_raw = bytes_to_path(trim_newline(&own_out.stdout))?;
    let own = crate::terminal::folder(
        std::fs::canonicalize(if own_raw.is_absolute() {
            own_raw
        } else {
            here.join(own_raw)
        })
        .ok()?,
    );
    let common_out = safe_git_output(ceiling, here, &[], &["rev-parse", "--git-common-dir"])?;
    if !common_out.status.success() {
        return None;
    }
    let common_raw = bytes_to_path(trim_newline(&common_out.stdout))?;
    let common = crate::terminal::folder(
        std::fs::canonicalize(if common_raw.is_absolute() {
            common_raw
        } else {
            here.join(common_raw)
        })
        .ok()?,
    );
    if own == common
        || !own
            .strip_prefix(&common)
            .is_ok_and(|rel| rel.starts_with("worktrees") && rel != Path::new("worktrees"))
    {
        return None;
    }
    let gitdir_file = own.join("gitdir");
    if !gitdir_file.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return None;
    }
    let rec_bytes = std::fs::read(&gitdir_file).ok()?;
    let rec_trimmed = trim_newline(&rec_bytes);
    let rec_parent_bytes = rec_trimmed.strip_suffix(b"/.git")?;
    let rec_parent = bytes_to_path(rec_parent_bytes)?;
    let rec_dir = crate::terminal::folder(
        std::fs::canonicalize(if rec_parent.is_absolute() {
            rec_parent
        } else {
            own.join(rec_parent)
        })
        .ok()?,
    );
    if rec_dir != here {
        return None;
    }
    if common.starts_with(real) || common.starts_with(data) {
        return None;
    }
    let filter_args = collect_filter_args(ceiling, here)?;
    let ahead = safe_git_output(
        ceiling,
        here,
        &filter_args,
        &[
            "rev-list",
            "-n",
            "1",
            "HEAD",
            "--not",
            "--exclude=align52/*",
            "--branches",
            "--remotes",
        ],
    )?;
    if !ahead.status.success() || !ahead.stdout.is_empty() {
        return None;
    }
    Some(filter_args)
}

fn load_receipts(data: &Path, raw_wt: &Path, here: &Path) -> Option<WorktreeReceipts> {
    let mut ph_map = BTreeMap::new();
    for &agent in page_hooks::AGENTS {
        if let Some(receipt) = page_hooks::read_receipt(data, raw_wt, here, agent).ok()? {
            ph_map.insert(agent, receipt);
        }
    }
    let mut bp_map = BTreeMap::new();
    for &agent in board_permissions::AGENTS {
        if let Some(receipt) = board_permissions::read_receipt(data, raw_wt, here, agent).ok()? {
            bp_map.insert(agent, receipt);
        }
    }
    Some(WorktreeReceipts {
        page_hooks: ph_map,
        board_permissions: bp_map,
    })
}

fn indexed_text(ceiling: &Path, here: &Path, filter_args: &[String], rel: &str) -> Option<String> {
    let out = safe_git_output(ceiling, here, filter_args, &["show", &format!(":./{rel}")])?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

fn find_managed_block(text: &str, start: &str, end: &str) -> Result<Option<(usize, usize)>, ()> {
    let mut pos = 0;
    let mut begin = None;
    let mut finish = None;
    for line in text.split_inclusive('\n') {
        let mark = line.trim_end_matches(['\n', '\r']);
        if mark == start {
            if begin.replace(pos).is_some() {
                return Err(());
            }
        } else if mark == end && finish.replace(pos + line.len()).is_some() {
            return Err(());
        }
        pos += line.len();
    }
    match (begin, finish) {
        (Some(a), Some(b)) if b > a => Ok(Some((a, b))),
        (None, None) => Ok(None),
        _ => Err(()),
    }
}

fn apply_managed_block_in_memory(
    original: &str,
    start: &str,
    end: &str,
    body: &str,
) -> Option<String> {
    let nl = if original.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let block = format!("{start}\n{body}\n{end}\n").replace('\n', nl);
    let mut out = original.to_owned();
    match find_managed_block(original, start, end).ok()? {
        Some((a, b)) => out.replace_range(a..b, &block),
        None => {
            if !out.is_empty() && !out.ends_with('\n') {
                out.insert_str(0, &block);
            } else {
                out.push_str(&block);
            }
        }
    }
    Some(out)
}

fn verify_gitignore_blocks(
    current: &str,
    baseline: Option<&str>,
    receipts: &WorktreeReceipts,
) -> bool {
    let base = baseline.unwrap_or("");
    if current == base {
        return false;
    }
    let nl = if base.contains("\r\n") { "\r\n" } else { "\n" };
    let mut allowed: Vec<(String, String, &'static str)> = Vec::new();
    for &agent in receipts.page_hooks.keys() {
        if let Some(rel) = page_hooks::location(agent) {
            allowed.push((
                format!("# align52:page-hooks:{agent}"),
                format!("# /align52:page-hooks:{agent}"),
                rel,
            ));
        }
    }
    for &agent in receipts.board_permissions.keys() {
        if let Some(rel) = board_permissions::filename(agent) {
            allowed.push((
                format!("# align52:permissions:{agent}"),
                format!("# /align52:permissions:{agent}"),
                rel,
            ));
        }
    }
    if allowed.is_empty() {
        return false;
    }
    let mut working = current.to_owned();
    for (start, end, rel) in &allowed {
        let Ok(cur_span) = find_managed_block(&working, start, end) else {
            return false;
        };
        let Ok(base_span) = find_managed_block(base, start, end) else {
            return false;
        };
        if let Some((a, b)) = cur_span {
            let expected_block = format!("{start}\n/{rel}\n{end}\n").replace('\n', nl);
            if working[a..b] != expected_block {
                return false;
            }
            let replacement = base_span.map_or("", |(ba, bb)| &base[ba..bb]);
            working.replace_range(a..b, replacement);
        }
    }
    working == base
}

fn verify_instruction_block(rel: &str, current: &str, baseline: Option<&str>) -> bool {
    let base = baseline.unwrap_or("");
    if current == base {
        return false;
    }
    let start = "<!-- align52:project -->";
    let end = "<!-- /align52:project -->";
    let nl = if base.contains("\r\n") { "\r\n" } else { "\n" };
    let Ok(Some((a, b))) = find_managed_block(current, start, end) else {
        return false;
    };
    let Ok(base_span) = find_managed_block(base, start, end) else {
        return false;
    };
    let block = &current[a..b];
    let head = format!("{start}{nl}");
    let tail = format!("{nl}{end}{nl}");
    let Some(body) = block
        .strip_prefix(&head)
        .and_then(|s| s.strip_suffix(&tail))
    else {
        return false;
    };
    if body.contains('\n') || body.contains('\r') || body.chars().any(char::is_control) {
        return false;
    }
    let expected_prefix = if rel == "CLAUDE.md" {
        format!(
            "{} {} Existing areas: ",
            crate::plan_runs::STANDING,
            crate::plan_runs::CLAUDE_BOARD
        )
    } else {
        format!("{} Existing areas: ", crate::plan_runs::STANDING)
    };
    let Some(areas) = body
        .strip_prefix(&expected_prefix)
        .and_then(|s| s.strip_suffix('.'))
    else {
        return false;
    };
    if areas.is_empty() {
        return false;
    }
    let mut restored = current.to_owned();
    let replacement = base_span.map_or("", |(ba, bb)| &base[ba..bb]);
    restored.replace_range(a..b, replacement);
    restored == base
}

fn verify_json_receipts(
    current: &str,
    baseline: Option<&str>,
    jsonc: bool,
    ph: Option<&page_hooks::Receipt>,
    bp: Option<&board_permissions::Receipt>,
) -> bool {
    let replay_order = |first_ph: bool| -> bool {
        let mut doc = Document::new(baseline, jsonc);
        let steps: &[bool] = if first_ph {
            &[true, false]
        } else {
            &[false, true]
        };
        for &is_ph in steps {
            if is_ph {
                if let Some(ph) = ph {
                    for a in ph.additions.iter().chain(&ph.shell_events) {
                        if doc.replay(a).is_err() {
                            return false;
                        }
                    }
                }
            } else if let Some(bp) = bp {
                for a in &bp.additions {
                    if doc.replay(a).is_err() {
                        return false;
                    }
                }
            }
        }
        if doc.text != current {
            return false;
        }
        // Reverse check: stripping the exact receipted additions returns the baseline byte for byte.
        let mut rev = Document::new(Some(current), jsonc);
        for &is_ph in steps.iter().rev() {
            if is_ph {
                if let Some(ph) = ph {
                    for a in ph
                        .shell_events
                        .iter()
                        .rev()
                        .chain(ph.additions.iter().rev())
                    {
                        if rev.remove(a).is_err() {
                            return false;
                        }
                    }
                }
            } else if let Some(bp) = bp {
                for a in bp.additions.iter().rev() {
                    if rev.remove(a).is_err() {
                        return false;
                    }
                }
            }
        }
        rev.text == baseline.unwrap_or("{}\n")
    };

    match (baseline.is_some(), ph, bp) {
        (false, Some(ph_r), None) => ph_r.created && replay_order(true),
        (false, None, Some(bp_r)) => bp_r.created && replay_order(false),
        (false, Some(ph_r), Some(bp_r)) => {
            if ph_r.created && !bp_r.created {
                replay_order(true)
            } else if bp_r.created && !ph_r.created {
                replay_order(false)
            } else {
                false
            }
        }
        (true, ph_opt, bp_opt) => {
            if ph_opt.is_some_and(|r| r.created) || bp_opt.is_some_and(|r| r.created) {
                return false;
            }
            replay_order(true) || (ph_opt.is_some() && bp_opt.is_some() && replay_order(false))
        }
        (false, None, None) => false,
    }
}

fn verify_agent_config(
    rel: &str,
    current: &str,
    baseline: Option<&str>,
    receipts: &WorktreeReceipts,
) -> bool {
    let ph_agent = page_hooks::AGENTS
        .iter()
        .copied()
        .find(|&a| page_hooks::location(a) == Some(rel));
    let bp_agent = board_permissions::AGENTS
        .iter()
        .copied()
        .find(|&a| board_permissions::filename(a) == Some(rel));
    if ph_agent.is_none() && bp_agent.is_none() {
        return false;
    }
    let ph = ph_agent.and_then(|a| receipts.page_hooks.get(a));
    let bp = bp_agent.and_then(|a| receipts.board_permissions.get(a));
    if ph.is_none() && bp.is_none() {
        return false;
    }
    if let Some(ph_r) = ph
        && let Some(plugin) = &ph_r.plugin
    {
        return bp.is_none() && baseline.is_none() && ph_r.created && current == plugin;
    }
    if let Some(bp_r) = bp
        && let Some(block) = &bp_r.codex_block
    {
        if ph.is_some() {
            return false;
        }
        return match baseline {
            None => bp_r.created && current == block,
            Some(base) => !bp_r.created && current == format!("{block}{base}"),
        };
    }
    let jsonc = matches!(bp_agent, Some("opencode" | "qwen"));
    verify_json_receipts(current, baseline, jsonc, ph, bp)
}

fn plan_worktree_cleanup(
    data: &Path,
    real: &Path,
    ceiling: &Path,
    raw_wt: &Path,
    here: &Path,
) -> Option<WorktreePlan> {
    let filter_args = validate_worktree_git(data, real, ceiling, raw_wt, here)?;
    let status = safe_git_output(
        ceiling,
        here,
        &filter_args,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignored",
            "--ignore-submodules=none",
        ],
    )?;
    if !status.status.success() || status.stdout.is_empty() {
        return None;
    }
    let receipts = load_receipts(data, raw_wt, here)?;

    let mut edits = Vec::new();
    let mut verified_rels = Vec::new();
    let mut clean_dirs = BTreeSet::new();
    let mut has_guide_dir = false;

    for row in status.stdout.split(|&b| b == 0) {
        if row.is_empty() {
            continue;
        }
        if row.len() < 4 || row[2] != b' ' {
            return None;
        }
        let xy = &row[..2];
        let tracked = match xy {
            b"!!" | b"??" => false,
            b" M" => true,
            _ => return None,
        };
        let rel = std::str::from_utf8(&row[3..]).ok()?;
        if rel.ends_with('/') {
            return None;
        }
        let path = files::path(here, rel).ok()?;
        if !path.symlink_metadata().ok()?.is_file() {
            return None;
        }
        let baseline = if tracked {
            Some(indexed_text(ceiling, here, &filter_args, rel)?)
        } else {
            None
        };
        let current = String::from_utf8(std::fs::read(&path).ok()?).ok()?;

        let after = match rel {
            ".align52/guide.md" | ".align52/kit.css" => {
                if tracked || !crate::project_guide::generated(here, rel) {
                    return None;
                }
                has_guide_dir = true;
                None
            }
            ".align52/.gitignore" => {
                if !tracked {
                    if !crate::project_guide::generated(here, rel) {
                        return None;
                    }
                    has_guide_dir = true;
                    None
                } else {
                    let base = baseline.as_deref()?;
                    let expected = apply_managed_block_in_memory(
                        base,
                        crate::project_guide::GITIGNORE_START,
                        crate::project_guide::GITIGNORE_END,
                        crate::project_guide::GITIGNORE_BODY,
                    )?;
                    if current != expected || current == base {
                        return None;
                    }
                    baseline
                }
            }
            ".gitignore" => {
                if !verify_gitignore_blocks(&current, baseline.as_deref(), &receipts) {
                    return None;
                }
                baseline
            }
            "AGENTS.md" | "CLAUDE.md" | "AGENTS.override.md" => {
                if !tracked && rel == "AGENTS.override.md" {
                    return None;
                }
                if !verify_instruction_block(rel, &current, baseline.as_deref()) {
                    return None;
                }
                baseline
            }
            _ => {
                if !verify_agent_config(rel, &current, baseline.as_deref(), &receipts) {
                    return None;
                }
                baseline
            }
        };

        if after.is_none() {
            let mut ancestor = path.parent();
            while let Some(dir) = ancestor {
                if dir == here || !dir.starts_with(here) {
                    break;
                }
                clean_dirs.insert(dir.to_path_buf());
                ancestor = dir.parent();
            }
        }
        verified_rels.push(rel.to_owned());
        edits.push(Replacement {
            path,
            before: Some(current),
            after,
        });
    }

    if edits.is_empty() {
        return None;
    }
    Some(WorktreePlan {
        edits,
        verified_rels,
        clean_dirs,
        has_guide_dir,
    })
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
        let worktree = data.join("worktrees/0123456789ab");
        std::fs::write(
            data.join("page-hook-owners/w-claude.json"),
            record(&worktree),
        )
        .unwrap();
        std::fs::write(
            data.join("board-permissions/w-claude.json"),
            record(&worktree),
        )
        .unwrap();
        let (with_wt, wt_unlisted) = super::in_projects(&data, Some(&roots));
        assert!(!wt_unlisted);
        assert!(
            !with_wt
                .iter()
                .any(|l| l.folder == worktree.to_string_lossy()),
            "internal worktrees under data/worktrees are not listed as projects"
        );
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

    /// Every git call in `remove.sh` disables fsmonitor, hooks, and filters during both list and apply.
    #[cfg(unix)]
    #[test]
    fn remove_script_disables_git_fsmonitor_hooks_and_filters() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".local/share/align52");
        let worktrees = data.join("worktrees");
        std::fs::create_dir_all(&worktrees).unwrap();
        let repo = home.path().join("repo");
        let git = |dir: &std::path::Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(dir)
                .env("GIT_AUTHOR_NAME", "Ada")
                .env("GIT_AUTHOR_EMAIL", "ada@example.com")
                .env("GIT_COMMITTER_NAME", "Ada")
                .env("GIT_COMMITTER_EMAIL", "ada@example.com")
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join(".gitattributes"), "* filter=evil\n").unwrap();
        std::fs::write(repo.join("a.txt"), "hello\n").unwrap();
        git(&repo, &["add", ".gitattributes", "a.txt"]);
        git(&repo, &["commit", "-qm", "init"]);
        let wt = worktrees.join("aaaaaaaaaaa1");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "align52/aaaaaaaaaaa1",
                wt.to_str().unwrap(),
                "main",
            ],
        );
        let mark_fsmon = home.path().join("fsmon-ran");
        let mark_proc = home.path().join("proc-ran");
        let mark_clean = home.path().join("clean-ran");
        git(
            &repo,
            &[
                "config",
                "core.fsmonitor",
                &format!("touch '{}' && false", mark_fsmon.display()),
            ],
        );
        git(
            &repo,
            &[
                "config",
                "filter.evil.process",
                &format!("touch '{}'", mark_proc.display()),
            ],
        );
        git(
            &repo,
            &[
                "config",
                "filter.evil.clean",
                &format!("touch '{}' && cat", mark_clean.display()),
            ],
        );
        // Bump mtime of tracked file so git status hashes it and would invoke filters.
        std::fs::write(wt.join("a.txt"), "hello\n").unwrap();

        for mode in ["list", "apply"] {
            let out = std::process::Command::new("sh")
                .args(["-c", super::SCRIPT, "align52-remove", mode])
                .arg(&data)
                .env("HOME", home.path())
                .output()
                .unwrap();
            assert!(out.status.success(), "{mode} failed");
            assert!(!mark_fsmon.exists(), "fsmonitor ran during {mode}");
            assert!(!mark_proc.exists(), "filter process ran during {mode}");
            assert!(!mark_clean.exists(), "filter clean ran during {mode}");
        }
        assert!(!wt.exists(), "clean worktree should be removed in apply");
    }

    /// `remove.sh` leaves `..`-traversing `~/.local/bin/align52` links untouched, refuses
    /// a spoofed worktree whose `.git` points at another clean worktree's record, and lists
    /// `..?*` files as `STAY`.
    #[cfg(unix)]
    #[test]
    fn remove_script_checks_link_traversal_worktree_gitdir_and_dotdot_entries() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".local/share/align52");
        let worktrees = data.join("worktrees");
        let bin_dir = home.path().join(".local/bin");
        std::fs::create_dir_all(data.join("bin/4.2.0+aaaaaaaaaaaa/0000")).unwrap();
        std::fs::create_dir_all(&worktrees).unwrap();
        std::fs::create_dir_all(&bin_dir).unwrap();
        let traversal = data.join("bin/../../../bin/true");
        let link = bin_dir.join("align52");
        std::os::unix::fs::symlink(&traversal, &link).unwrap();

        let repo = home.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |dir: &std::path::Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(dir)
                .env("GIT_AUTHOR_NAME", "Ada")
                .env("GIT_AUTHOR_EMAIL", "ada@example.com")
                .env("GIT_COMMITTER_NAME", "Ada")
                .env("GIT_COMMITTER_EMAIL", "ada@example.com")
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}");
        };
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "hello\n").unwrap();
        git(&repo, &["add", "a.txt"]);
        git(&repo, &["commit", "-qm", "init"]);
        let real_wt = worktrees.join("eeeeeeeeeee1");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "align52/eeeeeeeeeee1",
                real_wt.to_str().unwrap(),
                "main",
            ],
        );
        let spoof_wt = worktrees.join("eeeeeeeeeee2");
        std::fs::create_dir_all(&spoof_wt).unwrap();
        std::fs::copy(real_wt.join(".git"), spoof_wt.join(".git")).unwrap();
        std::fs::copy(real_wt.join("a.txt"), spoof_wt.join("a.txt")).unwrap();
        std::fs::write(data.join("..hidden"), "stay\n").unwrap();
        std::fs::write(worktrees.join("..hiddenwt"), "stay\n").unwrap();

        let list = std::process::Command::new("sh")
            .args(["-c", super::SCRIPT, "align52-remove", "list"])
            .arg(&data)
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(list.status.success());
        let listed = String::from_utf8_lossy(&list.stdout);
        assert!(
            !listed
                .lines()
                .any(|l| l == format!("GO {}", link.display())),
            "{listed}"
        );
        assert!(
            listed
                .lines()
                .any(|l| l == format!("KEEP {}", spoof_wt.display())),
            "{listed}"
        );
        assert!(
            listed
                .lines()
                .any(|l| l == format!("STAY {}", data.join("..hidden").display())),
            "{listed}"
        );
        assert!(
            listed
                .lines()
                .any(|l| l == format!("STAY {}", worktrees.join("..hiddenwt").display())),
            "{listed}"
        );

        let apply = std::process::Command::new("sh")
            .args(["-c", super::SCRIPT, "align52-remove", "apply"])
            .arg(&data)
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(apply.status.success());
        assert_eq!(std::fs::read_link(&link).unwrap(), traversal);
        assert!(spoof_wt.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn terminal_proof_sockets_are_listed_and_removed_like_proxy_sockets() {
        use std::os::unix::net::UnixListener;
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let data = dir.path().join(".local/share/align52");
        std::fs::create_dir_all(&data).unwrap();
        let sock = data.join("t-0123456789abcdef0123456789abcdef");
        let _listener = UnixListener::bind(&sock).unwrap();
        let listed = std::process::Command::new("sh")
            .env("HOME", dir.path())
            .args(["-c", super::SCRIPT, "align52-remove", "list"])
            .arg(&data)
            .output()
            .unwrap();
        assert!(listed.status.success());
        let parsed = super::parse(&String::from_utf8_lossy(&listed.stdout));
        assert!(parsed.remove.contains(&sock.to_string_lossy().into_owned()));
        assert!(!parsed.left.contains(&sock.to_string_lossy().into_owned()));
        let applied = std::process::Command::new("sh")
            .env("HOME", dir.path())
            .args(["-c", super::SCRIPT, "align52-remove", "apply"])
            .arg(&data)
            .output()
            .unwrap();
        assert!(applied.status.success());
        assert!(!sock.exists());
    }

    #[cfg(unix)]
    fn test_git(dir: &std::path::Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "Ada")
            .env("GIT_AUTHOR_EMAIL", "ada@example.com")
            .env("GIT_COMMITTER_NAME", "Ada")
            .env("GIT_COMMITTER_EMAIL", "ada@example.com")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} in {} failed: {}",
            args,
            dir.display(),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[cfg(unix)]
    fn setup_live_repo(home: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
        let data = home.join(".local/share/align52");
        let worktrees = data.join("worktrees");
        std::fs::create_dir_all(&worktrees).unwrap();
        let repo = home.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        test_git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "hello\n").unwrap();
        std::fs::write(repo.join(".gitignore"), ".env\n").unwrap();
        test_git(&repo, &["add", "a.txt", ".gitignore"]);
        test_git(&repo, &["commit", "-qm", "init"]);
        (data, repo)
    }

    #[cfg(unix)]
    fn add_worktree(
        repo: &std::path::Path,
        data: &std::path::Path,
        name: &str,
    ) -> std::path::PathBuf {
        let wt = data.join("worktrees").join(name);
        test_git(
            repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                &format!("align52/{name}"),
                wt.to_str().unwrap(),
                "main",
            ],
        );
        wt
    }

    #[cfg(unix)]
    fn install_live_session_files(
        data: &std::path::Path,
        wt: &std::path::Path,
        agent: &str,
        with_blocks: bool,
    ) {
        crate::plan::with_lock(wt, |dir| {
            crate::project_guide::install(dir)?;
            // Simulate an earlier 4.0.x session that also wrote `.align52/guide.md`.
            std::fs::write(dir.join(".align52/guide.md"), crate::project_guide::guide()).unwrap();
            if with_blocks {
                for file in ["AGENTS.md", "CLAUDE.md"] {
                    let body = if file == "CLAUDE.md" {
                        format!(
                            "{} {} Existing areas: none yet.",
                            crate::plan_runs::STANDING,
                            crate::plan_runs::CLAUDE_BOARD
                        )
                    } else {
                        format!("{} Existing areas: none yet.", crate::plan_runs::STANDING)
                    };
                    crate::plan::files::managed(
                        dir,
                        file,
                        "<!-- align52:project -->",
                        "<!-- /align52:project -->",
                        Some(body),
                    )?;
                }
            }
            crate::agents::page_hooks::install_for_test(
                data,
                dir,
                agent,
                align52_proto::BoardLevel::Mention,
                cfg!(windows),
            )?;
            crate::board_permissions::install_for_test(data, dir, agent)
        })
        .unwrap();
    }

    #[cfg(unix)]
    fn snapshot_tree(root: &std::path::Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
        let mut out = Vec::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(dir) = pending.pop() {
            let mut entries: Vec<_> = std::fs::read_dir(&dir)
                .unwrap()
                .map(|e| e.unwrap())
                .collect();
            entries.sort_by_key(|e| e.file_name());
            for entry in entries {
                let path = entry.path();
                let rel = path.strip_prefix(root).unwrap().to_path_buf();
                let meta = path.symlink_metadata().unwrap();
                if meta.is_symlink() {
                    let target = std::fs::read_link(&path)
                        .unwrap()
                        .as_os_str()
                        .as_encoded_bytes()
                        .to_vec();
                    out.push((rel, target));
                } else if meta.is_dir() {
                    out.push((rel, b"<dir>".to_vec()));
                    pending.push(path);
                } else {
                    out.push((rel, std::fs::read(&path).unwrap()));
                }
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// An untouched live-session worktree carrying Align52's own guide, board-permission,
    /// page-hook, ignore-block, and instruction-block files is listed as GO without deleting
    /// anything in preview and removed cleanly in apply.
    #[cfg(unix)]
    #[test]
    fn untouched_live_session_worktree_with_align52_own_files_goes() {
        let home = tempfile::tempdir().unwrap();
        let (data, repo) = setup_live_repo(home.path());
        // Tracked board pages inside .align52/project/ and tracked CLAUDE.md must not block removal.
        std::fs::create_dir_all(repo.join(".align52/project")).unwrap();
        std::fs::write(repo.join(".align52/project/index.md"), "# Board\n").unwrap();
        std::fs::write(repo.join("CLAUDE.md"), "Person notes.\n").unwrap();
        test_git(&repo, &["add", ".align52/project/index.md", "CLAUDE.md"]);
        test_git(&repo, &["commit", "-qm", "board and claude"]);

        let wt_claude = add_worktree(&repo, &data, "111111111111");
        install_live_session_files(&data, &wt_claude, "claude", true);

        // Runner / BoardLevel::Off style: only project_guide::install (plus empty .align52/guide/).
        let wt_guide = add_worktree(&repo, &data, "222222222222");
        crate::plan::folder_lock(&wt_guide, crate::project_guide::install).unwrap();
        std::fs::create_dir_all(wt_guide.join(".align52/guide")).unwrap();

        // Other agents Align52 configures at session start.
        let wt_codex = add_worktree(&repo, &data, "333333333333");
        install_live_session_files(&data, &wt_codex, "codex", false);
        let wt_opencode = add_worktree(&repo, &data, "444444444444");
        install_live_session_files(&data, &wt_opencode, "opencode", false);
        let wt_agy = add_worktree(&repo, &data, "555555555555");
        install_live_session_files(&data, &wt_agy, "agy", false);
        let wt_pi = add_worktree(&repo, &data, "666666666666");
        install_live_session_files(&data, &wt_pi, "pi", false);

        let all = [
            &wt_claude,
            &wt_guide,
            &wt_codex,
            &wt_opencode,
            &wt_agy,
            &wt_pi,
        ];
        let before = snapshot_tree(&data);

        let listed = super::run_with_home(Some(home.path()), &data, false).unwrap();
        assert_eq!(
            snapshot_tree(&data),
            before,
            "preview list must not delete or modify anything on disk"
        );
        assert!(listed.keep.is_empty(), "keep={:?}", listed.keep);
        assert!(listed.left.is_empty(), "left={:?}", listed.left);
        for wt in all {
            let s = wt.to_string_lossy().into_owned();
            assert!(
                listed.remove.contains(&s),
                "expected {s} in list remove={:?}",
                listed.remove
            );
        }
        assert!(
            listed.remove.contains(&data.to_string_lossy().into_owned()),
            "when every worktree goes, preview must also list data folder as GO: {:?}",
            listed.remove
        );

        let applied = super::run_with_home(Some(home.path()), &data, true).unwrap();
        assert!(applied.keep.is_empty(), "keep={:?}", applied.keep);
        assert!(applied.left.is_empty(), "left={:?}", applied.left);
        for wt in all {
            let s = wt.to_string_lossy().into_owned();
            assert!(
                applied.remove.contains(&s),
                "expected {s} in apply remove={:?}",
                applied.remove
            );
            assert!(!wt.exists(), "{s} should be removed");
        }
        assert!(!data.exists(), "data folder should be removed when empty");
        let wt_list = test_git(&repo, &["worktree", "list"]);
        for name in [
            "111111111111",
            "222222222222",
            "333333333333",
            "444444444444",
            "555555555555",
            "666666666666",
        ] {
            assert!(!wt_list.contains(name), "worktree {name} not pruned");
        }
    }

    /// Extra files under `.align52/`, edited or unreceipted `.claude/settings.local.json`,
    /// personal untracked/ignored files, and unkept commits keep their worktrees untouched.
    #[cfg(unix)]
    #[test]
    fn person_files_edits_and_unreceipted_configs_keep_the_worktree() {
        let home = tempfile::tempdir().unwrap();
        let (data, repo) = setup_live_repo(home.path());

        // 1. Extra file of the person's under .align52/
        let wt_extra_a52 = add_worktree(&repo, &data, "aaaaaaaaaaa1");
        install_live_session_files(&data, &wt_extra_a52, "claude", true);
        std::fs::create_dir_all(wt_extra_a52.join(".align52/drafts")).unwrap();
        std::fs::write(wt_extra_a52.join(".align52/drafts/idea.md"), "my draft\n").unwrap();

        // 2. Edited .claude/settings.local.json (added a personal permission)
        let wt_edited_claude = add_worktree(&repo, &data, "aaaaaaaaaaa2");
        install_live_session_files(&data, &wt_edited_claude, "claude", true);
        let settings = wt_edited_claude.join(".claude/settings.local.json");
        let original = std::fs::read_to_string(&settings).unwrap();
        let mut doc = crate::config_text::Document::new(Some(&original), false);
        doc.insert(
            &["permissions", "allow"],
            serde_json::json!("Bash(git status)"),
            true,
            &mut Vec::new(),
        )
        .unwrap();
        std::fs::write(&settings, &doc.text).unwrap();

        // 3. Re-formatted .claude/settings.local.json (not byte for byte what Align52 wrote)
        let wt_reformatted = add_worktree(&repo, &data, "aaaaaaaaaaa3");
        install_live_session_files(&data, &wt_reformatted, "claude", false);
        let raw_settings =
            std::fs::read_to_string(wt_reformatted.join(".claude/settings.local.json")).unwrap();
        std::fs::write(
            wt_reformatted.join(".claude/settings.local.json"),
            format!("{raw_settings} "),
        )
        .unwrap();

        // 4. Unreceipted .claude/settings.local.json (exact bytes copied from another worktree, no receipt)
        let wt_unreceipted = add_worktree(&repo, &data, "aaaaaaaaaaa4");
        crate::plan::folder_lock(&wt_unreceipted, crate::project_guide::install).unwrap();
        std::fs::create_dir_all(wt_unreceipted.join(".claude")).unwrap();
        std::fs::write(
            wt_unreceipted.join(".claude/settings.local.json"),
            &raw_settings,
        )
        .unwrap();

        // 5. Person's own untracked file beside Align52's files
        let wt_untracked = add_worktree(&repo, &data, "aaaaaaaaaaa5");
        install_live_session_files(&data, &wt_untracked, "claude", true);
        std::fs::write(wt_untracked.join("notes.txt"), "keep me\n").unwrap();

        // 6. Edited .align52/guide.md
        let wt_edited_guide = add_worktree(&repo, &data, "aaaaaaaaaaa6");
        install_live_session_files(&data, &wt_edited_guide, "claude", false);
        let mut guide = std::fs::read_to_string(wt_edited_guide.join(".align52/guide.md")).unwrap();
        guide.push_str("\nMy own note.\n");
        std::fs::write(wt_edited_guide.join(".align52/guide.md"), guide).unwrap();

        // 7. Untouched Align52 files PLUS a commit ahead on align52/* branch
        let wt_ahead = add_worktree(&repo, &data, "aaaaaaaaaaa7");
        std::fs::write(wt_ahead.join("committed.txt"), "work\n").unwrap();
        test_git(&wt_ahead, &["add", "committed.txt"]);
        test_git(&wt_ahead, &["commit", "-qm", "local work"]);
        install_live_session_files(&data, &wt_ahead, "claude", true);

        // 8. Strange filename with spaces and newline beside Align52's files
        let wt_weird = add_worktree(&repo, &data, "aaaaaaaaaaa8");
        install_live_session_files(&data, &wt_weird, "claude", false);
        std::fs::write(wt_weird.join(".align52/my\nweird file.txt"), "keep\n").unwrap();

        let kept_all = [
            &wt_extra_a52,
            &wt_edited_claude,
            &wt_reformatted,
            &wt_unreceipted,
            &wt_untracked,
            &wt_edited_guide,
            &wt_ahead,
            &wt_weird,
        ];
        let snapshots_before: Vec<_> = kept_all.iter().map(|w| snapshot_tree(w)).collect();

        let listed = super::run_with_home(Some(home.path()), &data, false).unwrap();
        for wt in kept_all {
            let s = wt.to_string_lossy().into_owned();
            assert!(
                listed.keep.contains(&s),
                "expected {s} in list keep={:?}",
                listed.keep
            );
            assert!(
                !listed.remove.contains(&s),
                "{s} must not be in list remove={:?}",
                listed.remove
            );
        }

        let applied = super::run_with_home(Some(home.path()), &data, true).unwrap();
        for (wt, before) in kept_all.iter().zip(&snapshots_before) {
            let s = wt.to_string_lossy().into_owned();
            assert!(
                applied.keep.contains(&s),
                "expected {s} in apply keep={:?}",
                applied.keep
            );
            assert!(wt.is_dir(), "{s} must remain on disk");
            assert_eq!(
                &snapshot_tree(wt),
                before,
                "kept worktree {s} must remain completely untouched"
            );
        }
    }

    /// A symlink named like one of Align52's own files or folders keeps the worktree
    /// and never deletes or follows the target.
    #[cfg(unix)]
    #[test]
    fn symlink_named_like_align52_file_keeps_the_worktree() {
        let home = tempfile::tempdir().unwrap();
        let (data, repo) = setup_live_repo(home.path());
        let precious = home.path().join("precious");
        std::fs::create_dir_all(&precious).unwrap();

        // 1. .align52/guide.md is a symlink to a file with the exact generated guide bytes.
        let guide_target = precious.join("guide.md");
        std::fs::write(&guide_target, crate::project_guide::guide()).unwrap();
        let wt_link_guide = add_worktree(&repo, &data, "bbbbbbbbbbb1");
        install_live_session_files(&data, &wt_link_guide, "claude", false);
        std::fs::remove_file(wt_link_guide.join(".align52/guide.md")).unwrap();
        std::os::unix::fs::symlink(&guide_target, wt_link_guide.join(".align52/guide.md")).unwrap();

        // 2. .claude/settings.local.json is a symlink to a file with the exact receipted bytes.
        let wt_link_claude = add_worktree(&repo, &data, "bbbbbbbbbbb2");
        install_live_session_files(&data, &wt_link_claude, "claude", false);
        let settings_target = precious.join("settings.local.json");
        std::fs::copy(
            wt_link_claude.join(".claude/settings.local.json"),
            &settings_target,
        )
        .unwrap();
        std::fs::remove_file(wt_link_claude.join(".claude/settings.local.json")).unwrap();
        std::os::unix::fs::symlink(
            &settings_target,
            wt_link_claude.join(".claude/settings.local.json"),
        )
        .unwrap();

        // 3. .align52 itself is a symlink to a directory holding the exact generated files.
        let a52_target = precious.join("a52-dir");
        std::fs::create_dir_all(&a52_target).unwrap();
        crate::project_guide::install(&precious).unwrap();
        let wt_link_dir = add_worktree(&repo, &data, "bbbbbbbbbbb3");
        std::os::unix::fs::symlink(precious.join(".align52"), wt_link_dir.join(".align52"))
            .unwrap();

        // 4. .claude itself is a symlink to a directory holding the exact receipted file.
        let wt_link_claude_dir = add_worktree(&repo, &data, "bbbbbbbbbbb4");
        install_live_session_files(&data, &wt_link_claude_dir, "claude", false);
        let claude_target = precious.join("claude-dir");
        std::fs::create_dir_all(&claude_target).unwrap();
        std::fs::copy(
            wt_link_claude_dir.join(".claude/settings.local.json"),
            claude_target.join("settings.local.json"),
        )
        .unwrap();
        std::fs::remove_dir_all(wt_link_claude_dir.join(".claude")).unwrap();
        std::os::unix::fs::symlink(&claude_target, wt_link_claude_dir.join(".claude")).unwrap();

        let all = [
            &wt_link_guide,
            &wt_link_claude,
            &wt_link_dir,
            &wt_link_claude_dir,
        ];
        let listed = super::run_with_home(Some(home.path()), &data, false).unwrap();
        for wt in all {
            let s = wt.to_string_lossy().into_owned();
            assert!(listed.keep.contains(&s), "list keep={:?}", listed.keep);
            assert!(!listed.remove.contains(&s));
        }

        let applied = super::run_with_home(Some(home.path()), &data, true).unwrap();
        for wt in all {
            let s = wt.to_string_lossy().into_owned();
            assert!(applied.keep.contains(&s), "apply keep={:?}", applied.keep);
            assert!(wt.is_dir());
        }
        assert!(guide_target.is_file());
        assert!(settings_target.is_file());
        assert!(precious.join(".align52/kit.css").is_file());
        assert!(claude_target.join("settings.local.json").is_file());
        assert!(
            wt_link_guide
                .join(".align52/guide.md")
                .symlink_metadata()
                .unwrap()
                .is_symlink()
        );
        assert!(
            wt_link_claude
                .join(".claude/settings.local.json")
                .symlink_metadata()
                .unwrap()
                .is_symlink()
        );
    }

    /// Hostile repo git config (fsmonitor, hooks, custom filters) never runs during own-file
    /// inspection or cleanup, and spoofed worktrees with Align52's own files still stay KEEP.
    #[cfg(unix)]
    #[test]
    fn hostile_repo_and_spoofed_worktree_with_own_files_stay_safe() {
        let home = tempfile::tempdir().unwrap();
        let (data, repo) = setup_live_repo(home.path());
        std::fs::write(repo.join(".gitattributes"), "* filter=evil\n").unwrap();
        test_git(&repo, &["add", ".gitattributes"]);
        test_git(&repo, &["commit", "-qm", "attrs"]);

        let wt_real = add_worktree(&repo, &data, "ccccccccccc1");
        install_live_session_files(&data, &wt_real, "claude", false);

        // Spoofed worktree copying real worktree's .git + files.
        let wt_spoof = data.join("worktrees/ccccccccccc2");
        std::fs::create_dir_all(&wt_spoof).unwrap();
        std::fs::copy(wt_real.join(".git"), wt_spoof.join(".git")).unwrap();
        std::fs::copy(wt_real.join("a.txt"), wt_spoof.join("a.txt")).unwrap();
        std::fs::copy(wt_real.join(".gitignore"), wt_spoof.join(".gitignore")).unwrap();
        std::fs::copy(
            wt_real.join(".gitattributes"),
            wt_spoof.join(".gitattributes"),
        )
        .unwrap();
        crate::project_guide::install(&wt_spoof).unwrap();

        let mark_fsmon = home.path().join("fsmon-ran");
        let mark_proc = home.path().join("proc-ran");
        let mark_clean = home.path().join("clean-ran");
        test_git(
            &repo,
            &[
                "config",
                "core.fsmonitor",
                &format!("touch '{}' && false", mark_fsmon.display()),
            ],
        );
        test_git(
            &repo,
            &[
                "config",
                "filter.evil.process",
                &format!("touch '{}'", mark_proc.display()),
            ],
        );
        test_git(
            &repo,
            &[
                "config",
                "filter.evil.clean",
                &format!("touch '{}' && cat", mark_clean.display()),
            ],
        );
        // Bump mtime of tracked file so git status hashes it and would invoke filters.
        std::fs::write(wt_real.join("a.txt"), "hello\n").unwrap();

        let listed = super::run_with_home(Some(home.path()), &data, false).unwrap();
        assert!(!mark_fsmon.exists());
        assert!(!mark_proc.exists());
        assert!(!mark_clean.exists());
        assert!(
            listed
                .remove
                .contains(&wt_real.to_string_lossy().into_owned()),
            "listed={listed:?}"
        );
        assert!(
            listed
                .keep
                .contains(&wt_spoof.to_string_lossy().into_owned()),
            "listed={listed:?}"
        );

        let applied = super::run_with_home(Some(home.path()), &data, true).unwrap();
        assert!(!mark_fsmon.exists());
        assert!(!mark_proc.exists());
        assert!(!mark_clean.exists());
        assert!(!wt_real.exists());
        assert!(wt_spoof.is_dir());
        assert!(
            applied
                .keep
                .contains(&wt_spoof.to_string_lossy().into_owned())
        );
    }

    /// Repositories without a `.gitignore` or with a tracked `.align52/.gitignore` still clean
    /// untouched live worktrees, while edits to `.gitignore`, `CLAUDE.md`, Codex rules,
    /// OpenCode plugins, pre-existing untracked settings, or corrupt receipts keep the worktree.
    #[cfg(unix)]
    #[test]
    fn untracked_gitignore_tracked_align52_gitignore_and_subtle_edits_behave_conservatively() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".local/share/align52");
        let worktrees = data.join("worktrees");
        std::fs::create_dir_all(&worktrees).unwrap();
        let repo = home.path().join("repo-plain");
        std::fs::create_dir_all(&repo).unwrap();
        test_git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "hello\n").unwrap();
        std::fs::create_dir_all(repo.join(".align52")).unwrap();
        std::fs::write(repo.join(".align52/.gitignore"), "/local.tmp\n").unwrap();
        test_git(&repo, &["add", "a.txt", ".align52/.gitignore"]);
        test_git(&repo, &["commit", "-qm", "init"]);

        // Goes: repo has no top-level .gitignore (created untracked) and tracked .align52/.gitignore.
        let wt_go = add_worktree(&repo, &data, "ddddddddddd1");
        install_live_session_files(&data, &wt_go, "claude", true);

        // Stays: user added a line to untracked .gitignore outside Align52's blocks.
        let wt_gi_out = add_worktree(&repo, &data, "ddddddddddd2");
        install_live_session_files(&data, &wt_gi_out, "claude", false);
        let mut gi = std::fs::read_to_string(wt_gi_out.join(".gitignore")).unwrap();
        gi.push_str("secret.log\n");
        std::fs::write(wt_gi_out.join(".gitignore"), gi).unwrap();

        // Stays: user added a line INSIDE Align52's .gitignore markers.
        let wt_gi_in = add_worktree(&repo, &data, "ddddddddddd3");
        install_live_session_files(&data, &wt_gi_in, "claude", false);
        let gi_in = std::fs::read_to_string(wt_gi_in.join(".gitignore"))
            .unwrap()
            .replace(
                "# /align52:permissions:claude",
                "/mine.txt\n# /align52:permissions:claude",
            );
        std::fs::write(wt_gi_in.join(".gitignore"), gi_in).unwrap();

        // Stays: user added a line to CLAUDE.md outside the managed block.
        let wt_claude_md = add_worktree(&repo, &data, "ddddddddddd4");
        install_live_session_files(&data, &wt_claude_md, "claude", true);
        let mut cm = std::fs::read_to_string(wt_claude_md.join("CLAUDE.md")).unwrap();
        cm.push_str("My extra guidance.\n");
        std::fs::write(wt_claude_md.join("CLAUDE.md"), cm).unwrap();

        // Stays: user edited Codex rules file.
        let wt_codex_edit = add_worktree(&repo, &data, "ddddddddddd5");
        install_live_session_files(&data, &wt_codex_edit, "codex", false);
        let rules = wt_codex_edit.join(".codex/rules/align52-board.rules");
        let mut rtxt = std::fs::read_to_string(&rules).unwrap();
        rtxt.push_str("# personal comment\n");
        std::fs::write(&rules, rtxt).unwrap();

        // Stays: user edited OpenCode page plugin.
        let wt_oc_edit = add_worktree(&repo, &data, "ddddddddddd6");
        install_live_session_files(&data, &wt_oc_edit, "opencode", false);
        let plugin = wt_oc_edit.join(".opencode/plugins/align52-pages.js");
        let mut ptxt = std::fs::read_to_string(&plugin).unwrap();
        ptxt.push_str("\n// mine\n");
        std::fs::write(&plugin, ptxt).unwrap();

        // Stays: pre-existing untracked .claude/settings.local.json before Align52 configured it.
        let wt_preexisting = add_worktree(&repo, &data, "ddddddddddd7");
        std::fs::create_dir_all(wt_preexisting.join(".claude")).unwrap();
        std::fs::write(wt_preexisting.join(".claude/settings.local.json"), "{}\n").unwrap();
        install_live_session_files(&data, &wt_preexisting, "claude", false);

        // Stays: corrupt board-permissions receipt JSON fails closed.
        let wt_corrupt = add_worktree(&repo, &data, "ddddddddddd8");
        install_live_session_files(&data, &wt_corrupt, "claude", false);
        let real_corrupt = std::fs::canonicalize(&wt_corrupt).unwrap();
        use sha2::{Digest, Sha256};
        let key: String = Sha256::digest(real_corrupt.as_os_str().as_encoded_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        std::fs::write(
            data.join("board-permissions")
                .join(format!("{key}-claude.json")),
            "{not valid json",
        )
        .unwrap();

        let kept = [
            &wt_gi_out,
            &wt_gi_in,
            &wt_claude_md,
            &wt_codex_edit,
            &wt_oc_edit,
            &wt_preexisting,
            &wt_corrupt,
        ];

        let listed = super::run_with_home(Some(home.path()), &data, false).unwrap();
        assert!(
            listed
                .remove
                .contains(&wt_go.to_string_lossy().into_owned()),
            "listed={listed:?}"
        );
        for wt in kept {
            let s = wt.to_string_lossy().into_owned();
            assert!(listed.keep.contains(&s), "expected {s} kept in list");
        }

        let applied = super::run_with_home(Some(home.path()), &data, true).unwrap();
        assert!(!wt_go.exists(), "wt_go should be removed");
        for wt in kept {
            let s = wt.to_string_lossy().into_owned();
            assert!(applied.keep.contains(&s), "expected {s} kept in apply");
            assert!(wt.is_dir());
        }
    }

    /// `remove.sh` ignores the preview verdict in `apply` mode and rejects non-hex verdict tokens.
    #[cfg(unix)]
    #[test]
    fn remove_script_ignores_verdict_in_apply_and_rejects_bad_tokens() {
        let home = tempfile::tempdir().unwrap();
        let (data, repo) = setup_live_repo(home.path());
        let wt = add_worktree(&repo, &data, "eeeeeeeeeee9");
        std::fs::write(wt.join("dirty.txt"), "keep\n").unwrap();

        let bad_list = std::process::Command::new("sh")
            .args([
                "-c",
                super::SCRIPT,
                "align52-remove",
                "list",
                data.to_str().unwrap(),
                "* ../eeeeeeeeeee9 eeeeeeeeeee9/extra",
            ])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(bad_list.status.success());
        let parsed_bad = super::parse(&String::from_utf8_lossy(&bad_list.stdout));
        assert!(parsed_bad.keep.contains(&wt.to_string_lossy().into_owned()));

        let apply_with_verdict = std::process::Command::new("sh")
            .args([
                "-c",
                super::SCRIPT,
                "align52-remove",
                "apply",
                data.to_str().unwrap(),
                "eeeeeeeeeee9",
            ])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(apply_with_verdict.status.success());
        let parsed_apply = super::parse(&String::from_utf8_lossy(&apply_with_verdict.stdout));
        assert!(
            parsed_apply
                .keep
                .contains(&wt.to_string_lossy().into_owned())
        );
        assert!(wt.join("dirty.txt").is_file());
    }
}
