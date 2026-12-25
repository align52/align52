use super::*;
use crate::{
    calls::{Caller, Cx},
    effects,
    serve::Core,
};
use std::io::{Read, Seek, Write};
use std::rc::Rc;

pub(crate) fn upload(cx: &mut Cx, args: UploadPage) -> Result<(), Error> {
    let mut uploads = cx.link.page_uploads.borrow_mut();
    if args.offset == Offset::ZERO {
        if uploads.len() >= 1024 && !uploads.contains_key(&args.name) {
            return Err(super::super::outbox::full());
        }
        uploads.insert(
            args.name.clone(),
            tempfile::tempfile_in(cx.core.terminals.data()).map_err(files::write_err)?,
        );
    }
    let file = uploads
        .get_mut(&args.name)
        .ok_or_else(|| invalid("Start the file at offset zero."))?;
    if file.stream_position().map_err(files::write_err)? != u64::from(args.offset) {
        return Err(conflict());
    }
    file.write_all(&args.bytes).map_err(files::write_err)
}
fn published(core: &mut Core, project: ProjectId, shown_by: Option<SessionId>) {
    if let Some(id) = shown_by {
        core.plan_runs.board_spoken.insert(id);
    }
    core.plans.signal(project);
    answers::notify(core, project);
    crate::usage::touched(core);
}

/// The socket keeps the next request behind publication. Send the short
/// notification back to the service only after dropping the folder lock.
pub(in crate::plan) fn ordered_edit<C: Call>(
    cx: &mut Cx,
    project: ProjectId,
    shown_by: Option<SessionId>,
    work: impl FnOnce() -> Result<C::Result, Error> + Send + 'static,
) {
    let core = cx.core.me.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    crate::serve::slow::spawn("pages.published", async move {
        if let Ok(()) = receive.await
            && let Some(core) = core.upgrade()
        {
            published(&mut core.borrow_mut(), project, shown_by);
        }
    });
    cx.link.ordered::<C>(cx.id, false, move |_| {
        let reply = work()?;
        let _ = send.send(());
        Ok(reply)
    });
}

fn maker(cx: &mut Cx, id: ProjectId, writer: Option<Writer>) -> Result<PageMaker, Error> {
    Ok(PageMaker {
        target: writer.and_then(|_| {
            cx.core
                .boards
                .saved
                .get(&id)
                .map(|s| s.bind.member_target.to_string())
        }),
        agent: record::actor(&super::super::author(cx)?).to_owned(),
        session: writer.map(|w| w.session),
    })
}

/// The ordinary handler only receives edits that need no source checkout.
pub(crate) fn edit(cx: &mut Cx, args: EditPage) -> Result<String, Error> {
    let project = super::super::project(cx, args.project_id)?;
    let writer = super::super::writer(cx);
    let maker = maker(cx, project.id, writer)?;
    let reply = locked(Path::new(&project.folder), |p| {
        p.writing(writer).edit_pages(args.edit, vec![], maker)
    })?;
    published(cx.core, project.id, None);
    Ok(reply)
}

