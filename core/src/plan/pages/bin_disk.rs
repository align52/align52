//! Version history, disk accounting, and unreferenced file cleanup for the idea bin.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct PageHistory {
    /// Distinct file-digest lists per content version, newest first.
    pub versions: Vec<Vec<String>>,
    /// Every digest referenced by this page or any of its recorded versions.
    pub all: BTreeSet<String>,
}

pub(super) fn page_digests(page: &BoardPage) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for file in &page.files {
        if seen.insert(file.digest.clone()) {
            out.push(file.digest.clone());
        }
    }
    for piece in &page.pieces {
        if let Some(source) = &piece.source
            && seen.insert(source.file.digest.clone())
        {
            out.push(source.file.digest.clone());
        }
    }
    out
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())
}

fn file_bytes(root: &Path, digest: &str, cache: &mut BTreeMap<String, Option<u64>>) -> Option<u64> {
    if let Some(cached) = cache.get(digest) {
        return *cached;
    }
    let size = if valid_digest(digest) {
        files::path(root, &format!("{DIR}/pages/files/{digest}"))
            .ok()
            .and_then(|path| fs::metadata(path).ok())
            .filter(|meta| meta.is_file())
            .map(|meta| meta.len())
    } else {
        None
    };
    cache.insert(digest.to_owned(), size);
    size
}

// Keep only the inverse facts needed for accounting. Rename and creation
// boundaries still apply in reverse record order, even after an outside
// replacement, undo, or insertion with a timestamp before an older record.
#[derive(Default)]
pub(super) struct Cache {
    records: files::Records<Changes>,
    history: Option<(Index, BTreeMap<String, PageHistory>)>,
}

#[derive(Default)]
struct Changes {
    activity: Option<record::Activity>,
    renamed: Option<String>,
    pages: Vec<(String, Previous)>,
}
enum Previous {
    Created,
    Files(Vec<String>),
}
fn changes(name: &str, raw: &str) -> Changes {
    let activity = record::activity(name, raw);
    let Ok(row) = serde_json::from_str::<ProjectRecord>(raw) else {
        return Changes {
            activity,
            ..Default::default()
        };
    };
    Changes {
        activity,
        renamed: (row.action == "renamed area").then_some(row.place),
        pages: row
            .blocks
            .unwrap_or_default()
            .into_iter()
            .filter_map(|block| {
                let name = block.at.strip_prefix("page/")?;
                let previous = match block.previous {
                    None => Previous::Created,
                    Some(raw) => Previous::Files(page_digests(&serde_json::from_str(&raw).ok()?)),
                };
                Some((name.to_owned(), previous))
            })
            .collect(),
    }
}

/// Permanent deletion always calculates reachability afresh.
pub(super) fn history(root: &Path, index: &Index) -> Result<BTreeMap<String, PageHistory>, Error> {
    let mut records = files::Records::default();
    records.refresh(root, changes)?;
    Ok(replay(index, &records))
}

fn replay(index: &Index, records: &files::Records<Changes>) -> BTreeMap<String, PageHistory> {
    let mut out: BTreeMap<String, PageHistory> = index
        .iter()
        .map(|(key, page)| {
            let current = page_digests(page);
            let all: BTreeSet<String> = current.iter().cloned().collect();
            (
                key.clone(),
                PageHistory {
                    versions: vec![current],
                    all,
                },
            )
        })
        .collect();
    let mut owner: BTreeMap<String, String> =
        index.keys().map(|k| (k.clone(), k.clone())).collect();
    for row in records.iter().rev() {
        if owner.is_empty() {
            break;
        }
        if let Some(place) = &row.renamed {
            for (addr, prev) in &row.pages {
                if matches!(prev, Previous::Created)
                    && let Some(current_key) = owner.get(addr).cloned()
                    && let Some((_, leaf)) = addr.rsplit_once('/')
                {
                    owner.insert(format!("{place}/{leaf}"), current_key);
                }
            }
        }
        for (addr, prev) in &row.pages {
            let Some(current_key) = owner.get(addr) else {
                continue;
            };
            match prev {
                Previous::Files(digests) => {
                    let entry = out.get_mut(current_key).unwrap();
                    entry.all.extend(digests.iter().cloned());
                    if entry.versions.last() != Some(digests) {
                        entry.versions.push(digests.clone());
                    }
                }
                Previous::Created if row.renamed.is_none() => {
                    owner.remove(addr);
                }
                Previous::Created => {}
            }
        }
    }
    out
}

