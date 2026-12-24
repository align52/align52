//! A prompt owns a snapshot of its checkout. In an overlapping turn, require a
//! matching tool write before attributing an observed change to a particular agent.
use super::*;
use crate::{effects, serve::Core};

#[derive(Default)]
pub(crate) struct Turns(BTreeMap<SessionId, Active>);
struct Shown {
    remote_text: Option<(String, String)>,
    generation: String,
    baseline: super::changed::Baseline,
    writes: BTreeMap<PathBuf, String>,
}

pub(in crate::plan) struct Active {
    project_id: ProjectId,
    editing_turn: Option<u32>,
    shown: BTreeMap<String, Shown>,
    checkout: PathBuf,
    before: anchors::Turn,
    baseline: Option<super::changed::Baseline>,
    shells: BTreeMap<String, super::changed::Baseline>,
    shared: bool,
    paths: BTreeSet<PathBuf>,
    other_paths: BTreeSet<PathBuf>,
}

impl Active {
    pub(super) fn showed(&mut self, place: String, page: &BoardPage) {
        self.shown.remove(&place);
        if page.anchors.is_empty()
            && let Some(generation) = &page.generation
            && let Some(baseline) = super::changed::Baseline::take(&self.checkout)
        {
            self.shown.insert(
                place,
                Shown {
                    remote_text: None,
                    generation: generation.clone(),
                    baseline,
                    writes: BTreeMap::new(),
                },
            );
        }
    }

