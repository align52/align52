//! Device-only execution of a saved page revision. Run output is a derived
//! sidecar, so neither a run nor a stop changes board history or agent reads.
use super::*;
use crate::calls::Cx;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::sync::{
    Arc, Mutex, Weak,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

#[path = "pages_run/process.rs"]
mod process;
// One FIFO per open notebook on this device connection. The thread owns the
// child and reaps it when its sender goes away, including an idle disconnect.
#[derive(Default)]
pub(crate) struct Notebook {
    sender: Option<std::sync::mpsc::Sender<Work>>,
    closed: Arc<AtomicBool>,
}
struct Work {
    owners: Weak<Jobs>,
    target: Target,
    job: Arc<Job>,
    program: process::Program,
}
impl Notebook {
    fn sender(&mut self) -> Result<std::sync::mpsc::Sender<Work>, Error> {
        if let Some(sender) = &self.sender {
            return Ok(sender.clone());
        }
        let (sender, receiver) = std::sync::mpsc::channel::<Work>();
        let closed = self.closed.clone();
        std::thread::Builder::new()
            .name("notebook".into())
            .spawn(move || {
                let mut kernel = process::Kernel::new(closed);
                for work in receiver {
                    finish(work, Some(&mut kernel));
                }
            })
            .map_err(files::write_err)?;
        self.sender = Some(sender.clone());
        Ok(sender)
    }
}
impl Drop for Notebook {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
    }
}
pub(crate) type Notebooks = HashMap<(ProjectId, String, String, String), Notebook>;

const OUTPUT_LIMIT: usize = 64 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(30);

pub(super) fn cell_extension(ext: &str) -> bool {
    matches!(
        ext,
        "py" | "js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "sh" | "bash" | "sql"
    )
}

pub(super) fn notebook_pieces(source: &str) -> Vec<String> {
    serde_json::from_str::<Value>(source)
        .ok()
        .and_then(|v| {
            Some(
                (1..=v["cells"].as_array()?.len())
                    .map(|n| format!("cell-{n}"))
                    .collect(),
            )
        })
        .unwrap_or_default()
}

// Wave-one notebooks could have command-declared pieces but no cell pieces.
// Project their cells without rewriting the index on a read. A mutation only
// materializes the addressed page, keeping another page's undo independent.
pub(super) fn include_saved_cells(root: &Path, index: &mut Index, addressed: Option<&str>) {
    let names: Vec<_> = match addressed {
        None => index
            .iter()
            .filter(|(_, p)| p.form == "notebook")
            .map(|(name, _)| name.clone())
            .collect(),
        Some(name) if index.contains_key(name) => vec![name.into()],
        Some(name) => name
            .rsplit_once('/')
            .map(|(parent, _)| vec![parent.into()])
            .unwrap_or_default(),
    };
    for name in names {
        let Some(page) = index.get(&name) else {
            continue;
        };
        if page.form != "notebook" {
            continue;
        }
        let blob = &page.files[0];
        let first = page.pieces.first();
        // Content declarations come first on a wave-two show. A separately
        // renewed piece uses its entire saved file and keeps its one address.
        if first.is_some_and(|p| {
            p.source.as_ref().is_some_and(|s| {
                s.file == *blob && (s.selector.as_deref() == Some("cell-1") || s.selector.is_none())
            })
        }) {
            continue;
        }
        if blob.digest.len() != 64 || !blob.digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let path = format!("{DIR}/pages/files/{}", blob.digest);
        let Some(raw) = files::path(root, &path)
            .ok()
            .filter(|path| path.is_file())
            .and_then(|path| fs::read_to_string(path).ok())
        else {
            continue;
        };
        let mut pieces = vec![];
        for selector in notebook_pieces(&raw) {
            let mut exposed = selector.clone();
            while index.contains_key(&format!("{name}/{exposed}"))
                || (exposed != selector
                    && page.pieces.iter().any(|p| {
                        p.name == exposed
                            && p.source.as_ref().and_then(|s| s.selector.as_ref())
                                != Some(&selector)
                    }))
            {
                exposed.push_str("-option");
            }
            if let Some(already) = page.pieces.iter().find(|p| p.name == exposed) {
                pieces.push(already.clone());
            } else {
                pieces.push(PagePiece {
                    state: if page.selected.is_some() {
                        PageState::IdeaBin
                    } else {
                        page.state
                    },
                    source: Some(PieceSource {
                        file: blob.clone(),
                        form: page.form.clone(),
                        selector: Some(selector),
                    }),
                    name: exposed,
                    label: None,
                    binned: None,
                });
            }
        }
        if !pieces.is_empty() {
            let page = index.get_mut(&name).unwrap();
            let declared: BTreeSet<_> = pieces.iter().map(|p| p.name.clone()).collect();
            pieces.extend(
                std::mem::take(&mut page.pieces)
                    .into_iter()
                    .filter(|p| !declared.contains(&p.name)),
            );
            page.pieces = pieces;
        }
    }
}

