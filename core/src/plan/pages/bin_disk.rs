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

/// Walk the project's record once in reverse to collect each current page's
/// content versions and every file digest held by its history.
pub(super) fn history(root: &Path, index: &Index) -> Result<BTreeMap<String, PageHistory>, Error> {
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
    if out.is_empty() {
        return Ok(out);
    }
    let mut owner: BTreeMap<String, String> =
        index.keys().map(|k| (k.clone(), k.clone())).collect();
    for path in files::listed(root, "record", "jsonl")?.into_iter().rev() {
        if owner.is_empty() {
            break;
        }
        let Some(raw) = files::document(root, &path)? else {
            continue;
        };
        let Ok(row) = serde_json::from_str::<ProjectRecord>(&raw) else {
            continue;
        };
        let Some(blocks) = row.blocks else {
            continue;
        };
        if row.action == "renamed area" {
            for block in &blocks {
                if block.previous.is_none()
                    && let Some(new_addr) = block.at.strip_prefix("page/")
                    && let Some(current_key) = owner.get(new_addr).cloned()
                    && let Some((_, leaf)) = new_addr.rsplit_once('/')
                {
                    owner.insert(format!("{}/{leaf}", row.place), current_key);
                }
            }
        }
        for block in &blocks {
            let Some(addr) = block.at.strip_prefix("page/") else {
                continue;
            };
            let Some(current_key) = owner.get(addr).cloned() else {
                continue;
            };
            if let Some(prev_json) = &block.previous {
                if let Ok(prev_page) = serde_json::from_str::<BoardPage>(prev_json) {
                    let digests = page_digests(&prev_page);
                    if let Some(entry) = out.get_mut(&current_key) {
                        entry.all.extend(digests.iter().cloned());
                        if entry.versions.last() != Some(&digests) {
                            entry.versions.push(digests);
                        }
                    }
                }
            } else if row.action != "renamed area" {
                owner.remove(addr);
            }
        }
    }
    Ok(out)
}

/// Summarize removable version files and disk sizes for the idea bin.
/// Returns `None` when nothing is in the idea bin.
pub(super) fn summarize(root: &Path, index: &Index) -> Result<Option<BinDisk>, Error> {
    let has_binned = index.values().any(|page| {
        page.state == PageState::IdeaBin
            || page.pieces.iter().any(|p| p.state == PageState::IdeaBin)
    });
    if !has_binned {
        return Ok(None);
    }
    let hist = history(root, index)?;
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
