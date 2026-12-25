//! `align52`: one binary, several roles (design §4). The program's name
//! names a shim; otherwise the first argument names the role.

use align52_core::roles::{self, shim};
use align52_core::serve::{self, Options};
use std::ffi::OsString;
use std::io::{self, Write};
use std::path::PathBuf;
use std::process::ExitCode;

const COMMAND_HELP: &[(&str, &str)] = &[
    ("show", roles::pages::SHOW),
    ("chosen", roles::pages::CHOSEN),
    ("built", roles::pages::BUILT),
    ("read", roles::pages::READ),
    ("still-true", roles::pages::STILL),
    ("bin", roles::pages::BIN),
    ("note", roles::pages::NOTE),
];

fn main() -> ExitCode {
    let mut args = std::env::args_os();
    let program = args.next();
    #[cfg(feature = "fixtures")]
    if program.as_deref().is_some_and(roles::fixture::named) {
        return roles::fixture::run(args.collect());
    }
    // A stand-in opener is this file named `xdg-open`, `wslview`, …: only an environment has them.
    if let Some(standin) = program.as_deref().and_then(roles::opener::named) {
        return roles::opener::run(standin, args.collect());
    }
    // A shim is this file named `claude`, `codex`, …
    if let Some(rules) = program.as_deref().and_then(shim::named) {
        return shim::run(rules, args.collect());
    }
    let role = args.next();
    let role = role.as_deref().and_then(|word| word.to_str());
    let mut args = args.peekable();
    if matches!(role, Some("--version" | "-V")) && args.len() == 0 {
        println!("{}", env!("ALIGN52_APP_VERSION"));
        return ExitCode::SUCCESS;
    }
    if matches!(role, None | Some("--help" | "-h" | "help")) && args.len() == 0 {
        for (_, help) in COMMAND_HELP {
            println!("{help}");
        }
        println!("{}", roles::pages::HELP_NOTE);
        // After the page commands' note, which is theirs alone.
        println!("{}", roles::sandbox::HELP);
        println!("{}", roles::sandbox::DIFF_HELP);
        if roles::pages::should_teach()
            && let Some(line) = roles::pages::teach_help_line()
        {
            eprintln!("{line}");
        }
        return ExitCode::SUCCESS;
    }
    if role == Some("help") && args.len() == 1 {
        let topic = args
            .next()
            .and_then(|arg| arg.into_string().ok())
            .unwrap_or_default();
        if let Some(text) = align52_core::project_guide::help_topic(&topic) {
            print!("{text}");
            return ExitCode::SUCCESS;
        }
        let _ = writeln!(
            io::stderr(),
            "align52: unknown help topic. Choose one of: {}",
            align52_core::project_guide::HELP_TOPICS.join(", ")
        );
        return ExitCode::from(roles::USAGE);
    }
    if args.len() == 1
        && args.peek().is_some_and(|arg| arg == "--help")
        && let Some((_, help)) = COMMAND_HELP.iter().find(|(name, _)| Some(*name) == role)
    {
        println!("{help}");
        return ExitCode::SUCCESS;
    }
    let result = match role {
        #[cfg(unix)]
        Some("terminal-owner") => return align52_core::terminal_owner::run(args),
        #[cfg(unix)]
        Some("open") => match args.collect::<Vec<_>>().as_slice() {
            [] => align52_core::remote::open_cli(".".into()),
            [folder] => align52_core::remote::open_cli(folder.into()),
            _ => Err("Choose one remote folder to open.".into()),
        },
        Some("serve") => serve(args),
        Some("sandbox-watch-v5") => match args.collect::<Vec<_>>().as_slice() {
            [data, id] => id
                .to_str()
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| "Choose a sandbox.".to_owned())
                .and_then(|id| align52_core::sandbox::watch(std::path::Path::new(data), id)),
            _ => Err("Choose a sandbox and its data folder.".into()),
        },
        #[cfg(unix)]
        Some("proxy") => match args.collect::<Vec<_>>().as_slice() {
            [flag, data, mux] if flag == "--data" && mux == "--mux" => {
                align52_core::proxy::run(data.into()).map_err(|e| e.to_string())
            }
            _ => Err("proxy needs --data <folder> --mux".into()),
        },
        #[cfg(unix)]
        Some("sandbox-proxy") => align52_core::sandbox::proxy::run_cli(args.collect()),
        #[cfg(feature = "fixtures")]
        Some("fixture-terminal") => align52_core::fixture_terminal(args),
        Some("event") => return roles::event(args.collect()),
        Some("event-later") => return roles::event_later(),
        Some("hook") => return roles::hook(args.collect()),
        Some(role @ ("show" | "chosen" | "built" | "read" | "still-true" | "bin" | "note")) => {
            return roles::pages::run(role, args.collect());
        }
        Some("preview") => return roles::preview(args.collect()),
        Some("sandbox") => return roles::sandbox::run(args.collect()),
        Some("move-data") => return move_data(args),
        #[cfg(feature = "fixtures")]
        Some("fixture-agent") => return roles::fixture::run(args.collect()),
        _ => {
            let _ = writeln!(
                io::stderr(),
                "align52: Choose show, chosen, built, read, still-true, bin or note."
            );
            return ExitCode::from(roles::USAGE);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            // `client::start` reports the first line of this.
            let _ = writeln!(io::stderr(), "align52: {why}");
            ExitCode::FAILURE
        }
    }
}

