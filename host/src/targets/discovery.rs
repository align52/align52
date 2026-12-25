use align52_proto::target::{compose, Hop, Runtime};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub fn command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = match program {
        // The runtime a sandbox was started with, wherever this app was opened from.
        "docker" | "podman" => align52_core::sandbox::container::runtime_command(program),
        "ssh" => align52_core::own_command(program),
        _ => Command::new(program),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}
fn output(program: &str, args: &[&str], why: &str) -> Result<Vec<u8>, String> {
    bounded_output(program, args, why, false)
}
pub(super) fn bounded_output(program: &str, args: &[&str], why: &str, stderr: bool) -> Result<Vec<u8>, String> {
    let mut child = command(program)
        .args(args)
        .stdin(Stdio::null())
        .stderr(if stderr { Stdio::piped() } else { Stdio::null() })
        .stdout(if stderr { Stdio::null() } else { Stdio::piped() })
        .spawn()
        .map_err(|_| why)?;
    let stdout: Box<dyn Read + Send> =
        if stderr { Box::new(child.stderr.take().unwrap()) } else { Box::new(child.stdout.take().unwrap()) };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = tx.send(stdout.take((1 << 20) + 1).read_to_end(&mut bytes).map(|_| bytes));
    });
    let bytes = rx.recv_timeout(Duration::from_secs(8)).ok().and_then(Result::ok).filter(|b| b.len() <= 1 << 20);
    // Also bound the wait for a tool which closes stdout before exiting.
    let deadline = std::time::Instant::now() + Duration::from_secs(1);
    while bytes.is_some() && std::time::Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => return Ok(bytes.unwrap_or_default()),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            _ => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(why.to_owned())
}
#[derive(Serialize)]
pub struct Distro {
    pub name: String,
    pub version: u8,
    pub default: bool,
}
pub fn wsl_listing(bytes: &[u8]) -> Result<Vec<Distro>, String> {
    let bad = "WSL returned an unreadable distribution list.";
    let (pairs, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(bad.into());
    }
    let units = pairs.iter().copied().map(u16::from_le_bytes).collect::<Vec<_>>();
    let text = String::from_utf16(&units).map_err(|_| bad)?;
    let mut rows = text.trim_start_matches('\u{feff}').lines().filter(|s| !s.trim().is_empty());
    if rows.next().ok_or(bad)?.split_whitespace().count() != 3 {
        return Err(bad.into());
    }
    rows.map(|row| {
        let row = row.trim();
        let default = row.starts_with('*');
        let row = row.trim_start_matches('*').trim();
        let (before, version) = row.rsplit_once(char::is_whitespace).ok_or(bad)?;
        let (name, _state) = before.trim_end().rsplit_once(char::is_whitespace).ok_or(bad)?;
        let name = name.trim().to_owned();
        if name.is_empty() {
            return Err(bad.into());
        }
        Ok(Distro { name, version: version.parse().map_err(|_| bad)?, default })
    })
    .collect()
}
pub fn distros() -> Result<Vec<Distro>, String> {
    wsl_listing(&output("wsl.exe", &["-l", "-v"], "WSL could not list distributions. Check that WSL is installed.")?)
}
/// The Windows drive a folder of a WSL distribution is on (`/mnt/<letter>` and below, after `.` and `..` are taken
/// out), as the capital letter; none for any other folder. Only an absolute path counts.
#[cfg(test)]
pub fn windows_drive(path: &str) -> Option<char> {
    drive_parts(path).map(|(drive, _)| drive)
}
/// The drive and the folder's own name below the drive's top, if it has one.
fn drive_parts(path: &str) -> Option<(char, Option<&str>)> {
    let rest = path.strip_prefix('/')?;
    let mut parts = Vec::new();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    let ["mnt", drive, below @ ..] = parts.as_slice() else { return None };
    let mut letter = drive.chars();
    match (letter.next(), letter.next()) {
        // WSL mounts each drive under its small letter; `/mnt/C` is a folder of the distribution's own.
        (Some(c), None) if c.is_ascii_lowercase() => Some((c.to_ascii_uppercase(), below.last().copied())),
        _ => None,
    }
}
/// What the folder picker says beside its Open key while it shows a folder on a Windows drive: what opening it costs
/// an agent, and the Linux folder that is faster.
pub fn windows_drive_words(path: &str) -> Option<String> {
    let (drive, leaf) = drive_parts(path)?;
    let lower = drive.to_ascii_lowercase();
    let such = leaf.map(|leaf| format!(" such as ~/{leaf}")).unwrap_or_default();
    Some(format!(
        "/mnt/{lower} is the Windows drive {drive}:, where an agent works slowly. A WSL folder{such} is faster."
    ))
}
pub fn check_distro(rows: &[Distro], name: &str) -> Result<(), String> {
    match rows.iter().find(|r| r.name.eq_ignore_ascii_case(name)).map(|r| r.version) {
        Some(2) => Ok(()),
        Some(1) => Err("This distribution uses WSL 1. Convert it to WSL 2 to connect.".into()),
        _ => Err("The selected WSL 2 distribution is unavailable.".into()),
    }
}
pub fn containers(runtime: Runtime) -> Result<Value, String> {
    let program = match runtime {
        Runtime::Docker => "docker",
        Runtime::Podman => "podman",
    };
    let bytes = output(
        program,
        &["ps", "--format", "{{.ID}}\t{{.Names}}\t{{.Image}}"],
        &format!("{program} could not list running containers."),
    )?;
    let rows=std::str::from_utf8(&bytes).map_err(|_|"The container list is unreadable.")?.lines().map(|line|{
        let mut cols=line.splitn(3,'\t');
        Ok(json!({"id":cols.next(),"name":cols.next().ok_or("Missing container name.")?,"image":cols.next().ok_or("Missing container image.")?}))
    }).collect::<Result<Vec<_>,String>>()?;
    Ok(json!({"containers":rows}))
}
fn words(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut escape = false;
    for c in line.chars() {
        if escape {
            word.push(c);
            escape = false;
        } else if c == '\\' {
            escape = true;
        } else if quote == Some(c) {
            quote = None;
        } else if quote.is_some() {
            word.push(c);
        } else if matches!(c, '"' | '\'') {
            quote = Some(c);
        } else if c == '#' && word.is_empty() {
            break;
        } else if c.is_whitespace() || c == '=' && tokens.is_empty() {
            if !word.is_empty() {
                tokens.push(std::mem::take(&mut word));
            }
        } else {
            word.push(c);
        }
    }
    if !word.is_empty() {
        tokens.push(word);
    }
    tokens
}
pub fn ssh_hosts(home: &Path) -> io::Result<Vec<String>> {
    struct Visit<'a> {
        home: &'a Path,
        files: HashSet<PathBuf>,
        names: Vec<String>,
    }
    impl Visit<'_> {
        fn read(&mut self, path: &Path, depth: usize) -> io::Result<()> {
            if depth > 16 || self.files.len() >= 256 {
                return Err(io::Error::other("The SSH include list is too large."));
            }
            let path = match fs::canonicalize(path) {
                Ok(p) => p,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(e) => return Err(e),
            };
            if !self.files.insert(path.clone()) {
                return Ok(());
            }
            let file = fs::File::open(path)?;
            let mut text = String::new();
            file.take((1 << 20) + 1).read_to_string(&mut text)?;
            if text.len() > 1 << 20 {
                return Err(io::Error::other("The SSH configuration is too large."));
            }
            for line in text.lines() {
                let tokens = words(line);
                let Some((kind, values)) = tokens.split_first() else { continue };
                for value in values {
                    if kind.eq_ignore_ascii_case("host") {
                        if compose(&[Hop::Ssh { host: value.clone() }], &["true".into()]).is_ok()
                            && !self.names.contains(value)
                        {
                            self.names.push(value.clone());
                        }
                    } else if kind.eq_ignore_ascii_case("include") {
                        let pattern = match value.strip_prefix("~/") {
                            Some(v) => self.home.join(v),
                            None => self.home.join(".ssh").join(value),
                        };
                        if let Ok(files) = glob::glob(&pattern.to_string_lossy()) {
                            for file in files.flatten() {
                                self.read(&file, depth + 1)?;
                            }
                        }
                    }
                }
            }
            Ok(())
        }
    }
    let mut visit = Visit { home, files: Default::default(), names: Vec::new() };
    visit.read(&home.join(".ssh/config"), 0)?;
    Ok(visit.names)
}
