//! A program of the system run to its end within bounds: its input given
//! whole, its output kept up to a limit, its time limited, and stoppable
//! from another thread. The web calls (`http.rs`) and the credential tools
//! (`secrets.rs`) run so. It blocks, so the core calls it on a thread of
//! its own; the program is ended whenever it is not waited for any more.

use std::io::{ErrorKind, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

/// Most bytes kept of what a program says beside its output.
const MAX_ERR: u64 = 64 << 10;

/// What ends the wait for a program.
pub enum Signal {
    /// Everything it printed on standard output.
    Out(Vec<u8>),
    /// The retained diagnostics after the standard error pipe closed.
    Diagnostics(String),
    /// Nobody wants its output any more.
    Stop,
}

/// Both ends of the channel a run waits on. Whoever keeps a copy of the
/// sender can stop the run, before it began too.
pub type Wait = (Sender<Signal>, Receiver<Signal>);

/// A program that ran to its end.
pub struct Ran {
    /// None when a signal ended it.
    pub code: Option<i32>,
    pub out: Vec<u8>,
    /// What it said on standard error.
    pub err: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Failed {
    /// The system has no such program.
    Missing,
    /// It could not be started.
    Start(String),
    /// It did not end within its time.
    Slow,
    /// It was stopped.
    Stopped,
    /// It printed more than was asked for.
    Large,
}

/// Runs `command` with `input` on its standard input and returns once it
/// ended, with at most `most` bytes of output. After `limit`, or on a
/// [`Signal::Stop`], it is ended at once.
pub fn run(
    mut command: Command,
    input: Vec<u8>,
    limit: Duration,
    most: usize,
    (hear, heard): Wait,
) -> Result<Ran, Failed> {
    let deadline = Instant::now() + limit;
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let piped = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut child, tree) = crate::sys::Tree::spawn(piped).map_err(|e| match e.kind() {
        ErrorKind::NotFound => Failed::Missing,
        _ => Failed::Start(e.to_string()),
    })?;
    let (stdin, out, err) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    // Written beside the reading, so a program that prints before it has
    // read everything never stops both. The input can hold a key (a
    // credential tool's, curl's configuration): it is overwritten once sent.
    std::thread::spawn(move || {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(&input);
        }
        crate::wiped::wipe(input);
    });
    let diagnostics = hear.clone();
    std::thread::spawn(move || {
        // Room for a short answer from the start, so that reading a key
        // leaves no outgrown copy of it behind.
        let mut printed = Vec::with_capacity(most.min(4096) + 1);
        if let Some(out) = out {
            let _ = out.take(most as u64 + 1).read_to_end(&mut printed);
        }
        let _ = hear.send(Signal::Out(printed));
    });
    std::thread::spawn(move || {
        let mut said = Vec::new();
        if let Some(mut err) = err {
            let _ = err.by_ref().take(MAX_ERR).read_to_end(&mut said);
            // A full diagnostic buffer must not close the child's pipe.
            let _ = std::io::copy(&mut err, &mut std::io::sink());
        }
        let _ = diagnostics.send(Signal::Diagnostics(
            String::from_utf8_lossy(&said).into_owned(),
        ));
    });
    let (mut out, mut err) = (None, None);
    while out.is_none() || err.is_none() {
        match heard.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Signal::Out(bytes)) if bytes.len() <= most => {
                out = Some(bytes);
                Ok(())
            }
            Ok(Signal::Diagnostics(text)) => {
                err = Some(text);
                Ok(())
            }
            Ok(Signal::Out(_)) => Err(Failed::Large),
            Ok(Signal::Stop) | Err(RecvTimeoutError::Disconnected) => Err(Failed::Stopped),
            Err(RecvTimeoutError::Timeout) => Err(Failed::Slow),
        }
        .inspect_err(|_| end(&mut child, &tree))?;
    }
    // Its output ended, so it is about to: its code is waited for.
    let code = loop {
        if matches!(heard.try_recv(), Ok(Signal::Stop)) {
            end(&mut child, &tree);
            return Err(Failed::Stopped);
        }
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(2)),
            _ => {
                end(&mut child, &tree);
                return Err(Failed::Slow);
            }
        }
    };
    Ok(Ran {
        code,
        out: out.unwrap(),
        err: err.unwrap(),
    })
}

/// Ends the program and, on Windows, what it started.
fn end(child: &mut Child, tree: &crate::sys::Tree) {
    #[cfg(unix)]
    crate::sys::signal_group(child.id(), true);
    tree.kill();
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn verbose_diagnostics_leave_the_command_running_to_its_normal_exit() {
        let mut child = Command::new("/bin/sh");
        child.args([
            "-c",
            "dd if=/dev/zero bs=4096 count=128 >&2 2>/dev/null && printf finished",
        ]);
        let result = run(child, vec![], Duration::from_secs(5), 128, mpsc::channel()).unwrap();
        assert_eq!(result.code, Some(0));
        assert_eq!(result.out, b"finished");
        assert_eq!(result.err.len(), MAX_ERR as usize);
    }

    #[test]
    fn a_cancel_after_stdout_closes_still_stops_the_child() {
        let (send, recv) = mpsc::channel();
        let stop = send.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            let _ = stop.send(Signal::Stop);
        });
        let mut child = Command::new("/bin/sh");
        child.args(["-c", "exec 1>&-; exec sleep 2"]);
        let ran = run(child, vec![], Duration::from_secs(4), 1, (send, recv));
        assert!(matches!(ran, Err(Failed::Stopped)));
    }

    #[test]
    fn a_descendant_holding_stderr_cannot_extend_the_deadline() {
        let mut child = Command::new("/bin/sh");
        child.args(["-c", "sleep 2 >/dev/null & exit 0"]);
        let result = run(
            child,
            vec![],
            Duration::from_millis(200),
            16,
            mpsc::channel(),
        );
        assert!(matches!(result, Err(Failed::Slow)));
    }
}
