//! `remote.remove`: Align52 taken off the environment this core serves (the calls' table offers it only to a core
//! that serves an environment). Without `apply` it says what would go and what stays; with it, the sessions end, the
//! core's own entries go, and the core ends once the answer is written. What goes is decided by `remove.sh`: only
//! entries the core made, each named there, no link followed, and no worktree with work kept nowhere else.
use crate::calls::{Cx, off_thread};
use align52_proto::{
    Code, Control, Error, When,
    call::{self, Call as _},
    remote::{Removal, Remove},
};
use std::path::Path;

const SCRIPT: &str = include_str!("remove.sh");

pub(crate) fn call(cx: &mut Cx, args: Remove) -> Option<Control> {
    let terminals = cx.core.terminals();
    let set = cx.core.terminals.identity();
    if args.apply {
        if args.expected_terminal_set.as_deref() != Some(set.as_str()) {
            let changed = "The running sessions changed. Look at what is removed again.";
            return Some(call::RemoteRemove::reply(
                cx.id,
                Err(Error::new(Code::Conflict, changed)),
            ));
        }
        crate::terminal::stop_all(cx.core);
    }
    let data = cx.core.terminals.data().to_owned();
    let apply = args.apply;
    off_thread::<call::RemoteRemove, _>(
        cx,
        move || run(&data, apply),
        move |core, found| {
            // Once applied the sessions were ended and nothing more is written to the data folder, so this core ends
            // whatever the removal managed; the next connection starts afresh.
            if apply {
                core.retire = Some(When::Now);
                core.events.notify_one();
            }
            let found = found?;
            Ok(Removal {
                applied: apply,
                terminals,
                terminal_set: Some(set),
                ..found
            })
        },
    )
}

fn run(data: &Path, apply: bool) -> Result<Removal, Error> {
    let failed = |why: &str| Error::new(Code::Failed, why);
    let out = std::process::Command::new("sh")
        .args([
            "-c",
            SCRIPT,
            "align52-remove",
            if apply { "apply" } else { "list" },
        ])
        .arg(data)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|_| failed("The environment could not run its removal."))?;
    match out.status.code() {
        Some(0) => Ok(parse(&String::from_utf8_lossy(&out.stdout))),
        Some(64 | 65) => Err(failed(
            "Align52 removes itself only from the folder its start made, and not when that folder is a link.",
        )),
        _ => Err(failed(
            "The environment could not finish its removal. Look at what is left before trying again.",
        )),
    }
}

/// The script's lines, one path each: GO or GONE goes, KEEP is a worktree with work, STAY or LEFT stays.
fn parse(text: &str) -> Removal {
    let mut found = Removal::default();
    for line in text.lines() {
        let Some((what, path)) = line.split_once(' ') else {
            continue;
        };
        let into = match what {
            "GO" | "GONE" => &mut found.remove,
            "KEEP" => &mut found.keep,
            "STAY" | "LEFT" => &mut found.left,
            _ => continue,
        };
        into.push(path.to_owned());
    }
    found
}

#[cfg(test)]
mod tests {
    /// A terminal that ends during or after the removal would write its history and make the data folder again.
    #[test]
    fn once_align52_is_being_removed_no_history_is_written_and_nothing_starts() {
        let dir = tempfile::tempdir().unwrap();
        let mut terminals = crate::terminal::Terminals::new(dir.path()).unwrap();
        let id = align52_proto::TerminalId::mint();
        assert!(terminals.history_to_write(id).is_some());
        terminals.removing();
        assert_eq!(terminals.history_to_write(id), None);
        assert!(terminals.is_closing());
    }

    #[test]
    fn the_scripts_lines_become_what_goes_what_is_kept_and_what_stays() {
        let found = super::parse(
            "GONE /h/.local/share/align52/bin\nKEEP /h/.local/share/align52/worktrees/0123456789ab\n\
             STAY /h/.local/share/align52/notes.txt\nLEFT /h/.local/share/align52/core.db\nnoise\n",
        );
        assert_eq!(found.remove, ["/h/.local/share/align52/bin"]);
        assert_eq!(
            found.keep,
            ["/h/.local/share/align52/worktrees/0123456789ab"]
        );
        assert_eq!(
            found.left,
            [
                "/h/.local/share/align52/notes.txt",
                "/h/.local/share/align52/core.db"
            ]
        );
    }
}
