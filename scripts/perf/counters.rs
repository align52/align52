// macOS, only loaded in the private fixture child. Count file lifetimes that
// delivered bytes under the board roots. No paths, buffers or IDs cross fd 3.
#![cfg(all(target_os = "macos", feature = "fixtures"))]
use std::io::{Read, Write};
use std::os::fd::FromRawFd;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
static PREFIX: OnceLock<Vec<u8>> = OnceLock::new();
static FILES: AtomicU64 = AtomicU64::new(0);
static BYTES: AtomicU64 = AtomicU64::new(0);
static SEEN: [AtomicBool; 65536] = [const { AtomicBool::new(false) }; 65536];
unsafe extern "C" {
    fn getrusage(who: i32, out: *mut i64) -> i32;
    fn fcntl(fd: i32, op: i32, ...) -> i32;
    fn read(fd: i32, buf: *mut u8, len: usize) -> isize;
    fn pread(fd: i32, buf: *mut u8, len: usize, off: i64) -> isize;
    fn close(fd: i32) -> i32;
    fn __error() -> *mut i32;
}
fn count(fd: i32, size: isize) -> isize {
    if size > 0
        && let Some(prefix) = PREFIX.get()
        && let Some(flag) = SEEN.get(fd as usize)
    {
        unsafe {
            let errno = *__error();
            let mut path = [0u8; 1024];
            if fcntl(fd, 50, path.as_mut_ptr()) == 0
                && path.starts_with(prefix)
                && path[prefix.len()..]
                    .windows(10)
                    .take(4)
                    .any(|s| s == b"/.align52/")
            {
                // F_GETPATH
                if !flag.swap(true, Relaxed) {
                    FILES.fetch_add(1, Relaxed);
                }
                BYTES.fetch_add(size as u64, Relaxed);
            }
            *__error() = errno;
        }
    }
    size
}
unsafe extern "C" fn measured(fd: i32, buf: *mut u8, len: usize) -> isize {
    count(fd, unsafe { read(fd, buf, len) })
}
unsafe extern "C" fn positioned(fd: i32, buf: *mut u8, len: usize, off: i64) -> isize {
    count(fd, unsafe { pread(fd, buf, len, off) })
}
unsafe extern "C" fn closed(fd: i32) -> i32 {
    if let Some(flag) = SEEN.get(fd as usize) {
        flag.store(false, Relaxed);
    }
    unsafe { close(fd) }
}
#[repr(transparent)]
struct Pairs([*const (); 6]);
unsafe impl Sync for Pairs {}
#[used]
#[unsafe(link_section = "__DATA,__interpose")]
static PAIRS: Pairs = Pairs([
    measured as _,
    read as _,
    positioned as _,
    pread as _,
    closed as _,
    close as _,
]);
extern "C" fn begin() {
    let Ok(prefix) = std::env::var("PERF_BOARD_PREFIX") else {
        return;
    };
    // Constructor executes before main. Do not propagate counters to any helpers.
    unsafe {
        std::env::remove_var("DYLD_INSERT_LIBRARIES");
        std::env::remove_var("PERF_BOARD_PREFIX");
    }
    let _ = PREFIX.set(prefix.into_bytes());
    std::thread::spawn(|| {
        let mut pipe = unsafe { std::os::unix::net::UnixStream::from_raw_fd(3) };
        while pipe.read_exact(&mut [0]).is_ok() {
            let mut r = [0i64; 32];
            if unsafe { getrusage(0, r.as_mut_ptr()) } != 0 {
                break;
            }
            if write!(
                pipe,
                "{} {} {} {}\n",
                r[0] * 1000000 + r[1],
                r[2] * 1000000 + r[3],
                FILES.load(Relaxed),
                BYTES.load(Relaxed)
            )
            .is_err()
            {
                break;
            }
        }
    });
}
#[used]
#[unsafe(link_section = "__DATA,__mod_init_func")]
static INIT: extern "C" fn() = begin;
