use super::*;

pub(super) fn form(file: &str, text: &str) -> String {
    if let Some(form) = super::code::suffix(&file.to_ascii_lowercase()) {
        return form.into();
    }
    if let Some(form) = super::text::detect(file, text) {
        return form.into();
    }
    if let Some(form) = follow::definition(file, text) {
        return form.into();
    }
    let ext = Path::new(file)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "html",
        "svg" => "svg",
        "jsx" | "tsx" => "jsx",
        "md" | "markdown" => "markdown",
        "png" | "jpeg" | "jpg" | "gif" | "webp" | "avif" | "bmp" => "picture",
        "ipynb" => "notebook",
        "mmd" | "mermaid" => "mermaid",
        _ if let Some(form) = super::code::detect(file, text) => form,
        "txt" => "text",
        _ => "file",
    }
    .into()
}

// Byte offsets let a named section retain the author's Markdown exactly.
fn headings(source: &str) -> Vec<(usize, String)> {
    let mut result = vec![];
    let mut fence: Option<(char, usize)> = None;
    let mut offset = 0;
    let mut previous = None;
    for raw in source.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        let s = line.trim_start_matches(' ');
        let indent = line.len() - s.len();
        let mark = s.chars().next().unwrap_or(' ');
        let count = s.chars().take_while(|c| *c == mark).count();
        if let Some((ch, n)) = fence {
            if indent <= 3 && mark == ch && count >= n && s[count..].trim().is_empty() {
                fence = None;
            }
        } else if indent <= 3 && matches!(mark, '`' | '~') && count >= 3 {
            fence = Some((mark, count));
            previous = None;
        } else if indent <= 3
            && mark == '#'
            && count <= 6
            && s[count..].starts_with(char::is_whitespace)
        {
            let mut title = s[count..].trim();
            let trimmed = title.trim_end_matches('#');
            if trimmed.ends_with(char::is_whitespace) {
                title = trimmed.trim_end();
            }
            result.push((offset, title.to_string()));
            previous = None;
        } else if indent <= 3
            && matches!(mark, '=' | '-')
            && s.trim_end().len() == count
            && let Some((at, title)) = previous.take()
        {
            result.push((at, title));
        } else {
            previous = (!s.trim().is_empty() && indent <= 3).then(|| (offset, s.trim().to_owned()));
        }
        offset += raw.len();
    }
    result
}
pub(super) fn links_kit_css(source: &str) -> bool {
    let doc = Document::from(source);
    doc.select("link[href]").iter().any(|el| {
        let rel = el.attr("rel").unwrap_or_default();
        let stylesheet = rel
            .split_ascii_whitespace()
            .any(|word| word.eq_ignore_ascii_case("stylesheet"));
        if !stylesheet {
            return false;
        }
        let href = el.attr("href").unwrap_or_default();
        let mut s = href.trim();
        while let Some(rest) = s.strip_prefix("./") {
            s = rest;
        }
        if s == "kit.css" {
            return true;
        }
        while let Some(rest) = s.strip_prefix("../") {
            s = rest;
        }
        s == ".align52/kit.css"
    })
}

fn extract_piece_label(form: &str, el: &dom_query::Selection) -> Option<String> {
    let clean = |raw: &str| -> Option<String> {
        let s = raw
            .chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        (!s.is_empty() && s.chars().count() <= 120).then_some(s)
    };
    if let Some(attr) = el.attr("data-label")
        && let Some(s) = clean(&attr)
    {
        return Some(s);
    }
    if form == "svg" {
        for attr in ["title", "aria-label"] {
            if let Some(v) = el.attr(attr)
                && let Some(s) = clean(&v)
            {
                return Some(s);
            }
        }
        let t = el.select("title").first().text();
        if let Some(s) = clean(&t) {
            return Some(s);
        }
        return None;
    }
    for selector in [
        ".fname",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "b",
        "strong",
        "figcaption",
        "legend",
        "summary",
    ] {
        let found = el.select(selector).first();
        if !found.exists() {
            continue;
        }
        let raw = found.text();
        let text = if found.select(".tag").exists() {
            let tag = found.select(".tag").text();
            raw.trim_end_matches(tag.as_ref()).to_owned()
        } else {
            raw.to_string()
        };
        if let Some(s) = clean(&text) {
            return Some(s);
        }
    }
    for attr in ["title", "aria-label"] {
        if let Some(v) = el.attr(attr)
            && let Some(s) = clean(&v)
        {
            return Some(s);
        }
    }
    None
}