pub(in crate::plan) fn source_edit(cx: &mut Cx, args: EditPage) -> Result<(), Error> {
    let project = super::super::project(cx, args.project_id)?;
    let writer = super::super::writer(cx);
    let maker = maker(cx, project.id, writer)?;
    let origin = board::local_origin(cx, project.id)?;
    let binding = cx
        .core
        .boards
        .saved
        .get(&project.id)
        .map(|s| s.bind.clone());
    let session = crate::plan_runs::session(cx).ok();
    let turn = session
        .as_ref()
        .and_then(|s| cx.core.plan_runs.page_turns.active(s.id, s.turn))
        .cloned();
    let mut staged = vec![];
    let show = match &args.edit {
        PageEdit::Show(show) => Some(show),
        PageEdit::Paper { show, .. } => Some(show.as_ref()),
        _ => None,
    };
    if let Some(show) = show {
        let mut uploads = cx.link.page_uploads.borrow_mut();
        for name in &show.files {
            staged.push(
                uploads
                    .remove(name)
                    .ok_or_else(|| invalid(format!("Read {name} and upload it again.")))?,
            );
        }
    }
    let shown_by = writer
        .filter(|_| matches!(&args.edit, PageEdit::Show(_)))
        .map(|w| w.session);
    ordered_edit::<call::PagesEdit>(cx, project.id, shown_by, move || {
        let root = Path::new(&project.folder);
        let (folder, before) = locked(root, |p| {
            let pages = snapshot::load(&p.root)?.pages.clone();
            Ok((p.root, pages))
        })?;
        let (mut origin, source) = match origin()? {
            Some((origin, path)) => (Some(origin), path),
            None => (
                None,
                session
                    .as_ref()
                    .and_then(|s| turns::checkout(root, Path::new(&s.cwd)))
                    .unwrap_or(root)
                    .to_owned(),
            ),
        };
        let mut input = vec![];
        for mut file in staged {
            file.rewind().map_err(files::read_err)?;
            let mut bytes = vec![];
            file.read_to_end(&mut bytes).map_err(files::read_err)?;
            input.push(bytes);
        }
        let prepared = Prepared::new(
            root,
            &source,
            &args.edit,
            &input,
            turn.as_ref(),
            origin.as_mut(),
            before,
        )?;
        locked(root, |mut p| {
            if p.root != folder {
                return Err(conflict());
            }
            board::check_binding(project.id, binding.as_ref())?;
            p.remote_edit = origin;
            p.writing(writer).edit_pages_from(
                &source,
                args.edit,
                input,
                maker,
                turn.as_ref(),
                Some(prepared),
            )
        })
    });
    Ok(())
}
#[allow(clippy::type_complexity)]
pub(crate) fn prepare_notes(
    cx: &mut Cx,
    args: PageAnchorNotes,
) -> Result<impl FnOnce(&dyn Fn() -> bool) -> Result<Vec<String>, Error> + Send + use<>, Error> {
    let p = super::super::project(cx, args.project_id)?;
    let bound = cx.core.boards.saved.contains_key(&p.id);
    let cwd = crate::plan_runs::session(cx).ok().map(|s| s.cwd);
    let local = board::local_notes(cx.core, p.id)?;
    Ok(move |cancel: &dyn Fn() -> bool| {
        let project = Path::new(&p.folder);
        let source = if bound {
            project
        } else {
            cwd.as_deref()
                .and_then(|c| turns::checkout(project, Path::new(c)))
                .unwrap_or(project)
        };
        super::super::folder_lock_while(project, None, cancel, |root| {
            board::guard(root)?;
            super::super::transaction::recover(root, root)?;
            let mut notes = anchors::notes(root, source, &args.name, &args.version)?;
            if bound {
                let mut index = decode(files::document(root, INDEX)?.as_deref())?;
                let (key, _) = resolve_saved(root, &mut index, &args.name)?;
                local(&index[&key].anchors, &mut notes);
            }
            Ok(notes)
        })?
        .ok_or_else(conflict)
    })
}
// Keep the project lookup on the service thread. Folder locks, journal
// recovery and reads belong on the blocking pool, even on a linked owner.
// The normal reply goes back to the same link with the original call id.
pub(super) fn read<C: Call + 'static>(
    cx: &mut Cx,
    id: Option<ProjectId>,
    read: impl FnOnce(Plan) -> Result<C::Result, Error> + Send + 'static,
) -> Option<Control> {
    let project = match super::super::project(cx, id) {
        Ok(p) => p,
        Err(e) => return Some(C::reply(cx.id, Err(e))),
    };
    let (link, call) = (Rc::downgrade(cx.link), cx.id);
    let work = tokio::task::spawn_blocking(move || {
        C::reply(call, locked(Path::new(&project.folder), read))
    });
    crate::serve::slow::spawn("pages.read", async move {
        let reply = work
            .await
            .unwrap_or_else(|e| C::reply(call, Err(files::read_err(e))));
        if let Some(link) = link.upgrade() {
            link.send(&reply);
        }
    });
    None
}

