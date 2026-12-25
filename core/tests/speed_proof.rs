//! Run with scripts/speed-proof.sh [--giant]. The Darwin probes are private
//! to the child service. Other platforms must not claim a zero-I/O result.
#![cfg(target_os = "macos")]

mod common;
#[path = "speed/meter.rs"]
mod meter;
#[path = "speed/project.rs"]
mod project;

use align52_core::roles;
use align52_proto::*;
use common::{Agent, Core, EXE, Folder, Scene, Screen};
use meter::{Io, Meter};
use serde_json::{Value, json};
use std::fs;
use std::mem;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
#[ignore = "meter calibration child"]
fn known_io() {
    if std::env::var_os("SPEED_CALIBRATE").is_none() {
        return;
    }
    assert_eq!(fs::read_dir(".").unwrap().count(), 1);
    assert_eq!(fs::read("example").unwrap(), b"proof");
}

#[derive(Default)]
struct ResultRow {
    files: usize,
    main: Io,
    pair: Io,
    workers: Io,
    finish: Io,
    idle: Io,
    cuts: u64,
    turn: u64,
    blocks: u64,
    rss: u64,
    longest: Duration,
    phase: &'static str,
    keys: usize,
    echo: Duration,
    solo_echo: Duration,
    hook: Duration,
    solo_hook: Duration,
    cli: Duration,
}

impl ResultRow {
    fn check(&self) -> bool {
        self.main == Io::default()
            && self.workers.bytes == 0
            && self.idle == Io::default()
            && self.cuts == 0
            && self.turn < 1_000_000
            && self.rss < 150_000_000
    }

    fn key(&mut self, screen: &mut Screen) {
        let from = screen.bytes().len();
        let start = Instant::now();
        screen.write(b"x");
        while !screen.bytes()[from..].contains(&b'x') {
            assert!(screen.pump(), "lost terminal");
        }
        self.echo = self.echo.max(start.elapsed());
        // Also require an answer from the program, not just the PTY driver.
        screen.write(b"\r");
        while !screen.bytes()[from..].windows(3).any(|s| s == b"<x>") {
            assert!(screen.pump(), "lost terminal");
        }
        self.keys += 1;
    }

    fn phase(&mut self, name: &'static str, meter: &Meter, s: &mut Scene) -> meter::Reading {
        s.w.sync();
        s.w.sync(); // the previous reply has made it through the reactor
        let now = meter.read(false);
        if now.longest > self.longest {
            self.phase = name;
            self.longest = now.longest;
        }
        now
    }

    // Send keys until the wave is done, capped by count even if it stalls.
    fn during(
        &mut self,
        screen: &mut Screen,
        jobs: Vec<std::thread::ScopedJoinHandle<'_, Duration>>,
    ) -> Duration {
        for _ in 0..64 {
            self.key(screen);
            if jobs.iter().all(|job| job.is_finished()) {
                break;
            }
        }
        jobs.into_iter().map(|j| j.join().unwrap()).max().unwrap()
    }

    // Same authenticated request as the CLI, timed without process startup.
    fn rpc(&mut self, agents: &mut [Agent], hook: PageHook, screen: &mut Screen) {
        let elapsed = std::thread::scope(|scope| {
            let jobs = agents
                .iter_mut()
                .map(|agent| {
                    let hook = &hook;
                    scope.spawn(move || {
                        let start = Instant::now();
                        agent
                            .c
                            .call::<call::SessionPageHook>(hook)
                            .unwrap()
                            .unwrap();
                        start.elapsed()
                    })
                })
                .collect();
            self.during(screen, jobs)
        });
        self.hook = self.hook.max(elapsed);
    }

