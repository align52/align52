//! Ownership is device state, never a marker in the checkout (which can be a shared mount).
use super::*;
use crate::{
    calls::{Caller, Cx},
    conn::Link,
};
use align52_proto::board::*;
use serde::{Deserialize, Serialize};
use std::{
    rc::{Rc, Weak},
    sync::OnceLock,
};

mod anchors;
mod movement;
mod quota;
pub(crate) use anchors::check as check_anchor;
pub(super) use anchors::{local_notes, local_view, name as anchor_name};
pub(super) fn measurements(root: &Path, names: &[String]) -> Result<Vec<AnchorSample>, Error> {
    anchors::measurements(root, names)
}
pub(crate) use movement::transfer;
static SERVICE_DATA: OnceLock<PathBuf> = OnceLock::new();
pub(crate) fn service(data: &Path) {
    let _ = SERVICE_DATA.set(data.into());
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Saved {
    pub bind: ProjectBind,
    #[serde(default)]
    movement: Option<BoardMove>,
    #[serde(default)]
    released: Option<Uuid>,
    #[serde(default)]
    moving_level: Option<BoardLevel>,
    device: DeviceId,
    root: PathBuf,
}
#[derive(Default)]
pub(crate) struct Boards {
    pub saved: BTreeMap<ProjectId, Saved>,
    preparing: BTreeMap<ProjectId, Weak<tokio::sync::Mutex<()>>>,
    replaying: BTreeMap<Uuid, tokio::sync::watch::Sender<Rc<Link>>>,
    callers: BTreeMap<Uuid, Vec<Waiting>>,
    settled: BTreeMap<Uuid, Vec<tokio::sync::oneshot::Sender<()>>>,
    preview_probes: BTreeMap<ProjectId, crate::terminal::dev_server::Probe>,
    uploads: BTreeMap<String, Staged>,
    links: BTreeMap<ProjectId, Weak<Link>>,
}

/// Clears all per-session turn and anchor state for `project_id` and invalidates
/// any outstanding in-flight anchor measurements on board level transition
/// (Decision A).
pub(crate) fn on_board_level_changed(core: &mut crate::serve::Core, project_id: ProjectId) {
    // The queue is also the generation token. A new turn must never wait
    // behind a stale linked request from before a level change.
    core.plan_runs.hooks.retain(|_, q| q.project != project_id);
    core.plan_runs.page_turns.clear_project(project_id);
}
const BINDINGS: &str = "board-bindings-v1.json";
fn load(data: &Path) -> Result<BTreeMap<ProjectId, Saved>, Error> {
    match fs::File::open(data.join(BINDINGS)) {
        Ok(f) => serde_json::from_reader(f)
            .map_err(|_| invalid("The saved project bindings are unreadable.")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Default::default()),
        Err(e) => Err(files::read_err(e)),
    }
}
fn away() -> Error {
    Error::new(Code::Gone, "The board’s machine is away.")
}
pub(crate) fn denied() -> Error {
    Error::new(
        Code::Denied,
        "This connection cannot use that project board.",
    )
}
impl Boards {
    pub fn open(data: &Path) -> Result<Self, Error> {
        Ok(Self {
            saved: load(data)?,
            ..Default::default()
        })
    }
    pub fn blocked(&self, id: ProjectId) -> bool {
        self.saved.get(&id).and_then(Saved::blocked).is_some()
    }
    pub fn runner(&self, id: ProjectId) -> bool {
        self.saved
            .get(&id)
            .is_some_and(|s| !s.bind.board.owns(s.bind.member_target, s.bind.project_id))
    }
}
impl Saved {
    pub(super) fn blocked(&self) -> Option<Error> {
        if self.movement.is_some() {
            Some(transferring())
        } else if !self
            .bind
            .board
            .owns(self.bind.member_target, self.bind.project_id)
        {
            Some(Error::new(
                Code::Denied,
                "Use the linked board for this folder.",
            ))
        } else {
            None
        }
    }
}
pub(crate) fn check_root(data: &Path, root: &Path) -> Result<(), Error> {
    if let Some(error) = load(data)?
        .values()
        .filter(|s| s.root == root)
        .find_map(Saved::blocked)
    {
        return Err(error);
    }
    Ok(())
}
/// Ownership may have changed since worker admission, including an
/// unbind followed by a bind of the same folder to another board.
pub(super) fn check_binding(id: ProjectId, expected: Option<&ProjectBind>) -> Result<(), Error> {
    if let Some(data) = SERVICE_DATA.get()
        && load(data)?.get(&id).map(|s| &s.bind) != expected
    {
        return Err(conflict());
    }
    Ok(())
}
pub(super) fn guard(root: &Path) -> Result<(), Error> {
    if let Some(data) = SERVICE_DATA.get() {
        return check_root(data, root);
    }
    if let Some(data) = std::env::var_os("ALIGN52_DATA") {
        return check_root(Path::new(&data), root);
    }
    if let Some(home) = std::env::var_os("HOME") {
        check_root(&Path::new(&home).join(".local/share/align52"), root)?;
        #[cfg(target_os = "macos")]
        for app in ["Align52", "Align52 Review"] {
            check_root(
                &Path::new(&home)
                    .join("Library/Application Support")
                    .join(app),
                root,
            )?;
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(base) = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".local/share")))
    {
        for app in ["Align52", "Align52 Review", "align52"] {
            check_root(&base.join(app), root)?;
        }
    }
    #[cfg(windows)]
    if let Some(base) = std::env::var_os("LOCALAPPDATA") {
        for app in ["Align52", "Align52 Review"] {
            check_root(&Path::new(&base).join(app), root)?;
        }
    }
    Ok(())
}
pub(super) fn can_refresh(cx: &Cx, id: ProjectId) -> bool {
    cx.core.boards.saved.get(&id).is_some_and(|s| {
        cx.who == Caller::Device(s.device)
            && s.bind.member_target != s.bind.board.owner
            && host_link(cx.core, id).is_ok_and(|link| Rc::ptr_eq(&link, cx.link))
    })
}

pub(super) fn policy_folders(cx: &Cx, id: ProjectId) -> Result<Vec<ProjectId>, Error> {
    let Some(s) = cx.core.boards.saved.get(&id) else {
        return Ok(vec![id]);
    };
    if s.movement.is_some() {
        return Err(transferring());
    }
    Ok(s.bind
        .board
        .members
        .iter()
        .filter(|m| m.target == s.bind.member_target)
        .map(|m| m.project_id)
        .collect())
}

/// Check the entire machine in one service turn. No removal ever stops a
/// terminal, settles an outbox entry or deletes a checkout.
pub(crate) fn unbind(cx: &mut Cx, args: ProjectUnbind) -> Result<(), Error> {
    let check = args.check_only;
    if args.folders.is_empty() || cx.link.peer().is_none_or(|p| p.role != Role::Host) {
        return Err(denied());
    }
    let mut next = cx.core.boards.saved.clone();
    for id in &args.folders {
        let s = next.remove(id).ok_or_else(denied)?;
        if s.device
            != match cx.who {
                Caller::Device(d) => d,
                _ => return Err(denied()),
            }
            || s.bind.board.project != args.project
            || s.bind.board.epoch != args.epoch
            || s.movement.is_some()
            || !cx.core.boards.runner(*id)
            || !Rc::ptr_eq(&host_link(cx.core, *id)?, cx.link)
        {
            return Err(denied());
        }
    }
    let data = cx.core.terminals.data().to_owned();
    if data.join("board-outbox.sqlite").exists()
        && !outbox::Outbox::open(&data)?
            .pending(args.project, None)?
            .is_empty()
    {
        return Err(Error::new(Code::Busy, "Send pending board changes first."));
    }
    effects::write(cx.core, |tx| {
        for id in &args.folders {
            if tx.has_runs(*id).map_err(effects::stored)? {
                return Err(Error::new(Code::Busy, "Sessions are still running here."));
            }
            if check {
                continue;
            }
            if let Some(mut p) = tx.project(*id).map_err(effects::stored)? {
                p.open = false;
                tx.update_project(&p).map_err(effects::stored)?;
            }
        }
        if check {
            return Ok(());
        }
        tx.index_places(&next).map_err(effects::stored)?;
        persist(&data, &next)
    })?;
    if check {
        return Ok(());
    }
    cx.core.boards.saved = next;
    for id in args.folders {
        cx.core.boards.links.remove(&id);
        cx.core.plans.close(id);
    }
    Ok(())
}

