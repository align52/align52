use super::{FAILED, Fail, OUTSIDE, USAGE};
use crate::{client::Client, plan};
use align52_proto::{self as proto, Call};
use std::path::{Path, PathBuf};

pub(super) fn outside_agent(
    named: Option<String>,
    marker: impl Fn(&str) -> Option<String>,
) -> Result<String, Fail> {
    if let Some(agent) = named {
        return Ok(agent);
    }
    let mut agents = [
        ("CODEX_THREAD_ID", "codex"),
        ("CLAUDECODE", "claude"),
        ("OPENCODE", "opencode"),
    ]
    .into_iter()
    .filter(|(key, _)| marker(key).is_some_and(|v| !v.is_empty() && v != "0"))
    .map(|(_, agent)| agent);
    match (agents.next(), agents.next()) {
        (Some(agent), None) => Ok(agent.into()),
        _ => Err(Fail(USAGE, "Could not identify the terminal agent.".into())),
    }
}

fn failure(e: proto::Error) -> Fail {
    let code = if e.message == plan::NO_PROJECT {
        OUTSIDE
    } else {
        FAILED
    };
    Fail(code, e.message)
}
pub(super) fn rpc<C: Call>(client: &mut Client, args: &C::Args) -> Result<C::Result, Fail> {
    client
        .call::<C>(args)
        .map_err(super::ended)?
        .map_err(failure)
}
pub(super) fn outside(cwd: &Path) -> Result<PathBuf, Fail> {
    // A nested folder of a worker can contain a copied board. Resolve the
    // worker first. An ordinary clone or independently opened worktree is its
    // own project, including when a parent folder is also a project.
    for dir in cwd.ancestors() {
        if let Some(main) = crate::isolate::Git::worker_project(dir) {
            return Ok(main);
        }
        if dir.join(".git").exists() {
            break;
        }
    }
    for dir in cwd.ancestors() {
        if dir.join(".align52/project").is_dir()
            || dir.join(".align52/kit.css").is_file()
            || dir.join(".align52/guide.md").is_file()
        {
            return Ok(dir.into());
        }
        if dir.join(".git").exists() {
            break;
        }
    }
    Err(Fail(OUTSIDE, plan::NO_PROJECT.into()))
}
