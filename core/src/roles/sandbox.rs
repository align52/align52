//! `align52 sandbox [--network none|providers|full]`: an agent a person runs
//! outside a sandbox asks Align52 to open a sandbox session for its
//! session's project, with its own agent (design/agent-setup/NOTES.md §7).
//!
//! The command only asks, and starts nothing. The core of the session's
//! token decides whether the request is passed on (`sandbox::ask`), and its
//! refusal is printed: inside a sandbox that core is the sandbox's own, which
//! was started with `ALIGN52_SANDBOX=1`, so nothing given to this command
//! changes its answer. The window that shows the session then asks the
//! person, and the sandbox opens only when they agree there.

use super::{Bound, FAILED, Fail, Flags, UNREACHABLE, USAGE, ended, exit, session, usage};
use align52_proto::{AskSandbox, SandboxAsked, SandboxNetwork, call};
use std::ffi::OsString;
use std::io::{self, Write};
use std::process::ExitCode;

pub const SANDBOX: &str = "align52 sandbox [--network none|providers|full]";
/// The command's one line in `align52 --help`: what it does, readable alone.
pub const HELP: &str = "align52 sandbox [--network none|providers|full]: asks the person to open a sandbox for this project with this agent in it; nothing opens until they agree in Align52.";

/// The request the arguments describe. Without `--network` the project's
/// own setting is used; with it, that network is for this one sandbox.
fn parse(args: Vec<OsString>) -> Result<AskSandbox, Fail> {
    let mut flags = Flags::parse(args, &[])?;
    let network = match flags.take("--network") {
        None => None,
        Some(word) => Some(network(&word)?),
    };
    flags.done()?;
    if !flags.words.is_empty() {
        return Err(usage(&SANDBOX["align52 ".len()..]));
    }
    Ok(AskSandbox { network })
}

fn network(word: &str) -> Result<SandboxNetwork, Fail> {
    (SandboxNetwork::ALL.iter().copied())
        .find(|n| n.as_str() == word)
        .ok_or_else(|| {
            Fail(
                USAGE,
                format!("{word} is not a sandbox network. Choose none, providers or full."),
            )
        })
}

/// What the command says once the request was passed on: nothing is open
/// yet, and it waits for the person, who answers in Align52.
fn said(asked: &SandboxAsked) -> String {
    let reach = match asked.network {
        SandboxNetwork::None => "no network",
        SandboxNetwork::Providers => "model providers only",
        SandboxNetwork::Full => "full network",
    };
    format!(
        "Asked Align52 for a sandbox for {} with {reach}. It opens when the person agrees in Align52.",
        asked.project
    )
}

pub fn run(args: Vec<OsString>) -> ExitCode {
    if args.len() == 1 && args[0] == "--help" {
        println!("{HELP}");
        return ExitCode::SUCCESS;
    }
    exit((|| {
        let ask = parse(args)?;
        let _bound = Bound::new(UNREACHABLE.into());
        match session("sandbox", Vec::new())?.call::<call::SessionSandbox>(&ask) {
            Ok(Ok(asked)) => {
                writeln!(io::stdout(), "{}", said(&asked)).map_err(|e| Fail(FAILED, e.to_string()))
            }
            // The core's own sentence: why no sandbox is opened from here.
            Ok(Err(e)) => Err(Fail(FAILED, e.message)),
            Err(e) => Err(ended(e)),
        }
    })())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(words: &[&str]) -> Vec<OsString> {
        words.iter().map(Into::into).collect()
    }

    fn asked(words: &[&str]) -> AskSandbox {
        match parse(args(words)) {
            Ok(ask) => ask,
            Err(Fail(_, why)) => panic!("{why}"),
        }
    }

    fn refused(words: &[&str]) -> (u8, String) {
        match parse(args(words)) {
            Ok(ask) => panic!("not refused: {ask:?}"),
            Err(Fail(code, why)) => (code, why),
        }
    }

    #[test]
    fn the_command_asks_for_the_projects_network_or_names_one() {
        assert_eq!(asked(&[]), AskSandbox { network: None });
        for (word, network) in [
            ("none", SandboxNetwork::None),
            ("providers", SandboxNetwork::Providers),
            ("full", SandboxNetwork::Full),
        ] {
            assert_eq!(asked(&["--network", word]).network, Some(network));
        }
    }

    #[test]
    fn an_unknown_network_a_stray_word_and_an_unknown_flag_are_refused_in_sentences() {
        assert_eq!(
            refused(&["--network", "everything"]),
            (
                USAGE,
                "everything is not a sandbox network. Choose none, providers or full.".into()
            )
        );
        // Its words are exact: no other spelling widens a sandbox.
        assert_eq!(refused(&["--network", "Full"]).0, USAGE);
        assert_eq!(refused(&["--network", ""]).0, USAGE);
        assert_eq!(
            refused(&["--network"]),
            (USAGE, "--network needs a value".into())
        );
        assert_eq!(
            refused(&["web-shop"]),
            (
                USAGE,
                "usage: align52 sandbox [--network none|providers|full]".into()
            )
        );
        // Nothing given here says where the command runs or which image it gets.
        for flag in ["--image", "--inside", "--project", "--agent"] {
            assert_eq!(
                refused(&[flag, "x"]),
                (USAGE, format!("{flag} is not known here"))
            );
        }
    }

    #[test]
    fn the_answer_names_the_project_and_what_the_sandbox_reaches() {
        let passed = |network| SandboxAsked {
            project: "web-shop".into(),
            network,
        };
        // It says that nothing opened yet, and who it waits for.
        assert_eq!(
            said(&passed(SandboxNetwork::None)),
            "Asked Align52 for a sandbox for web-shop with no network. It opens when the person agrees in Align52."
        );
        assert_eq!(
            said(&passed(SandboxNetwork::Providers)),
            "Asked Align52 for a sandbox for web-shop with model providers only. It opens when the person agrees in Align52."
        );
        assert_eq!(
            said(&passed(SandboxNetwork::Full)),
            "Asked Align52 for a sandbox for web-shop with full network. It opens when the person agrees in Align52."
        );
    }
}
