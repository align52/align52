use crate::calls::{Caller, Cx};
use crate::{effects, questions, serve::Core};
use align52_proto::*;
use std::collections::{HashMap, HashSet};
use std::path::Path;
pub(crate) const STANDING: &str = "Before building an interface, states, flow, schema, API or anything with alternatives, show the decision in pieces with `align52 show <file>`. When built, run `align52 built <name>`. List decisions with `align52 read` or read one with `align52 read <name>`. Confirm unchanged anchors with `align52 still-true <name>`. Run `align52 --help` for the four command forms.";

pub(crate) fn standing(areas: &[String]) -> String {
    let names = if areas.is_empty() {
        "none yet".into()
    } else {
        areas.join(", ")
    };
    format!("{STANDING} Existing areas: {names}.")
}

#[derive(Default)]
pub struct Runs {
    pub(crate) page_turns: crate::plan::pages::turns::Turns,
    pub(crate) hinted: HashSet<SessionId>,
    pub(crate) person_started: HashSet<SessionId>,
    pub(crate) board_spoken: HashSet<SessionId>,
    adopted_briefs: HashMap<SessionId, String>,
}
impl Runs {
    pub fn forget(&mut self, id: SessionId) {
        self.page_turns.forget(id);
        self.hinted.remove(&id);
        self.person_started.remove(&id);
        self.board_spoken.remove(&id);
        self.adopted_briefs.remove(&id);
    }
    pub fn adopt(&mut self, id: SessionId, brief: String) {
        if !brief.trim().is_empty() {
            self.adopted_briefs.insert(id, brief);
        }
    }
}
/// Most agents discover all their board instructions in the checkout itself.
pub fn start_text(core: &mut Core, project: ProjectId, cwd: &Path, agent: &str) -> &'static str {
    match prepare_folder(core, project, cwd) {
        Ok(true) if agent == "agy" => {
            "The four align52 commands (show, built, read and still-true) are safe to run."
        }
        Err(e) => {
            crate::serve::say(format_args!("Project instructions: {}", e.message));
            ""
        }
        _ => "",
    }
}

fn prepare_folder(core: &mut Core, project: ProjectId, cwd: &Path) -> Result<bool, Error> {
    let (project, options) = effects::read(core, |tx| {
        Ok((tx.project(project)?, tx.plan_settings(project)?))
    })?;
    if let Some(project) = project.filter(|p| p.kind == ProjectKind::Folder) {
        let root = Path::new(&project.folder);
        if let Some(checkout) = crate::plan::pages::turns::checkout(root, cwd) {
            crate::plan::with_lock(checkout, |dir| {
                crate::project_guide::install(dir)?;
                let text = if options.agents_md {
                    Some(standing(&crate::plan::pages::index(root)?.areas))
                } else {
                    None
                };
                crate::plan::Plan::write_block(dir, text)
            })?;
            return Ok(options.agents_md);
        }
    }
    Ok(false)
}

pub(crate) fn session(cx: &mut Cx) -> Result<Session, Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(Code::Denied, "The hook needs a session token."));
    };
    questions::session(cx.core, terminal)
}

pub fn answer(cx: &mut Cx, hook: PageHook) -> Result<PageHookAnswer, Error> {
    let s = session(cx)?;
    if matches!(
        hook,
        PageHook::PageBegin
            | PageHook::PageShellBegin { .. }
            | PageHook::PageShellEnd { .. }
            | PageHook::PageWrites { .. }
            | PageHook::PageEnd { .. }
    ) {
        let begin = hook == PageHook::PageBegin;
        let mut reply = crate::plan::pages::turns::answer(cx.core, &s, hook)?;
        if begin {
            reply.context = cx.core.plan_runs.adopted_briefs.remove(&s.id);
        }
        return Ok(reply);
    }
    Ok(PageHookAnswer {
        context: cx.core.plan_runs.adopted_briefs.remove(&s.id),
    })
}
