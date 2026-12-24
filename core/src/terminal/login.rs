//! One target-native login environment per service lifetime. Profile output
//! stays on this machine. Only the terminal child and agent checks receive it.
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};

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
    let home = vars
        .iter()
        .find(|(k, _)| k == "HOME")
        .map(|(_, v)| Path::new(v))
        .filter(|p| !p.as_os_str().is_empty());
    let fallback;
    let home = match home {
        Some(h) => Some(h),
        None => {
            fallback = super::process::home();
            (!fallback.as_os_str().is_empty()).then_some(fallback.as_path())
        }
    };
    let mut dirs: Vec<PathBuf> = first.into_iter().map(Path::to_owned).collect();
    dirs.extend(std::env::split_paths(path));
    // Include the makers' user-level install folders so an agent installed after
    // the login snapshot (or on a profile that omits them) is found when launched.
    if let Some(home) = home {
        for installer in crate::agents::install::INSTALLERS {
            for place in installer.places {
                dirs.push(home.join(place));
            }
        }
    }
    dirs.extend(last.map(Path::to_owned));
    let mut seen = HashSet::new();
    dirs.retain(|dir| !dir.as_os_str().is_empty() && seen.insert(dir.clone()));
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

// The search path of a Linux login shell: its separator and folders mean nothing to a Windows build.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn login_path_includes_installer_places_without_reordering_existing_entries() {
        let vars = vec![
            ("HOME".to_owned(), OsString::from("/home/person")),
            ("PATH".to_owned(), OsString::from("/usr/bin:/bin")),
        ];
        let joined = path(&vars, Some(Path::new("/shims")), Some(Path::new("/own")));
        let dirs: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/shims"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
                PathBuf::from("/home/person/.local/bin"),
                PathBuf::from("/home/person/.opencode/bin"),
                PathBuf::from("/own"),
            ]
        );

        let with_local = vec![
            ("HOME".to_owned(), OsString::from("/home/person")),
            (
                "PATH".to_owned(),
                OsString::from("/home/person/.local/bin:/usr/bin"),
            ),
        ];
        let joined = path(&with_local, None, None);
        let dirs: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/home/person/.local/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/home/person/.opencode/bin"),
            ]
        );
    }
}
