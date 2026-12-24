//! The shim (design §4): this program named after an agent, in the shim
//! folder a Align52 shell puts first on its PATH. When a person types the
//! agent's name it finds the real agent and either steps aside, running it
//! untouched, or adopts it: the core makes it a session of the shell's
//! terminal, and the shim runs it as its child with its hooks attached,
//! waits, restores the terminal and reports the exit, since the core is the
//! parent of the shell only. Until the agent exits it answers `shim.hold`.
//!
//! The rules of when to step aside and which approval policy to add are
//! those of `scripts/align52_shell.py`, carried over as they were; they
//! live with the agents (`agents::rules`).

use std::ffi::{OsStr, OsString};
use std::io::{self, IsTerminal, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, mpsc};
use std::time::Instant;

use align52_proto::call::{self, Call, Code, Error};
use align52_proto::{Adopt, Control, Event, Frame, Outcome, Reply, SessionEvent, Uuid};

use super::{Bound, FAILED, Fail, SOCKET, TOKEN, WAIT};
pub use crate::agents::rules::{Rules, named};
use crate::agents::{self, Agent};
use crate::client::Client;
use crate::sys;

/// The shim folder of a data folder: `<data>/shims`.
pub const SHIMS: &str = "shims";

/// Makes `<data>/shims` hold this program under each agent's name and as
/// `align52`, which hooks run; a link where the system
/// allows one. The core's shells put the folder first on their PATH.
///
/// On macOS the link is symbolic. A hard link gives the program a second
/// name, and the system's check of each program it starts may then look
/// for it under one name in the other's folder, a file that does not
/// exist, and kill the program it could not read: a shim, or a core or
/// hook started under the program's own name. A symbolic link leaves the
/// program one name.
pub fn install(data: &Path, exe: &Path) -> io::Result<PathBuf> {
    let root = align52_proto::install::executable_root(data);
    let folder = if root == data {
        data.join(SHIMS)
    } else {
        // A running session retains its build even after a new host has installed its sidecar.
        exe.parent()
            .ok_or_else(|| io::Error::other("missing executable directory"))?
            .join(SHIMS)
    };
    #[cfg(target_os = "macos")]
    if root != data {
        retire_shims(data)?;
    }
    // A core a hook started runs from the folder, which is filled already.
    if exe.parent() == Some(folder.as_path()) {
        return Ok(folder);
    }
    std::fs::create_dir_all(&folder)?;
    for name in agents::rules::shimmed().chain(["align52"]) {
        let shim = folder
            .join(name)
            .with_extension(std::env::consts::EXE_EXTENSION);
        match std::fs::remove_file(&shim) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        if link(exe, &shim).is_err() {
            std::fs::copy(exe, &shim)?;
        }
    }
    Ok(folder)
}

#[cfg(target_os = "macos")]
fn retire_shims(data: &Path) -> io::Result<()> {
    let old = data.join(SHIMS);
    if !old.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    let bin = data.join("bin");
    let mut builds = None;
    for name in agents::rules::shimmed().chain(["align52", "cursor-agent", "copilot"]) {
        let path = old.join(name);
        let ours = if let Ok(target) = path.read_link() {
            target.parent().and_then(Path::parent) == Some(bin.as_path())
                && target.file_name() == Some("align52".as_ref())
        } else if path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            let known = builds.get_or_insert_with(|| {
                std::fs::read_dir(&bin)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                    .filter_map(|entry| {
                        crate::plan::file_digest(&entry.path().join("align52")).ok()
                    })
                    .collect::<Vec<_>>()
            });
            crate::plan::file_digest(&path).is_ok_and(|hash| known.contains(&hash))
        } else {
            false
        };
        if ours {
            std::fs::remove_file(path)?;
        }
    }
    let _ = std::fs::remove_dir(old);
    Ok(())
}