    pub(in crate::plan) fn showed_remote(&mut self, request: Uuid, title: String, body: String) {
        if let Some(baseline) = super::changed::Baseline::take(&self.checkout) {
            let generation = request.to_string();
            self.shown.insert(
                generation.clone(),
                Shown {
                    generation,
                    baseline,
                    writes: Default::default(),
                    remote_text: Some((title, body)),
                },
            );
        }
    }
    pub(in crate::plan) fn remote_candidates(&self) -> BTreeMap<String, Vec<String>> {
        self.shown
            .values()
            .filter_map(|s| {
                let (title, body) = s.remote_text.as_ref()?;
                let paths = self.confirmed_paths(s);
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
    pub(super) fn finished_build(&mut self, place: &str) {
        self.shown.remove(place);
    }
    pub(super) fn built(&self, place: &str, page: &BoardPage) -> Vec<String> {
        let Some(shown) = self.shown.get(place) else {
            return vec![];
        };
        if !matches!(page.state, PageState::Draft | PageState::Chosen)
            || page.generation.as_ref() != Some(&shown.generation)
            || !page.anchors.is_empty()
        {
            return vec![];
        }
        self.confirmed_paths(shown)
    }
    fn confirmed_paths(&self, shown: &Shown) -> Vec<String> {
        shown
            .writes
            .iter()
            .filter_map(|(path, observed)| {
                if self.other_paths.contains(path) {
                    return None;
                }
                let name = shown.baseline.changed(&self.checkout, path)?;
                let file = files::path(&self.checkout, &name).ok()?;
                (file.is_file() && file_digest(&file).ok().as_ref() == Some(observed))
                    .then_some(name)
            })
            .collect()
    }
}
impl Turns {
    pub(in crate::plan) fn active(&mut self, id: SessionId, turn: u32) -> Option<&mut Active> {
        let active = self.0.get_mut(&id)?;
        if active.editing_turn.replace(turn) != Some(turn) {
            active.shown.clear();
        }
        Some(active)
    }
    pub(crate) fn attributed(&self, id: SessionId, path: &str) -> bool {
        self.0.get(&id).is_some_and(|a| {
            let p = receipt_path(a.checkout.join(path));
            !a.shared || (a.paths.contains(&p) && !a.other_paths.contains(&p))
        })
    }
    pub(crate) fn forget(&mut self, id: SessionId) {
        self.0.remove(&id);
    }
    pub(crate) fn clear_project(&mut self, project_id: ProjectId) {
        self.0.retain(|_, turn| turn.project_id != project_id);
    }
    #[cfg(test)]
    fn begin(
        &mut self,
        id: SessionId,
        root: &Path,
        checkout: &Path,
        remind: bool,
    ) -> Result<(), Error> {
        self.begin_at(ProjectId::mint(), id, root, checkout, remind, false, None)
    }
    #[allow(clippy::too_many_arguments)]
    fn begin_at(
        &mut self,
        project_id: ProjectId,
        id: SessionId,
        root: &Path,
        checkout: &Path,
        remind: bool,
        runner: bool,
        member: Option<align52_proto::board::Member>,
    ) -> Result<(), Error> {
        if self.0.contains_key(&id) {
            return Ok(());
        }
        let checkout = crate::terminal::folder(checkout.to_owned());
        let before = if runner {
            Default::default()
        } else {
            locked(root, |p| {
                let legacy_checkout = if member.is_some() { root } else { &checkout };
                anchors::observe(&p, legacy_checkout, None, |_| false)?;
                anchors::begin(root, &checkout, member)
            })?
        };
        let mut shared = false;
        for active in self.0.values_mut().filter(|a| a.checkout == checkout) {
            active.shared = true;
            shared = true;
        }
        self.0.insert(
            id,
            Active {
                project_id,
                editing_turn: None,
                shown: BTreeMap::new(),
                before,
                baseline: remind
                    .then(|| super::changed::Baseline::take(&checkout))
                    .flatten(),
                checkout,
                shells: BTreeMap::new(),
                shared,
                paths: BTreeSet::new(),
                other_paths: BTreeSet::new(),
            },
        );
        Ok(())
    }
    fn writes(&mut self, id: SessionId, cwd: &Path, paths: Vec<String>) {
        let Some(active) = self.0.get(&id) else {
            return;
        };
        let checkout = active.checkout.clone();
        let paths: Vec<_> = paths
            .into_iter()
            .map(|p| cwd.join(p))
            .map(receipt_path)
            .filter(|p| p.starts_with(&checkout))
            .collect();
        for (session, active) in self.0.iter_mut().filter(|(_, a)| a.checkout == checkout) {
            if *session == id {
                for path in &paths {
                    if !active.shown.is_empty()
                        && path.is_file()
                        && let Ok(hash) = file_digest(path)
                    {
                        for shown in active.shown.values_mut() {
                            shown.writes.insert(path.clone(), hash.clone());
                        }
                    }
                }
                active.paths.extend(paths.iter().cloned());
            } else {
                active.other_paths.extend(paths.iter().cloned());
            }
        }
    }
    fn reminder(&self, id: SessionId) -> Option<String> {
        let turn = self.0.get(&id)?;
        let baseline = turn.baseline.as_ref()?;
        let path = turn
            .paths
            .difference(&turn.other_paths)
            .find_map(|p| baseline.changed(&turn.checkout, p))?;
        let name: String = path
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(80)
            .collect();
        Some(format!(
            "You changed {name} — show the decision as a picture in pieces with `align52 show <file>` (`.align52/kit.css` gives HTML the board's look)."
        ))
    }
    fn end(&mut self, id: SessionId, root: &Path, quiet: bool) -> Result<Option<String>, Error> {
        let Some(active) = self.0.get(&id) else {
            return Ok(None);
        };
        let text = locked(root, |p| {
            anchors::observe(&p, &active.checkout, Some(&active.before), |path| {
                if quiet || !active.shared {
                    return !quiet;
                }
                let file = receipt_path(active.checkout.join(path));
                active.paths.contains(&file) && !active.other_paths.contains(&file)
            })
        })?;
        self.0.remove(&id);
        Ok(text)
    }
}

// Apply the same identity to a reported edit and its anchor, including when a
// deleted file can no longer be canonicalized.
fn receipt_path(path: PathBuf) -> PathBuf {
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

pub(crate) fn answer(
    core: &mut Core,
    session: &Session,
    hook: PageHook,
) -> Result<PageHookAnswer, Error> {
    let mut reply = PageHookAnswer::default();
    let level = effects::read(core, |tx| tx.plan_settings(session.project_id))?.level();
    if level == BoardLevel::Off {
        core.plan_runs.page_turns.forget(session.id);
        core.boards.turn_anchors.remove(&session.id);
        return Ok(reply);
    }
    let Some(project) = effects::read(core, |tx| tx.project(session.project_id))?
        .filter(|p| p.kind == ProjectKind::Folder)
    else {
        return Ok(reply);
    };
    let root = Path::new(&project.folder);
    let cwd = Path::new(&session.cwd);
    let Some(checkout) = checkout(root, cwd) else {
        return Ok(reply);
    };
    let remind = level == BoardLevel::Remind
        && checkout == root
        && (session.adopted || core.plan_runs.person_started.contains(&session.id))
        && !core.plan_runs.board_spoken.contains(&session.id);
    let runner = core.boards.runner(session.project_id);
    let mut member = None;
    if hook == PageHook::PageBegin
        && !runner
        && let Some(s) = core.boards.saved.get(&project.id)
    {
        member = s
            .bind
            .board
            .place(s.bind.member_target, s.bind.project_id)
            .cloned();
        if checkout != root
            && let Some(m) = &mut member
        {
            m.checkout = effects::read(core, |tx| tx.worktrees())?
                .into_iter()
                .find(|t| {
                    t.project_id == Some(project.id)
                        && t.workdir
                            .as_ref()
                            .is_some_and(|w| Path::new(&w.path) == checkout)
                })
                .ok_or_else(board::denied)?
                .id
                .uuid()
                .to_string();
        }
    }
    let turns = &mut core.plan_runs.page_turns;
    match hook {
        PageHook::PageBegin => turns.begin_at(
            session.project_id,
            session.id,
            root,
            checkout,
            remind,
            runner,
            member,
        )?,
        PageHook::PageShellBegin { call } => {
            if let Some(turn) = turns.0.get_mut(&session.id)
                && ((remind && turn.baseline.is_some()) || !turn.shown.is_empty())
                && !turn.shared
                && !turn.shells.contains_key(&call)
                && let Some(snapshot) = super::changed::Baseline::take(checkout)
            {
                turn.shells.insert(call, snapshot);
            }
        }
        PageHook::PageShellEnd { call } => {
            if let Some(turn) = turns.0.get_mut(&session.id)
                && let Some(before) = turn.shells.remove(&call)
                && !turn.shared
            {
                let paths = before
                    .changed_during_shell(checkout)
                    .into_iter()
                    .filter_map(|p| p.into_os_string().into_string().ok())
                    .collect();
                turns.writes(session.id, checkout, paths);
            }
        }
        PageHook::PageWrites { cwd: dir, paths } => {
            turns.writes(session.id, &cwd.join(dir.unwrap_or_default()), paths)
        }
        PageHook::PageEnd { quiet } => {
            let reminder = (remind && !quiet)
                .then(|| turns.reminder(session.id))
                .flatten();
            if runner {
                turns.forget(session.id);
            } else {
                reply.context = turns.end(session.id, root, quiet)?;
            }
            if let Some(reminder) = reminder {
                core.plan_runs.board_spoken.insert(session.id);
                reply.context = Some(match reply.context {
                    Some(anchor) => format!("{anchor}\n{reminder}"),
                    None => reminder,
                });
            }
            core.plans.signal(project.id);
        }
        _ => unreachable!(),
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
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
            locked(&root, |p| {
                p.edit_pages_from(
                    &root,
                    PageEdit::Built { name: name.into() },
                    vec![],
                    maker.clone(),
                    turns.active(id, 1),
                )
            })
            .unwrap()
        };
        let publish = |turns: &mut Turns, name: &str| {
            locked(&root, |p| {
                p.edit_pages_from(
                    &root,
                    PageEdit::Show(ShowPage {
                        run_reason: None,
                        name: Some(name.into()),
                        ..show.clone()
                    }),
                    vec![b"Pause uses pauseTimer. Missing: ghost. Ambiguous: duplicate.".to_vec()],
                    maker.clone(),
                    turns.active(id, 1),
                )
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
        turns
            .begin_at(proj_a, sess_a, &root_a, &root_a, false, true, None)
            .unwrap();
        turns
            .begin_at(proj_b, sess_b, &root_b, &root_b, false, true, None)
            .unwrap();
        assert!(turns.0.contains_key(&sess_a));
        assert!(turns.0.contains_key(&sess_b));
        turns.clear_project(proj_a);
        assert!(!turns.0.contains_key(&sess_a));
        assert!(turns.0.contains_key(&sess_b));
    }
}
