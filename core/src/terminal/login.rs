//! One target-native login environment per service lifetime. Profile output
//! stays on this machine. Only the terminal child and agent checks receive it.
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::Path;

pub(crate) type Variables = Vec<(String, OsString)>;

pub(crate) fn snapshot() -> io::Result<Option<&'static Variables>> {
    #[cfg(target_os = "linux")]
    // A registered disposable sandbox has an image toolchain and a separate
    // environment contract. Its launcher has already selected that PATH.
    if crate::secrets::remote() && std::env::var("ALIGN52_SANDBOX").as_deref() != Ok("1") {
        static LOGIN: std::sync::OnceLock<Result<Variables, String>> = std::sync::OnceLock::new();
        return LOGIN
            .get_or_init(resolve)
            .as_ref()
            .map(Some)
            .map_err(|why| io::Error::other(why.as_str()));
    }
    Ok(None)
}

pub(crate) fn path(vars: &Variables, first: Option<&Path>, last: Option<&Path>) -> OsString {
    let path = vars
        .iter()
        .find(|(k, _)| k == "PATH")
        .map(|(_, v)| v.as_os_str())
        .unwrap_or(OsStr::new(""));
    let dirs = first
        .into_iter()
        .map(Path::to_owned)
        .chain(std::env::split_paths(path).filter(|dir| first != Some(dir.as_path())))
        .chain(last.map(Path::to_owned));
    std::env::join_paths(dirs).unwrap_or_default()
}

#[cfg(target_os = "linux")]
fn resolve() -> Result<Variables, String> {
    use std::os::unix::ffi::OsStringExt;
    use std::process::Command;
    let shell = portable_pty::CommandBuilder::new_default_prog().get_shell();
    let mut command = Command::new(&shell);
    let home = super::process::home();
    command.current_dir(&home).env("SHELL", &shell);
    // Let the shell itself select and order its login and interactive files.
    command.args([
        "-l",
        "-i",
        "-c",
        r"printf '\0A52LOGIN\0'; exec /usr/bin/env -0",
    ]);
    let result = crate::command::run(
        command,
        vec![],
        super::super::agents::checks::LIMIT,
        1024 * 1024,
        std::sync::mpsc::channel(),
    )
    .map_err(|why| {
        if why == crate::command::Failed::Slow {
            "The login shell did not finish its profile within four seconds."
        } else {
            "The login shell could not read its environment."
        }
        .to_owned()
    })?;
    let marker = b"\0A52LOGIN\0";
    let offset = result.out.windows(marker.len()).position(|v| v == marker);
    let Some(offset) = offset.filter(|_| result.code == Some(0) && result.out.last() == Some(&0))
    else {
        return Err("The login shell ended before returning its environment.".into());
    };
    let mut vars = Vec::new();
    for field in result.out[offset + marker.len()..].split(|b| *b == 0) {
        let Some(at) = field.iter().position(|b| *b == b'=') else {
            continue;
        };
        let Ok(name) = std::str::from_utf8(&field[..at]) else {
            continue;
        };
        if !name.starts_with("ALIGN52_") && !matches!(name, "_" | "PWD" | "OLDPWD" | "SHLVL") {
            vars.push((
                name.to_owned(),
                OsString::from_vec(field[at + 1..].to_vec()),
            ));
        }
    }
    if !vars.iter().any(|(key, _)| key == "PATH") {
        return Err("The login shell did not return a search path.".into());
    }
    Ok(vars)
}
