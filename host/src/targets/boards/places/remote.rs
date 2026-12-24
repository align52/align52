//! Only the parent machine operates its runtime. A stopped sandbox keeps the
//! parent address for review, but has neither a live route nor a board place.
use super::*;
use align52_core::sandbox::{
    container::{name_prefix, runtime_program},
    SandboxState, SandboxSummary,
};
use align52_proto::{ManagePlaceSandbox, PlaceSandboxAction as Action, SandboxNetwork, StartPlaceSandbox};

#[derive(Clone, Serialize, Deserialize)]
pub(in crate::targets::boards) struct RemoteSandbox {
    pub(in crate::targets::boards) parent: Uuid,
    first: Member,
    // This checkout belongs to the parent machine, not the board owner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<ProjectId>,
    pub(super) target: Uuid,
    folder: ProjectId,
    image: String,
    network: SandboxNetwork,
    agent: Option<String>,
    // Reserved before sending the request, in case the start reply is lost.
    summary: Option<SandboxSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    signing_in: Option<SignIn>,
}

// A menu that did not finish its sign-in is cancelled on reconnect. A
// window label is meaningful only during this run of the app.
#[derive(Clone, Serialize, Deserialize)]
struct SignIn {
    #[serde(skip)]
    page: Option<String>,
}

impl RemoteSandbox {
    pub(super) fn new(
        parent: Uuid,
        first: Member,
        source: Option<ProjectId>,
        image: String,
        network: SandboxNetwork,
        agent: Option<String>,
    ) -> Self {
        Self {
            parent,
            first,
            source,
            target: Uuid::new_v4(),
            folder: ProjectId::mint(),
            image,
            network,
            agent,
            summary: None,
            signing_in: None,
        }
    }

    fn on_reconnect(&self) -> Action {
        if self.signing_in.as_ref().is_some_and(|s| s.page.is_none()) {
            Action::CancelSignIn
        } else {
            Action::Read
        }
    }

    fn sign_in(&mut self, page: &str, name: &str) -> Result<(), Error> {
        if self.agent.is_none() || self.summary.as_ref().is_none_or(|s| s.state != SandboxState::Running) {
            return Err(Error::new(Code::Invalid, "Choose a running agent sandbox."));
        }
        let owner = self.signing_in.as_ref().and_then(|s| s.page.as_deref());
        if owner.is_some_and(|owner| owner != page) {
            return Err(Error::new(Code::Busy, "Another window is signing in."));
        }
        self.signing_in = match name {
            "host.sandbox_signin_own" => Some(SignIn { page: Some(page.into()) }),
            "host.sandbox_signin_done" if owner.is_some() => None,
            "host.sandbox_signin_leave" if owner.is_some() => Some(SignIn { page: None }),
            _ => return Err(Error::new(Code::Denied, "Choose this window’s sign-in.")),
        };
        Ok(())
    }

    fn start(&self) -> StartPlaceSandbox {
        StartPlaceSandbox {
            id: self.target,
            project_id: self.first.project_id,
            source: self.source,
            image: self.image.clone(),
            network: self.network,
            agent: self.agent.clone(),
        }
    }

    fn check(&self, summary: &SandboxSummary) -> Result<(), String> {
        let hex = self.target.simple().to_string();
        if summary.id != self.target
            || summary.project_id != self.first.project_id
            || summary.container != format!("{}{}", name_prefix(), &hex[hex.len() - 12..])
            || self
                .summary
                .as_ref()
                .is_some_and(|last| runtime_program(last.runtime) != runtime_program(summary.runtime))
            || summary.agent != self.agent
            || summary.image != self.image
            || summary.network != self.network
        {
            return Err("The machine returned a different sandbox.".into());
        }
        Ok(())
    }

    fn hops(mut parent: Vec<Hop>, summary: &SandboxSummary) -> Vec<Hop> {
        parent.push(Hop::Docker { runtime: summary.runtime, container: summary.container.clone() });
        parent
    }

