//! The agreed description, the current files, and the files at prompt admission
//! are separate observations. A board reader never consumes a turn's reminder.
use super::*;
pub(crate) mod symbol;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Sample {
    file: Option<String>,
    symbol: Option<String>,
}

#[derive(Default)]
struct Sources {
    files: BTreeMap<String, Option<(Vec<u8>, String)>>,
}
impl Sources {
    fn sample(&mut self, root: &Path, anchor: &PageAnchor) -> Sample {
        let data = self.files.entry(anchor.path.clone()).or_insert_with(|| {
            let path = files::path(root, &anchor.path).ok()?;
            if !path.is_file() {
                return None;
            }
            let bytes = fs::read(path).ok()?;
            let hash = std::str::from_utf8(&bytes).map_or_else(
                |_| agreement::digest(&bytes),
                |s| symbol::fingerprint(s, &anchor.path),
            );
            Some((bytes, hash))
        });
        let Some((bytes, file)) = data else {
            return Sample::default();
        };
        let symbol = anchor.symbol.as_deref().and_then(|name| {
            let text = std::str::from_utf8(bytes).ok()?;
            let range = symbol::locate(text, &anchor.path, name).ok()??;
            Some(symbol::fingerprint(&text[range], &anchor.path))
        });
        Sample {
            file: Some(file.clone()),
            symbol,
        }
    }
}

/// A file receipt is sufficient to watch the file. Add a finer anchor only
/// for an identifier present in the page and uniquely declared in that source.
pub(super) fn derive(root: &Path, checkout: &Path, page: &mut BoardPage, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let body = page
        .files
        .first()
        .and_then(|f| files::path(root, &format!("{DIR}/pages/files/{}", f.digest)).ok())
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default();
    let words: BTreeSet<_> = [&page.title, &body]
        .into_iter()
        .flat_map(|text| text.split(|c: char| !c.is_alphanumeric() && c != '_'))
        .filter(|s| !s.is_empty())
        .collect();
    for path in paths {
        let mut symbols = vec![None];
        if matches!(
            path.rsplit('.').next(),
            Some("rs" | "ts" | "js" | "tsx" | "jsx" | "mjs" | "cjs" | "py" | "pyi" | "go")
        ) && let Ok(file) = files::path(checkout, &path)
            && let Ok(source) = fs::read_to_string(file)
        {
            symbols.extend(
                symbol::mentioned(&source, &path, &words)
                    .into_iter()
                    .map(Some),
            );
        }
        page.anchors
            .extend(symbols.into_iter().map(|symbol| PageAnchor {
                path: path.clone(),
                symbol,
                fingerprint: None,
                seen: None,
            }));
    }
    accept(checkout, page, false);
}

pub(super) fn accept(root: &Path, page: &mut BoardPage, acknowledged: bool) {
    let mut sources = Sources::default();
    let prev = page.anchor_watch.take().unwrap_or_default();
    let mut watches = Vec::new();
    for (i, anchor) in page.anchors.iter_mut().enumerate() {
        let sample = sources.sample(root, anchor);
        let fingerprint = sample.symbol.clone().or_else(|| sample.file.clone());
        let count = if acknowledged {
            anchor.seen = Some(crate::effects::wall());
            let previous = prev.get(i);
            let changed = fingerprint != anchor.fingerprint
                || previous.is_some_and(|w| w.located != sample.symbol.is_some());
            previous
                .map_or(0, |w| w.acknowledgments)
                .saturating_add(u8::from(changed))
        } else {
            0
        };
        anchor.fingerprint = fingerprint;
        watches.push(AnchorWatch {
            changed: None,
            file: sample.file,
            located: sample.symbol.is_some(),
            acknowledgments: count,
            notified: None,
        });
    }
    page.anchor_watch = Some(watches);
}

/// An old index acquires its first formatting-independent baseline on observation.
fn migrate(page: &mut BoardPage, root: &Path) {
    if page
        .anchor_watch
        .as_ref()
        .is_none_or(|w| w.len() != page.anchors.len())
    {
        // A wave-one still-true stored a raw whole-file hash. Preserve evidence
        // of a change between that acknowledgment and the first new observation.
        page.described_files_changed |= page.anchors.iter().any(|a| {
            a.fingerprint.as_ref().is_some_and(|old| {
                files::path(root, &a.path)
                    .ok()
                    .and_then(|path| file_digest(&path).ok())
                    .as_ref()
                    != Some(old)
            })
        });
        accept(root, page, false);
    }
}