pub(crate) fn bind(cx: &mut Cx, mut bind: ProjectBind) -> Result<(), Error> {
    let Caller::Device(device) = cx.who else {
        return Err(denied());
    };
    if cx.link.peer().is_none_or(|p| p.role != Role::Host) || !bind.board.valid() {
        return Err(denied());
    }
    let project = super::project(cx, Some(bind.project_id))?;
    let root = crate::terminal::folder(fs::canonicalize(project.folder).map_err(files::read_err)?);
    let member = bind
        .board
        .place(bind.member_target, bind.project_id)
        .ok_or_else(denied)?;
    if member.project_id != bind.project_id
        || Path::new(&member.checkout) != root
        || bind.board.member(bind.board.owner).map(|m| m.project_id) != Some(bind.owner_project_id)
    {
        return Err(denied());
    }
    if !bind.board.owns(bind.member_target, bind.project_id) && cx.core.plans.cells.active_in(&root)
    {
        return Err(invalid(
            "Stop the running board cell before linking this environment.",
        ));
    }
    let boards = &mut cx.core.boards;
    if let Some(old) = boards.saved.get(&bind.project_id) {
        if let Some(m) = &old.movement {
            if old.device != device
                || old.bind.member_target != bind.member_target
                || old.bind.board.members != bind.board.members
                || bind.board.project != m.project
                || !((bind.board.owner == m.from && bind.board.epoch == m.epoch)
                    || (bind.board.owner == m.to && bind.board.epoch == m.epoch + 1))
            {
                return Err(denied());
            }
            boards.links.insert(bind.project_id, Rc::downgrade(cx.link));
            return Ok(());
        }
        if old.device != device
            || old.bind.member_target != bind.member_target
            || old.bind.board.project != bind.board.project
            || old.bind.board.owner != bind.board.owner
            || old.bind.board.epoch != bind.board.epoch
            || old.bind.owner_project_id != bind.owner_project_id
            || old.root != root
        {
            return Err(denied());
        }
    } else if boards.saved.values().any(|s| {
        s.root == root
            || (s.bind.board.project == bind.board.project
                && (s.device != device
                    || s.bind.member_target != bind.member_target
                    || s.bind.owner_project_id != bind.owner_project_id))
    }) {
        return Err(denied());
    }
    let id = bind.project_id;
    let old = boards.saved.get(&id);
    // Consume this instruction only on an authenticated rebind. It is never
    // part of saved membership, and must precede the first replay on this link.
    let discarded = std::mem::take(&mut bind.discard_waiting);
    if !discarded.is_empty() {
        if old.is_none() || discarded.len() > outbox::GROUPS {
            return Err(denied());
        }
        let data = cx.core.terminals.data();
        if data.join("board-outbox.sqlite").exists() {
            outbox::Outbox::open(data)?.discard_waiting(bind.board.project, &discarded)?;
        }
    }
    let saved = Saved {
        bind,
        device,
        moving_level: None,
        movement: old.and_then(|s| s.movement.clone()),
        released: old.and_then(|s| s.released),
        root: root.clone(),
    };
    let mut next = boards.saved.clone();
    next.insert(id, saved);
    if boards
        .saved
        .get(&id)
        .is_none_or(|old| old.bind != next[&id].bind)
    {
        let data = cx.core.terminals.data();
        let tx = cx.core.store.begin().map_err(effects::stored)?;
        tx.index_places(&next).map_err(effects::stored)?;
        super::folder_lock(&root, |_| persist(data, &next))?;
        tx.commit().map_err(effects::stored)?;
    }
    boards.saved = next;
    boards.links.insert(id, Rc::downgrade(cx.link));
    if boards.runner(id) {
        cx.core.plans.close(id);
        if cx
            .core
            .terminals
            .data()
            .join("board-outbox.sqlite")
            .exists()
            && outbox::Outbox::open(cx.core.terminals.data())?
                .first(boards.saved[&id].bind.board.project)
                .is_ok_and(|g| g.is_some())
        {
            replay(cx, id, None);
        }
    }
    Ok(())
}

use crate::effects;
use serde_json::{Value, json};
use std::cell::RefCell;
use std::time::{Duration, Instant};
const CHUNK: usize = 48 * 1024;

pub(super) struct RemoteEdit {
    pub generation: Option<String>,
    inferred: BTreeMap<String, Vec<AnchorSample>>,
    pub member: Member,
    samples: Vec<AnchorSample>,
    pub(super) validation: Option<BoardValidation>,
    receipt: Option<(PathBuf, String)>,
    outcome: RefCell<Option<String>>,
}
#[allow(clippy::type_complexity)]
pub(super) fn local_origin(
    cx: &mut Cx,
    id: ProjectId,
) -> Result<impl FnOnce() -> Result<Option<(RemoteEdit, PathBuf)>, Error> + Send + use<>, Error> {
    let saved = cx.core.boards.saved.get(&id).cloned();
    let lookup = saved
        .as_ref()
        .map(|s| anchors::checkout(cx, s))
        .transpose()?;
    Ok(move || {
        let (Some(s), Some(lookup)) = (saved, lookup) else {
            return Ok(None);
        };
        let (checkout, root) = lookup()?;
        let mut member = s
            .bind
            .board
            .place(s.bind.member_target, id)
            .ok_or_else(denied)?
            .clone();
        member.checkout = checkout;
        Ok(Some((
            RemoteEdit {
                generation: None,
                inferred: Default::default(),
                member,
                validation: None,
                samples: vec![],
                receipt: None,
                outcome: Default::default(),
            },
            root,
        )))
    })
}
impl RemoteEdit {
    pub(super) fn measure(&mut self, root: &Path, names: &[String]) -> Result<(), Error> {
        self.samples = anchors::measurements(root, names)?;
        Ok(())
    }

