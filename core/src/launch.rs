//! The launcher (design §7, §14 C): the state machine's `Launch`, `Deliver`
//! and `Kill` effects carried out with real terminals. An agent runs as the
//! direct child of its own terminal, with no shell underneath that could run
//! what is typed into it, and its session's token in its environment. The
//! command line is its adapter's, with what its probe added when it has one
//! (`effects.rs` runs that off the core's thread); starting and stopping is
//! the terminal layer's. What it did goes back to the state machine as
//! `Launched` or `LaunchFailed` (`effects.rs`), and the end of its process as
//! `Exited`.

use std::path::{Path, PathBuf};

use align52_proto::{
    Offset, Rev, Secret, SessionState, Terminal, TerminalId, TerminalKind, TerminalState,
};

use crate::agents::instructions::Channel;
use crate::agents::{self, Agent, Probe, Run};
use crate::effects;
use crate::serve::Core;
use crate::state::{Deliver, Launch};
use crate::terminal;

const EXITED: &str = "the agent has exited, so the follow-up was not typed";
const UNHELD: &str = "no shim holds the agent's shell, so the follow-up was not typed";
const BACKGROUND: &str =
    "the shim that holds the shell does not have its terminal, so the follow-up was not typed";

/// The shim that holds an adopted agent's shell for a follow-up: the
/// process at the other end of its connection, as the system names it.
pub struct Holder(pub Option<u32>);
const INDIRECT: &str =
    "the agent is not its terminal's direct child, so the follow-up was not typed";

