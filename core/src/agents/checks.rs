//! The checks that run an agent's own program, as its adapter describes
//! them (design §7): whether it is installed and signed in, and the probe a
//! run of some agents needs before it starts. Each blocks, so the core runs
//! them on threads of their own; each ends its program when its time is up.
//! The programs get the environment the core's terminals get, without the
//! core's own variables, and are found on the same PATH.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use align52_proto::AgentHealth;

use super::{Agent, Probe, fit};

/// Longest one detection command runs.
pub const LIMIT: Duration = Duration::from_secs(4);
/// Longest a probe runs (1.2 allowed Codex's app server 12 s).
pub const PROBE_LIMIT: Duration = Duration::from_secs(12);
/// Most bytes read from a check's output.
const MAX_OUTPUT: u64 = 4 << 20;

/// Why a headless question got no answer.
#[derive(Debug, PartialEq, Eq)]
pub enum Failed {
    /// Its tool no longer offers the model it is asked for.
    Gone,
    /// Its tool said the person's plan or key has reached its usage limit,
    /// and when it is back where it said; with its words.
    Limit(super::quota::Back, String),
    Why(String),
}

impl From<String> for Failed {
    fn from(why: String) -> Failed {
        Failed::Why(why)
    }
}

/// Whether `agent` is installed and signed in, as its own commands say.
/// A core runs them when the person looks at their agents, picks this one
/// or asks, and the first time it gives the agent a thought: never as it
/// starts, since some agents write to their own files each time they run
/// and one asks its service.
pub fn detect(agent: &dyn Agent) -> AgentHealth {
    let mut health = found(agent);
    // Started as the person starts it, their command then its arguments.
    let start = super::started(agent).ok().filter(|_| health.supported);
    let Some(start) = start else {
        return health;
    };
    // A command it has not got is not run: the program alone would start it.
    let checks = agent.detect();
    // With the sign-in its sessions run with: their folder, token and key.
    let sign_in = super::sign_in_words(agent.id());
    let asked = |args: &'static [&'static str]| match args.is_empty() {
        true => Err(String::new()),
        false => output_in(&start, args, LIMIT, &sign_in),
    };
    // A version only where it looks like one, with a number in it; through
    // the person's command, only where that ended well.
    let printed = asked(checks.version);
    let version = printed
        .as_ref()
        .ok()
        .filter(|(code, _)| *code == Some(0))
        .and_then(|(_, streams)| {
            streams
                .iter()
                .filter_map(|s| (checks.version_of)(s))
                .find(|v| v.contains(|c: char| c.is_ascii_digit()))
        });
    health.version = version.as_deref().map(|v| {
        if !crate::secrets::remote() {
            return fit(v, 200);
        }
        v.chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
            .take(200)
            .collect()
    });
    if !start.theirs && !checks.version.is_empty() && version.is_none() {
        health.command_fails = Some(version_failure(
            agent.name(),
            agent.program(),
            checks.version,
            &printed,
            &sign_in,
        ));
        health.supported = false;
        return health;
    }
    if crate::secrets::remote()
        && agent.id() == "codex"
        && let Some(version) = &health.version
    {
        let cwd = crate::terminal::home();
        if let Ok(exe) = crate::roles::program()
            && let Some(mut check) = agent.probe(&exe, &cwd, None)
        {
            check.argv.splice(..1, start.asks());
            if let Err(why) = probe(check, &cwd, start.theirs) {
                health.supported = false;
                health.command_fails = Some(if why.starts_with("Codex listed ") {
                    format!(
                        "Update Codex on this machine because version {version} is too old for Align52."
                    )
                } else {
                    format!("Codex {version} could not confirm the hooks Align52 needs.")
                });
                return health;
            }
        }
    }
    // Their command did not start the agent: it says so, and nothing of a
    // sign-in, which its program would have answered in the agent's place.
    if start.theirs && !checks.version.is_empty() && version.is_none() {
        let said = match &printed {
            Ok((_, streams)) => diagnostic(&streams[1], &sign_in),
            Err(why) => diagnostic(why, &sign_in),
        };
        let name = agent.name();
        health.command_fails = Some(match said {
            Some(reason) => format!("The command of {name} did not start {name}: {}", reason),
            None => format!("The start command for {name} produced no output."),
        });
        return health;
    }
    if let Ok((code, streams)) = asked(checks.account)
        && let Some((signed_in, identity)) = streams
            .iter()
            // Antigravity's login --status can report by exit code alone.
            .filter(|s| !s.trim().is_empty() || agent.id() == "agy")
            .map(|s| (checks.account_of)(code, s))
            .find(|(signed, _)| signed.is_some())
    {
        health.signed_in = signed_in;
        health.identity = identity.map(|i| fit(&i, 200));
    }
    health
}