    fn route(&self, saved: &store::Store) -> Option<SandboxTarget> {
        let summary = self.summary.as_ref()?;
        self.check(summary).ok()?;
        if summary.state != SandboxState::Running
            || self.target.is_nil()
            || self.parent.is_nil()
            || saved.environments.iter().any(|t| t.id == self.target)
        {
            return None;
        }
        let parent = saved.environments.iter().find(|t| t.id == self.parent)?;
        let hops = Self::hops(parent.hops.clone(), summary);
        store::validate("Sandbox", &hops).ok()?;
        Some(SandboxTarget {
            parent: self.parent,
            source: self.source,
            project_id: self.first.project_id,
            agent: self.agent.clone(),
            started_here: false,
            target: Target { id: self.target, name: "Sandbox".into(), hops },
            image: self.image.clone(),
            network: self.network,
        })
    }

    fn request(&self, link: &Link, action: Action) -> Result<Value, Error> {
        let manage = ManagePlaceSandbox { id: self.target, project_id: self.first.project_id, action };
        match timed_call(link, "remote.place_sandbox", json!({"manage":manage}), Duration::from_secs(240)) {
            Outcome::Ok(v) => {
                let mut result = v.get("result").cloned().ok_or_else(invalid_reply)?;
                if result["sandbox"].is_object() {
                    result["sandbox"]["sandbox_machine"] = json!(self.parent);
                }
                Ok(result)
            }
            Outcome::Err(e) => Err(e),
        }
    }
}

fn invalid_reply() -> Error {
    Error::new(Code::Failed, "The machine did not return this sandbox.")
}

fn read_diff(mut read: impl FnMut(u32) -> Result<Value, Error>) -> Result<Value, Error> {
    let mut text = String::new();
    let mut digest = None;
    loop {
        let reply = read(text.len() as u32)?;
        let part = reply["part"].as_str().filter(|s| !s.is_empty()).ok_or_else(invalid_reply)?;
        if reply["digest"].is_null() || digest.as_ref().is_some_and(|d| d != &reply["digest"]) {
            return Err(Error::new(Code::Conflict, "The sandbox changed during review. Read the diff again."));
        }
        digest = Some(reply["digest"].clone());
        if text.len() + part.len() > 64 << 20 {
            return Err(Error::new(Code::Failed, "The sandbox review is too large."));
        }
        text.push_str(part);
        if !reply["more"].as_bool().ok_or_else(invalid_reply)? {
            return serde_json::from_str(&text).map_err(|_| invalid_reply());
        }
    }
}

impl Hub {
    pub(in crate::targets) fn sandboxes(&self, saved: &Result<store::Store, String>) -> BTreeMap<Uuid, SandboxTarget> {
        self.map
            .iter()
            .flat_map(|map| map.sandboxes.iter())
            .filter_map(|s| Some((s.target, s.route(saved.as_ref().ok()?)?)))
            .collect()
    }
}

impl Mapping {
    fn remote(&self, id: Uuid) -> Option<&RemoteSandbox> {
        self.sandboxes.iter().find(|s| s.target == id)
    }

    // Change the review and the membership in the same durable write.
    fn observe(&mut self, id: Uuid, next: Option<SandboxSummary>) -> Result<Option<ProjectBoard>, String> {
        let sb = self.remote(id).ok_or("Choose a sandbox.")?.clone();
        if let Some(summary) = &next {
            sb.check(summary)?;
        }
        let running = next.as_ref().is_some_and(|s| s.state == SandboxState::Running);
        let mut changed = None;
        if running {
            if self.lookup(id, sb.folder).is_none() {
                changed =
                    Some(self.link(sb.first, Member { target: id, project_id: sb.folder, checkout: "/work".into() })?);
            }
        } else if let Some(board) = self.projects.iter_mut().find(|b| b.member(id).is_some()) {
            removal(board, id, None)?;
            changed = Some(board.clone());
        }
        if let Some(mut summary) = next {
            summary.sandbox_machine = Some(sb.parent);
            let saved = self.sandboxes.iter_mut().find(|s| s.target == id).unwrap();
            saved.summary = Some(summary);
            if !running {
                saved.signing_in = None;
            }
        } else {
            self.sandboxes.retain(|s| s.target != id);
        }
        Ok(changed)
    }
}