/// Align52-owned CLI board options that `Prepared::look` strips completely
/// (including Claude's `--plugin-dir`) when the resolved program is a Windows
/// batch launcher or the complete final command line exceeds the platform limit.
#[derive(Clone, Debug)]
struct CliBoardArgs {
    /// `(flag_name, inserted_value, restore_value_without_board)`:
    /// when `restore_value_without_board` is `Some` (local Claude/Pi generated
    /// task details), only the board sentence is stripped so task details stay
    /// in their exact `8ad86978` `--append-system-prompt` channel.
    sentence_flag: Option<(&'static str, String, Option<String>)>,
    /// Optional `--plugin-dir` value added for Claude.
    plugin_dir: Option<String>,
    /// Prebuilt fallback sentence to register with the core if CLI board args
    /// are stripped on a Windows batch launcher or command-length overflow.
    fallback_sentence: String,
}

/// A run's command line, and the check it needs before it starts, if any.
pub struct Prepared {
    pub(crate) initial_paste: Option<String>,
    has_prompt_arg: bool,
    full_permissions: bool,
    scoped_command: bool,
    agent: &'static dyn Agent,
    pub(crate) argv: Vec<String>,
    /// Private one-shot task details (Codex generated task), completely separate
    /// from static board delivery.
    pub(crate) hook_instructions: Option<String>,
    /// Prebuilt one-shot board fallback sentence when the static board sentence
    /// was not placed on CLI/env (Decisions 7 & 13: no filesystem I/O in hooks).
    pub(crate) board_fallback: Option<String>,
    cli_board_args: Option<CliBoardArgs>,
    agy_board_fallback_prompt: Option<(String, String)>,
    /// The person's command for the agent, word by word, as it was when the
    /// run was prepared: a run keeps the command it was started with.
    command: Vec<String>,
    probe: Option<Probe>,
    /// The agent's folder in the data folder, and the files it reads there.
    home: PathBuf,
    files: Vec<(&'static str, String)>,
    /// Variables the run is given beside its terminal's own.
    pub(crate) env: Vec<(&'static str, String)>,
    /// The throwaway home of the sandbox this core runs in, which is made
    /// ready for the agent before it starts; none anywhere else.
    sandbox: Option<agents::sandboxed::Home>,
}

/// The command line of a run. Its program is found, and the check its
/// agent needs is run, off the core's thread (`Prepared::look`); `start`
/// takes what they found. `allowed` is what the person lets agents do
/// beyond their default (the `agent_options` preference).
pub fn prepare(
    l: &Launch,
    data: &Path,
    allowed: &[String],
    delivery: &crate::plan_runs::BoardDelivery,
    full_permissions: bool,
    choices: Option<&align52_proto::AgentChoices>,
    scoped: Option<crate::store::LaunchCommand>,
) -> Result<Prepared, String> {
    let agent =
        agents::find(&l.agent).ok_or_else(|| format!("this build cannot run {}", l.agent))?;
    // One the person removed: a follow-up to what it ran says so, and how
    // it comes back.
    if let Some(why) = agents::removed(&l.agent) {
        return Err(why);
    }
    if l.resume.is_some() && !agent.caps().resume {
        return Err(format!("{} cannot resume a conversation", agent.name()));
    }
    if l.resume.is_none()
        && let Some(effort) = l.effort.as_deref()
    {
        agents::choices::validate_effort(agent, choices, l.model.as_deref(), effort)?;
    }
    let hook =
        crate::roles::program().map_err(|e| format!("Align52 cannot find its own program: {e}"))?;
    let channel = Channel::of(agent);
    let home = agents::home(data, agent);
    let scoped_command = scoped.is_some();
    let command = match scoped {
        Some(c) => agents::judge(agent, &c.command)?,
        None => agents::command(agent),
    };
    let (cmd_env, cmd_words) = agents::command_parts(&command);
    // Decision G: for Antigravity (which has no hook fallback), scan only the
    // agent's own arguments after the shipped program boundary so wrapper flags
    // like `env -i` never suppress the board text. Other agents scan all tokens.
    let scan_words = if agent.id() == "agy" {
        agents::theirs(agent.program(), cmd_words)
    } else {
        cmd_words
    };
    let user_opts = crate::agents::instructions::scan_tokens(agent.id(), scan_words).merge(
        crate::agents::instructions::scan_env_assignments(agent.id(), cmd_env),
    );

    let message = l.words.as_ref().unwrap_or(&l.prompt);
    // Keep exact `8ad86978` leading two line feeds (`+D`) on task details in every cell.
    let task_details = l.words.as_ref().map(|_| {
        format!(
            "\n\nTask details (follow the person’s message if these differ)\n{}",
            l.prompt
        )
    });
    let mut prompt = terminal::pasteable(message);
    if l.sheet_prompt && prompt.trim().is_empty() {
        return Err("The first message is empty after removing control characters.".into());
    }
    // Antigravity encodes effort in suffixed model ids (`gemini-4-neon-xhigh`),
    // but accepts `--effort` when an unsuffixed id uses agent-wide efforts.
    let agy_flag_effort = agent.id() == "agy"
        && l.resume.is_none()
        && l.model.is_some()
        && l.effort.is_some()
        && choices.is_some_and(|c| {
            let id = l.model.as_deref().unwrap_or_default();
            let model_has_own = c
                .models
                .iter()
                .find(|m| m.id == id)
                .is_some_and(|m| !m.efforts.is_empty());
            !model_has_own && !c.efforts.is_empty()
        });
    // Match `8ad86978` channel selection across every agent, including Antigravity
    // (Decision 8: local Antigravity uses prompt arg `M++D`, remote uses paste `M++D`).
    let paste = if l.sheet_prompt {
        !agent.accepts_initial_prompt()
    } else {
        crate::secrets::remote() && agent.typed()
    };
    let agy_board = (channel == Channel::Message
        && !user_opts.sentence_option
        && !delivery.sentence.is_empty())
    .then_some(delivery.sentence.as_str());
    let mut agy_board_fallback_prompt: Option<(String, String)> = None;
    if !paste && channel == Channel::Message {
        if let Some(details) = &task_details {
            prompt.push_str("\n\n");
            prompt.push_str(&terminal::pasteable(details));
        }
        if let Some(board) = agy_board
            && !prompt.is_empty()
        {
            // Decision H: if adding the board text would push the single prompt
            // argument over the platform limit, leave the board text off so the
            // launch behaves identically to `8ad86978` at Off.
            let with_board = format!("{prompt}\n\n{}", terminal::pasteable(board));
            let candidate_arg = format!("--prompt-interactive={with_board}");
            if !crate::agents::instructions::single_arg_exceeds_limit(&candidate_arg, cfg!(windows))
            {
                let without_board = format!("--prompt-interactive={prompt}");
                agy_board_fallback_prompt = Some((candidate_arg, without_board));
                prompt = with_board;
            }
        }
    }
    // Decision 9: assemble message + details first, then test for emptiness so
    // generated tasks whose first line is empty still deliver their details.
    let mut initial_paste = None;
    if paste {
        let mut text = message.to_owned();
        if channel != Channel::Hook
            && let Some(details) = &task_details
        {
            text.push_str("\n\n");
            text.push_str(details);
        }
        if !text.is_empty() {
            if let Some(board) = agy_board {
                text.push_str("\n\n");
                text.push_str(board);
            }
            initial_paste = Some(text);
        }
    }
    let run = Run {
        session: l.session,
        cwd: Path::new(&l.cwd),
        prompt: if paste { "" } else { &prompt },
        words: None,
        model: l.model.as_deref(),
        effort: l.effort.as_deref().filter(|_| !agy_flag_effort),
        resume: l.resume.as_deref(),
        hook: &hook,
        home: &home,
        allowed,
        args: agents::theirs(agent.program(), cmd_words),
    };
    let mut argv = agent.launch(&run);
    if agy_flag_effort && let Some(effort) = l.effort.as_deref() {
        let at = argv
            .iter()
            .position(|a| a == "--settings")
            .unwrap_or(argv.len());
        argv.splice(at..at, ["--effort".into(), effort.into()]);
    }
    if full_permissions {
        let flags = agents::rules::of(agent.id()).map_or(&[][..], |r| r.approval(run.args));
        let at = 1;
        argv.splice(at..at, flags.iter().map(|v| (*v).to_owned()));
    }
    let probe = agent.probe(&hook, Path::new(&l.cwd), Some(data));
    let (files, mut env) = (agent.files(&hook), agent.launch_environment(&run));
    let sandbox = agents::sandboxed::Home::here();
    if let Some(home) = &sandbox {
        env.extend(home.environment(agent.id()));
    }
    // Never set legacy `ALIGN52_PAGES_EXE` or `ALIGN52_AGY_HOOK` so old 4.0.x
    // project hooks stay quiet; use the new per-run variable instead.
    env.push((
        crate::agents::instructions::RUN_PAGES_EXE_ENV,
        hook.to_string_lossy().into_owned(),
    ));
    if delivery.teach {
        env.push(("ALIGN52_BOARD_TEACH", "1".into()));
    }
    if let Some(kit_dir) = &delivery.kit_dir {
        env.push(("ALIGN52_KIT_DIR", kit_dir.to_string_lossy().into_owned()));
    }
    let has_prompt_arg = !run.prompt.is_empty();
    let mut hook_instructions: Option<String> = None;
    let mut board_fallback: Option<String> = None;
    let mut cli_board_args: Option<CliBoardArgs> = None;
    match agent.id() {
        "claude" => {
            let add_plugin = !user_opts.plugin_dir && delivery.plugin_dir.is_some();
            let plugin_dir_str = if add_plugin {
                delivery
                    .plugin_dir
                    .as_deref()
                    .map(|d| d.to_string_lossy().into_owned())
            } else {
                None
            };
            let board = if add_plugin {
                delivery.sentence.clone()
            } else {
                delivery.sentence_without_plugin()
            };
            let local_details = (!paste).then_some(task_details.as_deref()).flatten();
            let mut sentence_flag = None;
            if board.is_empty() || user_opts.sentence_option {
                if !board.is_empty() {
                    board_fallback = Some(board);
                }
                // Local generated task details stay on `8ad86978`'s append channel (`+D`).
                if let Some(details) = local_details {
                    argv.splice(1..1, ["--append-system-prompt".into(), details.to_owned()]);
                }
            } else {
                let (val, restore) = match local_details {
                    Some(details) => (format!("{board}{details}"), Some(details.to_owned())),
                    None => (board, None),
                };
                argv.splice(1..1, ["--append-system-prompt".into(), val.clone()]);
                sentence_flag = Some(("--append-system-prompt", val, restore));
            }
            if let Some(dir) = &plugin_dir_str {
                argv.splice(1..1, ["--plugin-dir".into(), dir.clone()]);
            }
            if sentence_flag.is_some() || plugin_dir_str.is_some() {
                cli_board_args = Some(CliBoardArgs {
                    sentence_flag,
                    plugin_dir: plugin_dir_str,
                    fallback_sentence: delivery.sentence_without_plugin(),
                });
            }
        }
        "codex" => {
            if delivery.sentence.is_empty() || user_opts.sentence_option {
                if !delivery.sentence.is_empty() {
                    board_fallback = Some(delivery.sentence.clone());
                }
            } else {
                let setting = format!(
                    "developer_instructions={}",
                    crate::agents::codex::toml(&delivery.sentence)
                );
                argv.splice(1..1, ["-c".into(), setting.clone()]);
                cli_board_args = Some(CliBoardArgs {
                    sentence_flag: Some(("-c", setting, None)),
                    plugin_dir: None,
                    fallback_sentence: delivery.sentence.clone(),
                });
            }
            // Codex task details always travel over the authenticated SessionStart/UserPromptSubmit
            // hook in their own map (`adopted_briefs`), with exact `8ad86978` `+D` separator bytes.
            if let Some(details) = task_details {
                hook_instructions = Some(details);
            }
        }
        "pi" => {
            let local_details = (!paste).then_some(task_details.as_deref()).flatten();
            if delivery.sentence.is_empty() || user_opts.sentence_option {
                if !delivery.sentence.is_empty() {
                    board_fallback = Some(delivery.sentence.clone());
                }
                if let Some(details) = local_details {
                    argv.splice(1..1, ["--append-system-prompt".into(), details.to_owned()]);
                }
            } else {
                let (val, restore) = match local_details {
                    Some(details) => (
                        format!("{}{details}", delivery.sentence),
                        Some(details.to_owned()),
                    ),
                    None => (delivery.sentence.clone(), None),
                };
                argv.splice(1..1, ["--append-system-prompt".into(), val.clone()]);
                cli_board_args = Some(CliBoardArgs {
                    sentence_flag: Some(("--append-system-prompt", val, restore)),
                    plugin_dir: None,
                    fallback_sentence: delivery.sentence.clone(),
                });
            }
        }
        "opencode" => {
            let local_details = (!paste).then_some(task_details.as_deref()).flatten();
            if delivery.sentence.is_empty() || user_opts.sentence_option {
                if !delivery.sentence.is_empty() {
                    board_fallback = Some(delivery.sentence.clone());
                }
                if let Some(details) = local_details {
                    env.push(("ALIGN52_START_INSTRUCTIONS", details.to_owned()));
                }
            } else {
                let val = match local_details {
                    Some(details) => format!("{}{details}", delivery.sentence),
                    None => delivery.sentence.clone(),
                };
                env.push(("ALIGN52_START_INSTRUCTIONS", val));
            }
        }
        _ => {
            let instructions = match &task_details {
                Some(details) => format!("{}{details}", delivery.sentence),
                None => delivery.sentence.clone(),
            };
            if !paste {
                channel.configure(&instructions, &mut argv, &mut env);
            }
        }
    }
    Ok(Prepared {
        has_prompt_arg,
        initial_paste,
        scoped_command,
        full_permissions,
        agent,
        argv,
        hook_instructions,
        board_fallback,
        cli_board_args,
        agy_board_fallback_prompt,
        command,
        probe,
        home,
        files,
        env,
        sandbox,
    })
}

impl Prepared {
    /// What finds the run's programs on the PATH its terminal will have,
    /// as the person's command for the agent names them, and then runs its
    /// check, if it has one, on a thread that may block: the run's command
    /// line ([`agents::Start::run`]). A program that is not there fails the
    /// launch before anything starts.
    pub fn look(
        &mut self,
        l: &Launch,
    ) -> impl FnOnce() -> Result<CommandLine, String> + Send + 'static {
        let scoped = self.scoped_command;
        let (agent, command) = (self.agent, std::mem::take(&mut self.command));
        let launched = std::mem::take(&mut self.argv);
        let cli_board_args = self.cli_board_args.take();
        let agy_board_fallback_prompt = self.agy_board_fallback_prompt.take();
        let (probe, cwd) = (self.probe.take(), PathBuf::from(&l.cwd));
        let (home, files) = (self.home.clone(), std::mem::take(&mut self.files));
        let env = std::mem::take(&mut self.env);
        let sandbox = self.sandbox.take();
        move || {
            terminal::login::snapshot().map_err(|e| e.to_string())?;
            // The files its hooks are read from, before anything reads them.
            agents::checks::keep(&home, &files)?;
            // In a sandbox, what the agent would otherwise ask at its start.
            if let Some(sandbox) = &sandbox {
                sandbox.prepare(agent.id(), &cwd);
            }
            let (name, program) = (agent.name(), agent.program());
            let overrides = if scoped {
                agents::command_parts(&command)
                    .0
                    .iter()
                    .filter_map(|s| s.split_once('='))
                    .map(|(k, v)| (k.to_owned(), v.to_owned()))
                    .collect()
            } else {
                agents::session_environment(&command)?
            };
            let start = agents::start(name, program, &command, terminal::find)?;
            // The check is one of Align52's own questions to the agent, started
            // as the person starts it where they have a command for it.
            let more = match probe {
                Some(mut probe) => {
                    if !command.is_empty() {
                        probe.argv.splice(..1, start.asks());
                    }
                    agents::checks::probe(probe, &cwd, start.theirs)?
                }
                None => Vec::new(),
            };
            let mut env: Vec<_> = env
                .into_iter()
                .map(|(key, value)| (key.to_owned(), value))
                .collect();
            env.extend(overrides);
            env.retain(|(k, _)| {
                !crate::agents::instructions::LEGACY_HOOK_ENV_VARS.contains(&k.as_str())
            });
            let mut argv = start.run(more, launched);
            let mut board_fallback = None;
            if let Some(board_args) = cli_board_args
                && crate::agents::instructions::board_exceeds_command_limit(
                    &start.program,
                    cfg!(windows),
                    &argv,
                )
            {
                // Strip EVERY board option (including `--plugin-dir`) on Windows
                // batch launchers or command-length overflow, keeping task
                // details intact in their original channel.
                if let Some((flag_name, flag_val, restore)) = board_args.sentence_flag
                    && let Some(pos) = argv
                        .windows(2)
                        .rposition(|w| w[0] == flag_name && w[1] == flag_val)
                {
                    if let Some(details_only) = restore {
                        argv[pos + 1] = details_only;
                    } else {
                        argv.drain(pos..pos + 2);
                    }
                }
                if let Some(dir) = board_args.plugin_dir
                    && let Some(pos) = argv
                        .windows(2)
                        .rposition(|w| w[0] == "--plugin-dir" && w[1] == dir)
                {
                    argv.drain(pos..pos + 2);
                }
                if !board_args.fallback_sentence.is_empty() {
                    board_fallback = Some(board_args.fallback_sentence);
                }
            }
            if let Some((with_board_arg, without_board_arg)) = agy_board_fallback_prompt
                && cfg!(windows)
                && crate::agents::instructions::board_exceeds_command_limit(
                    &start.program,
                    true,
                    &argv,
                )
                && let Some(slot) = argv.iter_mut().rev().find(|a| **a == with_board_arg)
            {
                *slot = without_board_arg;
            }
            Ok(CommandLine {
                argv,
                env,
                board_fallback,
            })
        }
    }
}

pub struct CommandLine {
    pub(crate) argv: Vec<String>,
    pub(crate) env: Vec<(String, String)>,
    pub(crate) board_fallback: Option<String>,
}

/// Starts a prepared run in a new terminal and returns that terminal, which
/// the caller stores in the same step, before anything else runs (design
/// §3). `argv` is its command line as its look found it. It takes the
/// session's id, as the session takes the attempt's, so one attempt never
/// starts two. A failure leaves nothing running.
pub fn start(
    core: &mut Core,
    l: &Launch,
    prepared: Prepared,
    command: CommandLine,
    token: &Secret,
) -> Result<Terminal, String> {
    let Prepared {
        full_permissions,
        agent,
        hook_instructions,
        board_fallback: prepared_fallback,
        ..
    } = prepared;
    let CommandLine {
        argv,
        env,
        board_fallback: look_fallback,
    } = command;
    let id = TerminalId::try_from(l.session.uuid()).map_err(|e| e.to_string())?;
    let (known, project) = effects::read(core, |tx| Ok((tx.terminal(id)?, tx.project(l.project)?)))
        .map_err(|e| e.to_string())?;
    if known.is_some() {
        return Err("this run's terminal was started before".into());
    }
    if !project.is_some_and(|p| p.open) {
        return Err("the folder is closed".into());
    }
    // Every managed adapter appends its prompt after all launch options.
    // Build the public record without ever putting the private argument in it.
    let recorded = if prepared.has_prompt_arg {
        let (_, options) = argv.split_last().expect("agent prompt argument");
        let mut recorded = options.to_vec();
        recorded.push("[prompt]".into());
        recorded
    } else {
        argv.clone()
    };
    let t = Terminal {
        agent: Some(agent.id().into()),
        id,
        rev: Rev::ZERO,
        project_id: Some(l.project),
        kind: TerminalKind::Agent,
        // What the person types to start it; what they called one of their own.
        title: if agent.own() {
            agent.name()
        } else {
            agent.id()
        }
        .into(),
        cwd: l.cwd.clone(),
        argv: recorded,
        cols: 80,
        rows: 24,
        state: TerminalState::Running,
        exit: None,
        offset: Offset::ZERO,
    };
    let needs_note = !full_permissions && !agent.typed();
    let env = env
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value.into()));
    terminal::spawn_with(core, &t, token, env.collect(), argv)
        .map_err(|e| format!("cannot open a terminal: {e}"))?;
    if needs_note {
        terminal::run_note(
            core,
            id,
            "This run uses the agent’s permission rules. A command that needs approval may wait in this terminal or end an unattended run.\r\n",
        );
    }
    if let Some(instructions) = hook_instructions {
        core.plan_runs.adopt(l.session, instructions);
    }
    core.plan_runs
        .record_board_fallback(l.session, look_fallback.or(prepared_fallback));
    if agent.typed() {
        terminal::watch(
            core,
            id,
            l.session,
            agent,
            l.sheet_prompt && prepared.initial_paste.is_none(),
        );
    }
    if let Some(text) = prepared.initial_paste {
        let me = core.me.clone();
        let session = l.session;
        crate::serve::slow::spawn("agent.launch", async move {
            let result: Result<(), String> = async {
                loop {
                    crate::shim::wait_for_prompt(&me, session).await?;
                    let live = me.upgrade().ok_or(EXITED)?;
                    let words = |_: &str| text.clone();
                    let typing =
                        send_to_prompt(&mut live.borrow_mut(), session, None, true, words)?;
                    drop(live);
                    if let Some(typing) = typing
                        && effects::written(typing, false).await?
                    {
                        return Ok(());
                    }
                }
            }
            .await;
            if let Err(why) = result
                && let Some(live) = me.upgrade()
            {
                terminal::run_note(
                    &live.borrow(),
                    id,
                    &format!("The first prompt could not be delivered. {why}\r\n"),
                );
            }
        });
    }
    Ok(t)
}

