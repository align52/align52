//! One connection: its task, its queue and its bounds (design §2).
//!
//! Each accepted connection is one task on the core's thread. It reads
//! frames and answers them, and writes what is queued for it. Everything
//! sent to a connection, by its own calls or from elsewhere in the core, is
//! queued through its [`Link`], which enforces the bounds.

use crate::calls::{self, Caller};
use crate::handshake;
use crate::records::Subs;
use crate::serve::{self, Core};
use crate::stream::{self, Streams};
use crate::sys;
use align52_proto::{
    Call, CallId, Change, Control, Decoder, Frame, MAX_PENDING_CALLS, Outcome, Refuse,
    encode_control,
};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::rc::Rc;
use std::task::Poll;
use std::time::Duration;
use tokio::io::{AsyncWrite, Interest};
use tokio::sync::{Notify, oneshot};

/// Connections at once.
pub const MAX_CONNECTIONS: usize = 256;
/// Control bytes queued for one connection, apart from the snapshot it is
/// being sent.
pub const MAX_QUEUED: usize = 8 << 20;
/// Bytes read from a connection at once.
const READ: usize = 8 << 10;
// Unix reports a hangup even with unread bytes in the socket. On a
// named pipe allow a complete following frame before applying backpressure.
#[cfg(unix)]
const READ_AHEAD: usize = READ;
#[cfg(windows)]
const READ_AHEAD: usize = align52_proto::MAX_FRAME + align52_proto::HEADER;
/// Most bytes handed to one write. A Windows pipe takes a whole write into
/// a buffer of its own and reports it written, so without this a client
/// that stops reading would hold a second queue beside `MAX_QUEUED`.
const WRITE: usize = 64 << 10;

/// What the handshake established about a connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Peer {
    pub who: Caller,
    /// The version both sides speak; 0 leaves only the bootstrap calls.
    pub v: u32,
    /// The client offered `shim.hold` in its hello.
    pub holds: bool,
    pub role: align52_proto::Role,
}

type PageBatch = Vec<(
    CallId,
    align52_proto::FetchPage,
    align52_proto::PageTransfer,
)>;

struct Ordered {
    reply: Pin<Box<dyn Future<Output = Option<Vec<u8>>>>>,
    cancel_on_eof: bool,
}

/// The core's handle on one connection.
#[derive(Default)]
pub struct Link {
    peer: Cell<Option<Peer>>,
    ordered: RefCell<Option<Ordered>>,
    pub(crate) notebooks: RefCell<crate::plan::pages::run::Notebooks>,
    pub(crate) board_group: Cell<Option<align52_proto::Uuid>>,
    pub(crate) board_chunks: RefCell<Vec<crate::plan::board::PendingOp>>,
    pub(crate) page_uploads: RefCell<HashMap<String, std::fs::File>>,
    pub(crate) page_reads: RefCell<HashMap<String, PageBatch>>,
    // Only one page frame may precede a newly runnable terminal. Ready
    // pages take FIFO turns when that frame has cleared the socket queue.
    page_end: Cell<usize>,
    page_turns: RefCell<VecDeque<stream::Handle>>,
    pub streams: RefCell<Streams>,
    #[cfg(unix)]
    pub(crate) remote: RefCell<Option<Rc<crate::remote::Binding>>>,
    /// Frames the task has not taken yet.
    out: RefCell<Vec<u8>>,
    /// Bytes queued and not yet written, including those the task took.
    queued: Cell<usize>,
    /// Frames that wait behind a snapshot going out: its chunks, then all
    /// that was queued after them, in order; each with whether `held`
    /// counts it, which all but the chunks of that snapshot are.
    later: RefCell<VecDeque<(bool, Vec<u8>)>>,
    held: Cell<usize>,
    /// Calls read whose reply has not been queued.
    pending: Cell<usize>,
    /// Set once the connection is ending: whether what is queued gets one last write.
    closing: Cell<Option<bool>>,
    /// The client no longer reads: nothing more is queued for it.
    deaf: Cell<bool>,
    wake: Notify,
    /// The collections this connection subscribed to.
    pub subs: Cell<Subs>,
    /// Calls the core made on the client, waiting for their replies; dropped
    /// with the connection, which their waiters see as an error.
    calls: RefCell<HashMap<CallId, oneshot::Sender<Outcome>>>,
    next: Cell<u32>,
    /// The process at the other end, where the system says.
    pub pid: Cell<Option<u32>>,
}