    pub(super) fn infer(&self, page: &mut BoardPage, maker: &PageMaker) -> Result<(), Error> {
        if page.state != PageState::Draft || !page.anchors.is_empty() || &page.maker != maker {
            return Ok(());
        }
        let Some(samples) = page.generation.as_ref().and_then(|g| self.inferred.get(g)) else {
            return Ok(());
        };
        let mut watches = Vec::new();
        for sample in samples {
            let (path, symbol) = sample
                .anchor
                .split_once(':')
                .map_or((sample.anchor.as_str(), None), |(p, s)| {
                    (p, Some(s.to_owned()))
                });
            files::valid_relative(path)?;
            page.anchors.push(PageAnchor {
                target: Some(self.member.target.to_string()),
                project_id: Some(self.member.project_id),
                checkout: Some(self.member.checkout.clone()),
                path: path.to_owned(),
                symbol,
                fingerprint: sample.symbol.clone().or_else(|| sample.file.clone()),
                seen: None,
            });
            watches.push(AnchorWatch {
                file: sample.file.clone(),
                located: sample.symbol.is_some(),
                acknowledgments: 0,
                notified: None,
                changed: None,
            });
        }
        page.anchor_watch = Some(watches);
        Ok(())
    }
}
impl Plan {
    pub(super) fn set_remote_outcome(&self, result: &str) {
        if let Some(r) = &self.remote_edit {
            r.outcome.replace(Some(result.into()));
        }
    }
    pub(super) fn remote_receipt(&self) -> Result<Option<files::Replacement>, Error> {
        let Some(r) = &self.remote_edit else {
            return Ok(None);
        };
        let Some(result) = r.outcome.borrow_mut().take() else {
            return Ok(None);
        };
        let Some((path, digest)) = &r.receipt else {
            return Ok(None);
        };
        Ok(Some(files::Replacement {
            path: path.clone(),
            before: None,
            after: Some(json!({"digest":digest,"result":result}).to_string()),
        }))
    }
}
struct Staged {
    files: BTreeMap<String, Vec<u8>>,
    touched: Instant,
}
fn caller_scope(a: &BoardApply) -> Result<Uuid, Error> {
    use sha2::{Digest, Sha256};
    let identity = serde_json::to_vec(&(
        a.origin_target,
        a.forward.project,
        &a.forward.actor,
        a.forward.upload_group,
    ))
    .map_err(files::write_err)?;
    let hash = Sha256::digest(identity);
    Ok(Uuid::from_bytes(hash[..16].try_into().unwrap()))
}
fn staging_key(apply: &BoardApply) -> Result<String, Error> {
    let f = &apply.forward;
    Ok(json!([
        apply.origin_target,
        f.project,
        f.epoch,
        f.member_project_id,
        f.actor,
        f.upload_group.ok_or_else(denied)?
    ])
    .to_string())
}
fn stage(cx: &mut Cx, a: &BoardApply) -> Result<(), Error> {
    let chunk = call::PagesUpload::args(a.forward.args.clone())?;
    if chunk.bytes.len() > CHUNK || chunk.name.is_empty() || chunk.name.len() > MAX_LINE {
        return Err(invalid("The board upload chunk is invalid."));
    }
    let key = staging_key(a)?;
    let now = Instant::now();
    let groups = &mut cx.core.boards.uploads;
    groups.retain(|_, g| now.duration_since(g.touched) < Duration::from_secs(300));
    if !groups.contains_key(&key) && groups.len() >= outbox::GROUPS {
        return Err(outbox::full());
    }
    let used: usize = groups
        .values()
        .flat_map(|g| g.files.values())
        .map(Vec::len)
        .sum();
    let group = groups.entry(key).or_insert_with(|| Staged {
        files: Default::default(),
        touched: now,
    });
    group.touched = now;
    if group.files.len() >= 1024 && !group.files.contains_key(&chunk.name) {
        return Err(outbox::full());
    }
    let bytes = group.files.entry(chunk.name).or_default();
    let offset = usize::try_from(u64::from(chunk.offset)).map_err(|_| conflict())?;
    if offset < bytes.len()
        && bytes.get(offset..offset.saturating_add(chunk.bytes.len())) == Some(&chunk.bytes)
    {
        return Ok(());
    }
    if offset != bytes.len() {
        return Err(conflict());
    }
    if used + chunk.bytes.len() > outbox::BYTES {
        return Err(outbox::full());
    }
    bytes.extend(chunk.bytes);
    Ok(())
}
fn owner_edit(cx: &mut Cx, a: BoardApply, saved: Saved) -> Result<(), Error> {
    let f = &a.forward;
    let mut edit = call::PagesEdit::args(f.args.clone())?.edit;
    let (writer, maker) = match &f.actor {
        BoardActor::Device => (
            None,
            PageMaker {
                target: None,
                agent: "you".into(),
                session: None,
            },
        ),
        BoardActor::Session {
            terminal,
            session,
            agent,
        } => (
            Some(Writer {
                terminal: *terminal,
                session: *session,
            }),
            PageMaker {
                target: Some(a.origin_target.to_string()),
                agent: agent.clone(),
                session: Some(*session),
            },
        ),
    };
    let mut member = saved
        .bind
        .board
        .place(a.origin_target, f.member_project_id)
        .ok_or_else(denied)?
        .clone();
    if let Some(checkout) = &f.checkout
        && checkout != &member.checkout
    {
        if checkout.parse::<Uuid>().is_err() {
            return Err(denied());
        }
        member.checkout = checkout.clone();
    }
    let show = match &mut edit {
        PageEdit::Show(show) => Some(show),
        PageEdit::Paper { show, .. } => Some(show.as_mut()),
        _ => None,
    };
    let mut input = Vec::new();
    if let Some(show) = show {
        show.source_path = None;
        let key = staging_key(&a)?;
        let staged = cx
            .core
            .boards
            .uploads
            .remove(&key)
            .ok_or_else(|| invalid("Upload the page files again."))?;
        let mut files = staged.files;
        for name in &show.files {
            input.push(
                files
                    .remove(name)
                    .ok_or_else(|| invalid("Upload the page files again."))?,
            );
        }
    }
    pages::service::ordered_edit::<call::RemoteBoardApply>(
        cx,
        saved.bind.project_id,
        None,
        move || {
            let f = &a.forward;
            let digest = agreement::digest(
                &serde_json::to_vec(&(
                    f,
                    input
                        .iter()
                        .map(|v| agreement::digest(v))
                        .collect::<Vec<_>>(),
                ))
                .map_err(files::write_err)?,
            );
            let response = locked(&saved.root, |plan| {
                check_binding(saved.bind.project_id, Some(&saved.bind))?;
                let mut plan = plan.writing(writer);
                let path = plan.document(&format!(
                    "board-requests/{}/{}/{}/{}.json",
                    a.origin_target, f.project, f.epoch, f.request
                ))?;
                if let Some(raw) = files::optional(&path)? {
                    let prior: Value = serde_json::from_str(&raw).map_err(files::read_err)?;
                    if prior["digest"] != digest {
                        return Err(conflict());
                    }
                    return prior["result"]
                        .as_str()
                        .map(String::from)
                        .ok_or_else(conflict);
                }
                plan.member_quota = Some(quota::location(&plan, a.origin_target, f.project)?);
                let inferred = if matches!(f.actor, BoardActor::Session { .. })
                    && matches!(edit, PageEdit::Built { .. })
                {
                    serde_json::from_value(
                        f.args
                            .get("_board_inferred")
                            .cloned()
                            .unwrap_or_else(|| json!({})),
                    )
                    .map_err(|_| denied())?
                } else {
                    Default::default()
                };
                plan.remote_edit = Some(RemoteEdit {
                    generation: Some(f.request.to_string()),
                    inferred,
                    validation: a.validation,
                    member,
                    samples: f.samples.clone(),
                    receipt: Some((path.clone(), digest.clone())),
                    outcome: Default::default(),
                });
                let result = plan.edit_pages(edit, input, maker)?;
                if !path.try_exists().map_err(files::read_err)? {
                    let bytes = serde_json::to_vec(&json!({"digest":digest,"result":result}))
                        .map_err(files::write_err)?;
                    plan.new_asset(&path, &bytes)?;
                }
                Ok(result)
            })?;
            Ok(BoardResult {
                result: json!(response),
            })
        },
    );
    Ok(())
}
fn owner(cx: &Cx, a: &BoardApply) -> Result<Saved, Error> {
    let s = cx
        .core
        .boards
        .saved
        .values()
        .find(|s| {
            s.bind.board.project == a.forward.project
                && s.bind.board.owns(s.bind.member_target, s.bind.project_id)
        })
        .ok_or_else(denied)?;
    if cx.who != Caller::Device(s.device)
        || !s.bind.board.owns(s.bind.member_target, s.bind.project_id)
        || s.movement.is_some()
        || !cx
            .core
            .boards
            .links
            .get(&s.bind.project_id)
            .and_then(Weak::upgrade)
            .is_some_and(|l| Rc::ptr_eq(&l, cx.link))
        || !a.forward.authorized(&s.bind.board, a.origin_target, true)
    {
        return Err(denied());
    }
    Ok(s.clone())
}
pub(crate) fn apply(cx: &mut Cx, a: BoardApply) -> Option<Control> {
    let result = (|| -> Result<Option<Control>, Error> {
        let saved = owner(cx, &a)?;
        let name = call::Name::parse(&a.forward.name).ok_or_else(denied)?;
        let id = saved.bind.project_id;
        let mut args = a.forward.args.clone();
        let agent = matches!(a.forward.actor, BoardActor::Session { .. });
        args["project_id"] = json!(id);
        let result = match name {
            call::Name::PagesUpload => {
                stage(cx, &a)?;
                Value::Null
            }
            call::Name::PagesEdit => {
                owner_edit(cx, a, saved)?;
                return Ok(None);
            }
            call::Name::PagesList => {
                let project = super::project(cx, Some(id));
                return Ok(pages::service::list_for(
                    cx,
                    call::PagesList::args(args)?,
                    project,
                    agent,
                    Some(caller_scope(&a)?),
                ));
            }
            call::Name::PagesContent => {
                return Ok(pages::service::content(cx, call::PagesContent::args(args)?));
            }
            call::Name::PagesAnswerRead => {
                return Ok(pages::answers::read_call_for(
                    cx,
                    call::PagesAnswerRead::args(args)?,
                    Some(caller_scope(&a)?),
                ));
            }
            call::Name::PagesAnswer => {
                let edit = call::PagesAnswer::args(args)?;
                let uploaded_svg = match &edit.edit {
                    AnswerEdit::AttachSketch { file, .. } => {
                        let key = staging_key(&a)?;
                        let mut staged = cx
                            .core
                            .boards
                            .uploads
                            .remove(&key)
                            .ok_or_else(|| invalid("Upload the sketch again."))?;
                        Some(
                            staged
                                .files
                                .remove(file)
                                .ok_or_else(|| invalid("Upload the sketch again."))?,
                        )
                    }
                    _ => None,
                };
                let answer = with_lock(&saved.root, |root| {
                    pages::answers::apply_edit(
                        root,
                        &edit.name,
                        &edit.version,
                        edit.edit,
                        uploaded_svg,
                    )
                })?;
                pages::answers::notify(cx.core, id);
                json!(answer)
            }
            call::Name::PagesAnswerSketch => {
                return Ok(pages::answers::sketch_call(
                    cx,
                    call::PagesAnswerSketch::args(args)?,
                ));
            }
            call::Name::PagesAnchorNotes if args["_board_inspect"] == true => {
                cx.link
                    .ordered::<call::RemoteBoardApply>(cx.id, true, move |cancel| {
                        let name = args["name"].as_str().ok_or_else(denied)?;
                        folder_lock_while(&saved.root, None, cancel, |root| {
                            guard(root)?;
                            transaction::recover(root, root)?;
                            let mut index =
                                pages::decode(files::document(root, pages::INDEX)?.as_deref())?;
                            let (key, _) = pages::resolve_saved(root, &mut index, name)?;
                            let page = &index[&key];
                            if args["version"].as_str().is_some_and(|v| v != page.version) {
                                return Err(conflict());
                            }
                            let notes = pages::anchors::notes(root, root, name, &page.version)?;
                            Ok(BoardResult {
                                result: json!({"page":page,"notes":notes}),
                            })
                        })?
                        .ok_or_else(conflict)
                    });
                return Ok(None);
            }
            call::Name::PagesAnchorNotes => {
                let notes = pages::service::prepare_notes(cx, call::PagesAnchorNotes::args(args)?)?;
                cx.link
                    .ordered::<call::RemoteBoardApply>(cx.id, true, move |cancel| {
                        Ok(BoardResult {
                            result: json!(notes(cancel)?),
                        })
                    });
                return Ok(None);
            }
            call::Name::PagesTakeBack => {
                json!(super::take_back(cx, call::PagesTakeBack::args(args)?)?)
            }
            call::Name::PagesRecord => return Ok(record::read(cx, call::PagesRecord::args(args)?)),
            call::Name::PagesCell => {
                let mut cell = call::PagesCell::args(args)?;
                if let CellAction::RunNotebook { view } | CellAction::CloseNotebook { view } =
                    &mut cell.action
                {
                    *view = format!("{}:{view}", caller_scope(&a)?);
                }
                return Ok(pages::run::cell(cx, cell));
            }
            call::Name::SettingsProject => {
                let mut options = call::SettingsProject::args(args)?;
                let old = effects::read(cx.core, |tx| tx.plan_settings(id))?;
                if let Some(set) = &mut options.set {
                    set.preview_address = old.preview_address;
                    set.dev_command = old.dev_command;
                }
                let settings = super::settings(cx, options)?;
                let mut value = json!(settings);
                if settings.agents_md {
                    value["_board_areas"] =
                        json!(locked(&saved.root, |plan| pages::index(&plan.root))?.areas);
                }
                value
            }
            call::Name::PagesGive => {
                let give = call::PagesGive::args(args)?;
                if give.target.is_some() {
                    let page = give.page.ok_or_else(denied)?;
                    let version = give.version.ok_or_else(denied)?;
                    locked(&saved.root, |plan| {
                        let board = plan.current_pages()?;
                        let matches = board
                            .notes
                            .iter()
                            .any(|n| n.id == page && n.version == version)
                            || board.pages.iter().any(|p| {
                                p.version == version
                                    && (pages::key(p) == page
                                        || p.pieces.iter().any(|part| {
                                            format!("{}/{}", pages::key(p), part.name) == page
                                        }))
                            });
                        if matches { Ok(()) } else { Err(conflict()) }
                    })?;
                    Value::Null
                } else {
                    // A legacy give addresses a session on the originating member.
                    // The host sends it there after this live owner has accepted it.
                    Value::Null
                }
            }
            call::Name::SessionPageHook => {
                let hook = call::SessionPageHook::args(a.forward.args.clone())?;
                cx.link
                    .ordered::<call::RemoteBoardApply>(cx.id, false, move |_| {
                        anchors::hook(&saved, &a, hook).map(|result| BoardResult { result })
                    });
                return Ok(None);
            }
            _ => return Err(denied()),
        };
        Ok(Some(call::RemoteBoardApply::reply(
            cx.id,
            Ok(BoardResult { result }),
        )))
    })();
    result.unwrap_or_else(|e| Some(call::RemoteBoardApply::reply(cx.id, Err(e))))
}