/// Types a follow-up into its session's terminal as a bracketed paste and
/// Enter (design §7), only where no shell can run it: the terminal's direct
/// child is the agent this core launched and has not exited, or the shim of
/// an agent adopted in a shell holds that shell (`held`) and the core sees
/// that shim's group have the terminal's foreground, not the shell's own.
/// Otherwise nothing is typed and the reason is the thought's. What is typed
/// is a follow-up once the input thread has written it. `None` while the
/// agent's prompt does not stand ([`send_to_prompt`]).
pub fn deliver(
    core: &mut Core,
    d: &Deliver,
    held: Option<&Holder>,
) -> Result<Option<terminal::Typing>, String> {
    send_to_prompt(core, d.session, held, true, |agent| told(agent, d))
}

pub(crate) fn prompt_blocked(
    core: &mut Core,
    session: align52_proto::SessionId,
) -> Result<bool, String> {
    prompt(core, session).map(|prompt| prompt == terminal::Prompt::Covered)
}

fn prompt(core: &mut Core, session: align52_proto::SessionId) -> Result<terminal::Prompt, String> {
    let (row, open) = effects::read(core, |tx| {
        Ok((tx.session(session)?, tx.prompt_question_open(session)?))
    })
    .map_err(|e| e.message)?;
    let row = row
        .filter(|s| s.state != SessionState::Ended)
        .ok_or(EXITED)?;
    if open || row.state == SessionState::Starting {
        return Ok(terminal::Prompt::Covered);
    }
    let prompt = row.terminal_id.map(|t| terminal::prompt(core, t));
    Ok(prompt.unwrap_or(terminal::Prompt::Unwatched))
}

