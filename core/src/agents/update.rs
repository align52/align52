//! Updating an agent where it runs: with its maker's own update command, as
//! the person, once they pressed its key. The table below is the one place
//! that names a command; a call names only the agent. The command runs off
//! the core's thread with no terminal and an empty input, so what it asks
//! cannot be answered there: it is then ended, and the person is offered the
//! same command in a terminal. Nothing of Align52's own is in its
//! environment, no sign-in and no key.

use std::cmp::Ordering;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::LazyLock;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant, SystemTime};

use align52_proto::{AgentHealth, AgentUpdate, UpdateRun, UpdateState};

use super::{Agent, Start, fit};

/// One agent's own update command.
#[derive(Debug, PartialEq, Eq)]
pub struct Updater {
    /// The agent's id ([`Agent::id`]).
    pub agent: &'static str,
    /// What its program is given, as its own help names it.
    pub args: &'static [&'static str],
}

/// Every update command Align52 runs, one per agent: `claude update --help`
/// ("Check for updates and install if available"), `codex update --help`
/// ("Update Codex to the latest version"), `agy update --help`, and
/// `opencode upgrade --help` ("Upgrade OpenCode to the latest or a specific
/// version"), read from Claude Code 2.1.357, Codex 0.179.0, Antigravity 1.6.3
/// and OpenCode 2.5.0.
pub const UPDATERS: &[Updater] = &[
    Updater {
        agent: "claude",
        args: &["update"],
    },
    Updater {
        agent: "codex",
        args: &["update"],
    },
    Updater {
        agent: "agy",
        args: &["update"],
    },
    Updater {
        agent: "opencode",
        args: &["upgrade"],
    },
];

/// The agents Align52 knows and does not update: Pi, whose own command for
/// it is not proven, and the stand-ins of Align52's tests.
pub const NONE: &[&str] = &["pi", "fixture", "fixture-silent", "fixture-probed"];

/// The update command of the agent named `agent`, if it has one here.
pub fn of(agent: &str) -> Option<&'static Updater> {
    UPDATERS.iter().find(|u| u.agent == agent)
}

/// How long an update may take in all, and how long it may say nothing after
/// a line that asks something before it counts as waiting for an answer.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub whole: Duration,
    pub quiet: Duration,
}

/// An update may download hundreds of megabytes.
pub const LIMITS: Limits = Limits {
    whole: Duration::from_secs(600),
    quiet: Duration::from_secs(10),
};

/// How `agent`, started as `start` says, is updated here. None for one with
/// no command in the table; for one the person starts with a command of
/// their own, which would take the word `update` as it likes; and in a
/// sandbox, whose agents are Align52's shared, read-only installs
/// (`sandbox::agents`).
pub fn way(agent: &dyn Agent, start: &Start) -> Option<AgentUpdate> {
    if std::env::var("ALIGN52_SANDBOX").as_deref() == Ok("1") {
        return None;
    }
    way_of(agent.id(), agent.program(), start)
}

fn way_of(agent: &str, program: &str, start: &Start) -> Option<AgentUpdate> {
    let updater = of(agent)?;
    let own = !start.theirs
        || start.head.is_empty()
            && start.program.file_stem().and_then(|s| s.to_str()) == Some(program);
    own.then(|| AgentUpdate {
        command: format!("{program} {}", updater.args.join(" ")),
        keeps_sessions: keeps_sessions(agent, &start.program),
        run: None,
    })
}

/// Whether the sessions of `agent` that run go on untouched while its program
/// `program` is updated. Known only of Claude Code's own install: each
/// version is a file of its own in `claude/versions`, and the program is a
/// link to one of them, so an update adds a file and moves the link. Codex
/// says of its own command that it "may interrupt active or queued work";
/// the others say nothing.
fn keeps_sessions(agent: &str, program: &Path) -> bool {
    let Some(real) = (agent == "claude").then(|| program.canonicalize().ok()) else {
        return false;
    };
    let real = real.unwrap_or_default();
    let words: Vec<_> = (real.components())
        .filter_map(|c| match c {
            Component::Normal(word) => word.to_str(),
            _ => None,
        })
        .collect();
    matches!(words[..], [.., "claude", "versions", _]) && real != program
}

/// Which file an agent's program is now: another one means it was updated,
/// by itself or by someone, and what its commands said no longer holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Print {
    file: PathBuf,
    size: u64,
    changed: Option<SystemTime>,
    /// Its number in the file system: npm gives every file one same time.
    #[cfg(unix)]
    number: u64,
}