impl Manager {
    pub(crate) fn remote_summaries(&self) -> Vec<SandboxSummary> {
        self.boards
            .lock()
            .unwrap()
            .map
            .iter()
            .flat_map(|m| m.sandboxes.iter())
            .filter_map(|s| s.summary.clone())
            .collect()
    }

    fn remote(&self, id: Uuid) -> Option<RemoteSandbox> {
        self.boards.lock().unwrap().map.as_ref().ok()?.remote(id).cloned()
    }

    pub(super) fn start_remote(
        self: &Arc<Self>,
        app: &AppHandle,
        page: &str,
        sb: RemoteSandbox,
    ) -> Result<Value, String> {
        let link = self.link(sb.parent)?;
        {
            let _edit = self.board_edit.lock().unwrap();
            let mut map = self.boards.lock().unwrap().map.clone()?;
            // Validate membership before asking the machine to make anything.
            let mut check = map.clone();
            check.link(
                sb.first.clone(),
                Member { target: sb.target, project_id: sb.folder, checkout: "/work".into() },
            )?;
            map.sandboxes.push(sb.clone());
            self.save_map(&map)?;
        }
        let request = json!({"start":sb.start()});
        // A first agent fill can take up to ten minutes after the image pull.
        let reply = timed_call(&link, "remote.place_sandbox", request, Duration::from_secs(1200));
        let _edit = self.board_edit.lock().unwrap();
        let reply = match reply {
            Outcome::Ok(reply) => reply,
            Outcome::Err(e) => {
                // A disconnected machine may still be completing the start.
                if e.code != Code::Gone {
                    let mut map = self.boards.lock().unwrap().map.clone()?;
                    map.sandboxes.retain(|s| s.target != sb.target || s.summary.is_some());
                    self.save_map(&map)?;
                }
                return Err(e.message);
            }
        };
        let result = &reply["result"];
        self.observe_remote(app, sb.target, result, true).map_err(|e| e.message)?;
        self.connect(app, page, sb.target, false, false)?;
        let notices =
            crate::sandbox::start_notices(sb.agent.as_deref(), result["made"] == true, result["busy"].as_str());
        Ok(json!({"sandbox":sb.target,"runtime":reply["runtime"],"warning":result["warning"],
            "signin_kept":notices["signin_kept"],"signin_busy":notices["signin_busy"],"signin_busy_why":notices["signin_busy_why"]}))
    }

    // Call with board_edit held. An environment's answer cannot choose the
    // agent for which this host will accept a sealed sign-in callback.
    fn observe_remote(&self, app: &AppHandle, id: Uuid, result: &Value, started: bool) -> Result<(), Error> {
        let next: Option<SandboxSummary> =
            serde_json::from_value(result.get("sandbox").ok_or_else(invalid_reply)?.clone())
                .map_err(|_| invalid_reply())?;
        let running = next.as_ref().is_some_and(|s| s.state == SandboxState::Running);
        if started && !running {
            return Err(invalid_reply());
        }
        let mut map = self.boards.lock().unwrap().map.clone()?;
        let changed = map.observe(id, next)?;
        let route = if running && (started || !self.is_sandbox(id)) {
            let state = self.inner.lock().unwrap();
            let mut route =
                map.remote(id).and_then(|sb| sb.route(state.saved.as_ref().ok()?)).ok_or_else(invalid_reply)?;
            route.started_here = started;
            Some(route)
        } else {
            None
        };
        self.save_map(&map)?;
        if let Some(route) = route {
            self.inner.lock().unwrap().sandboxes.insert(id, route);
        }
        if !running && self.is_sandbox(id) {
            self.unregister_sandbox(app, id);
        }
        if let Some(board) = changed {
            self.emit_environments(app)?;
            membership_changed(app);
            self.bind_online(&board)?;
        }
        app.state::<Host>().sandboxes.emit(app);
        Ok(())
    }

