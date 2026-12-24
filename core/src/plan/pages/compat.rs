//! 4.0.2 decodes the entire index with a closed PageState enum and drops
//! unfamiliar fields on save. Give it ordinary drafts and keep newer details
//! with the same transaction, outside its read/modify/write set.
use super::*;
use serde::{Deserialize, Serialize};

pub(in crate::plan) const DETAILS: &str = "pages/details.json";

#[derive(Default, Serialize, Deserialize)]
struct Companion {
    pages: BTreeMap<String, Details>,
    notes: BTreeMap<String, NoteMachines>,
}

#[derive(Serialize, Deserialize)]
struct NoteMachines {
    time: Time,
    maker: Option<String>,
    bin: Option<(Time, String)>,
}

fn take_bin(info: &mut Option<BinInfo>) -> Option<(Time, String)> {
    let b = info.as_mut()?;
    Some((b.at, b.by.target.take()?))
}

fn restore_bin(info: &mut Option<BinInfo>, saved: Option<&(Time, String)>) {
    if let (Some(b), Some((at, target))) = (info, saved)
        && b.at == *at
    {
        b.by.target = Some(target.clone());
    }
}

#[derive(Serialize, Deserialize)]
struct Details {
    time: Time,
    digest: String,
    chosen: bool,
    kept: Option<bool>,
    bin: Option<(Time, String)>,
    piece_bins: BTreeMap<String, (Time, String)>,
    chosen_note: Option<String>,
    pieces: BTreeMap<String, (bool, Option<String>)>,
    maker_target: Option<String>,
    anchors: BTreeMap<usize, PageAnchor>,
    rank: Option<Time>,
    touched: Option<Time>,
    answers: Option<PageAnswersSpec>,
    run_reason: Option<String>,
    runnable: Option<bool>,
}

impl Details {
    fn extract(page: &mut BoardPage) -> Option<Self> {
        fn draft(state: &mut PageState) -> bool {
            if *state != PageState::Chosen {
                return false;
            }
            *state = PageState::Draft;
            true
        }
        let chosen = draft(&mut page.state);
        let bin = take_bin(&mut page.binned);
        let mut piece_bins = BTreeMap::new();
        let mut pieces = BTreeMap::new();
        for piece in &mut page.pieces {
            if let Some(info) = take_bin(&mut piece.binned) {
                piece_bins.insert(piece.name.clone(), info);
            }
            let picked = draft(&mut piece.state);
            if picked || piece.label.is_some() {
                pieces.insert(piece.name.clone(), (picked, piece.label.take()));
            }
        }
        let mut anchors = BTreeMap::new();
        for (position, anchor) in page.anchors.iter_mut().enumerate() {
            if anchor.target.is_some() || anchor.project_id.is_some() || anchor.checkout.is_some() {
                anchors.insert(position, anchor.clone());
                anchor.target = None;
                anchor.project_id = None;
                anchor.checkout = None;
            }
        }
        // The released end_pages automatically bins a session's drafts.
        let kept = page.kept_on_board;
        if chosen || pieces.values().any(|(picked, _)| *picked) {
            page.kept_on_board = Some(true);
        }
        if !chosen
            && bin.is_none()
            && piece_bins.is_empty()
            && pieces.is_empty()
            && anchors.is_empty()
            && page.chosen_note.is_none()
            && page.maker.target.is_none()
            && page.rank.is_none()
            && page.touched.is_none()
            && page.answers.is_none()
            && page.run_reason.is_none()
            && page.runnable.is_none()
        {
            return None;
        }
        Some(Self {
            time: page.time,
            digest: page.files[0].digest.clone(),
            chosen,
            kept,
            bin,
            piece_bins,
            pieces,
            anchors,
            chosen_note: page.chosen_note.take(),
            maker_target: page.maker.target.take(),
            rank: page.rank.take(),
            touched: page.touched.take(),
            answers: page.answers.take(),
            run_reason: page.run_reason.take(),
            runnable: page.runnable.take(),
        })
    }

    fn matches(&self, page: &BoardPage) -> bool {
        page.time == self.time && page.files[0].digest == self.digest
    }

