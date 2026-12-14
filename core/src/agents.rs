//! The agents the core knows (design §7): how a run of each starts, what its
//! hooks say in the core's one vocabulary, and what a hook that waited
//! prints for its agent. The hook half runs in `align52 hook`, so a payload
//! the core would not understand never reaches it; the launcher reads the
//! rest.
//!
//! An adapter is data and small pure functions: `event` and `reply` do no
//! I/O. What must run a program, telling whether an agent is installed and
//! signed in and the check some agents need before a run starts, is
//! described by the adapter and run by [`checks`]; so is asking an agent's
//! tool one question without a session, which is how a thought is routed
//! and its brief written (design §8). This module and its
//! children are the only place that names an agent; the list below is the
//! registry, and its first entry is the default agent.

pub mod antigravity;
pub mod checks;
pub mod choices;
pub mod claude;
pub mod codex;
pub mod install;
pub(crate) mod instructions;
pub mod opencode;
pub(crate) mod page_hooks;
pub(crate) mod page_turn;
pub mod pi;
pub mod plain;
pub(crate) mod plan;
pub mod quota;
pub mod rules;
pub(crate) mod sandboxed;
pub mod setup;

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use align52_proto::{AgentHealth, Answer, Ask, Event, ReplyVia, SessionEvent, SessionId};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// What one hook says.
#[derive(Debug)]
pub enum Heard {
    /// Reported, and the hook exits.
    Event(SessionEvent),
    /// Asked through the core: the agent lets this hook decide, so it waits
    /// for the answer and prints [`Agent::reply`].
    Wait(Ask),
    /// Reported once the hook has read the end of a file its agent keeps:
    /// what the payload leaves out, such as the turn's last message, is
    /// there. `fill` completes the event from the end of the first of
    /// `files` that can be read, or says none while the agent has not yet
    /// written what the event needs, and the hook reads again for a moment.
    /// With no file, or nothing in it by then, it is reported as it is.
    Read {
        event: SessionEvent,
        files: Vec<PathBuf>,
        fill: fn(&SessionEvent, &str) -> Option<SessionEvent>,
    },
}

/// What an agent's runs can do, read where the core decides.
#[derive(Clone, Copy, Debug)]
pub struct Caps {
    /// Its runs report through hooks. One that does not finishes its work
    /// by exiting 0 (design §5, `exited`).
    pub events: bool,
    /// A new run can continue the conversation of an ended session, from
    /// the handle its hooks report.
    pub resume: bool,
    /// Where its permission requests are answered: `Core` when a hook may
    /// decide them; none when none are heard.
    pub permissions: Option<ReplyVia>,
    /// Where the questions it asks the person are answered.
    pub questions: Option<ReplyVia>,
}

/// A new run, as the launcher starts it.
pub struct Run<'a> {
    pub session: SessionId,
    /// The folder it runs in.
    pub cwd: &'a Path,
    /// What it is told: the thought's brief, or its text.
    pub prompt: &'a str,
    /// The person's own words, when `prompt` is a brief that says them
    /// differently (design §8).
    pub words: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// The agent's handle of the conversation this run continues.
    pub resume: Option<&'a str>,
    /// This program, which the hooks run as `<hook> hook <id>`.
    pub hook: &'a Path,
    /// The folder of Align52's own that holds this agent's files
    /// ([`Agent::files`]): `<data>/agents/<id>`.
    pub home: &'a Path,
    /// What the person lets agents do beyond their default: the
    /// `agent_options` preference, each `<agent>.<option>`.
    pub allowed: &'a [String],
    /// The person's own arguments in their command for the agent (the
    /// `agent_commands` preference, [`theirs`]), which run before the ones
    /// [`Agent::launch`] gives: an adapter reads in them only the approval
    /// policy they state, as a shim reads it in what is typed.
    pub args: &'a [String],
}

/// Something an agent does only when the person lets it ([`Agent::options`]):
/// a switch in its row in Settings, off until they turn it on.
pub struct Choice {
    pub id: &'static str,
    /// The switch's name.
    pub name: &'static str,
    /// What turning it on allows, as a sentence for the person.
    pub allows: &'static str,
}

impl Run<'_> {
    /// Whether the person lets `agent` do what its option `id` is.
    pub fn allows(&self, agent: &dyn Agent, id: &str) -> bool {
        let named = |allowed: &String| {
            let option = allowed.strip_prefix(agent.id())?.strip_prefix('.')?;
            Some(option == id)
        };
        self.allowed.iter().any(|a| named(a) == Some(true))
    }

    /// The prompt as `agent` takes it: with the person's own words after
    /// the brief, when there are both.
    pub fn told(&self, agent: &dyn Agent) -> String {
        match self.words {
            Some(words) => agent.told(self.prompt, words),
            None => self.prompt.to_owned(),
        }
    }
}

/// How to tell whether an agent is installed and signed in: two of its own
/// commands, run by [`checks::detect`], and how to read what they print.
pub struct Detect {
    /// Arguments with which its program prints its version.
    pub version: &'static [&'static str],
    /// Reads the version from what that printed.
    pub version_of: fn(&str) -> Option<String>,
    /// Arguments with which it says whether it is signed in.
    pub account: &'static [&'static str],
    /// Reads that check's exit code and output: whether it is signed in,
    /// none when that cannot be told, and whom or how.
    pub account_of: AccountOf,
}

/// Reads an account check: whether it is signed in, and whom or how.
pub type AccountOf = fn(Option<i32>, &str) -> (Option<bool>, Option<String>);

/// Reads one line of a probe's output: none to read on, else the end, the
/// arguments it adds or why the run cannot start.
pub type Reader = Box<dyn FnMut(&str) -> Option<Result<Vec<String>, String>> + Send>;

/// A check that must pass before a run starts (design §7), run by
/// [`checks::probe`] on a thread of its own: a program, what is written to
/// its standard input, and how its output becomes more arguments for the
/// run, which go right after the program.
pub struct Probe {
    /// The program, a name looked up on the terminals' PATH, then its arguments.
    pub argv: Vec<String>,
    pub input: String,
    pub read: Reader,
}

/// What every agent's own words frame says about the two texts.
pub(crate) const WORDS: &str = "The text above is a brief written from what the person said. \
     What they said follows, word for word; where the two differ, their words count.";

/// Something an agent shows in its terminal and waits on there before it
/// is ready.
#[derive(Debug, PartialEq, Eq)]
pub struct Prompt {
    /// Words its terminal shows then, as text: a control sequence or a run
    /// of spaces between them is one space.
    pub shows: &'static str,
    /// The question's prompt.
    pub asks: &'static str,
}

/// Reads a terminal's output for the prompts of its agent: the text without
/// the terminal's control sequences, each prompt found once. The core reads
/// with it only until the agent is ready, never to follow its work.
pub struct Watch {
    prompts: &'static [Prompt],
    found: Vec<bool>,
    /// The end of the text read so far.
    tail: Vec<u8>,
    escape: Escape,
}

