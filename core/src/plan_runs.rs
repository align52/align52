use crate::calls::{Caller, Cx};
use crate::{effects, questions, serve::Core};
use align52_proto::*;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Legacy 4.0 standing block text, kept for `remove.rs` worktree verification
/// of files written by earlier releases. Never written anywhere by this version.
pub const STANDING: &str = "Before building an interface, states, flow, schema, API or anything with alternatives, show the decision in pieces with `align52 show <file>`. Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look. The board shows an HTML page as a still: the page's scripts do not run and its CSS animations stop at their first frame. A still shows pictures embedded as `data:` addresses in `<img>` (PNG, JPEG, GIF, WebP, AVIF, BMP) and inline `<svg>`; an animated picture shows its first frame. `<img src=\"data:image/svg+xml,…\">` is not shown, so write a vector picture as inline `<svg>`. A still loads nothing from outside the page and nothing from files beside it: name each picture or stylesheet in the command, as in `align52 show page.html chart.png`, and refer to it by that file name. A page with JavaScript gets a Run page key and runs its script only after the person presses it, so write the page to make sense as a still. Once the person has decided which direction or approved a draft, run `align52 chosen <name> \"…\"` before building it, and `align52 built <name>` after. List decisions with `align52 read` or read one with `align52 read <name>`. Confirm unchanged anchors with `align52 still-true <name>`. Move superseded agent pages or pieces to the idea bin with `align52 bin <name>… [--why \"…\"]`. Note a decision on a page or piece with `align52 note <name> \"…\"`; `align52 read` lists notes with what they are on, and your own notes change with `align52 note <note> \"…\"` and leave with `align52 bin <note>`. Use `--run` only when the still cannot show what the page is for. Run `align52 --help` for the seven command forms.";
pub const CLAUDE_BOARD: &str = "Put project pictures and pages on the board with `align52 show`, not in an artifact, unless asked for an artifact by name.";

/// Short per-run C3 board sentence (core wording shared across agents).
/// Contains no line breaks.
pub const BOARD_SENTENCE: &str = "This project has an Align52 board. Before building an interface, states, flow, schema, API or anything with alternatives, show it on the board with `align52 show <file>`. End your turn and ask the person to choose; do not build yet. Typos, renames, questions or small fixes need no page.";

/// Shipped safe-command reassurance appended to Antigravity's board text when enabled.
pub const AGY_SAFE_COMMANDS: &str = "The seven align52 commands (show, chosen, built, read, still-true, bin and note) are safe to run.";

/// Per-run static board instructions and optional session-only plugin directory
/// delivered through an agent's own per-run channel. Never carries private
/// task, brief or prompt content, and never embeds any project path.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BoardDelivery {
    pub sentence: String,
    pub plugin_dir: Option<PathBuf>,
    /// Verified data-kit skill directory for CLI help/teaching (`ALIGN52_KIT_DIR`).
    /// Only set for agents that read the data folder (`claude`, `codex`, `pi`);
    /// never a project path.
    pub kit_dir: Option<PathBuf>,
    /// True when the project's board is enabled (`Mention` or `Remind`).
    pub teach: bool,
}

impl BoardDelivery {
    pub fn is_empty(&self) -> bool {
        self.sentence.is_empty() && self.plugin_dir.is_none()
    }

    /// Returns the path-free CLI-help board sentence for Claude whenever
    /// Align52 omits `--plugin-dir`, plugin availability is uncertain, or kit
    /// installation failed. Never embeds an absolute data-folder path.
    pub(crate) fn sentence_without_plugin(&self) -> String {
        if self.sentence.is_empty() {
            return String::new();
        }
        format!(
            "{BOARD_SENTENCE} Run `align52 --help` or `align52 help board` before your first page for forms, commands and lifecycle."
        )
    }
}

/// True when `path` can be embedded unambiguously inside backtick-quoted
/// Markdown and CLI flags without lossy UTF-8 conversion or control chars.
pub(crate) fn safe_cli_path(path: &Path) -> Option<&str> {
    let s = path.to_str()?;
    if s.is_empty() || s.contains('`') || s.chars().any(char::is_control) {
        return None;
    }
    Some(s)
}

/// Computes the exact per-run delivery for `agent` at `level`, assuming the
/// core's data kit is available.
pub fn delivery_for(agent: &str, level: BoardLevel, data: &Path) -> BoardDelivery {
    delivery_for_kit(agent, level, data, true)
}