    fn wave(&mut self, data: &Path, screen: &mut Screen, tokens: &[Secret], event: &str, id: &str) {
        let root = data.join("app");
        let elapsed = std::thread::scope(|scope| {
            let jobs: Vec<_> = tokens
                .iter()
                .enumerate()
                .map(|(i, token)| {
                    let root = &root;
                    scope.spawn(move || {
                        let file = format!("edit-{i}.rs");
                        let mut payload =
                            json!({"hook_event_name":event, "cwd":root, "tool_use_id":id});
                        if id == "write" {
                            fs::write(root.join(&file), "fn main() {}\n").unwrap();
                            payload["tool_name"] = json!("Write");
                            payload["tool_input"] = json!({"file_path":file});
                        } else if !id.is_empty() {
                            payload["tool_name"] = json!("Bash");
                            payload["tool_input"] =
                                json!({"command":if id == "ok" {"true"} else {"false"}});
                            if event != "PreToolUse" {
                                payload["tool_response"] = json!({"is_error":id != "ok"});
                                if id != "ok" {
                                    payload["error"] = json!("exit 1");
                                }
                            }
                        }
                        let start = Instant::now();
                        let mut child = Command::new(EXE)
                            .args(["hook", "claude", "pages"])
                            .envs(roles::environment(data, token))
                            .env("HOME", data.join("home"))
                            .current_dir(root)
                            .stdin(Stdio::piped())
                            .stdout(Stdio::piped())
                            .spawn()
                            .unwrap();
                        let sent = serde_json::to_writer(child.stdin.take().unwrap(), &payload);
                        let output = child.wait_with_output().unwrap();
                        let elapsed = start.elapsed();
                        sent.unwrap();
                        assert!(output.status.success(), "{event}: {}", output.status);
                        if event == "Stop" {
                            // This CLI deliberately exits successfully on connection errors.
                            // A reminder for each session's own new path proves real delivery.
                            let reply: Value = serde_json::from_slice(&output.stdout)
                                .unwrap_or_else(|_| panic!("missing Stop reply for {file}"));
                            assert!(
                                reply["hookSpecificOutput"]["additionalContext"]
                                    .as_str()
                                    .unwrap()
                                    .contains(&file),
                                "{reply}"
                            );
                        }
                        elapsed
                    })
                })
                .collect();
            self.during(screen, jobs)
        });
        self.cli = self.cli.max(elapsed);
    }
}

fn measure(lib: &Path, files: usize) -> ResultRow {
    let data = Folder::new("speed");
    eprintln!("temporary data {}", data.0.display());
    let root = data.0.join("app");
    project::grow(&root, files);
    let mut serve = align52_core::client::serve_command(Path::new(EXE), &data.0);
    let giant = files == 1_000_000;
    let budget = if giant { 4 } else { 80_000 };
    let meter = Meter::attach(&mut serve, lib, &root, budget);
    let core = Core::start_command(serve, &data.0, &[], &[], common::watchdog::PATIENCE);
    let mut s = Scene::on(core, data);
    s.w.ok::<call::SettingsProject>(&ProjectOptions {
        project_id: s.project,
        set: Some(ProjectSettings {
            agents_md: true,
            board_level: Some(BoardLevel::Remind),
            dev_command: None,
            preview_address: None,
        }),
    });
    let mut agents: Vec<_> = (0..10)
        .map(|_| s.launch("Fix the failing build").2)
        .collect();
    let tokens: Vec<_> = s.log().launched.into_iter().map(|l| l.token).collect();
    assert_eq!(tokens.len(), 10);
    let mut screen = Screen::start(
        &s.core,
        TerminalId::mint(),
        Some(StartTerminal {
            project: Some(s.project),
            title: None,
            agent: None,
            argv: vec![EXE.into(), "fixture-terminal".into(), "serve".into()],
        }),
    );
    screen.line("ready");
    screen.until("<ready>");
    let mut result = ResultRow {
        files,
        ..Default::default()
    };
    meter.reset_longest();
    let before = result.phase("ready", &meter, &mut s);
    assert!(before.polls > 0 && before.heap > 0 && before.rss > 0);
    // No project requests or input. Also leave the socket alone while the
    // calibration child runs entirely outside the service's project.
    meter::calibrate(lib, &s.data.0);
    for _ in 0..64 {
        s.w.sync();
    }
    let idle = result.phase("idle", &meter, &mut s);
    result.idle = idle.all() - before.all();

    // Do this first. Starting all prompts together exercises only shared
    // turns, which may omit shell attribution altogether.
    result.wave(&s.data.0, &mut screen, &tokens[..1], "UserPromptSubmit", "");
    let prompt = result.phase("prompt", &meter, &mut s);
    for hook in [
        PageHook::PageShellBegin {
            call: "solo".into(),
        },
        PageHook::PageShellEnd {
            call: "solo".into(),
        },
    ] {
        if giant {
            meter.renew_if_cut();
        }
        result.rpc(&mut agents[..1], hook, &mut screen);
        result.phase("solo shell", &meter, &mut s);
    }
    result.pair = meter.read(false).main - prompt.main;
    if giant {
        meter.renew_if_cut();
    }
    result.wave(&s.data.0, &mut screen, &tokens[..1], "PreToolUse", "bad");
    result.wave(
        &s.data.0,
        &mut screen,
        &tokens[..1],
        "PostToolUseFailure",
        "bad",
    );
    let failed = result.phase("failure", &meter, &mut s);
    // A disconnected hook can lose the end entirely. Keep one turn open.
    for i in 0..256 {
        let hook = PageHook::PageShellBegin {
            call: format!("interrupted-{i}"),
        };
        let start = Instant::now();
        agents[0]
            .c
            .call::<call::SessionPageHook>(&hook)
            .unwrap()
            .unwrap();
        result.hook = result.hook.max(start.elapsed());
    }
    let single = result.phase("interrupted", &meter, &mut s);
    result.turn = single.heap.max(failed.heap).saturating_sub(idle.heap);
    result.blocks = single.blocks.max(failed.blocks).saturating_sub(idle.blocks);
    result.solo_echo = mem::take(&mut result.echo);
    result.solo_hook = mem::take(&mut result.hook);
    result.keys = 0;
    if giant {
        meter.renew_if_cut();
    }
    result.wave(&s.data.0, &mut screen, &tokens[1..], "UserPromptSubmit", "");
    for (event, id) in [
        ("PreToolUse", "ok"),
        ("PostToolUse", "ok"),
        ("PreToolUse", "fail"),
        ("PostToolUse", "fail"),
        ("PreToolUse", "denied"),
        ("PostToolUseFailure", "denied"),
    ] {
        result.wave(&s.data.0, &mut screen, &tokens, event, id);
    }
    for hook in [
        PageHook::PageShellBegin { call: "ten".into() },
        PageHook::PageShellEnd { call: "ten".into() },
    ] {
        result.rpc(&mut agents, hook, &mut screen);
    }
    let commands = result.phase("ten shells", &meter, &mut s);
    result.main = commands.main - idle.main;
    result.workers = commands.workers - idle.workers;
    result.wave(&s.data.0, &mut screen, &tokens, "PostToolUse", "write");
    result.wave(&s.data.0, &mut screen, &tokens, "Stop", "");
    let end = result.phase("write/stop", &meter, &mut s);
    result.finish = end.main - commands.main;
    result.rss = end.rss;
    result.cuts = end.cuts;
    meter.read(true);
    assert!(end.polls > idle.polls, "reactor probe stopped");
    screen.line("exit 0");
    screen.ended();
    s.core.stop();
    let folder = s.data.0.clone();
    drop(s.data);
    assert!(!folder.exists(), "cleanup failed: {}", folder.display());
    result
}

