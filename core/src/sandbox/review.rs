//! `session.sandbox_diff`: an agent on this computer reads its project's ended
//! sandboxes waiting for review, or one ended sandbox's changed files and
//! unified diff (`align52 sandbox diff [<name>]`).
//!
//! Reading changes nothing: it loads `sandboxes.json` read-only and reads the
//! ended worktree through `Git::sandbox().list(...)`, the exact path the review
//! tab uses (Align52's own files were already removed by `Manager::end`). Keep
//! and Discard stay with the person.

use std::path::{Path, PathBuf};

use align52_proto::call::{self, Call, Code, Error};
use align52_proto::{
    Control, MAX_LINE, ProjectId, ProjectKind, ReadSandboxDiff, SandboxDiffReply,
    SandboxReviewItem, SandboxReviewNotice, json_len,
};

use crate::calls::{Caller, Cx, DIFFS, off_thread};
use crate::effects;
use crate::isolate::{Git, Listed};

use super::ask::Place;
use super::{SandboxRecord, SandboxState};

/// What a core inside a sandbox answers.
pub(crate) const INSIDE: &str = "Sandbox diffs are read from outside a sandbox.";
/// What a core on a WSL or SSH environment answers.
pub(crate) const ENVIRONMENT: &str = "Sandbox diffs are read from a session on the computer Align52 runs on, not from an environment.";
/// What a running sandbox answers, matching `Manager::diff`.
pub(crate) const STILL_RUNNING: &str = "End the sandbox before reviewing its changes.";

pub(crate) fn check_place(place: Place) -> Result<(), Error> {
    if place.sandbox {
        return Err(Error::new(Code::Denied, INSIDE));
    }
    if place.environment {
        return Err(Error::new(Code::Denied, ENVIRONMENT));
    }
    Ok(())
}

pub(crate) fn review_item(record: &SandboxRecord) -> SandboxReviewItem {
    SandboxReviewItem {
        name: record.name.clone(),
        image: record.image.clone(),
        network: record.network,
        files: record.workdir.files,
        insertions: record.workdir.insertions,
        deletions: record.workdir.deletions,
    }
}

pub(crate) fn waiting_for_project(
    records: &[SandboxRecord],
    project_id: ProjectId,
) -> Vec<SandboxReviewItem> {
    let mut waiting: Vec<&SandboxRecord> = records
        .iter()
        .filter(|r| r.project_id == project_id && r.state == SandboxState::AwaitingSettle)
        .collect();
    waiting.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| a.name.cmp(&b.name)));
    waiting.into_iter().map(review_item).collect()
}

pub(crate) fn find_for_project<'a>(
    records: &'a [SandboxRecord],
    project_id: ProjectId,
    name: &str,
) -> Result<&'a SandboxRecord, Error> {
    let matches: Vec<&SandboxRecord> = records
        .iter()
        .filter(|r| r.project_id == project_id && r.name == name)
        .collect();
    match matches.as_slice() {
        [] => Err(Error::new(Code::Gone, format!("No sandbox named {name}."))),
        [record] => {
            if record.state != SandboxState::AwaitingSettle {
                return Err(Error::new(Code::Conflict, STILL_RUNNING));
            }
            Ok(record)
        }
        _ => Err(Error::new(
            Code::Conflict,
            format!("More than one sandbox is named {name}."),
        )),
    }
}

enum ReadResult {
    List(Vec<SandboxReviewItem>),
    Diff {
        sandbox: SandboxReviewItem,
        listed: Listed,
    },
}

fn read_on_disk(
    data: &Path,
    project_id: ProjectId,
    name: Option<&str>,
) -> Result<ReadResult, Error> {
    let records = super::load_records(data).map_err(|e| Error::new(Code::Failed, e))?;
    let Some(name) = name else {
        return Ok(ReadResult::List(waiting_for_project(&records, project_id)));
    };
    let record = find_for_project(&records, project_id, name)?;
    let git = Git::sandbox(data, &record.repo, &record.workdir.base)
        .map_err(|e| Error::new(Code::Failed, e))?;
    let listed = git
        .list(&record.repo, &record.workdir, Some(None))
        .map_err(|e| Error::new(Code::Failed, e))?;
    let mut sandbox = review_item(record);
    sandbox.files = listed.files.len() as u32;
    sandbox.insertions = listed.files.iter().filter_map(|f| f.insertions).sum();
    sandbox.deletions = listed.files.iter().filter_map(|f| f.deletions).sum();
    Ok(ReadResult::Diff { sandbox, listed })
}

