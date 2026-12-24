//! Measurements never send source contents. A worktree is looked up on the member which owns it.
use super::*;
use align52_proto::board::{AnchorCheck, AnchorSample};

pub(super) fn checkout(cx: &mut Cx, saved: &Saved) -> Result<(String, PathBuf), Error> {
    let root = &saved.root;
    let member = saved
        .bind
        .board
        .place(saved.bind.member_target, saved.bind.project_id)
        .ok_or_else(denied)?;
    let Ok(s) = crate::plan_runs::session(cx) else {
        return Ok((member.checkout.clone(), root.clone()));
    };
    let cwd = pages::turns::checkout(root, Path::new(&s.cwd))
        .ok_or_else(|| invalid("The session is outside its registered checkout."))?;
    if cwd == root {
        return Ok((member.checkout.clone(), root.clone()));
    }
    let worker = effects::read(cx.core, |tx| tx.worktrees())?
        .into_iter()
        .find(|t| {
            t.project_id == Some(saved.bind.project_id)
                && t.workdir
                    .as_ref()
                    .is_some_and(|w| Path::new(&w.path) == cwd)
        })
        .ok_or_else(denied)?;
    Ok((worker.id.uuid().to_string(), cwd.to_owned()))
}
pub(crate) fn check(cx: &mut Cx, q: AnchorCheck) -> Result<Vec<AnchorSample>, Error> {
    let saved = cx
        .core
        .boards
        .saved
        .get(&q.project_id)
        .cloned()
        .ok_or_else(denied)?;
    if cx.who != Caller::Device(saved.device)
        || q.project != saved.bind.board.project
        || q.epoch != saved.bind.board.epoch
        || !cx
            .core
            .boards
            .links
            .get(&q.project_id)
            .and_then(Weak::upgrade)
            .is_some_and(|l| Rc::ptr_eq(&l, cx.link))
    {
        return Err(denied());
    }
    let member = saved
        .bind
        .board
        .place(saved.bind.member_target, saved.bind.project_id)
        .ok_or_else(denied)?;
    if q.checkout != member.checkout {
        return Err(denied());
    }
    measurements(&saved.root, &q.anchors)
}
pub(super) fn measurements(root: &Path, anchors: &[String]) -> Result<Vec<AnchorSample>, Error> {
    if anchors.len() > 256 || !root.is_dir() {
        return Err(invalid("The anchor checkout is unavailable."));
    }
    anchors
        .iter()
        .map(|name| {
            let (path, symbol) = name
                .split_once(':')
                .map_or((name.as_str(), None), |(p, s)| (p, Some(s)));
            files::valid_relative(path)?;
            if path.split('/').any(|p| {
                [".git", ".align52", ".ssh"]
                    .iter()
                    .any(|d| p.trim_end_matches([' ', '.']).eq_ignore_ascii_case(d))
            }) {
                return Err(denied());
            }
            let (file, symbol_hash) = pages::anchors::measure(root, path, symbol)?;
            Ok(AnchorSample {
                anchor: name.clone(),
                file,
                symbol: symbol_hash,
            })
        })
        .collect()
}
pub(super) fn name(a: &PageAnchor) -> String {
    a.symbol
        .as_ref()
        .map_or_else(|| a.path.clone(), |s| format!("{}:{s}", a.path))
}
pub(super) fn accept(page: &mut BoardPage, r: &RemoteEdit, ack: bool) -> usize {
    let mut measured = 0;
    let watches = page.anchor_watch.get_or_insert_with(Vec::new);
    for (a, w) in page.anchors.iter_mut().zip(watches) {
        let belongs = |m: &Member| {
            a.target.as_deref() == Some(&m.target.to_string())
                && a.project_id == Some(m.project_id)
                && a.checkout.as_deref() == Some(&m.checkout)
        };
        let source = if let Some(v) = &r.validation {
            v.readings
                .iter()
                .find(|reading| belongs(&reading.member))
                .map(|reading| &reading.samples)
        } else {
            belongs(&r.member).then_some(&r.samples)
        };
        let Some(sample) = source.and_then(|ss| ss.iter().find(|s| s.anchor == name(a))) else {
            continue;
        };
        measured += 1;
        if ack {
            a.seen = Some(effects::wall());
        }
        a.fingerprint = sample.symbol.clone().or_else(|| sample.file.clone());
        w.file = sample.file.clone();
        w.located = sample.symbol.is_some();
        w.changed = None;
    }
    measured
}

