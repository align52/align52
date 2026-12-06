use super::*;
use crate::sys::Tree;
use std::ffi::OsString;
use std::io::{Seek, Write};
use std::process::Command;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Instant;

pub(super) struct Program {
    executable: OsString,
    label: &'static str,
    args: Vec<OsString>,
    input: Vec<u8>,
}

fn python(root: &Path) -> OsString {
    let local = root.join(if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    });
    if local.is_file() {
        local.into_os_string()
    } else if cfg!(windows) {
        "python".into()
    } else {
        "python3".into()
    }
}

pub(super) fn prepare(target: &Target, database: Option<String>) -> Result<Program, Error> {
    let root = &target.root;
    let input = target.source()?;
    if target.form == "notebook" {
        let book: Value =
            serde_json::from_slice(&input).map_err(|_| invalid("Cannot read this notebook."))?;
        let cell = &book["cells"][target
            .ordinal
            .ok_or_else(|| invalid("Choose a notebook cell."))?];
        if cell["cell_type"] != "code" {
            return Err(invalid("Choose a code cell."));
        }
        let payload = serde_json::json!({"kernel":book["metadata"]["kernelspec"]["name"], "source":cell["source"]});
        return Ok(Program {
            executable: python(root),
            label: "Python for Jupyter",
            args: vec!["-u".into(), "-c".into(), include_str!("kernel.py").into()],
            input: serde_json::to_vec(&payload).map_err(files::read_err)?,
        });
    }
    let ext = Path::new(&target.blob.name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (program, label, args): (OsString, _, Vec<OsString>) = match ext.as_str() {
        "py" => (python(root), "Python", vec!["-u".into(), "-".into()]),
        "js" | "mjs" | "cjs" | "ts" | "cts" | "mts" => {
            let mode = match ext.as_str() {
                "cjs" => "commonjs",
                "ts" | "mts" => "module-typescript",
                "cts" => "commonjs-typescript",
                "mjs" => "module",
                _ => "",
            };
            let mut args = Vec::new();
            if !mode.is_empty() {
                args.push(format!("--input-type={mode}").into());
            }
            args.push("-".into());
            ("node".into(), "Node.js", args)
        }
        "sh" => ("sh".into(), "sh", vec!["-s".into()]),
        "bash" => ("bash".into(), "Bash", vec!["-s".into()]),
        "sql" => {
            let db = database
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid("Choose a SQLite file in this project."))?;
            let path = files::path(root, db)?;
            if !path.is_file() {
                return Err(invalid("Choose an existing SQLite file in this project."));
            }
            (
                "sqlite3".into(),
                "SQLite (sqlite3)",
                vec![
                    "-batch".into(),
                    "-bail".into(),
                    "-header".into(),
                    "-column".into(),
                    path.into(),
                ],
            )
        }
        _ => return Err(invalid("This file is not a runnable cell.")),
    };
    Ok(Program {
        executable: program,
        label,
        args,
        input,
    })
}

pub(super) fn execute(
    root: &Path,
    program: Program,
    job: &Job,
    limit: Duration,
    bytes: usize,
) -> Result<(CellState, Option<String>), String> {
    let mut input = tempfile::tempfile().map_err(|e| e.to_string())?;
    input
        .write_all(&program.input)
        .and_then(|_| input.rewind())
        .map_err(|e| e.to_string())?;
    let mut process = Worker::start(root, &program, input.into())?;
    process.collect(job, limit, bytes, None)
}