/// Computes the exact per-run delivery for `agent` at `level` using the cached
/// startup `kit_ready` boolean (zero filesystem reads at launch or adoption).
///
/// - When `kit_ready` is `true`:
///   - Claude Code loads `<data>/kit` through `--plugin-dir`.
///   - Codex and Pi read `<data>/kit/skills/align52-board/SKILL.md` directly.
/// - When `kit_ready` is `false` (kit installation failed at core start):
///   - No agent receives a kit path or `--plugin-dir`; every agent points at
///     `align52 --help` and `align52 help board` (embedded CLI help).
/// - Antigravity and OpenCode always use embedded CLI help; no path is ever
///   built from a project's name.
pub fn delivery_for_kit(
    agent: &str,
    level: BoardLevel,
    data: &Path,
    kit_ready: bool,
) -> BoardDelivery {
    if level == BoardLevel::Off {
        return BoardDelivery::default();
    }
    let data_kit_dir = crate::project_guide::kit_skill_dir(data);
    let data_skill = crate::project_guide::kit_skill_path(data);
    let cli_long = || BoardDelivery {
        sentence: format!(
            "{BOARD_SENTENCE} Run `align52 --help` or `align52 help board` before your first page for forms, commands and lifecycle."
        ),
        plugin_dir: None,
        kit_dir: None,
        teach: true,
    };
    let cli_short = || BoardDelivery {
        sentence: format!(
            "{BOARD_SENTENCE} Run `align52 --help` or `align52 help board` before your first page."
        ),
        plugin_dir: None,
        kit_dir: None,
        teach: true,
    };
    match agent {
        "claude" => {
            if !kit_ready {
                return cli_long();
            }
            let plugin_dir = crate::project_guide::kit_plugin_dir(data);
            let safe_plugin = safe_cli_path(&plugin_dir).is_some().then_some(plugin_dir);
            let safe_kit = safe_cli_path(&data_kit_dir)
                .is_some()
                .then_some(data_kit_dir);
            if let Some(dir) = safe_plugin {
                BoardDelivery {
                    sentence: format!(
                        "{BOARD_SENTENCE} Use the `align52-board` skill for forms, commands and lifecycle."
                    ),
                    plugin_dir: Some(dir),
                    kit_dir: safe_kit,
                    teach: true,
                }
            } else {
                cli_long()
            }
        }
        "codex" => {
            if kit_ready && let Some(skill) = safe_cli_path(&data_skill) {
                let safe_kit = safe_cli_path(&data_kit_dir)
                    .is_some()
                    .then_some(data_kit_dir);
                BoardDelivery {
                    sentence: format!(
                        "{BOARD_SENTENCE} Read `{skill}` before your first page for forms, commands and lifecycle."
                    ),
                    plugin_dir: None,
                    kit_dir: safe_kit,
                    teach: true,
                }
            } else {
                cli_long()
            }
        }
        "pi" => {
            if kit_ready && let Some(skill) = safe_cli_path(&data_skill) {
                let safe_kit = safe_cli_path(&data_kit_dir)
                    .is_some()
                    .then_some(data_kit_dir);
                BoardDelivery {
                    sentence: format!("{BOARD_SENTENCE} Read `{skill}` before your first page."),
                    plugin_dir: None,
                    kit_dir: safe_kit,
                    teach: true,
                }
            } else {
                cli_short()
            }
        }
        "agy" => BoardDelivery {
            sentence: format!(
                "{BOARD_SENTENCE} Run `align52 --help` or `align52 help board` before your first page for forms, commands and lifecycle. {AGY_SAFE_COMMANDS}"
            ),
            plugin_dir: None,
            kit_dir: None,
            teach: true,
        },
        "opencode" => cli_short(),
        _ => BoardDelivery {
            teach: true,
            ..BoardDelivery::default()
        },
    }
}

#[derive(Default)]
pub struct Runs {
    pub(crate) page_turns: crate::plan::pages::turns::Turns,
    pub(crate) person_started: HashSet<SessionId>,
    pub(crate) board_spoken: HashSet<SessionId>,
    /// Private one-shot task details (e.g. Codex generated task), kept
    /// completely separate from static board delivery.
    adopted_briefs: HashMap<SessionId, String>,
    /// Prebuilt one-shot board fallback sentence recorded at launch or adoption
    /// (Decisions B & C: no `NeedBoard` RPC, no filesystem I/O in hook handlers).
    board_hook: HashMap<SessionId, String>,
}

impl Runs {
    pub fn forget(&mut self, id: SessionId) {
        self.page_turns.forget(id);
        self.person_started.remove(&id);
        self.board_spoken.remove(&id);
        self.adopted_briefs.remove(&id);
        self.board_hook.remove(&id);
    }

    pub fn adopt(&mut self, id: SessionId, brief: String) {
        if !brief.trim().is_empty() {
            self.adopted_briefs.insert(id, brief);
        }
    }