    pub(in crate::targets::boards) fn recover_sandboxes(&self, app: &AppHandle, parent: Uuid) {
        let Ok(map) = self.boards.lock().unwrap().map.clone() else { return };
        let Ok(link) = self.board_link(parent) else { return };
        for sb in map.sandboxes.iter().filter(|s| s.parent == parent) {
            if let Ok(result) = sb.request(&link, sb.on_reconnect()) {
                let _ = self.observe_remote(app, sb.target, &result, false);
            }
        }
    }

    pub(crate) fn remote_signin(
        &self,
        app: &AppHandle,
        page: &str,
        id: Uuid,
        name: &str,
    ) -> Option<Result<Value, Error>> {
        self.remote(id)?;
        Some((|| {
            let _edit = self.board_edit.lock().unwrap();
            let mut map = self.boards.lock().unwrap().map.clone()?;
            let sb = map.sandboxes.iter_mut().find(|s| s.target == id).ok_or_else(invalid_reply)?;
            sb.sign_in(page, name)?;
            self.save_map(&map)?;
            if name == "host.sandbox_signin_leave" {
                let sb = map.remote(id).ok_or_else(invalid_reply)?;
                let link = self.board_link(sb.parent)?;
                let result = sb.request(&link, Action::CancelSignIn)?;
                self.observe_remote(app, id, &result, false)?;
            }
            Ok(json!({}))
        })())
    }

    pub(crate) fn leave_remote_signins(self: &Arc<Self>, app: &AppHandle, page: &str) {
        let ids: Vec<_> = self
            .boards
            .lock()
            .unwrap()
            .map
            .iter()
            .flat_map(|m| &m.sandboxes)
            .filter(|s| s.signing_in.as_ref().and_then(|s| s.page.as_deref()) == Some(page))
            .map(|s| s.target)
            .collect();
        if ids.is_empty() {
            return;
        }
        let (me, app, page) = (self.clone(), app.clone(), page.to_owned());
        std::thread::spawn(move || {
            for id in ids {
                let _ = me.remote_signin(&app, &page, id, "host.sandbox_signin_leave");
            }
        });
    }

    pub(super) fn end_remote(&self, app: &AppHandle, id: Uuid, title: Option<String>) -> Result<Value, Error> {
        let sb = self.remote(id).ok_or_else(invalid_reply)?;
        let link = self.board_link(sb.parent)?;
        if let Some(folder) = self.sandbox_folder(id) {
            let map = self.boards.lock().unwrap().map.clone()?;
            let board = map.lookup(id, folder).ok_or_else(invalid_reply)?;
            if board.owner == id || map.transfers.iter().any(|t| t.movement.project == board.project) {
                return Err(Error::new(Code::Busy, "Transfer the board first."));
            }
            if !self.online(id) {
                // A failed connection says nothing about pending board edits.
                // Only the parent can confirm a stop outside the window.
                let current = sb.request(&link, Action::Read)?;
                if current["sandbox"]["state"] == "running" {
                    return Err(Error::new(Code::Busy, "Reconnect the sandbox first."));
                }
                self.observe_remote(app, id, &current, false)?;
                return Ok(current);
            }
            let edits = self.board_pending(&json!({"target":id,"project_id":folder}))?;
            if !edits.as_array().is_some_and(Vec::is_empty) {
                return Err(Error::new(Code::Busy, "Send pending board changes first."));
            }
            crate::sandbox::keep_project_usage(app, id, sb.first.project_id);
        }
        let result = sb.request(&link, Action::End { title })?;
        self.observe_remote(app, id, &result, false)?;
        Ok(result)
    }

