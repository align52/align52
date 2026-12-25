//! Page answers: per-version marks, remarks and attached sketches on a page.
//!
//! Stored beside `pages/index.json` in `pages/answers.json` (with attached SVG sketches under
//! `pages/answers/`), outside the plan journal and never shown in `align52 read`. Everything
//! belongs to the page version it was made on and is removed when the next version of that page
//! is shown or the page is deleted.
use super::*;
use crate::{calls::Cx, conn::Link, serve::Core};
use std::io::{Read, Seek, SeekFrom};
use std::rc::Rc;

pub(crate) const ANSWERS: &str = "pages/answers.json";
const ANSWERS_DIR: &str = "pages/answers";
const MAX_SKETCH_BYTES: usize = 2 << 20;

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct StoredPageAnswer {
    pub page_version: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub marks: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub remarks: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_remark: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sketches: BTreeMap<String, AnswerSketch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_sketch: Option<AnswerSketch>,
}

impl StoredPageAnswer {
    pub(crate) fn is_empty(&self) -> bool {
        self.marks.is_empty()
            && self.remarks.is_empty()
            && self.page_remark.is_none()
            && self.sketches.is_empty()
            && self.page_sketch.is_none()
    }
}

pub(crate) type AnswerStore = BTreeMap<String, StoredPageAnswer>;

pub(crate) fn decode(raw: Option<&str>) -> Result<AnswerStore, Error> {
    raw.map(serde_json::from_str)
        .transpose()
        .map(Option::unwrap_or_default)
        .map_err(files::read_err)
}

pub(crate) fn encode(store: &AnswerStore) -> Result<Option<String>, Error> {
    if store.is_empty() {
        return Ok(None);
    }
    Ok(Some(
        serde_json::to_string_pretty(store).map_err(files::write_err)? + "\n",
    ))
}

fn write_store(root: &Path, store: &AnswerStore) -> Result<(), Error> {
    let path = files::path(root, &format!("{DIR}/{ANSWERS}"))?;
    match encode(store)? {
        Some(text) => files::atomic(&path, text.as_bytes()),
        None => match fs::remove_file(&path) {
            Ok(()) => files::sync_parent(&path),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(files::write_err(e)),
        },
    }
}

fn sketch_dir(root: &Path, page_key: &str) -> Result<PathBuf, Error> {
    files::path(root, &format!("{DIR}/{ANSWERS_DIR}/{page_key}"))
}

