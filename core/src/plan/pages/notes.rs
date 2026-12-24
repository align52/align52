//! Board notes live in `pages/notes.json`, apart from the page index, so a note carries no
//! Draft/Truth state, title row or file. A note exists until it is in the idea bin. Person-made
//! note pages of earlier versions convert into notes in place, keeping text and place.
use super::*;

pub(crate) const NOTES: &str = "pages/notes.json";
pub(crate) type NoteIndex = BTreeMap<String, BoardNote>;
pub(super) const PERSON: &str = "you";

pub(crate) fn decode(raw: Option<&str>) -> Result<NoteIndex, Error> {
    let notes: NoteIndex = raw
        .map(serde_json::from_str)
        .transpose()
        .map(Option::unwrap_or_default)
        .map_err(files::read_err)?;
    if notes
        .iter()
        .any(|(id, note)| id.is_empty() || id.contains('/') || note.id != *id)
    {
        return Err(files::read_err("invalid note index"));
    }
    Ok(notes)
}

pub(crate) fn encode(notes: &NoteIndex) -> Result<Option<String>, Error> {
    if notes.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        serde_json::to_string_pretty(notes).map_err(files::write_err)? + "\n",
    ))
}

/// The board's version covers pages and notes, so a changed note wakes every waiting reader.
pub(crate) fn version_digest(index_raw: Option<&str>, notes_raw: Option<&str>) -> String {
    let index_raw = index_raw.unwrap_or("");
    match notes_raw {
        Some(notes_raw) => agreement::digest(format!("{index_raw}\0{notes_raw}").as_bytes()),
        None => agreement::digest(index_raw.as_bytes()),
    }
}

/// Line ends become `\n`, trailing spaces go, and blank lines before and after the text go.
pub(crate) fn normalize(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let start = lines.iter().position(|l| !l.is_empty());
    let end = lines.iter().rposition(|l| !l.is_empty());
    match (start, end) {
        (Some(start), Some(end)) => lines[start..=end].join("\n"),
        _ => String::new(),
    }
}

/// The first line, which the board sets heavier as the note's title.
pub(crate) fn title(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
}

pub(super) fn person(maker: &PageMaker) -> bool {
    maker.agent == PERSON && maker.session.is_none()
}

/// A name from the title's first words that no page, piece or other note uses.
pub(super) fn mint_id(
    index: &Index,
    notes: &NoteIndex,
    text: &str,
    preferred: Option<&str>,
) -> String {
    let words = title(text)
        .split_whitespace()
        .take(6)
        .collect::<Vec<_>>()
        .join(" ");
    let base = preferred
        .filter(|p| !p.is_empty() && !p.contains('/'))
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if words.chars().any(char::is_alphanumeric) {
                files::slug(&words)
            } else {
                "note".into()
            }
        });
    let free = |name: &str| !occupied(index, name) && !notes.contains_key(name);
    if free(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|name| free(name))
        .unwrap()
}

/// Agents write, change and bin only their own notes; the person may change any note.
pub(crate) fn owned(note: &BoardNote, maker: &PageMaker) -> Result<(), Error> {
    if person(maker) || (note.maker.agent == maker.agent && note.maker.target == maker.target) {
        return Ok(());
    }
    let by = if note.maker.agent == PERSON {
        "the person".to_owned()
    } else {
        note.maker.agent.clone()
    };
    Err(Error::new(
        Code::Denied,
        format!("Refused {}: made by {by}.", note.id),
    ))
}

/// A note may sit on a page or piece that is on the board.
fn target(index: &Index, name: &str) -> Result<String, Error> {
    let (parent, piece) = exact(index, name)
        .ok_or_else(|| Error::new(Code::Gone, format!("No page or piece named {name}.")))?;
    let page = &index[&parent];
    let binned = page.state == PageState::IdeaBin
        || piece.as_ref().is_some_and(|leaf| {
            page.pieces
                .iter()
                .any(|p| &p.name == leaf && p.state == PageState::IdeaBin)
        });
    if binned {
        return Err(invalid(format!("{name} is in the idea bin.")));
    }
    Ok(address(&parent, piece.as_deref()))
}