struct Worker {
    child: std::process::Child,
    tree: Tree,
    rx: mpsc::Receiver<io::Result<Vec<u8>>>,
    _scratch: tempfile::TempDir,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.tree.kill();
        #[cfg(unix)]
        crate::sys::signal_group(self.child.id(), true);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn start(root: &Path, program: &Program, input: std::process::Stdio) -> Result<Self, String> {
        // One pipe preserves the order of writes to stdout and stderr. A bounded
        // channel puts backpressure on a producer until its budget is enforced.
        let (mut reader, writer) = std::io::pipe().map_err(|e| e.to_string())?;
        let agent_vars = crate::agents::variables();
        let env = crate::terminal::environment_of_checks()
            .into_iter()
            .filter(|(key, _)| !agent_vars.contains(&key.as_str()));
        let mut cmd = Command::new(&program.executable);
        cmd.env_clear()
            .envs(env)
            .args(&program.args)
            .current_dir(root)
            .stdin(input)
            .stdout(writer.try_clone().map_err(|e| e.to_string())?)
            .stderr(writer);
        // The Rust owner removes connection files even if the Jupyter driver
        // receives a hard stop before Python can run its cleanup.
        let scratch = tempfile::tempdir().map_err(|e| e.to_string())?;
        cmd.env("TMPDIR", scratch.path())
            .env("TMP", scratch.path())
            .env("TEMP", scratch.path());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let (child, tree) = Tree::spawn(&mut cmd).map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                format!("{} is missing.", program.label)
            } else {
                format!("Could not start {}. {e}", program.label)
            }
        })?;
        drop(cmd);
        let (tx, rx) = mpsc::sync_channel(2);
        std::thread::spawn(move || {
            let mut chunk = [0; 4096];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(Ok(chunk[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => {
                        let _ = tx.send(Err(e));
                        break;
                    }
                }
            }
        });
        Ok(Self {
            child,
            tree,
            rx,
            _scratch: scratch,
        })
    }
    fn collect(
        &mut self,
        job: &Job,
        limit: Duration,
        bytes: usize,
        closed: Option<&AtomicBool>,
    ) -> Result<(CellState, Option<String>), String> {
        let deadline = Instant::now() + limit;
        let mut buffer = vec![];
        let tick = Duration::from_millis(20);
        let mut eof = false;
        loop {
            if job.stop.load(Ordering::Acquire) || closed.is_some_and(|c| c.load(Ordering::Acquire))
            {
                break Ok((
                    CellState::Stopped,
                    closed.map(|_| "Notebook kernel stopped.".to_owned()),
                ));
            }
            if Instant::now() >= deadline {
                break Ok((
                    CellState::TimedOut,
                    closed.map(|_| "Notebook kernel stopped after 30 seconds.".to_owned()),
                ));
            }
            if eof {
                match self.child.try_wait() {
                    Ok(Some(status)) => {
                        if closed.is_some() {
                            let mut out = job.out.lock().unwrap();
                            let diagnostic = out
                                .text
                                .lines()
                                .rev()
                                .find(|line| {
                                    line.starts_with("Jupyter ")
                                        || line.starts_with("Notebook kernel ")
                                })
                                .unwrap_or("Notebook kernel stopped.")
                                .to_owned();
                            out.text.clear();
                            break Ok((CellState::Failed, Some(diagnostic)));
                        }
                        break Ok(if status.success() {
                            (CellState::Finished, None)
                        } else {
                            (CellState::Failed, Some(status.to_string()))
                        });
                    }
                    Ok(None) => std::thread::sleep(tick),
                    Err(e) => break Err(e.to_string()),
                }
            } else {
                match self.rx.recv_timeout(tick) {
                    Ok(Ok(chunk)) => {
                        let take = chunk.len().min((bytes + 16).saturating_sub(buffer.len()));
                        buffer.extend_from_slice(&chunk[..take]);
                        let marker = closed.and_then(|_| buffer.iter().position(|b| *b == 0x1e));
                        let payload = &buffer[..marker.unwrap_or(buffer.len())];
                        let text = String::from_utf8_lossy(payload);
                        let end = text.floor_char_boundary(text.len().min(bytes));
                        let mut out = job.out.lock().unwrap();
                        out.text = text[..end].to_owned();
                        out.sequence += 1;
                        job.changed.send_replace(out.sequence);
                        if take < chunk.len() || end < text.len() || payload.len() > bytes {
                            break Ok((CellState::OutputLimit, None));
                        }
                        if let Some(at) = marker
                            && buffer.ends_with(b"\n")
                        {
                            break match &buffer[at + 1..] {
                                b"finished\n" => Ok((CellState::Finished, None)),
                                b"failed\n" => Ok((CellState::Failed, Some("Cell failed.".into()))),
                                _ => Err("Notebook kernel returned an unreadable result.".into()),
                            };
                        }
                    }
                    Ok(Err(e)) => break Err(e.to_string()),
                    Err(RecvTimeoutError::Disconnected) => eof = true,
                    Err(RecvTimeoutError::Timeout) => (),
                }
            }
        }
    }
}

pub(super) struct Kernel {
    closed: Arc<AtomicBool>,
    worker: Option<Worker>,
}
impl Kernel {
    pub(super) fn new(closed: Arc<AtomicBool>) -> Self {
        Self {
            closed,
            worker: None,
        }
    }
    pub(super) fn run(
        &mut self,
        root: &Path,
        program: Program,
        job: &Job,
    ) -> Result<(CellState, Option<String>), String> {
        if self.closed.load(Ordering::Acquire) || job.stop.load(Ordering::Acquire) {
            return Ok((CellState::Stopped, Some("Notebook kernel stopped.".into())));
        }
        if self.worker.is_none() {
            self.worker = Some(Worker::start(root, &program, std::process::Stdio::piped())?);
        }
        let worker = self.worker.as_mut().unwrap();
        let input = worker.child.stdin.as_mut().unwrap();
        let result = input
            .write_all(&program.input)
            .and_then(|_| input.write_all(b"\n"))
            .map_err(|_| "Notebook kernel stopped.".to_owned())
            .and_then(|_| worker.collect(job, TIME_LIMIT, OUTPUT_LIMIT, Some(&self.closed)));
        // A cell exception leaves the interpreter usable. Stop, timeout,
        // overflow or an unexpected exit discard its state.
        let keep = matches!(&result, Ok((CellState::Finished, None)))
            || matches!(&result, Ok((CellState::Failed, Some(s))) if s == "Cell failed.");
        if !keep {
            self.worker.take();
        }
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_interpreter_is_one_plain_line() {
        let root = align52_test_folder::root();
        let program = Program {
            executable: root.join("absent-executable").into_os_string(),
            label: "Python",
            args: vec![],
            input: vec![],
        };
        let job = Job {
            stop: AtomicBool::new(false),
            changed: tokio::sync::watch::channel(0).0,
            out: Mutex::new(output(CellState::Running, String::new())),
        };
        assert_eq!(
            execute(&root, program, &job, TIME_LIMIT, OUTPUT_LIMIT).unwrap_err(),
            "Python is missing."
        );
    }
}