pub(crate) fn content(cx: &mut Cx, args: FetchPage) -> Option<Control> {
    read::<call::PagesContent>(cx, args.project_id, move |p| p.current_page_content(args))
}
pub(crate) fn list(cx: &mut Cx, args: ListPages) -> Option<Control> {
    let agent = matches!(cx.who, Caller::Session(_));
    let project = super::super::project(cx, args.project_id);
    list_for(cx, args, project, agent, None)
}
pub(crate) fn list_for(
    cx: &mut Cx,
    args: ListPages,
    project: Result<Project, Error>,
    agent: bool,
    subscription: Option<Uuid>,
) -> Option<Control> {
    let result = project.and_then(|p| {
        watch::open(cx.core, p.id, Path::new(&p.folder))?;
        cx.core.plans.page_waits.retain(|w| {
            if std::rc::Rc::ptr_eq(&w.link, cx.link)
                && w.subscription == subscription
                && w.project == p.id
            {
                w.link.send(&call::PagesList::reply(
                    w.call,
                    Err(Error::new(
                        Code::Gone,
                        "A new page index replaced this one.",
                    )),
                ));
                false
            } else {
                true
            }
        });
        if subscription.is_some() && args.since.is_some() {
            // The fan-in uses one host connection. Reap an abandoned window's wait even
            // when the board is quiet, without changing ordinary local subscriptions.
            let (me, source, request, project) =
                (cx.core.me.clone(), Rc::downgrade(cx.link), cx.id, p.id);
            crate::serve::slow::spawn("pages.renew", async move {
                tokio::time::sleep(align52_proto::board::RENEW_AFTER).await;
                let (Some(core), Some(link)) = (me.upgrade(), source.upgrade()) else {
                    return;
                };
                let mut core = core.borrow_mut();
                if let Some(wait) = core
                    .plans
                    .page_waits
                    .iter_mut()
                    .find(|w| w.call == request && Rc::ptr_eq(&w.link, &link))
                {
                    wait.since = None;
                    core.plans.reread(project);
                }
            });
        }
        let park = cx.core.plans.can_park(p.id, args.since.as_deref());
        let min_scan = cx.core.plans.next_scan(p.id);
        cx.core.plans.page_waits.push(Wait {
            project: p.id,
            link: cx.link.clone(),
            call: cx.id,
            since: args.since,
            canvas: args.canvas.unwrap_or(false),
            cursor: args.cursor,
            agent,
            subscription,
            min_scan,
        });
        if !park {
            cx.core.plans.reread(p.id);
        }
        Ok(())
    });
    result.err().map(|e| call::PagesList::reply(cx.id, Err(e)))
}
pub(crate) struct Wait {
    pub project: ProjectId,
    pub link: std::rc::Rc<crate::conn::Link>,
    pub call: CallId,
    since: Option<String>,
    canvas: bool,
    cursor: Option<PageCursor>,
    agent: bool,
    subscription: Option<Uuid>,
    min_scan: u64,
}
impl Wait {
    pub(in crate::plan) fn needs_bin(&self) -> bool {
        !self.canvas && !self.agent && self.cursor.is_none()
    }
}
pub(crate) fn answer(
    core: &mut Core,
    project: ProjectId,
    scan: u64,
    index: Result<PageIndex, Error>,
) {
    core.plans.page_waits.retain(|w| {
        if w.project != project
            || scan < w.min_scan
            || index
                .as_ref()
                .is_ok_and(|i| Some(&i.version) == w.since.as_ref())
        {
            return true;
        }
        let result = index.clone().and_then(|mut i| {
            if w.canvas {
                i.bin_disk = None;
            }
            if w.agent {
                if let Some(preview) = &mut i.preview {
                    preview.command = None;
                }
                i.pages.retain(|p| p.state != PageState::IdeaBin);
                for p in &mut i.pages {
                    p.pieces.retain(|s| s.state != PageState::IdeaBin);
                }
                i.notes.retain(|n| n.binned.is_none());
                i.bin_disk = None;
                if let Some(tidy) = &mut i.tidy {
                    tidy.due.clear();
                }
            }
            if let Some(cursor) = &w.cursor {
                if cursor.version != i.version {
                    return Err(conflict());
                }
                i.pages.retain(|p| key(p) > cursor.after);
                i.notes.clear();
                i.bin_disk = None;
                i.tidy = None;
            }
            let mut size = 0;
            let count = i
                .pages
                .iter()
                .take_while(|page| {
                    let bytes = json_len(page);
                    let fits = size == 0 || size + bytes < 256 * 1024;
                    size += bytes + 1;
                    fits
                })
                .count();
            if count < i.pages.len() {
                i.pages.truncate(count);
                i.next = Some(PageCursor {
                    version: i.version.clone(),
                    after: key(i.pages.last().unwrap()),
                });
            }
            Ok(i)
        });
        w.link.send(&call::PagesList::reply(w.call, result));
        false
    });
}
/// A session's end moves no page: its drafts are free for any session to take over, and time
/// cleans what nobody touches. A worker's checkout is finished when its last session ends.
pub(crate) fn ended(core: &mut Core, s: &Session) {
    if core.boards.runner(s.project_id) {
        return;
    }
    let result = effects::read(core, |tx| tx.project(s.project_id)).and_then(|p| {
        let Some(p) = p else { return Ok(()) };
        let root = Path::new(&p.folder);
        let cwd = crate::terminal::folder(PathBuf::from(&s.cwd));
        if !cwd.starts_with(root)
            && cwd.starts_with(crate::terminal::folder(
                core.terminals.data().join(crate::isolate::FOLDER),
            ))
            && let Some(worker) = turns::checkout(root, &cwd)
            && !effects::read(core, |tx| tx.has_live_session_in(worker))?
        {
            crate::board_permissions::finish_worker(core.terminals.data(), worker)?;
        }
        Ok(())
    });
    if let Err(e) = result {
        crate::serve::say(format_args!("Could not finish the session's worker: {e}"));
    }
}