fn known<'a>(notes: &'a mut NoteIndex, id: &str) -> Result<&'a mut BoardNote, Error> {
    notes.get_mut(id).ok_or_else(|| {
        Error::new(
            Code::Gone,
            format!("No note named {id}. Use align52 read to choose a name."),
        )
    })
}

fn page_text(root: &Path, digest: &str) -> Option<String> {
    if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let path = files::path(root, &format!("{DIR}/pages/files/{digest}")).ok()?;
    String::from_utf8(fs::read(path).ok()?).ok()
}

/// A note the person wrote on the canvas before notes had their own model: one text file
/// placed by the person, never built, with no links, anchors or followed file.
pub(super) fn legacy_note(page: &BoardPage) -> bool {
    person(&page.maker)
        && !matches!(page.state, PageState::Truth | PageState::Chosen)
        && page.files.len() == 1
        && page.place.is_some()
        && page.selected.is_none()
        && page.anchors.is_empty()
        && page.threads.is_empty()
        && page.followed_file.is_none()
        && matches!(page.form.as_str(), "markdown" | "plain" | "text")
}

/// Turn person-made note pages into notes in place, keeping their text, place and bin state.
/// Writes nothing once no such page remains.
pub(crate) fn convert(plan: &Plan) -> Result<(), Error> {
    let current = snapshot::load(&plan.root)?;
    if !current.legacy {
        return Ok(());
    }
    let before = current.raw.clone();
    let mut index = current.pages.clone();
    let legacy: Vec<String> = index
        .iter()
        .filter(|(_, page)| legacy_note(page))
        .map(|(key, _)| key.clone())
        .collect();
    if legacy.is_empty() {
        return Ok(());
    }
    let notes_before = files::document(&plan.root, NOTES)?;
    let mut notes = decode(notes_before.as_deref())?;
    let mut ends = BTreeSet::new();
    for key in legacy {
        let Some(text) = page_text(&plan.root, &index[&key].files[0].digest) else {
            continue;
        };
        let text = normalize(&text);
        if text.is_empty() {
            continue;
        }
        let page = index.remove(&key).unwrap();
        ends.insert(key);
        let id = mint_id(&index, &notes, &text, Some(&page.name));
        let binned = (page.state == PageState::IdeaBin).then(|| {
            page.binned.clone().unwrap_or(BinInfo {
                by: page.maker.clone(),
                reason: None,
                at: page.time,
                automatic: None,
            })
        });
        notes.insert(
            id.clone(),
            BoardNote {
                id,
                text,
                maker: page.maker,
                time: page.time,
                version: page.version,
                place: page.place,
                on: None,
                binned,
            },
        );
    }
    if ends.is_empty() {
        return Ok(());
    }
    for page in index.values_mut() {
        page.threads.retain(|to| !ends.contains(to));
    }
    let row = record::line(
        PERSON,
        "Note",
        "turned note pages into notes",
        "notes",
        "notes",
    );
    transaction::commit(
        plan,
        &[
            files::Replacement {
                path: plan.document(INDEX)?,
                before,
                after: super::encode(&index)?,
            },
            files::Replacement {
                path: plan.document(NOTES)?,
                before: notes_before,
                after: encode(&notes)?,
            },
            record::replacement(&plan.root, &row)?,
        ],
    )
}

fn on_address(note: &BoardNote, addresses: &BTreeSet<String>) -> bool {
    note.on.as_deref().is_some_and(|on| {
        addresses.contains(on)
            || on
                .rsplit_once('/')
                .is_some_and(|(parent, _)| addresses.contains(parent))
    })
}

/// Notes follow their element to a new address.
pub(crate) fn follow(notes: &mut NoteIndex, links: &BTreeMap<String, String>) -> bool {
    let mut changed = false;
    for note in notes.values_mut() {
        if let Some(next) = note.on.as_deref().and_then(|on| links.get(on)) {
            note.on = Some(next.clone());
            changed = true;
        }
    }
    changed
}

