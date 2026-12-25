//! Attribute only reported writes when turns overlap. Shell searches are
//! best effort: no hook waits for one, even Stop.
use super::*;
use crate::{effects, serve::Core};
use align52_proto::board::{AnchorSample, Member};
use changed::{Cancel, Found, PATH_BYTES, PATHS, Stamp, Window};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const OPEN: usize = 16;
const CALL_BYTES: usize = 256;
const SHOWN: usize = 32;

#[derive(Default)]
pub(crate) struct Turns {
    active: BTreeMap<SessionId, Active>,
    searching: BTreeSet<PathBuf>,
}

#[derive(Clone)]
struct Shown {
    remote_text: Option<(String, String)>,
    generation: String,
    since: SystemTime,
}

struct Active {
    project_id: ProjectId,
    editing_turn: Option<u32>,
    evidence: Evidence,
    before: anchors::Turn,
    remote: Vec<AnchorSample>,
    since: Option<SystemTime>,
    shells: VecDeque<(String, SystemTime)>,
    pending: Vec<Window>,
    cancel: Arc<Cancel>,
    disabled: bool,
    shared: bool,
}

// Workers take only the bounded receipts. Shared publication state belongs
// to this turn alone. Never hold the shown map while touching the checkout.
#[derive(Clone, Default)]
pub(in crate::plan) struct Evidence {
    shown: Arc<Mutex<BTreeMap<String, Shown>>>,
    checkout: PathBuf,
    // A single receipt serves every shown page. A deletion can still be
    // attributed to a writer for an existing anchor.
    paths: BTreeMap<PathBuf, Option<Stamp>>,
    other_paths: BTreeSet<PathBuf>,
    bytes: usize,
    contested: bool,
}

impl Drop for Active {
    fn drop(&mut self) {
        self.cancel.stop();
    }
}

impl Active {
    fn begin(
        project_id: ProjectId,
        root: &Path,
        checkout: &Path,
        remind: bool,
        runner: bool,
        member: Option<Member>,
        wait: Option<std::sync::mpsc::Receiver<()>>,
    ) -> Result<Self, Error> {
        let checkout = receipt_path(checkout.to_owned());
        let before = if runner
            || !files::path(root, DIR)?
                .try_exists()
                .map_err(files::read_err)?
        {
            Default::default()
        } else {
            board::hook_locked(root, wait, |p| {
                let legacy_checkout = if member.is_some() { root } else { &checkout };
                anchors::observe(&p, legacy_checkout, None, |_| false)?;
                // Bound the old anchor samples too. On an oversized board
                // observe flags as usual, without claiming a turn reminder.
                let current = snapshot::load(root)?;
                let mut left = 256 * 1024usize;
                for (key, page) in &current.pages {
                    if page.anchors.is_empty() || page.state == PageState::IdeaBin {
                        continue;
                    }
                    let bytes = 512
                        + key.len()
                        + page.generation.as_ref().map_or(0, String::len)
                        + 256 * page.anchors.len();
                    let Some(rest) = left.checked_sub(bytes) else {
                        return Ok(Default::default());
                    };
                    left = rest;
                }
                anchors::begin(root, &checkout, member)
            })?
        };
        Ok(Self {
            project_id,
            editing_turn: None,
            evidence: Evidence {
                checkout,
                bytes: PATH_BYTES,
                ..Default::default()
            },
            before,
            remote: vec![],
            since: remind.then(changed::begin),
            shells: VecDeque::new(),
            pending: Vec::new(),
            cancel: Arc::default(),
            disabled: false,
            shared: false,
        })
    }
}
impl Evidence {
    fn show(&self, place: String, generation: String, remote_text: Option<(String, String)>) {
        let bytes = |key: &str, g: &str, text: &Option<(String, String)>| {
            key.len() + g.len() + text.as_ref().map_or(0, |(a, b)| a.len() + b.len())
        };
        let mut shown = self.shown.lock().unwrap();
        shown.remove(&place);
        let used: usize = shown
            .iter()
            .map(|(k, s)| bytes(k, &s.generation, &s.remote_text))
            .sum();
        if shown.len() < SHOWN && used + bytes(&place, &generation, &remote_text) <= 128 * 1024 {
            shown.insert(
                place,
                Shown {
                    remote_text,
                    generation,
                    since: changed::begin(),
                },
            );
        }
    }

    pub(super) fn showed(&self, place: String, page: &BoardPage) {
        if page.anchors.is_empty()
            && let Some(generation) = &page.generation
        {
            self.show(place, generation.clone(), None);
        } else {
            self.shown.lock().unwrap().remove(&place);
        }
    }

