//! Shared immutable generations. The folder lock still precedes every service
//! read (including recovery and the board ownership check). Watch notifications
//! schedule reads, but a notification needn't have arrived for a read to see
//! a replacement. A cached parse is never used for different document bytes.
use super::*;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

type Map = BTreeMap<String, BoardPage>;

#[derive(Clone, Debug, Default, PartialEq)]
pub(in crate::plan) struct Index(Arc<Map>);

impl Index {
    pub(super) fn same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}
impl std::ops::Deref for Index {
    type Target = Map;
    fn deref(&self) -> &Map {
        &self.0
    }
}
impl std::ops::DerefMut for Index {
    fn deref_mut(&mut self) -> &mut Map {
        Arc::make_mut(&mut self.0)
    }
}
impl<'a> IntoIterator for &'a Index {
    type Item = (&'a String, &'a BoardPage);
    type IntoIter = std::collections::btree_map::Iter<'a, String, BoardPage>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}
#[cfg(test)]
impl FromIterator<(String, BoardPage)> for Index {
    fn from_iter<I: IntoIterator<Item = (String, BoardPage)>>(iter: I) -> Self {
        Self(Arc::new(iter.into_iter().collect()))
    }
}

pub(in crate::plan) struct Generation {
    path: PathBuf,
    stamp: Option<files::Stamp>,
    notes: Mutex<Option<Arc<Notes>>>,
    pub(super) bin: Arc<Mutex<bin_disk::Cache>>,
    detail_stamp: Option<files::Stamp>,
    pub(super) disk: Option<String>,
    pub(in crate::plan) details: Option<String>,
    pub raw: Option<String>,
    pub pages: Index,
    pub observe: Vec<String>,
    pub legacy: bool,
    pub settled: std::sync::OnceLock<bool>,
}

// Only the lookup/publish operation holds this mutex. Never perform file I/O,
// parsing, or drop an evicted board while holding it.
static RECENT: Mutex<VecDeque<Arc<Generation>>> = Mutex::new(VecDeque::new());

pub(in crate::plan) fn load(root: &Path) -> Result<Arc<Generation>, Error> {
    let path = files::path(root, &format!("{DIR}/{INDEX}"))?;
    let stamp = files::stamp(&path)?;
    let detail_path = files::path(root, &format!("{DIR}/{}", compat::DETAILS))?;
    let detail_stamp = files::stamp(&detail_path)?;
    if stamp.is_some() {
        let mut recent = RECENT.lock().unwrap();
        if let Some(pos) = recent
            .iter()
            .position(|v| v.path == path && v.stamp == stamp && v.detail_stamp == detail_stamp)
        {
            let item = recent.remove(pos).unwrap();
            recent.push_front(item.clone());
            return Ok(item);
        }
    }
    let disk = files::optional(&path)?;
    let details = files::optional(&detail_path)?;
    if files::stamp(&path)? != stamp || files::stamp(&detail_path)? != detail_stamp {
        return Err(conflict());
    }
    let mut pages = parse(disk.as_deref())?;
    let raw = if let Some(raw) = &details {
        compat::restore(&mut pages, raw)?;
        encode(&pages)?
    } else {
        disk.clone()
    };
    let pages = Index(Arc::new(pages));
    let bin = RECENT
        .lock()
        .unwrap()
        .iter()
        .find(|v| v.path == path)
        .map(|v| v.bin.clone())
        .unwrap_or_default();
    let item = Arc::new(Generation {
        bin,
        notes: Default::default(),
        path,
        stamp,
        detail_stamp,
        disk,
        details,
        raw,
        observe: pages
            .iter()
            .filter(|(_, p)| p.followed_file.is_some() || !p.anchors.is_empty())
            .map(|(name, _)| name.clone())
            .collect(),
        legacy: pages.values().any(notes::legacy_note),
        settled: Default::default(),
        pages,
    });
    let mut recent = RECENT.lock().unwrap();
    let old = recent
        .iter()
        .position(|v| v.path == item.path)
        .and_then(|pos| recent.remove(pos))
        .or_else(|| {
            if recent.len() >= 32 {
                recent.pop_back()
            } else {
                None
            }
        });
    recent.push_front(item.clone());
    drop(recent);
    drop(old);
    Ok(item)
}

// Transaction callers can also pass arbitrary before/after strings. Exact
// equality, including whitespace, makes this independent of the last reader.
pub(in crate::plan) fn decode(raw: Option<&str>) -> Result<Index, Error> {
    let found = RECENT
        .lock()
        .unwrap()
        .iter()
        .find(|v| v.raw.as_deref() == raw)
        .cloned();
    match found {
        Some(item) => Ok(item.pages.clone()),
        None => Ok(Index(Arc::new(parse(raw)?))),
    }
}

#[cfg(test)]
impl IntoIterator for Index {
    type Item = (String, BoardPage);
    type IntoIter = std::collections::btree_map::IntoIter<String, BoardPage>;
    fn into_iter(self) -> Self::IntoIter {
        Arc::unwrap_or_clone(self.0).into_iter()
    }
}

pub(super) struct Notes {
    stamp: Option<files::Stamp>,
    pub rows: notes::NoteIndex,
    pub version: String,
}

impl Generation {
    pub(super) fn notes(&self, root: &Path) -> Result<Arc<Notes>, Error> {
        let path = files::path(root, &format!("{DIR}/{}", notes::NOTES))?;
        let stamp = files::stamp(&path)?;
        if let Some(item) = self.notes.lock().unwrap().as_ref()
            && stamp.is_some()
            && item.stamp == stamp
        {
            return Ok(item.clone());
        }
        let raw = compat::restore_notes(files::optional(&path)?, self.details.as_deref())?;
        if files::stamp(&path)? != stamp {
            return Err(conflict());
        }
        let notes = Arc::new(Notes {
            stamp,
            rows: notes::decode(raw.as_deref())?,
            version: notes::version_digest(self.raw.as_deref(), raw.as_deref()),
        });
        *self.notes.lock().unwrap() = Some(notes.clone());
        Ok(notes)
    }

    // An outside editor may ignore the folder lock while the record is
    // being read. Never publish a blend of two different generations.
    pub(super) fn validate(&self, root: &Path, notes: &Notes) -> Result<(), Error> {
        let note_path = files::path(root, &format!("{DIR}/{}", notes::NOTES))?;
        let detail_path = files::path(root, &format!("{DIR}/{}", compat::DETAILS))?;
        if files::stamp(&self.path)? != self.stamp
            || files::stamp(&detail_path)? != self.detail_stamp
            || (self.detail_stamp.is_none() && files::optional(&detail_path)? != self.details)
            || files::stamp(&note_path)? != notes.stamp
            || (self.stamp.is_none() && files::optional(&self.path)? != self.disk)
            || (notes.stamp.is_none()
                && notes::version_digest(
                    self.raw.as_deref(),
                    compat::restore_notes(files::optional(&note_path)?, self.details.as_deref())?
                        .as_deref(),
                ) != notes.version)
        {
            return Err(conflict());
        }
        Ok(())
    }
}