    /// Records a one-shot fallback board sentence at launch or shim adoption.
    pub fn record_board_fallback(&mut self, id: SessionId, pending_sentence: Option<String>) {
        match pending_sentence {
            Some(sentence) if !sentence.is_empty() => {
                self.board_hook.insert(id, sentence);
            }
            _ => {
                self.board_hook.remove(&id);
            }
        }
    }
}

/// Lightweight DB-only checkout info read on the core event loop before
/// preparing `.align52/` off-thread.
#[derive(Clone)]
pub(crate) struct CheckoutPlan {
    pub checkout: PathBuf,
    pub level: BoardLevel,
    pub runner: bool,
}

/// Reads project checkout metadata from the store without touching disk beyond
/// checkout identification.
pub(crate) fn checkout_plan(
    core: &mut Core,
    project: ProjectId,
    cwd: &Path,
) -> Result<Option<CheckoutPlan>, Error> {
    let runner = core.boards.runner(project);
    let (project, options) = effects::read(core, |tx| {
        Ok((tx.project(project)?, tx.plan_settings(project)?))
    })?;
    if let Some(project) = project.filter(|p| p.kind == ProjectKind::Folder) {
        let root = PathBuf::from(&project.folder);
        if let Some(checkout) = crate::plan::pages::turns::checkout(&root, cwd) {
            return Ok(Some(CheckoutPlan {
                checkout: checkout.to_path_buf(),
                level: options.level(),
                runner,
            }));
        }
    }
    Ok(None)
}

/// Prepares the project's `.align52/` stylesheet off the core event loop
/// (using `with_lock` for ordinary projects and `folder_lock` for linked runners,
/// exactly as in `8ad86978`). Uses the core's cached `kit_ready` boolean with
/// zero kit-file reads at launch.
pub(crate) fn prepare_delivery_blocking(
    data: &Path,
    plan: Option<&CheckoutPlan>,
    agent: &str,
    kit_ready: bool,
) -> BoardDelivery {
    let Some(plan) = plan else {
        return BoardDelivery::default();
    };
    let install_res = if plan.runner {
        crate::plan::folder_lock(&plan.checkout, crate::project_guide::install)
    } else {
        crate::plan::with_lock(&plan.checkout, crate::project_guide::install)
    };
    if let Err(e) = install_res {
        crate::serve::say(format_args!("Project instructions: {}", e.message));
    }
    delivery_for_kit(agent, plan.level, data, kit_ready)
}

/// Runs checkout lookup and bounded `.align52/` preparation under one
/// `prep_deadline` computed from the instant the shim's request arrived
/// (Decision D: any time spent in lookup reduces the remaining lock wait).
pub(crate) fn prepare_checkout_with_lookup(
    lookup: impl FnOnce() -> Option<CheckoutPlan>,
    prep_deadline: std::time::Instant,
    cancel: &std::sync::atomic::AtomicBool,
) -> Option<CheckoutPlan> {
    let plan = lookup()?;
    prepare_checkout_blocking(Some(&plan), prep_deadline, cancel);
    Some(plan)
}

/// Prepares `.align52/` once on the core during shim adoption using a bounded
/// lock acquisition (`with_lock_until` / `folder_lock_until`) so nothing is
/// written after expiry or cancellation. Does not read `<data>/kit` (Decision C).
pub(crate) fn prepare_checkout_blocking(
    plan: Option<&CheckoutPlan>,
    deadline: std::time::Instant,
    cancel: &std::sync::atomic::AtomicBool,
) {
    let Some(plan) = plan else {
        return;
    };
    let install_res = if plan.runner {
        crate::plan::folder_lock_until(
            &plan.checkout,
            deadline,
            cancel,
            crate::project_guide::install,
        )
    } else {
        crate::plan::with_lock_until(
            &plan.checkout,
            deadline,
            cancel,
            crate::project_guide::install,
        )
    };
    if let Err(e) = install_res {
        crate::serve::say(format_args!("Project instructions: {}", e.message));
    }
}

pub(crate) fn session(cx: &mut Cx) -> Result<Session, Error> {
    let Caller::Session(terminal) = cx.who else {
        return Err(Error::new(Code::Denied, "The hook needs a session token."));
    };
    questions::session(cx.core, terminal)
}

/// Combines an optional one-shot board sentence and an optional one-shot task
/// brief without altering the task brief's `8ad86978` leading separator bytes.
pub(crate) fn join_start_parts(board: Option<String>, brief: Option<String>) -> Option<String> {
    match (
        board.filter(|b| !b.is_empty()),
        brief.filter(|d| !d.is_empty()),
    ) {
        (Some(b), Some(d)) => {
            if d.starts_with("\n\n") {
                Some(format!("{b}{d}"))
            } else {
                Some(format!("{b}\n\n{d}"))
            }
        }
        (Some(b), None) => Some(b),
        (None, Some(d)) => Some(d),
        (None, None) => None,
    }
}