// A selected React piece still uses the picture attached to its own file.
// Archived pieces have no companion manifest and use their saved output.
pub(super) fn requests_react_picture(
    page: &BoardPage,
    selected: Option<&PagePiece>,
    file: Option<&str>,
) -> bool {
    let Some(name) = file else { return false };
    let source = selected.and_then(|p| p.source.as_ref());
    source.map_or(page.form.as_str(), |s| s.form.as_str()) == "jsx"
        && source.is_none_or(|s| s.file == page.files[0])
        && page.files.iter().skip(1).any(|f| f.name == name)
        && Path::new(name)
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpeg" | "jpg" | "gif" | "webp" | "avif" | "bmp"
                )
            })
}

fn ordinal(selector: &str) -> Option<usize> {
    let n: usize = selector.strip_prefix("cell-")?.parse().ok()?;
    (format!("cell-{n}") == selector)
        .then_some(n)?
        .checked_sub(1)
}

pub(super) fn notebook_piece(bytes: &[u8], selector: &str) -> Option<Vec<u8>> {
    let mut book: Value = serde_json::from_slice(bytes).ok()?;
    let cell = book["cells"].as_array()?.get(ordinal(selector)?)?.clone();
    book["cells"] = Value::Array(vec![cell]);
    serde_json::to_vec(&book).ok()
}

#[derive(Clone)]
struct Target {
    root: PathBuf,
    blob: PageFile,
    form: String,
    ordinal: Option<usize>,
    sidecar: String,
}

impl Target {
    fn resolve(root: &Path, args: &PageCell) -> Result<Self, Error> {
        let mut index = decode(files::document(root, INDEX)?.as_deref())?;
        include_saved_cells(root, &mut index, Some(&args.name));
        let (parent, piece) = resolve(&index, &args.name)?;
        let page = &index[&parent];
        if page.version != args.version {
            return Err(conflict());
        }
        let piece = piece
            .as_ref()
            .or(page.selected.as_ref())
            .and_then(|n| page.pieces.iter().find(|p| &p.name == n));
        let source = piece.and_then(|p| p.source.as_ref());
        let blob = source.map_or(&page.files[0], |s| &s.file);
        let form = source.map_or(&page.form, |s| &s.form);
        if blob.digest.len() != 64 || !blob.digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(invalid("Invalid page digest."));
        }
        let selector = piece.and_then(|p| match &p.source {
            Some(s) => s.selector.as_deref(),
            None => Some(p.name.as_str()),
        });
        let ordinal = match (form.as_str(), selector, args.cell) {
            ("notebook", Some(s), Some(0)) => {
                Some(ordinal(s).ok_or_else(|| invalid("Choose a notebook cell."))?)
            }
            ("notebook", None, Some(n)) => Some(n as usize),
            ("cell" | "file", None, None) | ("jsx", _, None) => None,
            _ => return Err(invalid("Choose an executable page or notebook cell.")),
        };
        // Byte-identical files on two pages still own separate results. A build,
        // take-back, or read of the same cell by piece address finds its output.
        let jsx_piece = (form == "jsx").then_some(selector).flatten();
        let key =
            serde_json::to_vec(&(parent, &blob, ordinal, jsx_piece)).map_err(files::read_err)?;
        Ok(Self {
            root: root.into(),
            blob: blob.clone(),
            form: form.clone(),
            ordinal,
            sidecar: format!("{DIR}/pages/output/{}.json", agreement::digest(&key)),
        })
    }

    fn source(&self) -> Result<Vec<u8>, Error> {
        let path = files::path(
            &self.root,
            &format!("{DIR}/pages/files/{}", self.blob.digest),
        )?;
        let bytes = fs::read(path).map_err(files::read_err)?;
        if agreement::digest(&bytes) != self.blob.digest {
            return Err(conflict());
        }
        Ok(bytes)
    }

    fn save(&self, out: &CellOutput) -> Result<(), Error> {
        let path = files::path(&self.root, &self.sidecar)?;
        files::atomic(&path, &serde_json::to_vec(out).map_err(files::write_err)?)
    }

    fn last(&self) -> Result<Option<CellOutput>, Error> {
        let path = files::path(&self.root, &self.sidecar)?;
        match fs::File::open(path) {
            Ok(f) => serde_json::from_reader(f.take((OUTPUT_LIMIT * 8) as u64))
                .map(Some)
                .map_err(files::read_err),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(files::read_err(e)),
        }
    }
}

