//! The macOS vnode filter watches exactly the opened inode. notify's kqueue
//! backend recursively registers newly discovered children even on a
//! nonrecursive directory watch. Leave the selection to “The code registry”.
#![allow(unsafe_code)]
use super::*;
use std::{
    fs::{File, OpenOptions},
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
    os::unix::fs::OpenOptionsExt,
    rc::Rc,
};
use tokio::io::unix::AsyncFd;

pub(super) struct Watcher {
    queue: Rc<AsyncFd<OwnedFd>>,
    files: BTreeMap<PathBuf, File>,
    reader: tokio::task::JoinHandle<()>,
}
impl Drop for Watcher {
    fn drop(&mut self) {
        self.reader.abort();
    }
}
impl Watcher {
    pub fn new(wake: Arc<dyn Fn() + Send + Sync>, failed: Arc<AtomicBool>) -> io::Result<Self> {
        // SAFETY: kqueue returns a fresh descriptor on success.
        let raw = unsafe { libc::kqueue() };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };
        if unsafe { libc::fcntl(raw, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: OwnedFd keeps this queue open for the whole registration.
        let queue =
            Rc::new(unsafe { AsyncFd::register_with_interest(fd, tokio::io::Interest::READABLE) }?);
        let events = queue.clone();
        let reader = crate::serve::slow::spawn("watch.vnode", async move {
            while let Ok(mut ready) = events.readable().await {
                let timeout = libc::timespec {
                    tv_sec: 0,
                    tv_nsec: 0,
                };
                let mut batch = [std::mem::MaybeUninit::<libc::kevent>::uninit(); 32];
                // SAFETY: the output holds room for batch.len() events. A zero timeout never blocks the core.
                let n = unsafe {
                    libc::kevent(
                        events.as_raw_fd(),
                        std::ptr::null(),
                        0,
                        batch.as_mut_ptr().cast(),
                        batch.len() as i32,
                        &timeout,
                    )
                };
                if n < 0 {
                    if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                        continue;
                    }
                    break;
                }
                if n == 0 {
                    ready.clear_ready();
                } else {
                    wake();
                }
            }
            failed.store(true, Ordering::Release);
            wake();
        });
        Ok(Self {
            queue,
            files: BTreeMap::new(),
            reader,
        })
    }
    pub fn add(&mut self, path: &Path) -> io::Result<()> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_EVTONLY | libc::O_NOFOLLOW)
            .open(path)?;
        let event = libc::kevent {
            ident: file.as_raw_fd() as _,
            filter: libc::EVFILT_VNODE,
            flags: libc::EV_ADD | libc::EV_CLEAR,
            fflags: libc::NOTE_WRITE
                | libc::NOTE_DELETE
                | libc::NOTE_RENAME
                | libc::NOTE_REVOKE
                | libc::NOTE_EXTEND,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: both descriptors are live and event is one initialized registration.
        if unsafe {
            libc::kevent(
                self.queue.as_raw_fd(),
                &event,
                1,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        self.files.insert(path.into(), file);
        Ok(())
    }
    // Closing the descriptor removes its kernel registration.
    pub fn remove(&mut self, path: &Path) {
        self.files.remove(path);
    }
}