fn remove_dir_if_present(path: &Path) {
    if path.exists() {
        let _ = fs::remove_dir_all(path);
    }
    // Remove empty parent directories up to `pages/answers`.
    let mut cur = path.parent();
    while let Some(dir) = cur {
        if dir.file_name().and_then(|n| n.to_str()) == Some("answers") {
            let _ = fs::remove_dir(dir);
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

/// Remove a page's stored answer state and any attached sketch files from disk.
pub(crate) fn clear_page(root: &Path, page_key: &str) -> Result<(), Error> {
    let raw = files::document(root, ANSWERS)?;
    let mut store = decode(raw.as_deref())?;
    let removed = store.remove(page_key).is_some();
    if removed {
        write_store(root, &store)?;
    }
    if let Ok(dir) = sketch_dir(root, page_key) {
        remove_dir_if_present(&dir);
    }
    Ok(())
}

/// Remove stored answers for multiple pages (e.g. during purge/delete-forever).
pub(crate) fn clear_pages(
    root: &Path,
    keys: impl IntoIterator<Item = String>,
) -> Result<(), Error> {
    let keys: Vec<String> = keys.into_iter().collect();
    if keys.is_empty() {
        return Ok(());
    }
    let raw = files::document(root, ANSWERS)?;
    let mut store = decode(raw.as_deref())?;
    let mut changed = false;
    for k in &keys {
        if store.remove(k).is_some() {
            changed = true;
        }
        if let Ok(dir) = sketch_dir(root, k) {
            remove_dir_if_present(&dir);
        }
    }
    if changed {
        write_store(root, &store)?;
    }
    Ok(())
}

/// Validate and build the optional `PageAnswersSpec` from `ShowPage` flags against a page's
/// declared active pieces.
pub(crate) fn parse_spec(
    active_pieces: &[PagePiece],
    answer: Option<&[String]>,
    marks: Option<&[String]>,
    pick_one: Option<&[Vec<String>]>,
) -> Result<Option<PageAnswersSpec>, Error> {
    let resolve_part = |raw: &str| -> Result<String, Error> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(invalid(
                "Part names cannot be empty. Name declared parts separated by commas, for example --answer a,b.",
            ));
        }
        let slug = files::slug(trimmed);
        if let Some(p) = active_pieces.iter().find(|p| {
            p.name == trimmed
                || p.source
                    .as_ref()
                    .and_then(|s| s.selector.as_deref())
                    .is_some_and(|s| s == trimmed)
                || p.name == slug
        }) {
            return Ok(p.name.clone());
        }
        if active_pieces.is_empty() {
            Err(invalid(format!(
                "No part named {trimmed} on this page. Declare parts with data-piece in HTML or --pieces a,b first."
            )))
        } else {
            let available = active_pieces
                .iter()
                .map(|p| p.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            Err(invalid(format!(
                "No part named {trimmed} on this page. Declare it with data-piece or --pieces, or choose from: {available}."
            )))
        }
    };

    let mut answerable = BTreeSet::new();
    if let Some(list) = answer {
        let non_empty: Vec<&str> = list
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if non_empty.is_empty() {
            return Err(invalid(
                "Name at least one part in --answer, for example --answer a,b.",
            ));
        }
        for raw in non_empty {
            answerable.insert(resolve_part(raw)?);
        }
    }

    let mut groups: Vec<Vec<String>> = Vec::new();
    let mut in_pick_one = BTreeSet::new();
    if let Some(raw_groups) = pick_one {
        for raw_group in raw_groups {
            let mut group = Vec::new();
            let mut seen_here = BTreeSet::new();
            for raw in raw_group.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                let resolved = resolve_part(raw)?;
                if seen_here.insert(resolved.clone()) {
                    group.push(resolved);
                }
            }
            if group.len() < 2 {
                return Err(invalid(
                    "--pick-one needs at least two distinct parts, for example --pick-one a,b.",
                ));
            }
            for part in &group {
                if !in_pick_one.insert(part.clone()) {
                    return Err(invalid(format!(
                        "Part {part} is in more than one --pick-one set. Put each part in at most one --pick-one set."
                    )));
                }
                answerable.insert(part.clone());
            }
            groups.push(group);
        }
    }

    if answerable.is_empty() {
        if marks.is_some() {
            return Err(invalid(
                "--marks needs answerable parts. Add --answer a,b or --pick-one a,b.",
            ));
        }
        return Ok(None);
    }

    let parsed_marks = match marks {
        None => vec![
            AnswerMark {
                word: "Want".into(),
                meaning: AnswerMeaning::Keep,
            },
            AnswerMark {
                word: "Discard".into(),
                meaning: AnswerMeaning::Drop,
            },
        ],
        Some(raw_marks) => {
            let items: Vec<&str> = raw_marks
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            if !(2..=4).contains(&items.len()) {
                return Err(invalid(
                    "--marks takes 2 to 4 marks, each as word:keep, word:drop or word:neutral, for example --marks Want:keep,Later:neutral,Discard:drop.",
                ));
            }
            let mut out = Vec::with_capacity(items.len());
            let mut seen_words = BTreeSet::new();
            for entry in items {
                let Some((word, meaning)) = entry.split_once(':') else {
                    return Err(invalid(format!(
                        "Invalid mark \"{entry}\" in --marks. Write each mark as word:keep, word:drop or word:neutral, for example --marks Want:keep,Discard:drop."
                    )));
                };
                if meaning.contains(':') {
                    return Err(invalid(format!(
                        "Invalid mark \"{entry}\" in --marks. Write each mark as word:keep, word:drop or word:neutral, for example --marks Want:keep,Discard:drop."
                    )));
                }
                let word = word.trim();
                let meaning = meaning.trim();
                let word_ok = !word.is_empty()
                    && word.chars().count() <= 20
                    && word.chars().next().is_some_and(char::is_alphanumeric)
                    && word.chars().all(|c| c.is_alphanumeric() || c == '-');
                if !word_ok {
                    return Err(invalid(format!(
                        "Invalid mark word \"{word}\" in --marks. Use one short word (letters, digits or hyphens, up to 20 characters) with :keep, :drop or :neutral."
                    )));
                }
                let meaning = match meaning {
                    "keep" => AnswerMeaning::Keep,
                    "drop" => AnswerMeaning::Drop,
                    "neutral" => AnswerMeaning::Neutral,
                    _ => {
                        return Err(invalid(format!(
                            "Invalid mark meaning \"{meaning}\" for \"{word}\" in --marks. Use :keep, :drop or :neutral, for example --marks Want:keep,Later:neutral,Discard:drop."
                        )));
                    }
                };
                if !seen_words.insert(word.to_lowercase()) {
                    return Err(invalid(format!(
                        "Duplicate mark \"{word}\" in --marks. Give each mark its own word."
                    )));
                }
                out.push(AnswerMark {
                    word: word.to_owned(),
                    meaning,
                });
            }
            out
        }
    };

    if !groups.is_empty()
        && !parsed_marks
            .iter()
            .any(|m| m.meaning == AnswerMeaning::Keep)
    {
        return Err(invalid(
            "--pick-one needs at least one :keep mark in --marks, for example --marks Choose:keep,Discard:drop.",
        ));
    }

    // Preserve the page's declared piece order so counts and prompts read top-to-bottom.
    let parts: Vec<String> = active_pieces
        .iter()
        .filter(|p| answerable.contains(&p.name))
        .map(|p| p.name.clone())
        .collect();

    Ok(Some(PageAnswersSpec {
        parts,
        marks: parsed_marks,
        pick_one: groups,
    }))
}

fn part_label(page: &BoardPage, piece_name: &str) -> String {
    let raw = page
        .pieces
        .iter()
        .find(|p| p.name == piece_name && p.state != PageState::IdeaBin)
        .and_then(|p| p.label.as_deref())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(piece_name);
    raw.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn format_name(name: &str) -> String {
    let needs_quotes = name
        .chars()
        .any(|c| matches!(c, ',' | ';' | '—' | '.' | '!' | '?' | ':' | '"' | '“' | '”'));
    if needs_quotes {
        format!("\"{}\"", name.replace('"', "'"))
    } else {
        name.to_owned()
    }
}

fn join_names(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [only] => only.clone(),
        [a, b] => format!("{a} and {b}"),
        [head @ .., last] => format!("{} and {last}", head.join(", ")),
    }
}

fn detail_line(
    formatted_name: &str,
    remark: Option<&str>,
    sketch: Option<&AnswerSketch>,
) -> Option<String> {
    match (remark, sketch) {
        (Some(r), Some(s)) => {
            let ends_sentence = r.ends_with(['.', '!', '?']);
            if ends_sentence {
                Some(format!(
                    "{formatted_name}: {r} See the attached sketch at {}.",
                    s.path
                ))
            } else {
                Some(format!(
                    "{formatted_name}: {r}; see the attached sketch at {}.",
                    s.path
                ))
            }
        }
        (Some(r), None) => Some(format!("{formatted_name}: {r}")),
        (None, Some(s)) => Some(format!(
            "{formatted_name}: see the attached sketch at {}.",
            s.path
        )),
        (None, None) => None,
    }
}

fn mark_sentence(mark: &AnswerMark, list: &str) -> String {
    if mark.meaning == AnswerMeaning::Keep
        && (mark.word.eq_ignore_ascii_case("want") || mark.word.eq_ignore_ascii_case("keep"))
    {
        format!("Keep {list}.")
    } else if mark.meaning == AnswerMeaning::Drop && mark.word.eq_ignore_ascii_case("discard") {
        format!("Discard {list}.")
    } else if mark.meaning == AnswerMeaning::Drop && mark.word.eq_ignore_ascii_case("drop") {
        format!("Drop {list}.")
    } else {
        format!("{}: {list}.", mark.word)
    }
}

/// Compose the editable prompt from a page's current marks, remarks and attached sketches.
/// Returns an empty string when nothing is marked, remarked or drawn.
pub(crate) fn compose_prompt(page: &BoardPage, stored: &StoredPageAnswer) -> String {
    if stored.is_empty() {
        return String::new();
    }
    let addr = key(page);
    let mut lines = vec![format!("Revise {addr} and show me the next draft.")];
    let mut emitted_details = BTreeSet::new();

    let push_part_detail = |part: &str, lines: &mut Vec<String>, emitted: &mut BTreeSet<String>| {
        if emitted.contains(part) {
            return;
        }
        let formatted = format_name(&part_label(page, part));
        if let Some(line) = detail_line(
            &formatted,
            stored.remarks.get(part).map(String::as_str),
            stored.sketches.get(part),
        ) {
            lines.push(line);
            emitted.insert(part.to_owned());
        }
    };

    if let Some(spec) = &page.answers {
        let mut pick_one_parts = BTreeSet::new();
        let mut pick_one_winners = BTreeSet::new();
        let mut pick_one_unsettled_open: Vec<Vec<String>> = Vec::new();
        let mut pick_one_settled_others: Vec<String> = Vec::new();

        for group in &spec.pick_one {
            for p in group {
                pick_one_parts.insert(p.clone());
            }
            let winner = group.iter().find(|p| {
                stored.marks.get(*p).is_some_and(|w| {
                    spec.marks
                        .iter()
                        .any(|m| m.word == *w && m.meaning == AnswerMeaning::Keep)
                })
            });
            if let Some(chosen) = winner {
                pick_one_winners.insert(chosen.clone());
                let mark_word = &stored.marks[chosen];
                let chosen_name = format_name(&part_label(page, chosen));
                let others: Vec<String> = group
                    .iter()
                    .filter(|p| *p != chosen)
                    .map(|p| format_name(&part_label(page, p)))
                    .collect();
                let line = if mark_word.eq_ignore_ascii_case("want")
                    || mark_word.eq_ignore_ascii_case("keep")
                {
                    format!("Choose {chosen_name} instead of {}.", join_names(&others))
                } else {
                    format!(
                        "{mark_word}: {chosen_name} instead of {}.",
                        join_names(&others)
                    )
                };
                lines.push(line);
                push_part_detail(chosen, &mut lines, &mut emitted_details);
                for p in group {
                    if p != chosen && !stored.marks.contains_key(p) {
                        pick_one_settled_others.push(p.clone());
                    }
                }
            } else {
                let open_here: Vec<String> = group
                    .iter()
                    .filter(|p| !stored.marks.contains_key(*p))
                    .cloned()
                    .collect();
                if !open_here.is_empty() {
                    pick_one_unsettled_open.push(open_here);
                }
            }
        }

        // Grouped marks in declared mark order (e.g. Want, Later, Discard).
        for mark_def in &spec.marks {
            let group_parts: Vec<&String> = spec
                .parts
                .iter()
                .filter(|p| {
                    !pick_one_winners.contains(*p)
                        && stored.marks.get(*p).is_some_and(|w| w == &mark_def.word)
                })
                .collect();
            if group_parts.is_empty() {
                continue;
            }
            let names: Vec<String> = group_parts
                .iter()
                .map(|p| format_name(&part_label(page, p)))
                .collect();
            lines.push(mark_sentence(mark_def, &join_names(&names)));
            for part in group_parts {
                push_part_detail(part, &mut lines, &mut emitted_details);
            }
        }

        // Unsettled pick-one open options.
        for open_group in pick_one_unsettled_open {
            let names: Vec<String> = open_group
                .iter()
                .map(|p| format_name(&part_label(page, p)))
                .collect();
            let verb = if names.len() == 1 { "is" } else { "are" };
            lines.push(format!(
                "{} {verb} open. You choose one.",
                join_names(&names)
            ));
            for part in &open_group {
                push_part_detail(part, &mut lines, &mut emitted_details);
            }
        }

        // Unmarked regular answerable parts are left to the agent.
        let open_parts: Vec<&String> = spec
            .parts
            .iter()
            .filter(|p| !pick_one_parts.contains(*p) && !stored.marks.contains_key(*p))
            .collect();
        if !open_parts.is_empty() {
            let names: Vec<String> = open_parts
                .iter()
                .map(|p| format_name(&part_label(page, p)))
                .collect();
            let verb = if names.len() == 1 { "is" } else { "are" };
            lines.push(format!("{} {verb} open. You decide.", join_names(&names)));
            for part in open_parts {
                push_part_detail(part, &mut lines, &mut emitted_details);
            }
        }

        // Any remark/sketch left on a non-chosen unmarked part of a settled pick-one group.
        for part in pick_one_settled_others {
            push_part_detail(&part, &mut lines, &mut emitted_details);
        }
    }

    // Declared parts that are not answerable (or any remaining piece with a remark/sketch).
    for piece in &page.pieces {
        if piece.state != PageState::IdeaBin {
            push_part_detail(&piece.name, &mut lines, &mut emitted_details);
        }
    }

    // Whole-page remark and/or sketch.
    if let Some(line) = detail_line(
        "Whole page",
        stored.page_remark.as_deref(),
        stored.page_sketch.as_ref(),
    ) {
        lines.push(line);
    }

    lines.join("\n")
}

fn state_version(page_version: &str, stored: &StoredPageAnswer) -> String {
    let payload = serde_json::to_vec(&(page_version, stored)).unwrap_or_default();
    agreement::digest(&payload)
}

fn build_reply(page: &BoardPage, stored: StoredPageAnswer) -> PageAnswer {
    let version = state_version(&page.version, &stored);
    let prompt = compose_prompt(page, &stored);
    PageAnswer {
        name: key(page),
        page_version: page.version.clone(),
        version,
        marks: stored.marks,
        remarks: stored.remarks,
        page_remark: stored.page_remark,
        sketches: stored.sketches,
        page_sketch: stored.page_sketch,
        prompt,
    }
}

fn active_stored(page: &BoardPage, store: &AnswerStore) -> StoredPageAnswer {
    let k = key(page);
    match store.get(&k) {
        Some(saved) if saved.page_version == page.version => saved.clone(),
        _ => StoredPageAnswer {
            page_version: page.version.clone(),
            ..StoredPageAnswer::default()
        },
    }
}

fn resolve_page_in<'a>(index: &'a Index, name: &str) -> Result<&'a BoardPage, Error> {
    if let Some(page) = index.get(name) {
        return Ok(page);
    }
    let (parent, piece) = resolve(index, name)?;
    if piece.is_some() {
        return Err(invalid(format!(
            "Address the page {parent}, not one of its parts."
        )));
    }
    index
        .get(&parent)
        .ok_or_else(|| Error::new(Code::Gone, format!("No page named {name}.")))
}

