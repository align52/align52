//! A poll is one uninterrupted use of the local executor. A timer on
//! that executor couldn't report a poll that never returned. The observer
//! shares only a start instant and static labels, never a request or path.
use std::{
    cell::RefCell,
    fs::File,
    io::{self, Write},
    path::Path,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const SLOW: Duration = Duration::from_millis(50);
const CAP: u64 = 64 << 10;
const FILE: &str = "slow-polls.log";

struct Poll {
    start: Instant,
    name: &'static str,
}

struct Hold {
    name: &'static str,
    elapsed: Duration,
    at: SystemTime,
    ongoing: bool,
}

fn take(active: &mut Option<Poll>, now: Instant, ongoing: bool) -> Option<Hold> {
    let elapsed = now.duration_since(active.as_ref()?.start);
    if elapsed <= SLOW {
        if !ongoing {
            *active = None;
        }
        return None;
    }
    Some(Hold {
        name: active.take()?.name,
        elapsed,
        at: SystemTime::now(),
        ongoing,
    })
}

fn append(path: &Path, hold: Hold) -> io::Result<()> {
    let time = hold.at.duration_since(UNIX_EPOCH).unwrap_or_default();
    let line = format!(
        "{} {}{}ms {}\n",
        time.as_millis(),
        if hold.ongoing { ">=" } else { "" },
        hold.elapsed.as_millis(),
        hold.name
    );
    if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
        return Ok(());
    }
    let full = path
        .metadata()
        .is_ok_and(|m| m.len().saturating_add(line.len() as u64) > CAP);
    // Windows lets a handle opened to append grow a file, never cut it.
    let mut file = if full {
        File::create(path)?
    } else {
        File::options().create(true).append(true).open(path)?
    };
    file.write_all(line.as_bytes())
}

struct Monitor {
    active: Arc<Mutex<Option<Poll>>>,
    done: mpsc::SyncSender<Hold>,
}
thread_local! {
    static MONITOR: RefCell<Option<Monitor>> = const { RefCell::new(None) };
}

pub(super) fn start(data: &Path) -> io::Result<()> {
    let active = Arc::new(Mutex::new(Some(Poll {
        start: Instant::now(),
        name: "startup",
    })));
    let watch = active.clone();
    let (done, incoming) = mpsc::sync_channel(64);
    let path = data.join(FILE);
    std::thread::Builder::new()
        .name("slow polls".into())
        .spawn(move || {
            loop {
                let item = match incoming.recv_timeout(SLOW) {
                    Ok(hold) => Some(hold),
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        take(&mut watch.lock().unwrap(), Instant::now(), true)
                    }
                };
                // Never wait on the disk with the mutex held.
                if let Some(hold) = item {
                    let _ = append(&path, hold);
                }
            }
        })?;
    MONITOR.set(Some(Monitor { active, done }));
    Ok(())
}

pub(super) fn stop() {
    MONITOR.set(None);
}

fn with(f: impl FnOnce(&Monitor)) {
    MONITOR.with_borrow(|slot| {
        if let Some(m) = slot {
            f(m);
        }
    })
}

/// A connection may handle several frames before returning to Tokio.
pub(crate) fn label(name: &'static str) {
    with(|m| {
        if let Some(p) = m.active.lock().unwrap().as_mut() {
            // Preserve a hold already over threshold until it is reported.
            if p.start.elapsed() <= SLOW {
                p.name = name;
            }
        }
    });
}

pub(super) async fn measured<F: Future>(name: &'static str, task: F) -> F::Output {
    let mut task = std::pin::pin!(task);
    std::future::poll_fn(|cx| {
        with(|m| {
            *m.active.lock().unwrap() = Some(Poll {
                start: Instant::now(),
                name,
            });
        });
        let result = task.as_mut().poll(cx);
        with(|m| {
            let hold = take(&mut m.active.lock().unwrap(), Instant::now(), false);
            if let Some(hold) = hold {
                let _ = m.done.try_send(hold);
            }
        });
        result
    })
    .await
}

pub(crate) fn spawn<F: Future + 'static>(
    name: &'static str,
    task: F,
) -> tokio::task::JoinHandle<F::Output> {
    tokio::task::spawn_local(measured(name, task))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loop_repair_records_once_even_while_still_running() {
        let start = Instant::now();
        let poll = || {
            Some(Poll {
                start,
                name: "page_begin",
            })
        };
        let mut active = poll();
        assert!(take(&mut active, start + SLOW, true).is_none());
        let slow = start + SLOW + Duration::from_millis(1);
        let live = take(&mut active, slow, true).unwrap();
        assert!(take(&mut active, slow, true).is_none());
        assert!(take(&mut active, slow, false).is_none());
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(FILE);
        File::create(&path).unwrap().set_len(CAP).unwrap();
        append(&path, live).unwrap();
        append(&path, take(&mut poll(), slow, false).unwrap()).unwrap();
        let lines = std::fs::read_to_string(path).unwrap();
        assert!(lines.len() < CAP as usize);
        assert_eq!(lines.lines().count(), 2);
        assert!(
            lines
                .lines()
                .next()
                .unwrap()
                .ends_with(" >=51ms page_begin")
        );
        assert!(lines.ends_with(" 51ms page_begin\n"));
        let mut short = poll();
        assert!(take(&mut short, start, false).is_none());
        assert!(short.is_none());
    }
}
