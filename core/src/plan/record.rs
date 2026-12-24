use super::*;
use crate::calls::{self, Cx};
use std::collections::BTreeSet;
/// Usage can read older lines without the full undo payload.
#[derive(Clone, serde::Deserialize)]
pub(crate) struct Activity {
    #[serde(skip)]
    pub time: u64,
    pub when: Option<u64>,
    pub who: String,
    pub session: Option<SessionId>,
    pub terminal: Option<TerminalId>,
    pub place: String,
    #[serde(default)]
    pub tool: String,
}

pub(super) fn activity(name: &str, raw: &str) -> Option<Activity> {
    let stem = name.strip_prefix("record/")?.strip_suffix(".jsonl")?;
    let time = stem.split('-').next()?.parse().ok()?;
    let mut line: Activity = serde_json::from_str(raw.lines().next()?).ok()?;
    if matches!(
        line.who.as_str(),
        "" | "you" | "helper" | "outside" | "external"
    ) || line.tool == "Run"
        || line.place.is_empty()
    {
        return None;
    }
    line.time = time;
    Some(line)
}

pub(crate) enum PageAuthor {
    Person,
    Agent { agent: String },
}

pub(crate) fn actor(who: &PageAuthor) -> &str {
    match who {
        PageAuthor::Person => "you",
        PageAuthor::Agent { agent } => agent,
    }
}

pub(crate) fn line(who: &str, tool: &str, action: &str, thing: &str, place: &str) -> ProjectRecord {
    let when = crate::effects::wall();
    ProjectRecord {
        target: None,
        blocks: None,
        id: format!("{:016}-{}", when.get(), BoardId::mint().uuid()),
        when,
        who: who.into(),
        tool: tool.into(),
        action: action.into(),
        thing: thing.into(),
        place: place.into(),
        decision: false,
        replaces: None,
        session: None,
        terminal: None,
        reason: None,
    }
}

