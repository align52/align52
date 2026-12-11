//! Only a workspace can register a device action. A runner asks back over its authenticated
//! host channel, whose target is supplied by the reader, never by the forwarding envelope.
use super::*;
mod anchors;
mod workers;
use align52_proto::{board::*, call::Name, Code, Error, ProjectId, Reply};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Instant;

#[derive(Clone, Serialize, Deserialize)]
struct Mapping {
    v: u8,
    projects: Vec<ProjectBoard>,
    // Discard the obsolete folder history while decoding old maps.
    #[serde(default, rename = "opened", skip_serializing)]
    legacy_opens: Option<serde::de::IgnoredAny>,
    #[serde(default)]
    separate: Vec<[Member; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    transfers: Vec<Transfer>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Transfer {
    movement: BoardMove,
    step: Phase,
    digest: Option<String>,
}
#[derive(Copy, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Freeze,
    Copy,
    Install,
    Publish,
    Release,
}

impl Mapping {
    fn load(data: &Path) -> Result<Self, String> {
        let f = match std::fs::File::open(data.join("project-environments.json")) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self { v: 1, projects: vec![], legacy_opens: None, separate: vec![], transfers: vec![] })
            }
            Err(_) => return Err("The project environments could not be opened.".into()),
        };
        let mut map: Self = serde_json::from_reader(f).map_err(|_| "The project environments could not be read.")?;
        let mut projects = HashSet::new();
        let mut members = HashSet::new();
        if map.v != 1
            || !map.projects.iter().all(|p| {
                p.valid()
                    && projects.insert(p.project)
                    && p.members.iter().all(|m| members.insert((m.target, m.project_id)))
            })
        {
            return Err("The saved project environments are invalid.".into());
        }
        if map.legacy_opens.take().is_some() {
            map.save(data)?;
        }
        Ok(map)
    }
    fn save(&self, data: &Path) -> Result<(), String> {
        let save = || -> io::Result<()> {
            let mut f = tempfile::NamedTempFile::new_in(data)?;
            serde_json::to_writer(&mut f, self)?;
            f.as_file().sync_all()?;
            f.persist(data.join("project-environments.json"))?;
            #[cfg(unix)]
            std::fs::File::open(data)?.sync_all()?;
            Ok(())
        };
        save().map_err(|_| "The project environments could not be saved.".into())
    }
    fn lookup(&self, target: Uuid, id: ProjectId) -> Option<&ProjectBoard> {
        self.projects.iter().find(|p| p.member(target).is_some_and(|m| m.project_id == id))
    }
}
#[derive(Default)]
struct TransferBudget {
    files: usize,
    bytes: u64,
}
impl TransferBudget {
    fn accept(&mut self, asset: &BoardAsset) -> Result<(), String> {
        self.files += 1;
        self.bytes += u64::from(asset.bytes);
        if self.files > 65_536 || self.bytes > 1024 * 1024 * 1024 {
            return Err("The board transfer exceeds 1 GiB or 65,536 files.".into());
        }
        Ok(())
    }
}
struct Grant {
    origin: Uuid,
    board: Uuid,
    epoch: u32,
    owner: Uuid,
    group: Uuid,
    name: String,
    args: Value,
    expires: Instant,
}
pub(super) struct Hub {
    map: Result<Mapping, String>,
    grants: HashMap<Uuid, Grant>,
    signing: Option<ring::hmac::Key>,
    workers: workers::Forwards,
}
impl Hub {
    pub fn load(data: &Path) -> Self {
        Self { map: Mapping::load(data), grants: HashMap::new(), signing: None, workers: workers::Forwards::default() }
    }
}
// Only queueable, idempotent board writes carry a durable authorization. The owner
// consumes its request ID with the journal entry; the same bytes can recover that receipt.
fn signing_key<'a>(hub: &'a mut Hub, data: &Path) -> Result<&'a ring::hmac::Key, String> {
    if hub.signing.is_none() {
        let path = data.join("board-approval.key");
        if !path.try_exists().map_err(|_| "The board authorization key is unavailable.")? {
            let create = || -> io::Result<()> {
                use std::io::Write;
                let mut file = tempfile::NamedTempFile::new_in(data)?;
                file.write_all(&align52_proto::Secret::mint().0)?;
                file.as_file().sync_all()?;
                match file.persist_noclobber(&path) {
                    Ok(_) => Ok(()),
                    Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
                    Err(e) => Err(e.error),
                }
            };
            create().map_err(|_| "The board authorization key could not be saved.")?;
        }
        let bytes = std::fs::read(path).map_err(|_| "The board authorization key is unavailable.")?;
        if bytes.len() != 32 {
            return Err("The board authorization key is unreadable.".into());
        }
        hub.signing = Some(ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &bytes));
    }
    Ok(hub.signing.as_ref().unwrap())
}
fn approval_bytes(board: &ProjectBoard, origin: Uuid, request: Uuid, group: Uuid, name: &str, args: &Value) -> Vec<u8> {
    let mut args = args.clone();
    args.sort_all_objects();
    serde_json::to_vec(&(board.project, board.epoch, board.owner, origin, request, group, name, args)).unwrap()
}
fn membership_changed(app: &AppHandle) {
    for label in app.webview_windows().keys().filter(|label| crate::workspace::is_window(label)) {
        let _ = app.emit_to(label.as_str(), "project_environments_changed", ());
    }
}
fn denied() -> Error {
    Error::new(Code::Denied, "This connection cannot use that project board.")
}
fn away() -> Error {
    Error::new(Code::Gone, "The board’s machine is away.")
}
fn initial_owner(first: &Member, added: &Member) -> Uuid {
    if added.target.is_nil() {
        Uuid::nil()
    } else {
        first.target
    }
}