fn host_link(core: &crate::serve::Core, id: ProjectId) -> Result<Rc<Link>, Error> {
    core.boards
        .links
        .get(&id)
        .and_then(Weak::upgrade)
        .filter(|l| !l.is_closing())
        .ok_or_else(service_unavailable)
}
async fn exchange(link: &Link, f: &BoardForward) -> Result<Value, Error> {
    let reply = link.call::<call::HostBoardForward>(f);
    let outcome = tokio::time::timeout(FORWARD_LIMIT, reply)
        .await
        .map_err(|_| service_unavailable())?
        .map_err(|_| service_unavailable())?;
    applied(outcome)
}
fn applied(outcome: Outcome) -> Result<Value, Error> {
    match outcome {
        Outcome::Err(e) => Err(e),
        Outcome::Ok(v) => match serde_json::from_value::<BoardReceipt>(v).map_err(|_| denied())? {
            BoardReceipt::Applied { result } => Ok(result),
            BoardReceipt::Queued { .. } => Err(service_unavailable()),
        },
    }
}
#[derive(Serialize, Deserialize)]
pub(crate) struct PendingOp {
    pub(super) forward: BoardForward,
    chunk: Option<Vec<u8>>,
    digest: Option<String>,
}
impl PendingOp {
    pub(super) fn new(forward: BoardForward) -> Self {
        Self {
            forward,
            chunk: None,
            digest: None,
        }
    }
    pub(super) fn size(&self) -> usize {
        json_len(&self.forward) + self.chunk.as_ref().map_or(0, Vec::len)
    }
    fn wire(&self) -> Result<BoardForward, Error> {
        let mut f = self.forward.clone();
        if let Some(bytes) = &self.chunk {
            if Some(agreement::digest(bytes)) != self.digest {
                return Err(conflict());
            }
            f.args["bytes"] = json!(bytes);
        }
        Ok(f)
    }
}
async fn deliver(link: &Link, ops: &[PendingOp]) -> Result<Value, Error> {
    let mut result = Value::Null;
    for op in ops {
        result = exchange(link, &op.wire()?).await?;
    }
    Ok(result)
}
fn queued(id: Uuid) -> Outcome {
    Outcome::Ok(json!(BoardReceipt::Queued { request: id }))
}
type Waiting = (Rc<Link>, CallId, Uuid);
fn replay(cx: &mut Cx, id: ProjectId, waiting: Option<Waiting>) {
    let project = cx.core.boards.saved[&id].bind.board.project;
    let respond = |w: Waiting, outcome| w.0.send(&Control::Reply(Reply { id: w.1, outcome }));
    let Ok(host) = host_link(cx.core, id) else {
        if let Some(w) = waiting {
            let request = w.2;
            respond(w, queued(request));
        }
        return;
    };
    let rebound = waiting.is_none();
    if let Some(w) = waiting {
        cx.core.boards.callers.entry(project).or_default().push(w);
    }
    if let Some(active) = cx.core.boards.replaying.get(&project) {
        // A bind can arrive before the previous link reports its loss.
        // Wake the existing drain, including for a returning owner behind
        // the same host link. Never run two drains for the same project.
        if rebound {
            active.send_replace(host);
        }
        return;
    }
    let (active, mut links) = tokio::sync::watch::channel(host);
    cx.core.boards.replaying.insert(project, active);
    let data = cx.core.terminals.data().to_owned();
    let service = cx.core.me.clone();
    crate::serve::slow::spawn("board.replay", async move {
        let drain = async {
            let queue = outbox::Outbox::open(&data)?;
            while let Some(group) = queue.first(project)? {
                let request = group.last().ok_or_else(conflict)?.forward.request;
                let host = links.borrow_and_update().clone();
                let delivery = deliver(&host, &group);
                tokio::pin!(delivery);
                let mut rebound = false;
                let result = loop {
                    tokio::select! {
                        changed = links.changed() => {
                            changed.map_err(|_| service_unavailable())?;
                            rebound = true;
                            if !Rc::ptr_eq(&links.borrow(), &host) {
                                break Err(service_unavailable());
                            }
                        }
                        result = &mut delivery => break result,
                    }
                };
                let value = match result {
                    Ok(value) => {
                        queue.applied(request)?;
                        value
                    }
                    Err(e) if e == away() || e == service_unavailable() => {
                        if rebound || links.has_changed().unwrap_or(false) {
                            continue;
                        }
                        break;
                    }
                    Err(e) => {
                        queue.stop(request, &e.message)?;
                        return Err(e);
                    }
                };
                if let Some(core) = service.upgrade() {
                    let mut core = core.borrow_mut();
                    if let Some(callers) = core.boards.callers.get_mut(&project)
                        && let Some(i) = callers.iter().position(|w| w.2 == request)
                    {
                        respond(callers.remove(i), Outcome::Ok(value));
                    }
                }
            }
            Ok::<_, Error>(())
        }
        .await;
        if let Some(core) = service.upgrade() {
            let mut core = core.borrow_mut();
            core.boards.replaying.remove(&project);
            for w in core.boards.callers.remove(&project).unwrap_or_default() {
                let request = w.2;
                respond(
                    w,
                    drain.clone().map_or_else(Outcome::Err, |_| queued(request)),
                );
            }
            for waiter in core.boards.settled.remove(&project).unwrap_or_default() {
                let _ = waiter.send(());
            }
        }
    });
}
fn capture_chunk(cx: &Cx, mut f: BoardForward) -> Result<(), Error> {
    let raw = f.args.get_mut("bytes").ok_or_else(conflict)?.take();
    let bytes: Vec<u8> =
        serde_json::from_value(raw).map_err(|_| invalid("The board upload chunk is invalid."))?;
    f.args["bytes"] = json!([]);
    let upload = call::PagesUpload::args(f.args.clone())?;
    let mut chunks = cx.link.board_chunks.borrow_mut();
    let mut offset = 0;
    for chunk in chunks.iter() {
        if chunk.forward.member_project_id != f.member_project_id || chunk.forward.epoch != f.epoch
        {
            return Err(conflict());
        }
        if chunk.forward.args["name"] == upload.name {
            offset += chunk.chunk.as_ref().map_or(0, Vec::len);
        }
    }
    if bytes.len() > CHUNK
        || upload.name.is_empty()
        || upload.name.len() > MAX_LINE
        || u64::from(upload.offset) != offset as u64
    {
        return Err(invalid("The board upload offset or chunk size is invalid."));
    }
    let digest = agreement::digest(&bytes);
    let op = PendingOp {
        forward: f,
        chunk: Some(bytes),
        digest: Some(digest),
    };
    if chunks.iter().map(PendingOp::size).sum::<usize>() + op.size() > outbox::BYTES
        || chunks.len() >= 4096
    {
        return Err(outbox::full());
    }
    chunks.push(op);
    Ok(())
}
/// A watch refresh can briefly own the folder. Allow it to finish within
/// this hook's budget, but wake immediately when a later hook is admitted.
/// Owner requests share an ordered connection and never wait for the lock.
pub(super) fn hook_locked<T: Default>(
    root: &Path,
    wait: Option<std::sync::mpsc::Receiver<()>>,
    f: impl FnOnce(Plan) -> Result<T, Error>,
) -> Result<T, Error> {
    let root = crate::terminal::folder(fs::canonicalize(root).map_err(files::read_err)?);
    let lock = open_folder_lock(&root)?;
    let until = Instant::now() + Duration::from_millis(250);
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) => {
                let Some(wait) = &wait else {
                    return Ok(T::default());
                };
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero()
                    || !matches!(
                        wait.recv_timeout(left.min(Duration::from_millis(2))),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                    )
                {
                    return Ok(T::default());
                }
            }
            Err(fs::TryLockError::Error(e)) => return Err(files::write_err(e)),
        }
    }
    guard(&root)?;
    transaction::recover(&root, &root)?;
    f(Plan {
        root,
        writer: None,
        remote_edit: None,
        member_quota: None,
    })
}

