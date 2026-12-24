//! A laptop-side watcher lives as long as the workspace, including across app quit.
//! Only the data folder names the project copy and the runtime labels identify its container.
use super::{SandboxState, Store, container};
use crate::sys::available_bytes;
use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const FLOOR: u64 = 5 << 30;
const POLL: Duration = Duration::from_secs(1);
const LOW: &str = "The sandbox stopped because this computer's disk has less than 5 GB free.";
const UNREADABLE: &str = "The sandbox stopped because its disk's free space could not be read.";
const LEGACY_LIMIT: &str = "The sandbox stopped at the previous version's disk limit.";
const MARKER: &str = "disk-watch-v5";
const LEGACY: [&str; 4] = [
    "disk-watch-v4",
    "disk-watch-v3",
    "disk-watch-v2",
    "disk-watch",
];

fn floor(_data: &Path) -> u64 {
    #[cfg(feature = "fixtures")]
    if let Ok(value) = fs::read_to_string(_data.join("fixture-free-floor")) {
        return value.trim().parse().expect("invalid fixture floor");
    }
    FLOOR
}

pub(super) fn check_start(work: &Path, data: &Path) -> Result<(), String> {
    let free = available_bytes(work)
        .map_err(|_| "The sandbox could not read this computer's free disk space.")?;
    if free < floor(data) {
        return Err(
            "The sandbox cannot start because this computer's disk has less than 5 GB free.".into(),
        );
    }
    Ok(())
}

pub(super) fn reason(work: &Path) -> Option<&'static str> {
    std::iter::once(MARKER).chain(LEGACY).find_map(|ext| {
        match fs::metadata(work.with_extension(ext)).ok()?.len() {
            1 if matches!(ext, MARKER | "disk-watch-v4" | "disk-watch-v3") => Some(LOW),
            1 => Some(LEGACY_LIMIT),
            2 if matches!(ext, MARKER | "disk-watch-v4" | "disk-watch-v3") => Some(UNREADABLE),
            2 => Some("The sandbox stopped because its working copy could no longer be measured."),
            _ => None,
        }
    })
}

/// The runtime exits before its watcher finishes writing the recovery ledger.
pub(super) fn finish_recovery(work: &Path) -> Result<(), String> {
    if reason(work) == Some(LOW)
        && let Ok(marker) = fs::File::open(work.with_extension(MARKER))
    {
        marker.lock_shared().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn clear(work: &Path) {
    let _ = fs::remove_file(work.with_extension("disk-removed"));
    let _ = fs::remove_file(work.with_extension("disk-remaining"));
    for ext in std::iter::once(MARKER).chain(LEGACY) {
        let _ = fs::remove_file(work.with_extension(ext));
    }
}

// Old helpers have no shutdown channel. Only retire the legacy role for this
// exact host-owned data folder and UUID, then verify its exclusive lock is free.
fn retire_legacy(work: &Path, data: &Path, id: super::Uuid) -> Result<(), String> {
    for ext in LEGACY {
        let file = match fs::File::options()
            .read(true)
            .write(true)
            .open(work.with_extension(ext))
        {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            other => other.map_err(|e| e.to_string())?,
        };
        match file.try_lock() {
            Ok(()) => continue,
            Err(fs::TryLockError::WouldBlock) => (),
            Err(e) => return Err(e.to_string()),
        }
        crate::sys::retire_sandbox_watcher(&work.with_extension(ext), data, &id.to_string())?;
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        loop {
            match file.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                _ => return Err("The previous sandbox disk watcher could not be retired.".into()),
            }
        }
    }
    Ok(())
}

pub(super) fn start(exe: &Path, data: &Path, id: super::Uuid) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    crate::sys::no_window(&mut cmd);
    let mut child = cmd
        .arg("sandbox-watch-v5")
        .arg(data)
        .arg(id.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut out = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut byte = [0];
        let _ = tx.send(out.read_exact(&mut byte).is_ok() && byte == *b"R");
    });
    if rx.recv_timeout(Duration::from_secs(15)) != Ok(true) {
        let _ = child.kill();
        let _ = child.wait();
        return Err("The sandbox disk watcher could not start.".into());
    }
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
pub struct RemovedFile {
    pub path: String,
    pub bytes: u64,
}

