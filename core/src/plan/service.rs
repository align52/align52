use super::*;
use crate::{
    calls::{Caller, Cx},
    effects,
};
pub(crate) fn project(cx: &mut Cx, named: Option<ProjectId>) -> Result<Project, Error> {
    let id = match cx.who {
        Caller::Session(t) => {
            let id = effects::read(cx.core, |tx| tx.terminal(t))?.and_then(|t| t.project_id);
            if named.is_some() && id != named {
                return Err(Error::new(
                    Code::Denied,
                    "A session can use only its own project.",
                ));
            }
            id
        }
        _ => named,
    }
    .ok_or_else(|| invalid(NO_PROJECT))?;
    effects::read(cx.core, |tx| tx.project(id))?
        .filter(|p| p.open && p.kind == ProjectKind::Folder)
        .ok_or_else(|| invalid(NO_PROJECT))
}

pub(crate) fn writer(cx: &mut Cx) -> Option<Writer> {
    let Caller::Session(terminal) = cx.who else {
        return None;
    };
    crate::plan_runs::session(cx).ok().map(|s| Writer {
        session: s.id,
        terminal,
    })
}

pub(crate) fn author(cx: &mut Cx) -> Result<crate::plan::record::PageAuthor, Error> {
    match cx.who {
        Caller::Session(t) => Ok(crate::plan::record::PageAuthor::Agent {
            agent: effects::read(cx.core, |tx| tx.terminal_session(t))?
                .map(|s| s.agent)
                .unwrap_or_else(|| "terminal".into()),
        }),
        _ => Ok(crate::plan::record::PageAuthor::Person),
    }
}
pub(crate) fn settings(cx: &mut Cx, args: ProjectOptions) -> Result<ProjectSettings, Error> {
    let p = project(cx, Some(args.project_id))?;
    let old = effects::read(cx.core, |tx| tx.plan_settings(p.id))?;
    let Some(mut set) = args.set else {
        return Ok(old);
    };
    // A window predating these optional fields can still change its own switch.
    set.dev_command = set.dev_command.or_else(|| old.dev_command.clone());
    set.preview_address = set.preview_address.or_else(|| old.preview_address.clone());
    crate::terminal::dev_server::normalize(&mut set)?;
    let level = set.level();
    set.agents_md = level != BoardLevel::Off;
    set.board_level = Some(level);
    let allow = !effects::read(cx.core, |tx| tx.pref(PrefKey::AgentBoardPermissions))?
        .is_some_and(|p| p.value == PrefValue::AgentBoardPermissions(false));
    let root = Path::new(&p.folder);
    watch::open(cx.core, p.id, root)?;
    if level == old.level()
        && (set.preview_address != old.preview_address || set.dev_command != old.dev_command)
    {
        effects::write(cx.core, |tx| {
            tx.put_plan_settings(p.id, &set).map_err(effects::stored)
        })?;
        cx.core.plans.signal(p.id);
        return Ok(set);
    }
    let workers = effects::read(cx.core, |tx| tx.worktrees())?
        .into_iter()
        .filter(|t| t.project_id == Some(p.id))
        .filter_map(|t| t.workdir.map(|w| PathBuf::from(w.path)))
        .filter(|dir| crate::isolate::Git::worker_project(dir).as_deref() == Some(root))
        .collect::<std::collections::BTreeSet<_>>();
    let data = cx.core.terminals.data().to_owned();
    let apply = |options: &ProjectSettings| {
        let standing = with_lock(root, |r| {
            // The offline CLI also recognizes a newly enrolled, empty project.
            if !r.join(".align52/guide.md").exists() {
                crate::project_guide::install(r)?;
            }
            Ok(if options.agents_md {
                Some(crate::plan_runs::standing(&pages::index(r)?.areas))
            } else {
                None
            })
        })?;
        for dir in std::iter::once(root).chain(workers.iter().map(PathBuf::as_path)) {
            with_lock(dir, |dir| {
                Plan::write_block(dir, standing.clone())?;
                for agent in ["claude", "codex", "agy", "opencode", "pi"] {
                    crate::board_permissions::configure(&data, dir, agent, options.level(), allow)?;
                }
                Ok(())
            })?;
        }
        Ok(())
    };
    let result = apply(&set).and_then(|()| {
        effects::write(cx.core, |tx| {
            tx.put_plan_settings(p.id, &set).map_err(effects::stored)
        })
    });
    if result.is_err() {
        apply(&old)?;
    }
    result?;
    if level != old.level() {
        for dir in std::iter::once(root).chain(workers.iter().map(PathBuf::as_path)) {
            cx.core.plan_runs.page_turns.level_changed(dir, level);
        }
    }
    cx.core.plans.signal(p.id);
    Ok(set)
}
pub(crate) fn take_back(cx: &mut Cx, args: TakeBackWrite) -> Result<WriteReceipt, Error> {
    let p = project(cx, args.project_id)?;
    let who = author(cx)?;
    let result = locked(Path::new(&p.folder), |store| {
        store.take_back(&args.record, &who)
    })?;
    cx.core.plans.signal(p.id);
    Ok(result)
}