    pub(crate) fn remote_sandbox_call(
        &self,
        app: &AppHandle,
        id: Uuid,
        name: &str,
        args: &Value,
    ) -> Option<Result<Value, Error>> {
        let sb = self.remote(id)?;
        Some((|| {
            let link = self.board_link(sb.parent)?;
            let title = args["title"].as_str().map(str::to_owned);
            if name == "host.sandbox_diff" {
                let path = args["path"].as_str().map(str::to_owned);
                let mut result = read_diff(|offset| sb.request(&link, Action::Diff { path: path.clone(), offset }))?;
                let summary = serde_json::from_value(result["sandbox"].clone()).map_err(|_| invalid_reply())?;
                sb.check(&summary)?;
                result["sandbox"]["sandbox_machine"] = json!(sb.parent);
                return Ok(result);
            }
            let _edit = self.board_edit.lock().unwrap();
            let action = match name {
                "host.sandbox_end" => return self.end_remote(app, id, title),
                "host.sandbox_title" => Action::Title { title: title.ok_or_else(invalid_reply)? },
                "host.sandbox_settle" => Action::Settle { keep: args["keep"].as_bool().ok_or_else(invalid_reply)? },
                "host.sandbox_list" => {
                    if !args["project_id"].is_null() && args["project_id"] != json!(sb.first.project_id) {
                        return Ok(json!({"sandboxes":[]}));
                    }
                    let result = sb.request(&link, Action::Read)?;
                    let summary: Option<SandboxSummary> =
                        serde_json::from_value(result["sandbox"].clone()).map_err(|_| invalid_reply())?;
                    if summary.as_ref().is_none_or(|s| s.state != SandboxState::Running) {
                        self.observe_remote(app, id, &result, false)?;
                    }
                    if let Some(s) = &summary {
                        sb.check(s)?;
                    }
                    let summaries: Vec<_> = summary.into_iter().collect();
                    return Ok(json!({"sandboxes":summaries}));
                }
                _ => return Err(Error::new(Code::Denied, "Choose a sandbox on this computer.")),
            };
            let result = sb.request(&link, action).inspect_err(|_| {
                if name == "host.sandbox_settle" {
                    if let Ok(current) = sb.request(&link, Action::Read) {
                        let _ = self.observe_remote(app, id, &current, false);
                    }
                }
            })?;
            self.observe_remote(app, id, &result, false)?;
            Ok(result)
        })())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(parent: Uuid) -> RemoteSandbox {
        RemoteSandbox::new(
            parent,
            Member { target: Uuid::nil(), project_id: ProjectId::mint(), checkout: "/src".into() },
            None,
            "debian:bookworm".into(),
            SandboxNetwork::Providers,
            Some("codex".into()),
        )
    }

    fn summary(sb: &RemoteSandbox, state: SandboxState) -> SandboxSummary {
        serde_json::from_value(json!({
            "id":sb.target, "project_id":sb.first.project_id, "project_name":"tapped", "state":state,
            "name":"try upgrade", "image":sb.image, "runtime":"docker", "agent":sb.agent,
            "network":sb.network, "network_label":"Model providers",
            "container":format!("{}{}", name_prefix(), &sb.target.simple().to_string()[20..]),
            "branch":"sandbox", "destination":"bench", "left_out":false,
            "files":1, "insertions":1, "deletions":0, "created":1
        }))
        .unwrap()
    }

    #[test]
    fn only_a_running_copy_routes_to_work_and_review_survives_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let mut saved = store::Store::load(data).unwrap();
        let parent = saved.add(data, "devbox".into(), vec![Hop::Ssh { host: "sam@devbox".into() }]).unwrap();
        let sb = sandbox(parent);
        let id = sb.target;
        let mut map = Mapping::load(data).unwrap();
        map.sandboxes.push(sb.clone());
        map.save(data).unwrap();
        assert!(store::can_remove(data, parent).is_err());
        assert!(!Manager::new(data.into()).is_sandbox(id));
        let running = summary(&sb, SandboxState::Running);
        let board = map.observe(id, Some(running.clone())).unwrap().unwrap();
        assert_eq!(board.owner, sb.first.target);
        assert_eq!(board.member(id).unwrap().checkout, "/work");
        assert_ne!(sb.folder, sb.first.project_id);
        assert!(map.observe(id, Some(running.clone())).unwrap().is_none());
        map.save(data).unwrap();
        let manager = Manager::new(data.into());
        let list = manager.list().unwrap();
        let row = &list["environments"][1];
        assert_eq!(row["sandbox_machine"], json!(parent));
        assert_eq!(row["hops"][0]["host"], "sam@devbox");
        assert_eq!(row["hops"][1]["container"], running.container);
        assert_eq!(manager.sandbox_folder(id), Some(sb.folder));
        assert!(!map.remote(id).unwrap().route(&saved).unwrap().started_here);
        let mut start = align52_proto::Request {
            id: align52_proto::CallId(1),
            name: "thought.capture".into(),
            args: json!({"project_id":sb.folder,"agent":"test"}),
        };
        assert!(!manager.launch_frame(id, &mut start).unwrap());
        assert_eq!(start.name, "thought.capture");

        map.observe(id, Some(summary(&sb, SandboxState::AwaitingSettle))).unwrap();
        map.save(data).unwrap();
        let manager = Manager::new(data.into());
        assert!(!manager.is_sandbox(id));
        assert_eq!(manager.sandbox_folder(id), None);
        assert_eq!(manager.remote_summaries()[0].sandbox_machine, Some(parent));
        assert!(store::can_remove(data, parent).is_err());
        map.observe(id, None).unwrap();
        map.save(data).unwrap();
        assert!(Manager::new(data.into()).remote_summaries().is_empty());
        store::can_remove(data, parent).unwrap();
    }

