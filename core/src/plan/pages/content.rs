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

pub(super) fn details(form: &str, source: &str) -> (Option<String>, Vec<String>) {
    if matches!(form, "dot" | "mermaid") {
        return (None, super::text::selectors(form, source));
    }
    if super::code::structured(form) {
        return (None, super::code::selectors(form, source));
    }
    if form == "notebook" {
        return (None, super::run::notebook_pieces(source));
    }
    if form == "markdown" {
        let headings = headings(source);
        return (
            headings.first().map(|(_, s)| s.clone()),
            headings.into_iter().map(|(_, s)| s).collect(),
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
                .filter_map(|s| s.attr("data-piece").map(|v| v.to_string()))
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
    let mut index = decode(files::document(root, INDEX)?.as_deref())?;
    let (parent, piece) = resolve_saved(root, &mut index, &args.name)?;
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
    use std::io::{Read, Seek, SeekFrom};
    let mut opened = fs::File::open(path).map_err(files::read_err)?;
    let from = u64::from(args.offset);
    let source_requested =
        super::code::structured(form) && args.file.as_deref() == Some(&file.name);
    let diagram = matches!(form, "dot" | "mermaid") && source.is_some();
    let (bytes, length) = if let Some(name) = selector.filter(|_| !source_requested && !diagram) {
        let mut original = vec![];
        opened.read_to_end(&mut original).map_err(files::read_err)?;
        let projection = project_piece(form, &original, name).unwrap_or_else(|| {
            form = "text";
            name.as_bytes().to_vec()
        });
        let at = (from as usize).min(projection.len());
        (
            projection[at..(at + 48 * 1024).min(projection.len())].to_vec(),
            projection.len() as u64,
        )
    } else {
        let length = opened.metadata().map_err(files::read_err)?.len();
        opened
            .seek(SeekFrom::Start(from))
            .map_err(files::read_err)?;
        let mut bytes = vec![];
        opened
            .take(48 * 1024)
            .read_to_end(&mut bytes)
            .map_err(files::read_err)?;
        (bytes, length)
    };
    let end = from + bytes.len() as u64;
    Ok(PageContent {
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
        bytes,
        next: if end < length {
            Some(
                Offset::new(end)
                    .ok_or_else(|| files::read_err("File size exceeds the protocol range."))?,
            )
        } else {
            None
        },
    })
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
