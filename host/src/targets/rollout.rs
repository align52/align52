use super::{askpass::Broker, discovery, mux::Mux};
use align52_proto::{
    mux::{Control, ErrorCode, Frame, Message},
    rollout::{self, Probe},
    target::{compose, Hop},
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{self, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
struct File {
    file: String,
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
struct Image {
    binary: File,
    gzip: File,
}
#[derive(Deserialize)]
struct Manifest {
    v: u8,
    build: String,
    targets: HashMap<String, Image>,
}
fn triple(arch: &str) -> String {
    format!("{arch}-unknown-linux-musl")
}
/// A WSL route may be given a home other than the account's: the proof kit runs the app against a
/// disposable folder inside a person's own distribution. WSL sets HOME from the account, and WSL
/// 3.0.5 ignores one sent through WSLENV, so the route has to name it. `None` leaves the account's home.
pub(super) fn wsl_home() -> Result<Option<String>, String> {
    private_home(std::env::var_os("ALIGN52_WSL_HOME"))
}
pub(super) fn private_home(value: Option<std::ffi::OsString>) -> Result<Option<String>, String> {
    let Some(value) = value else { return Ok(None) };
    value
        .into_string()
        .ok()
        .filter(|home| home.starts_with('/') && home.len() <= 4096 && !home.chars().any(char::is_control))
        .map(Some)
        .ok_or_else(|| "ALIGN52_WSL_HOME must be an absolute Linux path.".into())
}
/// What a WSL hop runs in place of the command. WSL 3.0.5 gives what it starts a controlling
/// terminal even when it speaks through pipes. A core's login shell is interactive and in a process
/// group of its own, so that terminal's job control stops it and no terminal can open. A new session
/// has no terminal, as over SSH. This shell waits for the command, so its input, output and exit
/// code pass through; where `setsid` is missing the command runs as it did.
const SESSION: &str = r#"command -v setsid >/dev/null 2>&1 || exec "$@"; setsid "$@"; exit $?"#;
/// The laptop's argv for a route. A WSL hop starts the rest in a session of its own, and a home
/// given to it reaches everything the distribution starts: the rollout and the core it leaves
/// running, or the SSH client of a further hop.
pub(super) fn route(hops: &[Hop], command: &[String], wsl_home: Option<&str>) -> Result<Vec<String>, &'static str> {
    let Some((wsl @ Hop::Wsl { .. }, rest)) = hops.split_first() else { return compose(hops, command) };
    if rest.iter().any(|hop| matches!(hop, Hop::Wsl { .. })) {
        return Err("WSL must be the first hop");
    }
    let mut inner = ["sh", "-c", SESSION, "align52-session"].map(str::to_owned).to_vec();
    if let Some(home) = wsl_home {
        inner.extend(["env".to_owned(), format!("HOME={home}")]);
    }
    inner.extend(compose(rest, command)?);
    compose(std::slice::from_ref(wsl), &inner)
}
impl Manifest {
    fn load(dir: &Path, build: &str) -> io::Result<Self> {
        let m: Self = serde_json::from_reader(fs::File::open(dir.join("manifest.json"))?)?;
        if m.v != 1 || m.build != build || m.targets.len() != 2 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        for arch in ["x86_64", "aarch64"] {
            let target = triple(arch);
            let image = m.targets.get(&target).ok_or(io::ErrorKind::InvalidData)?;
            for (file, suffix) in [(&image.binary, ""), (&image.gzip, ".gz")] {
                if file.file != format!("align52-{target}{suffix}")
                    || !(1..=64 << 20).contains(&file.size)
                    || file.sha256.len() != 64
                    || !file.sha256.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                {
                    return Err(io::ErrorKind::InvalidData.into());
                }
            }
        }
        Ok(m)
    }
}
#[derive(Default)]
struct Process {
    cancelled: bool,
    child: Option<(Child, align52_core::ProcessTree)>,
}
#[derive(Default)]
pub struct Lifetime(Mutex<Process>);
impl Lifetime {
    #[cfg(all(test, windows))]
    pub(super) fn child_id(&self) -> u32 {
        self.0.lock().unwrap().child.as_ref().unwrap().0.id()
    }

    pub fn cancel(&self) {
        let mut p = self.0.lock().unwrap();
        p.cancelled = true;
        let child = p.child.take();
        drop(p);
        if let Some((mut child, tree)) = child {
            tree.kill();
            #[cfg(unix)]
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            std::thread::spawn(move || child.wait());
        }
    }
}
impl Drop for Lifetime {
    fn drop(&mut self) {
        self.cancel();
    }
}

pub struct Connected {
    pub mux: Arc<Mux>,
    pub input: BufReader<ChildStdout>,
}
pub struct Start<'a> {
    pub dir: &'a Path,
    pub build: &'a str,
    pub data: &'a Path,
    pub hops: &'a [Hop],
    pub helper: &'a Path,
    #[cfg(test)]
    pub ssh_config: Option<&'a Path>,
}
// OpenSSH passes -F to its implicit ProxyJump child. Keep the person's
// host names and Include rules while applying the same host-key policy there.
fn ssh_policy(data: &Path, source: Option<&Path>, modern: bool) -> io::Result<tempfile::TempPath> {
    let mut file = tempfile::Builder::new().prefix(".ssh-route-").tempfile_in(data)?;
    writeln!(
        file,
        "Host *\n  StrictHostKeyChecking ask\n  NumberOfPasswordPrompts 1\n  ControlPath none\n  ForwardAgent no"
    )?;
    if !modern {
        // OpenSSH 8.3 can turn KbdInteractiveAuthentication back on when
        // ChallengeResponseAuthentication is set in an included host config.
        writeln!(file, "  KbdInteractiveAuthentication no\n  ChallengeResponseAuthentication no\n  UpdateHostKeys no")?;
    }
    fn include(file: &mut impl Write, path: &Path) -> io::Result<()> {
        let text = path.to_str().ok_or(io::ErrorKind::InvalidInput)?;
        if text.chars().any(|c| c.is_control() || c == '"') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        writeln!(file, "Host *\n  Include \"{}\"", text.replace('\\', "/"))
    }
    if let Some(path) = source {
        include(&mut file, path)?;
    } else {
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or(io::ErrorKind::NotFound)?;
        include(&mut file, &Path::new(&home).join(".ssh/config"))?;
        #[cfg(unix)]
        include(&mut file, Path::new("/etc/ssh/ssh_config"))?;
        #[cfg(windows)]
        if let Some(root) = std::env::var_os("ProgramData") {
            include(&mut file, &Path::new(&root).join("ssh/ssh_config"))?;
        }
    }
    file.flush()?;
    // Windows OpenSSH opens its config without sharing write access. Keep the
    // cleanup guard alive, but close our writer before starting ssh.exe.
    Ok(file.into_temp_path())
}

// Keep only a suffix match, never a server banner, prompt or diagnostic line.
fn interactive_only(mut stderr: impl Read) -> bool {
    const DENIAL: &[u8] = b"Permission denied (keyboard-interactive).";
    let mut matched = 0;
    let mut found = false;
    let mut buf = [0; 1024];
    while let Ok(n) = stderr.read(&mut buf) {
        if n == 0 {
            break;
        }
        for &c in &buf[..n] {
            if c == DENIAL[matched] {
                matched += 1;
            } else {
                matched = usize::from(c == DENIAL[0]);
            }
            if matched == DENIAL.len() {
                found = true;
                matched = 0;
            }
        }
    }
    found
}

impl Start<'_> {
    pub fn run(
        &self,
        life: Arc<Lifetime>,
        progress: impl Fn(&str, u64, u64, Option<&str>),
        prompt: impl Fn(&str, String) -> Option<String> + Send + 'static,
    ) -> Result<Connected, String> {
        progress("auth", 0, 0, None);
        let mut home = None;
        if let Some(Hop::Wsl { distro }) = self.hops.first() {
            discovery::check_distro(&discovery::distros()?, distro)?;
            home = wsl_home()?;
        }
        let m = Manifest::load(self.dir, self.build)
            .map_err(|_| "The probe could not load the app’s Linux core manifest.")?;
        let argv = route(
            self.hops,
            &rollout::command(
                self.build,
                &m.targets[&triple("x86_64")].binary.sha256,
                &m.targets[&triple("aarch64")].binary.sha256,
            ),
            home.as_deref(),
        )
        .map_err(|_| "The connection route is invalid.")?;
        let mut cmd = discovery::command(&argv[0]);
        let mut legacy_ssh = false;
        let _ssh_files = if matches!(self.hops.first(), Some(Hop::Ssh { .. })) {
            #[cfg(test)]
            let source = self.ssh_config;
            #[cfg(not(test))]
            let source = None;
            let modern = discovery::bounded_output("ssh", &["-V"], "The SSH version is unavailable.", true)
                .is_ok_and(|v| super::askpass::prefixed_challenges(&v));
            legacy_ssh = !modern;
            let policy =
                ssh_policy(self.data, source, modern).map_err(|_| "SSH could not prepare the host-key policy.")?;
            // ProxyJump builds its own SSH command line with the -F name.
            // Application Support and Windows profile paths may contain spaces.
            cmd.current_dir(self.data).arg("-F").arg(policy.file_name().unwrap());
            let broker =
                Broker::new(self.data, modern, prompt).map_err(|_| "SSH could not open the sign-in prompt.")?;
            broker.configure(&mut cmd, self.helper);
            Some((broker, policy))
        } else {
            None
        };
        cmd.args(&argv[1..]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        if legacy_ssh {
            cmd.stderr(Stdio::piped());
        }
        #[cfg(windows)]
        let ssh_pipes = if matches!(self.hops.first(), Some(Hop::Ssh { .. })) {
            Some(windows_ssh::stdio(&mut cmd).map_err(|_| "SSH could not open its transport pipes.")?)
        } else {
            None
        };
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let (mut output, mut input, diagnostic) = {
            if life.0.lock().unwrap().cancelled {
                return Err("The connection was cancelled.".into());
            }
            let (mut child, tree) = align52_core::ProcessTree::spawn(&mut cmd)
                .map_err(|_| format!("The connection could not start {}.", argv[0]))?;
            // Only the child may retain its pipe ends. Its exit must deliver EOF.
            drop(cmd);
            let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
            let child_pipes = move || (stdin.unwrap(), stdout.unwrap());
            #[cfg(windows)]
            let (stdin, stdout) = ssh_pipes.unwrap_or_else(child_pipes);
            #[cfg(not(windows))]
            let (stdin, stdout) = child_pipes();
            let diagnostic = child.stderr.take().map(|err| {
                let (tx, rx) = std::sync::mpsc::channel();
                std::thread::spawn(move || {
                    let _ = tx.send(interactive_only(err));
                });
                rx
            });
            let pipes = (stdin, BufReader::new(stdout), diagnostic);
            // Cancellation on the event loop must not wait for process creation.
            let mut active = life.0.lock().unwrap();
            active.child = Some((child, tree));
            if active.cancelled {
                drop(active);
                life.cancel();
                return Err("The connection was cancelled.".into());
            }
            pipes
        };
        progress("probe", 0, 0, None);
        let probe = rollout::probe(&mut input).map_err(|_| {
            if diagnostic.is_some_and(|rx| rx.recv_timeout(std::time::Duration::from_secs(1)) == Ok(true)) {
                "This host requires keyboard-interactive sign-in, which needs OpenSSH 8.4 or newer."
            } else {
                "The probe failed while connecting or starting the target shell."
            }
        })?;
        let arch = match probe {
            Probe::NeedArm => Some("aarch64"),
            Probe::NeedX86 => Some("x86_64"),
            Probe::Ready => None,
        };
        if let Some(arch) = arch {
            let triple = triple(arch);
            let file = &m.targets[&triple].gzip;
            progress("push", 0, file.size, Some(arch));
            let mut push = || -> io::Result<()> {
                let mut bytes = vec![];
                fs::File::open(self.dir.join(&file.file))?.take(file.size + 1).read_to_end(&mut bytes)?;
                if bytes.len() as u64 != file.size
                    || Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect::<String>() != file.sha256
                {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                output.write_all(&file.size.to_be_bytes())?;
                let mut sent = 0;
                for chunk in bytes.chunks(64 << 10) {
                    output.write_all(chunk)?;
                    sent += chunk.len() as u64;
                    progress("push", sent, file.size, Some(arch));
                }
                output.flush()?;
                if rollout::probe(&mut input)? != Probe::Ready {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                Ok(())
            };
            push().map_err(|_| "The core upload failed verification or was interrupted.")?;
        }
        progress("start", 0, 0, arch);
        let (mux, input) = handshake(input, output, self.build, life).map_err(|e| {
            if e.kind() == io::ErrorKind::Unsupported {
                NO_PRIVATE_FOLDER
            } else {
                "The environment did not start the bundled proxy."
            }
        })?;
        Ok(Connected { mux, input })
    }
}
/// What the page says when the environment's core will not serve from its data folder.
pub(super) const NO_PRIVATE_FOLDER: &str = "Align52 cannot run from the home folder of this environment: the folder cannot be kept private or cannot hold a socket, as on a Windows drive under WSL.";

/// The environment's answer to the greeting. In place of the machine it may say that it will not
/// serve: its data folder cannot be private or cannot hold a socket. That is told apart from a
/// connection that broke, so the page can say why.
pub(super) fn first(answer: Message) -> io::Result<Message> {
    match answer {
        Message::Error { id: None, channel: None, code: ErrorCode::Unsupported } => {
            Err(io::ErrorKind::Unsupported.into())
        }
        answer => Ok(answer),
    }
}

fn handshake(
    mut input: BufReader<ChildStdout>,
    mut output: ChildStdin,
    build: &str,
    life: Arc<Lifetime>,
) -> io::Result<(Arc<Mux>, BufReader<ChildStdout>)> {
    Control::encode(Message::Hello { build: build.into() })?.write(&mut output)?;
    output.flush()?;
    let frame = Frame::read(&mut input)?.ok_or(io::ErrorKind::UnexpectedEof)?;
    let Message::Machine { build: peer, os, arch, home, data, capabilities, .. } = first(Control::decode(&frame)?)?
    else {
        return Err(io::ErrorKind::InvalidData.into());
    };
    if peer != build
        || os != "linux"
        || !matches!(arch.as_str(), "x86_64" | "aarch64")
        || !home.starts_with('/')
        || !data.starts_with('/')
        || !capabilities.iter().any(|c| c == "core")
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let machine: Value = serde_json::from_slice(&frame.payload)?;
    let (tx, rx) = std::sync::mpsc::sync_channel::<Frame>(32);
    let mux = Mux::new(tx, machine);
    let sending = Arc::downgrade(&mux);
    std::thread::spawn(move || {
        for frame in rx {
            if let Some(mux) = sending.upgrade() {
                mux.room();
            }
            if frame.write(&mut output).and_then(|_| output.flush()).is_err() {
                if let Some(mux) = sending.upgrade() {
                    mux.stop();
                }
                life.cancel();
                break;
            }
        }
    });
    Ok((mux, input))
}

#[cfg(windows)]
mod windows_ssh {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use std::process::Command;
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_INBOUND, PIPE_ACCESS_OUTBOUND,
    };
    use windows_sys::Win32::System::Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS};

    // Win32 OpenSSH needs overlapped I/O on its own handles to read stdin
    // while delivering stdout. Stdio::piped gives the child synchronous handles.
    fn pipe(child_reads: bool) -> io::Result<(OwnedHandle, fs::File)> {
        let name = format!(r"\\.\pipe\align52-ssh-{}", align52_proto::Uuid::new_v4());
        let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
        let access = if child_reads { PIPE_ACCESS_OUTBOUND } else { PIPE_ACCESS_INBOUND };
        // SAFETY: the name is NUL-terminated. One local instance can be created.
        let server = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                access | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                65536,
                65536,
                0,
                std::ptr::null(),
            )
        };
        if server == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: ownership of the newly created handle passes to this guard.
        let server = unsafe { OwnedHandle::from_raw_handle(server) };
        let client = fs::OpenOptions::new()
            .read(child_reads)
            .write(!child_reads)
            .custom_flags(FILE_FLAG_OVERLAPPED)
            .open(name)?;
        Ok((server, client))
    }

    pub(super) fn stdio(cmd: &mut Command) -> io::Result<(ChildStdin, ChildStdout)> {
        let (writer, stdin) = pipe(true)?;
        let (reader, stdout) = pipe(false)?;
        cmd.stdin(stdin).stdout(stdout);
        Ok((writer.into(), reader.into()))
    }
}

#[cfg(test)]
mod legacy_tests {
    use super::*;
    #[test]
    fn legacy_clients_disable_both_keyboard_interactive_switches_before_the_jump_host_config() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("config");
        fs::write(&config, "Host *\n  ChallengeResponseAuthentication yes\n").unwrap();
        let policy = ssh_policy(tmp.path(), Some(&config), false).unwrap();
        let bytes = fs::read_to_string(policy).unwrap();
        let (mandatory, _) = bytes.split_once("Include").unwrap();
        for setting in ["KbdInteractiveAuthentication no", "ChallengeResponseAuthentication no", "UpdateHostKeys no"] {
            assert!(mandatory.contains(setting));
        }
        assert!(interactive_only(&b"user@fixture: Permission denied (keyboard-interactive).\r\n"[..]));
        assert!(!interactive_only(&b"user@fixture: Permission denied (publickey,password)."[..]));
    }
}