pub fn run(rules: &'static Rules, args: Vec<OsString>) -> ExitCode {
    #[cfg(feature = "fixtures")]
    if rules.agent == super::fixture::AGENT && std::env::var_os(super::fixture::REAL).is_some() {
        return super::fixture::run(args);
    }
    let real_bin = real(rules.agent);
    let words: Vec<String> = (args.iter())
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let observed = agents::find(rules.agent)
        .filter(|_| terminal() && std::env::var_os(TOKEN).is_some() && rules.interactive(&words));
    let Some(agent) = observed else {
        return pass_or_missing(rules.agent, real_bin.as_deref(), args);
    };
    let data = data_dir();
    if !data.is_absolute() {
        return pass_or_missing(rules.agent, real_bin.as_deref(), args);
    }
    // Decision B: detect typed option conflict or Windows launcher constraint
    // before adoption so `SessionAdopt` carries one flag and needs no second RPC.
    let typed_via_hook = crate::agents::instructions::shim_typed_needs_hook(
        agent.id(),
        real_bin.as_deref(),
        cfg!(windows),
        &args,
    );
    // A core that does not answer never keeps the person from their agent.
    let adopted = observe_start(agent, typed_via_hook);
    match adopted {
        Ok((session, link)) => {
            let configured = match crate::store::Store::adopted_command(&data, session, agent.id())
            {
                Ok(Some(command)) => match agents::judge(agent, &command.command) {
                    Ok(words) => words,
                    Err(why) => {
                        eprintln!("align52: {why}");
                        return ExitCode::FAILURE;
                    }
                },
                Ok(None) => Vec::new(),
                Err(_) => {
                    eprintln!("align52: The agent’s saved start command could not be read.");
                    return ExitCode::FAILURE;
                }
            };
            let board = std::env::current_dir()
                .ok()
                .and_then(|cwd| crate::store::Store::adopted_board(&data, session, &cwd).ok())
                .flatten();
            observe(
                agent,
                rules,
                real_bin.as_deref(),
                &data,
                &configured,
                board,
                typed_via_hook,
                args,
                &words,
                link,
            )
        }
        // The terminal has an observed agent already: this one runs inside it.
        Err(None) => pass_or_missing(rules.agent, real_bin.as_deref(), args),
        Err(Some(Fail(_, why))) => {
            let _ = writeln!(
                io::stderr(),
                "align52: {} could not be observed: {why}",
                rules.agent
            );
            ExitCode::FAILURE
        }
    }
}

/// Standard input and output are a terminal a person types in.
#[cfg(target_os = "macos")]
fn link(exe: &Path, shim: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(exe, shim)
}

#[cfg(not(target_os = "macos"))]
fn link(exe: &Path, shim: &Path) -> io::Result<()> {
    std::fs::hard_link(exe, shim)
}

fn terminal() -> bool {
    #[cfg(feature = "fixtures")]
    if std::env::var_os(super::fixture::TTY).is_some() {
        return true;
    }
    io::stdin().is_terminal() && io::stdout().is_terminal()
}

/// The agent's own executable: the first on the PATH that is no shim. The
/// shim folder of the core this shell belongs to is skipped, and so is any
/// file that is this program.
fn real(name: &str) -> Option<PathBuf> {
    let me = std::env::current_exe().ok();
    let shims = std::env::var_os(SOCKET)
        .and_then(|socket| Some(Path::new(&socket).parent()?.join(SHIMS)))
        .and_then(|shims| std::fs::canonicalize(shims).ok());
    find(name, &std::env::var_os("PATH")?, |folder, file| {
        !(shims.is_some() && std::fs::canonicalize(folder).ok() == shims)
            && !me.as_deref().is_some_and(|me| same(me, file))
    })
}

/// The first runnable file named `name` in the folders of `path`, as a
/// shell finds a program, that `take` accepts given its folder.
pub fn find(name: &str, path: &OsStr, take: impl Fn(&Path, &Path) -> bool) -> Option<PathBuf> {
    for folder in std::env::split_paths(path) {
        if folder.as_os_str().is_empty() {
            continue;
        }
        for file in candidates(&folder, name) {
            if runnable(&file) && take(&folder, &file) {
                return Some(file);
            }
        }
    }
    None
}