/// A line a program printed without its terminal escapes and control
/// characters.
pub(super) fn plain(line: &str) -> std::borrow::Cow<'_, str> {
    static ESCAPES: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\].*?(?:\x07|\x1b\\|$))|[[:cntrl:]]")
            .unwrap()
    });
    ESCAPES.replace_all(line, "")
}

// Diagnostics can quote credentials. Strip terminal escapes before looking
// for secrets. The reader already bounds the stream. Keep the whole first
// meaningful line so Settings can show the end of the diagnostic.
fn diagnostic(stderr: &str, sign_in: &[(String, String)]) -> Option<String> {
    let first = stderr
        .lines()
        .map(|line| plain(line.trim()))
        .find(|line| !line.trim().is_empty())?;
    let mut plain = first.into_owned();
    for (_, value) in sign_in {
        if !value.is_empty() {
            plain = plain.replace(value, crate::secrets::LEFT_OUT);
        }
    }
    let safe = crate::secrets::redact(&plain);
    (!safe.trim().is_empty()).then(|| safe.trim().to_owned())
}

fn version_failure(
    name: &str,
    program: &str,
    args: &[&str],
    printed: &Result<(Option<i32>, [String; 2]), String>,
    sign_in: &[(String, String)],
) -> String {
    let outcome = match printed {
        Err(why) if why.contains("did not answer within") => {
            format!("did not answer within {} seconds", LIMIT.as_secs())
        }
        Err(why) => why.clone(),
        Ok((code, streams)) => {
            let mut outcome = match code {
                Some(0) => "returned no recognizable version".into(),
                Some(code) => format!("exited with status {code}"),
                None => "stopped without an exit status".into(),
            };
            if let Some(line) = diagnostic(&streams[1], sign_in) {
                outcome.push_str(&format!(" ({})", line.trim_end_matches('.')));
            }
            outcome
        }
    };
    format!(
        "For {name} on this computer, {program} {} {outcome}.",
        args.join(" ")
    )
}

/// What is known of `agent` with no command of its own run: its name, what
/// its runs can do, and whether its program is on the PATH, or the first
/// word of the person's command for it, where they start it their own
/// way ([`super::started`]). A core puts
/// this as it starts, with what its commands last said ([`Said`]), so a
/// page names its agents and shows their rings at once.
pub fn found(agent: &dyn Agent) -> AgentHealth {
    let caps = agent.caps();
    let mut health = AgentHealth {
        id: agent.id().into(),
        name: agent.name().into(),
        program: agent.program().into(),
        shell_observer: Some(
            !agent.own()
                && (super::rules::named(agent.program().as_ref()).is_some()
                    || super::rules::named(agent.id().as_ref()).is_some()),
        ),
        supported: agent.supported(),
        own: agent.own(),
        note: agent.note().map(Into::into),
        checks: !agent.detect().account.is_empty(),
        options: (agent.options().iter())
            .map(|o| align52_proto::AgentOption {
                id: o.id.into(),
                name: o.name.into(),
                allows: o.allows.into(),
            })
            .collect(),
        stale: false,
        // Stamped once the collection takes the row.
        rev: align52_proto::Rev::ZERO,
        checked: align52_proto::Time::ZERO,
        installed: false,
        command_fails: None,
        version: None,
        signed_in: None,
        identity: None,
        limited: None,
        events: caps.events,
        resume: caps.resume,
        choices: None,
        update: None,
    };
    let start = super::started(agent);
    health.installed = start.is_ok();
    health.update = (start.as_ref().ok()).and_then(|start| super::update::way(agent, start));
    // Their command, refused as it is stored, or one that cannot start.
    let theirs = !super::command(agent).is_empty();
    let fails = start.err().filter(|_| theirs);
    health.command_fails = crate::terminal::login::snapshot()
        .err()
        .map(|e| e.to_string())
        .or_else(|| super::command_refused(agent))
        .or(fails);
    health
}