pub(super) fn hook(saved: &Saved, a: &BoardApply, hook: PageHook) -> Result<Value, Error> {
    let f = &a.forward;
    let BoardActor::Session {
        session, terminal, ..
    } = f.actor
    else {
        return Err(denied());
    };
    let mut names = std::collections::BTreeSet::new();
    let mut changed = Vec::new();
    if matches!(hook, PageHook::PageBegin | PageHook::PageEnd { .. }) {
        locked(&saved.root, |plan| {
            let mut plan = plan.writing(Some(Writer { session, terminal }));
            plan.member_quota = Some(quota::location(&plan, a.origin_target, f.project)?);
            let mut raw = files::document(&saved.root, pages::INDEX)?;
            let mut index = pages::decode(raw.as_deref())?;
            for key in index.keys().cloned().collect::<Vec<_>>() {
                let p = index.get_mut(&key).unwrap();
                if p.state == PageState::IdeaBin {
                    continue;
                }
                let mut touched = false;
                for (i, anchor) in p.anchors.iter().enumerate() {
                    if anchor.target.as_deref() != Some(&a.origin_target.to_string())
                        || anchor.checkout != f.checkout
                        || anchor.project_id != Some(f.member_project_id)
                    {
                        continue;
                    }
                    let name = name(anchor);
                    let Some(sample) = f.samples.iter().find(|s| s.anchor == name) else {
                        names.insert(name);
                        continue;
                    };
                    if !matches!(hook, PageHook::PageEnd { .. }) {
                        continue;
                    }
                    if sample.symbol.as_ref().or(sample.file.as_ref())
                        != anchor.fingerprint.as_ref()
                    {
                        p.described_files_changed = true;
                        if let Some(w) = p.anchor_watch.as_mut().and_then(|v| v.get_mut(i)) {
                            if w.changed == Some(true) {
                                continue;
                            }
                            w.changed = Some(true);
                        }
                        touched = true;
                    }
                }
                if touched {
                    p.version = Uuid::now_v7().to_string();
                    let row =
                        record::line("align52", "Page", "observed described files", &key, &key);
                    let mut row = row;
                    row.target = Some(a.origin_target.to_string());
                    plan.write_page_action(raw, &index, row)?;
                    raw = pages::encode(&index)?;
                    changed.push(key);
                }
            }
            Ok(())
        })?;
    }
    let remind = matches!(hook, PageHook::PageEnd { quiet: false }) && !changed.is_empty();
    Ok(
        json!({"context":remind.then(||format!("You changed what these pages describe: {}.",changed.join(", "))),"anchors":names}),
    )
}

fn local_checkouts(
    core: &mut crate::serve::Core,
    s: &Saved,
) -> Result<BTreeMap<String, PathBuf>, Error> {
    let member = s
        .bind
        .board
        .place(s.bind.member_target, s.bind.project_id)
        .ok_or_else(denied)?;
    let mut roots = BTreeMap::from([(member.checkout.clone(), s.root.clone())]);
    for worker in effects::read(core, |tx| tx.worktrees())? {
        if worker.project_id == Some(s.bind.project_id)
            && let Some(w) = worker.workdir
        {
            roots.insert(worker.id.uuid().to_string(), PathBuf::from(w.path));
        }
    }
    Ok(roots)
}
fn local_sample(
    s: &Saved,
    roots: &BTreeMap<String, PathBuf>,
    a: &PageAnchor,
) -> Option<AnchorSample> {
    if a.target.as_deref() != Some(&s.bind.member_target.to_string())
        || a.project_id != Some(s.bind.project_id)
    {
        return None;
    }
    let root = roots.get(a.checkout.as_ref()?)?;
    measurements(root, &[name(a)]).ok()?.pop()
}
pub(in crate::plan) fn local_view(
    core: &mut crate::serve::Core,
    id: ProjectId,
    index: &mut PageIndex,
) -> Result<(), Error> {
    let Some(s) = core.boards.saved.get(&id).cloned() else {
        return Ok(());
    };
    if !index
        .pages
        .iter()
        .any(|p| p.anchors.iter().any(pages::anchors::scoped))
    {
        return Ok(());
    }
    let roots = local_checkouts(core, &s)?;
    for page in &mut index.pages {
        if !page.anchors.iter().any(pages::anchors::scoped) {
            continue;
        }
        let mut changed = false;
        for (i, a) in page.anchors.iter().enumerate() {
            let w = page.anchor_watch.as_mut().and_then(|ws| ws.get_mut(i));
            if pages::anchors::scoped(a) {
                let difference = local_sample(&s, &roots, a)
                    .map(|v| v.symbol.as_ref().or(v.file.as_ref()) != a.fingerprint.as_ref());
                changed |= difference == Some(true);
                if let Some(w) = w {
                    w.changed = difference
                }
            } else {
                changed |= w.is_some_and(|w| w.changed == Some(true));
            }
        }
        page.described_files_changed = changed;
    }
    Ok(())
}
pub(in crate::plan) fn local_notes(
    core: &mut crate::serve::Core,
    id: ProjectId,
    anchors: &[PageAnchor],
    notes: &mut Vec<String>,
) -> Result<(), Error> {
    let Some(s) = core.boards.saved.get(&id).cloned() else {
        return Ok(());
    };
    let roots = local_checkouts(core, &s)?;
    for a in anchors.iter().filter(|a| pages::anchors::scoped(a)) {
        notes.retain(|n| n != &format!("The checkout for {} has not been checked.", a.path));
        let n = name(a);
        match local_sample(&s, &roots, a) {
            None => notes.push(format!("The checkout for {n} is unavailable.")),
            Some(v) if a.symbol.is_some() && v.symbol.is_none() => {
                notes.push(format!("Could not locate {n}. Tracking the whole file."))
            }
            Some(v) if v.symbol.as_ref().or(v.file.as_ref()) != a.fingerprint.as_ref() => {
                notes.push(format!("{n} changed in its checkout."))
            }
            _ => {}
        }
    }
    Ok(())
}