#[derive(Clone, Copy, PartialEq)]
enum Escape {
    No,
    Esc,
    /// `ESC [` up to its final byte.
    Csi,
    /// `ESC ]` up to BEL or `ESC \`.
    Osc,
    OscEsc,
}

impl Watch {
    /// None for an agent that shows nothing to wait on.
    pub fn new(prompts: &'static [Prompt]) -> Option<Watch> {
        (!prompts.is_empty()).then(|| Watch {
            prompts,
            found: vec![false; prompts.len()],
            tail: Vec::new(),
            escape: Escape::No,
        })
    }

    /// Reads more output: the first prompt it completes, once.
    pub fn read(&mut self, bytes: &[u8]) -> Option<&'static Prompt> {
        let longest = self
            .prompts
            .iter()
            .map(|p| p.shows.len())
            .max()
            .unwrap_or(0);
        let mut first = None;
        for &b in bytes {
            let (escape, text) = match (self.escape, b) {
                (Escape::No, 0x1b) => (Escape::Esc, None),
                (Escape::No, b) if b <= b' ' || b == 0x7f => (Escape::No, Some(b' ')),
                (Escape::No, b) => (Escape::No, Some(b)),
                (Escape::Esc, b'[') => (Escape::Csi, None),
                (Escape::Esc, b']') => (Escape::Osc, None),
                (Escape::Esc, _) => (Escape::No, Some(b' ')),
                (Escape::Csi, 0x40..=0x7e) => (Escape::No, Some(b' ')),
                (Escape::Csi, _) => (Escape::Csi, None),
                (Escape::Osc, 0x07) => (Escape::No, Some(b' ')),
                (Escape::Osc, 0x1b) => (Escape::OscEsc, None),
                (Escape::Osc, _) => (Escape::Osc, None),
                (Escape::OscEsc, _) => (Escape::No, Some(b' ')),
            };
            self.escape = escape;
            let Some(c) = text else { continue };
            if c == b' ' && self.tail.last() == Some(&b' ') {
                continue;
            }
            self.tail.push(c);
            if self.tail.len() > 2 * longest {
                self.tail.drain(..self.tail.len() - longest);
            }
            for (i, p) in self.prompts.iter().enumerate() {
                if !self.found[i] && self.tail.ends_with(p.shows.as_bytes()) {
                    self.found[i] = true;
                    first = first.or(Some(p));
                }
            }
        }
        first
    }
}

pub trait Agent: Sync {
    /// Its name: the shim's program name and the `<agent>` of `align52 hook`.
    fn id(&self) -> &'static str;

    /// Its name as a person knows it: what every sentence about it says.
    fn name(&self) -> &'static str;

    /// Whether it runs on this system. One that does not yet is listed and
    /// says so, runs nothing and has no shim.
    fn supported(&self) -> bool {
        true
    }

    /// The person added it: it can be changed and removed.
    fn own(&self) -> bool {
        false
    }

    /// What a person should know of it that nothing else in its row says,
    /// as a sentence; nothing for most agents.
    fn note(&self) -> Option<&'static str> {
        None
    }

    /// Whether a run reads what is typed into its terminal while it is
    /// there, so that a follow-up to it is typed. One that runs one task
    /// and ends does not: a follow-up waits until it has ended, and then
    /// goes on in a new run.
    fn typed(&self) -> bool {
        true
    }

    /// What it does only when the person lets it; nothing for most agents.
    fn options(&self) -> &'static [Choice] {
        &[]
    }

    /// Its program, found on the PATH of the terminals.
    fn program(&self) -> &'static str;

    /// Arguments that set what Align52 sets for its runs itself, which the
    /// person's command for it may not hold ([`judge`]), for an agent with
    /// no shim, whose rules say it for one with ([`rules::Rules::taken`]):
    /// what names a run's session, the file its hooks are in, where its task
    /// goes, the folder it works in, its model, and what makes it take nobody
    /// at its terminal. None for most agents.
    fn refused(&self) -> &'static [&'static str] {
        &[]
    }

    /// Whether this agent accepts a reasoning effort choice on a new session.
    fn supports_effort(&self) -> bool {
        true
    }

    fn caps(&self) -> Caps;

    /// The command line of a run, new or continuing `run.resume`: first the
    /// program, then its arguments, with the hooks attached as
    /// [`Agent::attach`] does. The core starts it as the terminal's direct
    /// child, with no shell around it.
    fn launch(&self, run: &Run) -> Vec<String>;

    /// Whether this adapter consumes the first message from its interactive launch arguments.
    fn accepts_initial_prompt(&self) -> bool {
        matches!(self.id(), "claude" | "codex" | "pi" | "opencode" | "agy")
    }

    /// The command typed into an Align52 shell to resume `handle` with no
    /// prompt and no hook flags (the shell's shim attaches those). None when
    /// the agent does not support resume.
    fn resume_argv(&self, _handle: &str, _model: Option<&str>) -> Option<Vec<String>> {
        None
    }

    /// Arguments, put before the person's own, with which a run of the agent
    /// calls `<exe> hook <id>` on its hook events. `home` is the folder its
    /// files are in, for an agent that is given them by a path.
    fn attach(&self, exe: &Path, home: &Path) -> Vec<OsString>;

    /// Files its runs read their hooks from, for an agent that takes them
    /// from a file and not from its arguments: a plugin, an extension, a
    /// settings file. Each is a path below a folder of Align52's own for
    /// this agent (`<data>/agents/<id>`, `home` above) with its content.
    /// The launcher and the shim write them before a run ([`checks::keep`]):
    /// nothing of the person's is written, and their project gets no file.
    fn files(&self, _exe: &Path) -> Vec<(&'static str, String)> {
        Vec::new()
    }

    /// Variables its runs are given beside the terminal's own, for an
    /// agent that is told by its environment where its settings are or how
    /// to reach what listens to it. Never a secret: the terminal's record
    /// does not keep them, but its children all get them.
    fn environment(&self, _exe: &Path, _home: &Path) -> Vec<(&'static str, String)> {
        Vec::new()
    }

    /// Variables a launched run is given beside its terminal's own. Defaults
    /// to [`Agent::environment`]; adapters that pass per-run settings such as
    /// a chosen model through the environment override this.
    fn launch_environment(&self, run: &Run) -> Vec<(&'static str, String)> {
        self.environment(run.hook, run.home)
    }

    /// The check a run in `cwd` needs before it starts, with its hooks
    /// calling `exe`; none for most agents.
    fn probe(&self, _exe: &Path, _cwd: &Path, _data: Option<&Path>) -> Option<Probe> {
        None
    }

    fn detect(&self) -> Detect;

    /// What a run is told when a brief was written from the person's
    /// words (design §8): the brief, then their words as they said them,
    /// marked as theirs, so the agent can check one against the other.
    fn told(&self, brief: &str, words: &str) -> String;

    /// Variables of the core's own environment that its runs need, such as
    /// the key a person signs it in with (design §7, §9): the only ones a
    /// terminal gets beyond the fixed list. None for most agents.
    fn variables(&self) -> &'static [&'static str] {
        &[]
    }

    /// What it may show in its terminal and wait on there before it is
    /// ready, before any hook runs (design §7): a question the core opens,
    /// answered in that terminal. None for most agents.
    fn prompts(&self) -> &'static [Prompt] {
        &[]
    }

    /// What a hook says, from the arguments after `hook <id>` and the
    /// payload on standard input: `None` when nothing the core keeps, `Err`
    /// only when it is no payload at all, which the hook reports and exits.
    fn event(&self, args: &[String], payload: &[u8]) -> Result<Option<Heard>, String>;

    /// What a hook that asked prints for its agent once the answer came;
    /// none prints nothing, which leaves the decision to the agent.
    fn reply(&self, args: &[String], payload: &[u8], answer: &Answer) -> Option<String>;
}

