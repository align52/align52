//! One watcher per open project. Session and device readers share the same index.
use super::*;
use crate::terminal::dev_server;
#[cfg(unix)]
use crate::watch::{self as watches, Paths};
use crate::{conn::Link, serve::Core};
use std::{collections::HashMap, rc::Rc, sync::Arc};
use tokio::sync::Notify;
#[derive(Default)]
pub(crate) struct Plans {
    pub(crate) cells: pages::run::RunningCells,
    pub(crate) page_waits: Vec<pages::service::Wait>,
    entries: HashMap<ProjectId, Entry>,
}
struct Entry {
    fixed: Option<dev_server::Probe>,
    #[cfg(unix)]
    watcher: Paths,
    wake: Arc<Notify>,
    started: u64,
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
        if let Some(entry) = self.entries.remove(&id) {
            entry.wake.notify_one();
        }
    }
    pub(crate) fn next_scan(&self, id: ProjectId) -> u64 {
        self.entries.get(&id).map_or(0, |e| e.started + 1)
    }
    pub fn signal(&self, id: ProjectId) {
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
    if core.boards.blocked(id) {
        return Err(board::away());
    }
    if core.plans.entries.contains_key(&id) {
        return Ok(());
    }
    let wake = Arc::new(Notify::new());
    // The first scan installs native watches where available.
    wake.notify_one();
    core.plans.entries.insert(
        id,
        Entry {
            fixed: None,
            #[cfg(unix)]
            watcher: {
                let signal = wake.clone();
                Paths::new("Pages", move || signal.notify_one())
            },
            wake: wake.clone(),
            started: 0,
        },
    );
    let me = core.me.clone();
    let root = root.to_owned();
    tokio::task::spawn_local(async move {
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
                entry.on_demand() && core.plans.page_waits.iter().any(|w| w.project == id)
            };
            drop(service);
            if fallback {
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(2), wake.notified()).await;
            } else {
                wake.notified().await;
            }
            let Some(service) = me.upgrade() else { return };
            let scan_id = {
                let mut core = service.borrow_mut();
                let has_waiter = core.plans.page_waits.iter().any(|w| w.project == id);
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
                    entry.started += 1;
                    Some(entry.started)
                }
            };
            drop(service);
            let Some(scan_id) = scan_id else {
                continue;
            };
            let scan = root.clone();
            let (result, missing) = match tokio::task::spawn_blocking(move || {
                let read = locked(&scan, |store| {
                    let index = store.current_pages()?;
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
                board::local_view(&mut core, id, &mut i)?;
                Ok(i)
            });
            pages::service::answer(&mut core, id, scan_id, index);
        }
    });
    Ok(())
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
        &files::path(root, &format!("{DIR}/{}", pages::notes::NOTES))?,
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