pub(super) fn details(form: &str, source: &str) -> (Option<String>, Vec<(String, Option<String>)>) {
    if matches!(form, "dot" | "mermaid") {
        return (
            None,
            super::text::selectors(form, source)
                .into_iter()
                .map(|s| (s, None))
                .collect(),
        );
    }
    if super::code::structured(form) {
        return (
            None,
            super::code::selectors(form, source)
                .into_iter()
                .map(|s| (s, None))
                .collect(),
        );
    }
    if form == "notebook" {
        return (
            None,
            super::run::notebook_pieces(source)
                .into_iter()
                .map(|s| (s, None))
                .collect(),
        );
    }
    if form == "markdown" {
        let headings = headings(source);
        return (
            headings.first().map(|(_, s)| s.clone()),
            headings
                .into_iter()
                .map(|(_, s)| {
                    let label = s.trim().to_owned();
                    let label = (!label.is_empty()).then_some(label);
                    (s, label)
                })
                .collect(),
        );
    }
    if matches!(form, "html" | "svg" | "jsx") {
        let doc = Document::from(source);
        let title = (form == "html")
            .then(|| doc.select("title").first().text().to_string())
            .filter(|s| !s.trim().is_empty());
        return (
            title,
            doc.select("[data-piece]")
                .iter()
                .filter_map(|s| {
                    let raw = s.attr("data-piece")?.to_string();
                    let label = extract_piece_label(form, &s);
                    Some((raw, label))
                })
                .collect(),
        );
    }
    (None, vec![])
}
fn project_piece(form: &str, bytes: &[u8], name: &str) -> Option<Vec<u8>> {
    if form == "notebook" {
        return super::run::notebook_piece(bytes, name);
    }
    let s = String::from_utf8_lossy(bytes);
    if super::code::structured(form) {
        return super::code::project(form, &s, name);
    }
    if form == "markdown" {
        let sections = headings(&s);
        let projection = sections
            .iter()
            .enumerate()
            .filter(|(_, (_, title))| files::slug(title) == name)
            .map(|(i, (at, _))| &s[*at..sections.get(i + 1).map_or(s.len(), |h| h.0)])
            .collect::<String>()
            .into_bytes();
        return (!projection.is_empty()).then_some(projection);
    }
    if matches!(form, "html" | "svg" | "jsx") {
        let doc = Document::from(s.as_ref());
        // A selected node can itself contain another declared option.
        for el in &doc.select("[data-piece]") {
            if el
                .attr("data-piece")
                .is_some_and(|s| files::slug(&s) != name)
            {
                el.remove_attr("data-piece");
                el.set_attr("data-align52-omitted", "");
            }
        }
        let mut out = String::new();
        for el in &doc.select("[data-piece]") {
            el.select("[data-align52-omitted]").remove();
            out.push_str(&el.html());
        }
        if !out.is_empty() {
            if form == "svg" {
                let svg = doc.select("svg").first();
                svg.set_html(out.as_str());
                out = svg.html().to_string();
            }
            return Some(out.into_bytes());
        }
    }
    // A command-declared piece has a name but no source range to extract.
    None
}

