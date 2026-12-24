//! Time keeps the board: an untouched agent draft goes to the idea bin after 14 days, and an
//! entry in the idea bin leaves for good after 30 days. A session's end moves nothing;
//! its drafts are free, and any session that shows one again takes it over.
use super::*;

const DAY: u64 = 24 * 60 * 60 * 1000;

const DRAFT_DAYS: u32 = 14;
const BIN_DAYS: u32 = 30;

fn after(from: Time, days: u32) -> Time {
    Time::new(from.get().saturating_add(u64::from(days) * DAY)).unwrap_or(from)
}

/// A draft an agent left that time may move: the person's own drafts and the drafts the person
/// keeps on the board stay, and chosen and built pages are no drafts.
fn ages(page: &BoardPage) -> bool {
    page.state == PageState::Draft
        && page.kept_on_board != Some(true)
        && page.maker.agent != notes::PERSON
}

/// When each draft goes to the idea bin and each bin entry leaves for good, by address; a note
/// as `note:<id>`. Nothing counts as idle or binned before `since`, when time first ran here.
pub(crate) fn due<'a>(
    pages: impl IntoIterator<Item = &'a BoardPage>,
    notes: impl IntoIterator<Item = &'a BoardNote>,
    since: Time,
) -> BTreeMap<String, Time> {
    let mut due = BTreeMap::new();
    for page in pages {
        let addr = key(page);
        if ages(page) {
            let idle = page.touched.map_or(page.time, |t| t.max(page.time));
            due.insert(addr.clone(), after(idle.max(since), DRAFT_DAYS));
        }
        let binned =
            |info: Option<&BinInfo>| after(info.map_or(page.time, |b| b.at).max(since), BIN_DAYS);
        if page.state == PageState::IdeaBin {
            due.insert(addr, binned(page.binned.as_ref()));
        } else {
            for piece in page.pieces.iter().filter(|p| p.state == PageState::IdeaBin) {
                due.insert(
                    format!("{addr}/{}", piece.name),
                    binned(piece.binned.as_ref()),
                );
            }
        }
    }
    for note in notes {
        if let Some(info) = &note.binned {
            due.insert(
                format!("note:{}", note.id),
                after(info.at.max(since), BIN_DAYS),
            );
        }
    }
    due
}

/// Drafts whose session no longer runs on this device. A draft made on another device, as its
/// `target` says, may still be worked on there and is not free here.
pub(crate) fn free(
    pages: &[BoardPage],
    running: &BTreeSet<SessionId>,
    here: Option<&str>,
) -> Vec<String> {
    pages
        .iter()
        .filter(|p| {
            p.state == PageState::Draft
                && p.maker.agent != notes::PERSON
                && p.maker.session.is_some_and(|s| !running.contains(&s))
                && (p.maker.target.is_none() || p.maker.target.as_deref() == here)
        })
        .map(key)
        .collect()
}

/// What one sweep moved: drafts to the idea bin, entries out of it for good.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Tidied {
    pub binned: Vec<String>,
    pub deleted: Vec<String>,
}

impl Plan {
    pub(crate) fn tidy(&self, since: Time, now: Time) -> Result<Tidied, Error> {
        let mut tidied = Tidied::default();
        notes::convert(self)?;
        order::convert(self)?;
        let current = snapshot::load(&self.root)?;
        let mut index = current.pages.clone();
        let notes = current.notes(&self.root)?;
        let notes = &notes.rows;
        let mut before = current.raw.clone();
        {
            let reason = format!("Untouched {DRAFT_DAYS} days");
            let mut rows = Vec::new();
            let due = due(index.values(), [], since);
            let drafts: Vec<String> = index
                .iter()
                .filter(|(k, p)| ages(p) && due.get(*k).is_some_and(|at| *at <= now))
                .map(|(k, _)| k.clone())
                .collect();
            for k in &drafts {
                let page = index.get_mut(k).unwrap();
                let mut row =
                    record::line(&page.maker.agent, "Page", "moved to the idea bin", k, k);
                row.reason = Some(reason.clone());
                let by = page.maker.clone();
                bin_page(
                    page,
                    &row.id,
                    BinInfo {
                        by,
                        reason: Some(reason.clone()),
                        at: now,
                        automatic: Some(true),
                    },
                );
                tidied.binned.push(k.clone());
                rows.push(row);
            }
            if !rows.is_empty() {
                let write = files::Replacement {
                    path: self.document(INDEX)?,
                    before: before.clone(),
                    after: encode(&index)?,
                };
                self.record_changes(vec![write], rows)?;
                before = encode(&index)?;
            }
        }
        // The drafts just binned count their time in the bin from now.
        let due = due(index.values(), notes.values(), since);
        let gone_by = |addr: &str| due.get(addr).is_some_and(|at| *at <= now);
        let mut gone = Gone::default();
        for (k, page) in &index {
            if page.state == PageState::IdeaBin {
                if gone_by(k) {
                    gone.pages.push(k.clone());
                }
                continue;
            }
            for piece in page.pieces.iter().filter(|p| p.state == PageState::IdeaBin) {
                if gone_by(&format!("{k}/{}", piece.name)) {
                    gone.pieces.push((k.clone(), piece.name.clone()));
                }
            }
        }
        gone.notes = notes
            .values()
            .filter(|n| n.binned.is_some() && gone_by(&format!("note:{}", n.id)))
            .map(|n| n.id.clone())
            .collect();
        tidied.deleted.extend(gone.pages.iter().cloned());
        tidied
            .deleted
            .extend(gone.pieces.iter().map(|(p, l)| format!("{p}/{l}")));
        tidied
            .deleted
            .extend(gone.notes.iter().map(|id| format!("note:{id}")));
        if !tidied.deleted.is_empty() {
            let reason = format!("{BIN_DAYS} days in the idea bin");
            self.purge(before, index, &gone, notes::PERSON, Some(&reason))?;
        }
        Ok(tidied)
    }
}

/// The free drafts as `align52 read` names them, after the board's pages.
pub(crate) fn free_line(index: &PageIndex) -> Option<String> {
    let free = &index.tidy.as_ref()?.free;
    let shown: Vec<_> = index
        .pages
        .iter()
        .map(key)
        .filter(|k| free.contains(k))
        .collect();
    (!shown.is_empty()).then(|| {
        format!(
            "Free drafts: {}. Show one again to take it over, or bin it with a reason.",
            shown.join(", ")
        )
    })
}

#[cfg(test)]
mod tests;
