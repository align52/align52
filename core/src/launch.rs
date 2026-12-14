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

/// A run's command line, and the check it needs before it starts, if any.
pub struct Prepared {
    initial_paste: Option<String>,
    has_prompt_arg: bool,
    full_permissions: bool,
    scoped_command: bool,
    agent: &'static dyn Agent,
    argv: Vec<String>,
    hook_instructions: Option<String>,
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
    brief: &str,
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
    // Antigravity's board-enabled checkout has a SessionStart system-message
    // hook. Without a board, generated task details still need its message fallback.
    let channel = if agent.id() == "agy" && !brief.is_empty() {
        Channel::Hook
    } else {
        Channel::of(agent)
    };
    let home = agents::home(data, agent);
    let scoped_command = scoped.is_some();
    let command = match scoped {
        Some(c) => agents::judge(agent, &c.command)?,
        None => agents::command(agent),
    };
    let message = l.words.as_ref().unwrap_or(&l.prompt);
    let instructions = match &l.words {
        Some(_) => format!(
            "{brief}\n\nTask details (follow the person’s message if these differ)\n{}",
            l.prompt
        ),
        None => brief.to_owned(),
    };
    let mut prompt = terminal::pasteable(message);
    if l.sheet_prompt && prompt.trim().is_empty() {
        return Err("The first message is empty after removing control characters.".into());
    }
    if channel == Channel::Message && !instructions.is_empty() {
        prompt.push_str("\n\n");
        prompt.push_str(&terminal::pasteable(&instructions));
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
    let paste = if l.sheet_prompt {
        !agent.accepts_initial_prompt()
    } else {
        crate::secrets::remote() && agent.typed()
    };
    let mut initial_paste = None;
    if paste && !message.is_empty() {
        let mut text = message.to_owned();
        if !instructions.is_empty() && channel != Channel::Hook {
            text.push_str("\n\n");
            text.push_str(&instructions);
        }
        initial_paste = Some(text);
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
        args: agents::theirs(agent.program(), agents::command_parts(&command).1),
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
    if agent.id() == "agy" && channel == Channel::Hook {
        env.push(("ALIGN52_AGY_HOOK", hook.to_string_lossy().into_owned()));
    }
    env.push(("ALIGN52_PAGES_EXE", hook.to_string_lossy().into_owned()));
    if !paste {
        channel.configure(&instructions, &mut argv, &mut env);
    }
    let hook_instructions = (channel == Channel::Hook).then_some(instructions);
    Ok(Prepared {
        has_prompt_arg: !run.prompt.is_empty(),
        initial_paste,
        scoped_command,
        full_permissions,
        hook_instructions,
        agent,
        argv,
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
            Ok(CommandLine {
                argv: start.run(more, launched),
                env,
            })
        }
    }
}

pub struct CommandLine {
    argv: Vec<String>,
    env: Vec<(String, String)>,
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
        ..
    } = prepared;
    let CommandLine { argv, env } = command;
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
        tokio::task::spawn_local(async move {
            let result = async {
                crate::shim::wait_for_prompt(&me, session).await?;
                let live = me.upgrade().ok_or(EXITED)?;
                let typing = send_to_prompt(&mut live.borrow_mut(), session, None, true, |_| text)?;
                effects::written(typing, false).await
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
/// is a follow-up once the input thread has written it.
pub fn deliver(
    core: &mut Core,
    d: &Deliver,
    held: Option<&Holder>,
) -> Result<terminal::Typing, String> {
    send_to_prompt(core, d.session, held, true, |agent| told(agent, d))
}

pub(crate) fn prompt_blocked(
    core: &mut Core,
    session: align52_proto::SessionId,
) -> Result<bool, String> {
    let (row, open) = effects::read(core, |tx| {
        Ok((tx.session(session)?, tx.prompt_question_open(session)?))
    })
    .map_err(|e| e.message)?;
    let row = row
        .filter(|s| s.state != SessionState::Ended)
        .ok_or(EXITED)?;
    Ok(open
        || row.state == SessionState::Starting
        || row.terminal_id.is_some_and(|t| terminal::watching(core, t)))
}

pub(crate) fn send_to_prompt(
    core: &mut Core,
    session: align52_proto::SessionId,
    held: Option<&Holder>,
    bracketed: bool,
    words: impl FnOnce(&str) -> String,
) -> Result<terminal::Typing, String> {
    if prompt_blocked(core, session)? {
        return Err("The prompt is waiting for the agent.".into());
    }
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
            match terminal::paste(core, t.id, &text, bracketed) {
                None => Err(EXITED.into()),
                Some(Err(why)) => Err(unwritten(why)),
                Some(Ok(typing)) => Ok(typing),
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
            let p = prepare(&l, Path::new("data"), &[], note, false, None, None).unwrap();
            let sheet = Launch {
                sheet_prompt: true,
                words: None,
                prompt: " --yolo\u{1b}\r\nnext\tline\u{0}".into(),
                ..l.clone()
            };
            let started = prepare(&sheet, Path::new("data"), &[], note, false, None, None).unwrap();
            let clean = " --yolo\nnext\tline";
            let expected = match agent {
                "agy" => format!("--prompt-interactive={clean}"),
                "opencode" => format!("--prompt={clean}"),
                _ => clean.to_string(),
            };
            assert_eq!(started.argv.last(), Some(&expected), "{agent}");
            assert!(started.initial_paste.is_none());
            let opt_in = prepare(&l, Path::new("data"), &[], note, true, None, None).unwrap();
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
            let instructions = format!(
                "{note}\n\nTask details (follow the person’s message if these differ)\n{request}"
            );
            let last = p.argv.last().unwrap();
            assert_eq!(last, expected_message, "{agent}");
            match agent {
                "codex" | "agy" => {
                    assert_eq!(started.hook_instructions.as_deref(), Some(note));
                    assert_eq!(p.hook_instructions.as_ref(), Some(&instructions));
                    assert!(!p.argv.iter().any(|s| s.contains(note)));
                }
                "opencode" => assert!(
                    p.env
                        .contains(&("ALIGN52_START_INSTRUCTIONS", instructions))
                ),
                _ => {
                    let flag = match agent {
                        "fixture" | "fixture-silent" | "fixture-probed" => "--instructions",
                        _ => "--append-system-prompt",
                    };
                    assert!(
                        p.argv.windows(2).any(|v| v == [flag, &instructions]),
                        "{agent}"
                    );
                }
            }
        }
    }

    #[test]
    fn prepare_passes_unsuffixed_agy_effort_as_flag_and_opencode_model_in_env() {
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
            "",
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
        let p = prepare(&oc, Path::new("data"), &[], "", false, None, None).unwrap();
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
        let err = prepare(&oc_bad, Path::new("data"), &[], "", false, None, None)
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
            "",
            false,
            Some(&agy_choices),
            None,
        )
        .err()
        .unwrap();
        assert!(err.contains("ultra"), "{err}");
    }
}