/// Page hooks are ordered per session, including calls from separate hook
/// processes. A shell boundary never waits for a search or a linked owner.
fn page_hook(cx: &mut Cx, args: Value) -> Option<Control> {
    // Include queueing and worker time in the hook process's five seconds.
    let deadline = tokio::time::Instant::now() + crate::roles::WAIT - Duration::from_secs(1);
    let hook = match call::SessionPageHook::args(args) {
        Ok(h) => h,
        Err(e) => return Some(call::SessionPageHook::reply(cx.id, Err(e))),
    };
    let session = match crate::plan_runs::session(cx) {
        Ok(s) => s,
        Err(e) => return Some(call::SessionPageHook::reply(cx.id, Err(e))),
    };
    use crate::plan_runs::{HookQueue, admit};
    let short = matches!(
        hook,
        PageHook::Start | PageHook::PageShellBegin { .. } | PageHook::PageShellEnd { .. }
    );
    if short {
        return Some(call::SessionPageHook::reply(
            cx.id,
            admit(cx.core, &session, &hook).map(|p| p.0),
        ));
    }
    let queue = cx
        .core
        .plan_runs
        .hooks
        .entry(session.id)
        .or_insert_with(|| {
            Rc::new(HookQueue {
                project: session.project_id,
                order: Default::default(),
                boundary: Default::default(),
                waiting: Default::default(),
            })
        })
        .clone();
    // Dropping the previous sender interrupts a contended lock attempt.
    queue.waiting.take();
    let wait = matches!(hook, PageHook::PageBegin | PageHook::PageEnd { .. }).then(|| {
        let (send, wait) = std::sync::mpsc::channel();
        queue.waiting.replace(Some(send));
        wait
    });
    let (weak, caller, id, who) = (cx.core.me.clone(), cx.link.clone(), cx.id, cx.who);
    crate::serve::slow::spawn("board.hook", async move {
        let Some(core) = weak.upgrade() else {
            return;
        };
        let mut fallback = PageHookAnswer::default();
        let task = async {
            let guard = queue.order.lock().await;
            if matches!(hook, PageHook::PageBegin | PageHook::PageEnd { .. }) {
                queue.boundary.set(queue.boundary.get().wrapping_add(1));
            }
            let boundary = queue.boundary.get();
            let current = |core: &crate::serve::Core| {
                tokio::time::Instant::now() < deadline
                    && queue.boundary.get() == boundary
                    && core
                        .plan_runs
                        .hooks
                        .get(&session.id)
                        .is_some_and(|q| Rc::ptr_eq(q, &queue))
            };
            let (mut reply, level, saved) = {
                let mut core = core.borrow_mut();
                if !current(&core) {
                    return Ok(PageHookAnswer::default());
                }
                let (reply, level) = admit(&mut core, &session, &hook)?;
                if level == BoardLevel::Off {
                    return Ok(reply);
                }
                let saved = core.boards.saved.get(&session.project_id).cloned();
                if saved.as_ref().is_some_and(|s| s.movement.is_some()) {
                    return if reply.context.is_some() {
                        Ok(reply)
                    } else {
                        Err(transferring())
                    };
                }
                (reply, level, saved)
            };
            fallback.clone_from(&reply);
            let local = pages::turns::answer(&core, &session, &hook, level, current, wait).await;
            // Deliver startup context even if the checkout failed or the owner is away.
            if reply.context.is_some() {
                return Ok(reply);
            }
            let Some(local) = local? else {
                return Ok(reply);
            };
            reply.context = local.context;
            if matches!(hook, PageHook::PageWrites { .. }) {
                return Ok(reply);
            }
            let Some(saved) =
                saved.filter(|s| !s.bind.board.owns(s.bind.member_target, s.bind.project_id))
            else {
                return Ok(reply);
            };
            let Caller::Session(terminal) = who else {
                return Err(denied());
            };
            let group = caller.board_group.get().unwrap_or_else(Uuid::new_v4);
            caller.board_group.set(Some(group));
            let f = BoardForward {
                approval: None,
                samples: local.samples,
                checkout: Some(local.member.ok_or_else(denied)?.checkout),
                project: saved.bind.board.project,
                epoch: saved.bind.board.epoch,
                request: Uuid::new_v4(),
                member_project_id: session.project_id,
                actor: BoardActor::Session {
                    session: session.id,
                    terminal,
                    agent: session.agent.clone(),
                },
                upload_group: Some(group),
                name: call::Name::SessionPageHook.as_str().into(),
                args: json!(hook),
            };
            if !f.authorized(&saved.bind.board, saved.bind.member_target, true) {
                return Err(denied());
            }
            let host = host_link(&core.borrow(), session.project_id)?;
            // Enqueue on the owner connection in admission order. No later
            // hook waits for its reply or for measurements on the runner.
            let response = host.call::<call::HostBoardForward>(&f);
            drop(guard);
            fallback.clone_from(&reply);
            let outcome = response.await;
            if !current(&core.borrow()) {
                return Ok(reply);
            }
            let mut value = applied(outcome.map_err(|_| service_unavailable())?)?;
            if hook == PageHook::PageBegin {
                let names: Vec<String> =
                    serde_json::from_value(value["anchors"].take()).map_err(|_| denied())?;
                if names.iter().map(String::len).sum::<usize>() <= 128 * 1024 {
                    let before = tokio::task::spawn_blocking(move || {
                        anchors::measurements(&local.checkout, &names)
                    })
                    .await;
                    let mut core = core.borrow_mut();
                    if !current(&core) {
                        return Ok(reply);
                    }
                    core.plan_runs
                        .page_turns
                        .samples(session.id, before.map_err(files::read_err)??);
                }
            }
            if let Some(remote) = value["context"].as_str() {
                reply.context = Some(match reply.context {
                    Some(local) => format!("{local}\n{remote}"),
                    None => remote.to_owned(),
                });
            }
            Ok(reply)
        };
        let result = tokio::time::timeout_at(deadline, task)
            .await
            .unwrap_or(Ok(fallback));
        caller.send(&call::SessionPageHook::reply(id, result));
    });
    None
}

