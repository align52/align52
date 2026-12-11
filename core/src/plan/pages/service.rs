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
fn checkout(cx: &mut Cx, root: &Path) -> PathBuf {
    crate::plan_runs::session(cx)
        .ok()
        .and_then(|s| turns::checkout(root, Path::new(&s.cwd)).map(Path::to_owned))
        .unwrap_or_else(|| root.to_owned())
}
pub(crate) fn edit(cx: &mut Cx, args: EditPage) -> Result<String, Error> {
    let project = super::super::project(cx, args.project_id)?;
    let writer = super::super::writer(cx);
    let agent = record::actor(&super::super::author(cx)?).to_owned();
    let origin = board::local_origin(cx, project.id, &args.edit)?;
    let maker = PageMaker {
        target: writer.and_then(|_| origin.as_ref().map(|r| r.member.target.to_string())),
        agent,
        session: writer.map(|w| w.session),
    };
    let mut input = vec![];
    let show = match &args.edit {
        PageEdit::Show(show) => Some(show),
        PageEdit::Paper { show, .. } => Some(show.as_ref()),
        _ => None,
    };
    if let Some(show) = show {
        let mut uploads = cx.link.page_uploads.borrow_mut();
        for name in &show.files {
            let mut f = uploads
                .remove(name)
                .ok_or_else(|| invalid(format!("Read {name} and upload it again.")))?;
            f.rewind().map_err(files::read_err)?;
            let mut bytes = vec![];
            f.read_to_end(&mut bytes).map_err(files::read_err)?;
            input.push(bytes);
        }
    }
    let shown_by = writer.filter(|_| matches!(&args.edit, PageEdit::Show(_)));
    let source = checkout(cx, Path::new(&project.folder));
    let turn = crate::plan_runs::session(cx)
        .ok()
        .and_then(|s| cx.core.plan_runs.page_turns.active(s.id, s.turn));
    let reply = locked(Path::new(&project.folder), |mut p| {
        p.remote_edit = origin;
        p.writing(writer)
            .edit_pages_from(&source, args.edit, input, maker, turn)
    })?;
    if let Some(w) = shown_by {
        cx.core.plan_runs.board_spoken.insert(w.session);
    }
    cx.core.plans.signal(project.id);
    crate::usage::touched(cx.core);
    Ok(reply)
}
pub(crate) fn anchor_notes(cx: &mut Cx, args: PageAnchorNotes) -> Result<Vec<String>, Error> {
    let p = super::super::project(cx, args.project_id)?;
    let source = if cx.core.boards.saved.contains_key(&p.id) {
        PathBuf::from(&p.folder)
    } else {
        checkout(cx, Path::new(&p.folder))
    };
    with_lock(Path::new(&p.folder), |root| {
        let mut notes = anchors::notes(root, &source, &args.name, &args.version)?;
        if cx.core.boards.saved.contains_key(&p.id) {
            let mut index = decode(files::document(root, INDEX)?.as_deref())?;
            let (key, _) = resolve_saved(root, &mut index, &args.name)?;
            board::local_notes(cx.core, p.id, &index[&key].anchors, &mut notes)?;
        }
        Ok(notes)
    })
}
pub(crate) fn content(cx: &mut Cx, args: FetchPage) -> Result<PageContent, Error> {
    let p = super::super::project(cx, args.project_id)?;
    locked(Path::new(&p.folder), |p| p.current_page_content(args))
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
            tokio::task::spawn_local(async move {
                tokio::time::sleep(std::time::Duration::from_secs(90)).await;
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
                    core.plans.signal(project);
                }
            });
        }
        let min_scan = cx.core.plans.next_scan(p.id);
        cx.core.plans.page_waits.push(Wait {
            project: p.id,
            link: cx.link.clone(),
            call: cx.id,
            since: args.since,
            cursor: args.cursor,
            agent,
            subscription,
            min_scan,
        });
        cx.core.plans.signal(p.id);
        Ok(())
    });
    result.err().map(|e| call::PagesList::reply(cx.id, Err(e)))
}
pub(crate) struct Wait {
    pub project: ProjectId,
    pub link: std::rc::Rc<crate::conn::Link>,
    pub call: CallId,
    since: Option<String>,
    cursor: Option<PageCursor>,
    agent: bool,
    subscription: Option<Uuid>,
    min_scan: u64,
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
            }
            if let Some(cursor) = &w.cursor {
                if cursor.version != i.version {
                    return Err(conflict());
                }
                i.pages.retain(|p| key(p) > cursor.after);
                i.notes.clear();
                i.bin_disk = None;
            }
            let mut size = 0;
            let count = i
                .pages
                .iter()
                .take_while(|page| {
                    let fits = size == 0 || size + json_len(page) < 256 * 1024;
                    size += json_len(page) + 1;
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
        if root.join(DIR).join(INDEX).is_file() {
            locked(root, |plan| {
                plan.writing(s.terminal_id.map(|terminal| Writer {
                    session: s.id,
                    terminal,
                }))
                .end_pages(
                    s.id,
                    &s.agent,
                    core.boards
                        .saved
                        .get(&p.id)
                        .map(|s| s.bind.member_target.to_string())
                        .as_deref(),
                )
            })?;
            core.plans.signal(p.id);
        }
        Ok(())
    });
    if let Err(e) = result {
        crate::serve::say(format_args!("Could not retire session pages: {e}"));
    }
}
// Recovery at startup only reconciles sessions known to have ended on this device.
// A portable project can contain a draft whose author works on a different device.
pub(crate) fn recover(core: &mut Core) -> Result<(), Error> {
    let projects = effects::read(core, |tx| tx.projects())?;
    for p in projects {
        if core.boards.runner(p.id) {
            continue;
        }
        let root = Path::new(&p.folder);
        if !root.join(DIR).join(INDEX).is_file() {
            continue;
        }
        let sessions: BTreeSet<_> = with_lock(root, index)?
            .pages
            .into_iter()
            .filter(|p| p.state == PageState::Draft)
            .filter_map(|p| p.maker.session)
            .collect();
        for id in sessions {
            if let Some(s) = effects::read(core, |tx| tx.session(id))?
                && s.state == SessionState::Ended
                && !s.lost
            {
                ended(core, &s);
            }
        }
    }
    Ok(())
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