fn normalize_remark(text: &str) -> Result<String, Error> {
    let cleaned = text.replace("\r\n", "\n").replace('\r', "\n");
    let collapsed = cleaned
        .lines()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.chars().any(char::is_control) {
        return Err(invalid("Remarks cannot contain control characters."));
    }
    if collapsed.len() > MAX_TEXT {
        return Err(invalid("The remark is too long."));
    }
    Ok(collapsed)
}

fn sketch_filename(page: &BoardPage, piece: Option<&str>) -> String {
    match piece {
        Some(p) => format!("{}.svg", files::slug(p)),
        None => {
            let base = files::slug(&page.name);
            let taken = |cand: &str| {
                page.pieces
                    .iter()
                    .any(|p| p.state != PageState::IdeaBin && files::slug(&p.name) == cand)
            };
            if !taken(&base) {
                format!("{base}.svg")
            } else if !taken("whole-page") {
                "whole-page.svg".into()
            } else {
                "page-sketch.svg".into()
            }
        }
    }
}

fn validate_svg(bytes: &[u8]) -> Result<(), Error> {
    if bytes.is_empty() {
        return Err(invalid("The sketch is empty."));
    }
    if bytes.len() > MAX_SKETCH_BYTES {
        return Err(invalid("The sketch exceeds the size limit."));
    }
    let text =
        std::str::from_utf8(bytes).map_err(|_| invalid("A sketch must be valid UTF-8 SVG."))?;
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    if !(trimmed.starts_with("<svg") || trimmed.starts_with("<?xml")) || !trimmed.contains("<svg") {
        return Err(invalid("A sketch must be an SVG document."));
    }
    Ok(())
}