/// Keep each staged upload with its edit. Prepare on a worker, then check
/// the binding again and submit once, in order, to the existing outbox.
fn runner_edit(
    cx: &mut Cx,
    saved: Saved,
    mut forward: BoardForward,
    mut ops: Vec<PendingOp>,
) -> Result<(), Error> {
    let lookup = anchors::checkout(cx, &saved)?;
    let edit = call::PagesEdit::args(forward.args.clone())?.edit;
    let turn = if let BoardActor::Session { session, .. } = forward.actor {
        let current = crate::plan_runs::session(cx)?;
        forward
            .args
            .as_object_mut()
            .ok_or_else(denied)?
            .remove("_board_inferred");
        cx.core
            .plan_runs
            .page_turns
            .active(session, current.turn)
            .cloned()
    } else {
        None
    };
    let project = saved.bind.project_id;
    let request = forward.request;
    let durable = cx.core.boards.runner(project)
        && (matches!(forward.actor, BoardActor::Session { .. }) || forward.approval.is_some())
        && pending_upload_or_edit(&forward.name, &forward.args);
    let (caller, id, who, service) = (cx.link.clone(), cx.id, cx.who, cx.core.me.clone());
    let queues = &mut cx.core.boards.preparing;
    queues.retain(|_, q| q.strong_count() > 0);
    let queue = queues
        .get(&project)
        .and_then(Weak::upgrade)
        .unwrap_or_default();
    queues.insert(project, Rc::downgrade(&queue));
    crate::serve::slow::spawn("board.edit", async move {
        let guard = queue.lock().await;
        let response = async {
            let ops = tokio::task::spawn_blocking(move || {
                let (key, root) = lookup()?;
                forward.checkout = Some(key);
                let show = match &edit {
                    PageEdit::Show(show) => Some(show),
                    PageEdit::Paper { show, .. } => Some(show.as_ref()),
                    _ => None,
                };
                if let Some(show) = show {
                    forward.samples = anchors::measurements(&root, &show.anchors)?;
                }
                if let Some(turn) = turn {
                    match edit {
                        PageEdit::Show(show) if show.anchors.is_empty() => {
                            let mut body = Vec::new();
                            if let Some(first) = show.files.first() {
                                for op in ops
                                    .iter()
                                    .filter(|o| o.forward.args["name"] == first.as_str())
                                {
                                    if let Some(chunk) = &op.chunk {
                                        body.extend_from_slice(chunk);
                                    }
                                }
                            }
                            turn.showed_remote(
                                request,
                                show.title.unwrap_or_default(),
                                String::from_utf8(body).unwrap_or_default(),
                            );
                        }
                        PageEdit::Built { .. } => {
                            let mut inferred = BTreeMap::new();
                            for (generation, names) in turn.remote_candidates() {
                                inferred.insert(generation, anchors::measurements(&root, &names)?);
                            }
                            if !inferred.is_empty() {
                                forward.args["_board_inferred"] = json!(inferred);
                            }
                        }
                        _ => {}
                    }
                }
                ops.push(PendingOp::new(forward));
                Ok::<_, Error>(ops)
            })
            .await
            .map_err(files::read_err)??;
            let host = {
                let core = service.upgrade().ok_or_else(service_unavailable)?;
                let mut core = core.borrow_mut();
                let current = core.boards.saved.get(&project).ok_or_else(conflict)?;
                if current.bind != saved.bind
                    || current.movement.is_some()
                    || current.root != saved.root
                {
                    return Err(conflict());
                }
                if durable {
                    outbox::Outbox::open(core.terminals.data())?.push(&ops)?;
                    replay(
                        &mut Cx {
                            core: &mut core,
                            link: &caller,
                            id,
                            who,
                        },
                        project,
                        Some((caller.clone(), id, request)),
                    );
                    return Ok(None);
                }
                host_link(&core, project)?
            };
            drop(guard);
            deliver(&host, &ops).await.map(Some)
        }
        .await;
        match response {
            Ok(None) => {}
            Ok(Some(value)) => caller.send(&Control::Reply(Reply {
                id,
                outcome: Outcome::Ok(value),
            })),
            Err(e) => caller.send(&call::PagesEdit::reply(id, Err(e))),
        }
    });
    Ok(())
}

