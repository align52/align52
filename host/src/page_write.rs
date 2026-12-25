//! One FIFO per page connection. The sender never shares a lock with a socket or pipe operation.
use crate::core::Connection;
use std::io::{self, Write};
use std::net::Shutdown;
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};

// Stream.flush in client.ts spends credit before invoking the host. Allow a full protocol
// window (4 MiB), plus another for framing, simultaneous terminal input (64 KiB per pane)
// and control calls. Charge even tiny invocations for their retained callback and headers.
const LIMIT: usize = 2 * align52_proto::MAX_CREDIT as usize;
const MIN_CHARGE: usize = 1024;

// None rejects the whole invocation when this connection has ended.
type Job = Box<dyn FnOnce(Option<&mut Connection>) -> bool + Send>;
struct Pending {
    sender: mpsc::Sender<(usize, Job)>,
    used: usize,
    stop: Connection,
}

pub(super) struct Writes(Arc<Mutex<Option<Pending>>>);

impl Writes {
    pub fn start(mut stream: Connection) -> io::Result<(Self, JoinHandle<()>)> {
        let (sender, jobs) = mpsc::channel();
        let pending = Arc::new(Mutex::new(Some(Pending { sender, used: 0, stop: stream.try_clone()? })));
        let state = pending.clone();
        let worker = thread::Builder::new().name("page writer".into()).spawn(move || {
            for (charge, write) in jobs {
                let open = state.lock().unwrap().is_some();
                let ok = write(open.then_some(&mut stream));
                let mut queue = state.lock().unwrap();
                if let Some(active) = queue.as_mut() {
                    active.used -= charge; // The write in progress also counts.
                    if !ok {
                        Self::disconnect(queue);
                    }
                }
            }
        })?;
        Ok((Self(pending), worker))
    }

    pub fn send(&self, bytes: usize, write: impl FnOnce(Option<&mut Connection>) -> bool + Send + 'static) -> bool {
        let charge = bytes.max(MIN_CHARGE);
        let mut job: Job = Box::new(write);
        let mut queue = self.0.lock().unwrap();
        if let Some(active) = queue.as_mut().filter(|q| charge <= LIMIT - q.used) {
            match active.sender.send((charge, job)) {
                Ok(()) => {
                    active.used += charge;
                    return true;
                }
                Err(mpsc::SendError((_, rejected))) => job = rejected,
            }
        }
        Self::disconnect(queue);
        job(None);
        false
    }

    /// A linked read has no invocation of its own to resolve. Its reader
    /// reports a failed write or overflow as loss of the owner stream.
    pub fn frame(&self, bytes: Vec<u8>) {
        self.send(bytes.len(), move |stream| stream.is_some_and(|s| s.write_all(&bytes).is_ok()));
    }

    pub fn close(&self) {
        Self::disconnect(self.0.lock().unwrap());
    }

    fn disconnect(mut queue: std::sync::MutexGuard<'_, Option<Pending>>) {
        let active = queue.take();
        drop(queue);
        if let Some(Pending { stop, sender, .. }) = active {
            // Wake an idle writer, interrupt a blocked one and let the reader report EOF.
            drop(sender);
            let _ = stop.shutdown(Shutdown::Both);
        }
    }
}

impl Drop for Writes {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use align52_proto::{encode_control, encode_data, Control, Credit, StreamId};
    use std::io::Read;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    // The peer accepts but does not read. Fill the actual socket, independent of OS buffer sizes.
    fn full() -> (UnixStream, UnixStream, Vec<u8>) {
        let folder = tempfile::tempdir_in("/tmp").unwrap();
        let address = folder.path().join("socket");
        let listener = UnixListener::bind(&address).unwrap();
        let mut client = UnixStream::connect(address).unwrap();
        let (peer, _) = listener.accept().unwrap();
        client.set_nonblocking(true).unwrap();
        let mut filled = Vec::new();
        let frame = frame(0);
        loop {
            match client.write(&frame) {
                Ok(n) if n > 0 => filled.extend_from_slice(&frame[..n]),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                other => panic!("filling socket: {other:?}"),
            }
        }
        client.set_nonblocking(false).unwrap();
        (client, peer, filled)
    }