    fn restore(&self, page: &mut BoardPage) {
        // A 4.0.2 save can change position, version, bin or build status.
        // Never replace those fields with a stale copy of the page.
        restore_bin(&mut page.binned, self.bin.as_ref());
        if (self.chosen || self.pieces.values().any(|(picked, _)| *picked))
            && page.kept_on_board == Some(true)
        {
            page.kept_on_board = self.kept;
        }
        if self.chosen && page.state == PageState::Draft {
            page.state = PageState::Chosen;
        }
        for piece in &mut page.pieces {
            restore_bin(&mut piece.binned, self.piece_bins.get(&piece.name));
            if let Some((picked, label)) = self.pieces.get(&piece.name) {
                if *picked && piece.state == PageState::Draft {
                    piece.state = PageState::Chosen;
                }
                piece.label.clone_from(label);
            }
        }
        for (position, anchor) in page.anchors.iter_mut().enumerate() {
            if let Some(saved) = self.anchors.get(&position)
                && saved.path == anchor.path
                && saved.symbol == anchor.symbol
            {
                anchor.target.clone_from(&saved.target);
                anchor.project_id = saved.project_id;
                anchor.checkout.clone_from(&saved.checkout);
            }
        }
        page.chosen_note.clone_from(&self.chosen_note);
        page.maker.target.clone_from(&self.maker_target);
        page.rank = self.rank;
        page.touched = self.touched;
        page.answers.clone_from(&self.answers);
        page.run_reason.clone_from(&self.run_reason);
        page.runnable = self.runnable;
    }
}

pub(super) fn restore(index: &mut BTreeMap<String, BoardPage>, raw: &str) -> Result<(), Error> {
    let details = serde_json::from_str::<Companion>(raw)
        .map_err(files::read_err)?
        .pages;
    // An area may have been renamed by the older app. Match only orphaned
    // addresses with an unambiguous original, never a second copy of a live page.
    let mut renamed = BTreeMap::new();
    for (name, saved) in &details {
        if !index.contains_key(name) {
            renamed
                .entry((saved.time, &saved.digest))
                .and_modify(|v| *v = None)
                .or_insert(Some(saved));
        }
    }
    for (name, page) in index {
        if let Some(saved) = details.get(name).filter(|d| d.matches(page)) {
            saved.restore(page);
        } else if let Some(Some(saved)) = renamed.get(&(page.time, &page.files[0].digest)) {
            saved.restore(page);
        }
    }
    Ok(())
}

fn companion(raw: Option<&str>) -> Result<Companion, Error> {
    raw.map(serde_json::from_str)
        .transpose()
        .map(Option::unwrap_or_default)
        .map_err(files::read_err)
}

pub(in crate::plan) fn restore_notes(
    raw: Option<String>,
    details: Option<&str>,
) -> Result<Option<String>, Error> {
    if raw.is_none() || details.is_none() {
        return Ok(raw);
    }
    let saved = companion(details)?.notes;
    if saved.is_empty() {
        return Ok(raw);
    }
    let mut notes = notes::decode(raw.as_deref())?;
    for (id, note) in &mut notes {
        if let Some(machine) = saved.get(id).filter(|m| m.time == note.time) {
            note.maker.target.clone_from(&machine.maker);
            restore_bin(&mut note.binned, machine.bin.as_ref());
        }
    }
    notes::encode(&notes)
}

pub(in crate::plan) fn replacements(
    plan: &Plan,
    edits: &[files::Replacement],
) -> Result<Option<Vec<files::Replacement>>, Error> {
    let at = |file: &str| {
        edits
            .iter()
            .position(|e| e.path == plan.root.join(DIR).join(file))
    };
    let index = at(INDEX);
    let note_file = at(notes::NOTES);
    if index.is_none() && note_file.is_none() {
        return Ok(None);
    }
    let current = snapshot::load(&plan.root)?;
    let mut saved = companion(current.details.as_deref())?;
    let mut disk = edits.to_vec();
    if let Some(i) = index {
        if current.raw != edits[i].before {
            return Err(conflict());
        }
        let mut pages = parse(edits[i].after.as_deref())?;
        saved.pages = pages
            .iter_mut()
            .filter_map(|(name, page)| Details::extract(page).map(|d| (name.clone(), d)))
            .collect();
        disk[i].before.clone_from(&current.disk);
        disk[i].after = encode(&pages)?;
    }
    if let Some(i) = note_file {
        let original = files::optional(&edits[i].path)?;
        if restore_notes(original.clone(), current.details.as_deref())? != edits[i].before {
            return Err(conflict());
        }
        let mut notes = notes::decode(edits[i].after.as_deref())?;
        saved.notes.clear();
        for (id, note) in &mut notes {
            let maker = note.maker.target.take();
            let bin = take_bin(&mut note.binned);
            if maker.is_some() || bin.is_some() {
                saved.notes.insert(
                    id.clone(),
                    NoteMachines {
                        time: note.time,
                        maker,
                        bin,
                    },
                );
            }
        }
        disk[i].before = original;
        disk[i].after = notes::encode(&notes)?;
    }
    let empty = saved.pages.is_empty() && saved.notes.is_empty();
    if empty && current.details.is_none() {
        return Ok(None);
    }
    disk.insert(
        disk.len() - 1,
        files::Replacement {
            path: plan.document(DETAILS)?,
            before: current.details.clone(),
            after: (!empty)
                .then(|| serde_json::to_string(&saved).map_err(files::write_err))
                .transpose()?,
        },
    );
    Ok(Some(disk))
}