impl Link {
    /// Suspend dispatch on this connection only. Keep draining output and
    /// handling shutdown. A worker never needs another frame or a Core borrow.
    /// A closed connection drops the wait for a permit or signals a running
    /// reader. A blocked folder must not occupy the slots for other work.
    pub(crate) fn ordered<C: Call>(
        &self,
        id: CallId,
        cancel_on_eof: bool,
        read: impl FnOnce(&dyn Fn() -> bool) -> Result<C::Result, align52_proto::Error> + Send + 'static,
    ) {
        use align52_proto::Name;
        use tokio::sync::Semaphore;
        if cancel_on_eof && self.deaf.get() {
            // Draining after a failed write. Skip reads, never edits.
            self.pending.set(self.pending.get().saturating_sub(1));
            return;
        }
        // A linked owner receives hooks as board_apply. Admit one per
        // active agent across links, still strictly one at a time per link.
        static HOOKS: Semaphore = Semaphore::const_new(10);
        static TRANSFERS: Semaphore = Semaphore::const_new(4);
        static ANCHORS: Semaphore = Semaphore::const_new(4);
        static READERS: Semaphore = Semaphore::const_new(4);
        let slots = match C::NAME {
            Name::RemoteBoardApply | Name::SessionPageHook => &HOOKS,
            Name::RemoteBoardTransfer => &TRANSFERS,
            Name::RemoteBoardAnchor | Name::PagesAnchorNotes => &ANCHORS,
            _ => &READERS,
        };
        let reply = Box::pin(async move {
            let permit = slots.acquire().await.ok()?;
            let (send, receive) = oneshot::channel();
            // The runtime waits for admitted board writes on shutdown.
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                if send.is_closed() {
                    return;
                }
                let result = read(&|| send.is_closed());
                if !send.is_closed() {
                    let mut bytes = Vec::new();
                    if encode_control(&C::reply(id, result), &mut bytes).is_ok() {
                        let _ = send.send(bytes);
                    }
                }
            });
            receive.await.ok()
        });
        self.ordered.replace(Some(Ordered {
            reply,
            cancel_on_eof,
        }));
    }

    /// `None` until the handshake succeeded.
    pub fn peer(&self) -> Option<Peer> {
        self.peer.get()
    }

    pub fn is_closing(&self) -> bool {
        self.closing.get().is_some()
    }

    /// Bytes queued and not yet written.
    pub fn queued(&self) -> usize {
        self.queued.get()
    }

    // Reserve the turn when a credited reader starts I/O. Otherwise a
    // faster worker can repeatedly pass one that has already started.
    pub(crate) fn wait_for_page_turn(&self, handle: &stream::Handle) {
        let mut turns = self.page_turns.borrow_mut();
        if !turns.iter().any(|h| h.same(handle)) {
            turns.push_back(handle.clone());
        }
    }

    pub(crate) fn page_turn(&self, handle: &stream::Handle, n: usize) -> bool {
        self.wait_for_page_turn(handle);
        let mut turns = self.page_turns.borrow_mut();
        if self.page_end.get() != 0 || !turns.front().is_some_and(|h| h.same(handle)) {
            return false;
        }
        turns.pop_front();
        self.page_end.set(self.queued() + 9 + n);
        true
    }

    pub(crate) fn resume_page(&self) {
        let mut turns = self.page_turns.borrow_mut();
        turns.retain(stream::Handle::is_open);
        if self.page_end.get() == 0
            && let Some(h) = turns.front()
        {
            h.wake();
        }
    }

    /// Builds frames straight into the queue: stream data, which
    /// `stream::pull` keeps within its window instead of this bound.
    pub fn append<R>(&self, build: impl FnOnce(&mut Vec<u8>) -> R) -> R {
        let mut out = self.out.borrow_mut();
        let before = out.len();
        let built = build(&mut out);
        self.queued.set(self.queued.get() + out.len() - before);
        built
    }

    /// Has the task look at its streams again.
    pub fn poke(&self) {
        self.wake.notify_one();
    }

    /// Queues a frame. A connection over its bound is dropped instead, so
    /// the core's memory never grows to suit a client that does not read.
    pub fn send(&self, frame: &Control) {
        if self.closing.get().is_some() {
            return;
        }
        if let Control::Reply(_) = frame {
            self.pending.set(self.pending.get().saturating_sub(1));
        }
        let mut bytes = Vec::new();
        match encode_control(frame, &mut bytes) {
            Ok(()) => self.push(&bytes),
            // Only a frame over the size limit fails, and no peer could read it.
            Err(_) => self.close(false),
        }
    }

    /// Queues a frame already encoded, so that a change sent to many
    /// connections is encoded once. Bounded like [`Link::send`].
    pub fn push(&self, frame: &[u8]) {
        if self.closing.get().is_some() || self.deaf.get() {
            return;
        }
        let mut later = self.later.borrow_mut();
        if later.is_empty() {
            self.out.borrow_mut().extend_from_slice(frame);
            self.queued.set(self.queued.get() + frame.len());
        } else {
            later.push_back((true, frame.to_vec()));
            self.held.set(self.held.get() + frame.len());
        }
        drop(later);
        if self.queued.get() + self.held.get() > MAX_QUEUED {
            self.close(false);
        } else {
            self.wake.notify_one();
        }
    }

    /// Queues a snapshot to go out as the connection drains, at the pace of
    /// stream data, so that one larger than `MAX_QUEUED` reaches a client
    /// that reads. All queued after it waits behind it, in order, and counts
    /// toward the bound; so does a snapshot queued behind another, so a
    /// client holds at most one uncounted.
    pub fn snapshot(&self, chunks: Vec<Change>) {
        if self.deaf.get() {
            return;
        }
        let paced = self.later.borrow().is_empty();
        for change in chunks {
            let mut frame = Vec::new();
            if self.is_closing() || encode_control(&Control::Change(change), &mut frame).is_err() {
                return self.close(false);
            }
            if paced {
                self.later.borrow_mut().push_back((false, frame));
            } else {
                self.push(&frame);
            }
        }
        self.wake.notify_one();
    }

    /// Moves what waits behind a snapshot into the queue while fewer than
    /// [`stream::WINDOW`] bytes wait to be written. True once nothing waits.
    pub(crate) fn feed(&self) -> bool {
        let mut later = self.later.borrow_mut();
        while self.queued.get() < stream::WINDOW
            && let Some((counted, frame)) = later.pop_front()
        {
            if counted {
                self.held.set(self.held.get() - frame.len());
            }
            self.queued.set(self.queued.get() + frame.len());
            self.out.borrow_mut().extend_from_slice(&frame);
        }
        later.is_empty()
    }

    /// Makes a call on the client (design §1: any side can call another).
    pub fn call<C: Call>(&self, args: &C::Args) -> oneshot::Receiver<Outcome> {
        let id = CallId(self.next.get());
        self.next.set(id.0.wrapping_add(1));
        let (reply, replied) = oneshot::channel();
        if !self.is_closing() && !self.deaf.get() {
            let mut calls = self.calls.borrow_mut();
            calls.retain(|_, pending| !pending.is_closed());
            calls.insert(id, reply);
        }
        self.send(&C::request(id, args));
        replied
    }

    /// The client no longer reads: what is queued for it is dropped, and
    /// nothing more is queued. Resume dispatch if we abandoned a read.
    fn deafen(&self, ordered: &mut Option<Ordered>) -> bool {
        self.deaf.set(true);
        self.out.borrow_mut().clear();
        self.later.borrow_mut().clear();
        self.queued.set(0);
        self.held.set(0);
        if ordered.take_if(|o| o.cancel_on_eof).is_some() {
            self.pending.set(self.pending.get().saturating_sub(1));
            return true;
        }
        false
    }

    /// Ends the connection. With `flush`, what is queued gets one write
    /// that never waits; without, it ends at once.
    pub fn close(&self, flush: bool) {
        if self.closing.get().is_none() {
            self.closing.set(Some(flush));
            self.notebooks.borrow_mut().clear();
        }
        self.wake.notify_one();
    }
}