/// [`Print`] of the program that starts `agent`. It only looks.
pub fn print(agent: &dyn Agent) -> Option<Print> {
    print_of(&super::started(agent).ok()?.program)
}

fn print_of(program: &Path) -> Option<Print> {
    let file = program.canonicalize().ok()?;
    let meta = file.metadata().ok()?;
    Some(Print {
        size: meta.len(),
        changed: meta.modified().ok(),
        #[cfg(unix)]
        number: std::os::unix::fs::MetadataExt::ino(&meta),
        file,
    })
}

/// How version `a` stands to `b`, number by number; none when either cannot
/// be read, which says nothing of the two.
pub fn compare(a: &str, b: &str) -> Option<Ordering> {
    let (a, b) = (Version::read(a)?, Version::read(b)?);
    let zero = String::new();
    for i in 0..a.numbers.len().max(b.numbers.len()) {
        let at = |v: &Version| v.numbers.get(i).unwrap_or(&zero).clone();
        match by_number(&at(&a), &at(&b)) {
            Ordering::Equal => {}
            other => return Some(other),
        }
    }
    Some(match (a.before.is_empty(), b.before.is_empty()) {
        (true, true) => Ordering::Equal,
        // One before a release is older than the release.
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => before(&a.before, &b.before),
    })
}

/// A version as it is read out of what a program prints: its numbers, with
/// no zero in front, and the words of a version before a release.
struct Version {
    numbers: Vec<String>,
    before: Vec<String>,
}

impl Version {
    fn read(text: &str) -> Option<Version> {
        static SHAPE: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(
                r"(?:^|\s)v?([0-9]+(?:\.[0-9]+)+)(?:-([0-9A-Za-z.-]+))?(?:\+\S*)?(?:\s|$)",
            )
            .unwrap()
        });
        let found = SHAPE.captures(text)?;
        let words = |at: usize| -> Vec<String> {
            let part = found.get(at).map_or("", |m| m.as_str());
            part.split('.').map(String::from).collect()
        };
        Some(Version {
            numbers: words(1)
                .iter()
                .map(|n| n.trim_start_matches('0').to_owned())
                .collect(),
            before: words(2).into_iter().filter(|w| !w.is_empty()).collect(),
        })
    }
}