/// What an agent's commands said when a core last ran them, kept in the
/// data folder so that the next core knows it without running them: whether
/// it is signed in, and when that was said, and until when its tool said
/// the person's plan or key is out of quota. Whom it is signed in as is not
/// kept here; the usage store keeps whose limits it last read, per folder.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Said {
    pub id: String,
    pub checked: align52_proto::Time,
    /// None where only the limit is kept.
    pub signed_in: Option<bool>,
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limited: Option<align52_proto::Time>,
}

impl Said {
    /// What `row` says that the next core should know: nothing while its
    /// commands never said whether it is signed in and its tool never
    /// spoke of a limit.
    pub fn of(row: &AgentHealth) -> Option<Said> {
        let signed_in = row.signed_in.filter(|_| row.installed);
        (signed_in.is_some() || row.limited.is_some()).then(|| Said {
            id: row.id.clone(),
            checked: row.checked,
            signed_in,
            version: row.version.clone(),
            limited: row.limited,
        })
    }

    /// `found` with what its agent's commands last said, marked as said
    /// then (`stale`); as it is for an agent that is not here any more.
    pub fn onto(&self, found: AgentHealth) -> AgentHealth {
        let found = AgentHealth {
            limited: self.limited,
            ..found
        };
        match found.installed && found.supported && self.signed_in.is_some() {
            true => AgentHealth {
                checked: self.checked,
                signed_in: self.signed_in,
                version: self.version.clone(),
                stale: true,
                ..found
            },
            false => found,
        }
    }
}

/// What is to be kept next: the newest rows, until a write has taken them.
pub type ToKeep = std::sync::Arc<std::sync::Mutex<Writes>>;

#[derive(Default)]
pub struct Writes {
    running: bool,
    latest: Option<Vec<Said>>,
}

impl Writes {
    /// Only the first submission starts a writer. While it writes, replace
    /// the pending snapshot without waiting for the disk.
    pub(crate) fn submit(&mut self, rows: Vec<Said>) -> bool {
        self.latest = Some(rows);
        !std::mem::replace(&mut self.running, true)
    }

    pub(crate) fn next(&mut self) -> Option<Vec<Said>> {
        let rows = self.latest.take();
        self.running = rows.is_some();
        rows
    }
}

#[test]
fn one_writer_takes_the_newest_snapshot_even_when_it_is_empty() {
    let mut pending = Writes::default();
    assert!(pending.submit(vec![]));
    assert_eq!(pending.next(), Some(vec![]));
    assert!(!pending.submit(vec![Said {
        id: "agent".into(),
        checked: align52_proto::Time::ZERO,
        signed_in: None,
        version: None,
        limited: None,
    }]));
    assert!(!pending.submit(vec![]));
    assert_eq!(pending.next(), Some(vec![]));
    assert_eq!(pending.next(), None);
    assert!(pending.submit(vec![]));
}

/// The file of [`Said`] in the data folder.
fn said_file(data: &Path) -> std::path::PathBuf {
    data.join("agents.json")
}

/// What the agents' commands last said, as a core before this one kept it;
/// nothing when none did or the file is not as this build writes it.
pub fn said(data: &Path) -> Vec<Said> {
    let kept = std::fs::read(said_file(data)).ok();
    kept.and_then(|text| serde_json::from_slice(&text).ok())
        .unwrap_or_default()
}

/// Keeps what the agents' commands said, whole or not at all.
pub fn keep_said(data: &Path, said: &[Said]) -> std::io::Result<()> {
    whole(&said_file(data), &serde_json::to_vec(said)?)
}

/// Writes `content` to `file` whole or not at all: to a file of its own
/// first, then put in place, so what reads it now finds the old or the new.
/// That file is this write's alone, named for the process and the write:
/// two runs of one agent launched at once write its files at once, on two
/// threads of one core, and with one name for both the second's rename
/// found the file gone, moved by the first's, and its run failed.
pub(crate) fn whole(file: &Path, content: &[u8]) -> std::io::Result<()> {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    let new = temporary(file, WRITES.fetch_add(1, Ordering::Relaxed));
    let written = std::fs::write(&new, content).and_then(|()| in_place(&new, file));
    if written.is_err() {
        let _ = std::fs::remove_file(&new);
    }
    written
}