struct Job {
    stop: AtomicBool,
    changed: tokio::sync::watch::Sender<u32>,
    out: Mutex<CellOutput>,
}

type Jobs = Mutex<HashMap<PathBuf, Arc<Job>>>;

#[derive(Default)]
pub(crate) struct RunningCells(Arc<Jobs>);

impl Drop for RunningCells {
    fn drop(&mut self) {
        for job in self.0.lock().unwrap().values() {
            job.stop.store(true, Ordering::Release);
        }
    }
}

fn output(state: CellState, text: String) -> CellOutput {
    CellOutput {
        run: Uuid::now_v7().to_string(),
        sequence: 0,
        state,
        text,
        message: None,
        database: None,
    }
}

pub(crate) fn cell(cx: &mut Cx, mut args: PageCell) -> Option<Control> {
    let id = cx.id;
    let reply = |value| Some(call::PagesCell::reply(id, value));
    let project = match super::super::project(cx, Some(args.project_id)) {
        Ok(project) => project,
        Err(e) => return reply(Err(e)),
    };
    let root = Path::new(&project.folder);
    if let CellAction::Stop { run } | CellAction::Watch { run, .. } = &args.action {
        // A page renewal can arrive while a start reply is in flight.
        // Match the exact run within this open project even after a renewal.
        let dir = root.join(DIR).join("pages/output");
        let jobs = cx.core.plans.cells.0.lock().unwrap();
        for (_, job) in jobs
            .iter()
            .filter(|(path, _)| path.parent() == Some(dir.as_path()))
        {
            let out = job.out.lock().unwrap();
            if out.run != *run {
                continue;
            }
            if let CellAction::Watch { after, .. } = args.action {
                if out.sequence == after && out.state == CellState::Running {
                    let mut changed = job.changed.subscribe();
                    let job = job.clone();
                    let (link, id) = (cx.link.clone(), cx.id);
                    crate::serve::slow::spawn("pages.run", async move {
                        let _ = changed.changed().await;
                        let next = job.out.lock().unwrap().clone();
                        link.send(&call::PagesCell::reply(id, Ok(Some(next))));
                    });
                    return None;
                }
            } else {
                job.stop.store(true, Ordering::Release);
            }
            return reply(Ok(Some(out.clone())));
        }
        if matches!(args.action, CellAction::Watch { .. }) {
            args.action = CellAction::Read;
        }
    }
    let view = match &args.action {
        CellAction::RunNotebook { view } | CellAction::CloseNotebook { view } => view.clone(),
        _ => String::new(),
    };
    let key = (
        args.project_id,
        args.name.clone(),
        args.version.clone(),
        view,
    );
    if matches!(args.action, CellAction::CloseNotebook { .. }) {
        cx.link.notebooks.borrow_mut().remove(&key);
        return reply(Ok(None));
    }
    let result = with_lock(root, |root| Target::resolve(root, &args)).and_then(|target| {
        let notebook = target.form == "notebook";
        if matches!(args.action, CellAction::RunNotebook { .. }) {
            if !notebook {
                return Err(invalid("Choose a notebook cell."));
            }
            args.action = CellAction::Run { database: None };
        }
        let kernel = (notebook && matches!(args.action, CellAction::Run { .. }))
            .then(|| {
                let mut notebooks = cx.link.notebooks.borrow_mut();
                if notebooks.len() >= 32 && !notebooks.contains_key(&key) {
                    return Err(super::super::outbox::full());
                }
                notebooks.entry(key).or_default().sender()
            })
            .transpose()?;
        cx.core
            .plans
            .cells
            .apply_with_kernel(target, args.action, kernel)
    });
    reply(result)
}