pub(super) fn piece_size(root: &Path, page: &BoardPage, piece: &PagePiece) -> u64 {
    let source = piece.source.as_ref();
    let form = source.map_or(page.form.as_str(), |s| s.form.as_str());
    let file = source.map(|s| &s.file).or_else(|| page.files.first());
    let Some(file) = file else {
        return 0;
    };
    if file.digest.len() != 64 || !file.digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return 0;
    }
    let Ok(path) = files::path(root, &format!("{DIR}/pages/files/{}", file.digest)) else {
        return 0;
    };
    let Ok(bytes) = fs::read(path) else {
        return 0;
    };
    let selector = source.map_or(Some(piece.name.as_str()), |s| s.selector.as_deref());
    let diagram = matches!(form, "dot" | "mermaid") && source.is_some();
    if let Some(name) = selector.filter(|_| !diagram) {
        project_piece(form, &bytes, name).map_or(piece.name.len() as u64, |p| p.len() as u64)
    } else {
        bytes.len() as u64
    }
}

pub(crate) fn fetch(root: &Path, args: FetchPage) -> Result<PageContent, Error> {
    let mut index = snapshot::load(root)?.pages.clone();
    let (mut part, mut body) = resolve_body(root, &mut index, &args, false)?;
    let from = u64::from(args.offset);
    use std::io::{Read, Seek, SeekFrom};
    body.reader
        .seek(SeekFrom::Start(from))
        .map_err(files::read_err)?;
    body.reader
        .take(48 * 1024)
        .read_to_end(&mut part.bytes)
        .map_err(files::read_err)?;
    let end = from + part.bytes.len() as u64;
    if end < body.length {
        part.next = Some(checked_length(end)?);
    }
    Ok(part)
}

fn checked_length(n: u64) -> Result<Offset, Error> {
    Offset::new(n).ok_or_else(|| files::read_err("File size exceeds the protocol range."))
}

trait Reader: io::Read + io::Seek + Send {}
impl<T: io::Read + io::Seek + Send> Reader for T {}

struct Body {
    reader: Box<dyn Reader>,
    length: u64,
    digest: Option<String>,
}

// Both forms of the call resolve exactly the same manifest, saved pieces,
// source selectors and React picture exception.
fn resolve_body(
    root: &Path,
    index: &mut Index,
    args: &FetchPage,
    verify: bool,
) -> Result<(PageContent, Body), Error> {
    if let Some((part, bytes)) = publish::content(root, args)? {
        return Ok((
            part,
            Body {
                length: bytes.len() as u64,
                reader: Box::new(io::Cursor::new(bytes)),
                digest: None,
            },
        ));
    }
    let (parent, piece) = resolve_saved(root, index, &args.name)?;
    let page = &index[&parent];
    if args.version.as_ref().is_some_and(|v| v != &page.version) {
        return Err(conflict());
    }
    let selected = piece
        .as_ref()
        .or(page.selected.as_ref())
        .and_then(|name| page.pieces.iter().find(|p| &p.name == name));
    let selected = selected
        .filter(|p| !super::run::requests_react_picture(page, Some(p), args.file.as_deref()));
    let source = selected.and_then(|p| p.source.as_ref());
    let mut form = source.map_or(page.form.as_str(), |s| &s.form);
    let selector = selected.and_then(|p| {
        p.source
            .as_ref()
            .map_or(Some(p.name.as_str()), |s| s.selector.as_deref())
    });
    let file = if let Some(source) = source {
        Some(&source.file)
    } else {
        match &args.file {
            Some(n) => page.files.iter().find(|f| &f.name == n),
            None => page.files.first(),
        }
    }
    .ok_or_else(|| invalid("Choose a file listed on this page."))?;
    if file.digest.len() != 64 || !file.digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(files::read_err("invalid page digest"));
    }
    let path = files::path(root, &format!("{DIR}/pages/files/{}", file.digest))?;
    use std::io::Read;
    let mut opened = fs::File::open(path).map_err(files::read_err)?;
    let source_requested =
        super::code::structured(form) && args.file.as_deref() == Some(&file.name);
    let diagram = matches!(form, "dot" | "mermaid") && source.is_some();
    let body = if let Some(name) = selector.filter(|_| !source_requested && !diagram) {
        let mut original = vec![];
        opened.read_to_end(&mut original).map_err(files::read_err)?;
        if verify && agreement::digest(&original) != file.digest {
            return Err(conflict());
        }
        let projection = project_piece(form, &original, name).unwrap_or_else(|| {
            form = "text";
            name.as_bytes().to_vec()
        });
        Body {
            length: projection.len() as u64,
            reader: Box::new(io::Cursor::new(projection)),
            digest: None,
        }
    } else {
        let stat = opened.metadata().map_err(files::read_err)?;
        if !stat.is_file() {
            return Err(invalid("Choose a regular page file."));
        }
        Body {
            length: stat.len(),
            reader: Box::new(opened),
            digest: Some(file.digest.clone()),
        }
    };
    Ok((
        PageContent {
            name: address(&parent, piece.as_deref()),
            title: page.title.clone(),
            pieces: if piece.is_some() {
                vec![]
            } else {
                page.pieces
                    .iter()
                    .filter(|p| p.state != PageState::IdeaBin || page.state == PageState::IdeaBin)
                    .map(|p| p.name.clone())
                    .collect()
            },
            state: piece
                .and_then(|n| page.pieces.iter().find(|p| p.name == n))
                .map_or(page.state, |p| p.state),
            form: form.to_owned(),
            file: file.name.clone(),
            version: page.version.clone(),
            bytes: vec![],
            next: None,
        },
        body,
    ))
}

