//! Package 0 (“The contract”): the real CLI and socket speak the same
//! contract that the checked-in samples give the parallel workers.

mod common;

use align52_proto::{Auth, Code, Outcome, Secret, VERSION, Versions};
use common::{Core, EXE, Folder, raw};
use serde_json::json;
use std::process::Command;

#[test]
fn version_flag_prints_the_app_version_without_a_project_or_session() {
    let folder = Folder::new("tt-command-version");
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../../host/tauri.conf.json")).unwrap();
    let expected = option_env!("ALIGN52_BUILD")
        .and_then(|b| b.split('+').next())
        .or(option_env!("ALIGN52_VERSION"))
        .unwrap_or_else(|| conf["version"].as_str().unwrap());
    for flag in ["--version", "-V"] {
        let output = Command::new(EXE)
            .arg(flag)
            .current_dir(&folder.0)
            .env("HOME", &folder.0)
            .env_remove("ALIGN52_SOCKET")
            .env_remove("ALIGN52_TOKEN")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{flag}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty(), "{flag}");
        assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), expected);
    }
    assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 0);
}
#[test]
fn discovery_names_the_seven_page_commands_and_sandbox() {
    use align52_core::roles::pages::{BIN, BUILT, CHOSEN, HELP_NOTE, NOTE, READ, SHOW, STILL};
    use align52_core::roles::sandbox::{DIFF_HELP as SANDBOX_DIFF, HELP as SANDBOX};
    let all = format!(
        "{SHOW}\n{CHOSEN}\n{BUILT}\n{READ}\n{STILL}\n{BIN}\n{NOTE}\n{HELP_NOTE}\n{SANDBOX}\n{SANDBOX_DIFF}\n"
    );
    for args in [vec![], vec!["--help"], vec!["help"]] {
        let out = Command::new(EXE)
            .args(args)
            .env_remove("ALIGN52_TOKEN")
            .env_remove("ALIGN52_PAGES_EXE")
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout, all.as_bytes());
        assert!(out.stderr.is_empty());
    }
    for usage in [SHOW, CHOSEN, BUILT, READ, STILL, BIN, NOTE] {
        let verb = usage.split_whitespace().nth(1).unwrap();
        let out = Command::new(EXE).args([verb, "--help"]).output().unwrap();
        assert_eq!(out.stdout, format!("{usage}\n").as_bytes());
        assert!(out.status.success());
    }
    let out = Command::new(EXE)
        .args(["sandbox", "--help"])
        .output()
        .unwrap();
    assert_eq!(
        out.stdout,
        format!("{SANDBOX}\n{SANDBOX_DIFF}\n").as_bytes()
    );
    assert!(out.status.success());
    let out = Command::new(EXE)
        .args(["sandbox", "diff", "--help"])
        .output()
        .unwrap();
    assert_eq!(out.stdout, format!("{SANDBOX_DIFF}\n").as_bytes());
    assert!(out.status.success());
    for verb in [
        "ask",
        "project",
        "package",
        "message",
        "review-driver",
        "unknown",
    ] {
        let out = Command::new(EXE).arg(verb).output().unwrap();
        assert_eq!(out.status.code(), Some(64));
        assert_eq!(
            out.stderr,
            b"align52: Choose show, chosen, built, read, still-true, bin or note.\n"
        );
    }
}
#[path = "../src/plan/pages_run/wire_test.rs"]
mod cell_wire;

#[test]
fn cli_resolves_short_page_and_piece_names_and_lists_ambiguous_addresses() {
    let dir = Folder::new("short-address");
    std::fs::create_dir_all(dir.0.join(".align52/project")).unwrap();
    std::fs::write(
        dir.0.join("note.md"),
        "# Timer design\n## States\nA paused timer.",
    )
    .unwrap();
    let run = |args: &[&str]| {
        Command::new(EXE)
            .args(args)
            .current_dir(&dir.0)
            .env_remove("ALIGN52_SOCKET")
            .env_remove("ALIGN52_TOKEN")
            .output()
            .unwrap()
    };
    for area in ["timer", "clock"] {
        assert!(
            run(&["show", "note.md", "--in", area, "--as", "pause-resume"])
                .status
                .success()
        );
        for (short, full) in [
            ("pause-resume", "timer/pause-resume"),
            ("states", "timer/pause-resume/states"),
        ] {
            for args in [
                &["read", short][..],
                &["chosen", short, "Use states"][..],
                &["built", short][..],
                &["still-true", short][..],
            ] {
                let out = run(args);
                if area == "timer" {
                    // After `built` on `pause-resume`, `chosen` on `states` hits Truth, so renew first.
                    if args[0] == "chosen" && short == "states" {
                        assert_eq!(out.status.code(), Some(1));
                        assert!(String::from_utf8_lossy(&out.stderr).contains(full));
                        continue;
                    }
                    assert!(
                        out.status.success(),
                        "{args:?}: {}",
                        String::from_utf8_lossy(&out.stderr)
                    );
                    assert!(String::from_utf8_lossy(&out.stdout).contains(full));
                } else {
                    assert_eq!(out.status.code(), Some(1));
                    let other = full.replacen("timer/", "clock/", 1);
                    assert_eq!(
                        String::from_utf8_lossy(&out.stderr),
                        format!(
                            "align52: Several pages or pieces named {short}. Use a full address: {other}, {full}.\n"
                        )
                    );
                }
            }
        }
    }
}