/// Remember the first sweep so old pages get their full grace period.
pub(crate) fn tidy_since(core: &mut Core, id: ProjectId) -> Result<Time, Error> {
    tidy_since_for_scan(core, id, effects::wall(), true)
}
pub(in crate::plan) fn tidy_since_for_scan(
    core: &mut Core,
    id: ProjectId,
    opened: Time,
    maintain: bool,
) -> Result<Time, Error> {
    let since = effects::read(core, |tx| tx.tidy_since(id))?;
    if maintain && since.is_none() {
        effects::write(core, |tx| {
            tx.start_tidy(id, opened).map_err(effects::stored)
        })?;
    }
    Ok(since.unwrap_or(opened))
}

/// What the window and agents read about time on the board: the free drafts and when each draft
/// and bin entry is due.
pub(crate) fn tidy_view(
    core: &mut Core,
    id: ProjectId,
    since: Time,
    index: &PageIndex,
) -> Result<BoardTidy, Error> {
    let running = effects::read(core, |tx| tx.running_sessions())?;
    let here = core
        .boards
        .saved
        .get(&id)
        .map(|s| s.bind.member_target.to_string());
    Ok(BoardTidy {
        free: tidy::free(&index.pages, &running, here.as_deref()),
        due: tidy::due(&index.pages, &index.notes, since),
    })
}

/// Time's sweep over every board this device holds, at the service's start and every hour.
pub(crate) async fn tidy_all(service: &Rc<std::cell::RefCell<Core>>) {
    let projects = match effects::read(&mut service.borrow_mut(), |tx| tx.projects()) {
        Ok(projects) => projects,
        Err(e) => {
            crate::serve::say(format_args!("Could not tidy the boards: {e}"));
            return;
        }
    };
    for p in projects {
        if service.borrow().boards.blocked(p.id) {
            continue;
        }
        let folder = p.folder;
        let found = tokio::task::spawn_blocking(move || {
            let board = Path::new(&folder).join(DIR);
            (board.join(INDEX).is_file() || board.join(notes::NOTES).is_file()).then_some(folder)
        })
        .await;
        let Ok(Some(folder)) = found else { continue };
        let since = {
            let mut core = service.borrow_mut();
            if core.boards.blocked(p.id)
                || !effects::read(&mut core, |tx| tx.project(p.id))
                    .ok()
                    .flatten()
                    .is_some_and(|row| row.folder == folder)
            {
                continue;
            }
            tidy_since(&mut core, p.id)
        };
        // One project at a time. Once admitted, recovery, the edit and its
        // journal remain a single locked operation even during shutdown.
        let result = tokio::task::spawn_blocking(move || {
            let since = since?;
            locked(Path::new(&folder), |plan| plan.tidy(since, effects::wall()))
        })
        .await
        .unwrap_or_else(|e| Err(files::write_err(e)));
        match result {
            Ok(t) if t.binned.is_empty() && t.deleted.is_empty() => {}
            Ok(_) => service.borrow().plans.signal(p.id),
            Err(e) => {
                crate::serve::say(format_args!("Could not tidy the board of {}: {e}", p.name))
            }
        }
    }
}

/// Sweeps every board once an hour while the service runs.
pub(crate) fn tidy_hourly(core: &Core) {
    let me = core.me.clone();
    crate::serve::slow::spawn("board.tidy", async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60 * 60)).await;
            let Some(core) = me.upgrade() else { return };
            tidy_all(&core).await;
        }
    });
}

/// Receipts belong to this device's data directory. They never enter the board journal.
pub(crate) fn run_receipt(cx: &mut Cx, args: PageRunReceipt) -> Result<bool, Error> {
    local_run_receipt(cx.core.terminals.data(), &args)
}

fn local_run_receipt(data: &Path, args: &PageRunReceipt) -> Result<bool, Error> {
    let generation =
        Uuid::parse_str(&args.generation).map_err(|_| invalid("Invalid page generation."))?;
    let dir = data.join("page-runs");
    let path = dir.join(generation.to_string());
    if args.record {
        fs::create_dir_all(&dir).map_err(files::write_err)?;
        match fs::File::create_new(path) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(true),
            Err(e) => Err(files::write_err(e)),
        }
    } else {
        path.try_exists().map_err(files::read_err)
    }
}

#[cfg(test)]
mod receipt_tests {
    use super::*;
    #[test]
    fn receipts_survive_reopening_only_on_the_device_and_generation_that_ran() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let mut args = PageRunReceipt {
            generation: Uuid::now_v7().to_string(),
            record: false,
        };
        assert!(!local_run_receipt(a.path(), &args).unwrap());
        args.record = true;
        assert!(local_run_receipt(a.path(), &args).unwrap());
        assert!(local_run_receipt(a.path(), &args).unwrap());
        args.record = false;
        assert!(local_run_receipt(a.path(), &args).unwrap());
        assert!(!local_run_receipt(b.path(), &args).unwrap());
        args.generation = Uuid::now_v7().to_string();
        assert!(!local_run_receipt(a.path(), &args).unwrap());
    }
}