use crate::{calls::Cx, conn::Link, stream};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

struct Bundle {
    files: VecDeque<Body>,
    hash: Sha256,
    frame: Vec<u8>,
}

impl Bundle {
    fn prepare(
        root: &Path,
        index: &mut Index,
        mut args: FetchPage,
        companions: Vec<String>,
    ) -> Result<(PageContent, Self), Error> {
        let (part, primary) = resolve_body(root, index, &args, true)?;
        let mut files = VecDeque::from([primary]);
        if !companions.is_empty() {
            let page = index.get(&part.name).ok_or_else(conflict)?;
            if args.file.is_some()
                || page.selected.is_some()
                || !matches!(part.form.as_str(), "html" | "svg")
                || args.version.as_ref() != Some(&part.version)
                || !page.files.iter().skip(1).map(|f| &f.name).eq(&companions)
            {
                return Err(conflict());
            }
            for file in companions {
                args.file = Some(file);
                let (_, body) = resolve_body(root, index, &args, true)?;
                files.push_back(body);
            }
        }
        Ok((
            part,
            Self {
                files,
                hash: Sha256::new(),
                frame: Vec::new(),
            },
        ))
    }

    // One descriptor and one hash per file. A torn read (even a same-length
    // rewrite) never earns a Done close. No folder lock held across credit.
    fn read(&mut self, limit: usize, alive: &std::sync::Weak<()>) -> Result<(), Error> {
        self.frame.clear();
        // Reserve once for this credit window, including short final bundles.
        if self.frame.capacity() < limit {
            let bytes = self
                .files
                .iter()
                .fold(0u64, |n, f| n.saturating_add(f.length));
            self.frame.reserve(bytes.min(limit as u64) as usize);
        }
        while let Some(file) = self.files.front_mut() {
            let at = self.frame.len();
            if alive.strong_count() == 0 {
                return Err(conflict());
            }
            let n = file.length.min((limit - at).min(PAGE_FRAME) as u64) as usize;
            if n == 0 && file.length != 0 {
                break;
            }
            self.frame.resize(at + n, 0);
            file.reader
                .read_exact(&mut self.frame[at..])
                .map_err(files::read_err)?;
            if file.digest.is_some() {
                self.hash.update(&self.frame[at..]);
            }
            file.length -= n as u64;
            if file.length == 0 {
                if let Some(expected) = &file.digest
                    && agreement::hex(&self.hash.finalize_reset()) != *expected
                {
                    return Err(conflict());
                }
                self.files.pop_front();
            }
        }
        Ok(())
    }
}