/// The agent named `id`: one this core has, or one the person removed,
/// which still has its name and says what its runs were ([`removed`]).
pub fn find(id: &str) -> Option<&'static dyn Agent> {
    AGENTS.iter().copied().find(|agent| agent.id() == id)
}

/// The agent named `id`, when this core has it now: not one the person
/// removed.
pub fn live(id: &str) -> Option<&'static dyn Agent> {
    all().into_iter().find(|agent| agent.id() == id)
}

/// The option `<agent>.<option>` names, when an agent has it.
pub fn option(name: &str) -> Option<&'static Choice> {
    let (agent, option) = name.split_once('.')?;
    find(agent)?.options().iter().find(|o| o.id == option)
}

/// Whether a capture may name the agent, by what detection last found of
/// it (`health`, its row of the `agents` collection): not while it is
/// known to be missing or signed out, so that no other agent runs the
/// thought in its place. While nothing is known, because no detection
/// has finished or the agent would not say whether it is signed in, it
/// may: a run that cannot start fails and says why.
pub fn usable(agent: &dyn Agent, health: Option<&AgentHealth>) -> Result<(), String> {
    let name = agent.name();
    if let Some(why) = removed(agent.id()) {
        return Err(why);
    }
    match health {
        _ if !agent.supported() => Err(format!("{name} does not run on this system yet")),
        Some(h) if h.command_fails.is_some() => Err(h.command_fails.clone().unwrap()),
        Some(h) if !h.installed => Err(format!("{name} is not installed on this computer")),
        // What was said before this look, and not since, refuses nothing:
        // the person may have signed in meanwhile.
        Some(h) if h.signed_in == Some(false) && !h.stale => {
            Err(format!("{name} is not signed in"))
        }
        _ => Ok(()),
    }
}

/// What a new look at an agent leaves of the last one. When its commands
/// could not say this time whether it is signed in, as with no network, or
/// have not run at all, as when a core starts, what they last said stands,
/// marked as such (`stale`), with the time they said it and the version
/// they named; otherwise the new look, as of `now`. A limit its tool spoke
/// of stands either way: a look at the sign-in says nothing of it.
pub fn merged(
    last: Option<&AgentHealth>,
    found: AgentHealth,
    now: align52_proto::Time,
) -> AgentHealth {
    let choices = if found.installed && found.supported {
        found
            .choices
            .or_else(|| last.and_then(|last| last.choices.clone()))
    } else {
        None
    };
    let found = AgentHealth {
        limited: last.and_then(|last| last.limited).or(found.limited),
        choices,
        ..found
    };
    match last.filter(|last| last.signed_in.is_some()) {
        Some(last)
            if found.installed
                && found.supported
                && found.signed_in.is_none()
                && found.command_fails.is_none() =>
        {
            AgentHealth {
                checked: last.checked,
                version: found.version.or_else(|| last.version.clone()),
                signed_in: last.signed_in,
                identity: last.identity.clone(),
                stale: true,
                ..found
            }
        }
        _ => AgentHealth {
            checked: now,
            ..found
        },
    }
}

/// The folder of Align52's own for the files of `agent`, in the data folder.
pub fn home(data: &Path, agent: &dyn Agent) -> PathBuf {
    data.join("agents").join(agent.id())
}

/// Every agent this core has, the default first: the build's own, then the
/// ones the person added and has not removed.
pub fn all() -> Vec<&'static dyn Agent> {
    AGENTS.to_vec()
}

/// Older histories keep the original agent ID on the session.
pub fn removed(id: &str) -> Option<String> {
    find(id)
        .is_none()
        .then(|| format!("{id} is no longer supported."))
}

/// Older installations may still have a saved custom-agent list.
pub fn set_own(_: &[align52_proto::OwnAgent]) -> Result<(), String> {
    Ok(())
}

/// How the person starts the core's agents that they start their own way
/// (the `agent_commands` preference): each agent's command word by word, or
/// why this build refuses it as it is stored ([`judge`]). An agent whose
/// command is refused starts as Align52 starts it, and its row says why.
static COMMANDS: std::sync::RwLock<Vec<Judged>> = std::sync::RwLock::new(Vec::new());

/// An agent's id, and its command word by word or why it is refused.
type Judged = (&'static str, Result<Vec<String>, String>);

/// Takes how the person starts the core's agents as it is now, each
/// agent's command judged by itself, so that one refused harms no other.
/// Returns the agents whose command, or why it is refused, changed.
pub fn set_commands(list: &[align52_proto::AgentCommand]) -> Vec<&'static dyn Agent> {
    let judged = |command: &align52_proto::AgentCommand| {
        let agent = AGENTS.iter().find(|agent| agent.id() == command.agent)?;
        let judged = judge(*agent, &command.command);
        (judged != Ok(Vec::new())).then(|| (agent.id(), judged))
    };
    let now: Vec<Judged> = list.iter().filter_map(judged).collect();
    let mut kept = COMMANDS.write().unwrap_or_else(|e| e.into_inner());
    let was = std::mem::replace(&mut *kept, now);
    let of = |list: &[Judged], id: &str| list.iter().find(|(agent, _)| *agent == id).cloned();
    let changed = |agent: &&'static dyn Agent| of(&was, agent.id()) != of(&kept, agent.id());
    AGENTS.iter().copied().filter(changed).collect()
}

/// The person's command for `agent`, word by word: none where Align52
/// starts it its own way, also where their command is refused.
pub fn command(agent: &dyn Agent) -> Vec<String> {
    let kept = COMMANDS.read().unwrap_or_else(|e| e.into_inner());
    let words = kept.iter().find(|(id, _)| *id == agent.id());
    words
        .and_then(|(_, words)| words.clone().ok())
        .unwrap_or_default()
}

/// Why this build refuses the person's command for `agent` as it is stored.
pub fn command_refused(agent: &dyn Agent) -> Option<String> {
    let kept = COMMANDS.read().unwrap_or_else(|e| e.into_inner());
    let words = kept.iter().find(|(id, _)| *id == agent.id());
    words.and_then(|(_, words)| words.clone().err())
}