/// Read the current answer state for one page directly from disk.
pub(crate) fn read_state(
    root: &Path,
    name: &str,
    expected_version: Option<&str>,
) -> Result<PageAnswer, Error> {
    let index = decode_index(root)?;
    let page = resolve_page_in(&index, name)?;
    if expected_version.is_some_and(|v| v != page.version) {
        return Err(conflict());
    }
    let store = decode(files::document(root, ANSWERS)?.as_deref())?;
    let stored = active_stored(page, &store);
    Ok(build_reply(page, stored))
}

fn decode_index(root: &Path) -> Result<Index, Error> {
    Ok(snapshot::load(root)?.pages.clone())
}

/// Apply one edit to a page's answer state (mark, remark, attach/remove sketch).
pub(crate) fn apply_edit(
    root: &Path,
    name: &str,
    version: &str,
    edit: AnswerEdit,
    uploaded_svg: Option<Vec<u8>>,
) -> Result<PageAnswer, Error> {
    let index = decode_index(root)?;
    let page = resolve_page_in(&index, name)?;
    if page.version != version {
        return Err(conflict());
    }
    if page.state == PageState::IdeaBin {
        return Err(invalid(
            "Restore the page from the idea bin before answering it.",
        ));
    }
    let page_key = key(page);
    let mut store = decode(files::document(root, ANSWERS)?.as_deref())?;
    let mut stored = active_stored(page, &store);

    let active_piece = |p: &str| -> Result<(), Error> {
        if page
            .pieces
            .iter()
            .any(|item| item.name == p && item.state != PageState::IdeaBin)
        {
            Ok(())
        } else {
            Err(invalid(format!("No part named {p} on {page_key}.")))
        }
    };

    match edit {
        AnswerEdit::Mark { piece, mark } => {
            let spec = page
                .answers
                .as_ref()
                .ok_or_else(|| invalid(format!("{page_key} has no answerable parts for marks.")))?;
            if !spec.parts.iter().any(|p| p == &piece) {
                return Err(invalid(format!(
                    "Part {piece} does not take marks on {page_key}."
                )));
            }
            match mark {
                None => {
                    stored.marks.remove(&piece);
                }
                Some(word) => {
                    let def = spec.marks.iter().find(|m| m.word == word).ok_or_else(|| {
                        let choices = spec
                            .marks
                            .iter()
                            .map(|m| m.word.as_str())
                            .collect::<Vec<_>>()
                            .join(", ");
                        invalid(format!(
                            "Unknown mark \"{word}\" on {page_key}. Choose one of: {choices}."
                        ))
                    })?;
                    stored.marks.insert(piece.clone(), def.word.clone());
                    if def.meaning == AnswerMeaning::Keep {
                        for group in &spec.pick_one {
                            if group.iter().any(|p| p == &piece) {
                                for other in group {
                                    if other != &piece {
                                        stored.marks.remove(other);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        AnswerEdit::Remark { piece, text } => {
            let cleaned = normalize_remark(&text)?;
            match piece {
                Some(p) => {
                    active_piece(&p)?;
                    if cleaned.is_empty() {
                        stored.remarks.remove(&p);
                    } else {
                        stored.remarks.insert(p, cleaned);
                    }
                }
                None => {
                    stored.page_remark = (!cleaned.is_empty()).then_some(cleaned);
                }
            }
        }
        AnswerEdit::AttachSketch { piece, file: _ } => {
            if let Some(p) = piece.as_deref() {
                active_piece(p)?;
            }
            let bytes = uploaded_svg.ok_or_else(|| {
                invalid("Upload the sketch with pages.upload before attaching it.")
            })?;
            validate_svg(&bytes)?;
            let filename = sketch_filename(page, piece.as_deref());
            let rel_path = format!("{DIR}/{ANSWERS_DIR}/{page_key}/{filename}");
            let full_path = files::path(root, &rel_path)?;
            files::atomic(&full_path, &bytes)?;
            let sketch = AnswerSketch {
                file: filename,
                path: rel_path,
                digest: agreement::digest(&bytes),
            };
            match piece {
                Some(p) => {
                    stored.sketches.insert(p, sketch);
                }
                None => {
                    stored.page_sketch = Some(sketch);
                }
            }
        }
        AnswerEdit::RemoveSketch { piece } => {
            let removed = match piece {
                Some(p) => {
                    active_piece(&p)?;
                    stored.sketches.remove(&p)
                }
                None => stored.page_sketch.take(),
            };
            if let Some(sketch) = removed
                && let Ok(full_path) = files::path(root, &sketch.path)
            {
                let _ = fs::remove_file(full_path);
            }
        }
    }

    if stored.is_empty() {
        store.remove(&page_key);
        if let Ok(dir) = sketch_dir(root, &page_key) {
            remove_dir_if_present(&dir);
        }
    } else {
        store.insert(page_key, stored.clone());
    }
    write_store(root, &store)?;
    Ok(build_reply(page, stored))
}

/// Fetch one chunk (up to 48 KiB) of an attached answer sketch SVG.
pub(crate) fn fetch_sketch(
    root: &Path,
    args: FetchAnswerSketch,
) -> Result<AnswerSketchContent, Error> {
    let index = decode_index(root)?;
    let page = resolve_page_in(&index, &args.name)?;
    if page.version != args.version {
        return Err(conflict());
    }
    let store = decode(files::document(root, ANSWERS)?.as_deref())?;
    let stored = active_stored(page, &store);
    let sketch = match args.piece.as_deref() {
        Some(p) => stored.sketches.get(p),
        None => stored.page_sketch.as_ref(),
    }
    .ok_or_else(|| Error::new(Code::Gone, "No sketch is attached there."))?;
    let path = files::path(root, &sketch.path)?;
    let mut opened = fs::File::open(path).map_err(files::read_err)?;
    let length = opened.metadata().map_err(files::read_err)?.len();
    let from = u64::from(args.offset);
    opened
        .seek(SeekFrom::Start(from))
        .map_err(files::read_err)?;
    let mut bytes = Vec::new();
    opened
        .take(48 * 1024)
        .read_to_end(&mut bytes)
        .map_err(files::read_err)?;
    let end = from + bytes.len() as u64;
    let next = if end < length {
        Some(
            Offset::new(end)
                .ok_or_else(|| files::read_err("File size exceeds the protocol range."))?,
        )
    } else {
        None
    };
    Ok(AnswerSketchContent {
        file: sketch.file.clone(),
        path: sketch.path.clone(),
        digest: sketch.digest.clone(),
        bytes,
        next,
    })
}

pub(crate) struct Wait {
    pub project: ProjectId,
    pub link: Rc<Link>,
    pub call: CallId,
    pub name: String,
    pub version: Option<String>,
    since: Option<String>,
    // Replace a previous wait only once the initial read resolves the
    // canonical page name and confirms a matching version.
    parked: bool,
    token: Rc<()>,
    pub subscription: Option<Uuid>,
}

/// RPC handler for `pages.answer_read`. Supports optional `since` long-polling across windows.
pub(crate) fn read_call(cx: &mut Cx, args: ReadPageAnswer) -> Option<Control> {
    read_call_for(cx, args, None)
}

pub(crate) fn read_call_for(
    cx: &mut Cx,
    args: ReadPageAnswer,
    subscription: Option<Uuid>,
) -> Option<Control> {
    let project = match super::super::project(cx, args.project_id) {
        Ok(p) => p,
        Err(e) => return Some(call::PagesAnswerRead::reply(cx.id, Err(e))),
    };
    if let Err(e) = watch::open(cx.core, project.id, Path::new(&project.folder)) {
        return Some(call::PagesAnswerRead::reply(cx.id, Err(e)));
    }
    let token = Rc::new(());
    if subscription.is_some() && args.since.is_some() {
        // Like pages.list, a quiet linked answer must renew before the host
        // drops its waiter. Never renew a replacement with a reused call id.
        let (service, key) = (cx.core.me.clone(), Rc::downgrade(&token));
        crate::serve::slow::spawn("answers.renew", async move {
            tokio::time::sleep(align52_proto::board::RENEW_AFTER).await;
            let (Some(service), Some(key)) = (service.upgrade(), key.upgrade()) else {
                return;
            };
            let mut core = service.borrow_mut();
            if let Some(w) = core
                .plans
                .answer_waits
                .iter_mut()
                .find(|w| Rc::ptr_eq(&w.token, &key))
            {
                w.since = None;
                notify(&mut core, project.id);
            }
        });
    }
    cx.core.plans.answer_waits.push(Wait {
        project: project.id,
        link: cx.link.clone(),
        call: cx.id,
        name: args.name,
        version: args.version,
        since: args.since,
        subscription,
        parked: false,
        token,
    });
    notify(cx.core, project.id);
    None
}

/// RPC handler for `pages.answer`.
pub(crate) fn edit_call(cx: &mut Cx, args: EditPageAnswer) -> Result<PageAnswer, Error> {
    let project = super::super::project(cx, args.project_id)?;
    let uploaded_svg = match &args.edit {
        AnswerEdit::AttachSketch { file, .. } => {
            let mut uploads = cx.link.page_uploads.borrow_mut();
            let mut f = uploads
                .remove(file)
                .ok_or_else(|| invalid(format!("Read {file} and upload it again.")))?;
            f.rewind().map_err(files::read_err)?;
            let mut bytes = Vec::new();
            f.read_to_end(&mut bytes).map_err(files::read_err)?;
            Some(bytes)
        }
        _ => None,
    };
    let answer = with_lock(Path::new(&project.folder), |root| {
        apply_edit(root, &args.name, &args.version, args.edit, uploaded_svg)
    })?;
    notify(cx.core, project.id);
    Ok(answer)
}

/// RPC handler for `pages.answer_sketch`.
pub(crate) fn sketch_call(cx: &mut Cx, args: FetchAnswerSketch) -> Option<Control> {
    service::read::<call::PagesAnswerSketch>(cx, args.project_id, move |plan| {
        fetch_sketch(&plan.root, args)
    })
}

/// Wake every waiting `pages.answer_read` for `project` whose state changed.
pub(crate) fn notify(core: &mut Core, project: ProjectId) {
    if !core.plans.answer_waits.iter().any(|w| w.project == project) {
        return;
    }
    if let Some(again) = core.plans.answer_reads.get_mut(&project) {
        *again = true;
        return;
    }
    let folder = match crate::effects::read(core, |tx| tx.project(project)) {
        Ok(Some(p)) => PathBuf::from(p.folder),
        _ => {
            core.plans.answer_waits.retain(|w| {
                if w.project == project {
                    w.link.send(&call::PagesAnswerRead::reply(
                        w.call,
                        Err(Error::new(Code::Gone, NO_PROJECT)),
                    ));
                    false
                } else {
                    true
                }
            });
            return;
        }
    };
    let mut keys = Vec::new();
    let mut requests = Vec::new();
    for wait in core
        .plans
        .answer_waits
        .iter_mut()
        .filter(|w| w.project == project)
    {
        keys.push(wait.token.clone());
        requests.push((wait.name.clone(), wait.version.clone()));
    }
    core.plans.answer_reads.insert(project, false);
    let me = core.me.clone();
    let work = tokio::task::spawn_blocking(move || {
        with_lock(&folder, |root| {
            Ok(requests
                .into_iter()
                .map(|(name, version)| read_state(root, &name, version.as_deref()))
                .collect::<Vec<_>>())
        })
    });
    crate::serve::slow::spawn("answers.read", async move {
        let replies = work.await.map_err(files::read_err).and_then(|r| r);
        let Some(service) = me.upgrade() else { return };
        let mut core = service.borrow_mut();
        let waits = &mut core.plans.answer_waits;

        for (i, key) in keys.into_iter().enumerate() {
            // A disconnect, project close or replacement invalidates only
            // this request, even if the caller reuses its call id.
            let Some(pos) = waits.iter().position(|w| Rc::ptr_eq(&w.token, &key)) else {
                continue;
            };
            let mut w = waits.remove(pos);
            let result = match &replies {
                Ok(replies) => replies[i].clone(),
                Err(error) => Err(error.clone()),
            };
            match result {
                Ok(answer) if w.since.as_ref() == Some(&answer.version) => {
                    if !w.parked {
                        waits.retain(|old| {
                            if old.parked
                                && Rc::ptr_eq(&w.link, &old.link)
                                && old.subscription == w.subscription
                                && old.project == project
                                && old.name == answer.name
                            {
                                old.link.send(&call::PagesAnswerRead::reply(
                                    old.call,
                                    Err(Error::new(
                                        Code::Gone,
                                        "A newer answer watch replaced this one.",
                                    )),
                                ));
                                false
                            } else {
                                true
                            }
                        });
                        w.parked = true;
                        w.name = answer.name;
                    }
                    waits.push(w);
                }
                other => w.link.send(&call::PagesAnswerRead::reply(w.call, other)),
            }
        }
        if core.plans.answer_reads.remove(&project) == Some(true) {
            notify(&mut core, project);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEEKLY_DIGEST_HTML: &str = r#"<!doctype html>
<html><head><title>Weekly digest email</title></head><body>
<div data-piece="delivery"><div class="fname">Delivery</div><p>Daily or weekly for all projects.</p></div>
<div data-piece="ranking"><div class="fname">Team ranking</div><p>Rank teammates by tasks finished.</p></div>
<div data-piece="activity"><div class="fname">Activity chart</div><p>Plot finished tasks by day.</p></div>
<div data-piece="finished"><div class="fname">Finished tasks</div><p>Link to work completed this week.</p></div>
<div data-piece="deadlines"><div class="fname">Next deadlines</div><p>Show what's due in the next seven days.</p></div>
<div data-piece="time"><div class="fname">Time log</div><p>Break down hours by project.</p></div>
<div data-piece="blockers"><div class="fname">Blockers</div><p>Name the blocker and its owner.</p></div>
<div data-piece="quiet"><div class="fname">Quiet weeks</div><p>Skip the email if nothing changed.</p></div>
</body></html>"#;

    const SAMPLE_SVG: &[u8] =
        br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 48"><path d="M4 24L116 24" stroke="#9058d8"/></svg>"##;

    fn agent_maker() -> PageMaker {
        PageMaker {
            target: None,
            agent: "claude".into(),
            session: None,
        }
    }

    fn show_page(
        root: &Path,
        file: &str,
        addr: &str,
        html: &str,
        answer: Option<Vec<&str>>,
        marks: Option<Vec<&str>>,
        pick_one: Option<Vec<Vec<&str>>>,
    ) -> Result<String, Error> {
        let (area, name) = match addr.split_once('/') {
            Some((a, n)) => (Some(a.into()), Some(n.into())),
            None => (None, Some(addr.into())),
        };
        let edit = PageEdit::Show(ShowPage {
            run_reason: None,
            fresh_name: None,
            source_path: None,
            files: vec![file.into()],
            area,
            name,
            title: None,
            threads: vec![],
            anchors: vec![],
            pieces: vec![],
            answer: answer.map(|v| v.into_iter().map(Into::into).collect()),
            marks: marks.map(|v| v.into_iter().map(Into::into).collect()),
            pick_one: pick_one.map(|groups| {
                groups
                    .into_iter()
                    .map(|g| g.into_iter().map(Into::into).collect())
                    .collect()
            }),
        });
        locked(root, |p| {
            p.edit_pages(edit, vec![html.as_bytes().to_vec()], agent_maker())
        })
    }

    fn page_version(root: &Path, key: &str) -> String {
        let idx = super::super::index(root).unwrap();
        idx.pages
            .into_iter()
            .find(|p| super::super::key(p) == key)
            .unwrap()
            .version
    }

    #[test]
    fn declaration_validation_rejects_bad_flags_with_helpful_errors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        // Unknown part in --answer names available parts.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec!["delivery", "nope"]),
            None,
            None,
        )
        .unwrap_err();
        assert_eq!(err.code, Code::Invalid);
        assert!(err.message.contains("No part named nope"));
        assert!(err.message.contains("delivery"));

        // Empty --answer tells what to write.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec![""]),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.message.contains("--answer a,b"));

        // --marks without --answer or --pick-one.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            None,
            Some(vec!["Want:keep", "Discard:drop"]),
            None,
        )
        .unwrap_err();
        assert!(err.message.contains("--marks needs answerable parts"));

        // Too few / too many marks.
        for bad in [
            vec!["Want:keep"],
            vec!["A:keep", "B:keep", "C:neutral", "D:drop", "E:drop"],
        ] {
            let err = show_page(
                root,
                "weekly.html",
                "mail/weekly-digest",
                WEEKLY_DIGEST_HTML,
                Some(vec!["delivery"]),
                Some(bad),
                None,
            )
            .unwrap_err();
            assert!(err.message.contains("2 to 4 marks"));
        }

        // Bad mark meaning and missing colon.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec!["delivery"]),
            Some(vec!["Want:keep", "Skip:maybe"]),
            None,
        )
        .unwrap_err();
        assert!(err.message.contains(":keep, :drop or :neutral"));

        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec!["delivery"]),
            Some(vec!["Want", "Discard:drop"]),
            None,
        )
        .unwrap_err();
        assert!(err.message.contains("word:keep"));

        // Duplicate mark word (case-insensitive).
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec!["delivery"]),
            Some(vec!["Want:keep", "want:drop"]),
            None,
        )
        .unwrap_err();
        assert!(err.message.contains("Duplicate mark"));

        // --pick-one with fewer than 2 distinct parts.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            None,
            None,
            Some(vec![vec!["delivery"]]),
        )
        .unwrap_err();
        assert!(err.message.contains("at least two distinct parts"));

        // Overlapping --pick-one sets.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            None,
            None,
            Some(vec![
                vec!["delivery", "ranking"],
                vec!["ranking", "activity"],
            ]),
        )
        .unwrap_err();
        assert!(err.message.contains("more than one --pick-one set"));

        // --pick-one without a :keep mark.
        let err = show_page(
            root,
            "weekly.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            None,
            Some(vec!["Later:neutral", "Drop:drop"]),
            Some(vec![vec!["delivery", "ranking"]]),
        )
        .unwrap_err();
        assert!(err.message.contains("at least one :keep mark"));
    }

    #[test]
    fn weekly_digest_example_prompt_lifecycle_and_privacy_from_read() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        show_page(
            root,
            "weekly-digest.html",
            "mail/weekly-digest",
            WEEKLY_DIGEST_HTML,
            Some(vec![
                "delivery",
                "ranking",
                "activity",
                "finished",
                "deadlines",
                "time",
                "blockers",
                "quiet",
            ]),
            None,
            None,
        )
        .unwrap();

        let v1 = page_version(root, "mail/weekly-digest");

        // Nothing answered yet => empty prompt.
        let empty = read_state(root, "mail/weekly-digest", Some(&v1)).unwrap();
        assert_eq!(empty.prompt, "");

        // Apply the exact walkthrough state:
        // Want: delivery, activity, finished, deadlines, blockers
        // Discard: ranking, time
        // Open: quiet
        // Remark on delivery; sketch on activity.
        for (piece, mark) in [
            ("delivery", "Want"),
            ("ranking", "Discard"),
            ("activity", "Want"),
            ("finished", "Want"),
            ("deadlines", "Want"),
            ("time", "Discard"),
            ("blockers", "Want"),
        ] {
            apply_edit(
                root,
                "mail/weekly-digest",
                &v1,
                AnswerEdit::Mark {
                    piece: piece.into(),
                    mark: Some(mark.into()),
                },
                None,
            )
            .unwrap();
        }
        apply_edit(
            root,
            "mail/weekly-digest",
            &v1,
            AnswerEdit::Remark {
                piece: Some("delivery".into()),
                text: "weekly, not daily; only projects I starred".into(),
            },
            None,
        )
        .unwrap();
        let state = apply_edit(
            root,
            "mail/weekly-digest",
            &v1,
            AnswerEdit::AttachSketch {
                piece: Some("activity".into()),
                file: "activity.svg".into(),
            },
            Some(SAMPLE_SVG.to_vec()),
        )
        .unwrap();

        assert_eq!(
            state.prompt,
            [
                "Revise mail/weekly-digest and show me the next draft.",
                "Keep Delivery, Activity chart, Finished tasks, Next deadlines and Blockers.",
                "Delivery: weekly, not daily; only projects I starred",
                "Activity chart: see the attached sketch at .align52/project/pages/answers/mail/weekly-digest/activity.svg.",
                "Discard Team ranking and Time log.",
                "Quiet weeks is open. You decide.",
            ]
            .join("\n")
        );

        // Sketch file exists on disk and can be read via fetch_sketch.
        let sketch_path =
            root.join(".align52/project/pages/answers/mail/weekly-digest/activity.svg");
        assert!(sketch_path.is_file());
        let fetched = fetch_sketch(
            root,
            FetchAnswerSketch {
                project_id: None,
                name: "mail/weekly-digest".into(),
                version: v1.clone(),
                piece: Some("activity".into()),
                offset: Offset::ZERO,
            },
        )
        .unwrap();
        assert_eq!(fetched.bytes, SAMPLE_SVG);
        assert!(fetched.next.is_none());

        // Nothing of answers leaks into align52 read (`summary`, `notes`, or `record/`).
        let idx = super::super::index(root).unwrap();
        let sum = super::super::summary(&idx);
        assert!(!sum.contains("weekly, not daily"));
        assert!(!sum.contains("activity.svg"));
        assert!(idx.notes.is_empty());
        let records = files::listed(root, "record", "jsonl").unwrap();
        for rec in records {
            let text = files::document(root, &rec).unwrap().unwrap_or_default();
            assert!(!text.contains("weekly, not daily"));
            assert!(!text.contains("activity.svg"));
        }

        // Next version shown by the agent clears marks, remarks, and sketch files on disk.
        show_page(
            root,
            "weekly-digest.html",
            "mail/weekly-digest",
            "<!doctype html><html><head><title>Weekly digest email</title></head><body><p>Next draft</p></body></html>",
            None,
            None,
            None,
        )
        .unwrap();
        let v2 = page_version(root, "mail/weekly-digest");
        assert_ne!(v1, v2);
        let cleared = read_state(root, "mail/weekly-digest", Some(&v2)).unwrap();
        assert!(cleared.marks.is_empty());
        assert!(cleared.remarks.is_empty());
        assert!(cleared.sketches.is_empty());
        assert_eq!(cleared.prompt, "");
        assert!(!sketch_path.exists());
        assert!(!root.join(".align52/project/pages/answers.json").exists());
    }

    #[test]
    fn custom_marks_pick_one_and_prompt_edge_cases() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        // Page with custom marks (Want / Later / Discard), a pick-one group,
        // a non-answerable part, and names with punctuation.
        let html = r#"<!doctype html><html><head><title>Product page</title></head><body>
<div data-piece="hero"><b>Hero: bold, wide</b></div>
<div data-piece="cards"><b>Cards (3-up)</b></div>
<div data-piece="table"><b>Comparison, full</b></div>
<div data-piece="footer"><b>Footer</b></div>
</body></html>"#;

        show_page(
            root,
            "product.html",
            "site/product",
            html,
            Some(vec!["hero", "cards", "table"]),
            Some(vec!["Want:keep", "Later:neutral", "Discard:drop"]),
            Some(vec![vec!["cards", "table"]]),
        )
        .unwrap();
        let v1 = page_version(root, "site/product");

        // Non-answerable part rejects marks, but accepts remarks and drawings.
        let err = apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Mark {
                piece: "footer".into(),
                mark: Some("Want".into()),
            },
            None,
        )
        .unwrap_err();
        assert_eq!(err.code, Code::Invalid);

        // Edge case: only a drawing on a non-answerable part (everything answerable still open).
        let only_draw = apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::AttachSketch {
                piece: Some("footer".into()),
                file: "footer.svg".into(),
            },
            Some(SAMPLE_SVG.to_vec()),
        )
        .unwrap();
        assert_eq!(
            only_draw.prompt,
            [
                "Revise site/product and show me the next draft.",
                "Cards (3-up) and \"Comparison, full\" are open. You choose one.",
                "\"Hero: bold, wide\" is open. You decide.",
                "Footer: see the attached sketch at .align52/project/pages/answers/site/product/footer.svg.",
            ]
            .join("\n")
        );

        // Pick-one: choosing cards clears table when switched.
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Mark {
                piece: "cards".into(),
                mark: Some("Want".into()),
            },
            None,
        )
        .unwrap();
        let switched = apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Mark {
                piece: "table".into(),
                mark: Some("Want".into()),
            },
            None,
        )
        .unwrap();
        assert!(!switched.marks.contains_key("cards"));
        assert_eq!(
            switched.marks.get("table").map(String::as_str),
            Some("Want")
        );

        // Custom neutral mark + whole-page remark & drawing.
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Mark {
                piece: "hero".into(),
                mark: Some("Later".into()),
            },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Remark {
                piece: None,
                text: "Tighten the spacing overall.".into(),
            },
            None,
        )
        .unwrap();
        let full = apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::AttachSketch {
                piece: None,
                file: "page.svg".into(),
            },
            Some(SAMPLE_SVG.to_vec()),
        )
        .unwrap();
        assert_eq!(
            full.prompt,
            [
                "Revise site/product and show me the next draft.",
                "Choose \"Comparison, full\" instead of Cards (3-up).",
                "Later: \"Hero: bold, wide\".",
                "Footer: see the attached sketch at .align52/project/pages/answers/site/product/footer.svg.",
                "Whole page: Tighten the spacing overall. See the attached sketch at .align52/project/pages/answers/site/product/product.svg.",
            ]
            .join("\n")
        );

        // Edge case: everything discarded, no remarks/sketches.
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::RemoveSketch {
                piece: Some("footer".into()),
            },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::RemoveSketch { piece: None },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/product",
            &v1,
            AnswerEdit::Remark {
                piece: None,
                text: "".into(),
            },
            None,
        )
        .unwrap();
        for p in ["hero", "cards", "table"] {
            apply_edit(
                root,
                "site/product",
                &v1,
                AnswerEdit::Mark {
                    piece: p.into(),
                    mark: Some("Discard".into()),
                },
                None,
            )
            .unwrap();
        }
        let all_discarded = read_state(root, "site/product", Some(&v1)).unwrap();
        assert_eq!(
            all_discarded.prompt,
            [
                "Revise site/product and show me the next draft.",
                "Discard \"Hero: bold, wide\", Cards (3-up) and \"Comparison, full\".",
            ]
            .join("\n")
        );
    }

    #[test]
    fn colon_names_in_prompt_are_quoted_before_detail_colon() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        let html = r#"<!doctype html><html><head><title>Colon names</title></head><body>