/// Invoked after the socket's access check. The original handler remains the path for an unbound folder.
pub(crate) fn route(
    cx: &mut Cx,
    name: call::Name,
    mut args: Value,
    local: crate::calls::Handler,
) -> Option<Control> {
    if name == call::Name::SessionPageHook {
        return page_hook(cx, args);
    }
    let local = |cx: &mut Cx, args: Value| {
        if name == call::Name::PagesEdit
            && matches!(
                args["edit"]["kind"].as_str(),
                Some("show" | "paper" | "built" | "still_true")
            )
        {
            call::PagesEdit::args(args)
                .and_then(|edit| pages::service::source_edit(cx, edit))
                .err()
                .map(|e| call::PagesEdit::reply(cx.id, Err(e)))
        } else {
            local(cx, args)
        }
    };
    if cx.core.boards.saved.is_empty() || BoardRoute::for_name(name).is_none() {
        return local(cx, args);
    }
    let result = (|| -> Result<Option<Control>, Error> {
        let named = serde_json::from_value::<Option<ProjectId>>(args["project_id"].clone())
            .map_err(|_| denied())?;
        if named.is_none() && matches!(cx.who, Caller::Device(_)) && name == call::Name::PagesUpload
        {
            if cx
                .core
                .boards
                .saved
                .values()
                .any(|s| !s.bind.board.owns(s.bind.member_target, s.bind.project_id))
            {
                return Err(invalid(
                    "Choose the project before uploading the page file.",
                ));
            }
            return Ok(local(cx, args));
        }
        let p = super::project(cx, named)?;
        let Some(saved) = cx.core.boards.saved.get(&p.id).cloned() else {
            return Ok(local(cx, args));
        };
        if saved.movement.is_some() {
            return Err(transferring());
        }
        let cross_give =
            name == call::Name::PagesGive && args.get("target").is_some_and(|v| !v.is_null());
        let window_read = (matches!(name, call::Name::PagesList | call::Name::PagesAnchorNotes)
            || name == call::Name::PagesEdit && args["edit"]["kind"] == "still_true")
            && args.get("_board_request").is_some();
        if !cx.core.boards.runner(p.id) && !cross_give && !window_read {
            return Ok(local(cx, args));
        }
        let token = args
            .as_object_mut()
            .and_then(|o| o.remove("_board_request"));
        let approval = args
            .as_object_mut()
            .and_then(|o| o.remove("_board_approval"))
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| denied())?;
        let (actor, request) = match cx.who {
            Caller::Session(terminal) => {
                let session = crate::plan_runs::session(cx)?;
                if session.project_id != p.id {
                    return Err(denied());
                }
                (
                    BoardActor::Session {
                        session: session.id,
                        terminal,
                        agent: session.agent,
                    },
                    Uuid::new_v4(),
                )
            }
            Caller::Device(_) => (
                BoardActor::Device,
                serde_json::from_value(token.ok_or_else(denied)?).map_err(|_| denied())?,
            ),
            _ => return Err(denied()),
        };
        let group = match actor {
            BoardActor::Device => serde_json::from_value(
                args.as_object_mut()
                    .and_then(|o| o.remove("_board_group"))
                    .ok_or_else(denied)?,
            )
            .map_err(|_| denied())?,
            _ => cx.link.board_group.get().unwrap_or_else(Uuid::new_v4),
        };
        cx.link.board_group.set(Some(group));
        if name == call::Name::SettingsProject {
            let options = call::SettingsProject::args(args.clone())?;
            if let Some(mut set) = options.set {
                let old = effects::read(cx.core, |tx| tx.plan_settings(p.id))?;
                if set.level() == old.level()
                    && (set.dev_command != old.dev_command
                        || set.preview_address != old.preview_address)
                {
                    crate::terminal::dev_server::normalize(&mut set)?;
                    effects::write(cx.core, |tx| {
                        tx.put_plan_settings(p.id, &set).map_err(effects::stored)
                    })?;
                    return Ok(Some(call::SettingsProject::reply(cx.id, Ok(set))));
                }
            }
        }
        let f = BoardForward {
            approval,
            samples: vec![],
            checkout: None,
            project: saved.bind.board.project,
            epoch: saved.bind.board.epoch,
            request,
            member_project_id: p.id,
            actor,
            upload_group: Some(group),
            name: name.as_str().into(),
            args,
        };
        if !f.authorized(&saved.bind.board, saved.bind.member_target, true) {
            return Err(denied());
        }
        let session = matches!(f.actor, BoardActor::Session { .. });
        if name == call::Name::PagesUpload && (session || f.approval.is_some()) {
            capture_chunk(cx, f)?;
            return Ok(Some(call::PagesUpload::reply(cx.id, Ok(()))));
        }
        let mut ops = if matches!(name, call::Name::PagesEdit | call::Name::PagesAnswer) {
            cx.link.board_group.set(None);
            let chunks = cx.link.board_chunks.take();
            if chunks.iter().any(|op| {
                let staged = &op.forward;
                staged.project != f.project
                    || staged.epoch != f.epoch
                    || staged.actor != f.actor
                    || staged.member_project_id != f.member_project_id
                    || staged.upload_group != f.upload_group
            }) {
                return Err(conflict());
            }
            chunks
        } else {
            vec![]
        };
        if name == call::Name::PagesEdit {
            runner_edit(cx, saved, f, ops)?;
            return Ok(None);
        }
        ops.push(PendingOp::new(f));
        {
            let host = host_link(cx.core, p.id)?;
            let (caller, id) = (cx.link.clone(), cx.id);
            let service = cx.core.me.clone();
            let local_settings = if name == call::Name::SettingsProject {
                let opts = call::SettingsProject::args(ops.last().unwrap().forward.args.clone())?;
                Some((p.id, opts.set))
            } else {
                None
            };
            crate::serve::slow::spawn("board.forward", async move {
                let response = async {
                    let mut value = deliver(&host, &ops).await?;
                    if name == call::Name::PagesList
                        && !saved
                            .bind
                            .board
                            .owns(saved.bind.member_target, saved.bind.project_id)
                    {
                        let core = service.upgrade().ok_or_else(service_unavailable)?;
                        let mut core = core.borrow_mut();
                        let settings = effects::read(&mut core, |tx| tx.plan_settings(p.id))?;
                        let mut servers = core.terminals.servers(p.id);
                        let weak = core.me.clone();
                        let probes = &mut core.boards.preview_probes;
                        if probes.get(&p.id).map(|p| &p.address)
                            != settings.preview_address.as_ref()
                        {
                            probes.remove(&p.id);
                            if let Some(address) = settings.preview_address {
                                probes.insert(
                                    p.id,
                                    crate::terminal::dev_server::Probe::start(
                                        weak, p.id, address, true,
                                    ),
                                );
                            }
                        }
                        if let Some(probe) = probes.get(&p.id).filter(|p| p.up())
                            && !servers.iter().any(|s| s.address == probe.address)
                        {
                            servers.push(DevServer {
                                address: probe.address.clone(),
                                terminal: None,
                            });
                        }
                        let command = (!session)
                            .then(|| {
                                settings
                                    .dev_command
                                    .as_deref()
                                    .map(crate::terminal::dev_server::shell_command)
                                    .or_else(|| crate::terminal::dev_server::command(&saved.root))
                            })
                            .flatten();
                        value["preview"] = if command.is_some() || !servers.is_empty() {
                            json!(DevPreview { servers, command })
                        } else {
                            Value::Null
                        };
                    }
                    if let Some((id, set)) = local_settings {
                        let core = service.upgrade().ok_or_else(service_unavailable)?;
                        let mut core = core.borrow_mut();
                        let _ = value["_board_areas"].take();
                        let mut merged: ProjectSettings =
                            serde_json::from_value(value).map_err(|_| denied())?;
                        let old = effects::read(&mut core, |tx| tx.plan_settings(id))?;
                        let changing = set.is_some();
                        let local = set.unwrap_or_else(|| old.clone());
                        merged.dev_command = local.dev_command;
                        merged.preview_address = local.preview_address;
                        crate::terminal::dev_server::normalize(&mut merged)?;
                        if changing && old.level() != merged.level() {
                            folder_lock(&saved.root, crate::project_guide::install)?;
                        }
                        effects::write(&mut core, |tx| {
                            tx.put_plan_settings(id, &merged).map_err(effects::stored)
                        })?;
                        if old.level() != merged.level() {
                            on_board_level_changed(&mut core, id);
                        }
                        value = json!(merged);
                    }
                    Ok(value)
                }
                .await;
                caller.send(&Control::Reply(Reply {
                    id,
                    outcome: response.map_or_else(Outcome::Err, Outcome::Ok),
                }));
            });
        }
        Ok(None)
    })();
    result.unwrap_or_else(|e| {
        Some(Control::Reply(Reply {
            id: cx.id,
            outcome: Outcome::Err(e),
        }))
    })
}

