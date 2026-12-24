//! Scratch space for one Rust test and its child processes.
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tempfile::TempDir;

// The normal owner is the test thread. On interruption the signal worker takes
// the same lock, so a new folder cannot be created halfway through cleanup.
static LIVE: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| {
    ctrlc::set_handler(|| {
        let paths = LIVE.lock().unwrap_or_else(|error| error.into_inner());
        for path in paths.iter() {
            let _ = remove_owned(path);
        }
        std::process::exit(130);
    })
    .expect("listen for a test interruption");
    Mutex::new(HashSet::new())
});

fn remove_owned(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        #[cfg(unix)]
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            // A refused file write can leave the directory read-only during interruption.
            // File permissions stay intact, including those of hard-linked executables.
            fn writable(dir: &Path) -> std::io::Result<()> {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
                for entry in std::fs::read_dir(dir)? {
                    let entry = entry?;
                    if entry.file_type()?.is_dir() {
                        writable(&entry.path())?;
                    }
                }
                Ok(())
            }
            writable(path)?;
            std::fs::remove_dir_all(path)
        }
        Err(e) => Err(e),
    }
}

struct Folder(Option<TempDir>);

impl Folder {
    fn new() -> Self {
        // Darwin's socket paths have a 104-byte limit. The ordinary per-user
        // temporary directory already takes up half of that allowance.
        let parent = if cfg!(target_os = "macos") {
            PathBuf::from("/private/tmp")
        } else {
            // Windows may name it in the short form (C:\Users\RUNNER~1), while the core keeps every folder in the
            // long one: a test then compares two names of one folder.
            let temp = std::env::temp_dir();
            let long = temp.canonicalize().ok();
            (long.as_ref().and_then(|long| long.to_str()))
                .and_then(|long| long.strip_prefix(r"\\?\"))
                .filter(|long| !long.starts_with("UNC"))
                .map_or(temp, PathBuf::from)
        };
        Self::under(&parent)
    }

    fn under(parent: &Path) -> Self {
        let mut live = LIVE.lock().unwrap_or_else(|error| error.into_inner());
        let dir = tempfile::Builder::new()
            .prefix("ttup.")
            .suffix(".noindex")
            .tempdir_in(parent)
            .expect("create the test's private folder");
        live.insert(dir.path().to_owned());
        Self(Some(dir))
    }

    fn path(&self) -> &Path {
        self.0.as_ref().unwrap().path()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let mut live = LIVE.lock().unwrap_or_else(|error| error.into_inner());
        let dir = self.0.take().unwrap();
        let path = dir.path().to_owned();
        if let Err(error) = dir.close().or_else(|_| remove_owned(&path)) {
            eprintln!("Could not remove test folder {}: {error}", path.display());
        } else {
            live.remove(&path);
        }
    }
}

thread_local! {
    static FOLDER: Folder = Folder::new();
    static EXTRA: std::cell::RefCell<Vec<Folder>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Use a caller-provided parent without taking ownership of any existing contents.
pub fn under(parent: &Path) -> PathBuf {
    let folder = Folder::under(parent);
    let path = folder.path().to_owned();
    EXTRA.with(|owned| owned.borrow_mut().push(folder));
    path
}

pub fn root() -> PathBuf {
    FOLDER.with(|folder| folder.path().to_owned())
}

#[cfg(test)]
mod tests {
    use std::{fs, process::Command, thread, time::Duration};

    #[test]
    fn child() {
        let Some(marker) = std::env::var_os("ALIGN52_FOLDER_TEST_MARKER") else {
            return;
        };
        let root = super::root();
        let board = root.join("board");
        fs::create_dir(&board).unwrap();
        fs::write(board.join("card"), "Core").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(board, fs::Permissions::from_mode(0o555)).unwrap();
        }
        fs::write(marker, root.to_str().unwrap()).unwrap();
        match std::env::var("ALIGN52_FOLDER_TEST_EXIT").unwrap().as_str() {
            "panic" => panic!("test the owner's cleanup"),
            "signal" => thread::sleep(Duration::from_secs(15)),
            _ => (),
        }
    }

    #[test]
    fn removes_only_its_own_folder_on_exit_panic_and_interrupt() {
        let marker = super::root().join("child-path");
        for mode in ["normal", "panic", "signal"] {
            if mode == "signal" && !cfg!(unix) {
                continue;
            }
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "tests::child"])
                .env("ALIGN52_FOLDER_TEST_MARKER", &marker)
                .env("ALIGN52_FOLDER_TEST_EXIT", mode)
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap();
            if mode == "signal" {
                for _ in 0..500 {
                    if marker.exists() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                assert!(
                    Command::new("kill")
                        .arg("-TERM")
                        .arg(child.id().to_string())
                        .status()
                        .unwrap()
                        .success()
                );
            }
            assert_eq!(child.wait().unwrap().success(), mode == "normal");
            let folder = fs::read_to_string(&marker).unwrap();
            assert!(folder.ends_with(".noindex"));
            assert!(!std::path::Path::new(&folder).exists(), "{mode}: {folder}");
            fs::remove_file(&marker).unwrap();
        }
    }
}