fn same_pair(pair: &[Member; 2], a: &Member, b: &Member) -> bool {
    [a, b].iter().all(|m| pair.iter().any(|p| p.target == m.target && p.project_id == m.project_id))
}
fn binding(board: &ProjectBoard, m: &Member) -> ProjectBind {
    ProjectBind {
        project_id: m.project_id,
        owner_project_id: board.member(board.owner).unwrap().project_id,
        member_target: m.target,
        board: board.clone(),
    }
}
impl Manager {
    // The authenticated origin follows the request through the owner, give and anchor calls.
    fn board_call(
        &self,
        origin: Uuid,
        target: Uuid,
        link: &Link,
        name: &str,
        args: Value,
        deadline: Instant,
    ) -> Outcome {
        let Some(_wait) = self.boards.lock().unwrap().workers.reserve_wait(origin, target) else {
            return Outcome::Err(Error::new(Code::Busy, "The board member is busy."));
        };
        call_until(link, name, args, deadline)
    }
    fn board_link(&self, target: Uuid) -> Result<Arc<Link>, Error> {
        if target.is_nil() {
            return self.local_board.get().and_then(std::sync::Weak::upgrade).ok_or_else(away);
        }
        self.inner
            .lock()
            .unwrap()
            .active
            .get(&target)
            .filter(|a| a.online)
            .and_then(|a| a.link.clone())
            .ok_or_else(away)
    }
    pub(super) fn board_pending(&self, args: &Value) -> Result<Value, String> {
        let target = arg(args, "target")?;
        let project_id = serde_json::from_value(args["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        let project = self
            .boards
            .lock()
            .unwrap()
            .map
            .as_ref()
            .map_err(Clone::clone)?
            .lookup(target, project_id)
            .cloned()
            .ok_or("Choose a linked project.")?;
        let discard = serde_json::from_value(args["discard"].clone()).map_err(|_| "Choose a pending board edit.")?;
        let link = self.board_link(target).map_err(|e| e.message)?;
        rpc(
            &link,
            "remote.board_pending",
            json!(BoardPending { settle: false, project_id, project: project.project, epoch: project.epoch, discard }),
        )
    }
    pub(super) fn board_sessions(&self, args: &Value) -> Result<Value, String> {
        let origin = arg(args, "target")?;
        let project = serde_json::from_value(args["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        let hub = self.boards.lock().unwrap();
        let Some(board) = hub.map.as_ref().map_err(Clone::clone)?.lookup(origin, project) else { return Ok(json!([])) };
        let mut sessions = Vec::new();
        for m in board.members.iter().filter(|m| m.target != origin) {
            if let Ok(link) = self.board_link(m.target) {
                for (_, row) in link.board_sessions.lock().unwrap().iter().filter(|(id, _)| *id == m.project_id) {
                    let mut row = row.clone();
                    row["target"] = json!(m.target);
                    sessions.push(row);
                }
            }
        }
        Ok(json!(sessions))
    }
    pub(super) fn project_boards(&self) -> Result<Value, String> {
        Ok(json!(self.boards.lock().unwrap().map.as_ref().map_err(Clone::clone)?))
    }
    pub(super) fn project_membership(&self) -> Result<Value, String> {
        let hub = self.boards.lock().unwrap();
        let map = hub.map.as_ref().map_err(Clone::clone)?;
        let projects: Vec<_> = map
            .projects
            .iter()
            .map(|board| {
                let mut row = json!(board);
                row["owner_project_id"] = json!(board.member(board.owner).unwrap().project_id);
                row
            })
            .collect();
        Ok(json!({"v":1, "projects":projects, "separate":map.separate}))
    }
    pub(super) fn decide_membership(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let [a, b]: [Member; 2] =
            serde_json::from_value(args["members"].clone()).map_err(|_| "Choose two project folders.")?;
        if a.target == b.target {
            return Err("Choose a project folder on another environment.".into());
        }
        if args["link"].as_bool().ok_or("Choose whether to link these folders.")? {
            self.attach_member(app, &json!({"first":a,"member":b}))?;
        } else {
            let _edit = self.board_edit.lock().unwrap();
            let mut map = self.boards.lock().unwrap().map.clone()?;
            for m in [&a, &b] {
                let link = self.board_link(m.target).map_err(|e| e.message)?;
                if link.board_folders.lock().unwrap().get(&m.project_id) != Some(&m.checkout) {
                    return Err("Open the project in its environment first.".into());
                }
            }
            map.separate.retain(|pair| !same_pair(pair, &a, &b));
            map.separate.push([a, b]);
            self.save_map(&map)?;
            membership_changed(app);
        }
        self.project_membership()
    }
    pub(super) fn attach_member(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let _edit = self.board_edit.lock().unwrap();
        let resolve = |field: &str| -> Result<Member, String> {
            let v = &args[field];
            let target = arg(v, "target")?;
            let project_id: ProjectId =
                serde_json::from_value(v["project_id"].clone()).map_err(|_| "Choose an open project.")?;
            let link = self.board_link(target).map_err(|e| e.message)?;
            let checkout = link
                .board_folders
                .lock()
                .unwrap()
                .get(&project_id)
                .cloned()
                .ok_or("Open the project in its environment first.")?;
            Ok(Member { target, project_id, checkout })
        };
        let first = resolve("first")?;
        let next = resolve("member")?;
        let mut map = self.boards.lock().unwrap().map.clone()?;
        map.separate.retain(|p| !same_pair(p, &first, &next));
        let owner = initial_owner(&first, &next);
        let mut board = map.lookup(first.target, first.project_id).cloned().unwrap_or_else(|| ProjectBoard {
            project: Uuid::new_v4(),
            epoch: 1,
            owner,
            members: vec![first.clone()],
        });
        if map.transfers.iter().any(|t| t.movement.project == board.project) {
            return Err("Finish the board transfer before linking an environment.".into());
        }
        if map.lookup(next.target, next.project_id).is_some_and(|p| p.project != board.project) {
            return Err("This environment already belongs to another project.".into());
        }
        if !board.members.contains(&next) {
            board.members.push(next);
        }
        if !board.valid() {
            return Err("Choose a different environment for this project.".into());
        }
        map.projects.retain(|p| p.project != board.project);
        map.projects.push(board.clone());
        // Record intent first so reconnection can finish an interrupted binding.
        map.save(&self.data)?;
        self.boards.lock().unwrap().map = Ok(map);
        for m in board.members.iter().filter(|m| m.target != board.owner).chain(board.member(board.owner)) {
            let link = self.board_link(m.target).map_err(|e| e.message)?;
            rpc(&link, "remote.project_bind", json!(binding(&board, m)))?;
        }
        membership_changed(app);
        Ok(json!(board))
    }
    pub(crate) fn restore_boards(self: &Arc<Self>, app: &AppHandle, target: Uuid) {
        let map = match &self.boards.lock().unwrap().map {
            Ok(m) => m.clone(),
            Err(_) => return,
        };
        for transfer in &map.transfers {
            if map.projects.iter().any(|p| p.project == transfer.movement.project && p.member(target).is_some()) {
                let (me, app, id) = (self.clone(), app.clone(), transfer.movement.project);
                std::thread::spawn(move || {
                    let _edit = me.board_edit.lock().unwrap();
                    let _ = me.move_board(&app, id, None);
                });
            }
        }
        let boards = map.projects;
        for board in boards.iter().filter(|b| b.member(target).is_some()) {
            if map.transfers.iter().any(|t| t.movement.project == board.project) {
                continue;
            }
            // A returning owner also wakes each runner's pending outbox.
            if let (Some(owner), Ok(link)) = (board.member(board.owner), self.board_link(board.owner)) {
                let me = app.state::<Host>().targets.clone();
                let board = board.clone();
                link.call("remote.project_bind", json!(binding(&board, owner)), move |result| {
                    if !matches!(result, Outcome::Ok(_)) {
                        return;
                    }
                    for m in board.members.iter().filter(|m| m.target != board.owner) {
                        if let Ok(link) = me.board_link(m.target) {
                            link.call("remote.project_bind", json!(binding(&board, m)), |_| {});
                        }
                    }
                });
            } else if let (Some(m), Ok(link)) = (board.member(target), self.board_link(target)) {
                link.call("remote.project_bind", json!(binding(board, m)), |_| {});
            }
        }
    }
    pub(crate) fn board_frame(
        &self,
        origin: Uuid,
        subscription: Uuid,
        group: &Mutex<Uuid>,
        bytes: &[u8],
        refused: &mut Vec<Value>,
    ) -> Result<Option<Vec<u8>>, String> {
        let mut at = 0;
        let mut result = Vec::new();
        let mut changed = false;
        while at < bytes.len() {
            let header = bytes.get(at..at + 4).ok_or("The window sent an incomplete frame.")?;
            let end = at + 4 + u32::from_le_bytes(header.try_into().unwrap()) as usize;
            let raw = bytes.get(at..end).ok_or("The window sent an incomplete frame.")?;
            if let Some(marked) = self.mark_frame(origin, subscription, group, raw, refused)? {
                if !changed {
                    result.extend_from_slice(&bytes[..at]);
                    changed = true;
                }
                result.extend(marked);
            } else if changed {
                result.extend_from_slice(raw);
            }
            at = end;
        }
        Ok(changed.then_some(result))
    }
    fn mark_frame(
        &self,
        origin: Uuid,
        subscription: Uuid,
        group: &Mutex<Uuid>,
        bytes: &[u8],
        refused: &mut Vec<Value>,
    ) -> Result<Option<Vec<u8>>, String> {
        if bytes.get(4) != Some(&0) {
            return Ok(None);
        }
        let mut decoder = Decoder::new();
        decoder.push(bytes);
        let Some(Frame::Control(Control::Call(mut c))) =
            decoder.next_frame().map_err(|_| "The window sent an invalid frame.")?
        else {
            return Ok(None);
        };
        let prepared = match self.launch_frame(origin, &mut c) {
            Ok(prepared) => prepared,
            Err(message) => {
                refused.push(json!({"t":"reply","id":c.id,"err":{"code":"failed","message":message}}));
                return Ok(Some(Vec::new()));
            }
        };
        if prepared {
            let mut out = vec![];
            align52_proto::encode_control(&Control::Call(c), &mut out)
                .map_err(|_| "The start command is too large.")?;
            return Ok(Some(out));
        }
        let Some(name) = Name::parse(&c.name).filter(|n| BoardRoute::for_name(*n).is_some()) else { return Ok(None) };
        let Ok(id) = serde_json::from_value(c.args["project_id"].clone()) else { return Ok(None) };
        let mut hub = self.boards.lock().unwrap();
        let map = hub.map.as_ref().map_err(Clone::clone)?;
        if map.projects.is_empty() {
            return Ok(None);
        }
        let Some(board) = map.lookup(origin, id).cloned() else { return Ok(None) };
        if origin == board.owner
            && !matches!(name, Name::PagesList | Name::PagesAnchorNotes)
            && !(name == Name::PagesEdit && c.args["edit"]["kind"] == "still_true")
            && !(name == Name::PagesGive && c.args["target"].is_string())
        {
            return Ok(None);
        }
        let request = Uuid::new_v4();
        let now = Instant::now();
        let mut next = group.lock().unwrap();
        let group = if matches!(name, Name::PagesList | Name::PagesCell) { subscription } else { *next };
        if name == Name::PagesEdit {
            *next = Uuid::new_v4();
        }
        let g = Grant {
            group,
            origin,
            board: board.project,
            epoch: board.epoch,
            owner: board.owner,
            name: c.name.clone(),
            args: c.args.clone(),
            expires: now + Duration::from_secs(30),
        };
        if pending_upload_or_edit(&c.name, &c.args) {
            let bytes = approval_bytes(&board, origin, request, group, &c.name, &c.args);
            c.args["_board_approval"] = json!(ring::hmac::sign(signing_key(&mut hub, &self.data)?, &bytes).as_ref());
        } else {
            hub.grants.retain(|_, g| g.expires > now);
            if hub.grants.len() >= 1024 {
                return Err("Too many board actions are pending.".into());
            }
            hub.grants.insert(request, g);
        }
        c.args["_board_group"] = json!(group);
        c.args["_board_request"] = json!(request);
        let mut out = vec![];
        align52_proto::encode_control(&Control::Call(c), &mut out).map_err(|_| "The board request is too large.")?;
        Ok(Some(out))
    }
    fn resolve_forward(&self, f: &BoardForward, origin: Uuid) -> Result<ProjectBoard, Error> {
        if f.args.as_object().is_some_and(|o| o.keys().any(|k| k.starts_with("_board_"))) {
            return Err(denied());
        }
        let mut hub = self.boards.lock().unwrap();
        let board =
            hub.map.as_ref().map_err(|_| denied())?.lookup(origin, f.member_project_id).cloned().ok_or_else(denied)?;
        let durable = if let (Some(tag), Some(group)) = (&f.approval, f.upload_group) {
            pending_upload_or_edit(&f.name, &f.args)
                && matches!(f.actor, BoardActor::Device)
                && ring::hmac::verify(
                    signing_key(&mut hub, &self.data).map_err(|_| denied())?,
                    &approval_bytes(&board, origin, f.request, group, &f.name, &f.args),
                    tag,
                )
                .is_ok()
        } else {
            false
        };
        let window = durable
            || matches!(f.actor, BoardActor::Device)
                && hub.grants.remove(&f.request).is_some_and(|g| {
                    g.expires > Instant::now()
                        && g.origin == origin
                        && g.board == board.project
                        && g.epoch == board.epoch
                        && g.owner == board.owner
                        && g.name == f.name
                        && g.args == f.args
                        && f.upload_group == Some(g.group)
                });
        if !f.authorized(&board, origin, window) {
            return Err(denied());
        }
        Ok(board)
    }
    pub(crate) fn listen_board(self: &Arc<Self>, origin: Uuid, link: &Arc<Link>) {
        if origin.is_nil() {
            let _ = self.local_board.set(Arc::downgrade(link));
        }
        let (me, source) = (Arc::downgrade(self), Arc::downgrade(link));
        link.on_board(move |request, generation| {
            let (Some(me), Some(source)) = (me.upgrade(), source.upgrade()) else { return };
            let id = request.id;
            let source_for_job = source.clone();
            let manager = me.clone();
            let queued = me.boards.lock().unwrap().workers.submit(origin, move || {
                let active = source_for_job.same_generation(generation)
                    && manager.board_link(origin).is_ok_and(|link| Arc::ptr_eq(&source_for_job, &link));
                let outcome = if active { manager.forward(origin, request.args) } else { Outcome::Err(denied()) };
                source_for_job.board_reply(generation, Reply { id, outcome });
            });
            if !queued {
                let error = Error::new(Code::Busy, "The environment has too many board requests in progress.");
                source.board_reply(generation, Reply { id, outcome: Outcome::Err(error) });
            }
        });
    }

    fn forward(&self, origin: Uuid, args: Value) -> Outcome {
        let forward = || -> Result<_, Error> {
            let f: BoardForward = serde_json::from_value(args).map_err(|_| denied())?;
            let board = self.resolve_forward(&f, origin)?;
            let dest = self.board_link(board.owner)?;
            let give = if f.name == "pages.give" {
                let target = serde_json::from_value::<Option<Uuid>>(f.args["target"].clone())
                    .map_err(|_| denied())?
                    .unwrap_or(origin);
                let member = board.member(target).ok_or_else(denied)?;
                let mut args = f.args.clone();
                args["project_id"] = json!(member.project_id);
                args["target"] = json!(target);
                Some((
                    target,
                    self.board_link(target)?,
                    json!({"project":board.project,"epoch":board.epoch,"give":args}),
                ))
            } else {
                None
            };
            Ok((dest, BoardApply { origin_target: origin, validation: None, forward: f }, give, board))
        };
        let (dest, mut apply, give, board) = match forward() {
            Ok(v) => v,
            Err(e) => return Outcome::Err(e),
        };
        let reading = apply.forward.name.clone();
        if reading == "pages.anchor_notes" {
            apply.forward.args["_board_inspect"] = json!(true);
        }
        if reading == "pages.edit" && apply.forward.args["edit"]["kind"] == "still_true" {
            apply.validation = anchors::validation(self, &dest, &board, &apply);
        }
        let mut outcome = self.board_call(
            origin,
            board.owner,
            &dest,
            "remote.board_apply",
            json!(apply),
            Instant::now() + Duration::from_secs(15),
        );
        if matches!(outcome, Outcome::Ok(_)) {
            if let Some((target, dest, args)) = give {
                outcome = self.board_call(
                    origin,
                    target,
                    &dest,
                    "remote.board_give",
                    args,
                    Instant::now() + Duration::from_secs(15),
                );
            } else if matches!(reading.as_str(), "pages.list" | "pages.anchor_notes") {
                outcome = anchors::assess(self, origin, &board, &reading, outcome);
            }
        }
        match outcome {
            Outcome::Ok(result) => Outcome::Ok(json!(BoardReceipt::Applied { result })),
            Outcome::Err(e)
                if e.code == Code::Gone
                    && matches!(
                        e.message.as_str(),
                        "The environment disconnected."
                            | "no core connection"
                            | "the core went away"
                            | "The environment could not complete the request."
                    ) =>
            {
                Outcome::Err(away())
            }
            other => other,
        }
    }
}

impl Manager {
    pub(super) fn transfer_board(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let _edit = self.board_edit.lock().unwrap();
        self.move_board(app, arg(args, "project")?, Some(arg(args, "owner")?))
    }
    fn save_map(&self, map: &Mapping) -> Result<(), String> {
        map.save(&self.data)?;
        self.boards.lock().unwrap().map = Ok(map.clone());
        Ok(())
    }
    fn move_board(&self, app: &AppHandle, id: Uuid, to: Option<Uuid>) -> Result<Value, String> {
        let map = self.boards.lock().unwrap().map.clone()?;
        let index = map.projects.iter().position(|p| p.project == id).ok_or("Choose a linked project.")?;
        let mut links = BTreeMap::new();
        for m in &map.projects[index].members {
            links.insert(
                m.target,
                self.board_link(m.target)
                    .map_err(|_| "Connect the project’s environments to settle their pending edits.")?,
            );
        }
        let board = self.drive_transfer(map, index, to, |target, name, args| rpc(&links[&target], name, args))?;
        membership_changed(app);
        Ok(board)
    }
    fn drive_transfer(
        &self,
        mut map: Mapping,
        index: usize,
        to: Option<Uuid>,
        request: impl Fn(Uuid, &str, Value) -> Result<Value, String>,
    ) -> Result<Value, String> {
        use sha2::{Digest, Sha256};
        let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let board = map.projects[index].clone();
        let id = board.project;
        let pos = match map.transfers.iter().position(|t| t.movement.project == id) {
            Some(i) => i,
            None => {
                let Some(to) = to else { return Ok(json!(board)) };
                if to == board.owner {
                    return Ok(json!(board));
                }
                if board.member(to).is_none() || board.epoch == u32::MAX {
                    return Err("Choose a member environment as the board owner.".into());
                }
                map.transfers.push(Transfer {
                    movement: BoardMove {
                        project: id,
                        transfer: Uuid::new_v4(),
                        epoch: board.epoch,
                        from: board.owner,
                        to,
                    },
                    step: Phase::Freeze,
                    digest: None,
                });
                self.save_map(&map)?;
                map.transfers.len() - 1
            }
        };
        let m = map.transfers[pos].movement.clone();
        if to.is_some_and(|id| id != m.to) {
            return Err("Finish the current board transfer first.".into());
        }
        // Reattach the same device identity after either end restarts.
        for member in &board.members {
            request(member.target, "remote.project_bind", json!(binding(&board, member)))?;
        }
        let call = |target: Uuid, step| {
            request(target, "remote.board_transfer", json!(BoardTransfer { movement: m.clone(), step }))
        };
        loop {
            let next = match map.transfers[pos].step {
                Phase::Freeze => {
                    for member in board.members.iter().filter(|x| x.target != m.from) {
                        let pending = request(
                            member.target,
                            "remote.board_pending",
                            json!(BoardPending {
                                settle: true,
                                project: board.project,
                                project_id: member.project_id,
                                epoch: board.epoch,
                                discard: None
                            }),
                        )?;
                        if !pending.as_array().is_some_and(Vec::is_empty) {
                            return Err(
                                "Resolve the pending board edits in Project settings before transferring the board."
                                    .into(),
                            );
                        }
                    }
                    for member in board.members.iter().filter(|x| x.target != m.from).chain(board.member(m.from)) {
                        call(member.target, MoveStep::Freeze)?;
                    }
                    Phase::Copy
                }
                Phase::Copy => {
                    let level = serde_json::from_value(call(m.from, MoveStep::Level)?)
                        .map_err(|_| "The board owner returned an invalid setting.")?;
                    call(m.to, MoveStep::SetLevel { level })?;
                    // Match the owner's canonical JSON array without retaining every remote path.
                    let mut manifest = Sha256::new();
                    manifest.update(b"[");
                    let mut after = None;
                    let mut budget = TransferBudget::default();
                    loop {
                        let rows: Vec<BoardAsset> =
                            serde_json::from_value(call(m.from, MoveStep::Manifest { after: after.clone() })?)
                                .map_err(|_| "The owner returned an invalid board manifest.")?;
                        if rows.is_empty() {
                            break;
                        }
                        if rows.len() > 128 {
                            return Err("The owner returned too many board assets in one reply.".into());
                        }
                        for file in rows {
                            budget.accept(&file)?;
                            if after.as_ref().is_some_and(|a| *a >= file.path) {
                                return Err("The board manifest is out of order.".into());
                            }
                            if after.is_some() {
                                manifest.update(b",");
                            }
                            manifest.update(serde_json::to_vec(&file).unwrap());
                            after = Some(file.path.clone());
                            let mut offset = 0;
                            let mut hash = Sha256::new();
                            loop {
                                let at = align52_proto::Offset::new(offset).ok_or("The board asset is too large.")?;
                                let bytes: Vec<u8> = serde_json::from_value(call(
                                    m.from,
                                    MoveStep::Read { file: file.clone(), offset: at },
                                )?)
                                .map_err(|_| "The board asset could not be read.")?;
                                let n = bytes.len() as u64;
                                if n > 48 * 1024
                                    || offset + n > u64::from(file.bytes)
                                    || (n == 0 && offset < u64::from(file.bytes))
                                {
                                    return Err("The board asset changed during the transfer.".into());
                                }
                                hash.update(&bytes);
                                call(m.to, MoveStep::Write { file: file.clone(), offset: at, bytes })?;
                                offset += n;
                                if offset == u64::from(file.bytes) {
                                    break;
                                }
                            }
                            if hex(&hash.finalize()) != file.digest {
                                return Err("The copied board asset has a different checksum.".into());
                            }
                        }
                    }
                    manifest.update(b"]");
                    let digest = hex(&manifest.finalize());
                    call(m.to, MoveStep::Verify { digest: digest.clone() })?;
                    map.transfers[pos].digest = Some(digest);
                    Phase::Install
                }
                Phase::Install => {
                    call(
                        m.to,
                        MoveStep::Install {
                            digest: map.transfers[pos].digest.clone().ok_or("The transfer checksum is missing.")?,
                        },
                    )?;
                    map.projects[index].owner = m.to;
                    map.projects[index].epoch = m.epoch + 1;
                    Phase::Publish
                }
                Phase::Publish => {
                    for member in &board.members {
                        call(member.target, MoveStep::Publish)?;
                    }
                    Phase::Release
                }
                Phase::Release => {
                    for member in board.members.iter().filter(|x| x.target != m.to).chain(board.member(m.to)) {
                        call(member.target, MoveStep::Release)?;
                    }
                    map.transfers.remove(pos);
                    self.save_map(&map)?;
                    return Ok(json!(map.projects[index]));
                }
            };
            map.transfers[pos].step = next;
            self.save_map(&map)?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::{CallId, Request};
    #[cfg(unix)]
    #[test]
    fn held_member_calls_leave_room_for_other_edits_at_the_owner() {
        use std::{os::unix::net::UnixStream, thread};
        let folder = tempfile::tempdir().unwrap();
        let manager = Manager::new(folder.path().into());
        let owner = Uuid::new_v4();
        let (writer, mut peer) = UnixStream::pair().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let link = Link::connected(Connection::Local(writer));
        let request = |origin, name, args| {
            manager.board_call(origin, owner, &link, name, args, Instant::now() + Duration::from_secs(10))
        };
        let mut receive = || {
            let mut decoder = Decoder::new();
            decoder.push(&core::read_frame(&mut peer).unwrap());
            let Some(Frame::Control(Control::Call(req))) = decoder.next_frame().unwrap() else { panic!() };
            req
        };
        let reply = |req: Request| {
            let mut bytes = vec![];
            align52_proto::encode_control(
                &Control::Reply(Reply { id: req.id, outcome: Outcome::Ok(json!("ok")) }),
                &mut bytes,
            )
            .unwrap();
            let _ = link.read(&mut bytes.as_slice(), &mut Decoder::new(), &|_| {}, &|_| {}, &|_| {});
        };
        let member = Uuid::new_v4();
        let edit = json!({"name":"pages.edit","args":{"edit":{"kind":"note","text":"Decision"}}});
        thread::scope(|scope| {
            let read = scope.spawn(|| request(member, "remote.board_apply", json!({"name":"pages.list"})));
            let held_read = receive();
            // The same origin cannot occupy a second place even through an anchor call.
            let (detached, _) = UnixStream::pair().unwrap();
            let detached = Link::connected(Connection::Local(detached));
            detached.disconnected();
            assert!(matches!(manager.board_call(member, owner, &detached, "remote.board_anchor",
                json!({}), Instant::now() + Duration::from_secs(1)), Outcome::Err(e) if e.code == Code::Busy));

            let other = scope.spawn(|| request(Uuid::new_v4(), "remote.board_apply", edit.clone()));
            let held_edit = receive();
            let local = scope.spawn(|| request(Uuid::nil(), "remote.board_apply", edit.clone()));
            let local_edit = receive();
            assert_eq!(local_edit.args, edit);
            assert_eq!(held_edit.args, edit);
            reply(local_edit);
            reply(held_edit);
            for job in [local, other] {
                assert!(matches!(job.join().unwrap(), Outcome::Ok(_)));
            }
            reply(held_read);
            assert!(matches!(read.join().unwrap(), Outcome::Ok(_)));
        });
    }
    #[test]
    fn linking_keeps_the_local_or_original_board() {
        let member = |target, project_id| Member { target, project_id, checkout: "/project".into() };
        let local = member(Uuid::nil(), ProjectId::mint());
        let first = member(Uuid::new_v4(), ProjectId::mint());
        let other = member(
            Uuid::new_v4(),
            ProjectId::try_from(Uuid::parse_str("00000000-0000-7000-8000-000000000001").unwrap()).unwrap(),
        );
        assert_eq!(initial_owner(&first, &local), Uuid::nil());
        assert_eq!(initial_owner(&local, &other), Uuid::nil());
        assert_eq!(initial_owner(&first, &other), first.target);
        assert_eq!(initial_owner(&other, &first), other.target);

        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("project-environments.json");
        std::fs::write(
            &file,
            json!({"v":1, "projects":[], "opened":[[other.target,"/project"],[first.target,"/project"]]}).to_string(),
        )
        .unwrap();
        Mapping::load(temp.path()).unwrap();
        let saved: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert!(saved.get("opened").is_none());
    }
    #[test]
    fn transfer_budget_checks_each_remote_manifest_entry_before_reading() {
        let file = BoardAsset {
            path: "pages/file".into(),
            digest: "0".repeat(64),
            bytes: align52_proto::Offset::new(1).unwrap(),
        };
        let mut bytes = TransferBudget { files: 0, bytes: 1024 * 1024 * 1024 - 1 };
        assert!(bytes.accept(&file).is_ok());
        assert!(bytes.accept(&file).is_err());
        let mut count = TransferBudget { files: 65536, bytes: 0 };
        assert!(count.accept(&file).is_err());
    }
    fn frame(name: &str, args: Value) -> Vec<u8> {
        let mut bytes = vec![];
        align52_proto::encode_control(&Control::Call(Request { id: CallId(1), name: name.into(), args }), &mut bytes)
            .unwrap();
        bytes
    }
    #[cfg(unix)]
    #[test]
    #[ignore = "run with scripts/remote-bench/board.py --host-tests"]
    fn forward_on_bench_cores() {
        use std::{io::Read, os::unix::net::UnixStream};
        let data = PathBuf::from(std::env::var_os("A52RT_BOARD_DATA").unwrap());
        let manager = Arc::new(Manager::new(data.clone()));
        let board = Mapping::load(&data).unwrap().projects.remove(0);
        let mut links = vec![];
        for (index, member) in board.members.iter().enumerate() {
            let mut socket = UnixStream::connect(data.join(index.to_string())).unwrap();
            let link = Link::connected(Connection::Local(socket.try_clone().unwrap()));
            manager.listen_board(member.target, &link);
            if !member.target.is_nil() {
                let mut active = Active::new(Uuid::new_v4(), 1, "workspace", mpsc::sync_channel(1).0);
                active.online = true;
                active.link = Some(link.clone());
                manager.inner.lock().unwrap().active.insert(member.target, active);
            }
            let reader = link.clone();
            std::thread::spawn(move || {
                let _ = reader.read(&mut socket, &mut Decoder::new(), &|_| {}, &|_| {}, &|_| {});
                reader.disconnected();
            });
            links.push(link);
        }
        for (link, member) in links.iter().zip(&board.members) {
            rpc(link, "sub", json!({"collections":["projects","sessions"]})).unwrap();
            assert!(link.board_folders.lock().unwrap().contains_key(&member.project_id));
            rpc(link, "remote.project_bind", json!(binding(&board, member))).unwrap();
        }
        let mut control = UnixStream::connect(data.join("control")).unwrap();
        control.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        control.write_all(b"R").unwrap();
        let mut command = [0];
        while control.read_exact(&mut command).is_ok() {
            if command == *b"D" {
                return;
            }
            let to = board.members[usize::from(command[0])].target;
            let map = Mapping::load(&data).unwrap();
            let moved = manager
                .drive_transfer(map, 0, Some(to), |target, name, args| {
                    let position = board.members.iter().position(|m| m.target == target).unwrap();
                    rpc(&links[position], name, args)
                })
                .unwrap();
            assert_eq!(moved["owner"], json!(to));
            let changed = Mapping::load(&data).unwrap().projects.remove(0);
            for (link, member) in links.iter().zip(&changed.members) {
                rpc(link, "remote.project_bind", json!(binding(&changed, member))).unwrap();
            }
            control.write_all(b"T").unwrap();
        }
        panic!("The board bench closed before completing its checks.");
    }
    // The test transport carries typed calls to the cores in board.py. Each injected
    // lost reply forces a fresh host manager to load its persisted transfer checkpoint.
    #[test]
    #[ignore = "run with scripts/remote-bench/board.py --host-tests"]
    fn recover_transfer_on_bench_cores() {
        use std::{
            cell::RefCell,
            io::{BufRead, BufReader},
            net::{Ipv4Addr, TcpStream},
        };
        let data = PathBuf::from(std::env::var_os("A52RT_BOARD_DATA").unwrap());
        let port = std::env::var("A52RT_BOARD_PORT").unwrap().parse().unwrap();
        let socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        let socket = RefCell::new(BufReader::new(socket));
        for _ in 0..64 {
            let manager = Manager::new(data.clone());
            let map = Mapping::load(&data).unwrap();
            let result = manager.drive_transfer(map, 0, Some(Uuid::nil()), |target, name, args| {
                let mut io = socket.borrow_mut();
                let stream = io.get_mut();
                serde_json::to_writer(&mut *stream, &json!({"target":target,"name":name,"args":args})).unwrap();
                stream.write_all(b"\n").unwrap();
                let mut line = String::new();
                io.read_line(&mut line).unwrap();
                let reply: Value = serde_json::from_str(&line).unwrap();
                if let Some(e) = reply["error"].as_str() {
                    return Err(e.into());
                }
                Ok(reply["result"].clone())
            });
            match result {
                Err(e) if e == "lost fixture reply" => continue,
                Ok(board) => {
                    assert_eq!(board["owner"], json!(Uuid::nil()));
                    return;
                }
                Err(e) => panic!("Transfer failed: {e}"),
            }
        }
        panic!("Transfer did not finish in the bounded number of restarts.");
    }
    #[test]
    fn an_older_environment_gets_no_start_frame_and_other_calls_in_the_batch_survive() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path();
        let mut saved = super::super::store::Store::load(data).unwrap();
        let target = saved.add(data, "Development".into(), vec![Hop::Ssh { host: "dev".into() }]).unwrap();
        saved.set_command(data, target, "claude", "claude --verbose").unwrap();
        let manager = Manager::new(data.into());
        let status = frame("core.status", json!({}));
        let start = frame("thought.capture", json!({"agent":"claude"}));
        let note = frame("thought.capture", json!({"mode":"note"}));
        let batch = [status.clone(), start, note.clone()].concat();
        let mut refused = vec![];
        let marked = manager
            .board_frame(target, Uuid::new_v4(), &Mutex::new(Uuid::new_v4()), &batch, &mut refused)
            .unwrap()
            .unwrap();
        assert_eq!(marked, [status, note].concat());
        assert_eq!(refused.len(), 1);
        assert_eq!(refused[0]["id"], 1);
        assert!(refused[0]["err"]["message"].as_str().unwrap().contains("Update the running Align52 core"));
    }

    #[test]
    fn board_grants_bind_the_origin_arguments_and_operation_in_a_batch() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path();
        let (origin, owner) = (Uuid::new_v4(), Uuid::nil());
        let project_id = ProjectId::mint();
        let board = ProjectBoard {
            project: Uuid::new_v4(),
            owner,
            epoch: 1,
            members: vec![
                Member { target: origin, project_id, checkout: "/runner".into() },
                Member { target: owner, project_id: ProjectId::mint(), checkout: "/owner".into() },
            ],
        };
        Mapping { v: 1, projects: vec![board.clone()], legacy_opens: None, separate: vec![], transfers: vec![] }
            .save(data)
            .unwrap();
        let hub = Manager::new(data.into());
        let group = Mutex::new(Uuid::new_v4());
        let decorate = |name: &str, args: Value| {
            let first = frame("core.status", json!({}));
            let raw = [first.clone(), frame(name, args.clone()), first.clone()].concat();
            let marked = hub.board_frame(origin, Uuid::new_v4(), &group, &raw, &mut Vec::new()).unwrap().unwrap();
            assert!(marked.starts_with(&first) && marked.ends_with(&first));
            let mut decoder = Decoder::new();
            decoder.push(&marked[first.len()..]);
            let Some(Frame::Control(Control::Call(req))) = decoder.next_frame().unwrap() else { panic!() };
            BoardForward {
                project: board.project,
                epoch: 1,
                request: serde_json::from_value(req.args["_board_request"].clone()).unwrap(),
                member_project_id: project_id,
                actor: BoardActor::Device,
                approval: serde_json::from_value(req.args["_board_approval"].clone()).unwrap(),
                samples: vec![],
                checkout: None,
                upload_group: serde_json::from_value(req.args["_board_group"].clone()).unwrap(),
                name: name.into(),
                args,
            }
        };
        let single = || {
            decorate(
                "pages.cell",
                json!({"project_id":project_id,"name":"card","version":"v","action":{"kind":"read"}}),
            )
        };
        let f = single();
        assert!(hub.resolve_forward(&f, origin).is_ok());
        assert!(hub.resolve_forward(&f, origin).is_err());
        let mut changed = single();
        changed.args["action"] = json!({"kind":"run"});
        assert!(hub.resolve_forward(&changed, origin).is_err());
        let f = decorate("pages.edit", json!({"project_id":project_id,"edit":{"kind":"save_note","text":"Decision"}}));
        let restart = Manager::new(data.into());
        assert!(restart.resolve_forward(&f, origin).is_ok());
        let mut order =
            decorate("pages.edit", json!({"project_id":project_id,"edit":{"kind":"order","names":["b","a"]}}));
        assert!(restart.resolve_forward(&order, origin).is_ok());
        order.args["edit"]["names"] = json!(["a", "b"]);
        assert!(restart.resolve_forward(&order, origin).is_err());
        for mutation in ["name", "origin", "epoch", "bytes", "group"] {
            let mut g = f.clone();
            let target = match mutation {
                "name" => {
                    g.name = "input".into();
                    origin
                }
                "epoch" => {
                    g.epoch += 1;
                    origin
                }
                "bytes" => {
                    g.args["edit"]["text"] = json!("Changed");
                    origin
                }
                "group" => {
                    g.upload_group = Some(Uuid::new_v4());
                    origin
                }
                _ => owner,
            };
            assert!(restart.resolve_forward(&g, target).is_err());
        }
    }
}
