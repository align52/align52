//! `align52 fixture-agent`: the scripted stand-in agent of the tests (design
//! §13), in a build with the test fixtures only. It behaves as a real agent
//! does in any terminal, on every system, with no shell script: it reports
//! through its hooks, which a launch or a shim attaches as `--hook <exe>`,
//! by running `<exe> hook fixture` with the payload on standard input.
//!
//! `align52 fixture-agent [--hook EXE] [STEP]...`, or the same program named
//! `fixture-agent` as the core launches it, first prints `fixture-agent` and
//! its arguments, then runs the steps in order; with none among its
//! arguments, it reads them one per line from standard input. Other
//! arguments, an agent's flags and subcommands, are ignored.
//!
//! | Step | Does |
//! | --- | --- |
//! | `print:TEXT` | prints the text |
//! | `keep:PATH` | writes everything on its standard input to the file at `PATH` in its working folder, and prints `kept:` and the path |
//! | `script:PATH` | runs the steps the file at `PATH` in its working folder holds, one per line, before any that follow; without the file it prints `error:` and why, and exits with 1 |
//! | `write:PATH:TEXT` | writes the text, `\n` in it a line break, to the file at `PATH` in its working folder, making its folders; prints `wrote:` and the path |
//! | `event:KIND[:TEXT]` | reports the event, the text in the field its kind has; `\n` in it is a line break |
//! | `plan-hook:JSON` | reports a tool or stop through the session hook and prints its answer |
//! | `report:JSON` | submits a package report for this worker |
//! | `ask:PROMPT` | asks through a hook that waits, and prints `answer:` and what it printed |
//! | `wait` | reads a line of standard input and prints `read:` and the line |
//! | `pin:PLACE:WORDS` | pins the words through the project CLI and prints the resulting key |
//! | `point:PLACE:SENTENCE` | points from the current task; `last-pin` uses its last returned key |
//! | `sleep:MS` | sleeps |
//! | `nohup` | ignores hang-up from then on |
//! | `detach:MS` | prints `detaching`, lets go of its terminal (its standard input, output and error become the null device) and sleeps; Mac and Linux |
//! | `stall:MS` | makes its terminal raw, so input it does not read fills the terminal, then prints `stalling`, sleeps and exits with 0, having read none; exits with 1 if `stty` cannot make it raw (Mac and Linux) |
//! | `query` | asks its terminal what it is, where the cursor is and its two colors, as a program that waits for the answers does, and prints `answered:` and the answers, escaped (Mac and Linux) |
//! | `emit:TEXT` | writes the text as it is, with no line break of its own; `\e` in it is ESC, `\a` BEL, `\r` and `\n` themselves: the modes an agent sets, and what it asks its terminal without waiting for the answer |
//! | `raw` | makes its terminal raw with no echo, as a full-screen agent does, and leaves it so (Mac and Linux) |
//! | `exit:CODE` | exits with the code; after the last step it exits with 0 |
//!
//! A line of standard input that is no step, or that was pasted as a
//! terminal pastes (bracketed paste), is a prompt, as one typed into a real
//! agent: it prints `prompt:` and the text and reports `turn_started` with
//! it. Lines read by `wait` lose their paste brackets too.
//!
//! Without a hook, as when it runs unobserved, `event` and `ask` do nothing.

use std::ffi::{OsStr, OsString};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use serde_json::{Value, json};

/// The test agent's name: its shim and `align52 hook fixture`.
pub const AGENT: &str = "fixture";
/// The program the core launches for it: this binary under that name.
pub const PROGRAM: &str = "fixture-agent";
/// Set by a shim on the agent it runs: the program named [`AGENT`] that sees
/// it is the agent itself, not another shim.
pub const REAL: &str = "ALIGN52_FIXTURE_AGENT";
/// Set by a test: a shim takes pipes for a terminal a person types in.
pub const TTY: &str = "ALIGN52_FIXTURE_TTY";