#[cfg(unix)]
fn candidates(folder: &Path, name: &str) -> Vec<PathBuf> {
    vec![folder.join(name)]
}

/// Each extension of `PATHEXT`, as the command prompt tries them.
#[cfg(windows)]
fn candidates(folder: &Path, name: &str) -> Vec<PathBuf> {
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    (exts.split(';').filter(|e| !e.is_empty()))
        .map(|ext| folder.join(format!("{name}{}", ext.to_ascii_lowercase())))
        .collect()
}

#[cfg(unix)]
pub(crate) fn runnable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
pub(crate) fn runnable(file: &Path) -> bool {
    file.is_file()
}

/// Whether two paths name one file, through any link.
#[cfg(unix)]
fn same(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(a), Ok(b)) => (a.dev(), a.ino()) == (b.dev(), b.ino()),
        _ => false,
    }
}

/// A hard link is not told apart here; the shim folder is skipped by name.
#[cfg(windows)]
fn same(a: &Path, b: &Path) -> bool {
    std::fs::canonicalize(a).ok() == std::fs::canonicalize(b).ok()
}

/// Runs the real agent untouched, as if the shim were not there, clearing any
/// inherited Align52 board or legacy-hook variables so passthrough launches
/// never inherit stale session board state (review-3 R24).
fn pass(real: &Path, args: Vec<OsString>) -> ExitCode {
    let mut agent = Command::new(real);
    for var in crate::agents::instructions::BOARD_ENV_VARS {
        agent.env_remove(var);
    }
    agent.args(args);
    #[cfg(feature = "fixtures")]
    agent.env(super::fixture::REAL, "1");
    #[cfg(unix)]
    {
        let e = std::os::unix::process::CommandExt::exec(&mut agent);
        let _ = writeln!(
            io::stderr(),
            "align52: {} could not run: {e}",
            real.display()
        );
        ExitCode::from(126)
    }
    // No exec: the shim waits and passes the exit on.
    #[cfg(windows)]
    match agent.status() {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(e) => {
            let _ = writeln!(
                io::stderr(),
                "align52: {} could not run: {e}",
                real.display()
            );
            ExitCode::from(126)
        }
    }
}

/// The interactive command has a wall-clock budget. The fixture burst measures
/// admission itself, including time queued behind a cold core's startup lock.
fn observe_start(
    agent: &'static dyn Agent,
    board_via_hook: bool,
) -> Result<(align52_proto::SessionId, Client), Option<Fail>> {
    #[cfg(feature = "fixtures")]
    if agent.id() == super::fixture::AGENT
        && std::env::var_os("ALIGN52_FIXTURE_ADMISSION_TIME").is_some()
    {
        let start = Instant::now();
        let reply = adopt(agent, board_via_hook);
        eprintln!("admission_us={}", start.elapsed().as_micros());
        return reply;
    }
    let (adopted, waited) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = adopted.send(adopt(agent, board_via_hook));
    });
    waited.recv_timeout(WAIT).unwrap_or_else(|_| {
        let why = format!("the core did not answer within {} s", WAIT.as_secs());
        Err(Some(Fail(FAILED, why)))
    })
}

/// `session.adopt` on a connection that offers `shim.hold`. `Err(None)` when
/// the terminal already has a live session.
fn adopt(
    agent: &'static dyn Agent,
    board_via_hook: bool,
) -> Result<(align52_proto::SessionId, Client), Option<Fail>> {
    let hold = call::Name::ShimHold.as_str().to_owned();
    let mut link = super::session("shim", vec![hold])?;
    let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned());
    let adopt = Adopt {
        agent: agent.id().into(),
        cwd: cwd.unwrap_or_default(),
        project_command_on_path: Some(
            std::env::var_os("PATH")
                .is_some_and(|path| find("align52", &path, |_, _| true).is_some()),
        ),
        board_via_hook: board_via_hook.then_some(true),
    };
    match link.call::<call::SessionAdopt>(&adopt) {
        Ok(Ok(id)) => Ok((id, link)),
        Ok(Err(e)) if e.code == Code::Conflict => Err(None),
        Ok(Err(e)) => Err(Some(Fail(FAILED, e.message))),
        Err(e) => Err(Some(super::ended(e))),
    }
}