#[cfg(test)]
pub(super) fn save_with_402(root: &Path) {
    released::save(root);
}

#[cfg(test)]
mod released {
    use align52_proto::{SessionId, Time};
    use serde::{Deserialize, Serialize};

    // Frozen index types from a8f8dee0:core/proto/src/pages.rs. In particular
    // an unknown state fails the entire map and an ordinary save drops extra fields.
    #[derive(Serialize, Deserialize)]
    #[serde(rename_all = "snake_case")]
    pub enum PageState {
        Draft,
        Truth,
        IdeaBin,
    }
    macro_rules! fields {
        ($name:ident { $($(#[$attr:meta])* $field:ident : $ty:ty),* $(,)? }) => {
            #[derive(Serialize, Deserialize)]
            pub struct $name { $( $(#[$attr])* pub $field: $ty),* }
        };
    }
    fields!(PageMaker {
        agent: String,
        session: Option<SessionId>,
    });
    fields!(BinInfo {
        by: PageMaker,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        at: Time,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        automatic: Option<bool>,
    });
    fields!(PieceSource {
        file: PageFile,
        form: String,
        selector: Option<String>,
    });
    fields!(PagePiece {
        name: String,
        state: PageState,
        source: Option<PieceSource>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        binned: Option<BinInfo>,
    });
    fields!(PageAnchor {
        path: String,
        symbol: Option<String>,
        fingerprint: Option<String>,
        seen: Option<Time>,
    });
    fields!(PageFile {
        name: String,
        digest: String,
    });
    fields!(AnchorWatch {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        changed: Option<bool>,
        file: Option<String>, located: bool, acknowledgments: u8, notified: Option<String>
    });
    fields!(PagePlace { x: i32, y: i32 });
    fields!(BoardNote {
        id: String,
        text: String,
        maker: PageMaker,
        time: Time,
        version: String,
        place: Option<PagePlace>,
        on: Option<String>,
        binned: Option<BinInfo>,
    });
    fields!(BoardPage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kept_on_board: Option<bool>,
        place: Option<PagePlace>,
        generation: Option<String>, followed_file: Option<String>, anchor_watch: Option<Vec<AnchorWatch>>,
        area: Option<String>,
        name: String,
        title: String,
        form: String,
        files: Vec<PageFile>,
        maker: PageMaker,
        time: Time,
        version: String,
        state: PageState,
        selected: Option<String>,
        pieces: Vec<PagePiece>,
        threads: Vec<String>,
        anchors: Vec<PageAnchor>,
        described_files_changed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        binned: Option<BinInfo>,
    });

    pub(super) fn save(root: &std::path::Path) {
        use std::{collections::BTreeMap, fs};
        let pages = root.join(super::DIR).join("pages");
        let index = pages.join("index.json");
        let notes = pages.join("notes.json");
        let entries: BTreeMap<String, BoardNote> =
            serde_json::from_slice(&fs::read(&notes).unwrap()).unwrap();
        fs::write(notes, serde_json::to_vec_pretty(&entries).unwrap()).unwrap();
        let mut read: BTreeMap<String, BoardPage> =
            serde_json::from_slice(&fs::read(&index).unwrap()).unwrap();
        assert_eq!(read.len(), 2);
        for (key, page) in &read {
            assert_eq!(key, &format!("app/{}", page.name));
            assert!(!page.files.is_empty());
            for file in &page.files {
                let bytes = fs::read(pages.join("files").join(&file.digest)).unwrap();
                assert_eq!(super::agreement::digest(&bytes), file.digest);
            }
        }
        let page = read.get_mut("app/board").unwrap();
        assert!(matches!(page.state, PageState::Draft));
        assert!(matches!(page.pieces[0].state, PageState::Draft));
        assert_eq!(page.kept_on_board, Some(true));
        page.version = "moved-by-402".into();
        page.place = Some(PagePlace { x: 18, y: 23 });
        fs::write(index, serde_json::to_string_pretty(&read).unwrap() + "\n").unwrap();
    }
}