const PAGE_FRAME: usize = (64 << 10) - 9;

struct Delivery {
    link: std::rc::Weak<Link>,
    ahead: usize,
    at: usize,
    alive: std::sync::Arc<()>,
    handle: stream::Handle,
    ready: Rc<RefCell<Option<Result<Bundle, Error>>>>,
}

// Stream::drop closes its handle first. Release a turn even when the file
// was empty, the read failed, or the client cancelled during disk I/O.
impl Drop for Delivery {
    fn drop(&mut self) {
        if let Some(link) = self.link.upgrade() {
            link.resume_page();
        }
    }
}

impl stream::Endpoint for Delivery {
    fn next(&mut self, room: &mut stream::Room<'_>) -> stream::Next {
        let Some(result) = self.ready.take() else {
            return stream::Next::Wait;
        };
        let Ok(mut bundle) = result else {
            return stream::Next::End(CloseWhy::Gone);
        };
        if bundle.files.is_empty() && self.at == bundle.frame.len() {
            return stream::Next::End(CloseWhy::Done);
        }
        if room.left() == 0 {
            self.ready.replace(Some(Ok(bundle)));
            return stream::Next::More;
        }
        if self.at < bundle.frame.len() {
            let n = (bundle.frame.len() - self.at)
                .min(room.left())
                .min(PAGE_FRAME);
            let Some(link) = self.link.upgrade() else {
                return stream::Next::End(CloseWhy::Gone);
            };
            if !link.page_turn(&self.handle, n) {
                self.ready.replace(Some(Ok(bundle)));
                return stream::Next::Wait;
            }
            self.at += room.put(&bundle.frame[self.at..self.at + n]);
            if self.at == bundle.frame.len() && bundle.files.is_empty() {
                return stream::Next::End(CloseWhy::Done);
            }
            self.ready.replace(Some(Ok(bundle)));
            return stream::Next::More;
        }
        // Amortize worker handoffs over at most the initial window, checking
        // cancellation between reads. The stream still spends exact byte credit
        // per frame and never starts another batch with zero credit.
        let limit = if room.left() < PAGE_FRAME {
            room.left()
        } else {
            self.ahead
        };
        let Some(link) = self.link.upgrade() else {
            return stream::Next::End(CloseWhy::Gone);
        };
        link.wait_for_page_turn(&self.handle);
        self.at = 0;
        let alive = std::sync::Arc::downgrade(&self.alive);
        let handle = self.handle.clone();
        let ready = self.ready.clone();
        crate::serve::slow::spawn("pages.content", async move {
            if !handle.is_open() {
                return;
            }
            let result =
                tokio::task::spawn_blocking(move || bundle.read(limit, &alive).map(|()| bundle))
                    .await
                    .map_err(files::read_err)
                    .and_then(|v| v);
            ready.replace(Some(result));
            handle.wake();
        });
        stream::Next::Wait
    }
}