const STEPS: &[&str] = &[
    "print",
    "event",
    "ask",
    "wait",
    "sleep",
    "nohup",
    "detach",
    "stall",
    "query",
    "write",
    "exit",
    "keep",
    "script",
    "env",
    "present",
    "emit",
    "raw",
    "startup-gate",
    "pin",
    "join",
    "read",
    "point",
    "plan-hook",
    "board-project",
    "board-hook",
    "report",
    "project-cli",
    "usage",
];
/// What `query` asks: primary and secondary device attributes, the cursor
/// position, and the foreground and background colors, one ended with ST
/// and one with BEL.
const QUERIES: &str = "\x1b[c\x1b[>c\x1b[6n\x1b]10;?\x1b\\\x1b]11;?\x07";
const PASTED: (&str, &str) = ("\x1b[200~", "\x1b[201~");

/// Whether this program runs as [`PROGRAM`].
pub fn named(program: &OsStr) -> bool {
    Path::new(program).file_stem() == Some(OsStr::new(PROGRAM))
}

pub fn run(args: Vec<OsString>) -> ExitCode {
    let mut args: Vec<String> = (args.iter())
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let mut instructions = String::new();
    if let Some(at) = args.iter().position(|arg| arg == "--instructions")
        && at + 1 < args.len()
    {
        instructions = args.remove(at + 1);
        args.remove(at);
        if let Some(message) = args.last() {
            println!("{message}");
        }
        println!("fixture-agent");
    } else {
        println!("fixture-agent {}", args.join(" "));
    }
    let mut hook = None;
    let mut steps = Vec::new();
    let resumed = args.iter().any(|a| a == "--resume");
    let mut given = args.into_iter();
    while let Some(arg) = given.next() {
        match arg.as_str() {
            "--hook" => hook = given.next().map(PathBuf::from),
            step if STEPS.contains(&step.split(':').next().unwrap_or_default()) => steps.push(arg),
            _ => {}
        }
    }
    if let Some((_, details)) =
        instructions.split_once("\n\nTask details (follow the person’s message if these differ)\n")
        && STEPS.contains(&details.split(':').next().unwrap_or_default())
    {
        steps.push(details.to_owned());
    }
    if resumed && let Some(hook) = &hook {
        hooked(hook, &said("ready", "", 0));
    }
    let mut input = io::stdin().lock();
    let scripted = !steps.is_empty();
    let mut steps = std::collections::VecDeque::from(steps);
    let mut asked = 0;
    let mut pasting: Option<Vec<String>> = None;
    loop {
        let step = match scripted {
            true => steps.pop_front(),
            false => line(&mut input),
        };
        let Some(step) = step else {
            return ExitCode::SUCCESS;
        };
        if !scripted && (pasting.is_some() || step.starts_with(PASTED.0)) {
            let trimmed = step.trim_end_matches('\r');
            let body = if pasting.is_none() {
                trimmed.strip_prefix(PASTED.0).unwrap_or(trimmed)
            } else {
                trimmed
            };
            let (body, ended) = match body.strip_suffix(PASTED.1) {
                Some(b) => (b, true),
                None => (body, false),
            };
            if !body.is_empty() {
                println!("prompt:{body}");
                let _ = io::stdout().flush();
            }
            let buf = pasting.get_or_insert_with(Vec::new);
            buf.push(body.to_owned());
            if ended {
                asked += 1;
                let whole = pasting.take().unwrap_or_default().join("\n");
                if !whole.trim().is_empty()
                    && let Some(hook) = &hook
                {
                    hooked(hook, &said("turn_started", &whole, asked));
                }
            }
            continue;
        }
        let (verb, rest) = step.split_once(':').unwrap_or((step.as_str(), ""));
        asked += 1;
        // Pasted, or with its brackets taken by a Windows console.
        let prompt = pasted(&step).or((!scripted && !STEPS.contains(&verb)).then_some(&*step));
        if let Some(prompt) = prompt.filter(|p| !p.is_empty()) {
            println!("prompt:{prompt}");
            if let Some(hook) = &hook {
                hooked(hook, &said("turn_started", prompt, asked));
            }
            let _ = io::stdout().flush();
            continue;
        }
        match verb {
            "print" => println!("{rest}"),
            // A variable of its environment, as its run was given it.
            "present" => println!("variable present: {}", std::env::var_os(rest).is_some()),
            "env" => println!("{rest}={}", std::env::var(rest).unwrap_or_default()),
            "write" => {
                let (path, text) = rest.split_once(':').unwrap_or((rest, ""));
                let path = Path::new(path);
                let folder = path.parent().filter(|p| !p.as_os_str().is_empty());
                let made = folder.map_or(Ok(()), std::fs::create_dir_all);
                match made.and_then(|()| std::fs::write(path, text.replace("\\n", "\n"))) {
                    Ok(()) => println!("wrote:{}", path.display()),
                    Err(e) => println!("not written:{e}"),
                }
            }
            "board-project" => {
                let mut client = super::session("fixture-agent", vec![])
                    .unwrap_or_else(|_| panic!("missing fixture session"));
                let project_id = serde_json::from_value(serde_json::json!(rest)).unwrap();
                let args = align52_proto::ListPages {
                    project_id: Some(project_id),
                    since: None,
                    cursor: None,
                };
                match client
                    .call::<align52_proto::call::PagesList>(&args)
                    .unwrap()
                {
                    Err(e) if e.code == align52_proto::Code::Denied => {
                        println!("Another project was refused.")
                    }
                    _ => panic!("The session should not read another project."),
                }
            }
            "board-hook" => {
                let mut client = super::session("fixture-agent", vec![])
                    .unwrap_or_else(|_| panic!("missing fixture session"));
                let hook = match rest {
                    "begin" => align52_proto::PageHook::PageBegin,
                    "end" => align52_proto::PageHook::PageEnd { quiet: false },
                    "writes" => align52_proto::PageHook::PageWrites {
                        cwd: None,
                        paths: vec!["inferred.rs".into()],
                    },
                    _ => panic!("unknown fixture hook"),
                };
                let response = client
                    .call::<align52_proto::call::SessionPageHook>(&hook)
                    .unwrap()
                    .unwrap();
                println!("Board hook: {}", response.context.unwrap_or_default());
            }
            "usage" => {
                let mut client = super::session("fixture-agent", vec![])
                    .unwrap_or_else(|e| panic!("fixture session: {}", e.1));
                let usage = serde_json::from_str(rest).expect("fixture token reading");
                client
                    .call::<align52_proto::call::SessionUsage>(&usage)
                    .unwrap()
                    .unwrap();
                println!("usage accepted:{}", usage.used);
            }
            "event" => {
                let (kind, text) = rest.split_once(':').unwrap_or((rest, ""));
                if let Some(hook) = &hook {
                    let payload = said(kind, text, asked);
                    hooked(hook, &payload);
                }
            }
            "ask" => {
                if let Some(hook) = &hook {
                    let mut payload = said("question", rest, asked);
                    payload["wait"] = true.into();
                    let (code, out) = hooked(hook, &payload);
                    match code {
                        Some(0) => println!("answer:{}", out.trim_end()),
                        code => println!("no answer:{}", code.unwrap_or(-1)),
                    }
                }
            }
            "keep" => {
                let mut all = Vec::new();
                let _ = io::Read::read_to_end(&mut input, &mut all);
                match std::fs::write(rest, all) {
                    Ok(()) => println!("kept:{rest}"),
                    Err(e) => println!("not kept:{e}"),
                }
            }
            "script" => match std::fs::read_to_string(rest) {
                Ok(script) => script
                    .lines()
                    .rev()
                    .for_each(|step| steps.push_front(step.to_owned())),
                Err(e) => {
                    println!("error:no steps in {rest}: {e}");
                    return ExitCode::FAILURE;
                }
            },
            "wait" => {
                let line = line(&mut input).unwrap_or_default();
                println!("read:{}", pasted(&line).unwrap_or(&line));
            }
            "sleep" => std::thread::sleep(Duration::from_millis(rest.parse().unwrap_or(0))),
            "nohup" => crate::sys::ignore_hangup(),
            "stall" => {
                // Raw before it says so: a terminal still in its line mode
                // takes whatever is written to it and drops what it has no
                // room for, so nothing would stay unwritten.
                let raw = Command::new("stty").args(["raw", "-echo"]).status();
                if !raw.is_ok_and(|status| status.success()) {
                    eprintln!("fixture-agent: stty could not make the terminal raw");
                    return ExitCode::FAILURE;
                }
                println!("stalling");
                let _ = io::stdout().flush();
                std::thread::sleep(Duration::from_millis(rest.parse().unwrap_or(0)));
                return ExitCode::SUCCESS;
            }
            "detach" => {
                println!("detaching");
                let _ = io::stdout().flush();
                crate::sys::let_go();
                std::thread::sleep(Duration::from_millis(rest.parse().unwrap_or(0)));
            }
            "query" => println!("answered:{}", query(&mut input).escape_ascii()),
            "emit" => {
                let text = (rest.replace("\\e", "\x1b").replace("\\a", "\x07"))
                    .replace("\\r", "\r")
                    .replace("\\n", "\n");
                print!("{text}");
            }
            #[cfg(unix)]
            "startup-gate" => {
                let Some(exe) = &hook else {
                    return ExitCode::FAILURE;
                };
                let dir = Path::new(rest);
                let tty = Command::new("tty")
                    .stdin(Stdio::inherit())
                    .output()
                    .unwrap();
                let tty = String::from_utf8(tty.stdout).unwrap();
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    std::fs::metadata(tty.trim()).unwrap().permissions().mode() & 0o777,
                    0o600
                );
                let raw = Command::new("stty")
                    .args(["raw", "-echo", "min", "0", "time", "0"])
                    .status();
                if !raw.is_ok_and(|s| s.success()) {
                    return ExitCode::FAILURE;
                }
                print!(
                    "\x1b[2J\x1b[HDo you trust the files in this folder?\r\n> 1. Yes\r\n  2. No"
                );
                io::stdout().flush().unwrap();
                for (gate, observation) in [
                    ("send-ready", "before-ready"),
                    ("close-menu", "before-close"),
                ] {
                    let until = std::time::Instant::now() + Duration::from_secs(30);
                    while !dir.join(gate).exists() {
                        if std::time::Instant::now() >= until {
                            return ExitCode::FAILURE;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    let mut received = Vec::new();
                    io::Read::read_to_end(&mut input, &mut received).unwrap();
                    if observation == "before-ready" {
                        hooked(exe, &said("ready", "", asked));
                    }
                    std::fs::write(dir.join(observation), received).unwrap();
                }
                print!("\x1b[2J\x1b[Hfixture ready");
                io::stdout().flush().unwrap();
                let until = std::time::Instant::now() + Duration::from_secs(30);
                let mut received = Vec::new();
                let mut acknowledged = false;
                loop {
                    io::Read::read_to_end(&mut input, &mut received).unwrap();
                    if !acknowledged && received.contains(&b'\r') {
                        println!("fixture received the line");
                        io::stdout().flush().unwrap();
                        acknowledged = true;
                    }
                    if acknowledged && dir.join("delivered").exists() {
                        break;
                    }
                    if std::time::Instant::now() >= until {
                        return ExitCode::FAILURE;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                std::fs::write(dir.join("after-ready"), received).unwrap();
                return ExitCode::SUCCESS;
            }
            "raw" => {
                let raw = Command::new("stty").args(["raw", "-echo"]).status();
                if !raw.is_ok_and(|status| status.success()) {
                    eprintln!("fixture-agent: stty could not make the terminal raw");
                    return ExitCode::FAILURE;
                }
            }
            "exit" => return ExitCode::from(rest.parse::<u8>().unwrap_or(0)),
            "" if !scripted => {}
            _ => {
                eprintln!("fixture-agent: no step {verb}");
                return ExitCode::from(super::USAGE);
            }
        }
        let _ = io::stdout().flush();
    }
}

/// The next line of standard input, without its line break, as `lines` reads it.
fn line(input: &mut io::StdinLock) -> Option<String> {
    let mut line = String::new();
    input.read_line(&mut line).ok().filter(|&n| n > 0)?;
    let line = line.strip_suffix('\n').unwrap_or(&line);
    Some(line.strip_suffix('\r').unwrap_or(line).to_owned())
}

/// Asks the terminal [`QUERIES`] with its input raw, as a program that
/// draws its own screen does, and waits for an answer to each.
fn query(input: &mut io::StdinLock) -> Vec<u8> {
    let modes = crate::sys::modes();
    let raw = Command::new("stty").args(["raw", "-echo"]).status();
    if !raw.is_ok_and(|s| s.success()) {
        return b"no raw terminal".to_vec();
    }
    print!("{QUERIES}");
    let _ = io::stdout().flush();
    // Each answer is a CSI sequence or an OSC one, ended with BEL or ST.
    let (mut got, mut answers, mut byte) = (Vec::new(), 0, [0]);
    while answers < 5 && input.read(&mut byte).is_ok_and(|n| n == 1) {
        got.push(byte[0]);
        let csi = got.iter().rposition(|&b| b == 0x1b).is_some_and(|at| {
            let seq = &got[at..];
            seq.len() > 2 && seq[1] == b'[' && (0x40..=0x7e).contains(&byte[0])
        });
        let osc = byte[0] == 0x07 || got.ends_with(b"\x1b\\");
        if csi || osc {
            answers += 1;
        }
    }
    if let Some(modes) = modes {
        crate::sys::restore(&modes, false);
    }
    got
}

/// The text of a line pasted as a terminal pastes, without its brackets.
fn pasted(line: &str) -> Option<&str> {
    let line = line.trim_end_matches('\r');
    line.strip_prefix(PASTED.0)?.strip_suffix(PASTED.1)
}

/// The payload of one hook: a `session.event`'s arguments.
fn said(kind: &str, text: &str, n: usize) -> Value {
    let id = format!("{}-{n}", std::process::id());
    let mut said = json!({ "id": id, "kind": kind });
    let text = text.replace("\\n", "\n");
    let text = Some(text.as_str()).filter(|t| !t.is_empty());
    match kind {
        "ready" if text.is_some() => said["resume"] = text.into(),
        "turn_started" => said["prompt"] = text.into(),
        "activity" => said["text"] = text.unwrap_or_default().into(),
        "turn_finished" => said["answer"] = text.into(),
        "turn_failed" => said["error"] = text.into(),
        "exited" => said["code"] = text.and_then(|t| t.parse::<u32>().ok()).into(),
        "question" => {
            said["question"] = json!({ "request": id, "kind": "confirm", "prompt": text });
        }
        _ => {}
    }
    said
}

/// Runs the hook as an agent does, and returns its exit code and output.
fn hooked(hook: &PathBuf, payload: &Value) -> (Option<i32>, String) {
    let child = Command::new(hook)
        .args(["hook", AGENT])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn();
    let Ok(mut child) = child else {
        return (None, String::new());
    };
    if let Some(mut input) = child.stdin.take() {
        let _ = input.write_all(payload.to_string().as_bytes());
    }
    match child.wait_with_output() {
        Ok(out) => (
            out.status.code(),
            String::from_utf8_lossy(&out.stdout).into(),
        ),
        Err(_) => (None, String::new()),
    }
}