/// Notes on pages or pieces deleted for good go with them.
pub(crate) fn drop_on(notes: &mut NoteIndex, removed: &BTreeSet<String>) -> bool {
    let count = notes.len();
    notes.retain(|_, note| !on_address(note, removed));
    notes.len() != count
}

pub(crate) fn header(note: &BoardNote) -> String {
    match &note.on {
        Some(on) => format!("{} (note by {}, on {on})", note.id, note.maker.agent),
        None => format!("{} (note by {})", note.id, note.maker.agent),
    }
}

/// One line per note on the board: its name, maker, element and text.
pub(crate) fn lines<'a>(notes: impl IntoIterator<Item = &'a BoardNote>) -> Vec<String> {
    notes
        .into_iter()
        .filter(|n| n.binned.is_none())
        .map(|n| format!("{}: {}", header(n), serde_json::to_string(&n.text).unwrap()))
        .collect()
}

/// A note put on a draft or changed there touches the draft: its idle time starts again. Returns
/// the page index to write when a draft was touched.
fn touch(
    raw: Option<&str>,
    old: &NoteIndex,
    notes: &NoteIndex,
    now: Time,
) -> Result<Option<Option<String>>, Error> {
    let mut index = super::decode(raw)?;
    let mut touched = false;
    for note in notes.values().filter(|n| n.binned.is_none()) {
        let Some(on) = &note.on else { continue };
        if old
            .get(&note.id)
            .is_some_and(|o| o.text == note.text && o.on == note.on)
        {
            continue;
        }
        if let Some((parent, _)) = exact(&index, on)
            && let Some(page) = index.get_mut(&parent)
            && page.state == PageState::Draft
        {
            page.touched = Some(now);
            touched = true;
        }
    }
    Ok(if touched {
        Some(super::encode(&index)?)
    } else {
        None
    })
}

/// Notes attached to a page or to one of its pieces.
pub(crate) fn on<'a>(notes: &'a [BoardNote], address: &str) -> Vec<&'a BoardNote> {
    let set = BTreeSet::from([address.to_owned()]);
    notes.iter().filter(|n| on_address(n, &set)).collect()
}

impl Plan {
    pub(super) fn write_notes(
        &self,
        before: Option<String>,
        notes: &NoteIndex,
        rows: Vec<ProjectRecord>,
    ) -> Result<(), Error> {
        self.write_notes_with(before, notes, rows, None)
    }
    /// Writes the notes, and with `pages` the page index in the same transaction.
    fn write_notes_with(
        &self,
        before: Option<String>,
        notes: &NoteIndex,
        rows: Vec<ProjectRecord>,
        pages: Option<files::Replacement>,
    ) -> Result<(), Error> {
        let mut writes = vec![files::Replacement {
            path: self.document(NOTES)?,
            before,
            after: encode(notes)?,
        }];
        writes.extend(pages);
        for mut row in rows {
            if let Some(w) = self.writer {
                row.session = Some(w.session);
                row.target = self
                    .remote_edit
                    .as_ref()
                    .map(|r| r.member.target.to_string());
                row.terminal = Some(w.terminal);
            }
            writes.push(record::replacement(&self.root, &row)?);
        }
        transaction::commit(self, &writes)
    }