/// `session.sandbox_diff`.
pub(crate) fn diff(cx: &mut Cx, args: ReadSandboxDiff) -> Option<Control> {
    let Caller::Session(terminal) = cx.who else {
        return Some(call::SessionSandboxDiff::reply(
            cx.id,
            Err(Error::new(
                Code::Denied,
                "session.sandbox_diff needs a session token",
            )),
        ));
    };
    if let Err(err) = check_place(Place::here()) {
        return Some(call::SessionSandboxDiff::reply(cx.id, Err(err)));
    }
    let name = match args.name {
        None => None,
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Some(call::SessionSandboxDiff::reply(
                    cx.id,
                    Err(Error::new(Code::Invalid, "Name the sandbox to review.")),
                ));
            }
            Some(trimmed.to_owned())
        }
    };
    let project = match effects::read(cx.core, |tx| {
        let id = match tx.terminal_session(terminal)? {
            Some(s) => Some(s.project_id),
            None => tx.terminal(terminal)?.and_then(|t| t.project_id),
        };
        let Some(id) = id else {
            return Ok(None);
        };
        Ok(tx
            .project(id)?
            .filter(|p| p.open && p.kind == ProjectKind::Folder))
    }) {
        Ok(Some(project)) => project,
        Ok(None) => {
            return Some(call::SessionSandboxDiff::reply(
                cx.id,
                Err(Error::new(Code::Invalid, crate::plan::NO_PROJECT)),
            ));
        }
        Err(err) => return Some(call::SessionSandboxDiff::reply(cx.id, Err(err))),
    };
    if name.is_some() {
        if cx.core.diffs.get() >= DIFFS {
            return Some(call::SessionSandboxDiff::reply(
                cx.id,
                Err(Error::new(
                    Code::Busy,
                    "too many diffs are being sent; try again soon",
                )),
            ));
        }
        if let Err(err) = crate::stream::next_stream(cx.link, args.credit) {
            return Some(call::SessionSandboxDiff::reply(cx.id, Err(err)));
        }
    }
    let data: PathBuf = cx.core.terminals.data().to_owned();
    let project_id = project.id;
    let link = cx.link.clone();
    let credit = args.credit;
    off_thread::<call::SessionSandboxDiff, _>(
        cx,
        move || read_on_disk(&data, project_id, name.as_deref()),
        move |core, outcome| match outcome? {
            ReadResult::List(sandboxes) => Ok(SandboxDiffReply::List { sandboxes }),
            ReadResult::Diff { sandbox, listed } => {
                let cut = listed.size > listed.diff.len() as u64;
                let mut files = listed.files;
                let mut room = MAX_LINE * 32;
                let fit = files
                    .iter()
                    .take_while(|f| {
                        room = room.saturating_sub(json_len(f));
                        room > 0
                    })
                    .count();
                let more = (files.len() - fit) as u32;
                files.truncate(fit);
                let mut notice_room = MAX_LINE * 8;
                let notices: Vec<SandboxReviewNotice> = listed
                    .notices
                    .into_iter()
                    .map(|(path, label)| SandboxReviewNotice { path, label })
                    .take_while(|n| {
                        notice_room = notice_room.saturating_sub(json_len(n));
                        notice_room > 0
                    })
                    .collect();
                let stream = crate::stream::bytes(&link, credit, listed.diff, &core.diffs)?;
                Ok(SandboxDiffReply::Diff {
                    sandbox,
                    oversized: listed.oversized,
                    notices,
                    files,
                    more,
                    stream,
                    size: listed.size,
                    cut,
                })
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::target::Runtime;
    use align52_proto::{Changes, SandboxNetwork, Uuid, Workdir};

    fn record(
        project_id: ProjectId,
        name: &str,
        state: SandboxState,
        created: u64,
    ) -> SandboxRecord {
        SandboxRecord {
            id: Uuid::new_v4(),
            name: name.into(),
            project_id,
            project_name: "tidepool".into(),
            repo: PathBuf::from("/tmp/tidepool"),
            workdir: Workdir {
                path: "/tmp/worktrees/0123456789ab".into(),
                branch: "align52/0123456789ab".into(),
                destination: Some("main".into()),
                base: "deadbeef".into(),
                left_out: false,
                changes: Changes::Pending,
                files: 2,
                insertions: 10,
                deletions: 3,
                conflict_files: None,
            },
            image: "node:22-bookworm".into(),
            runtime: Runtime::Docker,
            network: SandboxNetwork::Providers,
            container: "align52-sb-0123456789ab".into(),
            checks_each_address: true,
            proxy_container: None,
            refused_hosts: Vec::new(),
            internal_network: None,
            agent: Some("claude".into()),
            title: None,
            state,
            created,
        }
    }

    #[test]
    fn only_the_ended_sandboxes_own_refusals_survive_into_review() {
        use super::super::Manager;
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into(), PathBuf::new()).unwrap();
        let project = ProjectId::mint();
        let mut one = record(project, "one", SandboxState::Running, 1);
        one.repo = dir.path().join("missing");
        one.workdir.path = dir.path().join("work").display().to_string();
        let mut two = one.clone();
        two.id = Uuid::new_v4();
        two.name = "two".into();
        two.state = SandboxState::AwaitingSettle;
        manager
            .store
            .lock()
            .unwrap()
            .sandboxes
            .extend([one.clone(), two]);
        one.refused_hosts = vec!["blocked.example:443".into()];
        let ended = manager.review_stopped(one).unwrap().unwrap();
        assert_eq!(ended.refused_hosts, ["blocked.example:443"]);
        let restored = Manager::new(dir.path().into(), PathBuf::new()).unwrap();
        let summaries = restored.list(Some(project)).unwrap();
        assert_eq!(summaries[0].refused_hosts, ended.refused_hosts);
        assert!(
            serde_json::to_value(&summaries[1])
                .unwrap()
                .get("refused_hosts")
                .is_none()
        );
    }

    #[test]
    fn inside_a_sandbox_and_on_another_environment_are_refused_in_one_sentence() {
        assert_eq!(
            check_place(Place {
                sandbox: false,
                environment: false,
            }),
            Ok(())
        );
        // A sandbox's core is a remote service too: it answers about the sandbox.
        let inside = check_place(Place {
            sandbox: true,
            environment: true,
        })
        .unwrap_err();
        assert_eq!(
            (inside.code, inside.message.as_str()),
            (Code::Denied, INSIDE)
        );

        let env = check_place(Place {
            sandbox: false,
            environment: true,
        })
        .unwrap_err();
        assert_eq!(
            (env.code, env.message.as_str()),
            (Code::Denied, ENVIRONMENT)
        );
    }

    #[test]
    fn project_scoping_hides_other_projects_and_refuses_running_sandboxes() {
        let project_a = ProjectId::mint();
        let project_b = ProjectId::mint();
        let records = vec![
            record(
                project_a,
                "sandbox-aaa111",
                SandboxState::AwaitingSettle,
                10,
            ),
            record(project_a, "sandbox-bbb222", SandboxState::Running, 20),
            record(
                project_a,
                "sandbox-ccc333",
                SandboxState::AwaitingSettle,
                30,
            ),
            record(
                project_b,
                "sandbox-bbb999",
                SandboxState::AwaitingSettle,
                40,
            ),
            record(project_b, "sandbox-run999", SandboxState::Running, 50),
        ];

        // Listing returns only ended sandboxes of project_a, newest first.
        let list_a = waiting_for_project(&records, project_a);
        assert_eq!(
            list_a.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            vec!["sandbox-ccc333", "sandbox-aaa111"]
        );

        // Project A can find its own ended sandbox.
        assert_eq!(
            find_for_project(&records, project_a, "sandbox-aaa111")
                .unwrap()
                .name,
            "sandbox-aaa111"
        );

        // Project A's running sandbox says to end it first.
        let running = find_for_project(&records, project_a, "sandbox-bbb222").unwrap_err();
        assert_eq!(
            (running.code, running.message.as_str()),
            (Code::Conflict, STILL_RUNNING)
        );

        // Project B's sandboxes (ended or running) answer identically to a missing name.
        let missing = find_for_project(&records, project_a, "sandbox-000000").unwrap_err();
        let other_ended = find_for_project(&records, project_a, "sandbox-bbb999").unwrap_err();
        let other_running = find_for_project(&records, project_a, "sandbox-run999").unwrap_err();
        assert_eq!(missing.code, Code::Gone);
        assert_eq!(other_ended.code, Code::Gone);
        assert_eq!(other_running.code, Code::Gone);
        assert_eq!(other_ended.message, "No sandbox named sandbox-bbb999.");
        assert_eq!(other_running.message, "No sandbox named sandbox-run999.");
    }
}
