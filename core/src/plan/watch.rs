//! One watcher per open project. Session and device readers share the same index.
use super::*;
use crate::terminal::dev_server;
use crate::{
    conn::Link,
    serve::Core,
    watch::{self as watches, Paths},
};
use std::{
    collections::{BTreeSet, HashMap},
    rc::Rc,
    sync::Arc,
};
use tokio::sync::Notify;
#[derive(Default)]
pub(crate) struct Plans {
    pub(crate) cells: pages::run::RunningCells,
    pub(crate) page_waits: Vec<pages::service::Wait>,
    entries: HashMap<ProjectId, Entry>,
}
struct Entry {
    fixed: Option<dev_server::Probe>,
    watcher: Paths,
    wake: Arc<Notify>,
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
    if p.open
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
    if core.plans.entries.contains_key(&id) {
        return Ok(());
    }
    let wake = Arc::new(Notify::new());
    let signal = wake.clone();
    let mut watcher = Paths::new("Pages", move || signal.notify_one());
    watcher.update(&BTreeSet::from([root.to_owned()]), 96);
    core.plans.entries.insert(
        id,
        Entry {
            fixed: None,
            watcher,
            wake: wake.clone(),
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
                entry.watcher.on_demand() && core.plans.page_waits.iter().any(|w| w.project == id)
            };
            drop(service);
            if fallback {
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(2), wake.notified()).await;
            } else {
                wake.notified().await;
            }
            let scan = root.clone();
            let result = tokio::task::spawn_blocking(move || {
                let index = locked(&scan, |store| store.current_pages())?;
                let mut paths = BTreeSet::new();
                let path = files::path(&scan, &format!("{DIR}/{}", pages::INDEX))?;
                watches::file(&mut paths, &path);
                if let Some(parent) = path.ancestors().skip(1).find(|p| p.is_dir()) {
                    paths.insert(parent.into());
                }
                for page in &index.pages {
                    for name in page
                        .followed_file
                        .iter()
                        .chain(page.anchors.iter().map(|a| &a.path))
                    {
                        if let Ok(path) = files::path(&scan, name) {
                            watches::file(&mut paths, &path);
                        }
                    }
                }
                for name in dev_server::INPUTS {
                    watches::file(&mut paths, &scan.join(name));
                }
                Ok::<_, Error>((index, paths, dev_server::command(&scan)))
            })
            .await
            .map_err(files::read_err)
            .and_then(|r| r);
            let Some(service) = me.upgrade() else { return };
            let mut core = service.borrow_mut();
            let settings = crate::effects::read(&mut core, |tx| tx.plan_settings(id));
            let mut servers = core.terminals.servers(id);
            let weak = core.me.clone();
            let Some(entry) = core
                .plans
                .entries
                .get_mut(&id)
                .filter(|e| Arc::ptr_eq(&e.wake, &wake))
            else {
                return;
            };
            let index = result.and_then(|(mut index, paths, auto)| {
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
                    .or(auto);
                if command.is_some() || !servers.is_empty() {
                    let preview = DevPreview { servers, command };
                    index.version.push_str(&agreement::digest(
                        &serde_json::to_vec(&preview).expect("serializable preview"),
                    ));
                    index.preview = Some(preview);
                }
                entry.watcher.update(&paths, 96);
                Ok(index)
            });
            pages::service::answer(&mut core, id, index);
        }
    });
    Ok(())
}
