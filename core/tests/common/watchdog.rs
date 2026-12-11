//! Kills a test's core when the test holds it too long.

use align52_core::client::Said;
use std::process::Child;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::time::Duration;

/// Longest a test may hold a core.
pub const PATIENCE: Duration = Duration::from_secs(60);

/// Ends process `pid` at once.
#[cfg(unix)]
pub fn kill(pid: u32) {
    let _ = std::process::Command::new("kill")
        .args(["-9", &pid.to_string()])
        .status();
}

/// Ends process `pid` at once. Not by `taskkill`: it asks the system's
/// management service, which refuses a standard account signed in over SSH,
/// and a watchdog that cannot kill lets its test wait for ever.
#[cfg(windows)]
pub fn kill(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    // SAFETY: OpenProcess returns a handle or null; a handle is used once
    // and closed once.
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !process.is_null() {
            TerminateProcess(process, 1);
            CloseHandle(process);
        }
    }
}

/// Kills a test's core if the test still holds it after [`PATIENCE`]. A
/// Windows pipe opened for blocking I/O has no read or write timeout, so
/// killing the other end is what turns a read, a write or a wait for the
/// core to exit that would never return into an error at that line, on
/// every platform alike. Dropping the watchdog disarms it.
pub struct Watchdog {
    progress: Sender<()>,
}

impl Watchdog {
    pub fn progress(&self) {
        let _ = self.progress.send(());
    }

    pub fn new(core: &Child, said: Said) -> Watchdog {
        Self::patient(core, PATIENCE, said)
    }

    /// The same, after `patience`: a live agent's turn takes minutes.
    /// `said`: what the core wrote, which it says too.
    pub fn patient(core: &Child, patience: Duration, said: Said) -> Watchdog {
        let (armed, disarmed) = mpsc::channel();
        let pid = core.id();
        let test = std::thread::current().name().unwrap_or("a test").to_owned();
        std::thread::spawn(move || {
            loop {
                match disarmed.recv_timeout(patience) {
                    Ok(()) => continue,
                    Err(RecvTimeoutError::Disconnected) => return,
                    Err(RecvTimeoutError::Timeout) => break,
                }
            }
            eprintln!("{test} still holds its core after {patience:?}: killing it");
            eprintln!("what it did until then:\n{}", super::notes(&test));
            eprintln!("{}", super::last_words(&said));
            kill(pid);
        });
        Watchdog { progress: armed }
    }
}

// Both detached-start tests own an empty data directory and start exactly one
// fixture core. Open its process while it is still connected, before retiring it.
#[cfg(windows)]
pub fn started_process(
    data: &std::path::Path,
) -> std::io::Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    let pid = std::fs::read_to_string(data.join("starts"))?
        .trim()
        .parse::<u32>()
        .map_err(std::io::Error::other)?;
    // SAFETY: OpenProcess returns a new owned handle or null on error.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: `handle` is non-null and uniquely owned by this caller.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

#[cfg(windows)]
pub fn wait_for_exit(process: std::os::windows::io::OwnedHandle) -> std::io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{TerminateProcess, WaitForSingleObject},
    };
    // SAFETY: the owned process handle stays live throughout this bounded wait.
    match unsafe { WaitForSingleObject(process.as_raw_handle(), 10_000) } {
        WAIT_OBJECT_0 => Ok(()),
        WAIT_TIMEOUT => {
            // SAFETY: the handle was opened with PROCESS_TERMINATE | PROCESS_SYNCHRONIZE.
            unsafe {
                TerminateProcess(process.as_raw_handle(), 1);
                WaitForSingleObject(process.as_raw_handle(), 5_000);
            }
            Err(std::io::Error::other(
                "the retired fixture core is still running",
            ))
        }
        _ => Err(std::io::Error::last_os_error()),
    }
}