    pub(crate) fn edit_note(&self, edit: PageEdit, maker: &PageMaker) -> Result<String, Error> {
        let raw = files::document(&self.root, INDEX)?;
        let mut index = super::decode(raw.as_deref())?;
        let before = files::document(&self.root, NOTES)?;
        let mut notes = decode(before.as_deref())?;
        let now = crate::effects::wall();
        let bin = |maker: &PageMaker| BinInfo {
            by: maker.clone(),
            reason: None,
            at: now,
            automatic: None,
        };
        let (reply, row): (String, ProjectRecord) = match edit {
            PageEdit::SaveNote {
                id: None,
                text,
                place,
                on,
                ..
            } => {
                let text = normalize(&text);
                if text.is_empty() {
                    return Err(invalid("Write the note's text."));
                }
                let on = on.map(|on| target(&index, &on)).transpose()?;
                let id = mint_id(&index, &notes, &text, None);
                notes.insert(
                    id.clone(),
                    BoardNote {
                        id: id.clone(),
                        text,
                        maker: maker.clone(),
                        time: now,
                        version: Uuid::now_v7().to_string(),
                        place,
                        on,
                        binned: None,
                    },
                );
                let row = record::line(&maker.agent, "Note", "wrote note", &id, &id);
                (id, row)
            }
            PageEdit::SaveNote {
                id: Some(id),
                version,
                text,
                ..
            } => {
                let text = normalize(&text);
                if text.is_empty() {
                    return Err(invalid("Write the note's text."));
                }
                let note = known(&mut notes, &id)?;
                owned(note, maker)?;
                if note.binned.is_some() || version.is_some_and(|v| v != note.version) {
                    return Err(conflict());
                }
                if note.text != text {
                    note.text = text;
                    note.version = Uuid::now_v7().to_string();
                }
                let row = record::line(&maker.agent, "Note", "changed note", &id, &id);
                (id, row)
            }
            PageEdit::Note { target: name, text } => {
                let text = normalize(&text);
                if text.is_empty() {
                    return Err(invalid("Write the note's text."));
                }
                if exact(&index, &name).is_none() && notes.contains_key(&name) {
                    let note = known(&mut notes, &name)?;
                    owned(note, maker)?;
                    if note.binned.is_some() {
                        return Err(invalid(format!("{name} is in the idea bin.")));
                    }
                    note.text = text;
                    note.version = Uuid::now_v7().to_string();
                    let row = record::line(&maker.agent, "Note", "changed note", &name, &name);
                    (format!("Changed {name}."), row)
                } else {
                    let (parent, piece) = resolve_saved(&self.root, &mut index, &name)?;
                    let on = target(&index, &address(&parent, piece.as_deref()))?;
                    let id = mint_id(&index, &notes, &text, None);
                    notes.insert(
                        id.clone(),
                        BoardNote {
                            id: id.clone(),
                            text,
                            maker: maker.clone(),
                            time: now,
                            version: Uuid::now_v7().to_string(),
                            place: None,
                            on: Some(on.clone()),
                            binned: None,
                        },
                    );
                    let row = record::line(&maker.agent, "Note", "noted", &id, &on);
                    (format!("Noted {id} on {on}."), row)
                }
            }
            PageEdit::PlaceNote { id, place, on } => {
                let on = on.map(|on| target(&index, &on)).transpose()?;
                let note = known(&mut notes, &id)?;
                owned(note, maker)?;
                if note.binned.is_some() {
                    return Err(conflict());
                }
                // Filing changes only the holder: a note in a card keeps no place of its own.
                if note.on == on && (on.is_some() || note.place.as_ref() == Some(&place)) {
                    return Ok(id);
                }
                if on.is_none() {
                    note.place = Some(place);
                }
                note.on = on;
                let row = record::line(&maker.agent, "Note", "placed note", &id, &id);
                (id, row)
            }
            PageEdit::BinNote { id, version } => {
                let note = known(&mut notes, &id)?;
                owned(note, maker)?;
                if note.binned.is_some() || note.version != version {
                    return Err(conflict());
                }
                note.binned = Some(bin(maker));
                note.version = Uuid::now_v7().to_string();
                let row =
                    record::line(&maker.agent, "Note", "moved note to the idea bin", &id, &id);
                // Bring back needs the binned version.
                (note.version.clone(), row)
            }
            PageEdit::RestoreNote { id, version } => {
                if !person(maker) {
                    return Err(invalid("Only the person can bring back a note."));
                }
                let note = known(&mut notes, &id)?;
                if note.binned.is_none() || note.version != version {
                    return Err(conflict());
                }
                // A note whose element left the board comes back on its own.
                if note
                    .on
                    .as_deref()
                    .is_some_and(|on| target(&index, on).is_err())
                {
                    note.on = None;
                    note.place = None;
                }
                note.binned = None;
                note.version = Uuid::now_v7().to_string();
                let row = record::line(&maker.agent, "Note", "brought back note", &id, &id);
                (id, row)
            }
            PageEdit::DeleteNote { id, version } => {
                if !person(maker) {
                    return Err(invalid("Only the person can delete a note for good."));
                }
                let note = known(&mut notes, &id)?;
                if note.binned.is_none() || note.version != version {
                    return Err(conflict());
                }
                notes.remove(&id);
                let row = record::line(&maker.agent, "Note", "deleted note for good", &id, &id);
                (id, row)
            }
            _ => return Err(invalid("Not a note edit.")),
        };
        self.set_remote_outcome(&reply);
        let pages = touch(raw.as_deref(), &decode(before.as_deref())?, &notes, now)?
            .map(|after| {
                Ok::<_, Error>(files::Replacement {
                    path: self.document(super::INDEX)?,
                    before: raw.clone(),
                    after,
                })
            })
            .transpose()?;
        self.write_notes_with(before, &notes, vec![row], pages)?;
        Ok(reply)
    }

