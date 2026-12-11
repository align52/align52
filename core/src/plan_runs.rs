use crate::calls::{Caller, Cx};
use crate::{effects, questions, serve::Core};
use align52_proto::*;
use std::collections::{HashMap, HashSet};
use std::path::Path;
pub const STANDING: &str = "Before building an interface, states, flow, schema, API or anything with alternatives, show the decision in pieces with `align52 show <file>`. Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look. Once the person has decided which direction or approved a draft, run `align52 chosen <name> \"…\"` before building it, and `align52 built <name>` after. List decisions with `align52 read` or read one with `align52 read <name>`. Confirm unchanged anchors with `align52 still-true <name>`. Move superseded agent pages or pieces to the idea bin with `align52 bin <name>… [--why \"…\"]`. Note a decision on a page or piece with `align52 note <name> \"…\"`; `align52 read` lists notes with what they are on, and your own notes change with `align52 note <note> \"…\"` and leave with `align52 bin <note>`. Use `--run` only when the still cannot show what the page is for. Run `align52 --help` for the seven command forms.";
pub const CLAUDE_BOARD: &str = "Put project pictures and pages on the board with `align52 show`, not in an artifact, unless asked for an artifact by name.";

pub fn standing(areas: &[String]) -> String {
    let names = if areas.is_empty() {
        "none yet".into()
    } else {
        areas.join(", ")
    };
    format!("{STANDING} Existing areas: {names}.")
}

pub fn standing_for(file: &str, areas: &[String]) -> String {
    let names = if areas.is_empty() {
        "none yet".into()
    } else {
        areas.join(", ")
    };
    if file == "CLAUDE.md" {
        format!("{STANDING} {CLAUDE_BOARD} Existing areas: {names}.")
    } else {
        format!("{STANDING} Existing areas: {names}.")
    }
}

#[derive(Default)]
pub struct Runs {
    pub(crate) page_turns: crate::plan::pages::turns::Turns,
    pub(crate) person_started: HashSet<SessionId>,
    pub(crate) board_spoken: HashSet<SessionId>,
    adopted_briefs: HashMap<SessionId, String>,
}
impl Runs {
    pub fn forget(&mut self, id: SessionId) {
        self.page_turns.forget(id);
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
            "The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run."
        }
        Err(e) => {
            crate::serve::say(format_args!("Project instructions: {}", e.message));
            ""
        }
        _ => "",
    }
}

fn prepare_folder(core: &mut Core, project: ProjectId, cwd: &Path) -> Result<bool, Error> {
    let runner = core.boards.runner(project);
    let (project, options) = effects::read(core, |tx| {
        Ok((tx.project(project)?, tx.plan_settings(project)?))
    })?;
    if let Some(project) = project.filter(|p| p.kind == ProjectKind::Folder) {
        let root = Path::new(&project.folder);
        if let Some(checkout) = crate::plan::pages::turns::checkout(root, cwd) {
            if runner {
                crate::plan::folder_lock(checkout, crate::project_guide::install)?;
                return Ok(options.agents_md);
            }
            crate::plan::with_lock(checkout, |dir| {
                crate::project_guide::install(dir)?;
                let areas = if options.agents_md {
                    Some(crate::plan::pages::index(root)?.areas)
                } else {
                    None
                };
                crate::plan::Plan::write_block(dir, areas.as_deref())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_blocks_match_each_dialect_upgrade_and_remove_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(STANDING.contains(crate::roles::pages::VISUAL));
        assert!(!STANDING.contains(CLAUDE_BOARD));
        let areas = vec!["data-model".into(), "main-screen".into()];
        let shared = standing(&areas);
        let claude = standing_for("CLAUDE.md", &areas);
        assert_eq!(standing_for("AGENTS.md", &areas), shared);
        assert_eq!(standing_for("AGENTS.override.md", &areas), shared);
        assert!(claude.contains(STANDING) && claude.contains(CLAUDE_BOARD));
        assert!(claude.ends_with("Existing areas: data-model, main-screen."));

        std::fs::write(
            root.join("AGENTS.md"),
            "Owner note.\n<!-- align52:project -->\nold block\n<!-- /align52:project -->\n",
        )
        .unwrap();
        std::fs::write(root.join("AGENTS.override.md"), "Override note.\n").unwrap();
        std::fs::write(root.join("CLAUDE.md"), "Claude note.\n").unwrap();

        crate::plan::Plan::write_block(root, Some(&areas)).unwrap();
        let agents_md = std::fs::read_to_string(root.join("AGENTS.md")).unwrap();
        let override_md = std::fs::read_to_string(root.join("AGENTS.override.md")).unwrap();
        let claude_md = std::fs::read_to_string(root.join("CLAUDE.md")).unwrap();
        assert_eq!(
            agents_md,
            format!("Owner note.\n<!-- align52:project -->\n{shared}\n<!-- /align52:project -->\n")
        );
        assert_eq!(
            override_md,
            format!(
                "Override note.\n<!-- align52:project -->\n{shared}\n<!-- /align52:project -->\n"
            )
        );
        assert_eq!(
            claude_md,
            format!(
                "Claude note.\n<!-- align52:project -->\n{claude}\n<!-- /align52:project -->\n"
            )
        );
        assert!(!agents_md.contains("artifact"));
        assert!(!override_md.contains("artifact"));

        crate::plan::Plan::write_block(root, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("AGENTS.md")).unwrap(),
            "Owner note.\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("AGENTS.override.md")).unwrap(),
            "Override note.\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("CLAUDE.md")).unwrap(),
            "Claude note.\n"
        );
    }
}