    fn frame(id: u32) -> Vec<u8> {
        let mut frame = Vec::new();
        encode_data(StreamId(1), &[id as u8; 16384 - 9], &mut frame).unwrap();
        frame
    }

    fn credit(n: u32) -> Vec<u8> {
        let mut bytes = vec![];
        encode_control(&Control::Credit(Credit { s: StreamId(1), n }), &mut bytes).unwrap();
        bytes
    }

    #[test]
    fn caller_returns_before_the_first_read_and_batches_keep_their_order() {
        let (client, mut peer, mut expected) = full();
        let (writes, worker) = Writes::start(Connection::Local(client)).unwrap();
        let writes = Arc::new(writes);
        let caller = writes.clone();
        let (sent, returned) = mpsc::channel();
        let submit = thread::spawn(move || {
            for id in 1..=64 {
                let batch = frame(id);
                assert!(caller.send(batch.len(), move |stream| stream.unwrap().write_all(&batch).is_ok()));
                caller.frame(credit(id));
            }
            sent.send(64).unwrap();
        });
        // Hang guard only. No peer read is allowed to help the caller return.
        if returned.recv_timeout(Duration::from_secs(10)) != Ok(64) {
            writes.close();
            let _ = submit.join();
            panic!("caller stuck on the full socket");
        }
        submit.join().unwrap();
        for id in 1..=64 {
            expected.extend(frame(id));
            expected.extend(credit(id));
        }
        let mut got = vec![0; expected.len()];
        peer.read_exact(&mut got).unwrap();
        assert_eq!(got.iter().zip(&expected).position(|(a, b)| a != b), None, "first mismatched byte");
        writes.close();
        worker.join().unwrap();
    }

    #[test]
    fn close_interrupts_a_full_socket_and_rejects_the_rest_without_a_read() {
        let (client, _peer, _) = full();
        let (writes, worker) = Writes::start(Connection::Local(client)).unwrap();
        let (started, writing) = mpsc::channel();
        let (done, results) = mpsc::channel();
        let first = done.clone();
        assert!(writes.send(16384, move |stream| {
            started.send(()).unwrap();
            let ok = stream.unwrap().write_all(&frame(1)).is_ok();
            first.send(ok).unwrap();
            ok
        }));
        writing.recv().unwrap();
        assert!(writes.send(16384, move |stream| {
            done.send(stream.is_some()).unwrap();
            false
        }));
        writes.close();
        worker.join().unwrap();
        assert_eq!(results.into_iter().collect::<Vec<_>>(), [false, false]);
    }

    #[test]
    fn an_overflow_including_the_active_write_ends_the_connection() {
        let (client, _peer, _) = full();
        let mut reader = client.try_clone().unwrap();
        let (writes, worker) = Writes::start(Connection::Local(client)).unwrap();
        let (started, writing) = mpsc::channel();
        let first = frame(1);
        let size = first.len();
        assert!(writes.send(size, move |stream| {
            started.send(()).unwrap();
            stream.unwrap().write_all(&first).is_ok()
        }));
        writing.recv().unwrap();
        for _ in 1..LIMIT / size {
            let bytes = frame(2);
            assert!(writes.send(bytes.len(), move |stream| stream.is_some_and(|s| s.write_all(&bytes).is_ok())));
        }
        assert!(!writes.send(1, |stream| {
            assert!(stream.is_none());
            false
        }));
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
        worker.join().unwrap();
        assert!(!writes.send(1, |stream| stream.is_some()));
    }

    #[test]
    fn failed_write_wakes_the_reader_even_if_the_peer_keeps_its_write_half() {
        let (client, _peer) = UnixStream::pair().unwrap();
        client.shutdown(Shutdown::Write).unwrap();
        let mut reader = client.try_clone().unwrap();
        let (writes, worker) = Writes::start(Connection::Local(client)).unwrap();
        let (done, result) = mpsc::channel();
        assert!(writes.send(16384, move |stream| {
            let wrote = stream.unwrap().write_all(&frame(1));
            done.send(wrote.is_err()).unwrap();
            wrote.is_ok()
        }));
        assert!(result.recv().unwrap());
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
        worker.join().unwrap();
    }
}
