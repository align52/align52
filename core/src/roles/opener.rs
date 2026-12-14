//! The stand-in openers: this program under the names tools call when they
//! want a browser (`design/agent-setup/NOTES.md` §6). Only a core on an
//! environment puts them before its terminals: there is no browser there,
//! and the page belongs in the one on the person's computer. A terminal on
//! that computer itself keeps the person's real opener.
//!
//! A stand-in takes the address from its last argument (callers pass one,
//! two or four), hands it to the core with the terminal's session token,
//! prints nothing, exits 0 and returns at once, whatever happens: npm fails
//! a sign-in on any other exit, and gh, docker and terraform wait for the
//! opener to end. Whether the page opens is the laptop's to decide; the
//! stand-in never learns it.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::mpsc;
use std::time::Duration;

use align52_proto::call;
use align52_proto::remote::OpenPage;

/// The folder beside the shim folder that holds the stand-ins.
pub const OPENERS: &str = "openers";
/// The stand-in `BROWSER` names: one program with no arguments of its own.
pub const BROWSER: &str = "align52-browser";
/// The names tools call to open a page. Not `explorer.exe`: with it Node's
/// `open` switches to `rundll32.exe` and ignores `BROWSER`.
pub const NAMES: [&str; 5] = [
    "xdg-open",
    "sensible-browser",
    "www-browser",
    "x-www-browser",
    "wslview",
];
/// stripe asks it whether a browser exists before it calls `xdg-open`.
pub const SETTINGS: &str = "xdg-settings";
/// What `xdg-settings get default-web-browser` answers.
const DESKTOP: &str = "align52-browser.desktop";
/// Longest a stand-in waits for the core's word that the request arrived.
const WAIT: Duration = Duration::from_secs(2);
/// The longest program name passed on.
pub const MAX_PROGRAM: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Standin {
    Opener(&'static str),
    Settings,
}

/// The stand-in this program is when it runs under one of their names.
pub fn named(program: &OsStr) -> Option<Standin> {
    let name = Path::new(program).file_name()?.to_str()?;
    if name == SETTINGS {
        return Some(Standin::Settings);
    }
    let known = NAMES.iter().chain([&BROWSER]).find(|n| **n == name)?;
    Some(Standin::Opener(known))
}

/// The address a caller hands an opener: its last argument.
pub fn address(args: &[OsString]) -> Option<&str> {
    let last = args.last()?.to_str()?.trim();
    (!last.is_empty()).then_some(last)
}

/// Whether `address` is one for a browser. Anything else (a file, a mail
/// address) is the machine's real opener's, if it has one.
fn web(address: &str) -> bool {
    use align52_proto::Web;
    matches!(align52_proto::web(address), Web::Local | Web::Remote)
}

/// What `xdg-settings` is asked for a browser's name with.
pub fn asks_browser(args: &[OsString]) -> bool {
    let words: Vec<&str> = args.iter().filter_map(|a| a.to_str()).collect();
    matches!(
        words.as_slice(),
        ["get", "default-web-browser"] | ["get", "default-url-scheme-handler", "http" | "https"]
    )
}

/// A program's name as it is passed on and shown: its file name without an
/// extension, in letters, digits and `. _ + -` only, and short. None for
/// anything else.
pub fn program_name(word: &str) -> Option<String> {
    let file = word.rsplit('/').next().unwrap_or(word);
    let name = match file.rsplit_once('.') {
        Some((stem, ext))
            if !stem.is_empty() && matches!(ext, "js" | "mjs" | "cjs" | "py" | "rb" | "sh") =>
        {
            stem
        }
        _ => file,
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-');
    (!name.is_empty() && name.len() <= MAX_PROGRAM && name.chars().all(plain))
        .then(|| name.to_owned())
}

/// Who a process is, for the line "gh asked for it".
#[derive(Debug, PartialEq)]
pub enum Asker {
    Is(String),
    /// A shell that only ran the opener for another program: its parent asked.
    Above,
    Unknown,
}

/// The program a process is, from its short name and its command line. An
/// interpreter is the script it runs; a shell passes the question on.
pub fn asker(comm: &str, argv: &[&str]) -> Asker {
    const SHELLS: [&str; 6] = ["sh", "bash", "dash", "zsh", "fish", "env"];
    const RUNNERS: [&str; 8] = [
        "node", "nodejs", "bun", "deno", "python", "python3", "ruby", "perl",
    ];
    if SHELLS.contains(&comm) {
        return Asker::Above;
    }
    let runner = RUNNERS.contains(&comm) || comm.starts_with("python3.");
    let script = argv.iter().skip(1).find(|word| !word.starts_with('-'));
    let name = match (runner, script) {
        (true, Some(script)) => program_name(script),
        (true, None) => None,
        (false, _) => program_name(comm),
    };
    name.map_or(Asker::Unknown, Asker::Is)
}

/// The program that started this stand-in, looked for up to three parents up.
#[cfg(target_os = "linux")]
fn parent_program() -> Option<String> {
    let mut pid = std::os::unix::process::parent_id();
    for _ in 0..3 {
        let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
        let line = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let argv: Vec<&str> = (line.split(|byte| *byte == 0))
            .filter_map(|word| std::str::from_utf8(word).ok())
            .filter(|word| !word.is_empty())
            .collect();
        match asker(comm.trim(), &argv) {
            Asker::Is(name) => return Some(name),
            Asker::Unknown => return None,
            Asker::Above => {
                // The parent's id is the second field after the name in parentheses.
                let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
                let after = stat.rsplit_once(')')?.1;
                pid = after.split_whitespace().nth(1)?.parse().ok()?;
            }
        }
    }
    None
}

#[cfg(not(target_os = "linux"))]
fn parent_program() -> Option<String> {
    None
}

/// Runs a stand-in. The exit is 0 whatever happened.
pub fn run(standin: Standin, args: Vec<OsString>) -> ExitCode {
    match standin {
        Standin::Settings if asks_browser(&args) => println!("{DESKTOP}"),
        Standin::Settings => real(SETTINGS, args),
        Standin::Opener(name) => match address(&args).filter(|a| web(a)) {
            Some(address) => hand_over(address.to_owned()),
            None => real(name, args),
        },
    }
    ExitCode::SUCCESS
}

/// Hands the address to the core and waits a moment for its word that the
/// request arrived. Nothing is printed: some callers read the opener's output.
fn hand_over(address: String) {
    let (done, waited) = mpsc::channel();
    std::thread::spawn(move || {
        let page = OpenPage {
            address,
            program: parent_program(),
        };
        if let Ok(mut core) = super::running_session("open-page") {
            let _ = core.call::<call::RemotePage>(&page);
        }
        let _ = done.send(());
    });
    let _ = waited.recv_timeout(WAIT);
}

/// What is no web address goes to the machine's own program of that name,
/// if it has one, started and not waited for. Without one nothing happens.
fn real(name: &str, args: Vec<OsString>) {
    let own = std::env::current_exe().ok();
    let own = own.as_deref().and_then(Path::parent);
    let here = std::env::args_os().next().map(PathBuf::from);
    let here = here.as_deref().and_then(Path::parent).map(Path::to_owned);
    let Some(path) = std::env::var_os("PATH") else {
        return;
    };
    let found = super::shim::find(name, &path, |folder, _| {
        Some(folder) != own && Some(folder) != here.as_deref() && !folder.ends_with(OPENERS)
    });
    if let Some(program) = found {
        let _ = std::process::Command::new(program).args(args).spawn();
    }
}

/// Makes the folder beside `shims` hold this program under each stand-in's
/// name, as links: a link leaves the program one file, and the name it was
/// started under says which stand-in it is.
#[cfg(unix)]
pub fn install(shims: &Path, exe: &Path) -> io::Result<PathBuf> {
    let folder = shims.with_file_name(OPENERS);
    std::fs::create_dir_all(&folder)?;
    for name in NAMES.iter().chain([&BROWSER, &SETTINGS]) {
        let standin = folder.join(name);
        match std::fs::remove_file(&standin) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        std::os::unix::fs::symlink(exe, &standin)?;
    }
    Ok(folder)
}

/// Environments are Unix machines: nowhere else is there a stand-in.
#[cfg(not(unix))]
pub fn install(_shims: &Path, _exe: &Path) -> io::Result<PathBuf> {
    Err(io::Error::other("stand-in openers are for environments"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(words: &[&str]) -> Vec<OsString> {
        words.iter().map(OsString::from).collect()
    }

    #[test]
    fn a_stand_in_is_known_by_the_name_it_runs_under() {
        for name in NAMES {
            assert_eq!(named(OsStr::new(name)), Some(Standin::Opener(name)));
        }
        let browser = format!("/home/you/.local/share/align52/openers/{BROWSER}");
        assert_eq!(named(OsStr::new(&browser)), Some(Standin::Opener(BROWSER)));
        assert_eq!(
            named(OsStr::new("/x/openers/xdg-settings")),
            Some(Standin::Settings)
        );
        // Its own name, an agent's, and the one name left out on purpose.
        for other in ["align52", "claude", "explorer.exe", "xdg-open.exe", "open"] {
            assert_eq!(named(OsStr::new(other)), None, "{other}");
        }
    }

    #[test]
    fn the_address_is_the_last_argument() {
        let page = "https://github.com/login/device";
        // One argument (gh, xdg-open), two (`kde-open5 -- <address>`, `gio open <address>`),
        // four (Rust's `open` on WSL).
        assert_eq!(address(&args(&[page])), Some(page));
        assert_eq!(address(&args(&["--", page])), Some(page));
        assert_eq!(address(&args(&["open", page])), Some(page));
        assert_eq!(
            address(&args(&["-NoProfile", "-Command", "Start-Process", page])),
            Some(page)
        );
        assert_eq!(address(&args(&[])), None);
        assert_eq!(address(&args(&[page, ""])), None);
        assert_eq!(
            address(&args(&[" https://example.com/a?b=1 "])),
            Some("https://example.com/a?b=1")
        );
    }

    #[test]
    fn only_a_web_address_goes_to_the_laptop() {
        for yes in [
            "https://example.com/a?b=1#c",
            "http://localhost:8000/",
            "HTTPS://EXAMPLE.COM",
        ] {
            assert!(web(yes), "{yes}");
        }
        for no in [
            "report.pdf",
            "/tmp/a.html",
            "file:///tmp/a.html",
            "mailto:a@example.com",
            "--version",
            "https://",
        ] {
            assert!(!web(no), "{no}");
        }
    }

    #[test]
    fn xdg_settings_names_a_browser_when_asked_for_one() {
        assert!(asks_browser(&args(&["get", "default-web-browser"])));
        assert!(asks_browser(&args(&[
            "get",
            "default-url-scheme-handler",
            "https"
        ])));
        assert!(!asks_browser(&args(&[
            "set",
            "default-web-browser",
            "firefox.desktop"
        ])));
        assert!(!asks_browser(&args(&[
            "get",
            "default-url-scheme-handler",
            "mailto"
        ])));
        assert!(!asks_browser(&args(&[])));
    }

    #[test]
    fn the_asking_program_is_named_plainly_or_not_at_all() {
        assert_eq!(
            asker("gh", &["gh", "auth", "login"]),
            Asker::Is("gh".into())
        );
        assert_eq!(
            asker("node", &["node", "/usr/local/bin/wrangler", "login"]),
            Asker::Is("wrangler".into())
        );
        assert_eq!(
            asker("python3", &["python3", "-u", "/opt/aws/aws.py", "sso"]),
            Asker::Is("aws".into())
        );
        assert_eq!(asker("node", &["node"]), Asker::Unknown);
        assert_eq!(
            asker("sh", &["sh", "-c", "xdg-open https://example.com"]),
            Asker::Above
        );
        // A name is only letters, digits and a few signs, and short: anything else is left out.
        assert_eq!(
            program_name("/usr/bin/git-credential-oauth"),
            Some("git-credential-oauth".into())
        );
        assert_eq!(program_name("gh\u{1b}[31m"), None);
        assert_eq!(program_name("a program"), None);
        assert_eq!(program_name(&"x".repeat(MAX_PROGRAM + 1)), None);
        assert_eq!(program_name(""), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_stand_ins_are_links_beside_the_shims() {
        let base = std::env::temp_dir().join(format!("align52-openers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("shims")).unwrap();
        let exe = base.join("align52");
        std::fs::write(&exe, "program").unwrap();
        let folder = install(&base.join("shims"), &exe).unwrap();
        assert_eq!(folder, base.join(OPENERS));
        // Installed again over itself, as a new core does.
        install(&base.join("shims"), &exe).unwrap();
        for name in NAMES.iter().chain([&BROWSER, &SETTINGS]) {
            assert_eq!(
                std::fs::read_link(folder.join(name)).unwrap(),
                exe,
                "{name}"
            );
        }
        assert!(!folder.join("explorer.exe").exists());
        std::fs::remove_dir_all(base).unwrap();
    }
}