/// Puts `new` in place of `file`. Windows refuses that for a moment while another write puts its
/// own file in the same place, as two runs launched at once do. That write is done within
/// milliseconds, so a refusal there is asked again for a tenth of a second before it counts.
fn in_place(new: &Path, file: &Path) -> std::io::Result<()> {
    let mut asked = 0;
    loop {
        match std::fs::rename(new, file) {
            Err(why)
                if cfg!(windows)
                    && why.kind() == std::io::ErrorKind::PermissionDenied
                    && asked < 50 =>
            {
                asked += 1;
                std::thread::sleep(std::time::Duration::from_millis(2));
            }
            done => return done,
        }
    }
}

/// Where write `n` of this process puts `file` before it is in place.
fn temporary(file: &Path, n: u64) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_owned();
    name.push(format!(".{}.{n}.new", std::process::id()));
    file.with_file_name(name)
}

/// [`detect`] for each of `agents`, all at once, each on a thread of its own.
pub fn detect_all(agents: &[&'static dyn Agent]) -> Vec<AgentHealth> {
    std::thread::scope(|scope| {
        let checks: Vec<_> = (agents.iter())
            .map(|agent| scope.spawn(|| detect(*agent)))
            .collect();
        let found = checks.into_iter().filter_map(|c| c.join().ok());
        found.collect()
    })
}

/// Writes an agent's files ([`Agent::files`]) below `home`, its folder in
/// the data folder: each whole or not at all, since a run may read it now,
/// and only when it is not there as it should be. A name that would leave
/// the folder is refused.
pub fn keep(home: &Path, files: &[(&'static str, String)]) -> Result<(), String> {
    use std::path::Component;
    for (name, content) in files {
        let inside = Path::new(name)
            .components()
            .all(|part| matches!(part, Component::Normal(_)));
        if name.is_empty() || !inside {
            return Err(format!(
                "The configuration file “{name}” is outside the agent’s folder."
            ));
        }
        let file = home.join(name);
        if std::fs::read_to_string(&file).ok().as_deref() == Some(content.as_str()) {
            continue;
        }
        let folder = file.parent().unwrap_or(home);
        std::fs::create_dir_all(folder)
            .and_then(|()| whole(&file, content.as_bytes()))
            .map_err(|e| format!("{} could not be written: {e}", file.display()))?;
    }
    Ok(())
}

/// Runs a probe in `cwd` and returns the arguments it adds to the run;
/// `theirs` as [`super::Start`] has it.
pub fn probe(probe: Probe, cwd: &Path, theirs: bool) -> Result<Vec<String>, String> {
    probe_in(probe, cwd, theirs, &[])
}

/// [`probe`] with `env` beside the checks' environment: the sign-in words
/// the agent's sessions run with ([`super::sign_in_words`]).
pub fn probe_in(
    mut probe: Probe,
    cwd: &Path,
    theirs: bool,
    env: &[(String, String)],
) -> Result<Vec<String>, String> {
    let Some((name, args)) = probe.argv.split_first() else {
        return Err("the check names no program".into());
    };
    // A shim names the agent it found itself.
    let program = match Path::new(name).is_absolute() {
        true => Some(Path::new(name).to_owned()),
        false => crate::terminal::find(name),
    };
    let program = program.ok_or_else(|| format!("Align52 could not find {name} on PATH."))?;
    let spawned = crate::sys::Tree::spawn(
        command(&program, args, theirs, env)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null()),
    );
    let (mut child, tree) = spawned.map_err(|e| format!("{name} could not run: {e}"))?;
    // Kept open until the end: a server may take its input's end as the
    // sign to stop before it answered.
    let mut input = child.stdin.take();
    if let Some(stdin) = &mut input {
        let _ = stdin.write_all(probe.input.as_bytes());
        let _ = stdin.flush();
    }
    let (lines, read) = mpsc::channel();
    let out = child.stdout.take();
    std::thread::spawn(move || {
        let Some(out) = out else { return };
        for line in BufReader::new(out.take(MAX_OUTPUT)).lines() {
            if lines.send(line).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + PROBE_LIMIT;
    let result = loop {
        match read.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Ok(line)) => {
                if let Some(done) = (probe.read)(&line) {
                    break done;
                }
            }
            Ok(Err(e)) => break Err(format!("{name} could not be read: {e}")),
            Err(RecvTimeoutError::Timeout) => {
                let secs = PROBE_LIMIT.as_secs();
                break Err(format!("{name} did not answer within {secs} s"));
            }
            Err(RecvTimeoutError::Disconnected) => {
                break Err(format!("{name} ended without an answer"));
            }
        }
    };
    drop(input);
    end(&mut child, &tree, theirs);
    result
}

/// `program` with `args` in the checks' environment. One that is the
/// person's command (`theirs`) leads a process group of its own on Mac and
/// Linux, which [`end`] ends whole: the agent its program started with it.
fn command(
    program: &Path,
    args: &[impl AsRef<std::ffi::OsStr>],
    theirs: bool,
    env: &[(String, String)],
) -> Command {
    let mut command = Command::new(program);
    command
        .args(args)
        .env_clear()
        .envs(crate::terminal::environment_of_checks())
        .envs(env.iter().map(|(k, v)| (k, v)));
    #[cfg(unix)]
    if theirs || crate::secrets::remote() {
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
    }
    #[cfg(windows)]
    let _ = theirs;
    command
}

/// Runs what starts the agent with `args`, and returns its exit code and
/// what it printed on either output, within `limit`.
pub(crate) fn output_with_limit(
    start: &super::Start,
    args: &[&str],
    limit: Duration,
) -> Result<(Option<i32>, [String; 2]), String> {
    output_in(start, args, limit, &[])
}

/// [`output_with_limit`] with `env` beside the checks' environment, as
/// [`probe_in`] has it.
pub(crate) fn output_in(
    start: &super::Start,
    args: &[&str],
    limit: Duration,
    env: &[(String, String)],
) -> Result<(Option<i32>, [String; 2]), String> {
    let args = start
        .head
        .iter()
        .map(String::as_str)
        .chain(args.iter().copied());
    let spawned = crate::sys::Tree::spawn(
        command(&start.program, &args.collect::<Vec<_>>(), start.theirs, env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    );
    let (mut child, tree) = spawned.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "was not found".to_owned(),
        std::io::ErrorKind::PermissionDenied => "was denied permission to run".to_owned(),
        _ => format!("could not start ({e})"),
    })?;
    let (done, ended) = mpsc::channel();
    for (index, out) in [
        child
            .stdout
            .take()
            .map(|o| Box::new(o) as Box<dyn Read + Send>),
        child
            .stderr
            .take()
            .map(|e| Box::new(e) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .enumerate()
    {
        let Some(out) = out else { continue };
        let done = done.clone();
        std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = out.take(MAX_OUTPUT).read_to_end(&mut text);
            let _ = done.send((index, String::from_utf8_lossy(&text).into_owned()));
        });
    }
    drop(done);
    let deadline = Instant::now() + limit;
    let mut streams = [String::new(), String::new()];
    for _ in 0..2 {
        match ended.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok((index, part)) => streams[index] = part,
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                end(&mut child, &tree, start.theirs);
                return Err(format!("it did not answer within {} s", limit.as_secs()));
            }
        }
    }
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                end(&mut child, &tree, start.theirs);
                return Err(format!("it did not answer within {} s", limit.as_secs()));
            }
            Err(error) => {
                end(&mut child, &tree, start.theirs);
                return Err(error.to_string());
            }
        }
    };
    Ok((code, streams))
}