fn data_dir() -> PathBuf {
    std::env::var_os("ALIGN52_DATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os(SOCKET).and_then(|s| Path::new(&s).parent().map(Path::to_path_buf))
        })
        .unwrap_or_default()
}

fn pass_or_missing(name: &str, real: Option<&Path>, args: Vec<OsString>) -> ExitCode {
    match real {
        Some(real) => pass(real, args),
        None => {
            let _ = writeln!(
                io::stderr(),
                "align52: {name} is not installed on this shell's PATH"
            );
            ExitCode::from(127)
        }
    }
}

/// Resolves the executable and prefix arguments from a configured start command
/// (or falls back to `real` when no start command is configured).
fn resolve_start(
    program: &str,
    real_bin: Option<&Path>,
    configured: &[String],
) -> Option<(PathBuf, Vec<OsString>, bool)> {
    let (prefix, _) = agents::split_command(program, configured);
    let Some((first, rest)) = prefix.split_first() else {
        return real_bin.map(|p| (p.to_path_buf(), Vec::new(), false));
    };
    let exe = if agents::bare_name(first, program) {
        real_bin?.to_path_buf()
    } else if Path::new(first)
        .parent()
        .is_some_and(|p| !p.as_os_str().is_empty())
    {
        PathBuf::from(first)
    } else {
        real(first).unwrap_or_else(|| PathBuf::from(first))
    };
    let mut lead: Vec<OsString> = Vec::with_capacity(rest.len());
    for (idx, word) in rest.iter().enumerate() {
        if idx + 1 == rest.len()
            && agents::bare_name(word, program)
            && let Some(real_path) = real_bin
        {
            lead.push(real_path.as_os_str().to_owned());
        } else {
            lead.push(word.into());
        }
    }
    Some((exe, lead, true))
}

