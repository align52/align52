//! Membership edits are serialized with binding and reconnect. A checkout is
//! identified by its service's project ID, never by its name or Git origin.
use super::*;

pub(super) mod remote;
use remote::RemoteSandbox;
impl Mapping {
    pub(super) fn link(&mut self, first: Member, next: Member) -> Result<ProjectBoard, String> {
        if (first.target, first.project_id) == (next.target, next.project_id) {
            return Err("Choose another folder.".into());
        }
        let owner = initial_owner(&first, &next);
        let mut board = self.lookup(first.target, first.project_id).cloned().unwrap_or_else(|| ProjectBoard {
            project: Uuid::new_v4(),
            epoch: 1,
            owner,
            members: vec![first.clone()],
        });
        if self.transfers.iter().any(|t| t.movement.project == board.project) {
            return Err("Finish the board transfer before linking an environment.".into());
        }
        if self.lookup(next.target, next.project_id).is_some_and(|p| p.project != board.project) {
            return Err("This folder already belongs to another project.".into());
        }
        if !board.members.contains(&next) {
            board.members.push(next.clone());
        }
        if board.members.len() < 2 || !board.valid() {
            return Err("Choose another folder for this project.".into());
        }
        self.projects.retain(|p| p.project != board.project);
        self.projects.push(board.clone());
        Ok(board)
    }
}
impl Manager {
    pub(in crate::targets) fn sandbox_folder(&self, id: Uuid) -> Option<ProjectId> {
        let hub = self.boards.lock().unwrap();
        hub.map.as_ref().ok()?.projects.iter().find_map(|board| board.member(id).map(|m| m.project_id))
    }

