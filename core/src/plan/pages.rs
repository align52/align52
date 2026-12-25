//! Page contents are immutable. Only metadata participates in the plan's
//! journal, so its ordinary take-back restores both metadata and original bytes.
use super::*;
use dom_query::Document;
use std::collections::BTreeSet;

pub(crate) mod anchors;
pub(crate) mod answers;
mod bin_disk;
mod changed;
pub(crate) use changed::git;
mod code;
pub(super) mod compat;
mod content;
mod follow;
pub(crate) mod notes;
mod order;
pub(crate) mod publish;
#[path = "pages_run.rs"]
pub(crate) mod run;
pub(crate) mod service;
mod text;
pub(crate) mod tidy;
pub(crate) mod turns;
pub(super) const INDEX: &str = "pages/index.json";
pub(super) mod snapshot;
use snapshot::Index;
pub(super) use snapshot::decode;

pub(crate) fn stored_file(bytes: &[u8]) -> String {
    format!("{DIR}/pages/files/{}", agreement::digest(bytes))
}

fn parse(raw: Option<&str>) -> Result<BTreeMap<String, BoardPage>, Error> {
    let mut index: BTreeMap<String, BoardPage> = raw
        .map(serde_json::from_str)
        .transpose()
        .map(Option::unwrap_or_default)
        .map_err(files::read_err)?;
    if index
        .iter()
        .any(|(name, page)| page.files.is_empty() || key(page) != *name)
    {
        return Err(files::read_err("invalid page index"));
    }
    // Older clients could store a native Windows separator in --describes.
    for page in index.values_mut() {
        page.publication = None;
        page.publish_folder = None;
        for anchor in &mut page.anchors {
            if anchor.path.contains('\\') {
                anchor.path = anchor.path.replace('\\', "/");
            }
        }
    }
    Ok(index)
}
pub(super) fn encode(index: &BTreeMap<String, BoardPage>) -> Result<Option<String>, Error> {
    if index.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        serde_json::to_string_pretty(index).map_err(files::write_err)? + "\n",
    ))
}
pub(crate) fn key(p: &BoardPage) -> String {
    p.area
        .as_ref()
        .map_or_else(|| p.name.clone(), |a| format!("{a}/{}", p.name))
}
pub(crate) fn state_word(s: PageState) -> &'static str {
    match s {
        PageState::Truth => "truth",
        PageState::Chosen => "chosen",
        PageState::Draft => "draft",
        PageState::IdeaBin => "idea bin",
    }
}
fn areas(index: &Index) -> BTreeSet<&str> {
    index.values().filter_map(|p| p.area.as_deref()).collect()
}
pub(crate) fn summary(index: &PageIndex) -> String {
    let visible: Vec<_> = index
        .pages
        .iter()
        .filter(|p| p.state != PageState::IdeaBin)
        .collect();
    let pages = if visible.is_empty() {
        "The board is empty.".to_owned()
    } else {
        visible
            .iter()
            .map(|p| {
                let mut line = if let Some(copy) = &p.publication {
                    format!("{} ({})", key(p), publish::label(copy, &p.version))
                } else {
                    format!("{} ({})", key(p), state_word(p.state))
                };
                if let Some(reason) = &p.run_reason {
                    line.push_str(&format!(" — Run requested: {reason}"));
                }
                line
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let pages = match tidy::free_line(index) {
        Some(free) => format!("{pages}\n{free}"),
        None => pages,
    };
    if index.areas.is_empty() {
        pages
    } else {
        format!("Areas: {}.\n{pages}", index.areas.join(", "))
    }
}

fn distance(a: &str, b: &str) -> usize {
    let b: Vec<_> = b.chars().collect();
    let mut row: Vec<_> = (0..=b.len()).collect();
    for x in a.chars() {
        let mut diag = row[0];
        row[0] += 1;
        for (i, y) in b.iter().enumerate() {
            let prev = row[i + 1];
            row[i + 1] = (diag + usize::from(x != *y)).min(row[i] + 1).min(prev + 1);
            diag = prev;
        }
    }
    row[b.len()]
}
pub(crate) fn nearest(name: &str, names: impl IntoIterator<Item = String>) -> String {
    let mut ranked: Vec<_> = names.into_iter().map(|n| (distance(name, &n), n)).collect();
    ranked.sort();
    ranked.truncate(3);
    if ranked.is_empty() {
        "none yet".into()
    } else {
        ranked
            .into_iter()
            .map(|(_, n)| n)
            .collect::<Vec<_>>()
            .join(", ")
    }
}
fn occupied(index: &Index, name: &str) -> bool {
    index.contains_key(name)
        || name.rsplit_once('/').is_some_and(|(parent, leaf)| {
            index
                .get(parent)
                .is_some_and(|p| p.pieces.iter().any(|piece| piece.name == leaf))
        })
}

fn exact(index: &Index, name: &str) -> Option<(String, Option<String>)> {
    if index.contains_key(name) {
        return Some((name.into(), None));
    }
    if let Some((parent, piece)) = name.rsplit_once('/')
        && index
            .get(parent)
            .is_some_and(|p| p.pieces.iter().any(|i| i.name == piece))
    {
        return Some((parent.into(), Some(piece.into())));
    }
    None
}

fn address(parent: &str, piece: Option<&str>) -> String {
    piece.map_or_else(|| parent.to_owned(), |p| format!("{parent}/{p}"))
}

fn resolve(index: &Index, name: &str) -> Result<(String, Option<String>), Error> {
    if let Some(target) = exact(index, name) {
        return Ok(target);
    }
    if !name.contains('/') {
        let mut matches = Vec::new();
        for (parent, page) in index {
            if page.name == name {
                matches.push((parent.clone(), None));
            }
            if page.pieces.iter().any(|piece| piece.name == name) {
                matches.push((parent.clone(), Some(name.to_owned())));
            }
        }
        if matches.len() == 1 {
            return Ok(matches.pop().unwrap());
        }
        if !matches.is_empty() {
            let names = matches
                .iter()
                .map(|(p, leaf)| address(p, leaf.as_deref()))
                .collect::<Vec<_>>();
            return Err(invalid(format!(
                "Several pages or pieces named {name}. Use a full address: {}.",
                names.join(", ")
            )));
        }
    }
    let names = index
        .iter()
        .filter(|(_, p)| p.state != PageState::IdeaBin)
        .flat_map(|(k, p)| {
            std::iter::once(k.clone()).chain(
                p.pieces
                    .iter()
                    .filter(|i| i.state != PageState::IdeaBin)
                    .map(move |i| format!("{k}/{}", i.name)),
            )
        });
    Err(Error::new(
        Code::Gone,
        format!(
            "No page or piece named {name}. Use align52 read to choose a name. Nearest: {}.",
            nearest(name, names)
        ),
    ))
}
/// Old notebooks acquire virtual cell names on read. Only materialize the
/// addressed notebook during an edit so other pages keep their undo history.
pub(super) fn resolve_saved(
    root: &Path,
    index: &mut Index,
    name: &str,
) -> Result<(String, Option<String>), Error> {
    if !name.contains('/')
        && !index.contains_key(name)
        && index.values().any(|p| p.form == "notebook")
    {
        let mut projected = index.clone();
        run::include_saved_cells(root, &mut projected, None);
        let target = resolve(&projected, name)?;
        if let Some(page) = projected.remove(&target.0) {
            index.insert(target.0.clone(), page);
        }
        Ok(target)
    } else {
        run::include_saved_cells(root, index, Some(name));
        resolve(index, name)
    }
}
/// Usage needs titles, areas and anchors only. It never uses the bin's disk
/// prices, saved notebook cells, or note bodies.
pub(crate) fn statistics(root: &Path) -> Result<(Vec<BoardPage>, Vec<record::Activity>), Error> {
    let current = snapshot::load(root)?;
    let lines = current.bin.lock().unwrap().activity(root)?;
    Ok((current.pages.values().cloned().collect(), lines))
}

pub(crate) fn index(root: &Path) -> Result<PageIndex, Error> {
    list_index(root, true)
}

pub(super) fn read_index(root: &Path, include_bin: bool) -> Result<PageIndex, Error> {
    folder_lock(root, |root| {
        board::guard(root)?;
        transaction::require_settled(root)?;
        list_index(root, include_bin)
    })
}

fn list_index(root: &Path, include_bin: bool) -> Result<PageIndex, Error> {
    let current = snapshot::load(root)?;
    let mut index = current.pages.clone();
    let notes = current.notes(root)?;
    run::include_saved_cells(root, &mut index, None);
    let bin_disk = if include_bin {
        bin_disk::summarize(root, &index, &mut current.bin.lock().unwrap())?
    } else {
        None
    };
    current.validate(root, &notes)?;
    let mut list = PageIndex {
        project: None,
        epoch: None,
        preview: None,
        areas: areas(&index).into_iter().map(str::to_owned).collect(),
        version: notes.version.clone(),
        pages: index.values().cloned().collect(),
        notes: notes.rows.values().cloned().collect(),
        next: None,
        bin_disk,
        tidy: None,
    };
    publish::include(root, &mut list);
    Ok(list)
}

fn personal_action<'a>(
    index: &'a mut Index,
    maker: &PageMaker,
    name: &str,
    version: &str,
) -> Result<&'a mut BoardPage, Error> {
    if maker.agent != "you" || maker.session.is_some() {
        return Err(invalid("Only the person can remove or restore a page."));
    }
    index
        .get_mut(name)
        .filter(|p| p.version == version)
        .ok_or_else(conflict)
}
fn area_members(
    index: &Index,
    maker: &PageMaker,
    area: &str,
    versions: &BTreeMap<String, String>,
) -> Result<Vec<String>, Error> {
    let members: BTreeMap<_, _> = index
        .iter()
        .filter(|(_, p)| p.area.as_deref() == Some(area))
        .map(|(name, p)| (name.clone(), p.version.clone()))
        .collect();
    if maker.agent != "you" || maker.session.is_some() || members.is_empty() || &members != versions
    {
        return Err(conflict());
    }
    Ok(members.into_keys().collect())
}
fn bin_page(page: &mut BoardPage, record: &str, info: BinInfo) {
    page.state = PageState::IdeaBin;
    page.version = record.to_owned();
    page.binned = Some(info);
    for piece in &mut page.pieces {
        piece.state = PageState::IdeaBin;
    }
}
/// Follow the committed inverses by digest. An area rename moves a page to a new address,
/// and a thread rewrite can change an archived page without taking it out of the bin.
fn state_before_bin(root: &Path, name: &str, page: &BoardPage) -> Result<Option<BoardPage>, Error> {
    let mut address = name.to_owned();
    let mut digest = agreement::digest(&serde_json::to_vec(page).map_err(files::write_err)?);
    let direct = format!("record/{}.jsonl", page.version);
    let direct = page
        .version
        .bytes()
        .all(|b| b.is_ascii_hexdigit() || b == b'-')
        && files::document(root, &direct)?.is_some();
    let paths = if direct {
        vec![format!("record/{}.jsonl", page.version)]
    } else {
        files::listed(root, "record", "jsonl")?
    };
    for path in paths.into_iter().rev() {
        let Some(raw) = files::document(root, &path)? else {
            continue;
        };
        let row: ProjectRecord = serde_json::from_str(&raw).map_err(files::read_err)?;
        let blocks = row.blocks.unwrap_or_default();
        let key = format!("page/{address}");
        let Some(block) = blocks
            .iter()
            .find(|b| b.at == key && b.written_digest.as_ref() == Some(&digest))
        else {
            continue;
        };
        let previous = match &block.previous {
            Some(previous) => previous,
            None if row.action == "renamed area" => {
                address = format!("{}/{}", row.place, page.name);
                let old = format!("page/{address}");
                let Some(previous) = blocks
                    .iter()
                    .find(|b| b.at == old)
                    .and_then(|b| b.previous.as_ref())
                else {
                    break;
                };
                previous
            }
            None => break,
        };
        let before: BoardPage = serde_json::from_str(previous).map_err(files::read_err)?;
        if before.state != PageState::IdeaBin {
            return Ok(Some(before));
        }
        digest = agreement::digest(previous.as_bytes());
    }
    Ok(None)
}
/// Idea bin entries to delete for good: pages, pieces of pages on the board by parent and name, notes.
#[derive(Default)]
pub(super) struct Gone {
    pub pages: Vec<String>,
    pub pieces: Vec<(String, String)>,
    pub notes: BTreeSet<String>,
}
fn remove_page(index: &mut Index, name: &str) {
    let removed = index.remove(name).unwrap();
    let mut ends = BTreeSet::from([name.to_owned()]);
    ends.extend(
        removed
            .pieces
            .iter()
            .map(|piece| format!("{name}/{}", piece.name))
            .filter(|addr| !index.contains_key(addr)),
    );
    for page in index.values_mut() {
        page.threads.retain(|to| !ends.contains(to));
    }
}

/// The worker reads a generation under the normal folder lock, releases it
/// for source reads and Git, then checks the addressed page again under the
/// publication lock. An unrelated page can change without losing its edit.
struct Prepared {
    before: Index,
    check_show: bool,
    addressed: Option<(String, Option<String>)>,
    anchors: Vec<PageAnchor>,
    watches: Option<Vec<AnchorWatch>>,
    followed_file: Option<String>,
}

fn page_anchors(names: &[String], origin: Option<&board::RemoteEdit>) -> Vec<PageAnchor> {
    names
        .iter()
        .map(|s| {
            let (path, symbol) = s
                .split_once(':')
                .map_or((s.as_str(), None), |(p, s)| (p, Some(s.to_owned())));
            PageAnchor {
                target: origin.map(|r| r.member.target.to_string()),
                project_id: origin.map(|r| r.member.project_id),
                checkout: origin.map(|r| r.member.checkout.clone()),
                path: path.replace('\\', "/"),
                symbol,
                fingerprint: None,
                seen: None,
            }
        })
        .collect()
}

impl Prepared {
    fn new(
        root: &Path,
        checkout: &Path,
        edit: &PageEdit,
        input: &[Vec<u8>],
        turn: Option<&turns::Evidence>,
        mut origin: Option<&mut board::RemoteEdit>,
        mut before: Index,
    ) -> Result<Self, Error> {
        let mut addressed = None;
        let mut followed_file = None;
        let (anchors, watches) = match edit {
            PageEdit::Show(_) | PageEdit::Paper { .. } => {
                let (show, names) = match edit {
                    PageEdit::Show(show) => (show, show.anchors.clone()),
                    PageEdit::Paper { show, original, .. } => {
                        let names = match original {
                            Some(key) => before
                                .get(key)
                                .ok_or_else(conflict)?
                                .anchors
                                .iter()
                                .map(board::anchor_name)
                                .collect(),
                            None => show.anchors.clone(),
                        };
                        (show.as_ref(), names)
                    }
                    _ => unreachable!(),
                };
                if let (Some(first), Some(bytes)) = (show.files.first(), input.first()) {
                    let form = content::form(first, &String::from_utf8_lossy(bytes));
                    followed_file = follow::source(root, show.source_path.as_deref(), &form, bytes);
                }
                if let Some(remote) = &mut origin {
                    remote.measure(checkout, &names)?;
                }
                let mut anchors = page_anchors(&names, origin.as_deref());
                let watches = anchors::watch(checkout, &mut anchors, &[], false);
                (anchors, Some(watches))
            }
            PageEdit::Built { name } | PageEdit::StillTrue { name } => {
                let target = resolve_saved(root, &mut before, name)?;
                let mut page = before[&target.0].clone();
                if matches!(edit, PageEdit::Built { .. }) {
                    if let Some(turn) = turn {
                        let paths = turn.built(&target.0, &page);
                        anchors::derive(root, checkout, &mut page, paths);
                    }
                } else {
                    if let Some(remote) = &mut origin {
                        let names = page
                            .anchors
                            .iter()
                            .filter(|a| {
                                a.target.as_deref() == Some(&remote.member.target.to_string())
                                    && a.checkout.as_ref() == Some(&remote.member.checkout)
                            })
                            .map(board::anchor_name)
                            .collect::<Vec<_>>();
                        remote.measure(checkout, &names)?;
                    }
                    anchors::accept(
                        if origin.is_some() { root } else { checkout },
                        &mut page,
                        true,
                    );
                }
                addressed = Some(target);
                (page.anchors, page.anchor_watch)
            }
            _ => return Err(conflict()),
        };
        Ok(Self {
            before,
            check_show: matches!(edit, PageEdit::Show(_)),
            addressed,
            anchors,
            watches,
            followed_file,
        })
    }

    fn apply(self, place: &str, piece: &Option<String>, page: &mut BoardPage) -> Result<(), Error> {
        if !self
            .addressed
            .as_ref()
            .is_some_and(|(key, part)| key == place && part == piece)
            || self
                .before
                .get(place)
                .is_none_or(|old| old.version != page.version || old.generation != page.generation)
        {
            return Err(conflict());
        }
        page.anchors = self.anchors;
        page.anchor_watch = self.watches;
        Ok(())
    }
}

impl Plan {
    pub(crate) fn current_pages(&self) -> Result<PageIndex, Error> {
        self.list_pages(true)
    }
    pub(super) fn list_pages(&self, include_bin: bool) -> Result<PageIndex, Error> {
        notes::convert(self)?;
        order::convert(self)?;
        anchors::observe(self, &self.root, None, |_| false)?;
        list_index(&self.root, include_bin)
    }
    pub(crate) fn current_page_content(&self, args: FetchPage) -> Result<PageContent, Error> {
        if u64::from(args.offset) == 0 {
            anchors::observe(self, &self.root, None, |_| false)?;
        }
        fetch(&self.root, args)
    }

    fn write_delete_forever(
        &self,
        before: Option<String>,
        index: &Index,
        rows: Vec<ProjectRecord>,
    ) -> Result<(), Error> {
        let mut writes = vec![files::Replacement {
            path: self.document(INDEX)?,
            before,
            after: encode(index)?,
        }];
        for row in &rows {
            writes.push(record::replacement(&self.root, row)?);
        }
        transaction::commit(self, &writes)
    }
    /// Deletes idea bin entries for good, as the person's delete for good does: pages, binned pieces
    /// of pages on the board and binned notes, with the version files nothing else keeps, the notes
    /// on what left, and a record line for each.
    pub(super) fn purge(
        &self,
        before: Option<String>,
        mut index: Index,
        gone: &Gone,
        who: &str,
        reason: Option<&str>,
    ) -> Result<(), Error> {
        let line = |tool: &str, action: &str, addr: &str| {
            let mut row = record::line(who, tool, action, addr, addr);
            row.reason = reason.map(str::to_owned);
            row
        };
        let notes_before = files::document(&self.root, notes::NOTES)?;
        let mut note_index = notes::decode(notes_before.as_deref())?;
        let hist = bin_disk::history(&self.root, &index)?;
        let mut candidates = BTreeSet::new();
        for key in &gone.pages {
            if let Some(h) = hist.get(key) {
                candidates.extend(h.all.iter().cloned());
            }
        }
        let mut piece_addrs = BTreeSet::new();
        for (parent, leaf) in &gone.pieces {
            if let Some(page) = index.get(parent)
                && let Some(piece) = page.pieces.iter().find(|p| p.name == *leaf)
                && let Some(source) = &piece.source
            {
                candidates.insert(source.file.digest.clone());
            }
            piece_addrs.insert(format!("{parent}/{leaf}"));
        }
        for key in &gone.pages {
            remove_page(&mut index, key);
        }
        for (parent, leaf) in &gone.pieces {
            if let Some(page) = index.get_mut(parent) {
                page.pieces
                    .retain(|p| p.state != PageState::IdeaBin || p.name != *leaf);
                page.version = Uuid::now_v7().to_string();
            }
        }
        let stale_pieces: BTreeSet<String> = piece_addrs
            .iter()
            .filter(|addr| !index.contains_key(addr.as_str()))
            .cloned()
            .collect();
        if !stale_pieces.is_empty() {
            for page in index.values_mut() {
                page.threads.retain(|to| !stale_pieces.contains(to));
            }
        }
        let mut kept = BTreeSet::new();
        for (key, page) in &index {
            kept.extend(bin_disk::page_digests(page));
            if let Some(h) = hist.get(key) {
                kept.extend(h.all.iter().cloned());
            }
        }
        let rows: Vec<_> = gone
            .pages
            .iter()
            .chain(&piece_addrs)
            .map(|addr| line("Page", "deleted for good", addr))
            .collect();
        if !rows.is_empty() {
            self.write_delete_forever(before, &index, rows)?;
            bin_disk::remove_unused_files(&self.root, &candidates, &kept);
            let _ = answers::clear_pages(&self.root, gone.pages.iter().cloned());
        }
        let mut rows = Vec::new();
        note_index.retain(|id, n| {
            let keep = n.binned.is_none() || !gone.notes.contains(id);
            if !keep {
                rows.push(line("Note", "deleted note for good", id));
            }
            keep
        });
        let mut removed: BTreeSet<String> = gone.pages.iter().cloned().collect();
        removed.extend(piece_addrs);
        if notes::drop_on(&mut note_index, &removed) || !rows.is_empty() {
            rows.push(line("Note", "moved notes with their pages", "notes"));
            self.write_notes(notes_before, &note_index, rows)?;
        }
        Ok(())
    }
    pub(super) fn write_page_action(
        &self,
        before: Option<String>,
        index: &Index,
        row: ProjectRecord,
    ) -> Result<String, Error> {
        let id = row.id.clone();
        let write = files::Replacement {
            path: self.document(INDEX)?,
            before,
            after: encode(index)?,
        };
        if row.action == "deleted for good" {
            transaction::commit(self, &[write, record::replacement(&self.root, &row)?])?;
        } else {
            self.record_changes(vec![write], vec![row])?;
        }
        Ok(id)
    }
    pub(crate) fn edit_pages(
        &self,
        edit: PageEdit,
        input: Vec<Vec<u8>>,
        maker: PageMaker,
    ) -> Result<String, Error> {
        self.edit_pages_from(&self.root, edit, input, maker, None, None)
    }
    fn edit_pages_from(
        &self,
        checkout: &Path,
        edit: PageEdit,
        input: Vec<Vec<u8>>,
        maker: PageMaker,
        turn: Option<&turns::Evidence>,
        prepared: Option<Prepared>,
    ) -> Result<String, Error> {
        notes::convert(self)?;
        order::convert(self)?;
        crate::project_guide::protect_board(&self.root)?;
        let edit = match edit {
            PageEdit::SaveNote { .. }
            | PageEdit::Note { .. }
            | PageEdit::PlaceNote { .. }
            | PageEdit::BinNote { .. }
            | PageEdit::RestoreNote { .. }
            | PageEdit::DeleteNote { .. } => return self.edit_note(edit, &maker),
            PageEdit::Bin { names, reason } => {
                let notes = notes::decode(files::document(&self.root, notes::NOTES)?.as_deref())?;
                let index = decode(files::document(&self.root, INDEX)?.as_deref())?;
                let (noted, names): (Vec<_>, Vec<_>) = names
                    .into_iter()
                    .partition(|n| exact(&index, n).is_none() && notes.contains_key(n));
                let reason = reason
                    .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
                    .filter(|s| !s.is_empty());
                if noted.is_empty() {
                    PageEdit::Bin { names, reason }
                } else {
                    let mut reply = self.bin_notes(&noted, reason.as_deref(), &maker)?;
                    if !names.is_empty() {
                        reply.insert(
                            0,
                            self.edit_pages_from(
                                checkout,
                                PageEdit::Bin { names, reason },
                                input,
                                maker,
                                turn,
                                prepared,
                            )?,
                        );
                    }
                    return Ok(reply.join("\n"));
                }
            }
            edit => edit,
        };
        let before = files::document(&self.root, INDEX)?;
        let mut index = decode(before.as_deref())?;
        let mut note_links = BTreeMap::new();
        let (action, place, answer) = match edit {
            PageEdit::Show(show) => {
                self.show_page(checkout, &mut index, show, input, &maker, prepared)?
            }
            PageEdit::Paper {
                show,
                original,
                version,
            } => {
                if maker.agent != "you"
                    || maker.session.is_some()
                    || show.files.len() != 1
                    || !show.files[0].ends_with(".svg")
                {
                    return Err(invalid(
                        "Canvas paper needs a single sketch from the person.",
                    ));
                }
                let destination = show
                    .area
                    .iter()
                    .chain(show.name.iter())
                    .map(|s| files::slug(s))
                    .collect::<Vec<_>>()
                    .join("/");
                if show
                    .name
                    .as_deref()
                    .is_none_or(|name| name.is_empty() || name.contains('/'))
                    || show.area.as_ref().is_some_and(|area| area.contains('/'))
                    || ((original.is_some() || show.fresh_name != Some(true))
                        && original.as_ref() != Some(&destination)
                        && occupied(&index, &destination))
                {
                    return Err(invalid("Choose an unused page name."));
                }
                let mut show = *show;
                let mut companions = Vec::new();
                // A new sketch takes its place in the order; a sketch drawn again keeps the old one's.
                let mut kept = None;
                if let Some(old) = original {
                    let mut page = index.remove(&old).ok_or_else(conflict)?;
                    if version.as_ref() != Some(&page.version)
                        || page.maker != maker
                        || page.state == PageState::IdeaBin
                        || page.selected.is_some()
                    {
                        return Err(conflict());
                    }
                    kept = Some((page.place.clone(), page.rank));
                    companions.extend_from_slice(&page.files[1..]);
                    show.fresh_name = Some(false);
                    if destination != old {
                        let mut addresses = BTreeMap::from([(old.clone(), destination.clone())]);
                        for piece in &page.pieces {
                            let next = format!("{destination}/{}", piece.name);
                            if occupied(&index, &next) {
                                return Err(invalid("A piece already uses that name."));
                            }
                            addresses.insert(format!("{old}/{}", piece.name), next);
                        }
                        note_links.clone_from(&addresses);
                        for p in index.values_mut().chain(std::iter::once(&mut page)) {
                            for link in &mut p.threads {
                                if let Some(next) = addresses.get(link) {
                                    link.clone_from(next);
                                }
                            }
                        }
                    }
                    show.threads.clone_from(&page.threads);
                    show.anchors = page.anchors.iter().map(board::anchor_name).collect();
                    index.insert(destination, page);
                }
                let result = self.show_page(checkout, &mut index, show, input, &maker, prepared)?;
                let saved = index.get_mut(&result.1).ok_or_else(conflict)?;
                if let Some((place, rank)) = kept {
                    saved.place = place;
                    saved.rank = rank;
                }
                saved.files.extend(companions);
                result
            }
            PageEdit::RenameArea {
                area,
                name,
                versions,
            } => {
                let members = area_members(&index, &maker, &area, &versions)?;
                let dest = files::slug(&name);
                if name.trim().is_empty()
                    || name.contains('/')
                    || areas(&index).contains(dest.as_str())
                {
                    return Err(invalid("Choose an unused area name."));
                }
                let mut links = BTreeMap::new();
                for old in members {
                    let mut page = index.remove(&old).unwrap();
                    let next = format!("{dest}/{}", page.name);
                    if occupied(&index, &next) {
                        return Err(conflict());
                    }
                    links.insert(old.clone(), next.clone());
                    for piece in &page.pieces {
                        if occupied(&index, &format!("{next}/{}", piece.name)) {
                            return Err(conflict());
                        }
                        links.insert(
                            format!("{old}/{}", piece.name),
                            format!("{next}/{}", piece.name),
                        );
                    }
                    page.area = Some(dest.clone());
                    page.version = Uuid::now_v7().to_string();
                    index.insert(next, page);
                }
                for p in index.values_mut() {
                    for link in &mut p.threads {
                        if let Some(new) = links.get(link) {
                            p.version = Uuid::now_v7().to_string();
                            link.clone_from(new);
                        }
                    }
                }
                note_links.clone_from(&links);
                ("renamed area", area, dest)
            }
            PageEdit::BinArea { area, versions } => {
                let members = area_members(&index, &maker, &area, &versions)?;
                let row = record::line("you", "Page", "moved area to the idea bin", &area, &area);
                let info = BinInfo {
                    by: maker.clone(),
                    reason: None,
                    at: crate::effects::wall(),
                    automatic: None,
                };
                for name in members {
                    let page = index.get_mut(&name).unwrap();
                    if page.state != PageState::IdeaBin {
                        bin_page(page, &row.id, info.clone());
                    }
                }
                return self.write_page_action(before, &index, row);
            }
            PageEdit::RestorePiece { name, version } => {
                let (parent, leaf) = exact(&index, &name).ok_or_else(conflict)?;
                let leaf = leaf.ok_or_else(conflict)?;
                let page = personal_action(&mut index, &maker, &parent, &version)?;
                if page.state == PageState::IdeaBin {
                    return Err(conflict());
                }
                let piece = page
                    .pieces
                    .iter_mut()
                    .find(|p| p.name == leaf && p.state == PageState::IdeaBin)
                    .ok_or_else(conflict)?;
                piece.state = PageState::Draft;
                piece.binned = None;
                let piece = piece.clone();
                page.version = Uuid::now_v7().to_string();
                // Give the recovered material a tile without replacing the parent's selected truth.
                let mut tile = page.clone();
                tile.name = format!("{}-{leaf}", page.name);
                tile.title.clone_from(&leaf);
                tile.state = PageState::Draft;
                tile.selected = Some(leaf);
                tile.pieces = vec![piece];
                tile.place = None;
                tile.rank = None;
                tile.threads = vec![parent.clone()];
                tile.anchors.clear();
                tile.anchor_watch = None;
                tile.described_files_changed = false;
                tile.followed_file = None;
                tile.generation = None;
                tile.kept_on_board = None;
                tile.touched = Some(crate::effects::wall());
                tile.binned = None;
                tile.chosen_note = None;
                tile.answers = None;
                tile.version = Uuid::now_v7().to_string();
                while occupied(&index, &key(&tile)) {
                    tile.name.push_str("-option");
                }
                let restored = key(&tile);
                index.insert(restored.clone(), tile);
                ("restored piece", parent, restored)
            }
            PageEdit::PlaceArea { area, places } => {
                if maker.agent != "you"
                    || maker.session.is_some()
                    || area.is_empty()
                    || places.is_empty()
                    || index
                        .iter()
                        .filter(|(_, p)| {
                            p.area.as_ref() == Some(&area) && p.state != PageState::IdeaBin
                        })
                        .map(|(key, _)| key)
                        .ne(places.keys())
                {
                    return Err(conflict());
                }
                let now = crate::effects::wall();
                for (name, place) in places {
                    let page = index.get_mut(&name).unwrap();
                    page.place = Some(place);
                    page.touched = Some(now);
                }
                ("placed area", area.clone(), area)
            }
            PageEdit::RemoveFromBoard { name, version } => {
                let page = personal_action(&mut index, &maker, &name, &version)?;
                if page.state == PageState::IdeaBin {
                    return Err(conflict());
                }
                if page.state == PageState::Draft && page.maker == maker {
                    remove_page(&mut index, &name);
                    ("deleted", name, String::new())
                } else {
                    let row = record::line("you", "Page", "moved to the idea bin", &name, &name);
                    bin_page(
                        page,
                        &row.id,
                        BinInfo {
                            by: maker.clone(),
                            reason: None,
                            at: crate::effects::wall(),
                            automatic: None,
                        },
                    );
                    return self.write_page_action(before, &index, row);
                }
            }
            PageEdit::RestorePage { name, version } => {
                let page = personal_action(&mut index, &maker, &name, &version)?;
                if page.state != PageState::IdeaBin {
                    return Err(conflict());
                }
                if let Some(old) = state_before_bin(&self.root, &name, page)? {
                    page.state = old.state;
                    for piece in &mut page.pieces {
                        if let Some(prior) = old.pieces.iter().find(|p| p.name == piece.name) {
                            piece.state = prior.state;
                            piece.binned = if prior.state == PageState::IdeaBin {
                                prior.binned.clone()
                            } else {
                                None
                            };
                        } else {
                            piece.binned = None;
                        }
                    }
                } else {
                    page.state = PageState::Draft;
                    for piece in &mut page.pieces {
                        if piece
                            .source
                            .as_ref()
                            .is_none_or(|s| page.files.first() == Some(&s.file))
                        {
                            piece.state = PageState::Draft;
                            piece.binned = None;
                        }
                    }
                }
                page.binned = None;
                page.rank = None;
                page.version = Uuid::now_v7().to_string();
                // Bringing back counts as a touch: the draft's idle time starts again.
                page.touched = Some(crate::effects::wall());
                let area = page.area.clone();
                if let Some(place) = order::area_place(&index, area.as_ref(), &name) {
                    index.get_mut(&name).unwrap().place = place;
                }
                ("restored", name.clone(), name)
            }
            PageEdit::DeleteForever { name, version } => {
                let (parent, leaf) = exact(&index, &name).ok_or_else(conflict)?;
                let hist = bin_disk::history(&self.root, &index)?;
                let deleted_page = leaf.is_none();
                let candidates = if let Some(leaf) = leaf {
                    let page = personal_action(&mut index, &maker, &parent, &version)?;
                    if page.state == PageState::IdeaBin {
                        return Err(conflict());
                    }
                    let pos = page
                        .pieces
                        .iter()
                        .position(|p| p.name == leaf && p.state == PageState::IdeaBin)
                        .ok_or_else(conflict)?;
                    let removed = page.pieces.remove(pos);
                    page.version = Uuid::now_v7().to_string();
                    if !index.contains_key(&name) {
                        for other in index.values_mut() {
                            other.threads.retain(|to| to != &name);
                        }
                    }
                    removed
                        .source
                        .map(|s| s.file.digest)
                        .into_iter()
                        .collect::<BTreeSet<_>>()
                } else {
                    if personal_action(&mut index, &maker, &parent, &version)?.state
                        != PageState::IdeaBin
                    {
                        return Err(conflict());
                    }
                    remove_page(&mut index, &parent);
                    hist.get(&parent).map(|h| h.all.clone()).unwrap_or_default()
                };
                let mut kept = BTreeSet::new();
                for (key, page) in &index {
                    kept.extend(bin_disk::page_digests(page));
                    if let Some(h) = hist.get(key) {
                        kept.extend(h.all.iter().cloned());
                    }
                }
                let row = record::line(&maker.agent, "Page", "deleted for good", &name, &name);
                self.write_delete_forever(before, &index, vec![row])?;
                if deleted_page {
                    let _ = answers::clear_page(&self.root, &parent);
                }
                self.notes_follow(
                    &maker.agent,
                    &BTreeMap::new(),
                    &BTreeSet::from([name.clone()]),
                )?;
                bin_disk::remove_unused_files(&self.root, &candidates, &kept);
                return Ok(name);
            }
            PageEdit::EmptyBin { versions } => {
                if maker.agent != "you" || maker.session.is_some() {
                    return Err(conflict());
                }
                let notes_before = files::document(&self.root, notes::NOTES)?;
                let note_index = notes::decode(notes_before.as_deref())?;
                let mut current: BTreeMap<String, String> = index
                    .iter()
                    .filter(|(_, p)| {
                        p.state == PageState::IdeaBin
                            || p.pieces
                                .iter()
                                .any(|piece| piece.state == PageState::IdeaBin)
                    })
                    .map(|(k, p)| (k.clone(), p.version.clone()))
                    .collect();
                current.extend(
                    note_index
                        .values()
                        .filter(|n| n.binned.is_some())
                        .map(|n| (format!("note:{}", n.id), n.version.clone())),
                );
                if current.is_empty() || current != versions {
                    return Err(conflict());
                }
                let mut gone = Gone::default();
                for (k, p) in &index {
                    if p.state == PageState::IdeaBin {
                        gone.pages.push(k.clone());
                        continue;
                    }
                    for piece in &p.pieces {
                        if piece.state == PageState::IdeaBin {
                            gone.pieces.push((k.clone(), piece.name.clone()));
                        }
                    }
                }
                gone.notes = note_index
                    .values()
                    .filter(|n| n.binned.is_some())
                    .map(|n| n.id.clone())
                    .collect();
                self.purge(before, index, &gone, &maker.agent, None)?;
                let (binned_pages, binned_pieces) = (gone.pages, gone.pieces);
                return Ok(format!(
                    "Deleted {} {} and {} {} for good.",
                    binned_pages.len(),
                    if binned_pages.len() == 1 {
                        "page"
                    } else {
                        "pages"
                    },
                    binned_pieces.len(),
                    if binned_pieces.len() == 1 {
                        "piece"
                    } else {
                        "pieces"
                    }
                ));
            }
            PageEdit::Bin { names, reason } => {
                if names.is_empty() {
                    return Err(invalid("Name at least one page or piece to bin."));
                }
                let reason = reason
                    .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
                    .filter(|s| !s.is_empty());
                let mut seen = BTreeSet::new();
                let mut targets = Vec::new();
                for raw_name in names {
                    let (parent, piece) = resolve_saved(&self.root, &mut index, &raw_name)?;
                    let addr = address(&parent, piece.as_deref());
                    let page = &index[&parent];
                    if page.maker.agent == "you" {
                        return Err(Error::new(
                            Code::Denied,
                            format!("Refused {addr}: made by the person."),
                        ));
                    }
                    let already = match &piece {
                        None => page.state == PageState::IdeaBin,
                        Some(leaf) => {
                            page.state == PageState::IdeaBin
                                || page
                                    .pieces
                                    .iter()
                                    .find(|p| p.name == *leaf)
                                    .is_some_and(|p| p.state == PageState::IdeaBin)
                        }
                    };
                    if already {
                        return Err(invalid(format!("{addr} is already in the idea bin.")));
                    }
                    if seen.insert(addr.clone()) {
                        targets.push((parent, piece, addr));
                    }
                }
                let info = BinInfo {
                    by: maker.clone(),
                    reason: reason.clone(),
                    at: crate::effects::wall(),
                    automatic: None,
                };
                let width = targets
                    .iter()
                    .map(|(_, _, addr)| addr.len())
                    .max()
                    .unwrap_or(0)
                    + 4;
                let mut rows = Vec::with_capacity(targets.len());
                let mut reply = Vec::with_capacity(targets.len());
                for (parent, piece, addr) in targets {
                    let mut row =
                        record::line(&maker.agent, "Page", "moved to the idea bin", &addr, &addr);
                    row.reason.clone_from(&reason);
                    match piece {
                        None => {
                            let page = index.get_mut(&parent).unwrap();
                            bin_page(page, &row.id, info.clone());
                            reply.push(format!("binned    {addr:<width$}page"));
                        }
                        Some(leaf) => {
                            let page = index.get_mut(&parent).unwrap();
                            if page.state != PageState::IdeaBin {
                                if let Some(p) = page.pieces.iter_mut().find(|p| p.name == leaf) {
                                    p.state = PageState::IdeaBin;
                                    p.binned = Some(info.clone());
                                }
                                if page.selected.as_deref() == Some(leaf.as_str()) {
                                    page.selected = None;
                                }
                                page.version = row.id.clone();
                            }
                            reply.push(format!("binned    {addr:<width$}piece"));
                        }
                    }
                    rows.push(row);
                }
                let write = files::Replacement {
                    path: self.document(INDEX)?,
                    before,
                    after: encode(&index)?,
                };
                self.record_changes(vec![write], rows)?;
                return Ok(reply.join("\n"));
            }
            PageEdit::Order { names } => {
                if !notes::person(&maker) {
                    return Err(conflict());
                }
                if !order::reorder(&mut index, &names)? {
                    return Ok(names.join(" "));
                }
                let first = &index[&names[0]];
                let thing = first.area.clone().unwrap_or_else(|| names[0].clone());
                ("ordered", thing, names.join(" "))
            }
            PageEdit::Chosen { name, text } => {
                return self.choose_page(before, &mut index, name, text, &maker);
            }
            PageEdit::Built { name } => {
                let (place, piece) = resolve_saved(&self.root, &mut index, &name)?;
                let name = address(&place, piece.as_deref());
                let page = index.get_mut(&place).unwrap();
                let prior = page.anchors.len();
                if let Some(prepared) = prepared {
                    prepared.apply(&place, &piece, page)?;
                }
                if let Some(origin) = &self.remote_edit {
                    for a in page.anchors.iter_mut().skip(prior) {
                        a.target = Some(origin.member.target.to_string());
                        a.project_id = Some(origin.member.project_id);
                        a.checkout = Some(origin.member.checkout.clone());
                    }
                    origin.infer(page, &maker)?;
                }
                if page.state != PageState::Truth {
                    page.rank = None;
                }
                page.state = PageState::Truth;
                page.binned = None;
                page.chosen_note = None;
                page.selected = piece.clone();
                for p in &mut page.pieces {
                    let included = piece.as_ref().map_or_else(
                        || {
                            p.source
                                .as_ref()
                                .is_none_or(|s| page.files.first() == Some(&s.file))
                        },
                        |s| s == &p.name,
                    );
                    if included {
                        p.state = PageState::Truth;
                        p.binned = None;
                    } else {
                        p.state = PageState::IdeaBin;
                    }
                }
                page.version = Uuid::now_v7().to_string();
                let paths: BTreeSet<_> = page.anchors.iter().map(|a| a.path.as_str()).collect();
                let mut reply = format!("Built {name}.");
                if !paths.is_empty() {
                    reply.push_str(&format!(
                        " Describes {}.",
                        paths.into_iter().collect::<Vec<_>>().join(", ")
                    ));
                }
                ("built", place, reply)
            }
            note @ (PageEdit::SaveNote { .. }
            | PageEdit::Note { .. }
            | PageEdit::PlaceNote { .. }
            | PageEdit::BinNote { .. }
            | PageEdit::RestoreNote { .. }
            | PageEdit::DeleteNote { .. }) => return self.edit_note(note, &maker),
            PageEdit::StillTrue { name } => {
                let (place, piece) = resolve_saved(&self.root, &mut index, &name)?;
                let name = address(&place, piece.as_deref());
                let page = index.get_mut(&place).unwrap();
                if self
                    .remote_edit
                    .as_ref()
                    .and_then(|r| r.validation.as_ref())
                    .is_some_and(|v| v.version != page.version)
                {
                    return Err(conflict());
                }
                let legacy_checkout = if self.remote_edit.is_some() {
                    &self.root
                } else {
                    checkout
                };
                if let Some(prepared) = prepared {
                    prepared.apply(&place, &piece, page)?;
                } else {
                    anchors::accept(legacy_checkout, page, true);
                }
                let scoped = page.anchors.iter().filter(|a| anchors::scoped(a)).count();
                let measured = self
                    .remote_edit
                    .as_ref()
                    .map_or(0, |r| board::accept_anchors(page, r, true));
                page.described_files_changed = page
                    .anchor_watch
                    .iter()
                    .flatten()
                    .any(|w| w.changed == Some(true));
                page.version = Uuid::now_v7().to_string();
                let answer = if measured < scoped {
                    format!(
                        "Checked the available anchors of {name}. A recorded checkout is unavailable."
                    )
                } else {
                    format!("Marked the anchors of {name} as seen.")
                };
                ("checked", place, answer)
            }
        };
        self.set_remote_outcome(&answer);
        let row = record::line(&maker.agent, "Page", action, &place, &place);
        let id = if note_links.is_empty() {
            self.write_page_action(before, &index, row)?
        } else {
            // Publish renamed attachments with the revision and its replay receipt.
            let mut writes = vec![files::Replacement {
                path: self.document(INDEX)?,
                before,
                after: encode(&index)?,
            }];
            let notes_before = files::document(&self.root, notes::NOTES)?;
            let mut notes = notes::decode(notes_before.as_deref())?;
            if notes::follow(&mut notes, &note_links) {
                writes.push(files::Replacement {
                    path: self.document(notes::NOTES)?,
                    before: notes_before,
                    after: notes::encode(&notes)?,
                });
                let changed = record::line(
                    &maker.agent,
                    "Note",
                    "moved notes with their pages",
                    "notes",
                    "notes",
                );
                writes.push(record::replacement(&self.root, &changed)?);
            }
            let id = row.id.clone();
            self.record_changes(writes, vec![row])?;
            id
        };
        if matches!(action, "showed" | "renewed" | "deleted" | "built") {
            let parent = exact(&index, &place)
                .map(|(p, _)| p)
                .unwrap_or_else(|| place.clone());
            let _ = answers::clear_page(&self.root, &parent);
        }
        if let Some(turn) = turn {
            if action == "built" {
                turn.finished_build(&place);
            } else if matches!(action, "showed" | "renewed")
                && let Some((parent, _)) = exact(&index, &place)
            {
                turn.showed(parent.clone(), &index[&parent]);
            }
        }
        Ok(if action == "deleted" { id } else { answer })
    }
    fn choose_page(
        &self,
        before: Option<String>,
        index: &mut Index,
        name: String,
        text: String,
        maker: &PageMaker,
    ) -> Result<String, Error> {
        let text = notes::normalize(&text);
        if text.is_empty() {
            return Err(invalid("Write what was chosen."));
        }
        let (place, piece) = resolve_saved(&self.root, index, &name)?;
        let addr = address(&place, piece.as_deref());
        let page = &index[&place];
        let binned_piece = piece.as_ref().is_some_and(|leaf| {
            page.pieces
                .iter()
                .any(|p| p.name == *leaf && p.state == PageState::IdeaBin)
        });
        if page.state == PageState::IdeaBin || binned_piece {
            return Err(invalid(format!(
                "{addr} is in the idea bin. Only a draft can be marked chosen."
            )));
        }
        if page.state == PageState::Truth {
            return Err(invalid(format!(
                "{addr} is already built. Only a draft can be marked chosen."
            )));
        }
        let notes_before = files::document(&self.root, notes::NOTES)?;
        let mut notes = notes::decode(notes_before.as_deref())?;
        let now = crate::effects::wall();
        let was_chosen = page.state == PageState::Chosen;
        let existing = if was_chosen {
            page.chosen_note.as_deref().and_then(|id| {
                let note = notes.get(id)?;
                (note.binned.is_none() && (notes::person(maker) || note.maker.agent != "you"))
                    .then(|| id.to_owned())
            })
        } else {
            None
        };
        if let Some(id) = existing {
            let note = notes.get_mut(&id).unwrap();
            note.text = text;
            note.maker = maker.clone();
            note.time = now;
            note.on = Some(addr.clone());
            note.version = Uuid::now_v7().to_string();
            let row = record::line(&maker.agent, "Page", "updated choice", &addr, &place);
            self.write_notes(notes_before, &notes, vec![row])?;
            return Ok(format!("Updated choice on {addr}. Changed {id}."));
        }
        let id = notes::mint_id(index, &notes, &text, None);
        notes.insert(
            id.clone(),
            BoardNote {
                id: id.clone(),
                text,
                maker: maker.clone(),
                time: now,
                version: Uuid::now_v7().to_string(),
                place: None,
                on: Some(addr.clone()),
                binned: None,
            },
        );
        let page = index.get_mut(&place).unwrap();
        page.state = PageState::Chosen;
        page.rank = None;
        page.chosen_note = Some(id.clone());
        for p in &mut page.pieces {
            if p.state == PageState::Draft {
                p.state = PageState::Chosen;
            }
        }
        page.version = Uuid::now_v7().to_string();
        let action = if was_chosen {
            "updated choice"
        } else {
            "chose"
        };
        let row = record::line(&maker.agent, "Page", action, &addr, &place);
        let index_write = files::Replacement {
            path: self.document(INDEX)?,
            before,
            after: encode(index)?,
        };
        let notes_write = files::Replacement {
            path: self.document(notes::NOTES)?,
            before: notes_before,
            after: notes::encode(&notes)?,
        };
        self.record_changes(vec![index_write, notes_write], vec![row])?;
        Ok(if was_chosen {
            format!("Updated choice on {addr}. Noted {id} on {addr}.")
        } else {
            format!("Chose {addr}. Noted {id} on {addr}.")
        })
    }
    fn show_page(
        &self,
        checkout: &Path,
        index: &mut Index,
        show: ShowPage,
        input: Vec<Vec<u8>>,
        maker: &PageMaker,
        prepared: Option<Prepared>,
    ) -> Result<(&'static str, String, String), Error> {
        let first = show
            .files
            .first()
            .filter(|_| input.len() == show.files.len())
            .ok_or_else(|| invalid("Show needs a readable file."))?;
        let source = String::from_utf8_lossy(&input[0]);
        let form = content::form(first, &source);
        let runnable = content::runnable(&form, first, &source);
        let followed_file = match &prepared {
            Some(p) => p.followed_file.clone(),
            None => follow::source(&self.root, show.source_path.as_deref(), &form, &input[0]),
        };
        let (inferred, declared) = content::details(&form, &source);
        let title = show
            .title
            .filter(|s| !s.trim().is_empty())
            .or(inferred)
            .unwrap_or_else(|| first.clone())
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let requested = show.name.as_ref().map(|name| {
            show.area
                .iter()
                .map(String::as_str)
                .chain(name.split('/'))
                .map(files::slug)
                .collect::<Vec<_>>()
                .join("/")
        });
        if let Some(name) = &requested {
            run::include_saved_cells(&self.root, index, Some(name));
        }
        let revived = requested
            .as_deref()
            .filter(|_| show.fresh_name != Some(true))
            .and_then(|n| exact(index, n))
            .and_then(|(key, piece)| Some((key, piece?)));
        let mut area = show.area.as_deref().map(files::slug);
        let given = show.name.as_deref().unwrap_or(&title);
        let mut name = if let Some((parent, _)) = &revived {
            area = index[parent].area.clone();
            index[parent].name.clone()
        } else if show.name.is_some()
            && area.is_none()
            && let Some((a, n)) = given.split_once('/')
        {
            area = Some(files::slug(a));
            files::slug(n)
        } else {
            files::slug(given)
        };
        let qualify = |name: &str| {
            area.as_ref()
                .map_or_else(|| name.to_owned(), |a| format!("{a}/{name}"))
        };
        if show.fresh_name == Some(true) {
            while occupied(index, &qualify(&name)) {
                name.push_str("-option");
            }
        }
        let place = qualify(&name);
        if let Some(p) = &prepared
            && show.fresh_name != Some(true)
        {
            // Paper validates its original version before moving it to
            // the destination. A plain Show can address a page or a piece.
            let destination = requested.as_deref().unwrap_or(&place);
            let revision = |pages: &Index| {
                exact(pages, destination)
                    .map(|(key, part)| (pages[&key].version.clone(), key, part))
            };
            if p.check_show
                && (revision(&p.before) != revision(index)
                    || p.before.get(&place).map(|p| &p.version)
                        != index.get(&place).map(|p| &p.version))
            {
                return Err(conflict());
            }
        }
        let is_new = area
            .as_ref()
            .is_some_and(|a| !areas(index).contains(a.as_str()));
        let needs_kit = form == "html" && content::links_kit_css(&source);
        let mut files = vec![];
        for (name, bytes) in show.files.into_iter().zip(input) {
            let digest = agreement::digest(&bytes);
            let path = self.document(&format!("pages/files/{digest}"))?;
            if !path.exists() {
                self.new_asset(&path, &bytes)?;
            }
            files.push(PageFile { name, digest });
        }
        if needs_kit && !files.iter().any(|f| f.name == "kit.css") {
            let bytes = crate::project_guide::kit_css().as_bytes();
            let digest = agreement::digest(bytes);
            let path = self.document(&format!("pages/files/{digest}"))?;
            if !path.exists() {
                self.new_asset(&path, bytes)?;
            }
            files.push(PageFile {
                name: "kit.css".into(),
                digest,
            });
        }
        let mut seen = BTreeSet::new();
        let mut assigned = BTreeSet::new();
        let selected = revived.map(|(_, piece)| piece);
        let mut selectors = Vec::new();
        let diagram = matches!(form.as_str(), "dot" | "mermaid");
        let reserved: BTreeSet<_> = declared.iter().map(|(s, _)| files::slug(s)).collect();
        for (raw, label) in declared {
            let base = files::slug(&raw);
            let mut name = base.clone();
            if diagram {
                while seen.contains(&name) || (name != base && reserved.contains(&name)) {
                    name.push_str("-option");
                }
            } else if code::structured(&form) {
                for n in 2.. {
                    if !seen.contains(&name) {
                        break;
                    }
                    name = format!("{base}-{n}");
                }
            }
            if seen.insert(name.clone()) {
                let selector = if diagram || code::structured(&form) {
                    raw
                } else {
                    name.clone()
                };
                selectors.push((name, selector, label));
            }
        }
        for raw in show.pieces.into_iter().filter(|s| !s.trim().is_empty()) {
            let trimmed = raw.trim();
            let name = files::slug(trimmed);
            let label = (trimmed != name).then(|| trimmed.to_owned());
            if seen.insert(name.clone()) {
                selectors.push((name.clone(), name, label));
            }
        }
        let archived: BTreeMap<_, _> = index
            .get(&place)
            .into_iter()
            .flat_map(|page| &page.pieces)
            .filter(|piece| piece.state == PageState::IdeaBin)
            .map(|piece| {
                (
                    piece.name.as_str(),
                    piece
                        .source
                        .as_ref()
                        .and_then(|s| s.selector.as_deref())
                        .unwrap_or(&piece.name),
                )
            })
            .collect();
        let mut renamed = Vec::new();
        let mut pieces: Vec<_> = selectors
            .into_iter()
            .map(|(base, selector, label)| {
                let mut name = base.clone();
                while index.contains_key(&format!("{place}/{name}"))
                    || archived
                        .get(name.as_str())
                        .is_some_and(|&old| old != selector)
                    || assigned.contains(&name)
                    || (name != base && seen.contains(&name))
                {
                    name.push_str("-option");
                }
                assigned.insert(name.clone());
                if name != base || (diagram && name != files::slug(&selector)) {
                    let original = if diagram { &selector } else { &base };
                    renamed.push(format!("{original} is {place}/{name}"));
                }
                let source =
                    (diagram || name != base || form == "notebook" || code::structured(&form))
                        .then(|| PieceSource {
                            file: files[0].clone(),
                            form: form.clone(),
                            selector: Some(selector),
                        });
                PagePiece {
                    name,
                    label,
                    state: PageState::Draft,
                    source,
                    binned: None,
                }
            })
            .collect();
        if let Some(piece) = &selected {
            pieces = vec![PagePiece {
                name: piece.clone(),
                label: None,
                state: PageState::Draft,
                source: Some(PieceSource {
                    file: files[0].clone(),
                    form: form.clone(),
                    selector: None,
                }),
                binned: None,
            }];
        }
        let answers_spec = answers::parse_spec(
            &pieces,
            show.answer.as_deref(),
            show.marks.as_deref(),
            show.pick_one.as_deref(),
        )?;
        if let Some(old) = index.get(&place) {
            for piece in &old.pieces {
                if (piece.state == PageState::IdeaBin || selected.is_some())
                    && !pieces.iter().any(|p| p.name == piece.name)
                {
                    let source = piece.source.clone().unwrap_or_else(|| PieceSource {
                        file: old.files[0].clone(),
                        form: old.form.clone(),
                        selector: Some(piece.name.clone()),
                    });
                    pieces.push(PagePiece {
                        name: piece.name.clone(),
                        label: piece.label.clone(),
                        state: PageState::IdeaBin,
                        source: Some(source),
                        binned: if piece.state == PageState::IdeaBin {
                            piece.binned.clone()
                        } else {
                            None
                        },
                    });
                }
            }
        }
        let (anchors, anchor_watch) = match prepared {
            Some(p) => (p.anchors, p.watches),
            None => (page_anchors(&show.anchors, self.remote_edit.as_ref()), None),
        };
        let mut page = BoardPage {
            publication: None,
            publish_folder: None,
            run_reason: show.run_reason,
            runnable: Some(runnable),
            kept_on_board: None,
            place: index.get(&place).and_then(|page| page.place.clone()),
            generation: Some(
                self.remote_edit
                    .as_ref()
                    .and_then(|r| r.generation.clone())
                    .unwrap_or_else(|| Uuid::now_v7().to_string()),
            ),
            followed_file,
            anchor_watch,
            area: area.clone(),
            name,
            title,
            form,
            files,
            maker: maker.clone(),
            time: crate::effects::wall(),
            version: Uuid::now_v7().to_string(),
            state: PageState::Draft,
            selected: selected.clone(),
            pieces,
            threads: show.threads,
            anchors,
            described_files_changed: false,
            binned: None,
            chosen_note: None,
            // A draft shown again keeps its place in the order the person gave.
            rank: index
                .get(&place)
                .filter(|page| page.state == PageState::Draft)
                .and_then(|page| page.rank),
            touched: None,
            answers: answers_spec,
        };
        if page.anchor_watch.is_none() {
            anchors::accept(checkout, &mut page, false);
        }
        if let Some(r) = &self.remote_edit {
            board::accept_anchors(&mut page, r, false);
        }
        let renewed = index.insert(place.clone(), page).is_some();
        let report_aliases = selected.is_none() && !renamed.is_empty();
        let place = selected.map_or_else(|| place.clone(), |s| format!("{place}/{s}"));
        let action = if renewed { "renewed" } else { "showed" };
        let mut answer = if renewed {
            format!("Renewed {place} as a draft. Use --as <another-name> to show a separate page.")
        } else {
            format!("Showed {place} as a draft.")
        };
        if is_new {
            answer += &format!(
                "\nNew area {}. Areas: {}.",
                area.unwrap(),
                areas(index).into_iter().collect::<Vec<_>>().join(", ")
            );
        }
        if report_aliases {
            answer.push_str(&format!(" Piece names: {}.", renamed.join(", ")));
        }
        Ok((action, place, answer))
    }
}
pub(crate) use content::fetch;

#[cfg(test)]
mod tests {
    use super::*;
    fn show(file: &str, area: Option<&str>, name: Option<&str>) -> PageEdit {
        PageEdit::Show(ShowPage {
            run_reason: None,
            fresh_name: None,
            files: vec![file.into()],
            source_path: None,
            area: area.map(Into::into),
            name: name.map(Into::into),
            title: None,
            threads: vec!["architecture".into()],
            anchors: vec!["source.rs:start".into()],
            pieces: vec![],
            answer: None,
            marks: None,
            pick_one: None,
        })
    }
    fn text(root: &Path, name: &str) -> String {
        let p = fetch(
            root,
            FetchPage {
                project_id: None,
                name: name.into(),
                file: None,
                offset: Offset::ZERO,
                version: None,
            },
        )
        .unwrap();
        String::from_utf8(p.bytes).unwrap()
    }

    #[test]
    fn prepared_edits_check_the_target_and_keep_other_publications() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let maker = PageMaker {
            agent: "fixture".into(),
            target: None,
            session: None,
        };
        let publish = |name, body: &[u8]| {
            locked(root, |p| {
                p.edit_pages(
                    show("draft.md", None, Some(name)),
                    vec![body.to_vec()],
                    maker.clone(),
                )
            })
            .unwrap()
        };
        publish("draft", b"first");
        let build = PageEdit::Built {
            name: "draft".into(),
        };
        let renew = show("draft.md", None, Some("draft"));
        let prepare = |edit: &PageEdit| {
            let index = locked(root, |p| Ok(snapshot::load(&p.root)?.pages.clone())).unwrap();
            Prepared::new(root, root, edit, &[b"old".to_vec()], None, None, index).unwrap()
        };
        let apply = |edit, prepared| {
            locked(root, |p| {
                p.edit_pages_from(
                    root,
                    edit,
                    vec![b"old".to_vec()],
                    maker.clone(),
                    None,
                    Some(prepared),
                )
            })
        };
        let stale_build = prepare(&build);
        let stale_show = prepare(&renew);
        publish("draft", b"replacement");
        assert_eq!(
            apply(build.clone(), stale_build).unwrap_err().code,
            Code::Conflict
        );
        assert_eq!(apply(renew, stale_show).unwrap_err().code, Code::Conflict);
        assert_eq!(text(root, "draft"), "replacement");
        let fresh = prepare(&build);
        publish("other", b"kept");
        apply(build, fresh).unwrap();
        assert_eq!(text(root, "other"), "kept");
        assert_eq!(
            snapshot::load(root).unwrap().pages["draft"].state,
            PageState::Truth
        );
    }
    #[test]
    fn version_4_0_2_lists_opens_and_saves_without_losing_choices() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let maker = PageMaker {
            target: Some("devbox".into()),
            agent: "fixture".into(),
            session: None,
        };
        let html = r#"<section data-piece="list">List</section>"#;
        locked(root, |plan| {
            plan.edit_pages(
                show("clock.md", Some("app"), Some("clock")),
                vec![b"Clock".to_vec()],
                maker.clone(),
            )?;
            plan.edit_pages(
                show("board.html", Some("app"), Some("board")),
                vec![html.as_bytes().to_vec()],
                maker.clone(),
            )?;
            plan.edit_pages(
                PageEdit::Chosen {
                    name: "app/board".into(),
                    text: "Use List".into(),
                },
                vec![],
                maker.clone(),
            )?;
            Ok(())
        })
        .unwrap();
        let before = snapshot::load(root).unwrap();
        assert!(before.raw.as_ref().unwrap().contains("\"chosen\""));
        compat::save_with_402(root);
        let after = snapshot::load(root).unwrap();
        let board = &after.pages["app/board"];
        assert_eq!(board.state, PageState::Chosen);
        assert_eq!(board.pieces[0].state, PageState::Chosen);
        assert_eq!(board.chosen_note, before.pages["app/board"].chosen_note);
        assert_eq!(board.maker.target, maker.target);
        assert_eq!(board.kept_on_board, None);
        let notes = after.notes(root).unwrap();
        let decision = &notes.rows[board.chosen_note.as_ref().unwrap()];
        assert_eq!(decision.text, "Use List");
        assert_eq!(decision.maker.target, maker.target);
        assert_eq!(board.place.as_ref().unwrap().x, 18);
        assert_eq!(board.version, "moved-by-402");
        assert_eq!(before.pages["app/clock"], after.pages["app/clock"]);
        assert_eq!(text(root, "app/clock"), "Clock");
        assert_eq!(text(root, "app/board"), html);
    }
    #[test]
    fn new_area_never_writes_a_standing_block_in_agents_md() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let marked = "Owner notes.\n<!-- align52:project -->\nOld standing text. Existing areas: none yet.\n<!-- /align52:project -->\n";
        fs::write(root.join("AGENTS.md"), "Personal instructions.\n").unwrap();
        fs::write(root.join("CLAUDE.md"), marked).unwrap();
        locked(root, |p| {
            p.edit_pages(
                show("clock.md", Some("interface"), Some("clock")),
                vec![b"Clock".to_vec()],
                PageMaker {
                    target: None,
                    agent: "fixture".into(),
                    session: None,
                },
            )
        })
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("AGENTS.md")).unwrap(),
            "Personal instructions.\n"
        );
        // Even an existing marked block stays byte-identical when a new area is added
        // (proving old area-refresh sync is gone).
        assert_eq!(fs::read_to_string(root.join("CLAUDE.md")).unwrap(), marked);
    }

    #[test]
    fn area_actions_preserve_archived_truth_and_guard_every_revision() {
        let dir = tempfile::tempdir().unwrap();
        locked(dir.path(), |plan| {
            let edit = |action, bytes| {
                plan.edit_pages(
                    action,
                    bytes,
                    PageMaker {
                        target: None,
                        agent: "you".into(),
                        session: None,
                    },
                )
            };
            let index = || decode(files::document(dir.path(), INDEX)?.as_deref());
            let versions = |area: &str| -> Result<BTreeMap<String, String>, Error> {
                Ok(index()?
                    .into_iter()
                    .filter(|(_, p)| p.area.as_deref() == Some(area))
                    .map(|(k, p)| (k, p.version))
                    .collect())
            };
            for name in ["timer", "split"] {
                edit(
                    show("timer.html", Some("pool"), Some(name)),
                    vec![
                        br#"<i data-piece="live">live</i><i data-piece="previous">previous</i>"#
                            .to_vec(),
                    ],
                )?;
            }
            edit(
                PageEdit::Built {
                    name: "pool/timer/live".into(),
                },
                vec![],
            )?;
            let stale = versions("pool")?;
            let parent = index()?["pool/timer"].clone();
            edit(
                PageEdit::RestorePiece {
                    name: "pool/timer/previous".into(),
                    version: parent.version,
                },
                vec![],
            )?;
            assert_eq!(index()?["pool/timer"].selected.as_deref(), Some("live"));
            assert_eq!(index()?["pool/timer-previous"].state, PageState::Draft);
            assert!(
                edit(
                    PageEdit::BinArea {
                        area: "pool".into(),
                        versions: stale
                    },
                    vec![]
                )
                .is_err()
            );
            edit(
                PageEdit::BinArea {
                    area: "pool".into(),
                    versions: versions("pool")?,
                },
                vec![],
            )?;
            edit(
                PageEdit::RenameArea {
                    area: "pool".into(),
                    name: "swim".into(),
                    versions: versions("pool")?,
                },
                vec![],
            )?;
            let before = index()?;
            edit(
                PageEdit::RestorePage {
                    name: "swim/timer".into(),
                    version: before["swim/timer"].version.clone(),
                },
                vec![],
            )?;
            assert_eq!(index()?["swim/timer"].state, PageState::Truth);
            assert_eq!(index()?["swim/timer"].area.as_deref(), Some("swim"));
            let restored = index()?;
            let undo = edit(
                PageEdit::BinArea {
                    area: "swim".into(),
                    versions: versions("swim")?,
                },
                vec![],
            )?;
            plan.take_back(&undo, &record::PageAuthor::Person)?;
            assert_eq!(index()?, restored);
            Ok(())
        })
        .unwrap();
    }
    #[test]
    fn titles_forms_and_declarations() {
        let source = "<HTML><title> Tea &amp; paper </title><!-- data-piece='wrong' --><i DATA-PIECE='Light'>Hi</i>";
        assert_eq!(
            content::details("html", source),
            (Some(" Tea & paper ".into()), vec![("Light".into(), None)])
        );
        let md = "```rs\n# example\n```\nTide table\n==========\n### Next ###\n";
        assert_eq!(
            content::details("markdown", md),
            (
                Some("Tide table".into()),
                vec![
                    ("Tide table".into(), Some("Tide table".into())),
                    ("Next".into(), Some("Next".into())),
                ]
            )
        );
        for form in ["svg", "jsx"] {
            assert_eq!(
                content::details(form, "<g data-piece='wave'/>").1,
                vec![("wave".into(), None)]
            );
        }
        assert_eq!(
            content::form("endpoints.json", r#"{"openapi":"3.1.0"}"#),
            "openapi"
        );
        assert_eq!(content::form("plot.ipynb", ""), "notebook");
        assert_eq!(content::form("odd.foo", ""), "file");
    }
    #[test]
    fn address_collisions_and_declared_binary_pieces_remain_readable() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let edit = |action, bytes: &[u8]| {
            locked(root, |plan| {
                plan.edit_pages(
                    action,
                    vec![bytes.into()],
                    PageMaker {
                        target: None,
                        agent: "you".into(),
                        session: None,
                    },
                )
            })
            .unwrap()
        };
        edit(
            show("paper.html", Some("button"), Some("paper")),
            b"Existing page",
        );
        let reply = edit(
            show("button.html", None, Some("button")),
            br#"<div data-piece="paper">First</div><div data-piece="paper-option">Second</div>"#,
        );
        assert_eq!(text(root, "button/paper"), "Existing page");
        assert!(reply.contains("Piece names: paper is button/paper-option-option."));
        assert!(text(root, "button/paper-option-option").contains("First"));
        assert!(text(root, "button/paper-option").contains("Second"));
        let PageEdit::Show(mut pic) = show("grey.png", None, None) else {
            unreachable!()
        };
        pic.pieces.push("Shade".into());
        edit(PageEdit::Show(pic), &[0xfe, 0xff]);
        let piece = fetch(
            root,
            FetchPage {
                project_id: None,
                name: "grey-png/shade".into(),
                file: None,
                offset: Offset::ZERO,
                version: None,
            },
        )
        .unwrap();
        assert_eq!(
            (piece.form.as_str(), piece.bytes.as_slice()),
            ("text", b"shade".as_slice())
        );
    }

    #[test]
    fn renaming_canvas_paper_moves_its_links_and_rejects_stale_text() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let edit = |action, bytes: &[u8]| {
            locked(root, |plan| {
                plan.edit_pages(
                    action,
                    vec![bytes.into()],
                    PageMaker {
                        target: None,
                        agent: "you".into(),
                        session: None,
                    },
                )
            })
        };
        let paper = |name, original: Option<&str>, version: Option<String>| {
            let PageEdit::Show(show) = show("note.svg", None, Some(name)) else {
                unreachable!()
            };
            PageEdit::Paper {
                show: Box::new(show),
                original: original.map(str::to_owned),
                version,
            }
        };
        edit(
            paper("note", None, None),
            br#"<svg><g data-piece="splits"/></svg>"#,
        )
        .unwrap();
        let version = index(root).unwrap().pages[0].version.clone();
        let PageEdit::Show(mut linked) = show("work.md", None, Some("work")) else {
            unreachable!()
        };
        linked.threads = vec!["note".into(), "note/splits".into()];
        edit(PageEdit::Show(linked), b"Training").unwrap();
        assert!(
            edit(
                paper("work", Some("note"), Some(version.clone())),
                b"<svg/>"
            )
            .is_err()
        );
        assert_eq!(text(root, "work"), "Training");
        edit(
            paper("rest", Some("note"), Some(version.clone())),
            br#"<svg><g data-piece="splits"/><text>Rest.</text></svg>"#,
        )
        .unwrap();
        assert!(edit(paper("rest", Some("rest"), Some(version)), b"<svg/>").is_err());
        let pages = index(root).unwrap().pages;
        assert_eq!(pages.len(), 2);
        let rest = pages.iter().find(|p| p.name == "rest").unwrap();
        assert_eq!(rest.place, None, "a sketch takes its place in the order");
        assert_eq!(rest.state, PageState::Draft);
        assert_eq!(
            text(root, "rest"),
            r#"<svg><g data-piece="splits"/><text>Rest.</text></svg>"#
        );
        assert_eq!(
            pages.iter().find(|p| p.name == "work").unwrap().threads,
            ["rest", "rest/splits"]
        );
    }
    #[test]
    fn removing_pages_and_taking_back_preserve_threads_and_placement() {
        let dir = tempfile::tempdir().unwrap();
        locked(dir.path(), |plan| {
            let person = PageMaker {
                target: None,
                agent: "you".into(),
                session: None,
            };
            let agent = PageMaker {
                target: None,
                agent: "codex".into(),
                session: Some(SessionId::mint()),
            };
            let edit = |action| plan.edit_pages(action, vec![], person.clone());
            let PageEdit::Show(mut note) = show("rest.svg", None, Some("rest")) else {
                unreachable!()
            };
            note.threads = vec!["timer".into()];
            plan.edit_pages(
                PageEdit::Paper {
                    show: Box::new(note),
                    original: None,
                    version: None,
                },
                vec![br#"<svg><g data-piece="rest"/></svg>"#.to_vec()],
                person.clone(),
            )?;
            let PageEdit::Show(mut timer) = show("timer.md", None, Some("timer")) else {
                unreachable!()
            };
            timer.threads = vec!["rest".into(), "rest/rest".into()];
            plan.edit_pages(
                PageEdit::Show(timer),
                vec![b"# Timer".to_vec()],
                agent.clone(),
            )?;
            edit(PageEdit::Built {
                name: "timer".into(),
            })?;
            let index_now = || decode(files::document(dir.path(), INDEX)?.as_deref());
            let before = index_now()?;
            let remove = |name: &str| PageEdit::RemoveFromBoard {
                name: name.into(),
                version: before[name].version.clone(),
            };
            assert!(plan.edit_pages(remove("rest"), vec![], agent).is_err());
            let record = edit(remove("rest"))?;
            let after = index_now()?;
            assert!(!after.contains_key("rest"));
            assert!(after["timer"].threads.is_empty());
            let row: ProjectRecord = serde_json::from_str(
                &files::document(dir.path(), &format!("record/{record}.jsonl"))?.unwrap(),
            )
            .unwrap();
            assert_eq!(row.blocks.unwrap().len(), 2);
            plan.take_back(&record, &record::PageAuthor::Person)?;
            assert_eq!(index_now()?, before);
            assert!(
                edit(PageEdit::DeleteForever {
                    name: "timer".into(),
                    version: before["timer"].version.clone()
                })
                .is_err()
            );
            edit(remove("timer"))?;
            let binned = index_now()?["timer"].clone();
            assert_eq!(binned.state, PageState::IdeaBin);
            assert!(edit(remove("timer")).is_err());
            edit(PageEdit::RestorePage {
                name: "timer".into(),
                version: binned.version,
            })?;
            let restored = index_now()?["timer"].clone();
            assert_eq!(restored.state, PageState::Truth);
            assert_eq!(restored.pieces, before["timer"].pieces);
            edit(PageEdit::RemoveFromBoard {
                name: "timer".into(),
                version: restored.version,
            })?;
            edit(PageEdit::DeleteForever {
                name: "timer".into(),
                version: index_now()?["timer"].version.clone(),
            })?;
            assert!(!index_now()?.contains_key("timer"));
            edit(PageEdit::Built {
                name: "rest".into(),
            })?;
            edit(PageEdit::RemoveFromBoard {
                name: "rest".into(),
                version: index_now()?["rest"].version.clone(),
            })?;
            edit(PageEdit::DeleteForever {
                name: "rest".into(),
                version: index_now()?["rest"].version.clone(),
            })?;
            assert!(
                plan.take_back(&record, &record::PageAuthor::Person)
                    .is_err()
            );
            assert!(!index_now()?.contains_key("rest"));

            Ok(())
        })
        .unwrap();
    }
    #[test]
    fn archived_schema_and_endpoint_pieces_keep_their_source() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let edit = |action, bytes: Vec<Vec<u8>>| {
            locked(root, |p| {
                p.edit_pages(
                    action,
                    bytes,
                    PageMaker {
                        target: None,
                        agent: "you".into(),
                        session: None,
                    },
                )
            })
            .unwrap()
        };
        edit(
            show("note.txt", Some("model"), Some("lap")),
            vec![b"Existing area page".to_vec()],
        );
        let sql =
            b"CREATE TABLE Lap (n int PRIMARY KEY); CREATE TABLE Split (n int REFERENCES Lap(n));";
        let reply = edit(show("storage.sql", None, Some("model")), vec![sql.to_vec()]);
        assert!(reply.contains("lap is model/lap-option"));
        let page = index(root)
            .unwrap()
            .pages
            .into_iter()
            .find(|p| p.name == "model")
            .unwrap();
        assert_eq!(
            page.pieces[0].source.as_ref().unwrap().selector.as_deref(),
            Some("Lap")
        );
        edit(
            PageEdit::Built {
                name: "model/split".into(),
            },
            vec![],
        );
        assert!(text(root, "model").starts_with("CREATE TABLE Split"));
        let api=b"openapi: 3.1.0\npaths:\n  /Laps/: {post: {summary: First}}\n  /Laps: {post: {summary: Second}}";
        edit(
            show("endpoints.yaml", None, Some("model")),
            vec![api.to_vec()],
        );
        assert!(text(root, "model/lap-option").starts_with("CREATE TABLE Lap"));
        assert!(text(root, "model/post-laps-2").contains("Second"));
        assert!(!text(root, "model/post-laps-2").contains("First"));
    }

    #[test]
    fn page_lifetime_and_record() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("source.rs"), "source").unwrap();
        let writer = Writer {
            session: SessionId::mint(),
            terminal: TerminalId::mint(),
        };
        let maker = PageMaker {
            target: None,
            agent: "fixture".into(),
            session: Some(writer.session),
        };
        let edit = |action, bytes: Option<&str>| {
            locked(root, |p| {
                p.writing(Some(writer)).edit_pages(
                    action,
                    bytes.into_iter().map(|s| s.as_bytes().into()).collect(),
                    maker.clone(),
                )
            })
            .unwrap()
        };
        let first = show("initial.md", Some("Interface"), None);
        assert!(
            edit(
                first.clone(),
                Some("# Start button\n## Paper\nFold\n## Glass\nPour")
            )
            .contains("New area interface.")
        );
        let place = "interface/start-button";
        edit(PageEdit::Built { name: place.into() }, None);
        let page = &index(root).unwrap().pages[0];
        assert_eq!(page.state, PageState::Truth);
        assert!(page.pieces.iter().all(|p| p.state == PageState::Truth));
        assert_eq!(page.threads, ["architecture"]);
        edit(
            PageEdit::Built {
                name: format!("{place}/paper"),
            },
            None,
        );
        assert_eq!(text(root, place), "## Paper\nFold\n");
        assert_eq!(text(root, &format!("{place}/glass")), "## Glass\nPour");
        edit(PageEdit::StillTrue { name: place.into() }, None);
        let anchor = index(root).unwrap().pages.remove(0).anchors.remove(0);
        assert_eq!(anchor.symbol.as_deref(), Some("start"));
        assert!(anchor.seen.is_some());
        assert_eq!(anchor.fingerprint, Some(agreement::digest(b"source")));
        assert!(edit(first, Some("# Start button\n## Paper\nNew fold")).contains("Renewed"));
        let record = Plan::load(root)
            .unwrap()
            .record_page(&ReadRecord {
                project_id: None,
                before: None,
                decisions: false,
            })
            .unwrap()
            .lines
            .remove(0);
        assert_eq!(record.session, Some(writer.session));
        assert_eq!(record.who, "fixture");
        assert_eq!(index(root).unwrap().pages[0].state, PageState::Draft);
        edit(show("neighbor.zz", None, None), Some("beside"));
        locked(root, |p| {
            p.take_back(&record.id, &crate::plan::record::PageAuthor::Person)
        })
        .unwrap();
        assert_eq!(text(root, place), "## Paper\nFold\n");
        assert_eq!(text(root, "neighbor-zz"), "beside");
        edit(
            show("glass.md", None, Some("interface/start-button/glass")),
            Some("# Clear glass"),
        );
        assert_eq!(text(root, place), "# Clear glass");
        assert_eq!(text(root, &format!("{place}/paper")), "## Paper\nFold\n");
        // Fifteen days later, time has moved every untouched draft to the idea bin.
        let days =
            |n: u64| Time::new(crate::effects::wall().get() + n * 24 * 60 * 60 * 1000).unwrap();
        let swept = locked(root, |p| p.tidy(Time::new(1).unwrap(), days(15))).unwrap();
        assert_eq!(swept.binned.len(), 2);
        let all = index(root).unwrap();
        assert!(all.pages.iter().all(|p| p.state == PageState::IdeaBin));
        assert_eq!(summary(&all), "Areas: interface.\nThe board is empty.");
        locked(root, |plan| {
            let retired = all.pages.iter().find(|p| key(p) == place).unwrap();
            plan.edit_pages(
                PageEdit::RestorePage {
                    name: place.into(),
                    version: retired.version.clone(),
                },
                vec![],
                PageMaker {
                    target: None,
                    agent: "you".into(),
                    session: None,
                },
            )?;
            // Bringing back starts the idle time again.
            assert!(
                plan.tidy(Time::new(1).unwrap(), days(13))?
                    .binned
                    .is_empty()
            );
            let restored = index(root)?
                .pages
                .into_iter()
                .find(|p| key(p) == place)
                .unwrap();
            assert_eq!(restored.state, PageState::Draft);
            assert_eq!(restored.maker, retired.maker);
            assert!(restored.touched.is_some());
            assert_eq!(restored.kept_on_board, None);
            Ok(())
        })
        .unwrap();
        edit(show("glass.md", None, Some(place)), Some("# Back"));
        assert_eq!(text(root, place), "# Back");
        assert_eq!(index(root).unwrap().pages[0].state, PageState::Draft);
        let e = resolve(
            &decode(files::document(root, INDEX).unwrap().as_deref()).unwrap(),
            "interface/strt-button",
        )
        .unwrap_err();
        assert!(e.message.contains("Nearest: interface/start-button"));
        assert!(!e.message.contains("neighbor"));
    }

    #[test]
    fn kit_css_companion_is_attached_automatically_for_relative_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let maker = PageMaker {
            target: None,
            agent: "claude".into(),
            session: None,
        };
        let show_html = |name: &str, files: Vec<(&str, &[u8])>| {
            let names = files.iter().map(|(n, _)| (*n).to_owned()).collect();
            let bytes = files.into_iter().map(|(_, b)| b.to_vec()).collect();
            locked(root, |plan| {
                plan.edit_pages(
                    PageEdit::Show(ShowPage {
                        run_reason: None,
                        files: names,
                        source_path: None,
                        area: None,
                        name: Some(name.into()),
                        title: None,
                        pieces: vec![],
                        threads: vec![],
                        anchors: vec![],
                        fresh_name: None,
                        answer: None,
                        marks: None,
                        pick_one: None,
                    }),
                    bytes,
                    maker.clone(),
                )
            })
            .unwrap()
        };
        for (i, href) in [
            ".align52/kit.css",
            "./.align52/kit.css",
            "../.align52/kit.css",
            "../../.align52/kit.css",
            "kit.css",
            "./kit.css",
        ]
        .into_iter()
        .enumerate()
        {
            let html = format!(
                "<!doctype html><head><link rel=\"stylesheet\" href=\"{href}\"><title>P{i}</title></head><body>Hi</body>"
            );
            let name = format!("linked-{i}");
            show_html(&name, vec![("page.html", html.as_bytes())]);
            let page = index(root)
                .unwrap()
                .pages
                .into_iter()
                .find(|p| p.name == name)
                .unwrap();
            assert_eq!(
                page.files
                    .iter()
                    .map(|f| f.name.as_str())
                    .collect::<Vec<_>>(),
                vec!["page.html", "kit.css"],
                "href={href}"
            );
            let primary = locked(root, |plan| {
                plan.current_page_content(FetchPage {
                    project_id: None,
                    name: name.clone(),
                    file: None,
                    offset: Offset::ZERO,
                    version: None,
                })
            })
            .unwrap();
            assert_eq!(primary.bytes, html.as_bytes());
            let css = locked(root, |plan| {
                plan.current_page_content(FetchPage {
                    project_id: None,
                    name: name.clone(),
                    file: Some("kit.css".into()),
                    offset: Offset::ZERO,
                    version: None,
                })
            })
            .unwrap();
            assert_eq!(css.bytes, crate::project_guide::kit_css().as_bytes());
        }
        // Explicit author companion takes precedence.
        let custom = b"body{color:red}";
        show_html(
            "custom",
            vec![
                (
                    "page.html",
                    b"<link rel=\"stylesheet\" href=\"kit.css\"><p>Custom</p>",
                ),
                ("kit.css", custom),
            ],
        );
        let css = locked(root, |plan| {
            plan.current_page_content(FetchPage {
                project_id: None,
                name: "custom".into(),
                file: Some("kit.css".into()),
                offset: Offset::ZERO,
                version: None,
            })
        })
        .unwrap();
        assert_eq!(css.bytes, custom);
        // External or unrelated stylesheet links never attach kit.css.
        for (name, href) in [
            ("ext", "https://example.com/.align52/kit.css"),
            ("other", "styles.css"),
        ] {
            let html = format!("<link rel=\"stylesheet\" href=\"{href}\"><p>Plain</p>");
            show_html(name, vec![("page.html", html.as_bytes())]);
            let page = index(root)
                .unwrap()
                .pages
                .into_iter()
                .find(|p| p.name == name)
                .unwrap();
            assert_eq!(page.files.len(), 1, "{name}");
        }
    }

    #[test]
    fn agent_bin_records_who_and_why_for_pages_and_pieces_and_refuses_person_pages() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let claude_session = SessionId::mint();
        let codex_session = SessionId::mint();
        let claude = PageMaker {
            target: None,
            agent: "claude".into(),
            session: Some(claude_session),
        };
        let codex = PageMaker {
            target: None,
            agent: "codex".into(),
            session: Some(codex_session),
        };
        let person = PageMaker {
            target: None,
            agent: "you".into(),
            session: None,
        };
        locked(root, |plan| {
            plan.edit_pages(
                show("login.html", None, Some("login-flow")),
                vec![b"<h1>Login</h1>".to_vec()],
                claude.clone(),
            )?;
            plan.edit_pages(
                show("export.html", None, Some("export")),
                vec![
                    br#"<div data-piece="old-table">Old</div><div data-piece="timeline">New</div>"#
                        .to_vec(),
                ],
                codex.clone(),
            )?;
            plan.edit_pages(
                show("note.md", None, Some("note-colours")),
                vec![b"# Colours\n## Palette\nDark".to_vec()],
                person.clone(),
            )?;

            // Refusing a person-made page or piece leaves everything untouched.
            let refused = plan
                .edit_pages(
                    PageEdit::Bin {
                        names: vec!["login-flow".into(), "note-colours".into()],
                        reason: Some("Cleanup".into()),
                    },
                    vec![],
                    claude.clone(),
                )
                .unwrap_err();
            assert_eq!(refused.code, Code::Denied);
            assert!(refused.message.contains("note-colours"));
            assert_eq!(
                index(root)?
                    .pages
                    .iter()
                    .find(|p| p.name == "login-flow")
                    .unwrap()
                    .state,
                PageState::Draft
            );

            let refused_piece = plan
                .edit_pages(
                    PageEdit::Bin {
                        names: vec!["note-colours/palette".into()],
                        reason: None,
                    },
                    vec![],
                    codex.clone(),
                )
                .unwrap_err();
            assert_eq!(refused_piece.code, Code::Denied);
            assert!(refused_piece.message.contains("note-colours/palette"));

            // Claude can bin its own page and Codex's piece in one call with a reason.
            let reply = plan.edit_pages(
                PageEdit::Bin {
                    names: vec!["login-flow".into(), "export/old-table".into()],
                    reason: Some("Replaced by login-flow-2".into()),
                },
                vec![],
                claude.clone(),
            )?;
            assert!(reply.contains("login-flow") && reply.contains("page"));
            assert!(reply.contains("export/old-table") && reply.contains("piece"));

            let snap = index(root)?;
            let login = snap.pages.iter().find(|p| p.name == "login-flow").unwrap();
            assert_eq!(login.state, PageState::IdeaBin);
            let login_bin = login.binned.as_ref().unwrap();
            assert_eq!(login_bin.by, claude);
            assert_eq!(
                login_bin.reason.as_deref(),
                Some("Replaced by login-flow-2")
            );
            assert_eq!(login_bin.automatic, None);

            let export = snap.pages.iter().find(|p| p.name == "export").unwrap();
            assert_eq!(export.state, PageState::Draft);
            let old_table = export
                .pieces
                .iter()
                .find(|p| p.name == "old-table")
                .unwrap();
            assert_eq!(old_table.state, PageState::IdeaBin);
            let piece_bin = old_table.binned.as_ref().unwrap();
            assert_eq!(piece_bin.by, claude);
            assert_eq!(
                piece_bin.reason.as_deref(),
                Some("Replaced by login-flow-2")
            );

            // Project record has lines with who, "moved to the idea bin", thing, and reason.
            let rec = plan.record_page(&ReadRecord {
                project_id: None,
                before: None,
                decisions: false,
            })?;
            let bin_lines: Vec<_> = rec
                .lines
                .iter()
                .filter(|r| r.action == "moved to the idea bin")
                .collect();
            assert_eq!(bin_lines.len(), 2);
            for line in bin_lines {
                assert_eq!(line.who, "claude");
                assert_eq!(line.reason.as_deref(), Some("Replaced by login-flow-2"));
                assert!(line.thing == "login-flow" || line.thing == "export/old-table");
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn final_deletion_and_empty_bin_remove_unused_files_keep_shared_ones_and_delete_binned_pieces()
    {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let claude = PageMaker {
            target: None,
            agent: "claude".into(),
            session: Some(SessionId::mint()),
        };
        let person = PageMaker {
            target: None,
            agent: "you".into(),
            session: None,
        };
        let blob_path = |bytes: &[u8]| root.join(stored_file(bytes));
        let shared = b"<p>Shared bytes</p>";
        let v1 = b"<p>Login v1</p>";
        let v2 = b"<p>Login v2</p>";
        let solo = b"<p>Solo page</p>";
        let live_new = b"<p>Live renewed</p>";
        let export_html =
            br#"<div data-piece="old-table">Old table html</div><div data-piece="keep">Keep</div>"#;

        locked(root, |plan| {
            // Live page starts with `shared`, then renews to `live_new`, so `shared` stays in its history.
            plan.edit_pages(
                show("live.html", None, Some("live")),
                vec![shared.to_vec()],
                claude.clone(),
            )?;
            plan.edit_pages(
                show("live.html", None, Some("live")),
                vec![live_new.to_vec()],
                claude.clone(),
            )?;
            // Page `login` has two unique versions (v1, v2) plus uses `shared` in a companion file.
            plan.edit_pages(
                show("login.html", None, Some("login")),
                vec![v1.to_vec()],
                claude.clone(),
            )?;
            plan.edit_pages(
                PageEdit::Show(ShowPage {
                    run_reason: None,
                    fresh_name: None,
                    source_path: None,
                    files: vec!["login.html".into(), "shared.html".into()],
                    area: None,
                    name: Some("login".into()),
                    title: None,
                    threads: vec![],
                    anchors: vec![],
                    pieces: vec![],
                    answer: None,
                    marks: None,
                    pick_one: None,
                }),
                vec![v2.to_vec(), shared.to_vec()],
                claude.clone(),
            )?;
            // `solo` has its own file, and `export` stays live with one binned piece.
            plan.edit_pages(
                show("solo.html", None, Some("solo")),
                vec![solo.to_vec()],
                claude.clone(),
            )?;
            plan.edit_pages(
                show("export.html", None, Some("export")),
                vec![export_html.to_vec()],
                claude.clone(),
            )?;
            plan.edit_pages(
                PageEdit::Bin {
                    names: vec!["login".into(), "solo".into(), "export/old-table".into()],
                    reason: Some("Outdated".into()),
                },
                vec![],
                claude.clone(),
            )?;

            // Check BinDisk summary before deletion: `shared` is excluded (held by live's v1).
            let snap = index(root)?;
            let disk = snap.bin_disk.as_ref().unwrap();
            assert_eq!(disk.file_count, 3); // v1, v2, solo
            assert_eq!(disk.total_bytes, (v1.len() + v2.len() + solo.len()) as u64);
            let login_disk = disk.entries.iter().find(|e| e.address == "login").unwrap();
            assert_eq!(login_disk.files.len(), 2);
            assert_eq!(login_disk.files[0].version, 2);
            assert_eq!(login_disk.files[1].version, 1);
            assert_eq!(login_disk.bytes, (v1.len() + v2.len()) as u64);
            let piece_disk = disk
                .entries
                .iter()
                .find(|e| e.address == "export/old-table")
                .unwrap();
            assert!(piece_disk.files.is_empty());
            assert!(piece_disk.bytes > 0);

            // Delete binned piece `export/old-table` for good: leaves bin, parent file stays.
            let export_ver = snap
                .pages
                .iter()
                .find(|p| p.name == "export")
                .unwrap()
                .version
                .clone();
            plan.edit_pages(
                PageEdit::DeleteForever {
                    name: "export/old-table".into(),
                    version: export_ver,
                },
                vec![],
                person.clone(),
            )?;
            assert!(blob_path(export_html).is_file());
            let after_piece = index(root)?;
            let export_now = after_piece
                .pages
                .iter()
                .find(|p| p.name == "export")
                .unwrap();
            assert!(!export_now.pieces.iter().any(|p| p.name == "old-table"));
            assert!(export_now.pieces.iter().any(|p| p.name == "keep"));

            // Empty the rest of the bin at once: stale versions refused, current versions accepted.
            assert!(
                plan.edit_pages(
                    PageEdit::EmptyBin {
                        versions: BTreeMap::from([("login".into(), "stale".into())]),
                    },
                    vec![],
                    person.clone(),
                )
                .is_err()
            );
            let versions: BTreeMap<String, String> = after_piece
                .pages
                .iter()
                .filter(|p| p.state == PageState::IdeaBin)
                .map(|p| (key(p), p.version.clone()))
                .collect();
            plan.edit_pages(PageEdit::EmptyBin { versions }, vec![], person.clone())?;

            // Unused files of binned pages are deleted; shared live-version file and live files stay.
            assert!(!blob_path(v1).exists());
            assert!(!blob_path(v2).exists());
            assert!(!blob_path(solo).exists());
            assert!(blob_path(shared).is_file());
            assert!(blob_path(live_new).is_file());
            assert!(blob_path(export_html).is_file());

            // Record lines stay with both "moved to the idea bin" and "deleted for good".
            let rec = plan.record_page(&ReadRecord {
                project_id: None,
                before: None,
                decisions: false,
            })?;
            assert!(
                rec.lines
                    .iter()
                    .any(|r| r.action == "deleted for good" && r.thing == "login")
            );
            assert!(
                rec.lines
                    .iter()
                    .any(|r| r.action == "deleted for good" && r.thing == "solo")
            );
            assert!(
                rec.lines
                    .iter()
                    .any(|r| r.action == "deleted for good" && r.thing == "export/old-table")
            );
            assert!(
                rec.lines.iter().any(|r| r.action == "moved to the idea bin"
                    && r.reason.as_deref() == Some("Outdated"))
            );
            assert!(index(root)?.bin_disk.is_none());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn chosen_moves_draft_records_and_updates_note_refuses_truth_and_bin_and_builds_to_truth() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let session = SessionId::mint();
        let claude = PageMaker {
            target: None,
            agent: "claude".into(),
            session: Some(session),
        };
        let codex = PageMaker {
            target: None,
            agent: "codex".into(),
            session: Some(SessionId::mint()),
        };
        let person = PageMaker {
            target: None,
            agent: "you".into(),
            session: None,
        };
        locked(root, |plan| {
            plan.edit_pages(
                show("board.html", Some("app"), Some("board")),
                vec![
                    br#"<section data-piece="buckets">Buckets</section><section data-piece="list">List</section>"#
                        .to_vec(),
                ],
                claude.clone(),
            )?;
            // An unrelated note on the page stays untouched when chosen runs and updates.
            plan.edit_pages(
                PageEdit::Note {
                    target: "app/board".into(),
                    text: "Keep keyboard navigation".into(),
                },
                vec![],
                person.clone(),
            )?;

            // Draft -> Chosen records the sentence as a note by the calling agent on the page.
            let reply = plan.edit_pages(
                PageEdit::Chosen {
                    name: "app/board".into(),
                    text: "Sort areas into three buckets".into(),
                },
                vec![],
                claude.clone(),
            )?;
            assert!(reply.contains("app/board"), "{reply}");
            let snap = index(root)?;
            assert_eq!(summary(&snap), "Areas: app.\napp/board (chosen)");
            let board = snap.pages.iter().find(|p| key(p) == "app/board").unwrap();
            assert_eq!(board.state, PageState::Chosen);
            assert!(board.pieces.iter().all(|p| p.state == PageState::Chosen));
            assert_eq!(board.threads, ["architecture"]);
            let chosen_id = board.chosen_note.clone().unwrap();
            let note = snap.notes.iter().find(|n| n.id == chosen_id).unwrap();
            assert_eq!(note.text, "Sort areas into three buckets");
            assert_eq!(note.maker, claude);
            assert_eq!(note.on.as_deref(), Some("app/board"));
            assert_eq!(snap.notes.len(), 2);

            // Chosen again updates the chosen note's sentence in place without duplicating notes.
            let reply = plan.edit_pages(
                PageEdit::Chosen {
                    name: "app/board".into(),
                    text: "Sort areas into Waiting on you, Being built and Built".into(),
                },
                vec![],
                codex.clone(),
            )?;
            assert!(reply.contains("app/board"), "{reply}");
            let snap = index(root)?;
            assert_eq!(snap.notes.len(), 2);
            let updated = snap.notes.iter().find(|n| n.id == chosen_id).unwrap();
            assert_eq!(
                updated.text,
                "Sort areas into Waiting on you, Being built and Built"
            );
            assert_eq!(updated.maker, codex);
            let other = snap.notes.iter().find(|n| n.id != chosen_id).unwrap();
            assert_eq!(other.text, "Keep keyboard navigation");

            // Time never moves a Chosen page.
            let later = Time::new(crate::effects::wall().get() + 90 * 24 * 60 * 60 * 1000).unwrap();
            assert_eq!(
                plan.tidy(Time::new(1).unwrap(), later)?,
                tidy::Tidied::default()
            );
            let snap = index(root)?;
            let board = snap.pages.iter().find(|p| key(p) == "app/board").unwrap();
            assert_eq!(board.state, PageState::Chosen);

            // Binning and restoring a Chosen page preserves its Chosen state.
            let ver = board.version.clone();
            plan.edit_pages(
                PageEdit::RemoveFromBoard {
                    name: "app/board".into(),
                    version: ver,
                },
                vec![],
                person.clone(),
            )?;
            // Chosen is refused on an IdeaBin page with a one-line error.
            let binned_err = plan
                .edit_pages(
                    PageEdit::Chosen {
                        name: "app/board".into(),
                        text: "Too late".into(),
                    },
                    vec![],
                    claude.clone(),
                )
                .unwrap_err();
            assert_eq!(binned_err.code, Code::Invalid);
            assert!(!binned_err.message.contains('\n'));
            assert!(binned_err.message.contains("idea bin"), "{}", binned_err.message);

            let binned_ver = index(root)?
                .pages
                .into_iter()
                .find(|p| key(p) == "app/board")
                .unwrap()
                .version;
            plan.edit_pages(
                PageEdit::RestorePage {
                    name: "app/board".into(),
                    version: binned_ver,
                },
                vec![],
                person.clone(),
            )?;
            assert_eq!(
                index(root)?
                    .pages
                    .into_iter()
                    .find(|p| key(p) == "app/board")
                    .unwrap()
                    .state,
                PageState::Chosen
            );

            // Built moves Chosen -> Truth, and Chosen is refused on Truth with a one-line error.
            plan.edit_pages(
                PageEdit::Built {
                    name: "app/board".into(),
                },
                vec![],
                claude.clone(),
            )?;
            let snap = index(root)?;
            let board = snap.pages.iter().find(|p| key(p) == "app/board").unwrap();
            assert_eq!(board.state, PageState::Truth);
            assert!(board.pieces.iter().all(|p| p.state == PageState::Truth));
            assert!(snap.notes.iter().any(|n| n.id == chosen_id));

            let truth_err = plan
                .edit_pages(
                    PageEdit::Chosen {
                        name: "app/board".into(),
                        text: "After built".into(),
                    },
                    vec![],
                    claude.clone(),
                )
                .unwrap_err();
            assert_eq!(truth_err.code, Code::Invalid);
            assert!(!truth_err.message.contains('\n'));
            assert!(truth_err.message.contains("already built"), "{}", truth_err.message);
            Ok(())
        })
        .unwrap();
    }
}