/// Runs the adopted agent as this process's child and returns its exit.
#[allow(clippy::too_many_arguments)]
fn observe(
    agent: &dyn Agent,
    rules: &Rules,
    real_bin: Option<&Path>,
    data: &Path,
    configured: &[String],
    board: Option<(align52_proto::BoardLevel, PathBuf)>,
    typed_via_hook: bool,
    args: Vec<OsString>,
    words: &[String],
    mut link: Client,
) -> ExitCode {
    let exe = super::program().unwrap_or_else(|_| "align52".into());
    let env = match agents::session_environment(configured) {
        Ok(env) => env,
        Err(why) => {
            eprintln!("align52: {why}");
            return ExitCode::FAILURE;
        }
    };
    let (_, configured) = agents::command_parts(configured);
    let Some((start_exe, lead, theirs)) = resolve_start(agent.program(), real_bin, configured)
    else {
        eprintln!(
            "align52: The start program for {} could not be found.",
            agent.name()
        );
        drop(link);
        return ExitCode::from(127);
    };
    let (_, config_args) = agents::split_command(agent.program(), configured);
    let kept_config = agents::rules::merge_configured(config_args, words);
    let mut combined_words = kept_config.clone();
    combined_words.extend(words.iter().cloned());

    let mut run = Command::new(&start_exe);
    // Clear inherited Align52 board variables before applying this run's
    // delivery so Off launches and cross-project shells never inherit stale
    // teaching or instruction values.
    for var in crate::agents::instructions::BOARD_ENV_VARS {
        run.env_remove(var);
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let home = agents::home(data, agent);
    // In a sandbox its throwaway home is made ready, as for a run Align52
    // starts itself; the person's own variables stand over the sandbox's.
    if let Some(sandbox) = agents::sandboxed::Home::here() {
        run.envs(sandbox.environment(agent.id()));
        sandbox.prepare(agent.id(), &cwd);
    }
    run.envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    run.env(crate::agents::instructions::RUN_PAGES_EXE_ENV, &exe);
    // Its files, where it reads its hooks from one, in its folder of the
    // data folder; one that cannot be written leaves it to run untouched.
    let files = agent.files(&exe);
    if let Err(why) = agents::checks::keep(&home, &files) {
        let _ = writeln!(
            io::stderr(),
            "align52: {} could not be observed: {why}",
            rules.agent
        );
        drop(link);
        return ExitCode::FAILURE;
    }
    // Assemble every non-board argument into `pre_board` + `user_tail` first so
    // the platform command-length check covers the complete final command.
    let lead_len = lead.len();
    let mut pre_board: Vec<OsString> = lead;
    // The server-side plan hook belongs to this run, including when adopted.
    if agent.id() == "opencode"
        && !combined_words
            .iter()
            .any(|s| s == "--standalone" || s == "--server" || s.starts_with("--server="))
    {
        pre_board.push("--standalone".into());
    }
    pre_board.extend(agent.attach(&exe, &home));
    run.envs(agent.environment(&exe, &home));
    // Verify the hooks with the agent the shim found before starting it.
    if let Some(mut probe) = agent.probe(&exe, &cwd, Some(data)) {
        if theirs {
            let mut prefix_words = vec![start_exe.to_string_lossy().into_owned()];
            prefix_words.extend(
                pre_board
                    .iter()
                    .take(lead_len)
                    .map(|a| a.to_string_lossy().into_owned()),
            );
            prefix_words.extend(kept_config.iter().cloned());
            probe.argv.splice(..1, prefix_words);
        } else {
            probe.argv[0] = start_exe.to_string_lossy().into_owned();
        }
        match agents::checks::probe(probe, &cwd, theirs) {
            Ok(more) => {
                pre_board.extend(more.into_iter().map(OsString::from));
            }
            Err(why) => {
                let _ = writeln!(
                    io::stderr(),
                    "align52: {} could not be observed: {why}",
                    rules.agent
                );
                drop(link);
                return ExitCode::FAILURE;
            }
        }
    }
    let approval_flags = rules.approval(&combined_words);
    let kit_ready = !link.welcome.kit_unavailable;
    let mut board_args = Vec::new();
    let mut board_env = Vec::new();
    let mut decision = crate::agents::instructions::ShimDecision::default();
    if let Some((level, _)) = &board {
        let delivery = crate::plan_runs::delivery_for_kit(agent.id(), *level, data, kit_ready);
        if agent.id() == "agy" {
            // Decision G: Antigravity has no per-run session hook and bare shim
            // starts inject no prompt, so skip scanning the saved command here.
            if delivery.teach {
                board_env.push(("ALIGN52_BOARD_TEACH", "1".into()));
            }
        } else {
            let mut base_argv = Vec::with_capacity(
                1 + pre_board.len() + approval_flags.len() + kept_config.len() + args.len(),
            );
            base_argv.push(start_exe.as_os_str().to_owned());
            base_argv.extend(pre_board.iter().cloned());
            base_argv.extend(approval_flags.iter().map(OsString::from));
            base_argv.extend(kept_config.iter().map(OsString::from));
            base_argv.extend(args.iter().cloned());
            decision = crate::agents::instructions::apply_shim_delivery(
                agent.id(),
                &start_exe,
                cfg!(windows),
                &delivery,
                &base_argv,
                configured,
                &args,
                &env,
                typed_via_hook,
                &mut board_args,
                &mut board_env,
            );
        }
    }
    let full_perms = if board.is_some() && agent.id() != "agy" {
        align52_proto::FullPermissions {
            board_via_hook: Some(decision.via_hook),
            plugin_loaded: decision.via_hook.then_some(decision.plugin_loaded),
        }
    } else {
        align52_proto::FullPermissions::default()
    };
    if matches!(
        link.call::<call::SessionFullPermissions>(&full_perms),
        Ok(Ok(true))
    ) {
        pre_board.extend(approval_flags.iter().map(OsString::from));
    }
    run.args(pre_board)
        .args(board_args)
        .args(&kept_config)
        .args(args)
        .envs(board_env);
    #[cfg(feature = "fixtures")]
    run.env(super::fixture::REAL, "1");
    let modes = sys::modes();
    let (mut child, tree) = match sys::Tree::attached(&mut run) {
        Ok(spawned) => spawned,
        // The adopted session ends with this connection.
        Err(e) => {
            let _ = writeln!(
                io::stderr(),
                "align52: {} could not run: {e}",
                start_exe.display()
            );
            return ExitCode::from(126);
        }
    };
    let hold = Arc::new(Hold::default());
    let tty = io::stdin().is_terminal();
    let agent = child.id();
    std::thread::spawn({
        let hold = hold.clone();
        move || answer(link, &hold, tty, agent, &tree)
    });
    let status = {
        let _interrupts = sys::ignore_interrupts();
        child.wait()
    };
    let typed = hold.ended();
    if let Some(modes) = &modes {
        // Leaves the modes a full-screen agent set, without clearing the screen.
        if io::stdout().is_terminal() {
            let _ = io::stdout().write_all(RELEASE);
        }
        // A follow-up the agent never read must not reach the shell.
        sys::restore(modes, typed);
    }
    let code = status.map_or(1, |status| code(&status));
    report(code);
    std::process::exit(code)
}

/// Mouse, focus, paste, keyboard and screen modes off, the cursor shown.
pub(crate) const RELEASE: &[u8] = b"\x1b[?9;1000;1002;1003;1004;1005;1006;1015;1016;2004;2026l\x1b[?1l\x1b>\x1b[<u\x1b[=0u\x1b[>4;0m\x1b[?47l\x1b[0m\x1b[?25h";

#[cfg(unix)]
fn code(status: &std::process::ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0))
}