pub(super) fn removed(work: &Path) -> Vec<RemovedFile> {
    use std::io::BufRead;
    let Ok(file) = fs::File::open(work.with_extension("disk-removed")) else {
        return Vec::new();
    };
    io::BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str(&line).ok())
        .collect()
}

fn open_work(work: &Path) -> io::Result<Dir> {
    let invalid = || io::Error::other("Invalid sandbox path.");
    let parent = Dir::open_ambient_dir(
        work.parent().ok_or_else(invalid)?,
        cap_std::ambient_authority(),
    )?;
    parent.open_dir_nofollow(work.file_name().ok_or_else(invalid)?)
}

fn open_dir(root: &Dir, path: &Path) -> io::Result<Dir> {
    let invalid = || io::Error::other("Invalid sandbox file name.");
    let mut dir = root.try_clone()?;
    for part in path.components() {
        let Component::Normal(name) = part else {
            return Err(invalid());
        };
        if name.eq_ignore_ascii_case(".git") {
            return Err(invalid());
        }
        dir = dir.open_dir_nofollow(name)?;
    }
    Ok(dir)
}

fn remove(
    dir: &Dir,
    name: &std::ffi::OsStr,
    path: &Path,
    bytes: u64,
    log: &mut fs::File,
) -> io::Result<()> {
    dir.remove_file(name)?;
    serde_json::to_writer(
        &mut *log,
        &RemovedFile {
            path: path.to_string_lossy().into_owned(),
            bytes,
        },
    )?;
    log.write_all(b"\n")?;
    log.sync_data()
}

// Git groups entries by directory. Reuse its checked directory handle while
// gathering sizes, then reopen and recheck each candidate before unlinking.
fn candidates(root: &Dir) -> impl FnMut(PathBuf, &mut Vec<(u64, PathBuf)>) + '_ {
    let mut previous: Option<(PathBuf, Dir)> = None;
    move |path, files| {
        let (Some(name), Some(parent)) = (path.file_name(), path.parent()) else {
            return;
        };
        if name.eq_ignore_ascii_case(".git") {
            return;
        }
        if previous.as_ref().is_none_or(|(p, _)| p != parent) {
            previous = open_dir(root, parent)
                .ok()
                .map(|dir| (parent.to_owned(), dir));
        }
        if let Some((_, dir)) = &previous
            && let Ok(meta) = dir.symlink_metadata(name)
            && meta.is_file()
            && meta.len() > 0
        {
            files.push((meta.len(), path));
        }
    }
}

fn reclaim(
    work: &Path,
    root: &Dir,
    mut files: Vec<(u64, PathBuf)>,
    floor: u64,
    limit: usize,
    mut free: impl FnMut(&Path) -> io::Result<u64>,
) -> io::Result<()> {
    files.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let mut log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(work.with_extension("disk-removed"))?;
    for (_, path) in files.into_iter().take(limit) {
        if free(work)? > floor {
            break;
        }
        let Ok(dir) = open_dir(root, path.parent().unwrap()) else {
            continue;
        };
        let name = path.file_name().unwrap();
        if let Ok(meta) = dir.symlink_metadata(name)
            && meta.is_file()
        {
            remove(&dir, name, &path, meta.len(), &mut log)?;
        }
    }
    Ok(())
}