    pub(in crate::plan) fn showed_remote(&self, request: Uuid, title: String, body: String) {
        self.show(
            request.to_string(),
            request.to_string(),
            Some((title, body)),
        );
    }
    pub(in crate::plan) fn remote_candidates(&self) -> BTreeMap<String, Vec<String>> {
        let shown = self.shown.lock().unwrap().clone();
        shown
            .values()
            .filter_map(|s| {
                let (title, body) = s.remote_text.as_ref()?;
                let paths: Vec<_> = self.confirmed(s.since).collect();
                if paths.is_empty() {
                    return None;
                }
                Some((
                    s.generation.clone(),
                    anchors::inferred_names(&self.checkout, paths, title, body),
                ))
            })
            .collect()
    }
    pub(super) fn finished_build(&self, place: &str) {
        self.shown.lock().unwrap().remove(place);
    }
    pub(super) fn built(&self, place: &str, page: &BoardPage) -> Vec<String> {
        let Some(shown) = self.shown.lock().unwrap().get(place).cloned() else {
            return vec![];
        };
        if !matches!(page.state, PageState::Draft | PageState::Chosen)
            || page.generation.as_ref() != Some(&shown.generation)
            || !page.anchors.is_empty()
        {
            return vec![];
        }
        self.confirmed(shown.since).collect()
    }
    fn confirmed(&self, since: SystemTime) -> impl Iterator<Item = String> {
        self.paths.iter().filter_map(move |(path, observed)| {
            let stamp = (*observed)?;
            if self.contested || self.other_paths.contains(path) || !stamp.since(since) {
                return None;
            }
            let name = changed::changed(&self.checkout, path, since)?;
            (changed::current(&self.checkout, &name) == Some(stamp)).then_some(name)
        })
    }
    fn attributed(&self, path: &str) -> bool {
        let file = receipt_path(self.checkout.join(path));
        !self.contested && self.paths.contains_key(&file) && !self.other_paths.contains(&file)
    }
    fn record(&mut self, path: &Path, observed: Option<Stamp>, own: bool) {
        if own {
            if let Some(old) = self.paths.get_mut(path) {
                // Late shell results must not replace a newer receipt.
                if !matches!((*old,observed),(Some(a),Some(b)) if a.time>b.time) {
                    *old = observed;
                }
                return;
            }
        } else if self.other_paths.contains(path) {
            return;
        }
        let size = path.as_os_str().len();
        if self.bytes < size || self.paths.len() + self.other_paths.len() >= PATHS {
            // An unrecorded *other* writer could contest anything.
            self.contested |= !own;
            return;
        }
        self.bytes -= size;
        if own {
            self.paths.insert(path.to_owned(), observed);
        } else {
            self.other_paths.insert(path.to_owned());
        }
    }
}
impl Active {
    fn attributed(&self, path: &str) -> bool {
        !self.shared || self.evidence.attributed(path)
    }
    fn reminder(&self) -> Option<String> {
        let path = self.evidence.confirmed(self.since?).next()?;
        let name: String = path
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(80)
            .collect();
        Some(format!(
            "You changed {name} — show the decision as a picture in pieces with `align52 show <file>` (`.align52/kit.css` gives HTML the board's look)."
        ))
    }
    fn end(
        &self,
        root: &Path,
        quiet: bool,
        wait: Option<std::sync::mpsc::Receiver<()>>,
    ) -> Result<Option<String>, Error> {
        if !files::path(root, DIR)?
            .try_exists()
            .map_err(files::read_err)?
        {
            return Ok(None);
        }
        board::hook_locked(root, wait, |p| {
            anchors::observe(&p, &self.evidence.checkout, Some(&self.before), |path| {
                !quiet && self.attributed(path)
            })
        })
    }
    fn disable(&mut self) {
        self.disabled = true;
        self.cancel.stop();
        self.shells.clear();
        self.pending.clear();
    }
}

struct Job {
    checkout: PathBuf,
    id: SessionId,
    cancel: Arc<Cancel>,
    windows: Vec<Window>,
}
impl Turns {
    fn insert(&mut self, id: SessionId, mut turn: Active) {
        if self.active.contains_key(&id) {
            return;
        }
        for active in self
            .active
            .values_mut()
            .filter(|a| a.evidence.checkout == turn.evidence.checkout)
        {
            active.shared = true;
            active.disable();
            turn.shared = true;
        }
        if turn.shared {
            turn.disable();
        }
        self.active.insert(id, turn);
    }