/// Checks the person's commands as they are put: each new or changed one
/// is for an agent this build brings, once, and is one it takes ([`judge`]).
/// One kept as it was (`was`) stands, so that a command stored before,
/// which this build refuses, refuses the change of no other.
pub fn check_commands(
    list: &[align52_proto::AgentCommand],
    was: &[align52_proto::AgentCommand],
) -> Result<(), String> {
    check_commands_for(
        list,
        was,
        std::env::var("ALIGN52_SANDBOX_NETWORK").ok().as_deref(),
    )
}

pub(crate) fn check_commands_for(
    list: &[align52_proto::AgentCommand],
    was: &[align52_proto::AgentCommand],
    network: Option<&str>,
) -> Result<(), String> {
    for (i, command) in list.iter().enumerate() {
        let id = command.agent.as_str();
        if list[..i].iter().any(|other| other.agent == id) {
            return Err(format!("Keep one start command for {id}."));
        }
        if was.contains(command) {
            continue;
        }
        let agent = AGENTS.iter().find(|agent| agent.id() == id);
        let agent = agent.ok_or_else(|| format!("Align52 brings no agent named {id}"))?;
        let words = judge(*agent, &command.command)?;
        check_sandbox_command(&words, network)?;
        if crate::secrets::remote() && omits_environment() && !command_parts(&words).0.is_empty() {
            return Err("Save the start command on this computer.".into());
        }
    }
    Ok(())
}

/// The person's command for `agent` word by word, or why it cannot be: a
/// sentence the interface shows as it is. An empty command is none. Their
/// arguments for the agent, the words after the last that names its
/// program ([`theirs`]), may not set what Align52 sets for a run: what its
/// shim reads in what is typed says so ([`rules::Rules::refused`]), or for
/// an agent with no shim [`Agent::refused`]. That changes nothing of how
/// the command starts.
pub fn judge(agent: &dyn Agent, command: &str) -> Result<Vec<String>, String> {
    judge_for(agent, command, cfg!(windows))
}

/// The host validates environment commands using the target's Unix program rules.
pub fn judge_environment(agent: &dyn Agent, command: &str) -> Result<Vec<String>, String> {
    judge_for(agent, command, false)
}

fn judge_for(
    agent: &dyn Agent,
    command: &str,
    windows_program: bool,
) -> Result<Vec<String>, String> {
    let name = agent.name();
    if command.len() > 2000 || command.chars().any(char::is_control) {
        return Err(format!(
            "The command of {name} is too long, or not one line"
        ));
    }
    let words = split(command)?;
    let (env, argv) = command_parts(&words);
    if (!env.is_empty() && argv.is_empty()) || argv.first().is_some_and(String::is_empty) {
        return Err(format!(
            "The command of {name} needs a program as its first word"
        ));
    }
    if argv.first().is_some_and(|program| program.contains('='))
        || (assignments(command)?.0.len() != env.len())
    {
        return Err(format!(
            "The command of {name} needs a program after valid NAME=value assignments."
        ));
    }
    for assignment in env {
        if assignment
            .split_once('=')
            .unwrap()
            .0
            .to_ascii_uppercase()
            .starts_with("ALIGN52_")
        {
            return Err("Align52 sets its own session variables.".into());
        }
    }
    if windows_program
        && let Some(why) = argv
            .first()
            .and_then(|first| windows(name, agent.program(), first))
    {
        return Err(why);
    }
    let args = theirs(agent.program(), argv);
    let flag = match rules::of(agent.id()) {
        Some(rules) => rules.refused(args),
        None => {
            let known = rules::shorts(&[agent.refused()]);
            (args.iter()).find_map(|arg| rules::at_save(agent.refused(), &known, arg))
        }
    };
    match flag {
        Some(flag) => Err(format!(
            "Align52 sets {flag} itself for {name}: take {flag} out of the command"
        )),
        None => Ok(words),
    }
}

/// Parse assignment values without expanding variables, running substitutions or
/// invoking a shell. Keep the remaining command's existing path and quoting rules.
pub(crate) fn assignments(mut line: &str) -> Result<(Vec<String>, &str), String> {
    let mut env = Vec::new();
    loop {
        line = line.trim_start();
        let name_len = line
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        let (name, rest) = line.split_at(name_len);
        let Some(value) = rest
            .strip_prefix('=')
            .filter(|_| !name.is_empty() && !name.as_bytes()[0].is_ascii_digit())
        else {
            return Ok((env, line));
        };
        let mut word = format!("{name}=");
        let mut quote = None;
        let mut chars = value.char_indices().peekable();
        while let Some(&(_, ch)) = chars.peek() {
            if quote.is_none() && ch.is_whitespace() {
                break;
            }
            chars.next();
            match ch {
                ch if quote == Some(ch) => quote = None,
                '\'' | '"' if quote.is_none() => quote = Some(ch),
                '\\' if quote != Some('\'') => {
                    let Some(&(_, next)) = chars.peek() else {
                        return Err("An escape in the environment value is incomplete.".into());
                    };
                    if quote.is_none() || matches!(next, '"' | '$' | '`' | '\\') {
                        chars.next();
                        word.push(next);
                    } else {
                        word.push(ch);
                    }
                }
                _ => word.push(ch),
            }
        }
        if quote.is_some() {
            return Err("A quote in the command is not closed".into());
        }
        line = chars.peek().map_or("", |(i, _)| &value[*i..]);
        env.push(word);
    }
}

pub fn split(text: &str) -> Result<Vec<String>, String> {
    let (mut env, command) = assignments(text)?;
    let home = crate::terminal::home();
    for word in plain::words(command)? {
        env.push(match word.strip_prefix("~/") {
            Some(rest) => home.join(rest).to_string_lossy().into_owned(),
            None => word,
        });
    }
    Ok(env)
}

/// Assignments are consumed only at the beginning of a configured command.
pub(crate) fn command_parts(words: &[String]) -> (&[String], &[String]) {
    let count = words
        .iter()
        .take_while(|word| {
            word.split_once('=').is_some_and(|(key, _)| {
                !key.is_empty()
                    && !key.as_bytes()[0].is_ascii_digit()
                    && key.bytes().all(|c| c == b'_' || c.is_ascii_alphanumeric())
            })
        })
        .count();
    words.split_at(count)
}

pub fn public_command(text: &str) -> Result<String, String> {
    let (env, command) = assignments(text)?;
    if env.is_empty() {
        return Ok(text.to_owned());
    }
    let mut masked = String::new();
    for pair in env {
        let (key, _) = pair.split_once('=').unwrap();
        masked.push_str(key);
        masked.push_str("=•••• ");
    }
    masked.push_str(command);
    Ok(masked)
}

