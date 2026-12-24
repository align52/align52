//! Design §9, stopping and crash recovery. A terminal's parent stays outside
//! its session, so closing its control pipe works even after SIGKILL of the
//! core. The parent pins its child's PID until the whole session is gone.

pub(crate) mod proof;
use crate::sys;
use crate::terminal::process::Plan;
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitCode, Stdio};
use std::time::Duration;

pub struct Group {
    pub session: u32,
    // Closing this pipe asks the owner to clean up, including on core exit.
    _control: ChildStdin,
}

pub(crate) fn start(
    plan: Plan,
    tty: PathBuf,
) -> io::Result<(Group, Child, BufReader<ChildStdout>)> {
    let cwd = if plan.cwd.is_dir() {
        plan.cwd
    } else {
        // portable-pty started the shell in its home if its working folder disappeared.
        plan.env
            .iter()
            .find(|(key, _)| key == "HOME")
            .map(|(_, path)| PathBuf::from(path))
            .unwrap_or_else(|| PathBuf::from("/"))
    };
    let mut owner = Command::new(std::env::current_exe()?);
    owner
        .process_group(0)
        .arg("terminal-owner")
        .arg(tty)
        .arg(std::path::absolute(cwd)?)
        // Only the command works in the project's copy. Its parent may
        // still be waiting for the Stop deadline when the person discards it.
        .current_dir("/")
        .env_clear()
        .envs(plan.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // This inherited open file description bridges even a crash during spawn.
        .stderr(plan.lifetime.try_clone()?);
    let proof = proof::configure(&mut owner)?;
    // Only the intended terminal child receives its launch overrides. The owner
    // receives them on its private control pipe after the existing broker proof.
    let launch = serde_json::to_vec(&(plan.argv, plan.child_env))?;
    let size = u32::try_from(launch.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
    let mut child = owner.spawn()?;
    let mut control = child.stdin.take().unwrap();
    let write = (|| {
        if let Some(bytes) = proof {
            control.write_all(&bytes)?;
        }
        control.write_all(&size.to_le_bytes())?;
        control.write_all(&launch)
    })();
    if let Err(error) = write {
        drop(control);
        let _ = child.wait();
        return Err(error);
    }
    let mut reports = BufReader::new(child.stdout.take().unwrap());
    let mut first = String::new();
    let started = reports.read_line(&mut first).and_then(|_| {
        serde_json::from_str::<Result<u32, String>>(&first)
            .map_err(io::Error::other)?
            .map_err(io::Error::other)
    });
    match started {
        Ok(session) => Ok((
            Group {
                session,
                _control: control,
            },
            child,
            reports,
        )),
        Err(e) => {
            drop(control);
            let _ = child.wait();
            Err(e)
        }
    }
}

pub(crate) fn exit_code(reports: &mut impl BufRead) -> Option<u32> {
    let mut line = String::new();
    reports.read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok().flatten()
}

/// Private child role. The terminal program gets the regular slave for all
/// three streams. Only its parent inherits the recovery lock and control pipe.
pub fn run(mut args: impl Iterator<Item = OsString>) -> ExitCode {
    let (Some(tty), Some(cwd)) = (args.next(), args.next()) else {
        return ExitCode::FAILURE;
    };
    let broker = proof::Broker::prepare();
    let started = broker
        .as_ref()
        .map_err(|e| io::Error::other(e.to_string()))
        .and_then(|broker| {
            let mut input = io::stdin().lock();
            let mut size = [0; 4];
            input.read_exact(&mut size)?;
            let length = u32::from_le_bytes(size);
            let mut bytes = Vec::new();
            input.take(u64::from(length)).read_to_end(&mut bytes)?;
            if bytes.len() != length as usize {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            let (argv, overrides): (Vec<String>, Vec<(String, OsString)>) =
                serde_json::from_slice(&bytes)?;
            let mut child = spawn(
                Path::new(&tty),
                Path::new(&cwd),
                argv.into_iter().map(OsString::from),
                overrides,
            )?;
            if let Some(broker) = broker
                && let Err(e) = broker.listen(child.id())
            {
                sys::signal_group(child.id(), true);
                let _ = child.wait();
                return Err(e);
            }
            Ok(child)
        });
    let answer = started.as_ref().map(Child::id).map_err(ToString::to_string);
    let sent = writeln!(
        io::stdout().lock(),
        "{}",
        serde_json::to_string(&answer).unwrap()
    );
    let Ok(mut child) = started else {
        return ExitCode::FAILURE;
    };
    let session = child.id();
    if sent.is_ok() {
        // WNOWAIT leaves the session leader waitable. Its number cannot be
        // reassigned, even if it exits before a background job or a Stop timer.
        let watcher = std::thread::Builder::new()
            .name("terminal-status".into())
            .spawn(move || {
                let code = status(session);
                let _ = writeln!(
                    io::stdout().lock(),
                    "{}",
                    serde_json::to_string(&code).unwrap()
                );
            });
        if watcher.is_ok() {
            let _ = io::copy(&mut io::stdin().lock().take(1), &mut io::sink());
        }
    }
    sys::signal_group(session, true);
    loop {
        let groups = sys::live_session_groups(session);
        if groups.is_empty() {
            break;
        }
        for group in groups {
            sys::signal_group(group, true);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let _ = child.wait();
    ExitCode::SUCCESS
}

#[allow(unsafe_code)]
fn spawn(
    tty: &Path,
    cwd: &Path,
    mut args: impl Iterator<Item = OsString>,
    overrides: Vec<(String, OsString)>,
) -> io::Result<Child> {
    let slave = File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOCTTY)
        .open(tty)?;
    use std::os::unix::fs::PermissionsExt;
    slave.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    let mut command = match args.next() {
        Some(program) => Command::new(program),
        None => {
            let shell = portable_pty::CommandBuilder::new_default_prog().get_shell();
            let base = shell.rsplit('/').next().unwrap_or(&shell);
            let init = std::env::var_os("ALIGN52_SHELL_INIT");
            let mut cmd = Command::new(&shell);
            cmd.env_remove("ALIGN52_SHELL_INIT");
            match (base, init) {
                ("bash", Some(file)) => {
                    // Login bash ignores --rcfile; init.bash sources /etc/profile
                    // and the person's login profile when ALIGN52_BASH_LOGIN=1.
                    cmd.arg("--rcfile").arg(file).arg("-i");
                }
                ("fish", Some(file)) => {
                    if cfg!(target_os = "macos") {
                        cmd.arg0(format!("-{base}"));
                    }
                    if std::env::var_os("ALIGN52_LOGIN_READY").is_some() {
                        cmd.arg("--no-config");
                    }
                    cmd.env("ALIGN52_FISH_INIT", file);
                    cmd.arg("-C")
                        .arg("source \"$ALIGN52_FISH_INIT\"; set -e ALIGN52_FISH_INIT");
                }
                _ => {
                    if cfg!(target_os = "macos") {
                        cmd.arg0(format!("-{base}"));
                    }
                }
            }
            cmd
        }
    };
    for var in crate::agents::instructions::LEGACY_HOOK_ENV_VARS {
        command.env_remove(var);
    }
    command
        .envs(overrides)
        .args(args)
        .current_dir(cwd)
        .stdin(slave.try_clone()?)
        .stdout(slave.try_clone()?)
        .stderr(slave);
    // SAFETY: only async-signal-safe system calls between fork and exec.
    // As in portable-pty, the child leads a fresh session with this tty.
    unsafe {
        command.pre_exec(|| {
            for signal in [
                libc::SIGCHLD,
                libc::SIGHUP,
                libc::SIGINT,
                libc::SIGQUIT,
                libc::SIGTERM,
                libc::SIGALRM,
            ] {
                libc::signal(signal, libc::SIG_DFL);
            }
            let mut empty = std::mem::zeroed();
            libc::sigemptyset(&mut empty);
            libc::sigprocmask(libc::SIG_SETMASK, &empty, std::ptr::null_mut());
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let name = command.get_program().to_owned();
    command.spawn().map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("{} could not be started: {e}", name.to_string_lossy()),
        )
    })
}

#[allow(unsafe_code)]
fn status(pid: u32) -> Option<u32> {
    loop {
        // SAFETY: pid names our own unreaped child. waitid initializes info
        // before the CLD_EXITED status is read.
        unsafe {
            let mut info = std::mem::zeroed();
            if libc::waitid(
                libc::P_PID,
                pid as _,
                &mut info,
                libc::WEXITED | libc::WNOWAIT,
            ) == 0
            {
                return (info.si_code == libc::CLD_EXITED).then(|| info.si_status() as u32);
            }
        }
        if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return None;
        }
    }
}