    fn shell(&mut self, id: SessionId, remind: bool, hook: PageHook) -> Option<Job> {
        let turn = self.active.get_mut(&id)?;
        if turn.disabled {
            return None;
        }
        match hook {
            PageHook::PageShellBegin { call } => {
                if ((remind && turn.since.is_some())
                    || !turn.evidence.shown.lock().unwrap().is_empty())
                    && call.len() <= CALL_BYTES
                    && !turn.shells.iter().any(|(key, _)| *key == call)
                {
                    // Not all adapters forward failures. Evict the oldest
                    // unmatched call so missing posts cannot starve new ones.
                    if turn.shells.len() == OPEN {
                        turn.shells.pop_front();
                    }
                    turn.shells.push_back((call, changed::begin()));
                }
                None
            }
            PageHook::PageShellEnd { call } => {
                let cancelled = call.strip_prefix(crate::agents::page_turn::CANCELLED);
                let key = cancelled.unwrap_or(&call);
                let pos = turn.shells.iter().position(|(id, _)| id == key)?;
                let (_, start) = turn.shells.remove(pos)?;
                if cancelled.is_some() {
                    return None;
                }
                if turn.pending.len() < OPEN {
                    turn.pending.push((start, SystemTime::now()));
                }
                self.next(id)
            }
            _ => unreachable!(),
        }
    }

    fn next(&mut self, id: SessionId) -> Option<Job> {
        let turn = self.active.get_mut(&id)?;
        if turn.pending.is_empty() || !self.searching.insert(turn.evidence.checkout.clone()) {
            return None;
        }
        Some(Job {
            checkout: turn.evidence.checkout.clone(),
            id,
            cancel: turn.cancel.clone(),
            windows: std::mem::take(&mut turn.pending),
        })
    }

    fn complete(&mut self, job: Job, found: Option<Found>) -> Option<Job> {
        self.searching.remove(&job.checkout);
        if let Some(turn) = self.active.get_mut(&job.id)
            && Arc::ptr_eq(&turn.cancel, &job.cancel)
            && !turn.disabled
        {
            if let Some(paths) = found {
                for (path, stamp) in paths {
                    turn.evidence.record(&path, Some(stamp), true);
                }
            } else {
                turn.disable();
            }
        }
        // A new turn in this checkout can start before cancellation finishes.
        let id = self
            .active
            .iter()
            .find(|(_, a)| a.evidence.checkout == job.checkout && !a.pending.is_empty())?
            .0;
        self.next(*id)
    }
    pub(in crate::plan) fn active(&mut self, id: SessionId, turn: u32) -> Option<&Evidence> {
        let active = self.active.get_mut(&id)?;
        if active.editing_turn.replace(turn) != Some(turn) {
            active.evidence.shown = Default::default();
        }
        Some(&active.evidence)
    }
    pub(in crate::plan) fn samples(&mut self, id: SessionId, before: Vec<AnchorSample>) {
        if let Some(turn) = self.active.get_mut(&id) {
            turn.remote = before;
        }
    }
    pub(crate) fn forget(&mut self, id: SessionId) {
        self.active.remove(&id);
    }
    pub(crate) fn clear_project(&mut self, project_id: ProjectId) {
        self.active.retain(|_, turn| turn.project_id != project_id);
    }
    fn record(&mut self, id: SessionId, paths: Vec<(PathBuf, Option<Stamp>)>, overflow: bool) {
        let Some(turn) = self.active.get(&id) else {
            return;
        };
        let checkout = turn.evidence.checkout.clone();
        for (session, turn) in self
            .active
            .iter_mut()
            .filter(|(_, a)| a.evidence.checkout == checkout)
        {
            for (p, s) in &paths {
                turn.evidence.record(p, *s, *session == id);
            }
            turn.evidence.contested |= overflow && *session != id;
        }
    }

    #[cfg(test)]
    fn begin(
        &mut self,
        id: SessionId,
        root: &Path,
        checkout: &Path,
        remind: bool,
    ) -> Result<(), Error> {
        self.insert(
            id,
            Active::begin(ProjectId::mint(), root, checkout, remind, false, None, None)?,
        );
        Ok(())
    }
    #[cfg(test)]
    fn writes(&mut self, id: SessionId, cwd: &Path, paths: Vec<String>) {
        let (paths, overflow) = receipts(&self.active[&id].evidence.checkout, cwd, paths);
        self.record(id, paths, overflow);
    }
    #[cfg(test)]
    fn end(&mut self, id: SessionId, root: &Path, quiet: bool) -> Result<Option<String>, Error> {
        self.active
            .remove(&id)
            .map(|t| t.end(root, quiet, None))
            .unwrap_or(Ok(None))
    }
}

fn receipts(
    checkout: &Path,
    cwd: &Path,
    paths: Vec<String>,
) -> (Vec<(PathBuf, Option<Stamp>)>, bool) {
    let mut overflow = paths.len() > PATHS;
    let mut left = PATH_BYTES;
    let paths = paths
        .into_iter()
        .take(PATHS)
        .filter_map(|p| {
            let path = receipt_path(cwd.join(p));
            let name = changed::name(checkout, &path)?;
            let Some(rest) = left.checked_sub(path.as_os_str().len()) else {
                overflow = true;
                return None;
            };
            left = rest;
            let stamp = changed::current(checkout, &name);
            Some((path, stamp))
        })
        .collect();
    (paths, overflow)
}