// The runtime has exited. Walk the private checkout without following links,
// including tracked paths that Git correctly left out of the first pass.
fn oversized_files(work: &Path, bound: Option<u64>) -> io::Result<u64> {
    let root = open_work(work)?;
    let mut pending = vec![PathBuf::new()];
    let mut log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(work.with_extension("disk-removed"))?;
    let mut remaining = 0u64;
    while let Some(path) = pending.pop() {
        let dir = open_dir(&root, &path)?;
        for entry in dir.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            if name.eq_ignore_ascii_case(".git") {
                continue;
            }
            let meta = dir.symlink_metadata(&name)?;
            let child = path.join(&name);
            if meta.is_dir() {
                pending.push(child);
            } else if meta.is_file() && bound.is_some_and(|bound| meta.len() > bound) {
                remove(&dir, &name, &child, meta.len(), &mut log)?;
                continue;
            }
            #[cfg(unix)]
            let bytes = {
                use cap_std::fs::MetadataExt;
                if meta.is_dir() || meta.nlink() == 1 {
                    meta.blocks().saturating_mul(512)
                } else {
                    0
                }
            };
            #[cfg(windows)]
            let bytes = meta.len();
            remaining = remaining.saturating_add(bytes);
        }
    }
    Ok(remaining)
}

pub(super) fn remaining(work: &Path) -> Option<u64> {
    fs::read_to_string(work.with_extension("disk-remaining"))
        .ok()?
        .trim()
        .parse()
        .ok()
}