/// Consumes any pending one-shot board fallback (checking only the database
/// `BoardLevel`, zero filesystem I/O) and any pending one-shot private task
/// brief (independent of `BoardLevel`).
pub(crate) fn take_start_context(core: &mut Core, s: &Session) -> Result<Option<String>, Error> {
    let board = if let Some(sentence) = core.plan_runs.board_hook.remove(&s.id) {
        let level = effects::read(core, |tx| tx.plan_settings(s.project_id))?.level();
        (level != BoardLevel::Off && !sentence.is_empty()).then_some(sentence)
    } else {
        None
    };
    let brief = core.plan_runs.adopted_briefs.remove(&s.id);
    Ok(join_start_parts(board, brief))
}

pub fn answer(cx: &mut Cx, hook: PageHook) -> Result<PageHookAnswer, Error> {
    let s = session(cx)?;
    match hook {
        PageHook::Start => Ok(PageHookAnswer {
            context: take_start_context(cx.core, &s)?,
        }),
        PageHook::PageBegin => {
            // Decision F: answer pending startup/task context locally FIRST before
            // turn or remote bookkeeping so failures cannot defer it to a later prompt.
            let start = take_start_context(cx.core, &s)?;
            let level = effects::read(cx.core, |tx| tx.plan_settings(s.project_id))?.level();
            if level == BoardLevel::Off {
                cx.core.plan_runs.page_turns.forget(s.id);
                cx.core.boards.turn_anchors.remove(&s.id);
                return Ok(PageHookAnswer { context: start });
            }
            let mut reply =
                match crate::plan::pages::turns::answer(cx.core, &s, PageHook::PageBegin) {
                    Ok(reply) => reply,
                    Err(_) if start.is_some() => PageHookAnswer::default(),
                    Err(e) => return Err(e),
                };
            reply.context = join_start_parts(start, reply.context);
            Ok(reply)
        }
        PageHook::PageShellBegin { .. }
        | PageHook::PageShellEnd { .. }
        | PageHook::PageWrites { .. }
        | PageHook::PageEnd { .. } => {
            let level = effects::read(cx.core, |tx| tx.plan_settings(s.project_id))?.level();
            if level == BoardLevel::Off {
                cx.core.plan_runs.page_turns.forget(s.id);
                cx.core.boards.turn_anchors.remove(&s.id);
                return Ok(PageHookAnswer::default());
            }
            crate::plan::pages::turns::answer(cx.core, &s, hook)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn per_run_delivery_honors_board_level_and_never_uses_project_paths() {
        let data = Path::new("/tmp/align52-data");
        for agent in ["claude", "codex", "agy", "pi", "opencode"] {
            assert!(
                delivery_for(agent, BoardLevel::Off, data).is_empty(),
                "{agent} at Off must pass nothing"
            );
            for level in [BoardLevel::Mention, BoardLevel::Remind] {
                let d = delivery_for(agent, level, data);
                assert!(
                    !d.sentence.contains(['\r', '\n']),
                    "{agent}: sentence must contain no line break"
                );
                assert!(
                    d.sentence
                        .contains("End your turn and ask the person to choose"),
                    "{agent}: missing wait instruction"
                );
                assert!(
                    !d.sentence.contains(".align52/guide"),
                    "{agent}: sentence must never embed a project kit path"
                );
                let words = d.sentence.split_whitespace().count();
                assert!(
                    (40..=90).contains(&words),
                    "{agent}: unexpected word count {words}: {}",
                    d.sentence
                );
                if agent == "claude" {
                    assert_eq!(d.plugin_dir, Some(data.join("kit")));
                    assert!(d.sentence.contains("align52-board"));
                } else {
                    assert_eq!(d.plugin_dir, None, "{agent} should not set plugin_dir");
                }
                if matches!(agent, "codex" | "pi") {
                    // As this system writes the path of that file.
                    let skill = crate::project_guide::kit_skill_path(data);
                    assert_eq!(skill, data.join("kit/skills/align52-board/SKILL.md"));
                    assert!(
                        d.sentence.contains(&format!("`{}`", skill.display())),
                        "{agent}: missing data kit path"
                    );
                }
                if matches!(agent, "agy" | "opencode") {
                    assert!(
                        d.sentence.contains("align52 --help")
                            && d.sentence.contains("align52 help board"),
                        "{agent}: missing CLI help reference: {}",
                        d.sentence
                    );
                    assert_eq!(d.kit_dir, None, "{agent}: must not export project kit_dir");
                }
            }
        }
    }
}