pub(crate) fn shell(core: &mut Core, session: SessionId, hook: PageHook) {
    let remind = !core.plan_runs.board_spoken.contains(&session);
    let Some(mut job) = core.plan_runs.page_turns.shell(session, remind, hook) else {
        return;
    };
    let weak = core.me.clone();
    crate::serve::slow::spawn("board.search", async move {
        loop {
            let checkout = job.checkout.clone();
            let cancel = job.cancel.clone();
            let windows = std::mem::take(&mut job.windows);
            let found =
                tokio::task::spawn_blocking(move || changed::search(&checkout, &windows, &cancel))
                    .await
                    .unwrap_or_default();
            let Some(core) = weak.upgrade() else {
                return;
            };
            match core.borrow_mut().plan_runs.page_turns.complete(job, found) {
                Some(next) => job = next,
                None => return,
            }
        }
    });
}
// Apply the same identity to a reported edit and its anchor, including when a
// deleted file can no longer be canonicalized.
pub(super) fn receipt_path(path: PathBuf) -> PathBuf {
    crate::terminal::folder(path.canonicalize().unwrap_or(path))
}

pub(crate) fn checkout<'a>(root: &'a Path, cwd: &'a Path) -> Option<&'a Path> {
    if crate::terminal::folder(cwd.into()).starts_with(root)
        && cwd
            .canonicalize()
            .is_ok_and(|p| crate::terminal::folder(p).starts_with(root))
    {
        Some(root)
    } else {
        cwd.ancestors()
            .find(|p| crate::isolate::Git::worker_project(p).as_deref() == Some(root))
    }
}

pub(in crate::plan) struct Reply {
    pub context: Option<String>,
    pub checkout: PathBuf,
    pub member: Option<Member>,
    pub samples: Vec<AnchorSample>,
}