/// Types `words` where the session's agent takes them. `None`, with nothing
/// typed, while its prompt does not stand on its screen, which is judged in
/// the step that hands the text over ([`crate::shim::wait_for_prompt`]).
pub(crate) fn send_to_prompt(
    core: &mut Core,
    session: align52_proto::SessionId,
    held: Option<&Holder>,
    bracketed: bool,
    words: impl FnOnce(&str) -> String,
) -> Result<Option<terminal::Typing>, String> {
    let stands = match prompt(core, session)? {
        terminal::Prompt::Covered => return Ok(None),
        terminal::Prompt::Stands(sure) => Some(sure),
        terminal::Prompt::Unwatched => None,
    };
    let found = effects::read(core, |tx| {
        let s = tx.session(session)?;
        let t = s.as_ref().and_then(|s| s.terminal_id);
        Ok((s, t.map(|t| tx.terminal(t)).transpose()?.flatten()))
    });
    let (Some(s), Some(t)) = found.map_err(|e| e.to_string())? else {
        return Err(EXITED.into());
    };
    match (s.adopted, held, t.kind) {
        (true, None, _) => Err(UNHELD.into()),
        (true, Some(Holder(pid)), _) if !terminal::foreground_is(core, t.id, *pid) => {
            Err(BACKGROUND.into())
        }
        (false, _, kind) if kind != TerminalKind::Agent => Err(INDIRECT.into()),
        _ if s.state == SessionState::Ended => Err(EXITED.into()),
        // One that runs one task and ends reads nothing that is typed.
        (false, ..) if agents::find(&s.agent).is_some_and(|agent| !agent.typed()) => {
            let name = agents::find(&s.agent).map_or(s.agent.as_str(), |agent| agent.name());
            Err(format!(
                "{name} runs one task at a time: send this again when it has ended"
            ))
        }
        _ => {
            let text = words(&s.agent);
            match terminal::paste(core, t.id, &text, bracketed, stands) {
                None => Err(EXITED.into()),
                Some(Err(why)) => Err(unwritten(why)),
                Some(Ok(typing)) => Ok(Some(typing)),
            }
        }
    }
}

