//! `align52 sandbox [--network none|providers|full]` and
//! `align52 sandbox diff [<name>]`:
//!
//! - Asking for a sandbox (`align52 sandbox`) only asks and starts nothing.
//!   The core of the session's token decides whether the request is passed on
//!   (`sandbox::ask`), and its refusal is printed: inside a sandbox that core
//!   is the sandbox's own, which was started with `ALIGN52_SANDBOX=1`, so
//!   nothing given to this command changes its answer.
//! - Reading a sandbox diff (`align52 sandbox diff [<name>]`) lists this
//!   project's ended sandboxes waiting for review, or prints one ended
//!   sandbox's changed files and unified diff (`sandbox::review`). Reading
//!   never keeps or discards; Keep and Discard stay with the person.

use super::{Bound, FAILED, Fail, Flags, UNREACHABLE, USAGE, ended, exit, session, usage};
use align52_proto::{
    AskSandbox, ChangedFile, CloseWhy, Control, Data, FileChange, Frame, ReadSandboxDiff,
    SandboxAsked, SandboxDiffReply, SandboxNetwork, SandboxReviewItem, SandboxReviewNotice, call,
};
use std::ffi::OsString;
use std::io::{self, Write};
use std::process::ExitCode;
use std::time::Duration;

pub const SANDBOX: &str = "align52 sandbox [--network none|providers|full]";
pub const SANDBOX_DIFF: &str = "align52 sandbox diff [<name>]";
/// The command's one line in `align52 --help`: what it does, readable alone.
pub const HELP: &str = "align52 sandbox [--network none|providers|full]: asks the person to open a sandbox for this project with this agent in it; nothing opens until they agree in Align52.";
/// `align52 sandbox diff`'s one line in `align52 --help`.
pub const DIFF_HELP: &str = "align52 sandbox diff [<name>]: lists this project's ended sandboxes waiting for review, or prints one sandbox's changed files and unified diff; Keep and Discard stay with the person.";

/// Stream window granted to the core when streaming a sandbox diff.
const DIFF_CREDIT: u32 = 64 << 10;
/// Time limit for reading a sandbox diff: matches `isolate::LOOK` (60 s) plus margin.
const DIFF_WAIT: Duration = Duration::from_secs(65);

#[derive(Debug, PartialEq, Eq)]
enum Command {
    Ask(AskSandbox),
    Diff(Option<String>),
}

