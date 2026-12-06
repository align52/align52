//! “Plan and page” and “The code registry” need wakeups for a known set of
//! names. Registration is optional. A failed registration releases the whole
//! set so that reading or saving the project can use those handles instead.
use std::{
    collections::BTreeMap,
    io,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

// Across open projects, leave at least half of a small Unix limit for
// terminals, clients and actual I/O. Count a directory registration even
// where the kernel shares one descriptor across many directories.
static BUDGET: AtomicUsize = AtomicUsize::new(1024);
static RESERVED: AtomicUsize = AtomicUsize::new(0);

pub fn service_budget(soft: libc::rlim_t) {
    BUDGET.store((soft / 2).min(1024) as usize, Ordering::Relaxed);
}

pub(crate) struct Paths {
    native: Option<native::Watcher>,
    installed: BTreeMap<PathBuf, Identity>,
    failed: Arc<AtomicBool>,
    label: &'static str,
    wake: Arc<dyn Fn() + Send + Sync>,
    reserved: usize,
    warned: bool,
    retry: Option<std::time::Instant>,
}

type Identity = (u64, u64);
fn identity(m: &std::fs::Metadata) -> Identity {
    use std::os::unix::fs::MetadataExt;
    (m.dev(), m.ino())
}
impl Paths {
    pub fn new(label: &'static str, wake: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            native: None,
            installed: Default::default(),
            failed: Default::default(),
            label,
            wake: Arc::new(wake),
            reserved: 0,
            warned: false,
            retry: None,
        }
    }

    // A path may disappear between reading its metadata and registering it.
    // Its watched parent reports a later replacement. A fresh set always
    // wakes once, covering a change between the snapshot and registration.
    pub fn update(&mut self, wanted: &std::collections::BTreeSet<PathBuf>, limit: usize) {
        if self.retry.is_some_and(|t| std::time::Instant::now() < t) {
            return;
        }
        if let Err(error) = self.install(wanted, limit) {
            self.degrade(error);
        }
    }

    pub fn degrade(&mut self, error: impl std::fmt::Display) {
        self.native = None;
        self.installed.clear();
        self.release();
        if !self.warned {
            crate::serve::say(format_args!(
                "{} changes will be read on demand: {error}",
                self.label
            ));
            self.warned = true;
        }
        self.retry = Some(std::time::Instant::now() + std::time::Duration::from_secs(1));
    }

    fn release(&mut self) {
        RESERVED.fetch_sub(std::mem::take(&mut self.reserved), Ordering::Relaxed);
    }

    pub fn on_demand(&self) -> bool {
        self.native.is_none()
    }

    fn install(
        &mut self,
        wanted: &std::collections::BTreeSet<PathBuf>,
        limit: usize,
    ) -> io::Result<()> {
        if self.failed.swap(false, Ordering::AcqRel) {
            return Err(io::Error::other("the filesystem stopped sending changes"));
        }
        if wanted.len() > limit {
            return Err(io::Error::other("the live watch limit was reached"));
        }
        // Charge four slots for the event queue and backend control channels.
        let needed = wanted.len() + 4;
        if needed > self.reserved {
            RESERVED
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |used| {
                    let next = used + needed - self.reserved;
                    (next <= BUDGET.load(Ordering::Relaxed)).then_some(next)
                })
                .map_err(|_| {
                    io::Error::other(
                        "the service is keeping handles for open projects and terminals",
                    )
                })?;
        } else {
            RESERVED.fetch_sub(self.reserved - needed, Ordering::Relaxed);
        }
        self.reserved = needed;
        if self.native.is_none() {
            self.native = Some(native::Watcher::new(
                self.wake.clone(),
                self.failed.clone(),
            )?);
        }
        let native = self.native.as_mut().unwrap();
        self.installed.retain(|path, _| {
            if wanted.contains(path) {
                true
            } else {
                native.remove(path);
                false
            }
        });
        let mut added = false;
        for path in wanted {
            let metadata = match path.symlink_metadata() {
                Ok(m) if !m.is_symlink() => Some(identity(&m)),
                Ok(_) => None,
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(e) => return Err(e),
            };
            if self.installed.get(path) == metadata.as_ref() {
                continue;
            }
            if self.installed.remove(path).is_some() {
                native.remove(path);
            }
            if let Some(id) = metadata {
                match native.add(path) {
                    Ok(()) => {
                        self.installed.insert(path.clone(), id);
                        added = true;
                    }
                    Err(_) if matches!(path.try_exists(), Ok(false)) => (),
                    Err(e) => return Err(e),
                }
            }
        }
        if added {
            (self.wake)();
        }
        self.retry = None;
        Ok(())
    }
}

impl Drop for Paths {
    fn drop(&mut self) {
        self.release();
    }
}

// Directory notifications include immediate children's writes on Linux.
// macOS vnode notifications also need the file for an in-place save.
pub(crate) fn file(paths: &mut std::collections::BTreeSet<PathBuf>, path: &Path) {
    if let Some(parent) = path.parent() {
        paths.insert(parent.into());
    }
    #[cfg(target_os = "macos")]
    {
        paths.insert(path.into());
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use super::*;
    use notify::{RecommendedWatcher, RecursiveMode, Watcher as _};

    pub struct Watcher(RecommendedWatcher);
    impl Watcher {
        pub fn new(wake: Arc<dyn Fn() + Send + Sync>, failed: Arc<AtomicBool>) -> io::Result<Self> {
            RecommendedWatcher::new(
                move |event: notify::Result<notify::Event>| {
                    match event {
                        Ok(e) if matches!(e.kind, notify::EventKind::Access(_)) => return,
                        Err(_) => failed.store(true, Ordering::Release),
                        _ => (),
                    }
                    wake();
                },
                notify::Config::default().with_follow_symlinks(false),
            )
            .map(Self)
            .map_err(io::Error::other)
        }
        pub fn add(&mut self, path: &Path) -> io::Result<()> {
            self.0
                .watch(path, RecursiveMode::NonRecursive)
                .map_err(io::Error::other)
        }
        pub fn remove(&mut self, path: &Path) {
            let _ = self.0.unwatch(path);
        }
    }
}

#[cfg(target_os = "macos")]
#[path = "sys/vnode.rs"]
mod native;