#[cfg(windows)]
fn code(status: &std::process::ExitStatus) -> i32 {
    status.code().unwrap_or(1)
}

/// Tells the core the agent exited, on a connection of its own: the first is
/// read on another thread, which a Windows pipe does not allow beside a write.
/// If this fails the first connection's end, as the process exits, ends the
/// session all the same.
fn report(code: i32) {
    let _bound = Bound::new(code);
    let exited = SessionEvent {
        id: format!("exited {}", Uuid::now_v7()),
        turn: None,
        subagent: false,
        resume: None,
        event: Event::Exited {
            code: u32::try_from(code).ok(),
        },
    };
    let sent = super::session("shim", Vec::new()).and_then(|mut c| {
        match c.call::<call::SessionEvent>(&exited) {
            // Its session ended before, as when the person stopped it in Align52.
            Ok(Ok(()))
            | Ok(Err(Error {
                code: Code::Gone, ..
            })) => Ok(()),
            Ok(Err(e)) => Err(Fail(FAILED, format!("the core refused it: {}", e.message))),
            Err(e) => Err(super::ended(e)),
        }
    });
    if let Err(Fail(_, why)) = sent {
        let _ = writeln!(
            io::stderr(),
            "align52: the agent's exit was not reported: {why}"
        );
    }
}

/// Whether the core may type into the terminal, as `shim.hold` asks.
#[derive(Default)]
struct Hold {
    state: Mutex<State>,
    changed: Condvar,
}

#[derive(Default)]
struct State {
    /// The agent has exited.
    ended: bool,
    /// The core is typing a follow-up.
    held: usize,
    /// A follow-up was typed during the agent's run.
    typed: bool,
    /// The connection ended: nothing will be typed any more.
    gone: bool,
}

impl Hold {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set(&self, hold: bool, tty: bool) -> Result<(), Error> {
        let mut s = self.state();
        if !hold {
            s.held = s.held.saturating_sub(1);
            self.changed.notify_all();
        } else if s.ended || tty && !sys::foreground() {
            return Err(Error::new(
                Code::Gone,
                "the agent does not run in the foreground",
            ));
        } else {
            s.held += 1;
            s.typed = true;
        }
        Ok(())
    }