/// Two numbers written with no zero in front, however long.
fn by_number(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

fn before(a: &[String], b: &[String]) -> Ordering {
    let number = |w: &str| w.bytes().all(|c| c.is_ascii_digit());
    for (a, b) in a.iter().zip(b) {
        let order = match (number(a), number(b)) {
            (true, true) => by_number(a.trim_start_matches('0'), b.trim_start_matches('0')),
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => a.cmp(b),
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

/// How an update command ended, with a line of its own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ended {
    /// By itself, and well.
    Well(Option<String>),
    /// It asked something, which nobody can answer here.
    Asks(String),
    Fails(String),
}

/// Runs the update command of `agent` and says how it ended.
pub fn run(agent: &dyn Agent) -> Ended {
    let start = match super::started(agent) {
        Ok(start) => start,
        Err(why) => return Ended::Fails(why),
    };
    match of(agent.id()) {
        Some(updater) => run_in(&start, updater.args, &LIMITS),
        None => Ended::Fails(format!(
            "Align52 knows no update command of {}",
            agent.name()
        )),
    }
}

/// How often a running update is looked at.
const TICK: Duration = Duration::from_millis(50);
/// How long what it still prints is read once it has ended: a service it
/// started may hold its output open for as long as that runs.
const REST: Duration = Duration::from_millis(500);
/// Most of either output that is kept, its end.
const KEPT: usize = 64 << 10;

fn run_in(start: &Start, args: &[&str], limits: &Limits) -> Ended {
    let mut command = Command::new(&start.program);
    command
        .args(&start.head)
        .args(args)
        .env_clear()
        .envs(crate::terminal::environment_of_checks())
        .current_dir(crate::terminal::home())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::sys::alone(&mut command);
    let (mut child, tree) = match crate::sys::Tree::spawn(&mut command) {
        Ok(spawned) => spawned,
        Err(e) => return Ended::Fails(format!("It could not start: {e}")),
    };
    let (heard, words) = mpsc::channel();
    let outputs: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|o| Box::new(o) as _),
        child.stderr.take().map(|e| Box::new(e) as _),
    ];
    for (which, mut output) in outputs.into_iter().flatten().enumerate() {
        let heard = heard.clone();
        std::thread::spawn(move || {
            let mut part = [0; 8192];
            while let Ok(n @ 1..) = output.read(&mut part) {
                if heard.send((which, part[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(heard);
    let mut said = [Vec::new(), Vec::new()];
    let started = Instant::now();
    let (mut last, mut open, mut ended) = (started, true, None);
    let status = loop {
        match words.recv_timeout(TICK) {
            Ok((which, part)) => {
                last = Instant::now();
                let kept: &mut Vec<u8> = &mut said[which];
                kept.extend(part);
                let over = kept.len().saturating_sub(KEPT);
                kept.drain(..over);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                if open {
                    open = false;
                } else {
                    std::thread::sleep(TICK);
                }
            }
        }
        if ended.is_none() {
            match child.try_wait() {
                Ok(None) => {}
                Ok(Some(status)) => ended = Some((status, Instant::now())),
                Err(e) => {
                    end(&mut child, &tree);
                    return Ended::Fails(e.to_string());
                }
            }
        }
        if let Some((status, at)) = ended {
            if !open || at.elapsed() >= REST {
                break status;
            }
            continue;
        }
        if last.elapsed() >= limits.quiet {
            let asks = |s: &Vec<u8>| latest(&lines(s)).find(|l| waits(l)).cloned();
            if let Some(asks) = said.iter().find_map(asks) {
                end(&mut child, &tree);
                return Ended::Asks(shown(&asks));
            }
        }
        if started.elapsed() >= limits.whole {
            end(&mut child, &tree);
            let minutes = limits.whole.as_secs().div_ceil(60).max(1);
            let s = if minutes == 1 { "" } else { "s" };
            return Ended::Fails(format!("It did not finish within {minutes} minute{s}"));
        }
    };
    let [out, err] = said.map(|s| lines(&s));
    if let Some(asked) = err.iter().chain(&out).find(|l| asks(l))
        && !status.success()
    {
        return Ended::Asks(shown(asked));
    }
    if status.success() {
        // One that took no answer for a no ends well, too.
        let asked = latest(&out).chain(latest(&err)).find(|l| asks(l));
        return Ended::Well(asked.or(out.last()).or(err.last()).map(|l| shown(l)));
    }
    Ended::Fails(match reason(&err, &out) {
        Some(line) => shown(line),
        None => match status.code() {
            Some(code) => format!("It exited with status {code} and said nothing"),
            None => "It was stopped and said nothing".into(),
        },
    })
}

/// Ends the command and everything it started: elsewhere its process group,
/// which it leads ([`crate::sys::alone`]), on Windows its job.
fn end(child: &mut Child, tree: &crate::sys::Tree) {
    tree.kill();
    #[cfg(unix)]
    crate::sys::signal_group(child.id(), true);
    let _ = child.kill();
    let _ = child.wait();
}

/// What was printed, line by line as it is read: no colours, no empty lines,
/// and of a line drawn again and again each drawing.
fn lines(said: &[u8]) -> Vec<String> {
    let said = String::from_utf8_lossy(said);
    (said.split(['\n', '\r']))
        .map(|line| super::checks::plain(line).trim().to_owned())
        .filter(|line| !line.is_empty())
        .collect()
}

/// The last lines, the newest first: a prompt may draw its choices below
/// its question.
fn latest(lines: &[String]) -> impl Iterator<Item = &String> {
    lines.iter().rev().take(4)
}

/// A line as the window may show it: short, and with nothing in it that
/// looks like a secret.
fn shown(line: &str) -> String {
    fit(&crate::secrets::redact(line), 300)
}

/// Whether `line` asks for an answer, or says that a terminal is missing to
/// ask for one.
fn asks(line: &str) -> bool {
    const ASKS: &[&str] = &[
        "y/n",
        "yes/no",
        "password for",
        "password:",
        "passphrase for",
        "press enter",
        "press return",
        "press any key",
        "a terminal is required",
        "a password is required",
        "no tty present",
        "not a tty",
        "not a terminal",
        "requires a terminal",
        "requires an interactive",
        "raw mode is not supported",
    ];
    let line = line.to_lowercase();
    ASKS.iter().any(|a| line.contains(a))
}

/// [`asks`] of the last line of a command that has gone quiet: there a
/// question mark is enough.
fn waits(line: &str) -> bool {
    asks(line) || line.ends_with('?')
}

/// The line that says why the command failed: the first that speaks of a
/// failure, on its error output first, or else the last it printed.
fn reason<'a>(err: &'a [String], out: &'a [String]) -> Option<&'a String> {
    const FAILS: &[&str] = &[
        "error",
        "fail",
        "denied",
        "cannot",
        "can't",
        "could not",
        "couldn't",
        "unable",
        "not found",
        "no space",
        "timed out",
        "refused",
    ];
    let speaks = |line: &&String| {
        let line = line.to_lowercase();
        FAILS.iter().any(|f| line.contains(f)) && line.contains(' ')
    };
    (err.iter().find(speaks))
        .or_else(|| out.iter().find(speaks))
        .or(err.last())
        .or(out.last())
}

/// What is left to say of an update that ended as `ended`, of an agent that
/// named version `before` and is `after` now: nothing once it is another
/// version, whatever the command said.
pub fn settled(ended: Ended, before: Option<&str>, after: &AgentHealth) -> Option<UpdateRun> {
    let now = after.version.as_deref();
    let other = match (before, now) {
        (Some(before), Some(now)) => !same(before, now),
        (None, Some(_)) => matches!(ended, Ended::Well(_)),
        (_, None) => false,
    };
    if other {
        return None;
    }
    let (state, why) = match ended {
        Ended::Asks(why) => (UpdateState::Asks, Some(why)),
        Ended::Fails(why) => (UpdateState::Failed, Some(why)),
        Ended::Well(_) if now.is_none() => (
            UpdateState::Failed,
            Some(
                (after.command_fails.clone())
                    .unwrap_or_else(|| format!("{} no longer names a version", after.name)),
            ),
        ),
        Ended::Well(Some(line)) if asks(&line) => (UpdateState::Asks, Some(line)),
        Ended::Well(line) => (UpdateState::Unchanged, line),
    };
    Some(UpdateRun {
        state,
        from: now.or(before).map(Into::into),
        why,
    })
}

/// Whether two versions an agent named are one.
fn same(a: &str, b: &str) -> bool {
    a == b || compare(a, b) == Some(Ordering::Equal)
}

/// Whether the program of `agent` is being replaced under whatever starts
/// now: its update runs, and its sessions are not known to keep theirs.
pub(super) fn replaces(agent: &AgentHealth) -> bool {
    agent.update.as_ref().is_some_and(|way| {
        let runs = |run: &UpdateRun| run.state == UpdateState::Running;
        !way.keeps_sessions && way.run.as_ref().is_some_and(runs)
    })
}

/// What a new look `found` keeps of the update its agent's last row speaks
/// of: all while it runs; after that until the agent is another version.
pub(super) fn kept(last: Option<&AgentHealth>, found: &AgentHealth) -> Option<AgentUpdate> {
    let mut way = found.update.clone()?;
    let holds = |run: &UpdateRun| match (&run.from, &found.version) {
        _ if run.state == UpdateState::Running => true,
        (Some(from), Some(now)) => same(from, now),
        // It names none now: nothing says that it is another one.
        (_, None) => true,
        (None, Some(_)) => false,
    };
    if way.run.is_none() {
        way.run = (last.and_then(|last| last.update.as_ref()?.run.clone())).filter(holds);
    }
    Some(way)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every agent the app knows has an update command or is named as having
    /// none, and never both; every command is for an agent it knows, whose
    /// shim hands the word on to the program.
    #[test]
    fn every_agent_has_an_update_command_or_is_named_as_having_none() {
        for agent in crate::agents::all() {
            let id = agent.id();
            assert_ne!(of(id).is_some(), NONE.contains(&id), "{id} needs one entry");
        }
        for updater in UPDATERS {
            let agent = crate::agents::find(updater.agent).expect(updater.agent);
            assert_eq!(agent.program(), updater.agent);
            let entries = UPDATERS.iter().filter(|u| u.agent == updater.agent);
            assert_eq!(entries.count(), 1);
            // Its rules also where the agent does not run yet and has no shim.
            let rules = crate::agents::rules::of(updater.agent).unwrap();
            assert!(rules.passthrough.contains(&updater.args[0]), "{updater:?}");
        }
    }

    fn started(program: &Path, head: &[&str], theirs: bool) -> Start {
        Start {
            program: program.into(),
            head: head.iter().map(|w| (*w).into()).collect(),
            theirs,
        }
    }

    #[test]
    fn the_commands_are_the_makers_own() {
        let command = |id: &str| {
            let start = started(&Path::new("/opt/tools").join(id), &[], false);
            way_of(id, id, &start).map(|way| way.command)
        };
        assert_eq!(command("claude").as_deref(), Some("claude update"));
        assert_eq!(command("codex").as_deref(), Some("codex update"));
        assert_eq!(command("agy").as_deref(), Some("agy update"));
        assert_eq!(command("opencode").as_deref(), Some("opencode upgrade"));
        assert_eq!(command("pi"), None);
        assert_eq!(command("nobody"), None);
    }

    #[test]
    fn an_agent_started_by_a_command_of_the_persons_own_is_not_updated() {
        let way = |program: &str, head: &[&str]| {
            way_of("claude", "claude", &started(Path::new(program), head, true)).is_some()
        };
        // The program itself, named by its path.
        assert!(way("/opt/tools/claude", &[]));
        // A wrapper would take the word as it likes, and a session could
        // start with it as its task.
        assert!(!way("/opt/tools/work-claude", &[]));
        assert!(!way("/usr/bin/env", &["claude"]));
        assert!(!way("/opt/tools/claude", &["-p"]));
    }

    #[cfg(unix)]
    #[test]
    fn only_an_install_of_a_file_per_version_keeps_running_sessions() {
        let home = align52_test_folder::root();
        let versions = home.join("share/claude/versions");
        std::fs::create_dir_all(&versions).unwrap();
        std::fs::write(versions.join("2.1.80"), "").unwrap();
        let link = home.join("claude");
        std::os::unix::fs::symlink(versions.join("2.1.80"), &link).unwrap();
        assert!(keeps_sessions("claude", &link));
        // Codex says its update may interrupt work, however it is installed.
        assert!(!keeps_sessions("codex", &link));
        // One file that is replaced says nothing of who runs it.
        let one = home.join("one-claude");
        std::fs::write(&one, "").unwrap();
        assert!(!keeps_sessions("claude", &one));
        assert!(!keeps_sessions("claude", &home.join("missing")));
    }

    #[test]
    fn versions_compare_by_their_numbers_and_an_unreadable_one_says_nothing() {
        let table = include_str!("../../tests/fixtures/agents/versions.json");
        let table: serde_json::Value = serde_json::from_str(table).unwrap();
        let cases = table["cases"].as_array().unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let (a, b) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
            let want = case[2].as_i64().map(|n| n.cmp(&0));
            assert_eq!(compare(a, b), want, "{a:?} and {b:?}");
            assert_eq!(
                compare(b, a),
                want.map(Ordering::reverse),
                "{b:?} and {a:?}"
            );
        }
    }

    #[cfg(unix)]
    fn stub(folder: &Path, name: &str, script: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let file = folder.join(name);
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        file
    }

    /// Long enough that no machine is too slow for a stub that ends by
    /// itself; the paths that wait for a limit give their own.
    #[cfg(unix)]
    const AMPLE: Limits = Limits {
        whole: Duration::from_secs(120),
        quiet: Duration::from_secs(120),
    };

    #[cfg(unix)]
    fn ends(script: &str, limits: &Limits) -> Ended {
        let folder = align52_test_folder::root();
        let program = stub(&folder, "stub-agent", script);
        run_in(&started(&program, &[], false), &["update"], limits)
    }

    #[cfg(unix)]
    #[test]
    fn an_update_that_ends_says_its_last_line_or_why_it_failed() {
        let well = "echo Checking for updates; printf '\\033[32mUpdated to 2.1.201\\033[0m\\n'";
        assert_eq!(
            ends(well, &AMPLE),
            Ended::Well(Some("Updated to 2.1.201".into()))
        );
        assert_eq!(ends("exit 0", &AMPLE), Ended::Well(None));
        // It gets the one word, an empty input and no terminal.
        assert_eq!(
            ends("cat; [ -t 0 ] || [ -t 1 ] || echo \"asked to $*\"", &AMPLE),
            Ended::Well(Some("asked to update".into()))
        );
        let npm = "echo 'npm error code EACCES' >&2; \
            echo 'npm error A complete log of this run is in a file' >&2; exit 243";
        assert_eq!(
            ends(npm, &AMPLE),
            Ended::Fails("npm error code EACCES".into())
        );
        let plain = "echo Checking; echo 'Could not reach the maker'; echo Bye; exit 1";
        assert_eq!(
            ends(plain, &AMPLE),
            Ended::Fails("Could not reach the maker".into())
        );
        assert_eq!(
            ends("exit 7", &AMPLE),
            Ended::Fails("It exited with status 7 and said nothing".into())
        );
        let missing = started(Path::new("/nowhere/stub-agent"), &[], false);
        assert!(matches!(
            run_in(&missing, &["update"], &AMPLE),
            Ended::Fails(why) if why.starts_with("It could not start")
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_secret_an_update_prints_is_not_shown() {
        let script =
            "echo 'error: the token sk-made-up-0123456789abcdefghijklmnop was refused' >&2; exit 1";
        let Ended::Fails(why) = ends(script, &AMPLE) else {
            panic!("it fails");
        };
        assert!(
            why.contains("was refused") && !why.contains("0123456789"),
            "{why}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_question_ends_the_update_and_is_told() {
        let quick = Limits {
            quiet: Duration::from_millis(200),
            ..AMPLE
        };
        // One that waits: ended, with everything it started.
        let folder = align52_test_folder::root();
        let waits = format!(
            "printf 'Replace the program? '; sleep 600 & echo $! >{0}/child; echo $$ >{0}/self; wait",
            folder.display()
        );
        let program = stub(&folder, "waits", &waits);
        assert_eq!(
            run_in(&started(&program, &[], false), &["update"], &quick),
            Ended::Asks("Replace the program?".into())
        );
        for name in ["self", "child"] {
            let pid = std::fs::read_to_string(folder.join(name)).unwrap();
            let pid: i32 = pid.trim().parse().unwrap();
            // The child is reaped by the system a moment after it is ended.
            while crate::sys::running(pid) {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        // One that ends by itself, as it finds no input or no terminal.
        assert_eq!(
            ends("printf 'Go on? [y/N] '; read answer || exit 1", &AMPLE),
            Ended::Asks("Go on? [y/N]".into())
        );
        let sudo = "echo 'sudo: a terminal is required to read the password' >&2; exit 1";
        assert_eq!(
            ends(sudo, &AMPLE),
            Ended::Asks("sudo: a terminal is required to read the password".into())
        );
        // Its choices may stand below the question.
        let choices = "printf 'Install anyway?\n  Yes\n  No\n'; sleep 600";
        assert_eq!(ends(choices, &quick), Ended::Asks("Install anyway?".into()));
        // No answer taken for a no: well ended, and told as a question.
        let no = ends(
            "printf 'Go on? [y/N] '; read answer; echo; echo Bye",
            &AMPLE,
        );
        assert_eq!(no, Ended::Well(Some("Go on? [y/N]".into())));
        let left = settled(no, Some("2.1.80"), &row(Some("2.1.80"), None)).unwrap();
        assert_eq!(left.state, UpdateState::Asks);
        // Quiet alone is no question: a download may say nothing for long.
        assert_eq!(
            ends("echo 'Downloading 212 MB'; sleep 1; echo Done", &quick),
            Ended::Well(Some("Done".into()))
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_update_that_hangs_is_ended_and_says_so() {
        let short = Limits {
            whole: Duration::from_millis(300),
            quiet: Duration::from_secs(120),
        };
        assert_eq!(
            ends("echo Downloading; sleep 600", &short),
            Ended::Fails("It did not finish within 1 minute".into())
        );
    }

    /// A service the command leaves running holds its output open: the
    /// update has ended all the same.
    #[cfg(unix)]
    #[test]
    fn what_an_update_leaves_running_does_not_hold_it() {
        let folder = align52_test_folder::root();
        let script = format!(
            "sleep 600 & echo $! >{}/child; echo Updated",
            folder.display()
        );
        let program = stub(&folder, "leaves", &script);
        assert_eq!(
            run_in(&started(&program, &[], false), &["update"], &AMPLE),
            Ended::Well(Some("Updated".into()))
        );
        let pid = std::fs::read_to_string(folder.join("child")).unwrap();
        let pid: u32 = pid.trim().parse().unwrap();
        crate::sys::signal_process(pid, true);
    }

    fn row(version: Option<&str>, run: Option<UpdateRun>) -> AgentHealth {
        let claude = crate::agents::find("claude").unwrap();
        AgentHealth {
            installed: true,
            supported: true,
            command_fails: None,
            version: version.map(Into::into),
            update: Some(AgentUpdate {
                command: "claude update".into(),
                keeps_sessions: false,
                run,
            }),
            ..crate::agents::checks::found(claude)
        }
    }

    #[test]
    fn an_update_is_over_once_the_agent_is_another_version() {
        let said = |ended, before: Option<&str>, now: Option<&str>| {
            settled(ended, before, &row(now, None)).map(|run| (run.state, run.why))
        };
        let well = |line: &str| Ended::Well(Some(line.into()));
        let line = |text: &str| Some(text.to_owned());
        assert_eq!(said(well("Done"), Some("2.1.80"), Some("2.1.201")), None);
        // Whatever it said besides.
        let fails = || Ended::Fails("the service did not restart".into());
        assert_eq!(said(fails(), Some("2.1.80"), Some("2.1.201")), None);
        assert_eq!(said(well("Done"), None, Some("2.1.201")), None);
        // Never a silent return.
        assert_eq!(
            said(
                well("Up to date"),
                Some("2.1.80"),
                Some("2.1.80 (Claude Code)")
            ),
            Some((UpdateState::Unchanged, line("Up to date")))
        );
        assert_eq!(
            said(fails(), Some("2.1.80"), Some("2.1.80")),
            Some((UpdateState::Failed, line("the service did not restart")))
        );
        assert_eq!(
            said(Ended::Asks("Go on?".into()), Some("2.1.80"), Some("2.1.80")),
            Some((UpdateState::Asks, line("Go on?")))
        );
        assert_eq!(
            said(well("Done"), Some("2.1.80"), None),
            Some((
                UpdateState::Failed,
                line("Claude Code no longer names a version")
            ))
        );
    }

    #[test]
    fn a_new_look_keeps_what_became_of_an_update_until_the_version_changes() {
        let run = |state| UpdateRun {
            state,
            from: Some("2.1.80".into()),
            why: None,
        };
        let state = |last: UpdateState, now: &str| {
            let last = row(Some("2.1.80"), Some(run(last)));
            let kept = kept(Some(&last), &row(Some(now), None)).expect("a way to update it");
            kept.run.map(|run| run.state)
        };
        assert_eq!(
            state(UpdateState::Failed, "2.1.80"),
            Some(UpdateState::Failed)
        );
        assert_eq!(state(UpdateState::Failed, "2.1.201"), None);
        assert_eq!(state(UpdateState::Asks, "2.1.201"), None);
        // One that runs is over only when it says so.
        assert_eq!(
            state(UpdateState::Running, "2.1.201"),
            Some(UpdateState::Running)
        );
        // One that names no version after its update stays failed.
        let last = row(Some("2.1.80"), Some(run(UpdateState::Failed)));
        assert!(kept(Some(&last), &row(None, None)).unwrap().run.is_some());
        // An agent that is gone, or is started another way now, has none.
        let gone = AgentHealth {
            update: None,
            ..row(None, None)
        };
        let last = row(Some("2.1.80"), Some(run(UpdateState::Failed)));
        assert_eq!(kept(Some(&last), &gone), None);
    }

    #[test]
    fn nothing_starts_an_agent_whose_program_is_being_replaced() {
        let claude = crate::agents::find("claude").unwrap();
        let running = UpdateRun {
            state: UpdateState::Running,
            from: None,
            why: None,
        };
        let mut row = row(Some("2.1.80"), Some(running));
        let usable = |row: &AgentHealth| crate::agents::usable(claude, Some(row));
        assert_eq!(usable(&row).unwrap_err(), "Claude Code is being updated");
        row.update.as_mut().unwrap().keeps_sessions = true;
        assert_eq!(usable(&row), Ok(()));
        let way = row.update.as_mut().unwrap();
        way.keeps_sessions = false;
        way.run.as_mut().unwrap().state = UpdateState::Failed;
        assert_eq!(usable(&row), Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_replaced_on_disk_is_seen() {
        let folder = align52_test_folder::root();
        let program = stub(&folder, "stub-agent", "echo 2.1.80");
        let first = print_of(&program).unwrap();
        assert_eq!(print_of(&program).unwrap(), first);
        // The same size, put in its place as an installer does.
        let next = stub(&folder, "next", "echo 2.1.99");
        std::fs::rename(next, &program).unwrap();
        assert_ne!(print_of(&program).unwrap(), first);
        assert_eq!(print_of(&folder.join("missing")), None);
    }
}