pub fn watch(data: &Path, id: super::Uuid) -> Result<(), String> {
    let record = Store::load(data)?
        .sandboxes
        .into_iter()
        .find(|r| r.id == id && r.state == SandboxState::Running)
        .ok_or("The sandbox is no longer running.")?;
    let work = Path::new(&record.workdir.path);
    let root = data
        .join(crate::isolate::FOLDER)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if work.parent() != Some(&root) || work.canonicalize().ok().as_deref() != Some(work) {
        return Err("The sandbox working copy is unavailable.".into());
    }
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(work.with_extension(MARKER))
        .map_err(|e| e.to_string())?;
    let ready = || {
        io::stdout()
            .write_all(b"R")
            .and_then(|()| io::stdout().flush())
            .map_err(|e| e.to_string())
    };
    match file.try_lock() {
        Ok(()) => (),
        Err(fs::TryLockError::WouldBlock) => return ready(),
        Err(e) => return Err(e.to_string()),
    }
    retire_legacy(work, data, id)?;
    // Git uses temporary output files to verify its private registration and
    // enumerate names. Keep space for those files even when the writer uses
    // every remaining block. An unlinked reserve dies with its watcher.
    let mut reserve = tempfile::tempfile_in(&root).map_err(|e| e.to_string())?;
    let block = [0u8; 64 * 1024];
    for _ in 0..512 {
        reserve.write_all(&block).map_err(|e| e.to_string())?;
    }
    reserve.sync_data().map_err(|e| e.to_string())?;
    let prog = container::runtime_program(record.runtime);
    let check = "{{.Id}} {{index .Config.Labels \"com.align52.sandbox.id\"}}";
    let out = container::run_cmd(
        prog,
        &["inspect", "--format", check, "--", &record.container],
        Duration::from_secs(10),
    )?;
    let out = String::from_utf8_lossy(&out);
    let (cid, label) = out
        .trim()
        .split_once(' ')
        .ok_or("The sandbox container has no identity.")?;
    if label != id.to_string() || cid.len() != 64 || !cid.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("The sandbox container identity changed.".into());
    }
    let mut cmd = Command::new(prog);
    crate::sys::no_window(&mut cmd);
    let mut wait = cmd
        .args(["wait", "--", cid])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let floor = floor(data);
        ready()?;
        let low = loop {
            if let Some(status) = wait.try_wait().map_err(|e| e.to_string())? {
                if status.success() {
                    return Ok(());
                }
                break false;
            }
            let reason = match available_bytes(work) {
                Ok(free) if free >= floor => {
                    std::thread::sleep(POLL);
                    continue;
                }
                Ok(_) => 1,
                Err(_) => 2,
            };
            // A forced volume flush can wait behind the writer's allocation.
            // Mark the reason now and flush it after stopping and recovery.
            let _ = file.set_len(reason);
            break reason == 1;
        };
        drop(reserve);
        let recover = |limit| -> Result<(), String> {
            let git = crate::isolate::Git::sandbox(data, &record.repo, &record.workdir.base)?;
            let root = open_work(work).map_err(|e| e.to_string())?;
            let mut files = Vec::new();
            let mut collect = candidates(&root);
            git.reclaimable(&record.repo, &record.workdir, |path| {
                collect(path, &mut files)
            })?;
            reclaim(work, &root, files, floor, limit, available_bytes).map_err(|e| e.to_string())
        };
        // Freeze all writers before unlinking. A runtime can take seconds to
        // close a large, still-named file when killing its last holder.
        if low && container::run_cmd(prog, &["pause", "--", cid], Duration::from_secs(2)).is_ok() {
            // The first file may stay open until exit. Kill its holder before
            // deciding whether any smaller files also need to be removed.
            let _ = recover(1);
        }
        // A runtime reconnect must not leave the same writer running without a watcher.
        // Each rm has its own deadline and also succeeds if the immutable ID is gone.
        let mut delay = Duration::from_secs(1);
        while container::remove_container(record.runtime, cid).is_err() {
            std::thread::sleep(delay);
            delay = (delay * 2).min(Duration::from_secs(30));
        }
        if low {
            let untracked = recover(usize::MAX);
            let bound = untracked.is_ok().then_some(crate::isolate::KEEP_BYTES);
            let remaining = oversized_files(work, bound).map_err(|e| e.to_string())?;
            if available_bytes(work).map_err(|e| e.to_string())? < floor {
                fs::write(work.with_extension("disk-remaining"), remaining.to_string())
                    .map_err(|e| e.to_string())?;
                untracked?;
            }
        }
        let _ = file.sync_all();
        Ok(())
    })();
    let _ = wait.kill();
    let _ = wait.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_removes_the_largest_regular_file_and_stops_above_the_floor() {
        let data = tempfile::tempdir().unwrap();
        let work = data.path().join("copy");
        fs::create_dir(&work).unwrap();
        fs::write(work.join("large"), [0; 128]).unwrap();
        fs::write(work.join("small"), [0; 4]).unwrap();
        fs::write(data.path().join("outside"), [0; 160]).unwrap();
        let files = vec!["../outside".into(), "large".into(), "small".into()];
        #[cfg(unix)]
        let files = {
            std::os::unix::fs::symlink(data.path(), work.join("link")).unwrap();
            let mut paths = files;
            paths.extend(["link/outside".into(), "link".into()]);
            paths
        };
        let root = open_work(&work).unwrap();
        let mut found = Vec::new();
        let mut collect = candidates(&root);
        for path in files {
            collect(path, &mut found);
        }
        reclaim(&work, &root, found, 100, usize::MAX, |_| {
            Ok(if work.join("large").exists() { 1 } else { 129 })
        })
        .unwrap();
        assert!(work.join("small").is_file());
        assert_eq!(fs::read(data.path().join("outside")).unwrap().len(), 160);
        let rows = removed(&work);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].path, "large");
        assert_eq!(rows[0].bytes, 128);
    }

    #[test]
    fn old_and_new_disk_markers_describe_the_stop_that_happened() {
        let dir = tempfile::tempdir().unwrap();
        let work = dir.path().join("checkout");
        for ext in LEGACY {
            fs::write(work.with_extension(ext), [0]).unwrap();
            assert_eq!(
                reason(&work),
                Some(if matches!(ext, "disk-watch-v4" | "disk-watch-v3") {
                    LOW
                } else {
                    LEGACY_LIMIT
                })
            );
            clear(&work);
        }
        fs::write(work.with_extension(MARKER), [0]).unwrap();
        assert_eq!(reason(&work), Some(LOW));
        clear(&work);
        assert!(fs::read_dir(dir.path()).unwrap().next().is_none());
    }

    #[test]
    #[ignore = "measures the polling syscall on the bench volume"]
    fn measure_poll() {
        let dir = tempfile::tempdir().unwrap();
        let start = std::time::Instant::now();
        for _ in 0..10_000 {
            std::hint::black_box(available_bytes(dir.path()).unwrap());
        }
        crate::serve::say(format_args!(
            "Mean volume read: {:?}",
            start.elapsed() / 10_000
        ));
    }
}