/// Checkout discovery, receipt validation and both locked observations can
/// all touch a slow volume. Only admission and attribution need the core.
pub(in crate::plan) async fn answer(
    core: &RefCell<Core>,
    session: &Session,
    hook: &PageHook,
    level: BoardLevel,
    current: impl Fn(&Core) -> bool,
    wait: Option<std::sync::mpsc::Receiver<()>>,
) -> Result<Option<Reply>, Error> {
    let (id, project) = (session.id, session.project_id);
    let (root, runner, mut member, remind, known) = {
        let mut core = core.borrow_mut();
        let Some(p) = effects::read(&mut core, |tx| tx.project(project))?
            .filter(|p| p.kind == ProjectKind::Folder)
        else {
            return Ok(None);
        };
        let member = core
            .boards
            .saved
            .get(&project)
            .and_then(|s| s.bind.board.place(s.bind.member_target, project))
            .cloned();
        let remind = level == BoardLevel::Remind
            && (session.adopted || core.plan_runs.person_started.contains(&id))
            && !core.plan_runs.board_spoken.contains(&id);
        let known = core
            .plan_runs
            .page_turns
            .active
            .get(&id)
            .map(|t| t.evidence.checkout.clone());
        (
            PathBuf::from(p.folder),
            core.boards.runner(project),
            member,
            remind,
            known,
        )
    };
    let cwd = PathBuf::from(&session.cwd);
    let existing = known.is_some();
    let checkout = if let Some(path) = known {
        path
    } else {
        if *hook != PageHook::PageBegin && !(runner && matches!(hook, PageHook::PageEnd { .. })) {
            return Ok(None);
        }
        let (root, cwd) = (root.clone(), cwd.clone());
        let Some(path) =
            tokio::task::spawn_blocking(move || checkout(&root, &cwd).map(Path::to_owned))
                .await
                .map_err(files::read_err)?
        else {
            return Ok(None);
        };
        path
    };
    if !current(&core.borrow()) {
        return Ok(None);
    }
    if checkout != root
        && let Some(m) = &mut member
    {
        m.checkout = effects::read(&mut core.borrow_mut(), |tx| tx.worktrees())?
            .into_iter()
            .find(|t| {
                t.project_id == Some(project)
                    && t.workdir
                        .as_ref()
                        .is_some_and(|w| Path::new(&w.path) == checkout)
            })
            .ok_or_else(board::denied)?
            .id
            .uuid()
            .to_string();
    }
    let remind = remind && checkout == root;
    let mut reply = Reply {
        checkout: checkout.clone(),
        member: member.clone(),
        context: None,
        samples: vec![],
    };
    match hook {
        PageHook::PageBegin if !existing => {
            let turn = tokio::task::spawn_blocking(move || {
                Active::begin(project, &root, &checkout, remind, runner, member, wait)
            })
            .await
            .map_err(files::read_err)??;
            let mut core = core.borrow_mut();
            if !current(&core) {
                return Ok(None);
            }
            core.plan_runs.page_turns.insert(id, turn);
        }
        PageHook::PageWrites { cwd: dir, paths } if existing && !paths.is_empty() => {
            let cwd = cwd.join(dir.as_deref().unwrap_or_default());
            let paths = paths.clone();
            let (paths, overflow) =
                tokio::task::spawn_blocking(move || receipts(&checkout, &cwd, paths))
                    .await
                    .map_err(files::read_err)?;
            let mut core = core.borrow_mut();
            if !current(&core) {
                return Ok(None);
            }
            core.plan_runs.page_turns.record(id, paths, overflow);
        }
        PageHook::PageEnd { quiet } => {
            let quiet = *quiet;
            let turn = core.borrow_mut().plan_runs.page_turns.active.remove(&id);
            if let Some(t) = &turn {
                t.cancel.stop();
            }
            let (context, reminder, samples) = tokio::task::spawn_blocking(move || {
                let Some(turn) = turn else {
                    return Ok((None, None, vec![]));
                };
                let mut samples = vec![];
                if runner && !turn.remote.is_empty() {
                    let before = &turn.remote;
                    let names = before.iter().map(|s| s.anchor.clone()).collect::<Vec<_>>();
                    samples = board::measurements(&checkout, &names)?
                        .into_iter()
                        .zip(before)
                        .filter(|(now, was)| {
                            now != *was && turn.attributed(now.anchor.split(':').next().unwrap())
                        })
                        .map(|(s, _)| s)
                        .collect();
                }
                let context = if runner {
                    None
                } else {
                    turn.end(&root, quiet, wait)?
                };
                let reminder = if remind && !quiet {
                    turn.reminder()
                } else {
                    None
                };
                Ok::<_, Error>((context, reminder, samples))
            })
            .await
            .map_err(files::read_err)??;
            let mut core = core.borrow_mut();
            if !current(&core) {
                return Ok(None);
            }
            reply.samples = samples;
            reply.context = context;
            if let Some(reminder) = reminder
                && core.plan_runs.board_spoken.insert(id)
            {
                reply.context = Some(match reply.context {
                    Some(anchor) => format!("{anchor}\n{reminder}"),
                    None => reminder,
                });
            }
            core.plans.signal(project);
        }
        _ => {}
    }
    Ok(Some(reply))
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_board_lock_does_not_hold_a_turn_open() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir_all(root.join(DIR)).unwrap();
        let lock = crate::plan::open_folder_lock(&root).unwrap();
        lock.lock().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut turns = Turns::default();
            let id = SessionId::try_from(Uuid::now_v7()).unwrap();
            turns.begin(id, &root, &root, true).unwrap();
            assert!(turns.active.contains_key(&id));
            turns.end(id, &root, false).unwrap();
            send.send(turns.active.len()).unwrap();
        });
        let result = receive.recv_timeout(std::time::Duration::from_secs(5));
        drop(lock);
        worker.join().unwrap();
        assert_eq!(result.unwrap(), 0);
    }
    fn fixture(root: &Path) -> (Turns, SessionId) {
        let mut turns = Turns::default();
        let id = SessionId::try_from(Uuid::now_v7()).unwrap();
        turns.insert(
            id,
            Active::begin(ProjectId::mint(), root, root, true, true, None, None).unwrap(),
        );
        (turns, id)
    }

    #[test]
    fn shell_hooks_on_service_open_no_files_and_list_no_folders() {
        use super::super::changed::IO;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for folder in ["src", ".tmp", "node_modules"] {
            let folder = root.join(folder);
            fs::create_dir(&folder).unwrap();
            for i in 0..100 {
                fs::write(folder.join(i.to_string()), [0u8; 1024]).unwrap();
            }
        }
        let (mut turns, id) = fixture(root);
        changed::after_tick(changed::current(root, "node_modules/99").unwrap().time);
        IO.set((0, 0, 0));
        let call = "one".to_owned();
        let start = std::time::Instant::now();
        turns.shell(id, true, PageHook::PageShellBegin { call: call.clone() });
        let begin = start.elapsed();
        let start = std::time::Instant::now();
        let job = turns
            .shell(id, true, PageHook::PageShellEnd { call })
            .unwrap();
        let end = start.elapsed();
        let (opened, bytes, listed) = IO.get();
        crate::serve::say(format_args!(
            "shell begin {begin:?}, end {end:?}, service opened={opened} bytes={bytes} listed={listed}"
        ));
        assert_eq!((opened, bytes, listed), (0, 0, 0));
        let (job, found, counts) = std::thread::spawn(move || {
            let found = changed::search(&job.checkout, &job.windows, &job.cancel);
            (job, found, IO.get())
        })
        .join()
        .unwrap();
        assert_eq!(counts, (0, 0, 3)); // root, src, .tmp
        assert!(found.as_ref().unwrap().is_empty());
        assert!(turns.complete(job, found).is_none());
        assert_eq!(IO.get(), (0, 0, 0));
    }

    #[test]
    fn failed_shell_hooks_leave_no_command_records() {
        use crate::agents::page_turn::boundary;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (mut turns, id) = fixture(root);
        let mut peak = 0;
        for i in 0..1000 {
            for event in [
                "PreToolUse",
                if i % 2 == 0 {
                    "PostToolUse"
                } else {
                    "PostToolUseFailure"
                },
            ] {
                let payload = serde_json::json!({"hook_event_name":event, "tool_name":"Bash", "tool_use_id":format!("call-{i}"), "tool_response":{"is_error":event != "PreToolUse"}});
                if let Some(hook) = boundary("claude", &payload) {
                    assert!(turns.shell(id, true, hook).is_none());
                }
            }
            peak = peak.max(turns.active[&id].shells.len() + turns.active[&id].pending.len());
        }
        crate::serve::say(format_args!(
            "1000 failed commands, peak retained after failure={peak}"
        ));
        assert_eq!(peak, 0);
    }

    fn command(turns: &mut Turns, id: SessionId, call: &str) -> Option<Job> {
        turns.shell(id, true, PageHook::PageShellBegin { call: call.into() });
        turns.shell(id, true, PageHook::PageShellEnd { call: call.into() })
    }

    #[test]
    fn only_one_search_runs_and_late_results_cannot_enter_a_new_or_shared_turn() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (mut turns, id) = fixture(root);
        let first = command(&mut turns, id, "first").unwrap();
        assert!(command(&mut turns, id, "next").is_none());
        let next = turns.complete(first, Some(vec![])).unwrap();
        fs::write(root.join("stale"), "stale").unwrap();
        let found = vec![(root.join("stale"), changed::current(root, "stale").unwrap())];
        turns.forget(id);
        turns.insert(
            id,
            Active::begin(ProjectId::mint(), root, root, true, true, None, None).unwrap(),
        );
        assert!(command(&mut turns, id, "new").is_none());
        assert!(changed::search(root, &next.windows, &next.cancel).is_none());
        let new = turns.complete(next, Some(found.clone())).unwrap();
        assert!(turns.active[&id].evidence.paths.is_empty());
        let other = SessionId::try_from(Uuid::now_v7()).unwrap();
        turns.insert(
            other,
            Active::begin(ProjectId::mint(), root, root, true, true, None, None).unwrap(),
        );
        assert!(turns.complete(new, Some(found)).is_none());
        assert!(turns.active[&id].evidence.paths.is_empty());
        assert!(turns.active[&id].shared && turns.active[&other].shared);
    }

    #[test]
    fn over_budget_stops_searches_for_this_turn_only_and_explicit_writes_still_count() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::terminal::folder(dir.path().canonicalize().unwrap());
        let (mut turns, id) = fixture(&root);
        let job = command(&mut turns, id, "first").unwrap();
        assert!(command(&mut turns, id, "pending").is_none());
        assert!(turns.complete(job, None).is_none());
        assert!(command(&mut turns, id, "last").is_none());
        fs::write(root.join("timer.rs"), "after").unwrap();
        turns.writes(id, &root, vec!["timer.rs".into()]);
        assert!(turns.active[&id].reminder().unwrap().contains("timer.rs"));
        turns.forget(id);
        turns.insert(
            id,
            Active::begin(ProjectId::mint(), &root, &root, true, true, None, None).unwrap(),
        );
        assert!(command(&mut turns, id, "new").is_some());
    }

    #[test]
    fn missing_posts_long_receipts_and_remote_pages_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let (mut turns, id) = fixture(dir.path());
        for i in 0..10_000 {
            turns.shell(
                id,
                true,
                PageHook::PageShellBegin {
                    call: format!("{i:0256}"),
                },
            );
        }
        let turn = turns.active.get_mut(&id).unwrap();
        assert_eq!(turn.shells.len(), OPEN);
        assert!(turn.shells.back().unwrap().0.ends_with("9999"));
        for i in 0..10_000 {
            turn.evidence
                .record(Path::new(&format!("{i:0400}")), None, i % 2 == 0);
        }
        for _ in 0..100 {
            turn.evidence
                .showed_remote(Uuid::new_v4(), "title".into(), "x".repeat(8192));
        }
        let names = turn
            .evidence
            .paths
            .keys()
            .chain(turn.evidence.other_paths.iter())
            .map(|p| p.as_os_str().len())
            .sum::<usize>();
        assert!(turn.evidence.contested && names <= PATH_BYTES);
        assert!(turn.evidence.shown.lock().unwrap().len() <= 15);
        assert!(turn.evidence.paths.len() + turn.evidence.other_paths.len() <= PATHS);
        crate::serve::say(format_args!(
            "after 10,000 unmatched begins and receipts: {} open, {} path bytes, {} shown",
            turn.shells.len(),
            names,
            turn.evidence.shown.lock().unwrap().len()
        ));
    }

    #[test]
    fn built_derives_only_this_show_and_turns_confirmed_writes() {
        let folder = tempfile::tempdir().unwrap();
        let root = crate::terminal::folder(folder.path().canonicalize().unwrap());
        let id = SessionId::try_from(Uuid::now_v7()).unwrap();
        let other = SessionId::try_from(Uuid::now_v7()).unwrap();
        let mut turns = Turns::default();
        turns.begin(id, &root, &root, false).unwrap();
        let write = |path, text| fs::write(root.join(path), text).unwrap();
        let receipt = |turns: &mut Turns, session, path: &str| {
            turns.writes(session, &root, vec![path.into()]);
        };
        write("earlier.rs", "earlier");
        receipt(&mut turns, id, "earlier.rs");
        changed::after_tick(changed::current(&root, "earlier.rs").unwrap().time);
        let maker = PageMaker {
            target: None,
            agent: "fixture".into(),
            session: Some(id),
        };
        let show = ShowPage {
            run_reason: None,
            files: vec!["decision.md".into()],
            source_path: None,
            area: Some("timer".into()),
            name: Some("decision".into()),
            title: None,
            pieces: vec![],
            threads: vec![],
            anchors: vec![],
            fresh_name: None,
            answer: None,
            marks: None,
            pick_one: None,
        };
        let build = |turns: &mut Turns, name: &str| {
            let edit = PageEdit::Built { name: name.into() };
            let turn = turns.active(id, 1);
            let before = locked(&root, |p| Ok(snapshot::load(&p.root)?.pages.clone())).unwrap();
            let prepared = Prepared::new(&root, &root, &edit, &[], turn, None, before).unwrap();
            locked(&root, |p| {
                p.edit_pages_from(&root, edit, vec![], maker.clone(), turn, Some(prepared))
            })
            .unwrap()
        };
        let publish = |turns: &mut Turns, name: &str| {
            let edit = PageEdit::Show(ShowPage {
                name: Some(name.into()),
                ..show.clone()
            });
            let input =
                vec![b"Pause uses pauseTimer. Missing: ghost. Ambiguous: duplicate.".to_vec()];
            let turn = turns.active(id, 1);
            let before = locked(&root, |p| Ok(snapshot::load(&p.root)?.pages.clone())).unwrap();
            let prepared = Prepared::new(&root, &root, &edit, &input, turn, None, before).unwrap();
            locked(&root, |p| {
                p.edit_pages_from(&root, edit, input, maker.clone(), turn, Some(prepared))
            })
            .unwrap()
        };
        publish(&mut turns, "decision");
        publish(&mut turns, "later");
        turns.begin(other, &root, &root, false).unwrap();
        write(
            "timer.ts",
            "function pauseTimer() {}\nfunction extra() {}\nfunction duplicate() {}\nfunction duplicate() {}",
        );
        receipt(&mut turns, id, "timer.ts");
        receipt(&mut turns, id, "earlier.rs"); // reported but unchanged since show
        write("unreported.rs", "unknown writer");
        write("contested.rs", "two writers");
        receipt(&mut turns, id, "contested.rs");
        receipt(&mut turns, other, "contested.rs");
        write("overwritten.rs", "own bytes");
        receipt(&mut turns, id, "overwritten.rs");
        write("overwritten.rs", "unknown writer");
        write("gone.rs", "temporary");
        receipt(&mut turns, id, "gone.rs");
        fs::remove_file(root.join("gone.rs")).unwrap();
        assert_eq!(
            build(&mut turns, "decision"),
            "Built timer/decision. Describes timer.ts."
        );
        let index = index(&root).unwrap();
        let page = index.pages.iter().find(|p| p.name == "decision").unwrap();
        let anchors: Vec<_> = page
            .anchors
            .iter()
            .map(|a| (a.path.as_str(), a.symbol.as_deref()))
            .collect();
        assert_eq!(
            anchors,
            [("timer.ts", None), ("timer.ts", Some("pauseTimer"))]
        );
        assert!(page.anchors.iter().all(|a| a.fingerprint.is_some()));
        // A session turn can advance even if the previous Stop was never delivered.
        turns.active(id, 2).unwrap();
        assert_eq!(build(&mut turns, "later"), "Built timer/later.");
        publish(&mut turns, "next");
        assert!(turns.end(id, &root, false).unwrap().is_none());
        turns.begin(id, &root, &root, false).unwrap();
        assert_eq!(build(&mut turns, "next"), "Built timer/next.");

        // Moving a draft through chosen before building in the same turn still derives anchors.
        publish(&mut turns, "approved");
        locked(&root, |p| {
            p.edit_pages_from(
                &root,
                PageEdit::Chosen {
                    name: "approved".into(),
                    text: "Ship pauseTimer".into(),
                },
                vec![],
                maker.clone(),
                turns.active(id, 1),
                None,
            )
        })
        .unwrap();
        write("approved.ts", "function pauseTimer() {}");
        receipt(&mut turns, id, "approved.ts");
        assert_eq!(
            build(&mut turns, "approved"),
            "Built timer/approved. Describes approved.ts."
        );
    }

    #[test]
    fn overlapping_turns_attribute_a_change_once_and_leave_contested_files_flagged() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        let file = root.join("src").join("clock.rs");
        fs::write(&file, "fn clock() { tick(0); }").unwrap();
        for name in ["minute", "dial"] {
            let submit = ShowPage {
                run_reason: None,
                fresh_name: None,
                files: vec!["clock.md".into()],
                source_path: None,
                area: None,
                name: Some(name.into()),
                title: None,
                pieces: vec![],
                threads: vec![],
                anchors: vec![r"src\clock.rs:clock".into()],
                answer: None,
                marks: None,
                pick_one: None,
            };
            locked(&root, |p| {
                p.edit_pages(
                    PageEdit::Show(submit),
                    vec![b"# Time".to_vec()],
                    PageMaker {
                        target: None,
                        agent: "fixture".into(),
                        session: None,
                    },
                )
            })
            .unwrap();
        }
        // Reopen one page from a pre-normalization index.
        let index_file = files::path(&root, &format!("{DIR}/{INDEX}")).unwrap();
        let raw = fs::read_to_string(&index_file).unwrap();
        assert!(raw.contains("src/clock.rs"));
        fs::write(
            index_file,
            raw.replacen("src/clock.rs", r"src\\clock.rs", 1),
        )
        .unwrap();
        let mut turns = Turns::default();
        let first = SessionId::try_from(Uuid::now_v7()).unwrap();
        let second = SessionId::try_from(Uuid::now_v7()).unwrap();
        for id in [first, second] {
            turns.begin(id, &root, &root, false).unwrap();
        }
        fs::write(&file, "fn clock() { tick(1); }").unwrap();
        turns.writes(second, &root, vec!["src/clock.rs".into()]);
        assert_eq!(turns.end(first, &root, false).unwrap(), None);
        assert!(
            turns
                .end(second, &root, false)
                .unwrap()
                .unwrap()
                .contains("dial, minute.")
        );
        assert_eq!(turns.end(second, &root, false).unwrap(), None);
        for id in [first, second] {
            turns.begin(id, &root, &root, false).unwrap();
        }
        for id in [first, second] {
            turns.writes(id, &root, vec!["src/clock.rs".into()]);
        }
        fs::write(&file, "fn renamed() {}").unwrap();
        assert_eq!(turns.end(first, &root, false).unwrap(), None);
        assert_eq!(turns.end(second, &root, false).unwrap(), None);
        assert!(
            index(&root)
                .unwrap()
                .pages
                .iter()
                .all(|p| p.described_files_changed)
        );
    }

    #[test]
    fn clear_project_removes_only_target_projects_turns() {
        let dir_a = tempfile::tempdir().unwrap();
        let dir_b = tempfile::tempdir().unwrap();
        let root_a = crate::terminal::folder(dir_a.path().canonicalize().unwrap());
        let root_b = crate::terminal::folder(dir_b.path().canonicalize().unwrap());
        let proj_a = ProjectId::mint();
        let proj_b = ProjectId::mint();
        let sess_a = SessionId::try_from(Uuid::now_v7()).unwrap();
        let sess_b = SessionId::try_from(Uuid::now_v7()).unwrap();
        let mut turns = Turns::default();
        turns.insert(
            sess_a,
            Active::begin(proj_a, &root_a, &root_a, false, true, None, None).unwrap(),
        );
        turns.insert(
            sess_b,
            Active::begin(proj_b, &root_b, &root_b, false, true, None, None).unwrap(),
        );
        assert!(turns.active.contains_key(&sess_a));
        assert!(turns.active.contains_key(&sess_b));
        turns.clear_project(proj_a);
        assert!(!turns.active.contains_key(&sess_a));
        assert!(turns.active.contains_key(&sess_b));
    }
}