pub(crate) fn replacement(root: &Path, row: &ProjectRecord) -> Result<files::Replacement, Error> {
    let path = files::path(root, &format!("{DIR}/record/{}.jsonl", row.id))?;
    let raw = format!(
        "{}\n",
        serde_json::to_string(row).map_err(files::write_err)?
    );
    Ok(files::Replacement {
        path,
        before: None,
        after: Some(raw),
    })
}
impl Plan {
    pub(crate) fn record_changes(
        &self,
        mut writes: Vec<files::Replacement>,
        rows: Vec<ProjectRecord>,
    ) -> Result<(), Error> {
        let edit = writes.first().ok_or_else(conflict)?;
        let before = pages::decode(edit.before.as_deref())?;
        let after = pages::decode(edit.after.as_deref())?;
        let mut blocks = Vec::new();
        for key in before.keys().chain(after.keys()).collect::<BTreeSet<_>>() {
            if before.get(key) == after.get(key) {
                continue;
            }
            let raw = |page: &BoardPage| serde_json::to_string(page).map_err(files::write_err);
            blocks.push(RecordedBlock {
                at: format!("page/{key}"),
                file: pages::INDEX.into(),
                previous: before.get(key).map(raw).transpose()?,
                previous_after: None,
                written_digest: after
                    .get(key)
                    .map(raw)
                    .transpose()?
                    .map(|s| agreement::digest(s.as_bytes())),
            });
        }
        if blocks.is_empty() {
            return Ok(());
        }
        for mut row in rows {
            row.blocks = Some(blocks.clone());
            if let Some(w) = self.writer {
                row.session = Some(w.session);
                if let Some(r) = &self.remote_edit {
                    row.target = Some(r.member.target.to_string());
                }
                row.terminal = Some(w.terminal);
            }
            writes.push(replacement(&self.root, &row)?);
        }
        transaction::commit(self, &writes)
    }
    fn permanently_deleted_since(&self, key: &str, record: &str) -> Result<bool, Error> {
        let start = format!("record/{record}.jsonl");
        for path in files::listed(&self.root, "record", "jsonl")? {
            if path <= start {
                continue;
            }
            let raw = files::document(&self.root, &path)?.ok_or_else(conflict)?;
            let row: ProjectRecord = serde_json::from_str(&raw).map_err(files::read_err)?;
            if row.action == "deleted for good" && row.place == key {
                return Ok(true);
            }
        }
        Ok(false)
    }
    pub(crate) fn take_back(&self, id: &str, who: &PageAuthor) -> Result<WriteReceipt, Error> {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return Err(invalid("Invalid record name."));
        }
        let raw = files::document(&self.root, &format!("record/{id}.jsonl"))?
            .ok_or_else(|| invalid("Unknown record."))?;
        let row: ProjectRecord = serde_json::from_str(&raw).map_err(files::read_err)?;
        let before = files::document(&self.root, pages::INDEX)?;
        let mut index = pages::decode(before.as_deref())?;
        for block in row.blocks.filter(|b| !b.is_empty()).ok_or_else(conflict)? {
            if block.file != pages::INDEX {
                return Err(conflict());
            }
            let key = block.at.strip_prefix("page/").ok_or_else(conflict)?;
            let digest = index
                .get(key)
                .map(serde_json::to_vec)
                .transpose()
                .map_err(files::read_err)?
                .map(|b| agreement::digest(&b));
            if digest != block.written_digest {
                return Err(conflict());
            }
            if let Some(old) = block.previous {
                let page: BoardPage = serde_json::from_str(&old).map_err(files::read_err)?;
                if pages::key(&page) != key
                    || (digest.is_none() && self.permanently_deleted_since(key, id)?)
                {
                    return Err(conflict());
                }
                index.insert(key.into(), page);
            } else {
                index.remove(key);
            }
        }
        let undo = line(actor(who), "Page", "took back", &row.thing, &row.place);
        let receipt = WriteReceipt {
            at: row.place,
            record: undo.id.clone(),

            rev: Rev::ZERO,
        };
        self.record_changes(
            vec![files::Replacement {
                path: self.document(pages::INDEX)?,
                before,
                after: pages::encode(&index)?,
            }],
            vec![undo],
        )?;
        Ok(receipt)
    }
    pub(crate) fn record_page(&self, args: &ReadRecord) -> Result<RecordPage, Error> {
        let mut names = BTreeMap::new();
        for root in [self.root.as_path()] {
            for name in files::listed(root, "record", "jsonl")? {
                names.insert(name, root);
            }
        }
        let mut lines = Vec::new();
        let mut size = 256;
        for (name, root) in names.iter().rev() {
            let id = name
                .trim_start_matches("record/")
                .trim_end_matches(".jsonl");
            if args.before.as_deref().is_some_and(|cursor| id >= cursor) {
                continue;
            }
            let raw = files::document(root, name)?.ok_or_else(conflict)?;
            let row: ProjectRecord = serde_json::from_str(&raw).map_err(files::read_err)?;
            if row.id != id {
                return Err(files::read_err("Record ID differs from its file."));
            }
            if args.decisions && !row.decision {
                continue;
            }
            size += json_len(&row) + 1;
            if lines.len() == 100 || size > MAX_FRAME {
                let next = lines
                    .last()
                    .map(|r: &ProjectRecord| r.id.clone())
                    .ok_or_else(|| invalid("The record line is too large."))?;
                return Ok(RecordPage {
                    lines,
                    next: Some(next),
                });
            }
            lines.push(row);
        }
        Ok(RecordPage { lines, next: None })
    }
}
pub(crate) fn read(cx: &mut Cx, args: ReadRecord) -> Option<Control> {
    let project = match project(cx, args.project_id) {
        Ok(p) => p,
        Err(e) => return Some(call::PagesRecord::reply(cx.id, Err(e))),
    };
    calls::off_thread::<call::PagesRecord, _>(
        cx,
        move || locked(Path::new(&project.folder), |p| p.record_page(&args)),
        |_, r| r,
    )
}

pub(crate) fn flush_runs(core: &mut crate::serve::Core) {
    let result = crate::effects::read(core, |tx| tx.pending_runs());
    let pending = match result {
        Ok(rows) => rows,
        Err(e) => {
            crate::serve::say(format_args!("{}", e.message));
            return;
        }
    };
    for pending in pending {
        if core.boards.runner(pending.project) {
            continue;
        }
        let root = Path::new(&pending.folder);
        let row = &pending.line;
        let first = &pending.first;
        if !root.is_dir() {
            continue;
        }
        let result = super::with_lock(root, |root| {
            let mut new = replacement(root, row)?;
            new.before = files::optional(&new.path)?;
            let mut writes = vec![new];
            if first != &row.id {
                let path = files::path(root, &format!("{DIR}/record/{first}.jsonl"))?;
                if let Some(raw) = files::optional(&path)? {
                    writes.push(files::Replacement {
                        before: Some(raw),
                        path,
                        after: None,
                    });
                }
            }
            files::commit(&writes)
        })
        .and_then(|()| {
            crate::effects::write(core, |tx| {
                tx.wrote_run(first).map_err(crate::effects::stored)
            })
        });
        if let Err(e) = result {
            crate::serve::say(format_args!(
                "Could not save the project run: {}",
                e.message
            ));
        } else {
            core.plans.signal(pending.project);
        }
    }
}
