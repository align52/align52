//! Only a workspace can register a device action. A runner asks back over its authenticated
//! host channel, whose target is supplied by the reader, never by the forwarding envelope.
use super::*;
mod anchors;
mod places;
mod workers;
use align52_proto::{board::*, call::Name, Code, Error, ProjectId, Reply};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Instant;

#[derive(Clone, Serialize, Deserialize)]
struct Mapping {
    v: u8,
    projects: Vec<ProjectBoard>,
    // Host-only route snapshots. Never send these with a board binding or write
    // them into a project folder. Keep the UUID a runner authenticated with.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    machines: BTreeMap<Uuid, Machine>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sandboxes: Vec<places::remote::RemoteSandbox>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    discards: Vec<DiscardWaiting>,
    // Discard the obsolete folder history while decoding old maps.
    #[serde(default, rename = "opened", skip_serializing)]
    legacy_opens: Option<serde::de::IgnoredAny>,
    #[serde(default, rename = "separate", skip_serializing)]
    legacy_separate: Option<serde::de::IgnoredAny>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    transfers: Vec<Transfer>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Machine {
    name: String,
    hops: Vec<Hop>,
}
#[derive(Clone, Serialize, Deserialize)]
struct DiscardWaiting {
    project: Uuid,
    epoch: u32,
    target: Uuid,
    requests: Vec<Uuid>,
}
impl DiscardWaiting {
    fn matches(&self, board: &ProjectBoard, target: Uuid) -> bool {
        self.project == board.project && self.epoch == board.epoch && self.target == target
    }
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
                return Ok(Self {
                    v: 1,
                    projects: vec![],
                    machines: BTreeMap::new(),
                    sandboxes: vec![],
                    discards: vec![],
                    legacy_opens: None,
                    legacy_separate: None,
                    transfers: vec![],
                })
            }
            Err(_) => return Err("The project’s machines could not be opened.".into()),
        };
        let mut map: Self = serde_json::from_reader(f).map_err(|_| "The project’s machines could not be read.")?;
        let mut projects = HashSet::new();
        let mut members = HashSet::new();
        if map.v != 1
            || !map.projects.iter().all(|p| {
                p.valid()
                    && projects.insert(p.project)
                    && p.members.iter().all(|m| members.insert((m.target, m.project_id)))
            })
        {
            return Err("The saved machines for this project are invalid.".into());
        }
        let learned = store::Store::load(data).is_ok_and(|store| map.remember(&store));
        if map.legacy_opens.take().is_some() || map.legacy_separate.take().is_some() || learned {
            map.save(data)?;
        }
        Ok(map)
    }
    fn remember(&mut self, store: &store::Store) -> bool {
        let used: HashSet<_> = self.projects.iter().flat_map(|p| p.members.iter().map(|m| m.target)).collect();
        let before = self.machines.len();
        self.machines.retain(|id, _| used.contains(id));
        let mut changed = self.machines.len() != before;
        for t in store.environments.iter().filter(|t| used.contains(&t.id)) {
            if self.machines.get(&t.id).is_some_and(|m| m.name == t.name && same_route(&m.hops, &t.hops)) {
                continue;
            }
            self.machines.insert(t.id, Machine { name: t.name.clone(), hops: t.hops.clone() });
            changed = true;
        }
        changed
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
        save().map_err(|_| "The project’s machines could not be saved.".into())
    }
    fn rebind(&self, board: &ProjectBoard, member: &Member) -> ProjectBind {
        let mut bind = binding(board, member);
        if let Some(discard) = self.discards.iter().find(|d| d.matches(board, member.target)) {
            bind.discard_waiting.clone_from(&discard.requests);
        }
        bind
    }
    fn lookup(&self, target: Uuid, id: ProjectId) -> Option<&ProjectBoard> {
        self.projects.iter().find(|p| p.place(target, id).is_some())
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
fn same_route(a: &[Hop], b: &[Hop]) -> bool {
    serde_json::to_value(a).unwrap() == serde_json::to_value(b).unwrap()
}

impl Hub {
    pub(super) fn returning(&self, store: &store::Store, hops: &[Hop]) -> Result<Option<Uuid>, String> {
        let map = self.map.as_ref().map_err(Clone::clone)?;
        let mut matches = map.machines.iter().filter(|(id, machine)| {
            !id.is_nil()
                && map.projects.iter().any(|p| p.member(**id).is_some())
                && !store.environments.iter().any(|e| e.id == **id)
                && same_route(&machine.hops, hops)
        });
        let first = matches.next().map(|(id, _)| *id);
        if matches.next().is_some() {
            return Err(
                "Several removed machines used this connection. Take the extra machines out in Machines first.".into(),
            );
        }
        Ok(first)
    }

    // Removing a connection leaves the remote service and its checkouts in
    // place. Uninstalling the service still requires taking the machine out.
    pub(super) fn before_forget(&mut self, data: &Path, store: &store::Store, id: Uuid) -> Result<(), String> {
        let map = self.map.as_mut().map_err(|why| why.clone())?;
        if map.projects.iter().any(|p| p.owner == id) {
            return Err("Transfer this environment’s boards before removing it.".into());
        }
        if map.sandboxes.iter().any(|child| child.parent == id) {
            return Err("End this machine’s sandboxes before removing its connection.".into());
        }
        if map
            .projects
            .iter()
            .any(|p| p.member(id).is_some() && map.transfers.iter().any(|t| t.movement.project == p.project))
        {
            return Err("Finish the board transfer first.".into());
        }
        let mut next = map.clone();
        if next.remember(store) {
            next.save(data)?;
            *map = next;
        }
        Ok(())
    }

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
pub(super) fn membership_changed(app: &AppHandle) {
    for label in app.webview_windows().keys().filter(|label| crate::workspace::is_window(label)) {
        let _ = app.emit_to(label.as_str(), "project_environments_changed", ());
    }
}
fn denied() -> Error {
    Error::new(Code::Denied, "This connection cannot use that project board.")
}
fn member_lost(state: &State, target: Uuid) -> Error {
    let name = state
        .saved
        .as_ref()
        .ok()
        .and_then(|s| s.environments.iter().find(|e| e.id == target))
        .or_else(|| state.sandboxes.get(&target).map(|s| &s.target))
        .map_or("The environment", |t| t.name.as_str());
    let status = match state.active.get(&target) {
        Some(a) if a.online => "disconnected",
        Some(a) if !a.sleeping => "reconnecting",
        _ => "offline",
    };
    Error::new(Code::Gone, format!("{name} is {status}."))
}
fn initial_owner(first: &Member, added: &Member) -> Uuid {
    if added.target.is_nil() {
        Uuid::nil()
    } else {
        first.target
    }
}

fn binding(board: &ProjectBoard, m: &Member) -> ProjectBind {
    ProjectBind {
        discard_waiting: vec![],
        project_id: m.project_id,
        owner_project_id: board.member(board.owner).unwrap().project_id,
        member_target: m.target,
        board: board.clone(),
    }
}
// A linked page never relays the owner's bytes through a runner's JSON
// request/reply channel. The workspace supplies the origin through its
// authenticated slot. Only the host's map can select an owner and checkout.
fn owner_request(map: &Mapping, origin: Uuid, call: &mut align52_proto::Request) -> Result<Option<Uuid>, Error> {
    if call.name != "pages.content" || call.args.get("transfer").is_none() {
        return Ok(None);
    }
    let project = serde_json::from_value(call.args["project_id"].clone()).map_err(|_| denied())?;
    let Some(board) = map.lookup(origin, project) else { return Ok(None) };
    if map.transfers.iter().any(|t| t.movement.project == board.project) {
        return Err(transferring());
    }
    if board.owns(origin, project) {
        return Ok(None);
    }
    let owner = board.member(board.owner).ok_or_else(denied)?;
    call.args["project_id"] = json!(owner.project_id);
    call.args["owner"] = json!(binding(board, owner));
    Ok(Some(board.owner))
}

fn encoded(control: Control) -> io::Result<Vec<u8>> {
    let mut bytes = vec![];
    align52_proto::encode_control(&control, &mut bytes).map_err(io::Error::other)?;
    Ok(bytes)
}

// This connection accepts just one request. It cannot deliver any unrelated
// control frames, changes, or terminal bytes on the originating page's link.
fn forward_file(
    mut source: impl io::Read,
    id: align52_proto::CallId,
    s: u32,
    mut deliver: impl FnMut(Vec<u8>) -> bool,
    started: &mut bool,
) -> io::Result<()> {
    let first = core::read_frame(&mut source)?;
    if first[4] != 0 {
        return Err(io::Error::other("Missing page reply"));
    }
    let mut reply: Control = serde_json::from_slice(&first[5..])?;
    let Control::Reply(r) = &mut reply else {
        return Err(io::Error::other("Missing page reply"));
    };
    if r.id != id {
        return Err(io::Error::other("Mismatched page reply"));
    }
    if let Outcome::Ok(v) = &mut r.outcome {
        if v["transfer"]["s"] != 1 {
            return Err(io::Error::other("Invalid owner stream"));
        }
        v["transfer"]["s"] = json!(s);
        *started = true;
    }
    if !deliver(encoded(reply)?) || !*started {
        return Ok(());
    }
    loop {
        let mut frame = core::read_frame(&mut source)?;
        if frame[4] == 1 && frame[5..9] == 1u32.to_le_bytes() {
            frame[5..9].copy_from_slice(&s.to_le_bytes());
            if !deliver(frame) {
                return Ok(());
            }
        } else if frame[4] == 0 {
            if let Control::Close(mut close) = serde_json::from_slice(&frame[5..])? {
                if close.s.0 == 1 {
                    close.s.0 = s;
                    deliver(encoded(Control::Close(close))?);
                    return Ok(());
                }
            }
            return Err(io::Error::other("Invalid owner close"));
        } else {
            return Err(io::Error::other("Unexpected owner stream"));
        }
    }
}

impl Manager {
    fn owner_connection(&self, core: &Core, owner: Uuid) -> io::Result<Connection> {
        if owner.is_nil() {
            core.connect(Role::Page, "align52-app linked board").map(|(stream, _)| Connection::Local(stream))
        } else {
            let mux = self.live(owner).map_err(io::Error::other)?;
            authenticated(core, owner, &mux, Role::Page).map(|(channel, _, _)| Connection::Remote(channel))
        }
    }

    fn send_linked(
        self: &Arc<Self>,
        writer: &Arc<crate::PageWriter>,
        core: &Arc<Core>,
        mut call: align52_proto::Request,
    ) -> Result<bool, Error> {
        let origin = writer.route.map(|r| r.0).unwrap_or_default();
        let owner = {
            let hub = self.boards.lock().unwrap();
            owner_request(hub.map.as_ref().map_err(|_| denied())?, origin, &mut call)?
        };
        let Some(owner) = owner else { return Ok(false) };
        let s = {
            let mut reads = writer.linked.lock().unwrap();
            if reads.stopped || reads.active.len() >= 16 || reads.used >= i32::MAX as u32 {
                return Err(Error::new(Code::Busy, "Too many page reads in progress."));
            }
            let s = u32::MAX - reads.used;
            reads.used += 1;
            reads.active.insert(s, None);
            s
        };
        let (manager, writer, core) = (self.clone(), writer.clone(), core.clone());
        std::thread::spawn(move || {
            let id = call.id;
            let mut started = false;
            let read = (|| -> io::Result<()> {
                let mut stream = manager.owner_connection(&core, owner)?;
                {
                    let mut reads = writer.linked.lock().unwrap();
                    let Some(slot) = reads.active.get_mut(&s) else { return Ok(()) };
                    *slot = Some(stream.try_clone()?);
                }
                stream.write_all(&encoded(Control::Call(call))?)?;
                forward_file(stream, id, s, |bytes| writer.deliver(bytes), &mut started)
            })();
            let removed = writer.linked.lock().unwrap().active.remove(&s);
            if let Some(Some(stream)) = &removed {
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
            if read.is_err() && removed.is_some() {
                let failure = if started {
                    Control::Close(align52_proto::Close {
                        s: align52_proto::StreamId(s),
                        why: Some(align52_proto::CloseWhy::Gone),
                    })
                } else {
                    Control::Reply(Reply { id, outcome: Outcome::Err(manager.board_loss(owner, false)) })
                };
                if let Ok(frame) = encoded(failure) {
                    writer.deliver(frame);
                }
            }
        });
        Ok(true)
    }

    pub(crate) fn linked_reads(
        self: &Arc<Self>,
        writer: &Arc<crate::PageWriter>,
        core: &Arc<Core>,
        bytes: &[u8],
        refused: &mut Vec<Value>,
    ) -> Result<Option<Vec<u8>>, String> {
        if writer.linked.lock().unwrap().used == 0
            && self.boards.lock().unwrap().map.as_ref().is_ok_and(|map| map.projects.is_empty())
        {
            return Ok(None);
        }
        let mut kept = vec![];
        let (mut at, mut from) = (0, 0);
        while at < bytes.len() {
            let header = bytes.get(at..at + 4).ok_or("Incomplete frame")?;
            let end = at + 4 + u32::from_le_bytes(header.try_into().unwrap()) as usize;
            let raw = bytes.get(at..end).ok_or("Incomplete frame")?;
            at = end;
            if raw.get(4) != Some(&0) {
                continue;
            }
            let handled = match serde_json::from_slice::<Control>(&raw[5..]).map_err(|_| "Invalid control frame")? {
                Control::Call(call) if call.name == "pages.content" && call.args.get("transfer").is_some() => {
                    let id = call.id;
                    match self.send_linked(writer, core, call) {
                        Ok(handled) => handled,
                        Err(err) => {
                            refused.push(json!({"t":"reply","id":id,"err":err}));
                            true
                        }
                    }
                }
                Control::Credit(mut credit) if credit.s.0 > i32::MAX as u32 => {
                    let s = credit.s.0;
                    credit.s.0 = 1;
                    let stream = {
                        let reads = writer.linked.lock().unwrap();
                        reads.active.get(&s).and_then(Option::as_ref).and_then(|s| s.try_clone().ok())
                    };
                    if let Some(mut stream) = stream {
                        let frame = encoded(Control::Credit(credit)).map_err(|e| e.to_string())?;
                        if stream.write_all(&frame).is_err() {
                            let _ = stream.shutdown(std::net::Shutdown::Both);
                        }
                    }
                    true
                }
                Control::Close(close) if close.s.0 > i32::MAX as u32 => {
                    if let Some(Some(stream)) = writer.linked.lock().unwrap().active.remove(&close.s.0) {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                    }
                    true
                }
                _ => false,
            };
            if handled {
                kept.extend_from_slice(&bytes[from..end - raw.len()]);
                from = end;
            }
        }
        if from == 0 {
            return Ok(None);
        }
        kept.extend_from_slice(&bytes[from..]);
        Ok(Some(kept))
    }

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
            return self.local_board.get().and_then(std::sync::Weak::upgrade).ok_or_else(service_unavailable);
        }
        let state = self.inner.lock().unwrap();
        state
            .active
            .get(&target)
            .filter(|a| a.online)
            .and_then(|a| a.link.clone())
            .ok_or_else(|| member_lost(&state, target))
    }
    fn board_loss(&self, target: Uuid, durable: bool) -> Error {
        if target.is_nil() {
            service_unavailable()
        } else if durable {
            // Older runners recognize this exact reply as a retryable outage.
            // Their outbox turns it into a queued receipt, never a read error.
            Error::new(Code::Gone, "The board’s machine is away.")
        } else {
            member_lost(&self.inner.lock().unwrap(), target)
        }
    }

    fn receipt(&self, target: Uuid, durable: bool, outcome: Outcome) -> Outcome {
        match outcome {
            Outcome::Ok(result) => Outcome::Ok(json!(BoardReceipt::Applied { result })),
            Outcome::Err(e)
                if e.code == Code::Gone
                    && matches!(
                        e.message.as_str(),
                        "The environment disconnected." | "no core connection" | "the core went away"
                    ) =>
            {
                Outcome::Err(self.board_loss(target, durable))
            }
            Outcome::Err(e)
                if e.code == Code::Gone && e.message == "The environment could not complete the request." =>
            {
                Outcome::Err(service_unavailable())
            }
            other => other,
        }
    }
    pub(super) fn board_pending(&self, args: &Value) -> Result<Value, String> {
        let target = arg(args, "target")?;
        let project_id = serde_json::from_value(args["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        if let Some(waiting) = args.get("discard_waiting") {
            // The outbox lives on the lost machine. Save only the IDs shown in
            // this window, under the same lock as the first bind on reconnect.
            let _edit = self.board_edit.lock().unwrap();
            let mut map = self.boards.lock().unwrap().map.clone()?;
            let board = map.lookup(target, project_id).cloned().ok_or("Choose a linked project.")?;
            let project = arg(args, "project")?;
            if target.is_nil()
                || board.project != project
                || args["epoch"] != board.epoch
                || map.transfers.iter().any(|t| t.movement.project == project)
            {
                return Err("The project has changed.".into());
            }
            if self.inner.lock().unwrap().active.get(&target).is_some_and(|a| a.online || a.link.is_some()) {
                return Err("The machine is connecting. Check its board changes again.".into());
            }
            let mut requests: Vec<Uuid> =
                serde_json::from_value(waiting.clone()).map_err(|_| "Choose waiting board changes.")?;
            if requests.is_empty() || requests.len() > 128 {
                return Err("Choose waiting board changes.".into());
            }
            let epoch = board.epoch;
            if let Some(prior) = map.discards.iter_mut().find(|d| d.matches(&board, target)) {
                requests.extend_from_slice(&prior.requests);
                requests.sort_unstable();
                requests.dedup();
                if requests.len() > 128 {
                    return Err("Refresh the waiting board changes.".into());
                }
                prior.requests = requests;
            } else {
                map.discards.push(DiscardWaiting { project, epoch, target, requests });
            }
            self.save_map(&map)?;
            return Ok(json!([]));
        }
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
        for m in board.members.iter().filter(|m| m.target != origin || m.project_id != project) {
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
                for (value, member) in row["members"].as_array_mut().unwrap().iter_mut().zip(&board.members) {
                    if let Some(machine) = map.machines.get(&member.target) {
                        value["connection"] = json!(machine);
                    }
                }
                row["owner_project_id"] = json!(board.member(board.owner).unwrap().project_id);
                row
            })
            .collect();
        Ok(json!({"v":1, "projects":projects}))
    }
    fn link_places(&self, app: &AppHandle, first: Member, next: Member) -> Result<Value, String> {
        let mut map = self.boards.lock().unwrap().map.clone()?;
        let board = map.link(first, next)?;
        map.remember(self.inner.lock().unwrap().saved.as_ref().map_err(Clone::clone)?);
        // Record intent first so reconnection can finish an interrupted binding.
        self.save_map(&map)?;
        membership_changed(app);
        self.bind_online(&board)?;
        Ok(json!(board))
    }
    // Bind on this authenticated stream before its initial subscription.
    // The core handles binds synchronously, so the subscription reply fences
    // them before any window can open a page on this generation. The normal
    // restore after going online also wakes pending edits at a returning owner.
    pub(super) fn prime_boards(&self, target: Uuid, link: &Link) {
        let _edit = self.board_edit.lock().unwrap();
        let Ok(map) = self.boards.lock().unwrap().map.clone() else { return };
        for board in &map.projects {
            for member in board.members.iter().filter(|m| m.target == target) {
                link.call("remote.project_bind", json!(map.rebind(board, member)), |_| {});
            }
        }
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
        // A delayed reconnect must never restore a folder that was just
        // detached. Serialize with edits and read the map again off the link reader.
        let (me, app) = (self.clone(), app.clone());
        std::thread::spawn(move || {
            let _edit = me.board_edit.lock().unwrap();
            me.recover_sandboxes(&app, target);
            let Ok(map) = me.boards.lock().unwrap().map.clone() else { return };
            for board in map.projects.iter().filter(|b| b.member(target).is_some()) {
                if map.transfers.iter().any(|t| t.movement.project == board.project) {
                    continue;
                }
                if me.bind_online(board).is_err() {
                    continue;
                }
                for m in board.members.iter().filter(|m| !board.owns(m.target, m.project_id)) {
                    if me.board_link(m.target).is_err() {
                        continue;
                    }
                    let ready = json!({"target":m.target,"project_id":m.project_id});
                    for label in app.webview_windows().keys().filter(|l| crate::workspace::is_window(l)) {
                        let _ = app.emit_to(label.as_str(), "project_board_ready", &ready);
                    }
                }
            }
        });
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
        if board.owns(origin, id)
            && !matches!(name, Name::PagesList | Name::PagesAnchorNotes)
            && !(name == Name::PagesEdit && c.args["edit"]["kind"] == "still_true")
            && !(name == Name::PagesGive && c.args["target"].is_string())
        {
            return Ok(None);
        }
        let request = Uuid::new_v4();
        let now = Instant::now();
        let mut next = group.lock().unwrap();
        let group = if matches!(name, Name::PagesList | Name::PagesCell | Name::PagesAnswerRead) {
            subscription
        } else {
            *next
        };
        if matches!(name, Name::PagesEdit | Name::PagesAnswer) {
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
        let watches = std::sync::OnceLock::new();
        link.on_board(move |request, generation| {
            let (Some(me), Some(source)) = (me.upgrade(), source.upgrade()) else { return };
            let id = request.id;
            let source_for_job = source.clone();
            let manager = me.clone();
            let watch = matches!(request.args["name"].as_str(), Some("pages.list" | "pages.answer_read"));
            let run = move |place| {
                let active = source_for_job.same_generation(generation)
                    && manager.board_link(origin).is_ok_and(|link| Arc::ptr_eq(&source_for_job, &link));
                let reply = move |outcome| source_for_job.board_reply(generation, Reply { id, outcome });
                if !active {
                    reply(Outcome::Err(service_unavailable()));
                } else if let Some(place) = place {
                    manager.watch_board(origin, request.args, place, reply);
                } else {
                    reply(manager.forward(origin, request.args));
                }
            };
            let queued = if watch {
                watches.get_or_init(workers::Watches::new).submit(move |place| run(Some(place)))
            } else {
                me.boards.lock().unwrap().workers.submit(origin, move || run(None))
            };
            if !queued {
                let error = Error::new(Code::Busy, "The environment has too many board requests in progress.");
                source.board_reply(generation, Reply { id, outcome: Outcome::Err(error) });
            }
        });
    }

    fn destination(&self, origin: Uuid, args: Value) -> Result<(BoardForward, ProjectBoard, Arc<Link>), Error> {
        let f: BoardForward = serde_json::from_value(args).map_err(|_| denied())?;
        let board = self.resolve_forward(&f, origin)?;
        let dest = self.board_link(board.owner).map_err(|e| {
            if pending_upload_or_edit(&f.name, &f.args) {
                self.board_loss(board.owner, true)
            } else {
                e
            }
        })?;
        Ok((f, board, dest))
    }

    fn watch_board(
        self: Arc<Self>,
        origin: Uuid,
        args: Value,
        place: tokio::sync::OwnedSemaphorePermit,
        reply: impl FnOnce(Outcome) + Send + 'static,
    ) {
        let (forward, board, dest) = match self.destination(origin, args) {
            Ok(route) => route,
            Err(e) => return reply(Outcome::Err(e)),
        };
        let index = forward.name == "pages.list";
        let apply = BoardApply { origin_target: origin, validation: None, forward };
        let (send, response) = tokio::sync::oneshot::channel();
        // Only the write has the short RPC deadline. The owner renews a
        // quiet watch at 90s. Retire a stalled waiter before the runner does.
        let deadline = Instant::now() + RENEW_AFTER + Duration::from_secs(15);
        let id = dest.tracked_call(
            "remote.board_apply",
            json!(apply),
            Some(Instant::now() + Duration::from_secs(15)),
            move |result| {
                let _ = send.send(result);
            },
        );
        tauri::async_runtime::spawn(async move {
            let result = match tokio::time::timeout_at(deadline.into(), response).await {
                Ok(Ok(outcome)) => outcome,
                _ => {
                    dest.cancel_waiter(id);
                    Outcome::Err(service_unavailable())
                }
            };
            // Anchor checks can themselves call the owner. Never block its reader.
            tauri::async_runtime::spawn_blocking(move || {
                let outcome = if index { anchors::assess(&self, origin, &board, "pages.list", result) } else { result };
                drop(place);
                reply(self.receipt(board.owner, false, outcome));
            });
        });
    }

    fn forward(&self, origin: Uuid, args: Value) -> Outcome {
        let forward = || -> Result<_, Error> {
            let (f, board, dest) = self.destination(origin, args)?;
            let give = if f.name == "pages.give" {
                let target = serde_json::from_value::<Option<Uuid>>(f.args["target"].clone())
                    .map_err(|_| denied())?
                    .unwrap_or(origin);
                let link = self.board_link(target)?;
                let rows = link.board_sessions.lock().unwrap();
                let member = board
                    .members
                    .iter()
                    .find(|m| {
                        m.target == target
                            && rows.iter().any(|(id, row)| *id == m.project_id && row["id"] == f.args["session_id"])
                    })
                    .or_else(|| board.member(target))
                    .ok_or_else(denied)?;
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
        let durable = pending_upload_or_edit(&reading, &apply.forward.args);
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
                return self.receipt(target, false, outcome);
            } else if reading == "pages.anchor_notes" {
                outcome = anchors::assess(self, origin, &board, &reading, outcome);
            }
        }
        self.receipt(board.owner, durable, outcome)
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
        if map.projects[index].members.len() != links.len() {
            return Err("The board stays here while a machine has several folders.".into());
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
                            return Err("Resolve the pending board edits before transferring the board.".into());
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
    fn binary() -> Vec<u8> {
        let data = (0..65527).map(|i| (i % 256) as u8).collect::<Vec<_>>();
        let mut frame = vec![];
        align52_proto::encode_data(align52_proto::StreamId(1), &data, &mut frame).unwrap();
        frame
    }

    fn window() -> (crate::WindowFrames, mpsc::Receiver<Vec<u8>>, mpsc::SyncSender<(u64, bool)>) {
        let (out, rx) = mpsc::channel();
        let frames = tauri::ipc::Channel::new(move |frame| {
            let tauri::ipc::InvokeResponseBody::Raw(bytes) = frame else { panic!("decimal envelope") };
            out.send(bytes).unwrap();
            Ok(())
        });
        let (ack, acknowledgements) = mpsc::sync_channel(4);
        (crate::WindowFrames { frames, acknowledgements, sent: 0, consumed: 0 }, rx, ack)
    }

    #[test]
    fn a_late_acknowledgement_cannot_spend_credit_twice() {
        let (mut out, _rx, ack) = window();
        for _ in 0..16 {
            assert!(out.send(true, binary()));
        }
        ack.send((16, true)).unwrap();
        ack.send((8, true)).unwrap();
        for _ in 0..16 {
            assert!(out.send(true, binary()));
        }
        assert_eq!(out.consumed, 16);
        ack.send((24, true)).unwrap();
        assert!(out.send(true, binary()));
        assert_eq!(out.consumed, 24);
    }

    #[cfg(unix)]
    #[test]
    fn local_page_reaches_the_raw_window_channel() {
        let (mut writer, reader) = std::os::unix::net::UnixStream::pair().unwrap();
        let wire = binary();
        let (mut out, rx, _) = window();
        let send = std::thread::spawn(move || writer.write_all(&binary()).unwrap());
        let mut local = Connection::Local(reader);
        assert!(out.send(false, core::read_frame(&mut local).unwrap()));
        assert_eq!(rx.recv().unwrap(), wire);
        send.join().unwrap();
    }

    #[test]
    fn linked_owner_stream_preserves_bytes_and_remaps_only_its_id() {
        let (origin, owner) = (Uuid::new_v4(), Uuid::nil());
        let member = |target| Member { target, project_id: ProjectId::mint(), checkout: "/project".into() };
        let board =
            ProjectBoard { project: Uuid::new_v4(), owner, epoch: 3, members: vec![member(origin), member(owner)] };
        let map = Mapping {
            v: 1,
            projects: vec![board.clone()],
            machines: BTreeMap::new(),
            transfers: vec![],
            legacy_separate: None,
            sandboxes: vec![],
            discards: vec![],
            legacy_opens: None,
        };
        let id = CallId(9);
        let mut req = Request {
            id,
            name: "pages.content".into(),
            args: json!({"project_id":board.members[0].project_id,
            "name":"page","offset":0,"transfer":{"credit":65527,"companions":[]}}),
        };
        assert_eq!(owner_request(&map, Uuid::new_v4(), &mut req).unwrap(), None);
        assert_eq!(owner_request(&map, origin, &mut req).unwrap(), Some(owner));
        assert_eq!(req.args["owner"], json!(binding(&board, &board.members[1])));
        assert_eq!(req.args["project_id"], json!(board.members[1].project_id));
        let head =
            encoded(Control::Reply(Reply { id, outcome: Outcome::Ok(json!({"transfer":{"s":1,"lengths":[65527]}})) }))
                .unwrap();
        let end = encoded(Control::Close(align52_proto::Close {
            s: align52_proto::StreamId(1),
            why: Some(align52_proto::CloseWhy::Done),
        }))
        .unwrap();
        let source = [head, binary(), end].concat();
        let (mut out, rx, _) = window();
        forward_file(&source[..], id, u32::MAX, |frame| out.send(true, frame), &mut false).unwrap();
        let first = rx.recv().unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&first[5..]).unwrap()["ok"]["transfer"]["s"], u32::MAX);
        let mut expected = binary();
        expected[5..9].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(rx.recv().unwrap(), expected);
        let last = rx.recv().unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&last[5..]).unwrap()["s"], u32::MAX);
        assert!(forward_file(&source[..source.len() - 1], id, 5, |_| true, &mut false).is_err());
    }

    // After launcher selection SSH, WSL and containers all use the same
    // stdio mux. Loop its encoded wire through a real bounded Channel.
    fn remote_bytes(hop: Hop, program: &str) {
        use align52_proto::mux::{Frame as Outer, Kind};
        let argv = align52_proto::target::compose(&[hop], &["proxy".into()]).unwrap();
        assert_eq!(argv[0], program);
        let (tx, rx) = mpsc::sync_channel(8);
        let mux = mux::Mux::new(tx, json!({"capabilities":["core"]}));
        let mut channel = Connection::Remote(mux.open(None).unwrap());
        let id = rx.recv().unwrap().channel;
        let (mut out, delivered, ack) = window();
        let bytes = binary();
        for n in 1..=24 {
            for part in bytes.chunks(22001) {
                let mut wire = vec![];
                Outer { channel: id, kind: Kind::Data, payload: part.to_vec() }.write(&mut wire).unwrap();
                mux.accept(Outer::read(&wire[..]).unwrap().unwrap(), |_| unreachable!()).unwrap();
            }
            assert!(out.send(true, core::read_frame(&mut channel).unwrap()));
            assert_eq!(delivered.recv().unwrap(), bytes);
            for _ in 0..3 {
                assert_eq!(rx.recv().unwrap().kind, Kind::Ack);
            }
            if n % 8 == 0 {
                ack.send((n, true)).unwrap();
            }
        }
        assert_eq!(out.consumed, 8);
    }

    #[test]
    fn ssh_page_bytes() {
        remote_bytes(Hop::Ssh { host: "fixture".into() }, "ssh");
    }
    #[test]
    fn wsl_page_bytes() {
        remote_bytes(Hop::Wsl { distro: "Fixture".into() }, "wsl.exe");
    }
    #[test]
    fn container_page_bytes() {
        use align52_proto::target::Runtime;
        for (runtime, program) in [(Runtime::Docker, "docker"), (Runtime::Podman, "podman")] {
            remote_bytes(Hop::Docker { runtime, container: "fixture".into() }, program);
        }
        remote_bytes(
            Hop::Kube { context: "fixture".into(), namespace: "test".into(), pod: "demo".into(), container: None },
            "kubectl",
        );
    }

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
    fn offline_discard_survives_restart_and_only_travels_to_the_original_runner() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into());
        let target = Uuid::new_v4();
        let mut map = Mapping::load(dir.path()).unwrap();
        let local = Member { target: Uuid::nil(), project_id: ProjectId::mint(), checkout: "/owner".into() };
        let remote = Member { target, project_id: ProjectId::mint(), checkout: "/remote".into() };
        let mut board = map.link(local.clone(), remote.clone()).unwrap();
        manager.save_map(&map).unwrap();
        let ids = [Uuid::new_v4(), Uuid::new_v4()];
        let mut args = json!({"target":target,"project_id":remote.project_id,"project":board.project,
            "epoch":board.epoch,"discard_waiting":ids});
        for _ in 0..2 {
            assert_eq!(manager.board_pending(&args).unwrap(), json!([]));
        }
        let saved = Mapping::load(dir.path()).unwrap();
        let bind = saved.rebind(&board, &remote);
        assert_eq!(bind.discard_waiting.len(), 2);
        assert!(ids.iter().all(|id| bind.discard_waiting.contains(id)));
        assert!(saved.rebind(&board, &local).discard_waiting.is_empty());
        board.epoch += 1;
        assert!(saved.rebind(&board, &remote).discard_waiting.is_empty());
        args["epoch"] = json!(board.epoch);
        assert!(manager.board_pending(&args).is_err());
        args["epoch"] = json!(board.epoch - 1);
        let mut active = Active::new(Uuid::new_v4(), 2, "workspace", mpsc::sync_channel(1).0);
        active.online = true;
        manager.inner.lock().unwrap().active.insert(target, active);
        assert!(manager.board_pending(&args).is_err());
    }
    #[test]
    fn lost_stream_transfer_and_disconnected_runner_have_distinct_causes() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into());
        let target = Uuid::new_v4();
        let mut state = manager.inner.lock().unwrap();
        state.saved.as_mut().unwrap().environments.push(Target {
            id: target,
            name: "devbox".into(),
            hops: vec![Hop::Ssh { host: "fixture".into() }],
        });
        drop(state);
        assert_eq!(manager.board_link(target).err().unwrap().message, "devbox is offline.");
        let active = Active::new(Uuid::new_v4(), 2, "workspace", mpsc::sync_channel(1).0);
        manager.inner.lock().unwrap().active.insert(target, active);
        assert_eq!(manager.board_link(target).err().unwrap().message, "devbox is reconnecting.");
        assert_eq!(manager.board_link(Uuid::nil()).err().unwrap(), service_unavailable());
        for message in [
            "The environment disconnected.",
            "no core connection",
            "the core went away",
            "The environment could not complete the request.",
        ] {
            let failure = Outcome::Err(Error::new(Code::Gone, message));
            assert!(
                matches!(manager.receipt(Uuid::nil(), false, failure), Outcome::Err(e) if e == service_unavailable())
            );
        }
        assert_eq!(manager.board_loss(target, true).message, "The board’s machine is away.");
        let closed = Outcome::Err(Error::new(Code::Gone, "the core went away"));
        assert!(
            matches!(manager.receipt(target, false, closed), Outcome::Err(e) if e.message == "devbox is reconnecting.")
        );
        let member = |target| Member { target, project_id: ProjectId::mint(), checkout: "/fixture".into() };
        let local = member(Uuid::nil());
        let runner = member(target);
        let board = ProjectBoard {
            project: Uuid::new_v4(),
            owner: local.target,
            epoch: 1,
            members: vec![local.clone(), runner.clone()],
        };
        let mut map = Mapping::load(dir.path()).unwrap();
        map.projects.push(board.clone());
        let request = || Request {
            id: CallId(1),
            name: "pages.content".into(),
            args: json!({"project_id":runner.project_id,"transfer":{}}),
        };
        let mut read = request();
        assert_eq!(owner_request(&map, target, &mut read), Ok(Some(Uuid::nil())));
        assert_eq!(read.args["project_id"], json!(local.project_id));
        map.transfers.push(Transfer {
            movement: BoardMove {
                project: board.project,
                transfer: Uuid::new_v4(),
                from: board.owner,
                to: target,
                epoch: 1,
            },
            step: Phase::Freeze,
            digest: None,
        });
        assert_eq!(owner_request(&map, target, &mut request()), Err(transferring()));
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
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.get("opened").is_none());

        std::fs::write(&file, json!({"v":1, "projects":[], "separate":[[first,other]]}).to_string()).unwrap();
        Mapping::load(temp.path()).unwrap();
        let saved: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        assert!(saved.get("separate").is_none());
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
            manager.prime_boards(member.target, link);
            rpc(link, "sub", json!({"collections":["projects","sessions"]})).unwrap();
            assert!(link.board_folders.lock().unwrap().contains_key(&member.project_id));
        }
        let mut control = UnixStream::connect(data.join("control")).unwrap();
        control.set_read_timeout(Some(FORWARD_LIMIT + Duration::from_secs(15))).unwrap();
        control.write_all(b"R").unwrap();
        let mut command = [0];
        while control.read_exact(&mut command).is_ok() {
            if command == *b"D" {
                return;
            }
            if command == *b"M" {
                // Use the same grants and subscription scopes as the two page writers.
                let mut len = [0; 4];
                control.read_exact(&mut len).unwrap();
                let mut bytes = vec![0; u32::from_le_bytes(len) as usize];
                control.read_exact(&mut bytes).unwrap();
                let (origin, subscription, name, args): (Uuid, Uuid, String, Value) =
                    serde_json::from_slice(&bytes).unwrap();
                let marked = manager
                    .board_frame(origin, subscription, &Mutex::new(Uuid::new_v4()), &frame(&name, args), &mut vec![])
                    .unwrap()
                    .unwrap();
                control.write_all(&marked).unwrap();
                continue;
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
        Mapping {
            v: 1,
            projects: vec![board.clone()],
            machines: BTreeMap::new(),
            sandboxes: vec![],
            discards: vec![],
            legacy_opens: None,
            legacy_separate: None,
            transfers: vec![],
        }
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