pub(crate) struct Turn {
    pages: BTreeMap<String, (Option<String>, Vec<Sample>)>,
}

pub(crate) fn begin(root: &Path, checkout: &Path) -> Result<Turn, Error> {
    let mut sources = Sources::default();
    let mut pages = BTreeMap::new();
    for (name, p) in decode(files::document(root, INDEX)?.as_deref())? {
        if p.state != PageState::IdeaBin && !p.anchors.is_empty() {
            let samples = p
                .anchors
                .iter()
                .map(|a| sources.sample(checkout, a))
                .collect();
            pages.insert(name, (p.generation, samples));
        }
    }
    Ok(Turn { pages })
}

/// Called under the project lock. Automatic changes never rewrite other pages
/// from a stale snapshot. Each affected page keeps its own inverse record.
pub(crate) fn observe(
    plan: &Plan,
    checkout: &Path,
    turn: Option<&Turn>,
    attributable: impl Fn(&str) -> bool,
) -> Result<Option<String>, Error> {
    let mut before = files::document(&plan.root, INDEX)?;
    let mut index = decode(before.as_deref())?;
    let mut sources = Sources::default();
    let mut names = Vec::new();
    for name in index.keys().cloned().collect::<Vec<_>>() {
        let page = index.get_mut(&name).unwrap();
        let original = page.clone();
        let followed = follow::refresh(&plan.root, page)?;
        if page.state != PageState::IdeaBin && !page.anchors.is_empty() {
            migrate(page, checkout);
            let start = turn
                .and_then(|t| t.pages.get(&name))
                .filter(|(generation, _)| generation == &page.generation);
            let watches = page.anchor_watch.as_mut().unwrap();
            let mut remind = false;
            for (i, (anchor, watch)) in page.anchors.iter().zip(watches).enumerate() {
                let current = sources.sample(checkout, anchor);
                if current.file != watch.file {
                    watch.changed = Some(true);
                    page.described_files_changed = true;
                }
                let Some((_, was)) = start else { continue };
                let Some(previous) = was.get(i) else { continue };
                let (now, before) = if anchor.symbol.is_some() {
                    (&current.symbol, &previous.symbol)
                } else {
                    (&current.file, &previous.file)
                };
                if now == before || !attributable(&anchor.path) || watch.acknowledgments >= 3 {
                    continue;
                }
                // A missing declaration uses the whole file for flags only. Its disappearance,
                // or its appearance where the fallback stood, is a change to the named symbol.
                let changed = current.symbol.as_ref().or(current.file.as_ref())
                    != anchor.fingerprint.as_ref()
                    || current.symbol.is_some() != watch.located;
                let identity = now.clone().unwrap_or_else(|| "missing".into());
                if changed && watch.notified.as_ref() != Some(&identity) {
                    watch.notified = Some(identity);
                    remind = true;
                }
            }
            if remind {
                names.push(name.clone());
            }
        }
        if *page != original {
            page.version = Uuid::now_v7().to_string();
            let action = if followed {
                "refreshed from file"
            } else {
                "observed described files"
            };
            plan.write_page_action(
                before,
                &index,
                record::line("align52", "Page", action, &name, &name),
            )?;
            before = encode(&index)?;
        }
    }
    Ok((!names.is_empty()).then(|| format!("You changed what these pages describe: {}. Renew them with align52 show, or say align52 still-true <name>.", names.join(", "))))
}

pub(crate) fn notes(
    root: &Path,
    checkout: &Path,
    name: &str,
    version: &str,
) -> Result<Vec<String>, Error> {
    let mut index = decode(files::document(root, INDEX)?.as_deref())?;
    let (parent, _) = resolve_saved(root, &mut index, name)?;
    let page = &index[&parent];
    if page.version != version {
        return Err(conflict());
    }
    let mut sources = Sources::default();
    Ok(page
        .anchors
        .iter()
        .filter_map(|a| {
            let name = a.symbol.as_ref()?;
            sources.sample(checkout, a).symbol.is_none().then(|| {
                format!(
                    "Could not locate {}:{name}. Tracking the whole file.",
                    a.path
                )
            })
        })
        .collect())
}
