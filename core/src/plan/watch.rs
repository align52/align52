//! One watcher per open project. Session and device readers share the same index.
use super::*;
use crate::terminal::dev_server;
#[cfg(unix)]
use crate::watch::{self as watches, Paths};
use crate::{conn::Link, serve::Core};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{collections::HashMap, rc::Rc, sync::Arc};
use tokio::sync::Notify;
#[derive(Default)]
pub(crate) struct Plans {
    pub(crate) cells: pages::run::RunningCells,
    pub(crate) page_waits: Vec<pages::service::Wait>,
    pub(crate) answer_waits: Vec<pages::answers::Wait>,
    entries: HashMap<ProjectId, Entry>,
    // At most one answer batch per folder. A wake during a read requests
    // another batch, so late results cannot replace a newer watch.
    pub(super) answer_reads: HashMap<ProjectId, bool>,
}
struct Entry {
    fixed: Option<dev_server::Probe>,
    #[cfg(unix)]
    watcher: Paths,
    wake: Arc<Notify>,
    maintain: Arc<AtomicBool>,
    started: u64,
    version: Option<String>,
}
impl Entry {
    fn on_demand(&self) -> bool {
        // ReadDirectoryChangesW keeps a directory handle inside the project,
        // which prevents Windows from renaming its ancestor.
        #[cfg(windows)]
        return true;
        #[cfg(unix)]
        return self.watcher.on_demand();
    }
}

impl Plans {
    pub fn left(&mut self, link: &Rc<Link>) {
        self.page_waits.retain(|w| !Rc::ptr_eq(&w.link, link));
        self.answer_waits.retain(|w| !Rc::ptr_eq(&w.link, link));
    }
    pub fn close(&mut self, id: ProjectId) {
        self.page_waits.retain(|w| {
            if w.project == id {
                w.link.send(&call::PagesList::reply(
                    w.call,
                    Err(Error::new(Code::Gone, NO_PROJECT)),
                ));
                false
            } else {
                true
            }
        });
        self.answer_waits.retain(|w| {
            if w.project == id {
                w.link.send(&call::PagesAnswerRead::reply(
                    w.call,
                    Err(Error::new(Code::Gone, NO_PROJECT)),
                ));
                false
            } else {
                true
            }
        });
        if let Some(entry) = self.entries.remove(&id) {
            entry.wake.notify_one();
        }
    }
    // A native watch is already installed. Any wake before registration
    // is either pending on Notify or has cleared version at scan start.
    // Polling and the initial scan still need an immediate check.
    pub(crate) fn can_park(&self, id: ProjectId, since: Option<&str>) -> bool {
        since.is_some()
            && self
                .entries
                .get(&id)
                .is_some_and(|e| !e.on_demand() && e.version.as_deref() == since)
    }

    pub(crate) fn next_scan(&self, id: ProjectId) -> u64 {
        self.entries.get(&id).map_or(0, |e| e.started + 1)
    }
    pub fn signal(&self, id: ProjectId) {
        if let Some(e) = self.entries.get(&id) {
            e.maintain.store(true, Ordering::Relaxed);
            e.wake.notify_one();
        }
    }
    // A replacement subscription only requests the current index. It must
    // not start a sweep, migration or file refresh on either member.
    pub fn reread(&self, id: ProjectId) {
        if let Some(e) = self.entries.get(&id) {
            e.wake.notify_one();
        }
    }
    pub fn session(&self, s: &Session) {
        self.signal(s.project_id);
    }
}
pub(crate) fn existing(core: &mut Core, p: &Project) {
    let root = Path::new(&p.folder);
    if !core.boards.blocked(p.id)
        && p.open
        && p.kind == ProjectKind::Folder
        && root.join(DIR).is_dir()
        && open(core, p.id, root).is_ok()
    {
        core.plans.signal(p.id);
    }
}