/// Starts the task of an accepted connection, which must say hello within
/// `hello`. When the core holds as many as it may, the oldest that has not
/// said hello yet makes room, so connections that stay silent cannot keep
/// a client out; with none of those, the new one is closed.
pub fn spawn(core: &Rc<RefCell<Core>>, stream: sys::Stream, hello: Duration) {
    let mut c = core.borrow_mut();
    if c.links.len() >= MAX_CONNECTIONS {
        let Some(silent) = c.links.iter().position(|l| l.peer().is_none()) else {
            return;
        };
        c.links.remove(silent).close(false);
    }
    let link = Rc::new(Link::default());
    link.pid.set(sys::peer_pid(&stream));
    c.links.push(link.clone());
    crate::serve::slow::spawn("connection", run(core.clone(), link, stream, hello));
}

// Even with data still in the kernel, a hangup can tell us to abandon
// the read blocking dispatch. At the read-ahead limit stop taking bytes.
// Readability can stay set, so only recheck on an occasional wakeup.
async fn peer_closed(stream: &sys::Stream) {
    while let Ok(ready) = stream.ready(Interest::READABLE).await {
        if ready.is_read_closed() || ready.is_error() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn run(core: Rc<RefCell<Core>>, link: Rc<Link>, mut stream: sys::Stream, hello: Duration) {
    let mut decoder = Decoder::new();
    let mut input = [0; READ];
    // Bytes taken from the link, written from `at` on.
    let (mut out, mut at) = (Vec::new(), 0);
    // Bytes written since incoming frames last had a turn.
    let mut since = 0;
    // One timer, dropped at hello: a connection that said it costs no wakeup.
    let mut deadline = Some(Box::pin(tokio::time::sleep(hello)));
    let mut ordered = None;
    // Bound the bytes waiting behind a read. Dispatch stays in order.
    let mut ahead = 0;
    let flushed = loop {
        if ordered.is_none() {
            ordered = link.ordered.take();
            if ordered.is_none() {
                ahead = 0;
            }
        }
        let reading = ordered.as_ref().is_some_and(|o| o.cancel_on_eof);
        if !link.deaf.get() {
            stream::pull(&link);
            if at == out.len() {
                // A stream reserves room for the next header and body even
                // when its endpoint parks. Reuse those two frames instead of
                // shrinking and growing both socket buffers on every turn.
                out.clear();
                if out.capacity() > 3 * WRITE {
                    out.shrink_to(WRITE);
                }
                at = 0;
                std::mem::swap(&mut out, &mut *link.out.borrow_mut());
            }
        }
        match link.closing.get() {
            Some(_) if link.deaf.get() => break false,
            Some(true) => {
                let mut rest = out.split_off(at);
                rest.extend_from_slice(&link.out.take());
                rest.extend(link.later.take().into_iter().flat_map(|(_, frame)| frame));
                write_once(&mut stream, &rest).await;
                break true;
            }
            Some(false) => break false,
            None => {}
        }
        if since >= stream::TURN {
            // Tokio learns that a socket became readable only when its
            // driver runs, which a task whose writes keep succeeding allows
            // only after 128 of them: megabytes. Yielding runs it, and the
            // read below then goes first.
            since = 0;
            tokio::task::yield_now().await;
        }
        let limit = if reading {
            READ.min(READ_AHEAD - ahead)
        } else {
            READ
        };
        let mut gone = false;
        tokio::select! {
            biased;
            reply = async { ordered.as_mut().unwrap().reply.as_mut().await }, if ordered.is_some() => {
                let Some(bytes) = reply else { break false };
                ordered = None;
                link.pending.set(link.pending.get().saturating_sub(1));
                link.push(&bytes);
                if !frames(&core, &link, &mut decoder) {
                    break false;
                }
            }
            () = peer_closed(&stream), if reading && limit == 0 => {
                gone = true;
            }
            read = stream.readable(), if ordered.is_none() || (reading && limit != 0) => match read.and_then(|_| stream.try_read(&mut input[..limit])) {
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
                Ok(n) if n > 0 => {
                    decoder.push(&input[..n]);
                    if reading {
                        ahead += n;
                        continue;
                    }
                    if !frames(&core, &link, &mut decoder) {
                        break false;
                    }
                    if link.peer.get().is_some() {
                        deadline = None;
                    }
                }
                _ if reading => gone = true,
                _ => break false,
            },
            wrote = stream.writable(), if at < out.len() => match wrote.and_then(|_| stream.try_write(&out[at..out.len().min(at + WRITE)])) {
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
                Ok(n) if n > 0 => {
                    at += n;
                    since += n;
                    link.queued.set(link.queued.get() - n);
                    if link.page_end.get() != 0 {
                        link.page_end.set(link.page_end.get().saturating_sub(n));
                        if link.page_end.get() == 0 {
                            // Poll newly readable sockets and other endpoints
                            // before a second page frame can be selected.
                            since = 0;
                            tokio::task::yield_now().await;
                            link.resume_page();
                        }
                    }
                }
                _ => gone = true,
            },
            () = link.wake.notified() => {}
            () = serve::fire(&mut deadline) => break false,
        }
        if gone {
            // A write may fail before we read the client's last edit.
            // Drain the decoder and then the socket, even without replies.
            out.clear();
            at = 0;
            if link.deafen(&mut ordered) && !frames(&core, &link, &mut decoder) {
                break false;
            }
        }
    };
    if !flushed {
        // What is still queued goes with the connection, and the client
        // must see it end now, even one blocked writing to a core that no
        // longer reads.
        sys::hang_up(&stream);
    }
    link.notebooks.borrow_mut().clear();
    #[cfg(unix)]
    link.remote.take();
    link.close(false);
    stream::end(&link);
    link.calls.take();
    core.borrow_mut().remove(&link);
}

/// Handles every whole frame read so far; `false` ends the connection.
fn frames(core: &RefCell<Core>, link: &Rc<Link>, decoder: &mut Decoder) -> bool {
    while link.closing.get().is_none() && link.ordered.borrow().is_none() {
        serve::slow::label("connection.decode");
        // After a bad frame the bytes no longer line up with frames.
        let Ok(next) = decoder.next_frame() else {
            return false;
        };
        let Some(frame) = next else {
            break;
        };
        let mut core = core.borrow_mut();
        match (link.peer.get(), frame) {
            (None, Frame::Control(Control::Hello(hello))) => {
                serve::slow::label("hello");
                match handshake::hello(&mut core, hello) {
                    Ok((peer, welcome)) => {
                        link.peer.set(Some(peer));
                        link.send(&Control::Welcome(welcome));
                        // A client now: the core looks at its lifetime again.
                        core.events.notify_one();
                    }
                    Err(Some(why)) => {
                        link.send(&Control::Refuse(Refuse { why }));
                        link.close(true);
                    }
                    Err(None) => return false,
                }
            }
            (Some(peer), Frame::Control(Control::Call(request))) => {
                if link.pending.get() >= MAX_PENDING_CALLS {
                    return false;
                }
                link.pending.set(link.pending.get() + 1);
                // Only an authenticated window can request a whole-file stream.
                // CLI/session reads still go through the offset-based call table.
                if request.name == align52_proto::Name::PagesContent.as_str()
                    && request.args.get("transfer").is_some()
                    && peer.role == align52_proto::Role::Page
                    && peer.v != align52_proto::NO_SHARED_VERSION
                    && matches!(peer.who, Caller::Device(_))
                    && align52_proto::Name::PagesContent
                        .access()
                        .permits(peer.who.identity())
                {
                    serve::slow::label("pages.content");
                    let mut cx = calls::Cx {
                        core: &mut core,
                        link,
                        who: peer.who,
                        id: request.id,
                    };
                    if let Err(error) = Link::page_transfer(&mut cx, request.args) {
                        link.send(&align52_proto::call::PagesContent::reply(
                            request.id,
                            Err(error),
                        ));
                    }
                } else {
                    calls::call(&mut core, link, peer, request);
                }
            }
            (
                Some(_),
                frame @ (Frame::Data(_) | Frame::Control(Control::Credit(_) | Control::Close(_))),
            ) => {
                serve::slow::label("stream.receive");
                if !stream::receive(link, frame) {
                    return false;
                }
            }
            // A reply to a call the core made; one nobody waits for any more is dropped.
            (Some(_), Frame::Control(Control::Reply(reply))) => {
                let waiter = link.calls.borrow_mut().remove(&reply.id);
                if let Some(waiter) = waiter {
                    let _ = waiter.send(reply.outcome);
                }
            }
            // A call before hello, a second hello, or a frame only the core sends.
            _ => return false,
        }
    }
    crate::terminal::flush_relaunch_if_dirty(&mut core.borrow_mut());
    true
}

/// Writes what the connection takes at once, without waiting for it to
/// read, so a client that stopped reading cannot hold up the core's exit.
async fn write_once(wr: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) {
    std::future::poll_fn(|cx| {
        let _ = Pin::new(&mut *wr).poll_write(cx, bytes);
        Poll::Ready(())
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::call;
    use std::sync::mpsc;

    #[test]
    fn a_failed_write_releases_the_waiter_and_keeps_later_mutations() {
        let link = Link::default();
        link.pending.set(3);
        link.ordered::<call::UsageRead>(CallId(1), true, |_| unreachable!());
        let mut active = link.ordered.take();
        assert!(link.deafen(&mut active));
        assert!(active.is_none());
        link.ordered::<call::PagesAnchorNotes>(CallId(2), true, |_| unreachable!());
        assert!(link.ordered.borrow().is_none());
        link.ordered::<call::RemoteBoardTransfer>(CallId(3), false, |_| unreachable!());
        assert!(link.ordered.borrow().is_some());
        assert_eq!(link.pending.get(), 1);
    }

    #[test]
    fn held_transfers_leave_room_for_ten_owner_hooks_and_reads() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let _entered = runtime.enter();
        // Keep each worker busy until every class has entered. Dropping
        // the gates on unwind also releases all workers if admission hangs.
        let (entered, started) = mpsc::channel();
        let mut held = vec![];
        fn hold<C: Call>(entered: &mpsc::Sender<()>) -> (Ordered, mpsc::Sender<()>) {
            let link = Link::default();
            let (release, gate) = mpsc::channel();
            let signal = entered.clone();
            link.ordered::<C>(CallId(1), false, move |_| {
                let _ = signal.send(());
                let _ = gate.recv();
                Err(align52_proto::Error::new(
                    align52_proto::Code::Gone,
                    "closed",
                ))
            });
            let mut work = link.ordered.take().unwrap();
            let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
            assert!(work.reply.as_mut().poll(&mut cx).is_pending());
            (work, release)
        }
        for _ in 0..4 {
            held.push(hold::<call::RemoteBoardTransfer>(&entered));
        }
        for _ in 0..10 {
            held.push(hold::<call::RemoteBoardApply>(&entered));
        }
        held.push(hold::<call::UsageRead>(&entered));
        held.push(hold::<call::PagesAnchorNotes>(&entered));
        for n in 0..held.len() {
            assert!(
                started.recv_timeout(Duration::from_secs(10)).is_ok(),
                "only {n} workers entered"
            );
        }
    }
}