/// `serve --data <folder>`; with the test fixtures also `--idle-ms <ms>`,
/// `--hello-ms <ms>`, `--check-ms <ms>` (each folder check, search for a
/// launch's program and history write waits that long first),
/// `--second-ms <ms>` (how long a second of a dictation's deadline and of
/// a web call's limit lasts),
/// `--fixture-token <64 hex digits>` and `--detect` (detect the fixture
/// agents as it starts, as a normal build detects every agent).
fn serve(mut args: impl Iterator<Item = OsString>) -> Result<(), String> {
    let mut data = None;
    let mut locked = false;
    #[cfg_attr(not(feature = "fixtures"), allow(unused_mut))]
    let mut idle = serve::IDLE;
    #[cfg_attr(not(feature = "fixtures"), allow(unused_mut))]
    let mut hello = serve::HELLO;
    #[cfg(feature = "fixtures")]
    let mut token = None;
    #[cfg(feature = "fixtures")]
    let mut check = std::time::Duration::ZERO;
    #[cfg(feature = "fixtures")]
    let mut second = std::time::Duration::from_secs(1);
    #[cfg_attr(not(feature = "fixtures"), allow(unused_mut))]
    let mut detect = !cfg!(feature = "fixtures");
    while let Some(flag) = args.next() {
        let mut value = || {
            args.next()
                .ok_or(format!("{} needs a value", flag.display()))
        };
        match flag.to_str() {
            Some("--data") => data = Some(PathBuf::from(value()?)),
            // Only `client::admit` passes it: it holds `start.lock` for this core.
            Some("--locked") => locked = true,
            #[cfg(feature = "fixtures")]
            Some("--idle-ms") => idle = ms(value()?)?,
            #[cfg(feature = "fixtures")]
            Some("--hello-ms") => hello = ms(value()?)?,
            #[cfg(feature = "fixtures")]
            Some("--check-ms") => check = ms(value()?)?,
            #[cfg(feature = "fixtures")]
            Some("--second-ms") => second = ms(value()?)?,
            #[cfg(feature = "fixtures")]
            Some("--detect") => detect = true,
            #[cfg(feature = "fixtures")]
            Some("--fixture-token") => {
                let hex = value()?.into_string().unwrap_or_default();
                token = Some(serde_json::from_value(hex.into()).map_err(|e| e.to_string())?);
            }
            _ => return Err(format!("unknown argument {}", flag.display())),
        }
    }
    let data = data.ok_or("serve needs --data <folder>; there is no default")?;
    let opts = Options {
        data,
        idle,
        hello,
        locked,
        #[cfg(feature = "fixtures")]
        token,
        #[cfg(feature = "fixtures")]
        check,
        #[cfg(feature = "fixtures")]
        second,
        detect,
    };
    serve::run(opts).map_err(|e| e.to_string())
}

/// `move-data --from <folder> --data <folder>`: moves a data folder whole
/// (`relocate`) and prints what it did as one line of JSON. Exits 77 when a
/// core runs in the folder or is starting there, having changed nothing.
fn move_data(mut args: impl Iterator<Item = OsString>) -> ExitCode {
    let (mut from, mut to, mut bad) = (None, None, false);
    while let Some(flag) = args.next() {
        match (flag.to_str(), args.next()) {
            (Some("--from"), Some(v)) => from = Some(PathBuf::from(v)),
            (Some("--data"), Some(v)) => to = Some(PathBuf::from(v)),
            _ => bad = true,
        }
    }
    let (Some(from), Some(to), false) = (from, to, bad) else {
        let _ = writeln!(
            io::stderr(),
            "Usage: align52 move-data --from <folder> --data <folder>"
        );
        return ExitCode::from(roles::USAGE);
    };
    match align52_core::relocate::run(&from, &to) {
        Ok(moved) => {
            let _ = writeln!(
                io::stdout(),
                "{}",
                serde_json::to_string(&moved).unwrap_or_default()
            );
            ExitCode::SUCCESS
        }
        Err(align52_core::relocate::Refused::Running) => {
            let _ = writeln!(io::stderr(), "align52: a core runs in {}", from.display());
            ExitCode::from(roles::REFUSED)
        }
        Err(align52_core::relocate::Refused::Failed(why)) => {
            let _ = writeln!(io::stderr(), "align52: {why}");
            ExitCode::from(roles::FAILED)
        }
    }
}

/// A delay given in milliseconds.
#[cfg(feature = "fixtures")]
fn ms(value: OsString) -> Result<std::time::Duration, String> {
    let ms = value.to_str().and_then(|ms| ms.parse().ok());
    let ms = ms.ok_or("a delay is given in milliseconds")?;
    Ok(std::time::Duration::from_millis(ms))
}