/// Preserve masked values when Settings writes the list back after an edit.
pub fn restore_command(text: &str, old: Option<&str>) -> String {
    let Some(old) = old else {
        return text.to_owned();
    };
    if public_command(old).as_deref() == Ok(text) {
        return old.to_owned();
    }
    let (Ok((env, tail)), Ok((was, _))) = (assignments(text), assignments(old)) else {
        return text.to_owned();
    };
    if !env.iter().any(|e| e.ends_with("=••••")) {
        return text.to_owned();
    }
    let mut full = String::new();
    for pair in env {
        let (key, value) = pair.split_once('=').unwrap();
        let value = if value == "••••" {
            was.iter()
                .rev()
                .filter_map(|s| s.split_once('='))
                .find(|(k, _)| *k == key)
                .map_or(value, |(_, v)| v)
        } else {
            value
        };
        full.push_str(key);
        full.push_str("='");
        full.push_str(&value.replace('\'', "'\\''"));
        full.push_str("' ");
    }
    full.push_str(tail);
    full
}

/// Enforce the selected network before saving or starting a sandbox command.
pub fn check_sandbox_command(words: &[String], network: Option<&str>) -> Result<(), String> {
    if !matches!(network, Some("none" | "providers")) {
        return Ok(());
    }
    let program = command_parts(words).0.len();
    for (index, word) in words.iter().enumerate() {
        let (key, value) = word.split_once('=').unwrap_or(("", word));
        let name = key.to_ascii_uppercase();
        let base = name.ends_with("BASE_URL")
            || name.ends_with("BASE_URI")
            || name.ends_with("API_BASE")
            || name.ends_with("ENDPOINT")
            || matches!(name.as_str(), "OLLAMA_HOST" | "OPENAI_API_HOST")
            || matches!(name.as_str(), "--BASE-URL" | "--ENDPOINT" | "--API-BASE")
            || matches!(word.as_str(), "--base-url" | "--endpoint" | "--api-base");
        let host = value.split('/').next().unwrap_or(value);
        let with_port = host
            .rsplit_once(':')
            .filter(|(_, port)| port.parse::<u16>().is_ok());
        let host = with_port
            .map_or(host, |(host, _)| host)
            .trim_matches(['[', ']']);
        let hostname = with_port.is_some()
            && !host.is_empty()
            && host.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || value.parse::<std::net::IpAddr>().is_ok()
            || host.eq_ignore_ascii_case("localhost")
            || host.parse::<std::net::IpAddr>().is_ok()
            || host.rsplit_once('.').is_some_and(|(labels, tld)| {
                !labels.is_empty()
                    && tld.len() >= 2
                    && tld.bytes().all(|c| c.is_ascii_alphabetic())
                    && labels.split('.').all(|l| {
                        !l.is_empty() && l.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    })
            });
        let address =
            value.contains("://") || value.starts_with("//") || index != program && hostname;
        if network == Some("none") && (base || address) {
            return Err(
                "The No network sandbox refuses a start command that names an address.".into(),
            );
        }
        if network == Some("providers") && base {
            return Err("The Provider only sandbox network refuses a custom model address.".into());
        }
    }
    Ok(())
}

pub(crate) fn omits_environment() -> bool {
    (crate::secrets::remote()
        || std::env::var("ALIGN52_TOKEN").is_ok_and(|token| token.starts_with("broker-")))
        && std::env::var("ALIGN52_SANDBOX").as_deref() != Ok("1")
}

/// The configuration folder the person's command for the agent `id` names
/// with a word `NAME=value`, which its sessions get
/// ([`session_environment`]): Claude Code's `CLAUDE_CONFIG_DIR`, Codex's
/// `CODEX_HOME`. None where it names none or where sessions do not get its
/// words; its usage, its sign-in check and its limits then follow the
/// folder its sessions run with.
pub(crate) fn folder_word(id: &str) -> Option<(&'static str, PathBuf)> {
    if omits_environment() {
        return None;
    }
    folder_named(id, &command(find(id)?))
}

/// [`folder_word`] in `words`, a command for the agent `id`: a whole path
/// only.
pub(crate) fn folder_named(id: &str, words: &[String]) -> Option<(&'static str, PathBuf)> {
    let name = folder_variable(id)?;
    let (env, _) = command_parts(words);
    // The last word of a name is the one the session gets.
    let value = (env.iter().rev().filter_map(|w| w.split_once('=')))
        .find(|(key, _)| *key == name)?
        .1;
    let path = PathBuf::from(value);
    path.is_absolute().then_some((name, path))
}

/// The variable that moves the agent `id`'s configuration folder.
fn folder_variable(id: &str) -> Option<&'static str> {
    match id {
        "claude" => Some("CLAUDE_CONFIG_DIR"),
        "codex" => Some("CODEX_HOME"),
        _ => None,
    }
}

/// The words of the person's command for the agent `id` that say how its
/// sessions sign in, as its sessions get them ([`session_environment`]):
/// the agent's own variables ([`Agent::variables`]), for Claude Code its
/// folder, token and key. Its sign-in check and its limits reading run with
/// them, so that they ask about the sign-in its sessions use. None where
/// sessions do not get its words.
pub(crate) fn sign_in_words(id: &str) -> Vec<(String, String)> {
    if omits_environment() {
        return Vec::new();
    }
    find(id).map_or_else(Vec::new, |agent| sign_in_named(agent, &command(agent)))
}

/// [`sign_in_words`] in `words`, a command for `agent`: the last word of
/// each name, which is the one a session gets; its folder only as a whole
/// path ([`folder_named`]).
pub(crate) fn sign_in_named(agent: &dyn Agent, words: &[String]) -> Vec<(String, String)> {
    let (env, _) = command_parts(words);
    let mut out: Vec<(String, String)> = Vec::new();
    for (key, value) in env.iter().filter_map(|w| w.split_once('=')) {
        if agent.variables().contains(&key) {
            out.retain(|(k, _)| k != key);
            out.push((key.to_owned(), value.to_owned()));
        }
    }
    if let Some(name) = folder_variable(agent.id())
        && folder_named(agent.id(), words).is_none()
    {
        out.retain(|(k, _)| k != name);
    }
    out
}

pub(crate) fn session_environment(words: &[String]) -> Result<Vec<(String, String)>, String> {
    if omits_environment() {
        return Ok(Vec::new());
    }
    check_sandbox_command(
        words,
        std::env::var("ALIGN52_SANDBOX_NETWORK").ok().as_deref(),
    )?;
    Ok(command_parts(words)
        .0
        .iter()
        .filter_map(|pair| pair.split_once('='))
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect())
}

/// Whether `word` names a file of the program `program`: with a folder or
/// none, and on Windows in any case and with an extension of `PATHEXT`, as
/// the program is found.
fn names(word: &str, program: &str) -> bool {
    let Some(file) = Path::new(word).file_name().and_then(|f| f.to_str()) else {
        return false;
    };
    if !cfg!(windows) {
        return file == program;
    }
    let file = file.to_ascii_lowercase();
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let mut exts = exts.split(';').filter(|e| !e.is_empty());
    let stem = exts.find_map(|ext| file.strip_suffix(&ext.to_ascii_lowercase()));
    stem.unwrap_or(&file) == program
}

