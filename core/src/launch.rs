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
    full_permissions: bool,
    pub(crate) local: Option<(crate::own::Own, crate::own::Connection)>,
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
    let hook =
        crate::roles::program().map_err(|e| format!("Align52 cannot find its own program: {e}"))?;
    let channel = Channel::of(agent);
    let home = agents::home(data, agent);
    let command = agents::command(agent);
    let message = l.words.as_ref().unwrap_or(&l.prompt);
    let instructions = match &l.words {
        Some(_) => format!(
            "{brief}\n\nTask details (follow the person’s message if these differ)\n{}",
            l.prompt
        ),
        None => brief.to_owned(),
    };
    let mut prompt = message.to_owned();
    if channel == Channel::Message && !instructions.is_empty() {
        prompt.push_str("\n\n");
        prompt.push_str(&instructions);
    }
    let run = Run {
        session: l.session,
        cwd: Path::new(&l.cwd),
        prompt: &prompt,
        words: None,
        // “Agents on a local model”: the provider supplies Pi's model argument.
        model: l
            .model
            .as_deref()
            .filter(|_| l.local_server.is_none() || agent.id() != "pi"),
        resume: l.resume.as_deref(),
        hook: &hook,
        home: &home,
        allowed,
        args: agents::theirs(agent.program(), &command),
    };
    let mut argv = agent.launch(&run);
    if full_permissions {
        let flags = agents::rules::of(agent.id()).map_or(&[][..], |r| r.approval(run.args));
        let at = 1;
        argv.splice(at..at, flags.iter().map(|v| (*v).to_owned()));
    }
    let probe = agent.probe(&hook, Path::new(&l.cwd));
    let (files, mut env) = (agent.files(&hook), agent.environment(&hook, &home));
    env.push(("ALIGN52_PAGES_EXE", hook.to_string_lossy().into_owned()));
    channel.configure(&instructions, &mut argv, &mut env);
    let hook_instructions = (channel == Channel::Hook).then_some(instructions);
    Ok(Prepared {
        full_permissions,
        local: None,
        hook_instructions,
        agent,
        argv,
        command,
        probe,
        home,
        files,
        env,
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
        let (agent, command) = (self.agent, std::mem::take(&mut self.command));
        let mut launched = std::mem::take(&mut self.argv);
        let (probe, cwd) = (self.probe.take(), PathBuf::from(&l.cwd));
        let (home, files) = (self.home.clone(), std::mem::take(&mut self.files));
        let local = self.local.take();
        let mut env = std::mem::take(&mut self.env);
        move || {
            if let Some((service, to)) = local {
                crate::local_model::configure(agent.id(), &to, &service, &mut launched, &mut env)?;
            }
            // The files its hooks are read from, before anything reads them.
            agents::checks::keep(&home, &files)?;
            let (name, program) = (agent.name(), agent.program());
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
            Ok(CommandLine {
                argv: start.run(more, launched),
                env,
            })
        }
    }
}

pub struct CommandLine {
    argv: Vec<String>,
    env: Vec<(&'static str, String)>,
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
        argv,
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
    terminal::spawn_with(core, &t, token, env.collect())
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
    if let Some(watch) = agents::Watch::new(agent.prompts()) {
        terminal::watch(core, id, watch);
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

pub(crate) fn send_to_prompt(
    core: &mut Core,
    session: align52_proto::SessionId,
    held: Option<&Holder>,
    bracketed: bool,
    words: impl FnOnce(&str) -> String,
) -> Result<terminal::Typing, String> {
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
            ("agy", message),
            ("fixture", message),
            ("fixture-silent", message),
            ("fixture-probed", message),
        ] {
            let l = Launch {
                attempt: AttemptId::mint(),
                thought: ThoughtId::mint(),
                session: SessionId::mint(),
                project: ProjectId::mint(),
                cwd: "project".into(),
                agent: agent.into(),
                local_server: None,
                model: None,
                prompt: request.into(),
                words: Some(message.into()),
                resume: None,
                worktree: None,
            };
            let p = prepare(&l, Path::new("data"), &[], note, false).unwrap();
            let opt_in = prepare(&l, Path::new("data"), &[], note, true).unwrap();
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
            if agent == "agy" {
                assert_eq!(last, &format!("{expected_message}\n\n{instructions}"));
                continue;
            }
            assert_eq!(last, expected_message, "{agent}");
            match agent {
                "codex" => {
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
}
