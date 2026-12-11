//! Allocate threads only after the first board forward. Admission includes
//! queued and running work and survives replacement of an origin's link.
use super::*;
type Job = Box<dyn FnOnce() + Send>;
#[derive(Default)]
pub(super) struct Forwards {
    sender: Option<mpsc::SyncSender<Job>>,
    local_sender: Option<mpsc::SyncSender<Job>>,
    incoming: Arc<Mutex<HashMap<Uuid, usize>>>,
    waits: Arc<Mutex<HashMap<Uuid, HashSet<Uuid>>>>,
}
struct Incoming(Arc<Mutex<HashMap<Uuid, usize>>>, Uuid);
impl Drop for Incoming {
    fn drop(&mut self) {
        let mut counts = self.0.lock().unwrap();
        let count = counts.get_mut(&self.1).unwrap();
        *count -= 1;
        if *count == 0 {
            counts.remove(&self.1);
        }
    }
}

pub(super) struct Wait {
    places: Arc<Mutex<HashMap<Uuid, HashSet<Uuid>>>>,
    target: Uuid,
    origin: Uuid,
}
impl Drop for Wait {
    fn drop(&mut self) {
        let mut places = self.places.lock().unwrap();
        let origins = places.get_mut(&self.target).unwrap();
        origins.remove(&self.origin);
        if origins.is_empty() {
            places.remove(&self.target);
        }
    }
}

impl Forwards {
    pub fn reserve_wait(&self, origin: Uuid, target: Uuid) -> Option<Wait> {
        let mut places = self.waits.lock().unwrap();
        let origins = places.entry(target).or_default();
        let remote_waits = origins.len() - usize::from(origins.contains(&Uuid::nil()));
        if (!origin.is_nil() && remote_waits >= 2) || !origins.insert(origin) {
            return None;
        }
        Some(Wait { places: self.waits.clone(), target, origin })
    }

    pub fn submit(&mut self, origin: Uuid, f: impl FnOnce() + Send + 'static) -> bool {
        let mut counts = self.incoming.lock().unwrap();
        let count = counts.entry(origin).or_default();
        if *count >= 2 {
            return false;
        }
        *count += 1;
        drop(counts);
        let permit = Incoming(self.incoming.clone(), origin);
        // Keep this computer's work runnable even if every remote worker is waiting.
        let (sender, threads) = if origin.is_nil() { (&mut self.local_sender, 1) } else { (&mut self.sender, 4) };
        let sender = sender.get_or_insert_with(|| {
            let (tx, rx) = mpsc::sync_channel::<Job>(12);
            let rx = Arc::new(Mutex::new(rx));
            for _ in 0..threads {
                let rx = rx.clone();
                std::thread::spawn(move || loop {
                    let job = rx.lock().unwrap().recv();
                    match job {
                        Ok(job) => job(),
                        Err(_) => break,
                    }
                });
            }
            tx
        });
        sender
            .try_send(Box::new(move || {
                let _permit = permit;
                f();
            }))
            .is_ok()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn waits_and_incoming_work_are_independent_even_when_the_member_is_its_own_destination() {
        let mut workers = Forwards::default();
        let member = Uuid::new_v4();
        let first = workers.reserve_wait(member, member).unwrap();
        let second = workers.reserve_wait(Uuid::new_v4(), member).unwrap();
        assert!(workers.reserve_wait(member, member).is_none());
        assert!(workers.reserve_wait(Uuid::new_v4(), member).is_none());
        let local = workers.reserve_wait(Uuid::nil(), member).unwrap();
        assert!(workers.reserve_wait(Uuid::nil(), member).is_none());
        let (done, proof) = mpsc::channel();
        assert!(workers.submit(member, move || done.send(()).unwrap()));
        proof.recv_timeout(Duration::from_secs(5)).unwrap();
        drop((first, second, local));
        assert!(workers.waits.lock().unwrap().is_empty());
    }
    #[test]
    fn one_stalled_member_cannot_take_all_the_workers() {
        let mut workers = Forwards::default();
        let mut finish = vec![];
        let member = Uuid::new_v4();
        for _ in 0..2 {
            let (tx, rx) = mpsc::channel();
            assert!(workers.submit(member, move || {
                rx.recv_timeout(Duration::from_secs(5)).unwrap();
            }));
            finish.push(tx);
        }
        assert!(!workers.submit(member, || {}));
        let (tx, rx) = mpsc::channel();
        assert!(workers.submit(Uuid::new_v4(), move || tx.send(()).unwrap()));
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let another = Uuid::new_v4();
        for _ in 0..2 {
            let (tx, rx) = mpsc::channel();
            assert!(workers.submit(another, move || {
                let _ = rx.recv_timeout(Duration::from_secs(10));
            }));
            finish.push(tx);
        }
        let (tx, rx) = mpsc::channel();
        assert!(workers.submit(Uuid::nil(), move || tx.send(()).unwrap()));
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        for tx in finish {
            tx.send(()).unwrap();
        }
    }
}