    // The existing End sandbox path has already taken its route down. Do not
    // leave a dead /work entry attached to the owner's project.
    pub(in crate::targets) fn forget_local_sandbox(&self, id: Uuid) -> Result<(), String> {
        let _edit = self.board_edit.lock().unwrap();
        let mut map = self.boards.lock().unwrap().map.clone()?;
        let Some(board) = map.projects.iter_mut().find(|b| b.member(id).is_some()) else { return Ok(()) };
        removal(board, id, None)?;
        let updated = board.clone();
        self.save_map(&map)?;
        self.bind_online(&updated)
    }
    pub(in crate::targets) fn place_sandbox(
        self: &Arc<Self>,
        app: &AppHandle,
        page: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let target = arg(args, "target")?;
        if self.is_sandbox(target) {
            return Err("Choose a machine.".into());
        }
        let start = &args["start"];
        if start.is_null() {
            if target.is_nil() {
                // The local service does not offer remote.place_sandbox.
                // Ask the same runtime the host will actually launch with.
                return Ok(json!(align52_core::sandbox::container::runtime_said()));
            }
            let link = self.board_link(target).map_err(|e| e.message)?;
            return rpc(&link, "remote.place_sandbox", json!({"start":null}));
        }
        let project_id: ProjectId =
            serde_json::from_value(start["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        let source: Option<ProjectId> =
            serde_json::from_value(start["source"].clone()).map_err(|_| "Choose a folder.")?;
        let owner = if start["owner_target"].is_null() { Uuid::nil() } else { arg(start, "owner_target")? };
        let local = self.board_link(owner).map_err(|e| e.message)?;
        let checkout =
            local.board_folders.lock().unwrap().get(&project_id).cloned().ok_or("Choose an open project.")?;
        let first = Member { target: owner, project_id, checkout };
        let policy = self.shared_settings(app, &json!({"target":first.target,"project_id":project_id}))?;
        let network =
            serde_json::from_value(policy["sandbox_network"].clone()).map_err(|_| "Choose sandbox access.")?;
        let image = start["image"].as_str().ok_or("Choose a sandbox image.")?.to_owned();
        align52_proto::validate_sandbox_image(&image)?;
        let map = self.boards.lock().unwrap().map.clone()?;
        let group = map.lookup(first.target, project_id);
        if !owner.is_nil() && group.is_none_or(|b| !b.owns(owner, project_id)) {
            return Err("Choose a linked project.".into());
        }
        let agent = start["agent"].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
        if source.is_some_and(|id| {
            !(target == owner && id == project_id) && group.and_then(|b| b.place(target, id)).is_none()
        }) {
            return Err("Choose a folder in this project.".into());
        }
        if target.is_nil() {
            let id = source.or_else(|| owner.is_nil().then_some(project_id)).ok_or("Choose a local folder.")?;
            let local = self.board_link(target).map_err(|e| e.message)?;
            let folder = local.board_folders.lock().unwrap().get(&id).cloned().ok_or("Choose an open folder.")?;
            let result = app
                .state::<Host>()
                .sandboxes
                .call(
                    app,
                    page,
                    "host.sandbox_start",
                    &json!({"target":target,"project_id":id,"repo":folder,"image":image,"network":network,"agent":agent}),
                )
                .map_err(|e| e.message)?;
            let sandbox = arg(&result["environment"], "id")?;
            let warning = if result["preparing"].is_null() {
                Value::Null
            } else {
                app.state::<Host>()
                    .sandboxes
                    .call(app, page, "host.sandbox_prepare", &json!({"sandbox":sandbox}))
                    .map_err(|e| e.message)?["said"]
                    .clone()
            };
            let _edit = self.board_edit.lock().unwrap();
            self.link_places(
                app,
                first,
                Member { target: sandbox, project_id: ProjectId::mint(), checkout: "/work".into() },
            )?;
            self.connect(app, page, sandbox, false, false)?;
            return Ok(json!({
                "sandbox":sandbox, "runtime":result["sandbox"]["runtime"], "warning":warning,
                "signin_kept":result["signin_kept"],"signin_busy":result["signin_busy"],
                "signin_busy_why":result["signin_busy_why"]
            }));
        }
        let sandbox = RemoteSandbox::new(target, first, source, image, network, agent);
        self.start_remote(app, page, sandbox)
    }
}

fn removal(board: &mut ProjectBoard, target: Uuid, folder: Option<ProjectId>) -> Result<ProjectUnbind, String> {
    if folder.is_none() && target.is_nil() {
        return Err("This computer stays in the project.".into());
    }
    let folders: Vec<_> = board
        .members
        .iter()
        .filter(|m| m.target == target && folder.is_none_or(|id| m.project_id == id))
        .map(|m| m.project_id)
        .collect();
    if folders.is_empty() {
        return Err("Choose a folder in this project.".into());
    }
    if folders.iter().any(|id| board.owns(target, *id)) {
        return Err("This folder holds the board.".into());
    }
    board.members.retain(|m| m.target != target || !folders.contains(&m.project_id));
    Ok(ProjectUnbind { project: board.project, epoch: board.epoch, folders, check_only: false })
}

impl Manager {
    pub(in crate::targets) fn add_place(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let _edit = self.board_edit.lock().unwrap();
        let target = arg(args, "target")?;
        let base = arg(&args["first"], "target")?;
        let project_id =
            serde_json::from_value(args["first"]["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        let checkout = self
            .board_link(base)
            .map_err(|e| e.message)?
            .board_folders
            .lock()
            .unwrap()
            .get(&project_id)
            .cloned()
            .ok_or("Choose an open project.")?;
        let first = Member { target: base, project_id, checkout };
        let map = self.boards.lock().unwrap().map.clone()?;
        if !base.is_nil() && map.lookup(base, project_id).is_none() {
            return Err("Choose a project on This computer.".into());
        }
        let link = self.board_link(target).map_err(|e| e.message)?;
        let folder = args["folder"].as_str().filter(|s| !s.contains('\0')).ok_or("Choose a folder.")?;
        let folder = if let Some(rest) = folder.strip_prefix("~/") {
            let home = if target.is_nil() {
                std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok()
            } else {
                self.live(target)?.machine["home"].as_str().map(str::to_owned)
            };
            format!("{}/{}", home.ok_or("Choose an absolute folder path.")?, rest)
        } else {
            folder.to_owned()
        };
        if !(if target.is_nil() { Path::new(&folder).is_absolute() } else { folder.starts_with('/') })
            || self.is_sandbox(target)
        {
            return Err("Choose an absolute folder path.".into());
        }
        let create = args["create"].as_bool().ok_or("Choose an existing or new folder.")?;
        let added = rpc(&link, "project.add", json!({"id":ProjectId::mint(),"folder":folder,"create":create}))?;
        let project_id = serde_json::from_value(added).map_err(|_| "The machine did not open the folder.")?;
        let checkout =
            link.board_folders.lock().unwrap().get(&project_id).cloned().ok_or("The folder is no longer open.")?;
        self.link_places(app, first, Member { target, project_id, checkout })
    }

    pub(in crate::targets) fn remove_place(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let _edit = self.board_edit.lock().unwrap();
        let target = arg(args, "target")?;
        let project = arg(args, "project")?;
        let folder: Option<ProjectId> =
            serde_json::from_value(args["project_id"].clone()).map_err(|_| "Choose a folder.")?;
        let mut map = self.boards.lock().unwrap().map.clone()?;
        if self.is_sandbox(target) && !map.sandboxes.iter().any(|s| s.target == target) {
            return Err("End this sandbox first.".into());
        }
        if map.transfers.iter().any(|t| t.movement.project == project) {
            return Err("Finish the board transfer first.".into());
        }
        let board = map.projects.iter_mut().find(|b| b.project == project).ok_or("Choose a linked project.")?;
        let children: Vec<_> = map
            .sandboxes
            .iter()
            .filter(|s| {
                board.member(s.target).is_some() && (s.target == target || folder.is_none() && s.parent == target)
            })
            .map(|s| s.target)
            .collect();
        // An orphan has no authenticated stream. Detach just its local
        // membership, never attempt to unbind another machine by folder name.
        let removed = !target.is_nil() && folder.is_none() && children.is_empty() && {
            let state = self.inner.lock().unwrap();
            let saved = state.saved.as_ref().map_err(Clone::clone)?;
            !saved.environments.iter().any(|e| e.id == target)
                && !state.active.contains_key(&target)
                && !state.sandboxes.contains_key(&target)
        };
        let parent = if removed {
            removal(board, target, None)?;
            None
        } else if !children.contains(&target) && (board.member(target).is_some() || children.is_empty()) {
            Some((self.board_link(target).map_err(|e| e.message)?, removal(board, target, folder)?))
        } else {
            None
        };
        let mut requests = vec![];
        for child in &children {
            let selected = if *child == target { folder } else { None };
            requests.push((self.board_link(*child).map_err(|e| e.message)?, removal(board, *child, selected)?));
        }
        let updated = board.clone();
        if !children.is_empty() {
            for (link, request) in parent.iter().chain(&requests) {
                let probe = ProjectUnbind { check_only: true, ..request.clone() };
                rpc(link, "remote.project_unbind", json!(probe))?;
            }
        }
        // The child's own core is disposable. Preflight every outbox and
        // session before stopping any container. Preserve each review even
        // if a subsequent sibling or the parent fails.
        for child in &children {
            self.end_remote(app, *child, None).map_err(|e| e.message)?;
        }
        if let Some((link, request)) = parent {
            rpc(&link, "remote.project_unbind", json!(request))?;
        }
        map.sandboxes = self.boards.lock().unwrap().map.clone()?.sandboxes;
        if !map.projects.iter().any(|board| board.member(target).is_some()) {
            map.machines.remove(&target);
        }
        self.save_map(&map)?;
        self.emit_environments(app)?;
        membership_changed(app);
        self.bind_online(&updated)?;
        self.project_membership()
    }

    pub(in crate::targets) fn shared_settings(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let _edit = self.board_edit.lock().unwrap();
        let target = arg(args, "target")?;
        let id = serde_json::from_value(args["project_id"].clone()).map_err(|_| "Choose an open project.")?;
        let map = self.boards.lock().unwrap().map.clone()?;
        let board = map.lookup(target, id);
        let (target, id) = board.and_then(|b| b.member(b.owner)).map_or((target, id), |m| (m.target, m.project_id));
        let link = self.board_link(target).map_err(|e| e.message)?;
        let settings = rpc(&link, "settings.shared", json!({"project_id":id,"set":args["set"]}))?;
        if !args["set"].is_null() {
            membership_changed(app);
            if let Some(board) = board {
                self.sync_policy(board, &settings)?;
            }
        }
        Ok(settings)
    }

    fn sync_policy(&self, board: &ProjectBoard, settings: &Value) -> Result<(), String> {
        let mut sent = HashSet::from([board.owner]);
        for m in &board.members {
            if sent.insert(m.target) {
                if let Ok(link) = self.board_link(m.target) {
                    rpc(&link, "settings.shared", json!({"project_id":m.project_id,"set":settings}))?;
                }
            }
        }
        Ok(())
    }

    pub(super) fn bind_online(&self, board: &ProjectBoard) -> Result<(), String> {
        for m in &board.members {
            if let Ok(link) = self.board_link(m.target) {
                let bind = self.boards.lock().unwrap().map.as_ref().map_err(Clone::clone)?.rebind(board, m);
                rpc(&link, "remote.project_bind", json!(bind))?;
                // Prime has no acknowledgement. Retire a saved discard only
                // after this synchronous rebind succeeds, under board_edit.
                if !bind.discard_waiting.is_empty() {
                    let mut map = self.boards.lock().unwrap().map.clone()?;
                    map.discards.retain(|d| !d.matches(board, m.target));
                    self.save_map(&map)?;
                }
            }
        }
        if let (Some(m), Ok(link)) = (board.member(board.owner), self.board_link(board.owner)) {
            let settings = rpc(&link, "settings.shared", json!({"project_id":m.project_id}))?;
            self.sync_policy(board, &settings)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_members_learn_their_connection_and_only_the_same_route_restores_their_id() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let mut store = store::Store::load(data).unwrap();
        let hop = |name: &str| Hop::Ssh { host: name.into() };
        let hops = vec![hop("jump"), hop("dev")];
        let id = store.add(data, "devbox".into(), hops.clone()).unwrap();
        let member = |target, folder: &str| Member { target, project_id: ProjectId::mint(), checkout: folder.into() };
        let owner = member(Uuid::nil(), "/work");
        let mut map = Mapping::load(data).unwrap();
        map.link(owner.clone(), member(id, "/first")).unwrap();
        map.link(owner.clone(), member(id, "/second")).unwrap();
        map.save(data).unwrap();
        let mut hub = Hub::load(data);
        assert!(hub.before_forget(data, &store, owner.target).is_err());
        assert_eq!(hub.map.as_ref().unwrap().machines[&id].name, "devbox");
        assert_eq!(hub.returning(&store, &hops).unwrap(), None);
        store.update(data, id, "renamed".into(), hops.clone()).unwrap();
        hub.before_forget(data, &store, id).unwrap();
        store.remove(data, id).unwrap();
        let hub = Hub::load(data);
        assert_eq!(hub.returning(&store, &[hop("dev")]).unwrap(), None);
        assert_eq!(hub.returning(&store, &[hop("dev"), hop("jump")]).unwrap(), None);
        assert_eq!(hub.map.as_ref().unwrap().machines[&id].name, "renamed");
        assert_eq!(hub.map.as_ref().unwrap().projects, map.projects);
        let returning = hub.returning(&store, &hops).unwrap();
        assert_eq!(store.add_connection(data, "back".into(), hops, returning).unwrap(), id);
        let manager = Manager::new(data.into());
        let members = manager.project_membership().unwrap();
        for row in &members["projects"][0]["members"].as_array().unwrap()[1..] {
            assert_eq!(row["target"], json!(id));
            assert_eq!(row["connection"]["name"], "back");
            assert_eq!(row["connection"]["hops"][1]["host"], "dev");
        }
    }

    #[test]
    fn old_links_accept_more_folders_and_removal_selects_only_the_requested_places() {
        let dir = tempfile::tempdir().unwrap();
        let remote = Uuid::new_v4();
        let member =
            |target, checkout: &str| Member { target, project_id: ProjectId::mint(), checkout: checkout.into() };
        let owner = member(Uuid::nil(), "/work");
        let primary = member(remote, "/work");
        let bench = member(remote, "/bench");
        let local = member(Uuid::nil(), "/bench");
        let mut map = Mapping::load(dir.path()).unwrap();
        map.projects.push(ProjectBoard {
            project: Uuid::new_v4(),
            epoch: 1,
            owner: owner.target,
            members: vec![owner.clone(), primary.clone()],
        });
        map.save(dir.path()).unwrap();
        let mut map = Mapping::load(dir.path()).unwrap();
        map.link(owner.clone(), bench.clone()).unwrap();
        let board = map.link(bench.clone(), local.clone()).unwrap();
        assert_eq!(board.member(board.owner), Some(&owner));
        assert_eq!(map.link(owner.clone(), bench.clone()).unwrap(), board);
        assert!(map.link(owner.clone(), member(remote, "/bench")).is_err());
        assert!(map.link(member(Uuid::nil(), "/other"), bench.clone()).is_err());
        assert_eq!(map.projects, vec![board]);
        map.save(dir.path()).unwrap();
        let mut map = Mapping::load(dir.path()).unwrap();
        assert!(store::can_remove(dir.path(), remote).is_err());
        assert_eq!(map.lookup(remote, bench.project_id), map.lookup(owner.target, owner.project_id));
        assert!(map.lookup(remote, local.project_id).is_none());
        let board = &mut map.projects[0];
        assert!(removal(board, owner.target, None).is_err());
        assert!(removal(board, owner.target, Some(owner.project_id)).is_err());
        assert_eq!(
            removal(&mut board.clone(), remote, None).unwrap().folders,
            vec![primary.project_id, bench.project_id]
        );
        assert_eq!(removal(board, remote, Some(primary.project_id)).unwrap().folders, vec![primary.project_id]);
        assert_eq!(board.members, vec![owner, bench, local]);
    }
}