pub(crate) fn start(core: &mut Core) {
    if let Ok(projects) = crate::effects::read(core, |tx| tx.projects()) {
        for p in projects {
            existing(core, &p);
        }
    }
}
pub(super) fn open(core: &mut Core, id: ProjectId, root: &Path) -> Result<(), Error> {
    if let Some(error) = core.boards.saved.get(&id).and_then(board::Saved::blocked) {
        return Err(error);
    }
    if let Some(entry) = core.plans.entries.get(&id) {
        // An answer-only subscription may be the first waiter after the
        // fallback poll went to sleep. Restart it even without a page list.
        if entry.on_demand() {
            entry.wake.notify_one();
        }
        return Ok(());
    }
    let wake = Arc::new(Notify::new());
    let maintain = Arc::new(AtomicBool::new(false));
    // The first scan installs native watches where available.
    wake.notify_one();
    core.plans.entries.insert(
        id,
        Entry {
            fixed: None,
            #[cfg(unix)]
            watcher: {
                let signal = wake.clone();
                let changed = maintain.clone();
                Paths::new("Pages", move || {
                    changed.store(true, Ordering::Relaxed);
                    signal.notify_one();
                })
            },
            wake: wake.clone(),
            maintain: maintain.clone(),
            started: 0,
            version: None,
        },
    );
    let me = core.me.clone();
    let root = root.to_owned();
    // Before the first maintenance pass, all reads of this board must
    // agree on the due dates (and consequently the index version).
    let opened = crate::effects::wall();
    crate::serve::slow::spawn("board.watch", async move {
        loop {
            let Some(service) = me.upgrade() else { return };
            let fallback = {
                let core = service.borrow();
                let Some(entry) = core
                    .plans
                    .entries
                    .get(&id)
                    .filter(|e| Arc::ptr_eq(&e.wake, &wake))
                else {
                    return;
                };
                entry.on_demand()
                    && (core.plans.page_waits.iter().any(|w| w.project == id)
                        || core.plans.answer_waits.iter().any(|w| w.project == id))
            };
            drop(service);
            let poll = if fallback {
                tokio::time::timeout(std::time::Duration::from_secs(2), wake.notified())
                    .await
                    .is_err()
            } else {
                wake.notified().await;
                false
            };
            let refresh = maintain.swap(false, Ordering::Relaxed) || poll;
            let Some(service) = me.upgrade() else { return };
            let scan_id = {
                let mut core = service.borrow_mut();
                let has_waiter = core.plans.page_waits.iter().any(|w| w.project == id)
                    || core.plans.answer_waits.iter().any(|w| w.project == id);
                let Some(entry) = core
                    .plans
                    .entries
                    .get_mut(&id)
                    .filter(|e| Arc::ptr_eq(&e.wake, &wake))
                else {
                    return;
                };
                if cfg!(windows) && !has_waiter {
                    None
                } else {
                    entry.version = None;
                    entry.started += 1;
                    Some(entry.started)
                }
            };
            drop(service);
            let Some(scan_id) = scan_id else {
                continue;
            };
            static SCANS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
            let permit = SCANS.acquire().await.unwrap();
            let (terms, include_bin, local, binding) = {
                let Some(service) = me.upgrade() else { return };
                let mut core = service.borrow_mut();
                if core
                    .plans
                    .entries
                    .get(&id)
                    .is_none_or(|e| !Arc::ptr_eq(&e.wake, &wake))
                {
                    return;
                }
                // Native watch registration, the canvas and continuations
                // all need current membership, never historical file prices.
                // A concurrent full list still gets the complete snapshot.
                let include_bin = core
                    .plans
                    .page_waits
                    .iter()
                    .any(|w| w.project == id && w.needs_bin());
                (
                    pages::service::tidy_since_for_scan(&mut core, id, opened, refresh),
                    include_bin,
                    board::local_view(&mut core, id),
                    core.boards.saved.get(&id).map(|s| s.bind.clone()),
                )
            };
            let scan = root.clone();
            let swept = terms.as_ref().ok().copied();
            let (result, missing) = match tokio::task::spawn_blocking(move || {
                let _permit = permit;
                if scan_id == 1
                    && scan.join(DIR).is_dir()
                    && let Err(e) = folder_lock(&scan, crate::project_guide::protect_board)
                {
                    crate::serve::say(format_args!("Could not exclude the board from Git: {e}"));
                }
                let read = stable_scan(|| {
                    let mut index = if refresh {
                        locked(&scan, |store| {
                            if let Some(since) = swept
                                && let Err(e) = store.tidy(since, crate::effects::wall())
                            {
                                crate::serve::say(format_args!("Could not tidy the board: {e}"));
                            }
                            store.list_pages(include_bin)
                        })?
                    } else {
                        pages::read_index(&scan, include_bin)?
                    };
                    local.as_ref().map_err(Clone::clone)?(&mut index);
                    Ok::<_, Error>(Scan {
                        #[cfg(unix)]
                        paths: watch_paths(&scan, &index)?,
                        index,
                        command: dev_server::command(&scan),
                    })
                });
                let missing = folder_missing(&scan);
                (read, missing)
            })
            .await
            {
                Ok(outcome) => outcome,
                Err(error) => (Err(files::read_err(error)), false),
            };
            let Some(service) = me.upgrade() else { return };
            let mut core = service.borrow_mut();
            if core.boards.saved.get(&id).map(|s| &s.bind) != binding.as_ref() {
                wake.notify_one();
                continue;
            }
            let settings = crate::effects::read(&mut core, |tx| tx.plan_settings(id));
            let mut servers = core.terminals.servers(id);
            let logical = core
                .boards
                .saved
                .get(&id)
                .map(|s| (s.bind.board.project.to_string(), s.bind.board.epoch));
            let weak = core.me.clone();
            let Some(entry) = core
                .plans
                .entries
                .get_mut(&id)
                .filter(|e| Arc::ptr_eq(&e.wake, &wake))
            else {
                return;
            };
            if missing {
                pages::service::answer(
                    &mut core,
                    id,
                    scan_id,
                    Err(Error::new(Code::Gone, NO_PROJECT)),
                );
                if core.plans.page_waits.iter().all(|w| w.project != id) {
                    core.plans.close(id);
                    return;
                }
                continue;
            }
            let index = result.and_then(|scan| {
                let mut index = scan.index;
                if let Some((project, epoch)) = logical {
                    index.project = Some(project);
                    index.epoch = Some(epoch);
                }
                let settings = settings?;
                if entry.fixed.as_ref().map(|p| &p.address) != settings.preview_address.as_ref() {
                    entry.fixed = settings
                        .preview_address
                        .map(|address| dev_server::Probe::start(weak, id, address, true));
                }
                if let Some(p) = entry.fixed.as_ref().filter(|p| p.up())
                    && !servers.iter().any(|s| s.address == p.address)
                {
                    servers.push(DevServer {
                        address: p.address.clone(),
                        terminal: None,
                    });
                }
                let command = settings
                    .dev_command
                    .as_deref()
                    .map(dev_server::shell_command)
                    .or(scan.command);
                if command.is_some() || !servers.is_empty() {
                    let preview = DevPreview { servers, command };
                    index.version.push_str(&agreement::digest(
                        &serde_json::to_vec(&preview).expect("serializable preview"),
                    ));
                    index.preview = Some(preview);
                }
                #[cfg(unix)]
                entry.watcher.update(&scan.paths, 96);
                Ok(index)
            });
            let index = index.and_then(|mut i| {
                if let Ok(terms) = terms {
                    let tidy = pages::service::tidy_view(&mut core, id, terms, &i)?;
                    i.version.push_str(&agreement::digest(
                        &serde_json::to_vec(&tidy).expect("serializable tidy"),
                    ));
                    i.tidy = Some(tidy);
                }
                Ok(i)
            });
            if let Some(entry) = core.plans.entries.get_mut(&id) {
                entry.version = index.as_ref().ok().map(|v| v.version.clone());
            }
            pages::service::answer(&mut core, id, scan_id, index);
            pages::answers::notify(&mut core, id);
        }
    });
    Ok(())
}