/// The person's own arguments in their command for an agent whose program
/// is `program`: the words after the last word that names it; none where no
/// word does. They are judged ([`judge`]) and read for the approval policy
/// they state ([`Run::args`]), never to build what starts the agent.
pub fn theirs<'a>(program: &str, words: &'a [String]) -> &'a [String] {
    match words.iter().rposition(|word| names(word, program)) {
        Some(at) => &words[at + 1..],
        None => &[],
    }
}

/// Splits a configured start command into the program prefix (up to and
/// including the last word that names `program`, or the first word when none
/// does) and the configured arguments after it.
pub fn split_command<'a>(program: &str, words: &'a [String]) -> (&'a [String], &'a [String]) {
    if words.is_empty() {
        return (&[], &[]);
    }
    match words.iter().rposition(|word| names(word, program)) {
        Some(at) => (&words[..=at], &words[at + 1..]),
        None => (&words[..1], &words[1..]),
    }
}

/// Whether `word` is a bare name of `program` with no folder component.
pub fn bare_name(word: &str, program: &str) -> bool {
    names(word, program)
        && Path::new(word)
            .parent()
            .is_none_or(|p| p.as_os_str().is_empty())
}

/// What starts an agent, up to the arguments Align52 gives it: the program
/// that is run, found, and the words after it, the person's command word
/// for word. `theirs`: it is the person's command, whose program may start
/// the agent as a child of its own, so that a check of Align52's ends the
/// two together.
#[derive(Debug, PartialEq, Eq)]
pub struct Start {
    pub program: PathBuf,
    pub head: Vec<String>,
    pub theirs: bool,
}

impl Start {
    /// What a run or a question of Align52's own to the agent (its checks,
    /// a thought placed by its model) starts with: the program and the
    /// words after it.
    pub fn asks(&self) -> Vec<String> {
        let program = self.program.to_string_lossy().into_owned();
        std::iter::once(program).chain(self.head.clone()).collect()
    }

    /// The command line of a run: this, what its check added (`more`), and
    /// the arguments its adapter gives it (`launched`, as [`Agent::launch`]
    /// gives it, whose program this stands for), so that Align52's come last.
    pub fn run(&self, more: Vec<String>, launched: Vec<String>) -> Vec<String> {
        let align52 = more.into_iter().chain(launched.into_iter().skip(1));
        self.asks().into_iter().chain(align52).collect()
    }
}

/// What starts the agent named `name`, whose program is `program`, as
/// `words`, the person's command for it, say: their words as written, the
/// first found as a program, Align52's arguments to follow the last; with
/// none, its program alone. `find` finds a program named without a folder;
/// one named with a folder is taken as written, a whole path to a file that
/// may be run.
pub fn start(
    name: &str,
    program: &str,
    words: &[String],
    find: impl Fn(&str) -> Option<PathBuf>,
) -> Result<Start, String> {
    let (env, words) = command_parts(words);
    if !env.is_empty() && words.is_empty() {
        return Err(format!(
            "The command of {name} needs a program after its environment."
        ));
    }
    let Some((first, rest)) = words.split_first() else {
        let found = find(program)
            .ok_or_else(|| format!("{program} is not installed: no folder of the PATH has it"))?;
        return Ok(Start {
            program: found,
            head: Vec::new(),
            theirs: false,
        });
    };
    let path = Path::new(first);
    let found = match path.components().count() == 1 && !path.has_root() {
        true => find(first),
        false => Some(path.to_owned())
            .filter(|path| path.is_absolute() && crate::roles::shim::runnable(path)),
    };
    let found = found.ok_or_else(|| {
        format!("Align52 finds no program named {first} for the command of {name}")
    })?;
    Ok(Start {
        program: found,
        head: rest.to_vec(),
        theirs: true,
    })
}

/// Why the person's command for the agent named `name`, whose program is
/// `program`, cannot start with `first` on Windows: there it starts with the
/// agent's program, a file of that name with a folder or none and an
/// extension a program has, and with no program of theirs around it, which
/// would hand the task on without the quoting Align52 writes for it
/// (`sys::command_line`), to a batch file through the command prompt.
pub fn windows(name: &str, program: &str, first: &str) -> Option<String> {
    let file = first
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(first)
        .to_ascii_lowercase();
    let exts = [".exe", ".cmd", ".bat", ".com"];
    let stem = exts
        .iter()
        .find_map(|ext| file.strip_suffix(ext))
        .unwrap_or(&file);
    (stem != program).then(|| {
        format!(
            "On Windows the command of {name} must start with {program}: Windows cannot pass a task safely through another program"
        )
    })
}

/// What starts `agent` as the core runs and asks it: the person's command
/// for it, its first word found on the PATH of the terminals, or else where
/// the agent's installer puts it ([`install::placed`]): an agent installed
/// since this core started is there before any PATH names its folder.
pub fn started(agent: &dyn Agent) -> Result<Start, String> {
    crate::terminal::login::snapshot().map_err(|e| e.to_string())?;
    let words = command(agent);
    let find = |name: &str| crate::terminal::find(name).or_else(|| install::placed(name));
    start(agent.name(), agent.program(), &words, find)
}

/// The agents a core lists as it starts and looks at by itself, the first
/// time it gives one a thought (`agents` collection, design §7): every
/// one, except in a build with the test fixtures, where only the fixture
/// agents, so that a test never runs a real agent's commands.
pub fn at_start() -> Vec<&'static dyn Agent> {
    #[cfg(feature = "fixtures")]
    let detected = |a: &&dyn Agent| a.program() == crate::roles::fixture::PROGRAM;
    #[cfg(not(feature = "fixtures"))]
    let detected = |_: &&dyn Agent| true;
    all().into_iter().filter(detected).collect()
}

/// The variables every agent declares it needs, each once.
pub fn variables() -> Vec<&'static str> {
    let mut all: Vec<&'static str> = AGENTS.iter().flat_map(|a| a.variables()).copied().collect();
    all.sort_unstable();
    all.dedup();
    all
}

/// The registry: the one list that names agents outside their adapters.
const AGENTS: &[&dyn Agent] = &[
    &claude::Claude,
    &codex::Codex,
    &antigravity::Antigravity,
    &pi::Pi,
    &opencode::OpenCode,
    #[cfg(feature = "fixtures")]
    &Fixture {
        events: true,
        probed: false,
    },
    #[cfg(feature = "fixtures")]
    &Fixture {
        events: false,
        probed: false,
    },
    #[cfg(feature = "fixtures")]
    &Fixture {
        events: true,
        probed: true,
    },
];

/// A hook payload: one JSON object.
pub(crate) struct Payload(Map<String, Value>);

impl Payload {
    pub(crate) fn parse(bytes: &[u8]) -> Result<Payload, String> {
        match serde_json::from_slice(bytes) {
            Ok(Value::Object(fields)) => Ok(Payload(fields)),
            Ok(_) => Err("the payload is no JSON object".into()),
            Err(e) => Err(format!("the payload is no JSON: {e}")),
        }
    }