impl RunningCells {
    pub(crate) fn active_in(&self, root: &Path) -> bool {
        self.0.lock().unwrap().iter().any(|(path, j)| {
            path.starts_with(root.join(DIR)) && j.out.lock().unwrap().state == CellState::Running
        })
    }
    #[cfg(all(test, unix))]
    fn apply(&self, target: Target, action: CellAction) -> Result<Option<CellOutput>, Error> {
        self.apply_with_kernel(target, action, None)
    }
    fn apply_with_kernel(
        &self,
        target: Target,
        action: CellAction,
        kernel: Option<std::sync::mpsc::Sender<Work>>,
    ) -> Result<Option<CellOutput>, Error> {
        let key = target.root.join(&target.sidecar);
        let mut jobs = self.0.lock().unwrap();
        let current = jobs.get(&key);
        match action {
            CellAction::RunNotebook { .. } | CellAction::CloseNotebook { .. } => {
                Err(invalid("Choose an open notebook."))
            }
            CellAction::Read | CellAction::Watch { .. } => match current {
                Some(job) => Ok(Some(job.out.lock().unwrap().clone())),
                None => target.last(),
            },
            CellAction::Stop { run } => {
                if let Some(job) = current {
                    let out = job.out.lock().unwrap();
                    if out.run != run {
                        return Err(conflict());
                    }
                    job.stop.store(true, Ordering::Release);
                    return Ok(Some(out.clone()));
                }
                target.last()
            }
            CellAction::SavePreview { markup } => {
                if target.form != "jsx" || markup.len() > OUTPUT_LIMIT {
                    return Err(invalid("Choose a React preview within 64 KiB."));
                }
                let out = output(CellState::Finished, markup);
                target.save(&out)?;
                Ok(Some(out))
            }
            CellAction::Run { database } => {
                if let Some(job) = current
                    && job.out.lock().unwrap().state == CellState::Running
                {
                    return Err(invalid("This cell is already running."));
                }
                // Bound queued notebook work, processes and unsaved failed
                // outputs together. Never evict a running cell or its result.
                if jobs.len() >= 128 && !jobs.contains_key(&key) {
                    return Err(super::super::outbox::full());
                }
                let spec = process::prepare(&target, database.clone())?;
                let mut initial = output(CellState::Running, String::new());
                initial.database = database;
                let job = Arc::new(Job {
                    stop: AtomicBool::new(false),
                    changed: tokio::sync::watch::channel(0).0,
                    out: Mutex::new(initial.clone()),
                });
                jobs.insert(key.clone(), job.clone());
                let owners = Arc::downgrade(&self.0);
                let work = Work {
                    owners,
                    target,
                    job,
                    program: spec,
                };
                let start = match kernel {
                    Some(queue) => queue
                        .send(work)
                        .map_err(|_| io::Error::other("Notebook kernel stopped.")),
                    None => std::thread::Builder::new()
                        .name("page-cell".into())
                        .spawn(move || finish(work, None))
                        .map(|_| ()),
                };
                if let Err(e) = start {
                    jobs.remove(&key);
                    return Err(files::write_err(e));
                }
                Ok(Some(initial))
            }
        }
    }
}

fn finish(work: Work, kernel: Option<&mut process::Kernel>) {
    let Work {
        owners,
        target,
        job,
        program: spec,
    } = work;
    let (state, message) = match kernel {
        Some(k) => k.run(&target.root, spec, &job),
        None => process::execute(&target.root, spec, &job, TIME_LIMIT, OUTPUT_LIMIT),
    }
    .unwrap_or_else(|e| (CellState::Failed, Some(e)));
    let Some(owners) = owners.upgrade() else {
        return;
    };
    let mut jobs = owners.lock().unwrap();
    let mut out = job.out.lock().unwrap();
    out.sequence += 1;
    out.state = state;
    out.message = message;
    match target.save(&out) {
        Ok(()) => {
            jobs.remove(&target.root.join(&target.sidecar));
        }
        Err(e) => {
            out.state = CellState::Failed;
            out.message = Some(format!("Could not store the cell output. {}", e.message));
        }
    }
    job.changed.send_replace(out.sequence);
}

#[cfg(test)]
#[path = "pages_run/tests.rs"]
mod tests;