pub(crate) fn pending(cx: &mut Cx, args: BoardPending) -> Option<Control> {
    let id = cx.id;
    let project = args.project;
    let settle = args.settle;
    let rows = pending_now(cx, args);
    if rows.is_ok() && settle && cx.core.boards.replaying.contains_key(&project) {
        let (send, done) = tokio::sync::oneshot::channel();
        cx.core
            .boards
            .settled
            .entry(project)
            .or_default()
            .push(send);
        let link = cx.link.clone();
        let data = cx.core.terminals.data().to_owned();
        crate::serve::slow::spawn("board.pending", async move {
            let result = match done.await {
                Ok(()) => outbox::Outbox::open(&data).and_then(|q| q.pending(project, None)),
                Err(_) => Err(service_unavailable()),
            };
            link.send(&call::RemoteBoardPending::reply(id, result));
        });
        return None;
    }
    Some(call::RemoteBoardPending::reply(id, rows))
}
fn pending_now(cx: &mut Cx, args: BoardPending) -> Result<Vec<PendingEdit>, Error> {
    let s = cx
        .core
        .boards
        .saved
        .get(&args.project_id)
        .ok_or_else(denied)?;
    if cx.who != Caller::Device(s.device)
        || s.bind.board.project != args.project
        || s.bind.board.epoch != args.epoch
        || !cx
            .core
            .boards
            .links
            .get(&args.project_id)
            .and_then(Weak::upgrade)
            .is_some_and(|l| Rc::ptr_eq(&l, cx.link))
    {
        return Err(denied());
    }
    let data = cx.core.terminals.data();
    if !data.join("board-outbox.sqlite").exists() {
        return Ok(vec![]);
    }
    let rows = outbox::Outbox::open(data)?.pending(args.project, args.discard)?;
    if args.discard.is_some() && !rows.is_empty() {
        replay(cx, args.project_id, None);
    }
    Ok(rows)
}

pub(crate) fn give(cx: &mut Cx, g: BoardGive) -> Option<Control> {
    let allowed = cx
        .core
        .boards
        .saved
        .get(&g.give.project_id)
        .is_some_and(|s| {
            cx.who == Caller::Device(s.device)
                && s.movement.is_none()
                && s.bind.board.project == g.project
                && s.bind.board.epoch == g.epoch
                && g.give.target.as_deref() == Some(&s.bind.member_target.to_string())
                && cx
                    .core
                    .boards
                    .links
                    .get(&g.give.project_id)
                    .and_then(Weak::upgrade)
                    .is_some_and(|link| Rc::ptr_eq(&link, cx.link))
        });
    if !allowed {
        return Some(call::RemoteBoardGive::reply(cx.id, Err(denied())));
    }
    crate::shim::give_page(cx, g.give)
}

fn persist(data: &Path, next: &BTreeMap<ProjectId, Saved>) -> Result<(), Error> {
    let path = data.join(BINDINGS);
    let mut file = tempfile::NamedTempFile::new_in(data).map_err(files::write_err)?;
    serde_json::to_writer(&mut file, &next).map_err(files::write_err)?;
    file.as_file().sync_all().map_err(files::write_err)?;
    file.persist(&path).map_err(files::write_err)?;
    files::sync_parent(&path)
}

pub(super) fn accept_anchors(page: &mut BoardPage, r: &RemoteEdit, ack: bool) -> usize {
    anchors::accept(page, r, ack)
}

#[test]
fn a_linked_checkout_or_transfer_is_not_a_lost_owner() {
    let area = tempfile::tempdir().unwrap();
    let id = ProjectId::mint();
    let owner = Uuid::nil();
    let runner = Uuid::new_v4();
    let project = Uuid::new_v4();
    let root = area.path().join("checkout");
    let mut saved = Saved {
        bind: ProjectBind {
            discard_waiting: vec![],
            project_id: id,
            owner_project_id: id,
            member_target: owner,
            board: ProjectBoard {
                project,
                owner,
                epoch: 1,
                members: [owner, runner]
                    .into_iter()
                    .map(|target| Member {
                        target,
                        project_id: id,
                        checkout: root.display().to_string(),
                    })
                    .collect(),
            },
        },
        device: DeviceId::mint(),
        root: root.clone(),
        movement: None,
        moving_level: None,
        released: None,
    };
    let check = |saved: &Saved| {
        persist(area.path(), &BTreeMap::from([(id, saved.clone())])).unwrap();
        let result = check_root(area.path(), &root);
        assert_eq!(result.clone().err(), saved.blocked());
        assert_eq!(
            Boards::open(area.path()).unwrap().blocked(id),
            result.is_err()
        );
        result
    };
    assert_eq!(check(&saved), Ok(()));
    saved.bind.member_target = runner;
    assert_eq!(check(&saved).unwrap_err().code, Code::Denied);
    saved.movement = Some(BoardMove {
        project,
        transfer: Uuid::new_v4(),
        from: owner,
        to: runner,
        epoch: 1,
    });
    assert_eq!(check(&saved), Err(transferring()));
    saved.bind.member_target = owner;
    assert_eq!(check(&saved), Err(transferring()));
}