impl Link {
    pub(crate) fn page_transfer(cx: &mut Cx, mut value: serde_json::Value) -> Result<(), Error> {
        let transfer: PageTransfer = serde_json::from_value(value["transfer"].take())
            .map_err(|_| invalid("Invalid page transfer."))?;
        let owner = value
            .get_mut("owner")
            .map(|v| serde_json::from_value::<align52_proto::board::ProjectBind>(v.take()))
            .transpose()
            .map_err(|_| board::denied())?;
        let args = call::PagesContent::args(value)?;
        if args.offset != Offset::ZERO
            || transfer.credit == 0
            || transfer.credit > MAX_CREDIT
            || transfer.companions.len() > 256
        {
            return Err(invalid("Invalid page transfer bounds."));
        }
        let project = super::super::project(cx, args.project_id)?;
        if cx.core.boards.blocked(project.id)
            || owner.as_ref().is_some_and(|expected| {
                cx.core
                    .boards
                    .saved
                    .get(&project.id)
                    .is_none_or(|saved| &saved.bind != expected)
            })
        {
            return Err(board::denied());
        }
        let folder = project.folder;
        let mut reads = cx.link.page_reads.borrow_mut();
        let batch = reads.entry(folder.clone()).or_default();
        batch.push((cx.id, args, transfer));
        if batch.len() != 1 {
            return Ok(());
        }

        // Calls from the same socket turn share a single observation, never
        // an unvalidated generation across turns. Failures belong to each call.
        let weak = Rc::downgrade(cx.link);
        crate::serve::slow::spawn("pages.transfer", async move {
            let Some(link) = weak.upgrade().filter(|l| !l.is_closing()) else {
                return;
            };
            let batch = link.page_reads.borrow_mut().remove(&folder).unwrap();
            let requests: Vec<_> = batch.iter().map(|(id, _, t)| (*id, t.credit)).collect();
            let prepared = tokio::task::spawn_blocking(move || {
                locked(Path::new(&folder), |plan| {
                    let root = &plan.root;
                    anchors::observe(&plan, root, None, |_| false)?;
                    let mut index = snapshot::load(root)?.pages.clone();
                    Ok(batch
                        .into_iter()
                        .map(|(_, args, t)| Bundle::prepare(root, &mut index, args, t.companions))
                        .collect::<Vec<_>>())
                })
            })
            .await
            .map_err(files::read_err)
            .and_then(|v| v);
            if link.is_closing() {
                return;
            }
            match prepared {
                Ok(results) => {
                    for ((id, credit), result) in requests.into_iter().zip(results) {
                        link.deliver_page(id, credit, result);
                    }
                }
                Err(e) => {
                    for (id, _) in requests {
                        link.send(&call::PagesContent::reply(id, Err(e.clone())));
                    }
                }
            }
        });
        Ok(())
    }

    fn deliver_page(
        self: &Rc<Self>,
        id: CallId,
        credit: u32,
        result: Result<(PageContent, Bundle), Error>,
    ) {
        let result = result.and_then(|(part, bundle)| {
            let lengths = bundle
                .files
                .iter()
                .map(|b| checked_length(b.length))
                .collect::<Result<Vec<_>, _>>()?;
            let opened = stream::open(self, credit, 0, |handle| {
                Box::new(Delivery {
                    link: Rc::downgrade(self),
                    at: 0,
                    ahead: (credit as usize).min(4 * PAGE_FRAME),
                    alive: Default::default(),
                    handle,
                    ready: Rc::new(RefCell::new(Some(Ok(bundle)))),
                })
            })?;
            let mut reply = call::PagesContent::reply(id, Ok(part));
            if let Control::Reply(Reply {
                outcome: Outcome::Ok(v),
                ..
            }) = &mut reply
            {
                v["transfer"] = serde_json::json!(PageDelivery {
                    s: opened.s,
                    lengths
                });
            }
            Ok(reply)
        });
        self.send(&result.unwrap_or_else(|e| call::PagesContent::reply(id, Err(e))));
    }
}

/// Only executable content needs the live renderer. Parse markup so examples,
/// comments and JSON data blocks do not turn a still into a runnable page.
// HTML's event-handler attributes (including SVG animation and pointer events).
// An arbitrary custom attribute beginning with "on" does not make a still executable.
fn event_handler(attr: &str) -> bool {
    const EVENTS: &str = "abort afterprint animationcancel animationend animationiteration animationstart auxclick beforeinput beforematch beforeprint beforetoggle beforeunload begin blur cancel canplay canplaythrough change click close command contextlost contextmenu contextrestored copy cuechange cut dblclick drag dragend dragenter dragleave dragover dragstart drop durationchange emptied end ended error focus focusin focusout formdata fullscreenchange fullscreenerror gotpointercapture hashchange input invalid keydown keypress keyup load loadeddata loadedmetadata loadstart lostpointercapture message messageerror mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup offline online pagehide pageshow paste pause play playing pointercancel pointerdown pointerenter pointerleave pointermove pointerout pointerover pointerrawupdate pointerup popstate progress ratechange repeat reset resize scroll scrollend securitypolicyviolation seeked seeking select selectionchange selectstart slotchange stalled storage submit suspend timeupdate toggle touchcancel touchend touchmove touchstart transitioncancel transitionend transitionrun transitionstart unload volumechange waiting webkitanimationend webkitanimationiteration webkitanimationstart webkittransitionend wheel";
    attr.strip_prefix("on")
        .is_some_and(|event| EVENTS.split_ascii_whitespace().any(|name| name == event))
}