    pub(crate) fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    /// A text field, when it is one and not empty.
    pub(crate) fn str(&self, key: &str) -> Option<&str> {
        self.0.get(key)?.as_str().filter(|s| !s.is_empty())
    }
}

/// A short digest of `parts`, for an id a payload does not carry: the same
/// parts give the same id, so a repeat is still told apart from a new one.
pub(crate) fn digest(parts: &[&[u8]]) -> String {
    let mut h = Sha256::new();
    for part in parts {
        h.update((part.len() as u64).to_be_bytes());
        h.update(part);
    }
    h.finalize()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Tags agents submit as user prompts for their own bookkeeping (background
/// task notifications, slash-command echoes, system context), not words the
/// person typed.
const SYNTHETIC_TAGS: &[&str] = &[
    "task-notification",
    "command-name",
    "command-message",
    "command-args",
    "local-command-stdout",
    "local-command-stderr",
    "local-command-caveat",
    "system-reminder",
    "bash-input",
    "bash-stdout",
    "bash-stderr",
    "new-diagnostics",
    "environment_context",
    "user_instructions",
    "turn_aborted",
];

/// A prompt reported by a hook, or `None` when empty or synthetic (an agent's
/// own notification or context wrapper rather than words the person typed).
pub(crate) fn user_prompt(prompt: Option<&str>) -> Option<String> {
    let text = prompt?;
    let trimmed = text.trim_start();
    if trimmed.is_empty() || trimmed.starts_with("[Request interrupted by user") {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('<')
        && SYNTHETIC_TAGS.iter().any(|tag| {
            rest.strip_prefix(tag).is_some_and(|after| {
                after.starts_with('>') || after.starts_with(char::is_whitespace)
            })
        })
    {
        return None;
    }
    Some(fit(text, align52_proto::MAX_TEXT))
}

/// `text` cut at a character boundary so that it takes at most `limit`
/// bytes as a JSON string, which is how the protocol bounds a text.
pub(crate) fn fit(text: &str, limit: usize) -> String {
    let mut bytes = 2; // JSON includes both quotation marks.
    for (at, ch) in text.char_indices() {
        bytes += match ch {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
            '\0'..='\u{1f}' => 6,
            _ => ch.len_utf8(),
        };
        if bytes > limit {
            return text[..at].to_owned();
        }
    }
    text.to_owned()
}

/// The first line of `text`, cut to `chars` characters, with an ellipsis
/// when anything was left out.
pub(crate) fn line(text: &str, chars: usize) -> String {
    let first = text.trim().lines().next().unwrap_or_default().trim();
    let cut: String = first.chars().take(chars).collect();
    if cut.len() < text.trim().len() {
        format!("{cut}…")
    } else {
        cut
    }
}

/// A `session.event` from a hook, with the id that makes a repeat ignored.
pub(crate) fn said(id: String, subagent: bool, resume: Option<&str>, event: Event) -> Heard {
    Heard::Event(SessionEvent {
        id,
        turn: None,
        subagent,
        resume: resume.map(|r| fit(r, 256)),
        event,
    })
}

/// The field of a tool's input that says best what it does.
fn gist(input: Option<&Value>) -> Option<&str> {
    let input = input?;
    [
        "description",
        "command",
        "file_path",
        "path",
        "pattern",
        "url",
        "query",
    ]
    .iter()
    .find_map(|key| input.get(key)?.as_str().filter(|s| !s.trim().is_empty()))
}

/// One line of activity for a tool the agent runs: its name and what it does.
pub(crate) fn activity(tool: &str, input: Option<&Value>) -> String {
    match gist(input) {
        Some(what) => line(&format!("{tool}: {}", line(what, 160)), 200),
        None => line(tool, 200),
    }
}

/// A permission request as a confirm question: its prompt and, in its
/// detail, the tool's whole input.
pub(crate) fn permission(agent: &str, request: String, tool: &str, input: Option<&Value>) -> Ask {
    let what = match input.and_then(|i| i.get("command")?.as_str()) {
        Some(command) => format!("run {}", line(command, 200)),
        None => match gist(input) {
            Some(what) => format!("use {tool}: {}", line(what, 200)),
            None => format!("use {tool}"),
        },
    };
    let detail = input.map(|i| serde_json::to_string_pretty(i).unwrap_or_default());
    Ask {
        request,
        kind: align52_proto::QuestionKind::Confirm,
        prompt: fit(&format!("{agent} asks to {what}"), 1000),
        detail: detail.map(|d| fit(&d, 16 << 10)),
        source: Some(align52_proto::QuestionSource::Permission),
    }
}

/// `exe` quoted for the shell an agent runs its hook commands with.
pub(crate) fn quoted(exe: &Path) -> String {
    let exe = exe.to_string_lossy();
    if cfg!(windows) {
        format!("\"{exe}\"")
    } else {
        format!("'{}'", exe.replace('\'', r"'\''"))
    }
}

/// The stand-in agent of the tests: the program `fixture-agent`, this
/// binary under that name (design §13). As `fixture` its payloads are
/// already in the core's words: a `session.event`'s arguments, and a
/// question with `"wait": true` waits. As `fixture-silent` it has no hooks
/// and reports only by exiting. As `fixture-probed` its runs need a check
/// before they start, which runs `fixture-agent` once and adds `--probed`.
#[cfg(feature = "fixtures")]
struct Fixture {
    events: bool,
    probed: bool,
}

#[cfg(feature = "fixtures")]
impl Fixture {
    fn said(payload: &[u8]) -> Result<(bool, SessionEvent), String> {
        let mut said: serde_json::Value =
            serde_json::from_slice(payload).map_err(|e| e.to_string())?;
        let wait = (said.as_object_mut())
            .and_then(|fields| fields.remove("wait"))
            .is_some_and(|wait| wait == true);
        Ok((
            wait,
            serde_json::from_value(said).map_err(|e| e.to_string())?,
        ))
    }
}

#[cfg(feature = "fixtures")]
impl Agent for Fixture {
    fn id(&self) -> &'static str {
        match (self.events, self.probed) {
            (_, true) => "fixture-probed",
            (true, false) => "fixture",
            (false, false) => "fixture-silent",
        }
    }

    fn name(&self) -> &'static str {
        match self.id() {
            "fixture" => "Fixture agent",
            other => other,
        }
    }

    fn program(&self) -> &'static str {
        crate::roles::fixture::PROGRAM
    }

    /// Its hooks, as an agent's file of them is.
    fn refused(&self) -> &'static [&'static str] {
        &["--hook"]
    }

    fn caps(&self) -> Caps {
        Caps {
            events: self.events,
            resume: self.events,
            permissions: None,
            questions: self.events.then_some(ReplyVia::Core),
        }
    }

    /// One thing it does only when let, as an agent with such a switch has it.
    fn options(&self) -> &'static [Choice] {
        const MORE: &[Choice] = &[Choice {
            id: "more",
            name: "More",
            allows: "The fixture agent is started with --more.",
        }];
        if self.events && !self.probed {
            MORE
        } else {
            &[]
        }
    }

    fn accepts_initial_prompt(&self) -> bool {
        true
    }

    fn launch(&self, run: &Run) -> Vec<String> {
        let hooks = self.events.then(|| self.attach(run.hook, run.home));
        let hooks = hooks.into_iter().flatten();
        let mut argv = vec![self.program().to_owned()];
        argv.extend(hooks.map(|a| a.to_string_lossy().into_owned()));
        if run.resume.is_none() {
            if let Some(model) = run.model {
                argv.extend(["--model".into(), model.into()]);
            }
            if let Some(effort) = run.effort {
                argv.extend(["--effort".into(), effort.into()]);
            }
        }
        argv.extend(run.allows(self, "more").then(|| "--more".to_owned()));
        if let Some(handle) = run.resume {
            argv.extend(["--resume".into(), handle.into()]);
        }
        argv.push(run.told(self));
        argv
    }

    fn resume_argv(&self, handle: &str, _model: Option<&str>) -> Option<Vec<String>> {
        self.events
            .then(|| vec![self.id().to_owned(), "--resume".into(), handle.into()])
    }

    fn attach(&self, exe: &Path, _: &Path) -> Vec<OsString> {
        vec!["--hook".into(), exe.into()]
    }

    /// One file and one variable, as an agent that reads its hooks from a
    /// plugin folder would have them.
    fn files(&self, _: &Path) -> Vec<(&'static str, String)> {
        match self.events {
            true => vec![("kept/note.txt", "kept for the fixture agent\n".into())],
            false => Vec::new(),
        }
    }

    fn environment(&self, _: &Path, home: &Path) -> Vec<(&'static str, String)> {
        match self.events {
            true => vec![("FIXTURE_AGENT_HOME", home.to_string_lossy().into_owned())],
            false => Vec::new(),
        }
    }

    fn variables(&self) -> &'static [&'static str] {
        &["FIXTURE_AGENT_KEY"]
    }

    fn prompts(&self) -> &'static [Prompt] {
        const TRUST: &[Prompt] = &[Prompt {
            shows: "Do you trust the files in this folder?",
            asks: "The fixture agent is asking whether to trust this folder",
        }];
        if self.events { TRUST } else { &[] }
    }

    fn probe(&self, _: &Path, _: &Path, _: Option<&Path>) -> Option<Probe> {
        self.probed.then(|| Probe {
            argv: vec![self.program().into(), "print:probed".into()],
            input: String::new(),
            read: Box::new(|line| (line.trim() == "probed").then(|| Ok(vec!["--probed".into()]))),
        })
    }

    fn detect(&self) -> Detect {
        Detect {
            version: &["print:fixture 1.0"],
            version_of: |out| out.lines().last().map(|l| l.trim().to_owned()),
            account: &["print:signed in as fixture"],
            account_of: |code, out| {
                let signed = out.contains("signed in as fixture");
                (
                    Some(code == Some(0) && signed),
                    signed.then(|| "fixture".into()),
                )
            },
        }
    }

    /// The brief alone: a test scripts the fixture agent with it, a step
    /// to a line, so nothing may follow it. What the real agents are told
    /// is proven on their adapters.
    fn told(&self, brief: &str, _: &str) -> String {
        brief.to_owned()
    }

    fn event(&self, _: &[String], payload: &[u8]) -> Result<Option<Heard>, String> {
        match Self::said(payload)? {
            (false, event) => Ok(Some(Heard::Event(event))),
            (
                true,
                SessionEvent {
                    event: Event::Question { question },
                    ..
                },
            ) => Ok(Some(Heard::Wait(question))),
            (true, _) => Err("only a question waits".into()),
        }
    }

    fn reply(&self, _: &[String], payload: &[u8], answer: &Answer) -> Option<String> {
        use align52_proto::QuestionKind;
        let choices = match Self::said(payload).ok()?.1.event {
            Event::Question { question } => match question.kind {
                QuestionKind::Choice { choices } => choices,
                _ => Vec::new(),
            },
            _ => Vec::new(),
        };
        Some(crate::roles::said(answer, &choices))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_cut_to_fit_its_bound_as_json() {
        assert_eq!(fit("short", 100), "short");
        let quotes = "\"".repeat(100);
        let cut = fit(&quotes, 50);
        assert_eq!(cut, "\"".repeat(24));
        assert_eq!(fit("猫\n\u{0001}z", 13), "猫\n\u{0001}");
        let wide = "é".repeat(100);
        let cut = fit(&wide, 51);
        assert!(serde_json::to_string(&cut).unwrap().len() <= 51);
        assert!(cut.chars().all(|c| c == 'é'));
    }

    #[test]
    fn the_same_parts_give_the_same_digest() {
        assert_eq!(digest(&[b"a", b"bc"]), digest(&[b"a", b"bc"]));
        assert_ne!(digest(&[b"a", b"bc"]), digest(&[b"ab", b"c"]));
    }

    #[test]
    fn the_default_agent_is_the_registrys_first() {
        assert_eq!(all()[0].id(), "claude");
        for agent in all() {
            assert_eq!(find(agent.id()).map(|a| a.id()), Some(agent.id()));
        }
    }

    #[test]
    fn each_resumable_agent_builds_its_shell_resume_command() {
        assert_eq!(
            find("claude").unwrap().resume_argv("c-1", Some("opus")),
            Some(vec!["claude".into(), "--resume".into(), "c-1".into()])
        );
        assert_eq!(
            find("codex").unwrap().resume_argv("x-1", Some("o3")),
            Some(vec!["codex".into(), "resume".into(), "x-1".into()])
        );
        assert_eq!(
            find("agy").unwrap().resume_argv("a-1", Some("gemini")),
            Some(vec![
                "agy".into(),
                "--model".into(),
                "gemini".into(),
                "--conversation".into(),
                "a-1".into(),
            ])
        );
        assert_eq!(
            find("agy").unwrap().resume_argv("a-1", None),
            Some(vec!["agy".into(), "--conversation".into(), "a-1".into()])
        );
        assert_eq!(
            find("pi").unwrap().resume_argv("p-1", Some("sonnet")),
            Some(vec![
                "pi".into(),
                "--model".into(),
                "sonnet".into(),
                "--session".into(),
                "p-1".into(),
            ])
        );
        assert_eq!(
            find("opencode").unwrap().resume_argv("o-1", Some("any")),
            Some(vec!["opencode".into(), "--session".into(), "o-1".into()])
        );
        #[cfg(feature = "fixtures")]
        {
            assert_eq!(
                find("fixture").unwrap().resume_argv("f-1", None),
                Some(vec!["fixture".into(), "--resume".into(), "f-1".into()])
            );
            assert_eq!(
                find("fixture-silent").unwrap().resume_argv("f-1", None),
                None
            );
        }
    }
}