<div data-piece="intro"><b>Hero: bold, wide</b></div>
<div data-piece="summary"><b>Summary:</b></div>
<div data-piece="notes"><b>Notes:</b></div>
</body></html>"#;

        show_page(
            root,
            "colon.html",
            "site/colon",
            html,
            Some(vec!["intro", "summary"]),
            None,
            None,
        )
        .unwrap();
        let v1 = page_version(root, "site/colon");

        apply_edit(
            root,
            "site/colon",
            &v1,
            AnswerEdit::Mark {
                piece: "intro".into(),
                mark: Some("Want".into()),
            },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/colon",
            &v1,
            AnswerEdit::Remark {
                piece: Some("intro".into()),
                text: "keep the headline crisp".into(),
            },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/colon",
            &v1,
            AnswerEdit::Remark {
                piece: Some("summary".into()),
                text: "tighten to two lines".into(),
            },
            None,
        )
        .unwrap();
        apply_edit(
            root,
            "site/colon",
            &v1,
            AnswerEdit::AttachSketch {
                piece: Some("summary".into()),
                file: "summary.svg".into(),
            },
            Some(SAMPLE_SVG.to_vec()),
        )
        .unwrap();
        let state = apply_edit(
            root,
            "site/colon",
            &v1,
            AnswerEdit::AttachSketch {
                piece: Some("notes".into()),
                file: "notes.svg".into(),
            },
            Some(SAMPLE_SVG.to_vec()),
        )
        .unwrap();

        assert_eq!(
            state.prompt,
            [
                "Revise site/colon and show me the next draft.",
                "Keep \"Hero: bold, wide\".",
                "\"Hero: bold, wide\": keep the headline crisp",
                "\"Summary:\" is open. You decide.",
                "\"Summary:\": tighten to two lines; see the attached sketch at .align52/project/pages/answers/site/colon/summary.svg.",
                "\"Notes:\": see the attached sketch at .align52/project/pages/answers/site/colon/notes.svg.",
            ]
            .join("\n")
        );
    }
}