/// The request the arguments describe. Without `--network` the project's
/// own setting is used; with it, that network is for this one sandbox.
/// With leading `diff`, lists waiting sandboxes or reads one by name.
fn parse(args: Vec<OsString>) -> Result<Command, Fail> {
    if args.first().is_some_and(|a| a == "diff") {
        let flags = Flags::parse(args.into_iter().skip(1).collect(), &[])?;
        flags.done()?;
        return match flags.words.as_slice() {
            [] => Ok(Command::Diff(None)),
            [name] if !name.trim().is_empty() => Ok(Command::Diff(Some(name.clone()))),
            _ => Err(usage(&SANDBOX_DIFF["align52 ".len()..])),
        };
    }
    let mut flags = Flags::parse(args, &[])?;
    let network = match flags.take("--network") {
        None => None,
        Some(word) => Some(network(&word)?),
    };
    flags.done()?;
    if !flags.words.is_empty() {
        return Err(usage(&SANDBOX["align52 ".len()..]));
    }
    Ok(Command::Ask(AskSandbox { network }))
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

fn file_status(change: FileChange) -> char {
    match change {
        FileChange::Added => 'A',
        FileChange::Modified => 'M',
        FileChange::Deleted => 'D',
        FileChange::Type => 'T',
    }
}

fn human_bytes(bytes: u64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b < KIB {
        format!("{bytes} B")
    } else if b < MIB {
        format!("{:.1} KiB", b / KIB)
    } else if b < GIB {
        format!("{:.1} MiB", b / MIB)
    } else {
        format!("{:.1} GiB", b / GIB)
    }
}

fn format_list(sandboxes: &[SandboxReviewItem]) -> String {
    if sandboxes.is_empty() {
        return "No sandboxes waiting for review.".into();
    }
    sandboxes
        .iter()
        .map(|s| {
            let files = if s.files == 1 {
                "1 file".into()
            } else {
                format!("{} files", s.files)
            };
            format!(
                "{}\t{}\t{} +{} -{}",
                s.name, s.image, files, s.insertions, s.deletions
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn format_diff(
    oversized: Option<&str>,
    notices: &[SandboxReviewNotice],
    files: &[ChangedFile],
    more: u32,
    diff_bytes: &[u8],
    size: u64,
    cut: bool,
) -> String {
    let mut header = Vec::new();
    for f in files {
        let counts = match (f.insertions, f.deletions) {
            (Some(ins), Some(del)) => format!("+{ins} -{del}"),
            _ => "binary".into(),
        };
        header.push(format!("{}\t{}\t{counts}", file_status(f.change), f.path));
    }
    if more > 0 {
        header.push(format!("... and {more} more files"));
    }
    if let Some(largest) = oversized {
        header.push(format!("Changes exceed 2 GiB. Largest file: {largest}"));
    }
    for notice in notices {
        header.push(format!("Notice: {}: {}", notice.label, notice.path));
    }

    let mut out = header.join("\n");
    if !diff_bytes.is_empty() {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&String::from_utf8_lossy(diff_bytes));
    }
    if cut {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        let shown = diff_bytes.len();
        out.push_str(&format!(
            "Diff cut at {} ({shown} bytes); full diff is {} ({size} bytes).",
            human_bytes(shown as u64),
            human_bytes(size),
        ));
    }
    out
}

fn run_diff(name: Option<String>) -> Result<(), Fail> {
    let _bound = Bound::for_duration(DIFF_WAIT, UNREACHABLE.into());
    let mut client = session("sandbox", Vec::new())?;
    let credit = if name.is_some() { DIFF_CREDIT } else { 0 };
    let reply = match client.call::<call::SessionSandboxDiff>(&ReadSandboxDiff { name, credit }) {
        Ok(Ok(reply)) => reply,
        Ok(Err(e)) => return Err(Fail(FAILED, e.message)),
        Err(e) => return Err(ended(e)),
    };
    let text = match reply {
        SandboxDiffReply::List { sandboxes } => format_list(&sandboxes),
        SandboxDiffReply::Diff {
            sandbox: _,
            oversized,
            notices,
            files,
            more,
            stream,
            size,
            cut,
        } => {
            client.track(&stream, credit, true);
            let mut diff_bytes = Vec::new();
            loop {
                match client.recv().map_err(ended)? {
                    Frame::Data(Data { s, bytes }) if s == stream.s => {
                        diff_bytes.extend_from_slice(&bytes);
                    }
                    Frame::Control(Control::Close(close)) if close.s == stream.s => {
                        if matches!(
                            close.why,
                            Some(CloseWhy::Denied | CloseWhy::Overflow | CloseWhy::Gone)
                        ) {
                            return Err(Fail(
                                FAILED,
                                "The diff stream ended before finishing.".into(),
                            ));
                        }
                        break;
                    }
                    _ => {}
                }
            }
            format_diff(
                oversized.as_deref(),
                &notices,
                &files,
                more,
                &diff_bytes,
                size,
                cut,
            )
        }
    };
    let mut stdout = io::stdout().lock();
    if text.ends_with('\n') {
        stdout.write_all(text.as_bytes())
    } else {
        writeln!(stdout, "{text}")
    }
    .map_err(|e| Fail(FAILED, e.to_string()))
}

pub fn run(args: Vec<OsString>) -> ExitCode {
    if args.len() == 1 && args[0] == "--help" {
        println!("{HELP}");
        println!("{DIFF_HELP}");
        return ExitCode::SUCCESS;
    }
    if args.len() == 2 && args[0] == "diff" && args[1] == "--help" {
        println!("{DIFF_HELP}");
        return ExitCode::SUCCESS;
    }
    exit((|| match parse(args)? {
        Command::Ask(ask) => {
            let _bound = Bound::new(UNREACHABLE.into());
            match session("sandbox", Vec::new())?.call::<call::SessionSandbox>(&ask) {
                Ok(Ok(asked)) => writeln!(io::stdout(), "{}", said(&asked))
                    .map_err(|e| Fail(FAILED, e.to_string())),
                // The core's own sentence: why no sandbox is opened from here.
                Ok(Err(e)) => Err(Fail(FAILED, e.message)),
                Err(e) => Err(ended(e)),
            }
        }
        Command::Diff(name) => run_diff(name),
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
            Ok(Command::Ask(ask)) => ask,
            Ok(other) => panic!("expected ask, got {other:?}"),
            Err(Fail(_, why)) => panic!("{why}"),
        }
    }

    fn diffed(words: &[&str]) -> Option<String> {
        match parse(args(words)) {
            Ok(Command::Diff(name)) => name,
            Ok(other) => panic!("expected diff, got {other:?}"),
            Err(Fail(_, why)) => panic!("{why}"),
        }
    }

    fn refused(words: &[&str]) -> (u8, String) {
        match parse(args(words)) {
            Ok(cmd) => panic!("not refused: {cmd:?}"),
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
    fn sandbox_diff_parses_list_and_single_name_and_refuses_keep_or_discard() {
        assert_eq!(diffed(&["diff"]), None);
        assert_eq!(
            diffed(&["diff", "sandbox-a31c52"]),
            Some("sandbox-a31c52".into())
        );
        assert_eq!(
            refused(&["diff", "sandbox-a31c52", "extra"]),
            (USAGE, "usage: align52 sandbox diff [<name>]".into())
        );
        assert_eq!(
            refused(&["diff", "  "]),
            (USAGE, "usage: align52 sandbox diff [<name>]".into())
        );
        for flag in ["--keep", "--discard", "--project", "--network"] {
            assert_eq!(
                refused(&["diff", flag, "x"]),
                (USAGE, format!("{flag} is not known here"))
            );
        }
        // Keep and discard are never CLI verbs.
        for verb in ["keep", "discard", "settle"] {
            assert_eq!(refused(&[verb, "sandbox-a31c52"]).0, USAGE);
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

    #[test]
    fn list_and_diff_formatting_cover_counts_notices_and_cut_line() {
        assert_eq!(format_list(&[]), "No sandboxes waiting for review.");
        let list = format_list(&[
            SandboxReviewItem {
                name: "sandbox-a31c52".into(),
                image: "node:22-bookworm".into(),
                network: SandboxNetwork::Providers,
                files: 1,
                insertions: 1,
                deletions: 1,
            },
            SandboxReviewItem {
                name: "sandbox-b72e10".into(),
                image: "debian:bookworm".into(),
                network: SandboxNetwork::None,
                files: 3,
                insertions: 14,
                deletions: 2,
            },
        ]);
        assert_eq!(
            list,
            "sandbox-a31c52\tnode:22-bookworm\t1 file +1 -1\nsandbox-b72e10\tdebian:bookworm\t3 files +14 -2"
        );

        let full = format_diff(
            None,
            &[SandboxReviewNotice {
                path: "src/run.sh".into(),
                label: "Made executable".into(),
            }],
            &[
                ChangedFile {
                    path: "src/laps.ts".into(),
                    change: FileChange::Modified,
                    insertions: Some(1),
                    deletions: Some(1),
                },
                ChangedFile {
                    path: "logo.png".into(),
                    change: FileChange::Added,
                    insertions: None,
                    deletions: None,
                },
            ],
            0,
            b"diff --git a/src/laps.ts b/src/laps.ts\n-  return laps.length + 1;\n+  return laps.length;\n",
            91,
            false,
        );
        assert_eq!(
            full,
            "M\tsrc/laps.ts\t+1 -1\nA\tlogo.png\tbinary\nNotice: Made executable: src/run.sh\n\ndiff --git a/src/laps.ts b/src/laps.ts\n-  return laps.length + 1;\n+  return laps.length;\n"
        );

        let cut = format_diff(
            None,
            &[],
            &[ChangedFile {
                path: "big.txt".into(),
                change: FileChange::Added,
                insertions: Some(100_000),
                deletions: Some(0),
            }],
            0,
            b"diff --git a/big.txt b/big.txt\n+partial",
            5 * 1024 * 1024,
            true,
        );
        assert_eq!(
            cut.lines().last().unwrap(),
            "Diff cut at 39 B (39 bytes); full diff is 5.0 MiB (5242880 bytes)."
        );
    }
}