    /// An agent bins its own notes by name with `align52 bin`.
    pub(crate) fn bin_notes(
        &self,
        names: &[String],
        reason: Option<&str>,
        maker: &PageMaker,
    ) -> Result<Vec<String>, Error> {
        let before = files::document(&self.root, NOTES)?;
        let mut notes = decode(before.as_deref())?;
        let at = crate::effects::wall();
        let mut rows = Vec::new();
        for name in names {
            let note = notes.get_mut(name).ok_or_else(conflict)?;
            owned(note, maker)?;
            if note.binned.is_some() {
                return Err(invalid(format!("{name} is already in the idea bin.")));
            }
            let mut row = record::line(
                &maker.agent,
                "Note",
                "moved note to the idea bin",
                name,
                name,
            );
            row.reason = reason.map(str::to_owned);
            note.binned = Some(BinInfo {
                by: maker.clone(),
                reason: row.reason.clone(),
                at,
                automatic: None,
            });
            note.version = row.id.clone();
            rows.push(row);
        }
        self.write_notes(before, &notes, rows)?;
        Ok(names
            .iter()
            .map(|n| format!("binned    {n}    note"))
            .collect())
    }

    /// Bring notes along when pages change address or leave for good.
    pub(crate) fn notes_follow(
        &self,
        agent: &str,
        links: &BTreeMap<String, String>,
        removed: &BTreeSet<String>,
    ) -> Result<(), Error> {
        let before = files::document(&self.root, NOTES)?;
        let mut notes = decode(before.as_deref())?;
        let moved = follow(&mut notes, links);
        let dropped = drop_on(&mut notes, removed);
        if moved || dropped {
            let row = record::line(
                agent,
                "Note",
                "moved notes with their pages",
                "notes",
                "notes",
            );
            self.write_notes(before, &notes, vec![row])?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn maker(agent: &str, session: bool) -> PageMaker {
        PageMaker {
            target: None,
            agent: agent.into(),
            session: session.then(SessionId::mint),
        }
    }
    fn show(file: &str, name: &str) -> PageEdit {
        PageEdit::Show(ShowPage {
            run_reason: None,
            fresh_name: None,
            files: vec![file.into()],
            source_path: None,
            area: None,
            name: Some(name.into()),
            title: None,
            threads: vec![],
            anchors: vec![],
            pieces: vec![],
            answer: None,
            marks: None,
            pick_one: None,
        })
    }
    fn notes(root: &Path) -> Vec<BoardNote> {
        index(root).unwrap().notes
    }
    fn save(text: &str, place: Option<PagePlace>) -> PageEdit {
        PageEdit::SaveNote {
            id: None,
            version: None,
            text: text.into(),
            place,
            on: None,
        }
    }

    #[test]
    fn a_note_is_its_text_with_the_first_line_as_title() {
        assert_eq!(
            normalize("\r\n  \nBetween sets  \r\n- Last split\r\n[ ] Lanes\n\n"),
            "Between sets\n- Last split\n[ ] Lanes"
        );
        assert_eq!(title("\n  Between sets\nKeep the split."), "Between sets");
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let you = maker("you", false);
        locked(root, |plan| {
            let id = plan.edit_pages(
                save(
                    "Between sets\nKeep the split.",
                    Some(PagePlace { x: 70, y: 30 }),
                ),
                vec![],
                you.clone(),
            )?;
            assert_eq!(id, "between-sets");
            let second = plan.edit_pages(save("Between sets", None), vec![], you.clone())?;
            assert_eq!(second, "between-sets-2");
            let empty = plan
                .edit_pages(save(" \n ", None), vec![], you.clone())
                .unwrap_err();
            assert_eq!(empty.code, Code::Invalid);
            let note = notes(root).into_iter().find(|n| n.id == id).unwrap();
            assert_eq!(note.text, "Between sets\nKeep the split.");
            assert_eq!(note.place, Some(PagePlace { x: 70, y: 30 }));
            assert_eq!(note.maker, you);
            assert!(index(root)?.pages.is_empty(), "a note is no page");
            // Ticking a box changes the text under the note's version; an old version conflicts.
            let ticked = plan.edit_pages(
                PageEdit::SaveNote {
                    id: Some(id.clone()),
                    version: Some(note.version.clone()),
                    text: "Between sets\n[x] Keep the split.".into(),
                    place: None,
                    on: None,
                },
                vec![],
                you.clone(),
            )?;
            assert_eq!(ticked, id);
            let stale = plan
                .edit_pages(
                    PageEdit::SaveNote {
                        id: Some(id.clone()),
                        version: Some(note.version.clone()),
                        text: "Other".into(),
                        place: None,
                        on: None,
                    },
                    vec![],
                    you.clone(),
                )
                .unwrap_err();
            assert_eq!(stale.code, Code::Conflict);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn agents_note_on_elements_with_their_maker_and_never_touch_the_persons_notes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let you = maker("you", false);
        let codex = maker("codex", true);
        let claude = maker("claude", true);
        locked(root, |plan| {
            plan.edit_pages(
                show("timer.html", "timer"),
                vec![br#"<div data-piece="split">Split</div>"#.to_vec()],
                claude.clone(),
            )?;
            let reply = plan.edit_pages(
                PageEdit::Note {
                    target: "timer/split".into(),
                    text: "Tenths only\nThe pads report tenths.".into(),
                },
                vec![],
                codex.clone(),
            )?;
            assert_eq!(reply, "Noted tenths-only on timer/split.");
            let note = notes(root).into_iter().find(|n| n.id == "tenths-only").unwrap();
            assert_eq!(note.maker, codex, "the maker is recorded like a page's");
            assert_eq!(note.on.as_deref(), Some("timer/split"));
            assert_eq!(note.place, None);
            // The bare piece name resolves like any page command.
            let reply = plan.edit_pages(
                PageEdit::Note {
                    target: "split".into(),
                    text: "Second".into(),
                },
                vec![],
                codex.clone(),
            )?;
            assert_eq!(reply, "Noted second on timer/split.");
            // The maker changes its own note by name; another agent is refused.
            let changed = plan.edit_pages(
                PageEdit::Note {
                    target: "tenths-only".into(),
                    text: "Tenths only\nThe pads report tenths, so no hundredths.".into(),
                },
                vec![],
                codex.clone(),
            )?;
            assert_eq!(changed, "Changed tenths-only.");
            let refused = plan
                .edit_pages(
                    PageEdit::Note {
                        target: "tenths-only".into(),
                        text: "Mine now".into(),
                    },
                    vec![],
                    claude.clone(),
                )
                .unwrap_err();
            assert_eq!((refused.code, refused.message.as_str()), (Code::Denied, "Refused tenths-only: made by codex."));
            // A person's note is refused by name, to change and to bin.
            let mine = plan.edit_pages(save("Lap count", None), vec![], you.clone())?;
            for edit in [
                PageEdit::Note {
                    target: mine.clone(),
                    text: "Changed".into(),
                },
                PageEdit::Bin {
                    names: vec![mine.clone()],
                    reason: None,
                },
            ] {
                let refused = plan.edit_pages(edit, vec![], codex.clone()).unwrap_err();
                assert_eq!(refused.code, Code::Denied);
                assert_eq!(refused.message, "Refused lap-count: made by the person.");
            }
            assert!(notes(root).iter().all(|n| n.binned.is_none()));
            // The maker bins its own note.
            let binned = plan.edit_pages(
                PageEdit::Bin {
                    names: vec!["second".into()],
                    reason: Some("Merged".into()),
                },
                vec![],
                codex.clone(),
            )?;
            assert!(binned.contains("second"));
            let second = notes(root).into_iter().find(|n| n.id == "second").unwrap();
            assert_eq!(second.binned.unwrap().reason.as_deref(), Some("Merged"));
            // Agents read the notes on the board with their element.
            let all = notes(root);
            assert_eq!(
                lines(&all),
                vec![
                    r#"lap-count (note by you): "Lap count""#.to_owned(),
                    r#"tenths-only (note by codex, on timer/split): "Tenths only\nThe pads report tenths, so no hundredths.""#.to_owned(),
                ]
            );
            assert_eq!(on(&all, "timer").len(), 2);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn deleting_moves_a_note_to_the_idea_bin_and_brings_it_back() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let you = maker("you", false);
        let codex = maker("codex", true);
        locked(root, |plan| {
            plan.edit_pages(
                show("timer.html", "timer"),
                vec![b"<p>Timer</p>".to_vec()],
                codex.clone(),
            )?;
            let id = plan.edit_pages(
                save(
                    "Between sets\nKeep the split.",
                    Some(PagePlace { x: 0, y: 0 }),
                ),
                vec![],
                you.clone(),
            )?;
            let version = notes(root)[0].version.clone();
            plan.edit_pages(
                PageEdit::PlaceNote {
                    id: id.clone(),
                    place: PagePlace { x: 312, y: 0 },
                    on: Some("timer".into()),
                },
                vec![],
                you.clone(),
            )?;
            let placed = notes(root).into_iter().next().unwrap();
            assert_eq!(
                (placed.on.as_deref(), placed.version.as_str()),
                (Some("timer"), version.as_str())
            );
            plan.edit_pages(
                PageEdit::BinNote {
                    id: id.clone(),
                    version: version.clone(),
                },
                vec![],
                you.clone(),
            )?;
            let binned = notes(root).into_iter().next().unwrap();
            assert_eq!(
                binned.text, "Between sets\nKeep the split.",
                "the bin keeps the text"
            );
            assert_eq!(binned.binned.as_ref().unwrap().by, you);
            let again = plan
                .edit_pages(
                    PageEdit::BinNote {
                        id: id.clone(),
                        version: binned.version.clone(),
                    },
                    vec![],
                    you.clone(),
                )
                .unwrap_err();
            assert_eq!(again.code, Code::Conflict);
            // An agent cannot bring a note back.
            let refused = plan
                .edit_pages(
                    PageEdit::RestoreNote {
                        id: id.clone(),
                        version: binned.version.clone(),
                    },
                    vec![],
                    codex.clone(),
                )
                .unwrap_err();
            assert_eq!(refused.code, Code::Invalid);
            plan.edit_pages(
                PageEdit::RestoreNote {
                    id: id.clone(),
                    version: binned.version.clone(),
                },
                vec![],
                you.clone(),
            )?;
            let back = notes(root).into_iter().next().unwrap();
            assert!(back.binned.is_none());
            assert_eq!(
                (back.on.as_deref(), back.place.clone()),
                (Some("timer"), Some(PagePlace { x: 0, y: 0 }))
            );
            // Only a binned note is deleted for good, and empty bin takes binned notes too.
            let live = plan
                .edit_pages(
                    PageEdit::DeleteNote {
                        id: id.clone(),
                        version: back.version.clone(),
                    },
                    vec![],
                    you.clone(),
                )
                .unwrap_err();
            assert_eq!(live.code, Code::Conflict);
            let reply = plan.edit_pages(
                PageEdit::BinNote {
                    id: id.clone(),
                    version: back.version.clone(),
                },
                vec![],
                you.clone(),
            )?;
            let binned = notes(root).into_iter().next().unwrap();
            // Bring back needs the binned version, so binning answers with it.
            assert_eq!(reply, binned.version);
            plan.edit_pages(
                PageEdit::EmptyBin {
                    versions: BTreeMap::from([(format!("note:{id}"), binned.version)]),
                },
                vec![],
                you.clone(),
            )?;
            assert!(notes(root).is_empty());
            // A note on a page deleted for good goes with it.
            plan.edit_pages(
                PageEdit::Note {
                    target: "timer".into(),
                    text: "On the timer".into(),
                },
                vec![],
                codex.clone(),
            )?;
            let page = index(root)?.pages.remove(0);
            plan.edit_pages(
                PageEdit::RemoveFromBoard {
                    name: "timer".into(),
                    version: page.version,
                },
                vec![],
                you.clone(),
            )?;
            let page = index(root)?.pages.remove(0);
            plan.edit_pages(
                PageEdit::DeleteForever {
                    name: "timer".into(),
                    version: page.version,
                },
                vec![],
                you.clone(),
            )?;
            assert!(notes(root).is_empty());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn person_note_pages_become_notes_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let you = maker("you", false);
        let claude = maker("claude", true);
        locked(root, |plan| {
            let page = |file: &str, name: &str, bytes: &[u8]| {
                plan.edit_pages(show(file, name), vec![bytes.to_vec()], you.clone())
            };
            page(
                "between-sets.md",
                "between-sets",
                b"Between sets\nKeep the split.\n",
            )?;
            page("lap.txt", "lap", b"Lap count")?;
            page("sketch.svg", "sketch", br#"<svg class="align52-sketch"/>"#)?;
            plan.edit_pages(
                show("timer.html", "timer"),
                vec![b"<p>Timer</p>".to_vec()],
                claude.clone(),
            )?;
            // An earlier version stored the person's canvas notes as placed pages.
            let mut pages = super::super::decode(files::document(root, INDEX)?.as_deref())?;
            for (name, x) in [("between-sets", 72), ("lap", 384), ("sketch", 696)] {
                pages.get_mut(name).unwrap().place = Some(PagePlace { x, y: -24 });
            }
            fs::write(
                plan.document(INDEX)?,
                super::super::encode(&pages)?.unwrap(),
            )
            .unwrap();
            let lap = plan.current_pages()?;
            assert_eq!(lap.pages.len(), 2, "reading converts");
            let mut all = lap.notes;
            all.sort_by(|a, b| a.id.cmp(&b.id));
            assert_eq!(all.len(), 2);
            assert_eq!(
                (all[0].id.as_str(), all[0].text.as_str()),
                ("between-sets", "Between sets\nKeep the split.")
            );
            assert_eq!(all[0].place, Some(PagePlace { x: 72, y: -24 }));
            assert_eq!(all[0].maker, you);
            assert_eq!(
                (all[1].id.as_str(), all[1].place.clone()),
                ("lap", Some(PagePlace { x: 384, y: -24 }))
            );
            let names: Vec<_> = lap.pages.iter().map(|p| p.name.as_str()).collect();
            assert_eq!(
                names,
                ["sketch", "timer"],
                "sketches and agent pages stay pages"
            );
            let version = index(root)?.version;
            plan.current_pages()?;
            assert_eq!(
                index(root)?.version,
                version,
                "a second read writes nothing"
            );
            Ok(())
        })
        .unwrap();
    }
}