impl Cache {
    fn refresh(&mut self, root: &Path) -> Result<(), Error> {
        // A partial refresh or a stats pass that found a changed record
        // invalidates any accounting derived from the previous history.
        let previous = self.history.take();
        if !self.records.refresh(root, changes)? {
            self.history = previous;
        }
        Ok(())
    }

    pub(super) fn activity(&mut self, root: &Path) -> Result<Vec<record::Activity>, Error> {
        self.refresh(root)?;
        Ok(self
            .records
            .iter()
            .filter_map(|r| r.activity.clone())
            .collect())
    }
}

/// Summarize removable version files and disk sizes for the idea bin.
/// Returns `None` when nothing is in the idea bin.
pub(super) fn summarize(
    root: &Path,
    index: &Index,
    cache: &mut Cache,
) -> Result<Option<BinDisk>, Error> {
    let has_binned = index.values().any(|page| {
        page.state == PageState::IdeaBin
            || page.pieces.iter().any(|p| p.state == PageState::IdeaBin)
    });
    if !has_binned {
        return Ok(None);
    }
    cache.refresh(root)?;
    if cache
        .history
        .as_ref()
        .is_some_and(|(old, _)| !old.same(index))
    {
        cache.history = None;
    }
    let (_, hist) = cache
        .history
        .get_or_insert_with(|| (index.clone(), replay(index, &cache.records)));
    // Prices depend on the files still present. Re-stat the referenced
    // digests, including those missing in the previous generation.
    let mut live_digests = BTreeSet::new();
    for (key, page) in index {
        if page.state != PageState::IdeaBin
            && let Some(h) = hist.get(key)
        {
            live_digests.extend(h.all.iter().cloned());
        }
    }
    let mut cache = BTreeMap::new();
    let mut binned_refs: BTreeMap<String, usize> = BTreeMap::new();
    for (key, page) in index {
        if page.state != PageState::IdeaBin {
            continue;
        }
        if let Some(h) = hist.get(key) {
            for digest in &h.all {
                if !live_digests.contains(digest) && file_bytes(root, digest, &mut cache).is_some()
                {
                    *binned_refs.entry(digest.clone()).or_insert(0) += 1;
                }
            }
        }
    }

    let mut entries = Vec::new();
    let mut total_digests = BTreeSet::new();

    for (key, page) in index {
        if page.state == PageState::IdeaBin {
            let mut files = Vec::new();
            let mut seen = BTreeSet::new();
            if let Some(h) = hist.get(key) {
                let count = h.versions.len();
                for (idx, version_digests) in h.versions.iter().enumerate() {
                    let version = (count - idx) as u32;
                    for digest in version_digests {
                        if !seen.insert(digest.clone()) || live_digests.contains(digest) {
                            continue;
                        }
                        if let Some(bytes) = file_bytes(root, digest, &mut cache) {
                            total_digests.insert(digest.clone());
                            files.push(BinFile {
                                version,
                                digest: digest.clone(),
                                bytes,
                                shared: binned_refs.get(digest).copied().unwrap_or(0) > 1,
                            });
                        }
                    }
                }
            }
            let bytes = files.iter().map(|f| f.bytes).sum();
            entries.push(BinEntryDisk {
                address: key.clone(),
                files,
                bytes,
            });
            continue;
        }
        for piece in &page.pieces {
            if piece.state != PageState::IdeaBin {
                continue;
            }
            let bytes = content::piece_size(root, page, piece);
            entries.push(BinEntryDisk {
                address: format!("{key}/{}", piece.name),
                files: vec![],
                bytes,
            });
        }
    }

    let file_count = total_digests.len() as u32;
    let total_bytes = total_digests
        .iter()
        .filter_map(|digest| file_bytes(root, digest, &mut cache))
        .sum();
    Ok(Some(BinDisk {
        entries,
        file_count,
        total_bytes,
    }))
}

/// Remove files under `pages/files/` for every candidate digest not kept by
/// any remaining page or recorded version of a remaining page.
pub(super) fn remove_unused_files(
    root: &Path,
    candidates: &BTreeSet<String>,
    kept: &BTreeSet<String>,
) {
    for digest in candidates.difference(kept) {
        if !valid_digest(digest) {
            continue;
        }
        if let Ok(path) = files::path(root, &format!("{DIR}/pages/files/{digest}")) {
            let _ = fs::remove_file(path);
        }
    }
}