/// Ends the program and, on Windows, what it started: a tool installed as
/// a batch file is the command prompt running the tool. Elsewhere so does a
/// program of the person's (`theirs`), by its process group.
fn end(child: &mut Child, tree: &crate::sys::Tree, theirs: bool) {
    tree.kill();
    #[cfg(unix)]
    if theirs || crate::secrets::remote() {
        crate::sys::signal_group(child.id(), true);
    }
    #[cfg(windows)]
    let _ = theirs;
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_errors_name_the_check_and_only_quote_clean_stderr() {
        let explain = |printed| {
            version_failure(
                "Antigravity",
                "agy",
                &["--version"],
                &printed,
                &[("LOGIN".into(), "private-value".into())],
            )
        };
        let output = [
            "stdout".into(),
            "\n\x1b[31mdenied\x1b[0m private-value token=hunter2\nsecond line".into(),
        ];
        let reason = explain(Ok((Some(2), output)));
        assert!(
            reason.starts_with(
                "For Antigravity on this computer, agy --version exited with status 2 (denied "
            ),
            "{reason}"
        );
        for hidden in ["stdout", "private-value", "hunter2", "second line", "\x1b"] {
            assert!(!reason.contains(hidden), "{reason}");
        }
        let long = format!("{}missing feature", "compiled with ".repeat(20));
        let stderr = format!("\x1b[0m\n\n{long}\nsecond line");
        assert_eq!(diagnostic(&stderr, &[]), Some(long));
        assert!(explain(Err("was not found".into())).ends_with("agy --version was not found."));
        assert!(
            explain(Err("it did not answer within 4 s".into()))
                .ends_with("did not answer within 4 seconds.")
        );
        assert!(explain(Ok((Some(0), Default::default()))).contains("no recognizable version"));
        assert!(explain(Ok((None, Default::default()))).contains("without an exit status"));
    }

    #[test]
    fn a_refused_config_and_a_missing_start_command_name_the_failed_target() {
        let folder =
            align52_test_folder::root().join(align52_proto::BoardId::mint().uuid().to_string());
        assert_eq!(
            keep(&folder, &[("../settings.json", String::new())]).unwrap_err(),
            "The configuration file “../settings.json” is outside the agent’s folder."
        );
        let program = format!("no-agent-{}", align52_proto::BoardId::mint().uuid());
        let check = Probe {
            argv: vec![program.clone()],
            input: String::new(),
            read: Box::new(|_| None),
        };
        assert_eq!(
            probe(check, &folder, false).unwrap_err(),
            format!("Align52 could not find {program} on PATH.")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_warning_on_stderr_keeps_the_account_json_on_stdout_readable() {
        let start = super::super::Start {
            program: "/bin/sh".into(),
            head: vec![],
            theirs: false,
        };
        let (code, [status, warning]) = output_with_limit(
            &start,
            &["-c", r#"printf warning >&2; printf '{"loggedIn":true}'"#],
            LIMIT,
        )
        .unwrap();
        assert_eq!(warning, "warning");
        let check = super::super::find("claude").unwrap().detect();
        assert_eq!((check.account_of)(code, &status), (Some(true), None));
    }

    /// Two writes of one file never share the file they write first.
    #[test]
    fn two_writes_of_one_file_have_files_of_their_own() {
        let file = Path::new("/agents/fixture/kept/note.txt");
        let (one, two) = (temporary(file, 1), temporary(file, 2));
        assert_ne!(one, two);
        assert_eq!(one.parent(), file.parent());
    }

    /// An agent's files, written by as many runs as start at once, from
    /// nothing each time: every write succeeds and leaves them whole.
    #[test]
    fn runs_launched_at_once_all_keep_their_agents_files() {
        let home = align52_test_folder::root().join(format!("tt-keep-{}", std::process::id()));
        let files = [("kept/note.txt", "kept for the fixture agent\n".to_owned())];
        let at_once = std::sync::Barrier::new(8);
        for _ in 0..50 {
            let _ = std::fs::remove_dir_all(&home);
            std::thread::scope(|scope| {
                let runs: Vec<_> = (0..8)
                    .map(|_| {
                        scope.spawn(|| {
                            at_once.wait();
                            keep(&home, &files)
                        })
                    })
                    .collect();
                for run in runs {
                    assert_eq!(run.join().unwrap(), Ok(()));
                }
            });
            let kept = std::fs::read_to_string(home.join("kept/note.txt")).unwrap();
            assert_eq!(kept, files[0].1);
            let left = std::fs::read_dir(home.join("kept")).unwrap().count();
            assert_eq!(left, 1, "a write left its own file behind");
        }
        let _ = std::fs::remove_dir_all(&home);
    }
}
