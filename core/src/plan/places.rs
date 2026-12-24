//! Folder settings are local to the checkout. The board owner writes the
//! project's policy. Its authenticated host refreshes each runner's cache.
use super::*;
use crate::{
    calls::Cx,
    effects::{self, stored},
};
use std::{process::Command, time::Duration};

pub(crate) fn folder(cx: &mut Cx, args: FolderOptions) -> Option<Control> {
    let read = || {
        let mut p = project(cx, Some(args.project_id))?;
        let mut old = effects::read(cx.core, |tx| tx.plan_settings(p.id))?;
        if let Some(set) = args.set {
            old.dev_command = set.dev_command;
            old.preview_address = set.preview_address;
            crate::terminal::dev_server::normalize(&mut old)?;
            p.isolate = set.isolate;
            effects::write(cx.core, |tx| {
                tx.put_folder_settings(p.id, &old).map_err(stored)?;
                // Publish even command-only changes to all project subscribers.
                tx.update_project(&p).map_err(stored)
            })?;
        }
        let info = FolderInfo {
            settings: FolderSettings {
                isolate: p.isolate,
                dev_command: old.dev_command,
                preview_address: old.preview_address,
            },
            branch: None,
            ahead: None,
            behind: None,
        };
        Ok((p.folder, info))
    };
    let (path, mut info) = match read() {
        Ok(pair) => pair,
        Err(e) => return Some(call::SettingsFolder::reply(cx.id, Err(e))),
    };
    crate::calls::off_thread::<call::SettingsFolder, _>(
        cx,
        move || {
            git_info(Path::new(&path), &mut info);
            info
        },
        |_, info| Ok(info),
    )
}

fn git_info(root: &Path, info: &mut FolderInfo) {
    if !root.join(".git").exists() {
        return;
    }
    let run = |args: &[&str]| {
        let mut git = Command::new("git");
        git.current_dir(root)
            .env_clear()
            .envs(crate::isolate::environment(root))
            .args(args);
        let r = crate::command::run(
            git,
            vec![],
            Duration::from_secs(3),
            4096,
            std::sync::mpsc::channel(),
        )
        .ok()?;
        if r.code != Some(0) {
            return None;
        }
        String::from_utf8(r.out).ok().map(|s| s.trim().to_owned())
    };
    info.branch = run(&["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if info.branch.is_some()
        && let Some(s) = run(&["rev-list", "--count", "--left-right", "HEAD...@{upstream}"])
        && let Some((a, b)) = s.split_once('\t')
    {
        info.ahead = a.parse().ok();
        info.behind = b.parse().ok();
    }
}

pub(crate) fn shared(cx: &mut Cx, args: SharedOptions) -> Result<SharedSettings, Error> {
    let mut p = project(cx, Some(args.project_id))?;
    let id = p.id;
    let mut old = effects::read(cx.core, |tx| tx.plan_settings(id))?;
    let Some(set) = args.set else {
        return Ok(SharedSettings {
            board_level: old.level(),
            sandbox_network: effects::read(cx.core, |tx| tx.network(id))?,
        });
    };
    let runner = cx.core.boards.runner(id);
    if runner && !board::can_refresh(cx, id) {
        return Err(board::denied());
    }
    let level_changed = old.level() != set.board_level;
    let ids = board::policy_folders(cx, id)?;
    if level_changed {
        for folder in &ids {
            if let Some(project) =
                effects::read(cx.core, |tx| tx.project(*folder))?.filter(|p| p.open)
            {
                folder_lock(Path::new(&project.folder), crate::project_guide::install)?;
            }
        }
    }
    old.agents_md = set.board_level != BoardLevel::Off;
    old.board_level = Some(set.board_level);
    effects::write(cx.core, |tx| {
        tx.put_plan_settings(id, &old).map_err(stored)?;
        if runner {
            tx.cache_network(id, set.sandbox_network).map_err(stored)?;
        } else {
            p.sandbox_network = Some(set.sandbox_network);
        }
        tx.update_project(&p).map_err(stored)
    })?;
    if level_changed {
        for folder in ids {
            board::on_board_level_changed(cx.core, folder);
            cx.core.plans.signal(folder);
        }
    }
    Ok(set)
}