    fn gone(&self) {
        let mut s = self.state();
        (s.gone, s.held) = (true, 0);
        self.changed.notify_all();
    }

    /// The agent exited: refuses any hold from now on and waits, within
    /// [`WAIT`], for one under way to end. Whether anything was typed.
    fn ended(&self) -> bool {
        let deadline = Instant::now() + WAIT;
        let mut s = self.state();
        s.ended = true;
        if s.held > 0 && !s.gone {
            drain();
        }
        while s.held > 0 && !s.gone {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            s = (self.changed.wait_timeout(s, left))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        s.typed
    }
}

/// Reads the terminal into nothing from now on. The agent has gone while
/// the core types a follow-up it will never read: what the core is still
/// writing goes nowhere, so the core can finish and let go, and none of it
/// is left for the shell once this returns to it. The thread ends with the
/// process.
fn drain() {
    if !io::stdin().is_terminal() {
        return;
    }
    let reads = || {
        let mut buf = [0; 4096];
        let mut input = io::stdin().lock();
        while input.read(&mut buf).is_ok_and(|n| n > 0) {}
    };
    let _ = std::thread::Builder::new()
        .name("drain".into())
        .spawn(reads);
}

/// Ends the agent, as the core asks once its run was stopped: hang-up, and
/// the kill after 2 s if it has not exited by then; on Windows the agent's
/// process tree at once. Only the agent: this shim and the shell it runs
/// in go on, and once the agent has gone the shim reports its exit.
fn end(hold: &Arc<Hold>, agent: u32, tree: &sys::Tree) {
    #[cfg(unix)]
    {
        sys::signal_process(agent, false);
        let hold = hold.clone();
        let _ = std::thread::Builder::new()
            .name("kill".into())
            .spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if !hold.state().ended {
                    sys::signal_process(agent, true);
                }
            });
    }
    #[cfg(windows)]
    let _ = (hold, agent);
    tree.kill();
}

/// Answers the core's calls on the adopting connection until it ends.
fn answer(mut link: Client, hold: &Arc<Hold>, tty: bool, agent: u32, tree: &sys::Tree) {
    loop {
        let request = match link.recv() {
            Ok(Frame::Control(Control::Call(request))) => request,
            Ok(_) => continue,
            Err(_) => return hold.gone(),
        };
        let reply = if request.name == call::ShimHold::NAME.as_str() {
            let held = call::ShimHold::args(request.args).and_then(|h| match h.stop {
                true => {
                    end(hold, agent, tree);
                    Ok(())
                }
                false => hold.set(h.hold, tty),
            });
            call::ShimHold::reply(request.id, held)
        } else {
            let why = format!("a shim answers no {}", request.name);
            let outcome = Outcome::Err(Error::new(Code::Unknown, why));
            Control::Reply(Reply {
                id: request.id,
                outcome,
            })
        };
        if link.send(&reply).is_err() {
            return hold.gone();
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod migration_tests {
    use super::*;
    #[test]
    fn retire_only_links_and_copies_of_known_builds() {
        let data = align52_test_folder::root();
        let build = data.join("bin/previous");
        let shims = data.join(SHIMS);
        std::fs::create_dir_all(&build).unwrap();
        std::fs::create_dir(&shims).unwrap();
        let exe = build.join("align52");
        std::fs::write(&exe, "previous build").unwrap();
        std::os::unix::fs::symlink(&exe, shims.join("align52")).unwrap();
        std::fs::copy(&exe, shims.join("agy")).unwrap();
        std::fs::write(shims.join("codex"), "someone else's launcher").unwrap();
        retire_shims(&data).unwrap();
        assert!(!shims.join("align52").exists());
        assert!(!shims.join("agy").exists());
        assert!(shims.join("codex").is_file() && exe.is_file());
    }
}