/// What a follow-up types: its brief, with the person's own words as the
/// session's agent takes them when the brief says them differently.
fn told(agent: &str, d: &Deliver) -> String {
    match (&d.words, agents::find(agent)) {
        (Some(words), Some(agent)) => agent.told(&d.text, words),
        _ => d.text.clone(),
    }
}

/// Why a follow-up handed to the input thread was not written.
pub fn unwritten(why: String) -> String {
    format!("{why}, so the follow-up was not typed")
}

/// Stops a run's terminal. The state machine never names an adopted
/// agent's, which is the person's shell, and a shell is never stopped here.
/// The end is reported when it comes, so this never says it has ended.
pub fn kill(core: &mut Core, id: TerminalId) -> bool {
    let row = effects::read(core, |tx| tx.terminal(id)).ok().flatten();
    if row.is_some_and(|t| t.kind == TerminalKind::Agent) {
        terminal::stop(core, id);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::{AttemptId, ProjectId, SessionId, ThoughtId};

    #[test]
    fn every_launch_separates_the_message_and_its_instructions_where_supported() {
        let note = "The plan says \"tea\".\nWait for agreement.";
        let request = "Draft the parts\nPropose parts for a tea shop.";
        let message = "Draft the parts";
        for (agent, expected_message) in [
            ("claude", message),
            ("codex", message),
            ("opencode", "--prompt=Draft the parts"),
            ("pi", message),
            ("agy", "--prompt-interactive=Draft the parts"),
            ("fixture", message),
            ("fixture-silent", message),
            ("fixture-probed", message),
        ] {
            let delivery = crate::plan_runs::BoardDelivery {
                sentence: note.into(),
                plugin_dir: (agent == "claude").then(|| PathBuf::from("data/kit")),
                kit_dir: None,
                teach: true,
            };
            let l = Launch {
                sheet_prompt: false,
                attempt: AttemptId::mint(),
                thought: ThoughtId::mint(),
                session: SessionId::mint(),
                project: ProjectId::mint(),
                cwd: "project".into(),
                agent: agent.into(),
                model: None,
                effort: None,
                prompt: request.into(),
                words: Some(message.into()),
                resume: None,
                worktree: None,
            };
            let p = prepare(&l, Path::new("data"), &[], &delivery, false, None, None).unwrap();
            let sheet = Launch {
                sheet_prompt: true,
                words: None,
                prompt: " --yolo\u{1b}\r\nnext\tline\u{0}".into(),
                ..l.clone()
            };
            let started =
                prepare(&sheet, Path::new("data"), &[], &delivery, false, None, None).unwrap();
            let clean = " --yolo\nnext\tline";
            let expected = match agent {
                "agy" => format!("--prompt-interactive={clean}\n\n{note}"),
                "opencode" => format!("--prompt={clean}"),
                _ => clean.to_string(),
            };
            assert_eq!(started.argv.last(), Some(&expected), "{agent}");
            assert!(started.initial_paste.is_none());
            let opt_in = prepare(&l, Path::new("data"), &[], &delivery, true, None, None).unwrap();
            let flag = match agent {
                "claude" | "agy" => Some("--dangerously-skip-permissions"),
                "codex" => Some("--dangerously-bypass-approvals-and-sandbox"),
                "opencode" => Some("--auto"),

                _ => None,
            };
            if let Some(flag) = flag {
                assert!(!p.argv.iter().any(|arg| arg == flag), "{agent}");
                assert!(opt_in.argv.iter().any(|arg| arg == flag), "{agent}");
            }
            let expected_details = format!(
                "\n\nTask details (follow the person’s message if these differ)\n{request}"
            );
            let combined = format!("{note}{expected_details}");
            match agent {
                "codex" => {
                    assert_eq!(p.argv.last().unwrap(), expected_message, "{agent}");
                    // Private task details never enter Codex's `-c developer_instructions=...`.
                    assert!(!p.argv.iter().any(|a| a.contains(request)));
                    assert!(!p.env.iter().any(|(_, v)| v.contains(request)));
                    assert_eq!(
                        p.hook_instructions.as_deref(),
                        Some(expected_details.as_str())
                    );
                    let expected_cfg = format!(
                        "developer_instructions={}",
                        crate::agents::codex::toml(note)
                    );
                    assert!(
                        p.argv.windows(2).any(|v| v == ["-c", &expected_cfg]),
                        "{agent}: {:?}",
                        p.argv
                    );
                }
                "agy" => {
                    // Decision 8: local Antigravity uses prompt arg (`M++D+B`), never paste.
                    assert_eq!(
                        p.argv.last().unwrap(),
                        &format!("--prompt-interactive={message}\n\n{expected_details}\n\n{note}"),
                        "{agent}"
                    );
                    assert!(p.initial_paste.is_none());
                    assert!(!p.env.iter().any(|(k, _)| *k == "ALIGN52_AGY_HOOK"));
                }
                "claude" => {
                    assert_eq!(p.argv.last().unwrap(), expected_message, "{agent}");
                    assert!(
                        p.argv
                            .windows(2)
                            .any(|v| v == ["--append-system-prompt", &combined]),
                        "{agent}"
                    );
                    assert!(
                        p.argv.windows(2).any(|v| v == ["--plugin-dir", "data/kit"]),
                        "{agent}: missing --plugin-dir"
                    );
                }
                "opencode" => {
                    assert_eq!(p.argv.last().unwrap(), expected_message, "{agent}");
                    assert!(p.env.contains(&("ALIGN52_START_INSTRUCTIONS", combined)));
                }
                _ => {
                    assert_eq!(p.argv.last().unwrap(), expected_message, "{agent}");
                    let flag = match agent {
                        "fixture" | "fixture-silent" | "fixture-probed" => "--instructions",
                        _ => "--append-system-prompt",
                    };
                    assert!(p.argv.windows(2).any(|v| v == [flag, &combined]), "{agent}");
                }
            }
        }
    }

    #[test]
    fn prepare_passes_unsuffixed_agy_effort_as_flag_and_opencode_model_in_env() {
        let empty = crate::plan_runs::BoardDelivery::default();
        let agy_choices = align52_proto::AgentChoices {
            models: vec![align52_proto::ModelChoice {
                id: "gemini-custom".into(),
                label: "Gemini Custom".into(),
                efforts: Vec::new(),
                more: false,
            }],
            efforts: vec!["low".into(), "high".into()],
            default_model: Some("gemini-custom".into()),
            default_effort: Some("high".into()),
            read: align52_proto::Time::new(1).unwrap(),
        };
        let req = Launch {
            sheet_prompt: false,
            attempt: AttemptId::mint(),
            thought: ThoughtId::mint(),
            session: SessionId::mint(),
            project: ProjectId::mint(),
            cwd: "project".into(),
            agent: "agy".into(),
            model: Some("gemini-custom".into()),
            effort: Some("high".into()),
            prompt: "hi".into(),
            words: None,
            resume: None,
            worktree: None,
        };
        let p = prepare(
            &req,
            Path::new("data"),
            &[],
            &empty,
            false,
            Some(&agy_choices),
            None,
        )
        .unwrap();
        assert_eq!(
            &p.argv[..5],
            ["agy", "--model", "gemini-custom", "--effort", "high"]
        );

        let oc = Launch {
            agent: "opencode".into(),
            model: Some("iu/gpt-4o".into()),
            effort: None,
            ..req.clone()
        };
        let p = prepare(&oc, Path::new("data"), &[], &empty, false, None, None).unwrap();
        let cfg = p
            .env
            .iter()
            .find(|(k, _)| *k == "OPENCODE_CONFIG_CONTENT")
            .map(|(_, v)| v)
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(cfg).unwrap();
        assert_eq!(parsed["model"], "iu/gpt-4o");

        // Refuses effort on OpenCode even when choices are unknown, and refuses
        // an effort a model does not offer when choices are known.
        let oc_bad = Launch {
            effort: Some("high".into()),
            ..oc
        };
        let err = prepare(&oc_bad, Path::new("data"), &[], &empty, false, None, None)
            .err()
            .unwrap();
        assert!(err.contains("OpenCode") && err.contains("effort"), "{err}");

        let agy_bad = Launch {
            effort: Some("ultra".into()),
            ..req
        };
        let err = prepare(
            &agy_bad,
            Path::new("data"),
            &[],
            &empty,
            false,
            Some(&agy_choices),
            None,
        )
        .err()
        .unwrap();
        assert!(err.contains("ultra"), "{err}");
    }

    #[test]
    fn per_run_channels_cover_start_resume_and_levels_in_prepare() {
        use align52_proto::BoardLevel;
        use std::ffi::OsString;

        let base = tempfile::tempdir().unwrap();
        let data = base.path().join("data");
        let project = base.path().join("project");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        crate::project_guide::install_kit(&data).unwrap();

        for agent in ["claude", "codex", "agy", "pi", "opencode"] {
            for level in [BoardLevel::Off, BoardLevel::Mention, BoardLevel::Remind] {
                let delivery = crate::plan_runs::delivery_for(agent, level, &data);
                for resume in [None, Some("conv-42")] {
                    let req = Launch {
                        sheet_prompt: false,
                        attempt: AttemptId::mint(),
                        thought: ThoughtId::mint(),
                        session: SessionId::mint(),
                        project: ProjectId::mint(),
                        cwd: project.to_string_lossy().into_owned(),
                        agent: agent.into(),
                        model: None,
                        effort: None,
                        prompt: "Build the settings view".into(),
                        words: None,
                        resume: resume.map(str::to_owned),
                        worktree: None,
                    };
                    let p = prepare(&req, &data, &[], &delivery, false, None, None).unwrap();
                    if level == BoardLevel::Off {
                        assert!(
                            !p.argv.iter().any(|a| a.contains("Align52 board")),
                            "{agent} Off resume={resume:?}: {:?}",
                            p.argv
                        );
                        assert!(
                            !p.argv.iter().any(|a| a == "--plugin-dir"),
                            "{agent} Off should not pass --plugin-dir"
                        );
                        assert!(
                            !p.env
                                .iter()
                                .any(|(k, _)| *k == "ALIGN52_START_INSTRUCTIONS"),
                            "{agent} Off should not set ALIGN52_START_INSTRUCTIONS"
                        );
                    } else {
                        match agent {
                            "claude" => {
                                assert!(
                                    p.argv.windows(2).any(
                                        |w| w == ["--append-system-prompt", &delivery.sentence]
                                    ),
                                    "claude resume={resume:?}: {:?}",
                                    p.argv
                                );
                                let plugin = data.join("kit").to_string_lossy().into_owned();
                                assert!(
                                    p.argv.windows(2).any(|w| w == ["--plugin-dir", &plugin]),
                                    "claude resume={resume:?}: {:?}",
                                    p.argv
                                );
                                if let Some(handle) = resume {
                                    assert!(p.argv.windows(2).any(|w| w == ["--resume", handle]));
                                }
                            }
                            "codex" => {
                                let cfg = format!(
                                    "developer_instructions={}",
                                    crate::agents::codex::toml(&delivery.sentence)
                                );
                                let cfg_pos = p
                                    .argv
                                    .windows(2)
                                    .position(|w| w == ["-c", &cfg])
                                    .expect("codex developer_instructions");
                                if let Some(handle) = resume {
                                    let res_pos = p
                                        .argv
                                        .windows(2)
                                        .position(|w| w == ["resume", handle])
                                        .expect("codex resume");
                                    assert!(
                                        cfg_pos < res_pos,
                                        "-c developer_instructions must precede resume subcommand"
                                    );
                                }
                            }
                            "agy" => {
                                let prompt = p
                                    .argv
                                    .iter()
                                    .find_map(|a| a.strip_prefix("--prompt-interactive="))
                                    .expect("agy prompt");
                                assert_eq!(
                                    prompt,
                                    format!("Build the settings view\n\n{}", delivery.sentence)
                                );
                                if let Some(handle) = resume {
                                    assert!(
                                        p.argv.windows(2).any(|w| w == ["--conversation", handle])
                                    );
                                }
                            }
                            "pi" => {
                                assert!(
                                    p.argv.windows(2).any(
                                        |w| w == ["--append-system-prompt", &delivery.sentence]
                                    )
                                );
                                if let Some(handle) = resume {
                                    assert!(p.argv.windows(2).any(|w| w == ["--session", handle]));
                                }
                            }
                            "opencode" => {
                                assert!(p.env.contains(&(
                                    "ALIGN52_START_INSTRUCTIONS",
                                    delivery.sentence.clone()
                                )));
                                if let Some(handle) = resume {
                                    assert!(p.argv.windows(2).any(|w| w == ["--session", handle]));
                                }
                            }
                            _ => unreachable!(),
                        }
                    }

                    // Also verify shim delivery for start and resume.
                    let user_args: Vec<OsString> = match (agent, resume) {
                        ("claude", Some(h)) => vec!["--resume".into(), h.into()],
                        ("codex", Some(h)) => vec!["resume".into(), h.into()],
                        ("agy", Some(h)) => vec![
                            "--conversation".into(),
                            h.into(),
                            "--prompt-interactive=Continue".into(),
                        ],
                        ("agy", None) => vec!["-i".into(), "Start".into()],
                        ("pi" | "opencode", Some(h)) => vec!["--session".into(), h.into()],
                        _ => vec![],
                    };
                    let mut base_argv = vec![OsString::from("/usr/local/bin/agent")];
                    base_argv.extend(user_args.iter().cloned());
                    let mut extra_args = Vec::new();
                    let mut extra_env = Vec::new();
                    let _ = crate::agents::instructions::apply_shim_delivery(
                        agent,
                        Path::new("/usr/local/bin/agent"),
                        false,
                        &delivery,
                        &base_argv,
                        &[],
                        &user_args,
                        &[],
                        false,
                        &mut extra_args,
                        &mut extra_env,
                    );
                    if level == BoardLevel::Off {
                        assert!(extra_args.is_empty(), "{agent} shim Off");
                        assert!(extra_env.is_empty(), "{agent} shim Off");
                    } else {
                        assert!(extra_env.contains(&("ALIGN52_BOARD_TEACH", "1".into())));
                        match agent {
                            "claude" => {
                                assert!(extra_args.contains(&OsString::from("--plugin-dir")));
                                assert!(
                                    extra_args.contains(&OsString::from("--append-system-prompt"))
                                );
                                assert!(extra_args.contains(&OsString::from(&delivery.sentence)));
                            }
                            "codex" => {
                                let cfg = format!(
                                    "developer_instructions={}",
                                    crate::agents::codex::toml(&delivery.sentence)
                                );
                                assert_eq!(
                                    extra_args,
                                    vec![OsString::from("-c"), OsString::from(cfg)]
                                );
                            }
                            "agy" => {
                                // Align52 never rewrites a person's own `-i`/`--prompt-interactive`.
                                assert!(
                                    extra_args.is_empty(),
                                    "agy shim must not rewrite user args"
                                );
                            }
                            "pi" => {
                                assert_eq!(
                                    extra_args,
                                    vec![
                                        OsString::from("--append-system-prompt"),
                                        OsString::from(&delivery.sentence),
                                    ]
                                );
                            }
                            "opencode" => {
                                assert!(extra_env.contains(&(
                                    "ALIGN52_START_INSTRUCTIONS",
                                    delivery.sentence.clone()
                                )));
                            }
                            _ => unreachable!(),
                        }
                    }
                }
            }
        }

        // Antigravity prompt-free resume never injects a bogus user turn.
        let agy_delivery = crate::plan_runs::delivery_for("agy", BoardLevel::Mention, &data);
        let agy_blank_resume = Launch {
            sheet_prompt: false,
            attempt: AttemptId::mint(),
            thought: ThoughtId::mint(),
            session: SessionId::mint(),
            project: ProjectId::mint(),
            cwd: project.to_string_lossy().into_owned(),
            agent: "agy".into(),
            model: None,
            effort: None,
            prompt: String::new(),
            words: None,
            resume: Some("conv-42".into()),
            worktree: None,
        };
        let p = prepare(
            &agy_blank_resume,
            &data,
            &[],
            &agy_delivery,
            false,
            None,
            None,
        )
        .unwrap();
        assert!(
            !p.argv.iter().any(|a| a.starts_with("--prompt-interactive")),
            "blank resume must not send a spurious turn: {:?}",
            p.argv
        );
    }
}