// A parent-directory event can start a scan just before an outside
// editor renames its staged index. Discard a torn read and take the lock
// again, including recovery. Persistent conflicts still reach the reader.
// Cursor and requested content versions are checked outside this retry.
pub(super) fn stable_scan<T>(mut scan: impl FnMut() -> Result<T, Error>) -> Result<T, Error> {
    match scan() {
        Err(error) if error.code == Code::Conflict => scan(),
        result => result,
    }
}

fn folder_missing(root: &Path) -> bool {
    match fs::metadata(root) {
        Ok(meta) => !meta.is_dir(),
        Err(e) => matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
        ),
    }
}

struct Scan {
    index: PageIndex,
    command: Option<Vec<String>>,
    #[cfg(unix)]
    paths: std::collections::BTreeSet<PathBuf>,
}

#[cfg(unix)]
fn watch_paths(
    root: &Path,
    index: &PageIndex,
) -> Result<std::collections::BTreeSet<PathBuf>, Error> {
    let mut paths = std::collections::BTreeSet::new();
    let path = files::path(root, &format!("{DIR}/{}", pages::INDEX))?;
    watches::file(&mut paths, &path);
    watches::file(
        &mut paths,
        &files::path(root, &format!("{DIR}/{}", pages::compat::DETAILS))?,
    );
    watches::file(
        &mut paths,
        &files::path(root, &format!("{DIR}/{}", pages::notes::NOTES))?,
    );
    watches::file(
        &mut paths,
        &files::path(root, &format!("{DIR}/{}", pages::answers::ANSWERS))?,
    );
    if let Some(parent) = path
        .ancestors()
        .skip(1)
        .take_while(|p| p.starts_with(root))
        .find(|p| p.is_dir())
    {
        paths.insert(parent.into());
    }
    for page in &index.pages {
        for name in page.followed_file.iter().chain(
            page.anchors
                .iter()
                .filter(|a| !pages::anchors::scoped(a))
                .map(|a| &a.path),
        ) {
            if let Ok(path) = files::path(root, name) {
                watches::file(&mut paths, &path);
            }
        }
    }
    pages::publish::watch(root, index, &mut paths);
    for name in dev_server::INPUTS {
        watches::file(&mut paths, &root.join(name));
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_missing_distinguishes_directories_from_absent_or_file_paths() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        fs::create_dir(&project).unwrap();
        assert!(!folder_missing(&project));

        let moved = dir.path().join("moved");
        fs::rename(&project, &moved).unwrap();
        assert!(folder_missing(&project));

        fs::write(&project, b"not a directory").unwrap();
        assert!(folder_missing(&project));
        assert!(folder_missing(&project.join("nested")));
    }
}