    #[test]
    fn a_start_sends_only_machine_choices_and_rejects_another_route_or_policy() {
        let mut sb = sandbox(Uuid::new_v4());
        let source = ProjectId::mint();
        sb.source = Some(source);
        let sb: RemoteSandbox = serde_json::from_value(json!(sb)).unwrap();
        assert_eq!(
            json!(sb.start()),
            json!({
                "id":sb.target, "project_id":sb.first.project_id, "source":source,
                "network":"providers", "image":"debian:bookworm", "agent":"codex"
            })
        );
        let running = summary(&sb, SandboxState::Running);
        for (key, value) in [
            ("id", json!(Uuid::new_v4())),
            ("project_id", json!(source)),
            ("agent", json!("claude")),
            ("image", json!("alpine")),
            ("network", json!("none")),
            ("container", json!("other")),
        ] {
            let mut answer = json!(running);
            answer[key] = value;
            assert!(sb.check(&serde_json::from_value(answer).unwrap()).is_err(), "{key}");
        }
        let hops = RemoteSandbox::hops(vec![Hop::Wsl { distro: "Ubuntu".into() }], &running);
        let argv = align52_proto::target::compose(&hops, &["true".into()]).unwrap();
        assert_eq!(
            argv,
            ["wsl.exe", "--distribution", "Ubuntu", "--exec", "docker", "exec", "-i", "--", &running.container, "true"]
        );
    }

    #[test]
    fn only_a_sign_in_left_unfinished_is_cancelled_on_reconnect() {
        let mut sb = sandbox(Uuid::new_v4());
        sb.summary = Some(summary(&sb, SandboxState::Running));
        let reopen = |sb: &RemoteSandbox| serde_json::from_value::<RemoteSandbox>(json!(sb)).unwrap().on_reconnect();
        sb.sign_in("one", "host.sandbox_signin_own").unwrap();
        assert_eq!(sb.on_reconnect(), Action::Read);
        assert!(sb.sign_in("two", "host.sandbox_signin_leave").is_err());
        assert_eq!(reopen(&sb), Action::CancelSignIn);
        sb.sign_in("one", "host.sandbox_signin_done").unwrap();
        assert_eq!(reopen(&sb), Action::Read);
        assert!(sb.sign_in("one", "host.sandbox_signin_leave").is_err());
        sb.sign_in("one", "host.sandbox_signin_own").unwrap();
        sb.sign_in("one", "host.sandbox_signin_leave").unwrap();
        assert_eq!(sb.on_reconnect(), Action::CancelSignIn);
    }

    #[test]
    fn reviews_resume_on_byte_boundaries_and_never_combine_different_snapshots() {
        let head = "{\"path\":\"ä";
        let parts = |changed| {
            read_diff(|offset| {
                if offset == 0 {
                    return Ok(json!({"part":head,"digest":[1],"more":true}));
                }
                assert_eq!(offset as usize, head.len());
                Ok(json!({"part":"bc\"}","digest":[if changed {2} else {1}],"more":false}))
            })
        };
        assert_eq!(parts(false).unwrap()["path"], "äbc");
        assert_eq!(parts(true).unwrap_err().code, Code::Conflict);
    }
}