fn report(rows: &[ResultRow]) {
    let line = |goal: &str, value: fn(&ResultRow) -> String| {
        print!("{goal:38}");
        for r in rows {
            print!(" {:>24}", value(r));
        }
        println!();
    };
    line("files", |r| r.files.to_string());
    line("G1 main opens/dirs/bytes = 0", |r| r.main.to_string());
    line("   of which one solo shell pair", |r| r.pair.to_string());
    line("   workers opens/dirs/bytes", |r| r.workers.to_string());
    line("   write/stop main (separate)", |r| r.finish.to_string());
    line("   directory EOFs forced by count", |r| r.cuts.to_string());
    line("G2 longest poll gap <= 4 ms", |r| {
        format!("{:.3?} {}", r.longest, r.phase)
    });
    line("G3 ten, slowest key echo <= 8 ms", |r| {
        format!("{:.3?} (n={})", r.echo, r.keys)
    });
    line("   solo key echo", |r| format!("{:.3?}", r.solo_echo));
    line("G4 slowest hook RPC <= 10 ms", |r| {
        format!("{:.3?}", r.solo_hook.max(r.hook))
    });
    line("   ten, slowest hook RPC", |r| format!("{:.3?}", r.hook));
    line("   CLI including spawn", |r| format!("{:.3?}", r.cli));
    line("G5 solo heap delta B < 1 MB", |r| r.turn.to_string());
    line("   live block delta", |r| r.blocks.to_string());
    line("   service peak RSS B < 150 MB", |r| r.rss.to_string());
    line("G6 idle opens/dirs/bytes = 0", |r| r.idle.to_string());
    line("count verdict", |r| {
        if r.check() { "PASS" } else { "FAIL" }.into()
    });
}

#[test]
fn project_size_costs_no_terminal_work() {
    let scratch = Folder::new("meter");
    let lib = meter::build(&scratch.0);
    let mut rows = vec![measure(&lib, 10), measure(&lib, 20_000)];
    if std::env::var_os("SPEED_GIANT").is_some() {
        rows.push(measure(&lib, 1_000_000));
    }
    report(&rows);
    assert!(
        rows.iter().all(ResultRow::check),
        "project I/O, scan cutoff or retained memory exceeded the count budget"
    );
}
