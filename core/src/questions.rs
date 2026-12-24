//! Questions (design §6): tracked from what agents report so the window and
//! host know which terminal waits on the person, and the `glance` row derived
//! from them.

use std::collections::{BTreeMap, HashMap};

use align52_proto::call::{Code, Error};
use align52_proto::{
    Change, Collection, Glance, QuestionId, QuestionState as Q, Rev, Rows, Session, Set, Status,
    TerminalId, Thought, ThoughtId, When,
};

use crate::effects;
use crate::serve::Core;

/// What `glance` shows, kept from the rows each commit sends.
#[derive(Default)]
pub struct Questions {
    /// The thoughts `glance` counts, and how many there are of each kind.
    counted: HashMap<ThoughtId, Count>,
    counts: [u32; 4],
    /// Each open question with the revision it opened at: `glance` shows the
    /// oldest, whichever clock minted its id.
    open: BTreeMap<QuestionId, Rev>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Count {
    Working,
    NeedsYou,
    /// Done and not read yet.
    Done,
    /// Failed and not read yet.
    Failed,
}

impl Questions {
    fn recount(&mut self, thought: &Thought) {
        let now = match thought.status {
            Status::Working => Some(Count::Working),
            Status::NeedsYou => Some(Count::NeedsYou),
            Status::Done if !thought.read => Some(Count::Done),
            Status::Failed if !thought.read => Some(Count::Failed),
            _ => None,
        };
        self.count(thought.id, now);
    }

    fn count(&mut self, thought: ThoughtId, now: Option<Count>) {
        let before = match now {
            Some(c) => self.counted.insert(thought, c),
            None => self.counted.remove(&thought),
        };
        if let Some(c) = before {
            self.counts[c as usize] -= 1;
        }
        if let Some(c) = now {
            self.counts[c as usize] += 1;
        }
    }
}

/// The session running in a token's terminal.
pub fn session(core: &mut Core, terminal: TerminalId) -> Result<Session, Error> {
    let session = effects::read(core, |tx| tx.terminal_session(terminal))?;
    session.ok_or_else(|| Error::new(Code::Gone, "no session runs in this terminal"))
}

/// Takes in what a commit changed.
pub fn absorb(core: &mut Core, change: &Change) {
    let q = &mut core.questions;
    for set in &change.sets {
        match set {
            Set::Thoughts(rows) => {
                for t in &rows.put {
                    q.recount(t);
                }
                for &id in &rows.del {
                    q.count(id, None);
                }
            }
            Set::Questions(rows) => {
                for row in &rows.put {
                    if row.state == Q::Open {
                        q.open.insert(row.id, row.rev);
                    } else {
                        q.open.remove(&row.id);
                    }
                }
                for id in &rows.del {
                    q.open.remove(id);
                }
            }
            _ => {}
        }
    }
}

/// Sets `glance` from the counts; an unchanged value sends nothing.
pub fn refresh(core: &mut Core) {
    let q = &core.questions;
    let [working, needs_you, done, failed] = q.counts;
    let glance = Glance {
        rev: Rev::ZERO,
        working,
        needs_you,
        done,
        failed,
        question: q
            .open
            .iter()
            .min_by_key(|(_, rev)| **rev)
            .map(|(id, _)| *id),
        retiring: core.retire == Some(When::Idle),
        usage: core.usage.changed,
    };
    // Memory only: a failure to take a revision leaves the old row.
    let _ = core.set_glance(glance);
}

/// Counts what is live once, at start; from then on every commit says what changed.
pub fn start(core: &mut Core) -> crate::store::Result<()> {
    let tx = core.store.begin()?;
    let thoughts = tx.live(Collection::Thoughts)?;
    let open = tx.open_questions()?;
    drop(tx);
    let mut sets: Vec<Set> = thoughts.into_iter().collect();
    sets.push(Set::Questions(Rows {
        put: open,
        del: Vec::new(),
    }));
    let rev = core.store.rev();
    absorb(
        core,
        &Change {
            rev,
            snap: true,
            more: false,
            sets,
        },
    );
    refresh(core);
    Ok(())
}