// URL parsing ignores leading C0 controls and spaces, and ASCII tabs and
// newlines within the scheme. Match the decoded attribute value.
fn javascript_url(value: &str) -> bool {
    value
        .trim_start_matches(|c| c <= ' ')
        .bytes()
        .filter(|b| !matches!(b, b'\t' | b'\r' | b'\n'))
        .map(|b| b.to_ascii_lowercase())
        .take(11)
        .eq(b"javascript:".iter().copied())
}

pub(super) fn runnable(form: &str, file: &str, source: &str) -> bool {
    match form {
        "jsx" | "notebook" => true,
        "file" | "cell" => file.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "py" | "js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "sh" | "bash" | "sql"
            )
        }),
        "html" | "svg" => {
            let doc = Document::from(source);
            doc.select("script").iter().any(|el| {
                let mime = el.attr_or("type", "").trim().to_ascii_lowercase();
                let mime = mime.split(';').next().unwrap_or("").trim();
                matches!(
                    mime,
                    "" | "module"
                        | "text/javascript"
                        | "application/javascript"
                        | "application/ecmascript"
                        | "text/ecmascript"
                ) && (!el.text().trim().is_empty()
                    || ["src", "href", "xlink:href"]
                        .iter()
                        .any(|name| el.attr(name).is_some_and(|v| !v.trim().is_empty())))
            }) || doc.select("iframe[srcdoc], object, embed").exists()
                || doc.select("meta[http-equiv]").iter().any(|el| {
                    el.attr_or("http-equiv", "")
                        .trim()
                        .eq_ignore_ascii_case("refresh")
                })
                || doc
                    .select("svg animate, svg animateMotion, svg animateTransform, svg set")
                    .exists()
                || doc.select("*").iter().any(|el| {
                    el.attrs().iter().any(|attr| {
                        let name = attr.name.local.as_ref();
                        (event_handler(name) && !attr.value.trim().is_empty())
                            || (matches!(
                                name,
                                "href" | "src" | "action" | "formaction" | "xlink:href"
                            ) && javascript_url(&attr.value))
                    })
                })
        }
        _ => false,
    }
}

#[cfg(test)]
mod runnable_tests {
    use super::*;
    #[test]
    fn distinguishes_markup_from_executable_pages() {
        for still in [
            "<p>Static</p>",
            "<!-- <script>play()</script> -->",
            "<script type='application/json'>{}</script>",
            "<script></script>",
            "<p title='javascript:example'>Example</p>",
            "<!-- <embed> --><meta http-equiv=content-language content=en>",
            "<p once='yes'>A still</p><set>Static set</set>",
        ] {
            assert!(!runnable("html", "page.html", still));
        }
        for live in [
            "<script type=module src='app.js'></script>",
            "<iframe srcdoc='hello'></iframe>",
            "<a href='  JAVAS&#9;CRIPT:void(0)'>Link</a>",
            "<meta HTTP-EQUIV='REFRESH' content='0;url=next.html'>",
            "<object data='drawing.svg'></object>",
            "<embed src='drawing.svg'>",
            "<button onclick='play()'>Play</button>",
            "<svg><animate attributeName='x' to='10'/></svg>",
        ] {
            assert!(runnable("html", "page.html", live));
        }
        assert!(runnable(
            "svg",
            "page.svg",
            "<svg><script>play()</script></svg>"
        ));
    }
}
