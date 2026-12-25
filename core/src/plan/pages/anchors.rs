//! The agreed description, the current files, and the files at prompt admission
//! are separate observations. A board reader never consumes a turn's reminder.
use super::*;
pub(crate) mod symbol;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Sample {
    file: Option<String>,
    symbol: Option<String>,
}

// Keep only fingerprints between observations. Never hold the cache lock
// during I/O or tokenization. A missing or coarse stamp is not a cache key.
use std::io::Read;
use std::sync::Mutex;

const LIMIT: u64 = 16 << 20;
type Key = (PathBuf, Option<String>);
static SAMPLES: Mutex<BTreeMap<Key, (files::Stamp, Sample)>> = Mutex::new(BTreeMap::new());

#[derive(Default)]
struct Sources {
    // Adjacent symbols can share one source even on a volume without stamps.
    last: Option<(PathBuf, Option<files::Stamp>, Vec<u8>, String)>,
}

fn read_source(path: &Path) -> Option<Vec<u8>> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    #[cfg(test)]
    READS.set(READS.get() + 1);
    fs::File::open(path)
        .ok()?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= LIMIT).then_some(bytes)
}

pub(crate) fn scoped(anchor: &PageAnchor) -> bool {
    anchor.target.is_some() || anchor.project_id.is_some() || anchor.checkout.is_some()
}
pub(crate) fn measure(
    root: &Path,
    path: &str,
    symbol: Option<&str>,
) -> Result<(Option<String>, Option<String>), Error> {
    let p = files::path(root, path)?;
    if let Ok(meta) = p.metadata()
        && (!meta.is_file() || meta.len() > LIMIT)
    {
        return Err(invalid(
            "The anchor needs a regular source file under 16 MiB.",
        ));
    }
    let a = PageAnchor {
        target: None,
        project_id: None,
        checkout: None,
        path: path.into(),
        symbol: symbol.map(String::from),
        fingerprint: None,
        seen: None,
    };
    let s = Sources::default().sample(root, &a);
    Ok((s.file, s.symbol))
}
#[cfg(test)]
thread_local! { static READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
impl Sources {
    fn sample(&mut self, root: &Path, anchor: &PageAnchor) -> Sample {
        if scoped(anchor) {
            return Sample::default();
        }
        self.measured(root, anchor)
    }
    fn measured(&mut self, root: &Path, anchor: &PageAnchor) -> Sample {
        let Ok(path) = files::path(root, &anchor.path) else {
            return Sample::default();
        };
        let stamp = files::stamp(&path).ok().flatten();
        let key = (path.clone(), anchor.symbol.clone());
        if let Some(stamp) = stamp
            && let Some((saved, sample)) = SAMPLES.lock().unwrap().get(&key)
            && stamp == *saved
        {
            return sample.clone();
        }
        if self
            .last
            .as_ref()
            .is_none_or(|(p, old, _, _)| p != &path || *old != stamp)
        {
            let Some(bytes) = read_source(&path) else {
                return Sample::default();
            };
            let hash = std::str::from_utf8(&bytes).map_or_else(
                |_| agreement::digest(&bytes),
                |s| symbol::fingerprint(s, &anchor.path),
            );
            self.last = Some((path.clone(), stamp, bytes, hash));
        }
        let (_, _, bytes, file) = self.last.as_ref().unwrap();
        let symbol = anchor.symbol.as_deref().and_then(|name| {
            let text = std::str::from_utf8(bytes).ok()?;
            let range = symbol::locate(text, &anchor.path, name).ok()??;
            Some(symbol::fingerprint(&text[range], &anchor.path))
        });
        let sample = Sample {
            file: Some(file.clone()),
            symbol,
        };
        if let Some(stamp) = stamp
            && path.as_os_str().len() + anchor.symbol.as_ref().map_or(0, String::len) <= 1024
            && files::stamp(&path).ok().flatten() == Some(stamp)
        {
            let mut recent = SAMPLES.lock().unwrap();
            if recent.len() >= 1024 {
                recent.pop_first();
            }
            recent.insert(key, (stamp, sample.clone()));
        }
        sample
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
    for name in inferred_names(checkout, paths, &page.title, &body) {
        let (path, symbol) = name
            .split_once(':')
            .map_or((name.as_str(), None), |(p, s)| (p, Some(s.to_owned())));
        page.anchors.push(PageAnchor {
            target: None,
            project_id: None,
            checkout: None,
            path: path.into(),
            symbol,
            fingerprint: None,
            seen: None,
        });
    }
    accept(checkout, page, false);
}

pub(in crate::plan) fn inferred_names(
    checkout: &Path,
    paths: Vec<String>,
    title: &str,
    body: &str,
) -> Vec<String> {
    let mut names = vec![];
    let words: BTreeSet<_> = [title, body]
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
            && let Some(bytes) = read_source(&file)
            && let Ok(source) = std::str::from_utf8(&bytes)
        {
            symbols.extend(
                symbol::mentioned(source, &path, &words)
                    .into_iter()
                    .map(Some),
            );
        }
        names.extend(
            symbols
                .into_iter()
                .map(|symbol| symbol.map_or_else(|| path.clone(), |s| format!("{path}:{s}"))),
        );
    }
    names
}

pub(super) fn accept(root: &Path, page: &mut BoardPage, acknowledged: bool) {
    let prev = page.anchor_watch.take().unwrap_or_default();
    page.anchor_watch = Some(watch(root, &mut page.anchors, &prev, acknowledged));
}

pub(super) fn watch(
    root: &Path,
    anchors: &mut [PageAnchor],
    prev: &[AnchorWatch],
    acknowledged: bool,
) -> Vec<AnchorWatch> {
    let mut sources = Sources::default();
    let mut watches = Vec::new();
    for (i, anchor) in anchors.iter_mut().enumerate() {
        if scoped(anchor) {
            watches.push(prev.get(i).cloned().unwrap_or(AnchorWatch {
                changed: None,
                file: None,
                located: false,
                acknowledgments: 0,
                notified: None,
            }));
            continue;
        }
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
    watches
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
            !scoped(a)
                && a.fingerprint.as_ref().is_some_and(|old| {
                    files::path(root, &a.path)
                        .ok()
                        .and_then(|path| read_source(&path))
                        .map(|bytes| agreement::digest(&bytes))
                        .as_ref()
                        != Some(old)
                })
        });
        accept(root, page, false);
    }
}

#[derive(Default)]
pub(crate) struct Turn {
    member: Option<align52_proto::board::Member>,
    pages: BTreeMap<String, (Option<String>, Vec<Sample>)>,
}

fn on_checkout(a: &PageAnchor, member: Option<&align52_proto::board::Member>) -> bool {
    !scoped(a)
        || member.is_some_and(|m| {
            a.target.as_deref() == Some(&m.target.to_string())
                && a.project_id == Some(m.project_id)
                && a.checkout.as_ref() == Some(&m.checkout)
        })
}
pub(crate) fn begin(
    root: &Path,
    checkout: &Path,
    member: Option<align52_proto::board::Member>,
) -> Result<Turn, Error> {
    let mut sources = Sources::default();
    let mut pages = BTreeMap::new();
    // Only the reminder needs a per-turn baseline. Continue observing flags
    // for every page even when this board exceeds the reminder budget.
    let mut budget = 512 * 1024usize;
    for (name, p) in &snapshot::load(root)?.pages {
        if p.state != PageState::IdeaBin && !p.anchors.is_empty() {
            let cost = name.len()
                + p.generation.as_ref().map_or(0, String::len)
                + 256
                + p.anchors.len() * 192;
            let Some(left) = budget.checked_sub(cost) else {
                continue;
            };
            budget = left;
            let samples = p
                .anchors
                .iter()
                .map(|a| {
                    if on_checkout(a, member.as_ref()) {
                        let source = if member.is_some() && !scoped(a) {
                            root
                        } else {
                            checkout
                        };
                        sources.measured(source, a)
                    } else {
                        Sample::default()
                    }
                })
                .collect();
            pages.insert(name.clone(), (p.generation.clone(), samples));
        }
    }
    Ok(Turn { pages, member })
}

/// Called under the project lock. Automatic changes never rewrite other pages
/// from a stale snapshot. Each affected page keeps its own inverse record.
pub(crate) fn observe(
    plan: &Plan,
    checkout: &Path,
    turn: Option<&Turn>,
    attributable: impl Fn(&str) -> bool,
) -> Result<Option<String>, Error> {
    let current = snapshot::load(&plan.root)?;
    if current.observe.is_empty() {
        return Ok(None);
    }
    let mut before = None;
    let mut index = current.pages.clone();
    let mut sources = Sources::default();
    let mut names = Vec::new();
    for name in &current.observe {
        let original = &index[name];
        let mut candidate = original.clone();
        let page = &mut candidate;
        let followed = follow::refresh(&plan.root, page)?;
        if page.state != PageState::IdeaBin && !page.anchors.is_empty() {
            let bound = turn.is_some_and(|t| t.member.is_some());
            let legacy_checkout = if bound { &plan.root } else { checkout };
            migrate(page, legacy_checkout);
            let start = turn
                .and_then(|t| t.pages.get(name))
                .filter(|(generation, _)| generation == &page.generation);
            let watches = page.anchor_watch.as_mut().unwrap();
            let mut remind = false;
            for (i, (anchor, watch)) in page.anchors.iter().zip(watches).enumerate() {
                if !on_checkout(anchor, turn.and_then(|t| t.member.as_ref())) {
                    continue;
                }
                let source = if scoped(anchor) {
                    checkout
                } else {
                    legacy_checkout
                };
                let current = sources.measured(source, anchor);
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
                if source != checkout
                    || now == before
                    || !attributable(&anchor.path)
                    || watch.acknowledgments >= 3
                {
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
        if page != original {
            page.version = Uuid::now_v7().to_string();
            let action = if followed {
                "refreshed from file"
            } else {
                "observed described files"
            };
            index.insert(name.clone(), candidate);
            plan.write_page_action(
                before.or_else(|| current.raw.clone()),
                &index,
                record::line("align52", "Page", action, name, name),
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
            if scoped(a) {
                return Some(format!("The checkout for {} has not been checked.", a.path));
            }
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

#[cfg(test)]
mod checkout_tests {
    use super::*;

    #[test]
    fn one_turn_can_sample_the_same_path_in_the_owner_root_and_worker() {
        let home = tempfile::tempdir().unwrap();
        let owner = home.path().join("owner");
        let worker = home.path().join("worker");
        for (root, content) in [(&owner, "owner version"), (&worker, "worker version")] {
            fs::create_dir(root).unwrap();
            fs::write(root.join("design.txt"), content).unwrap();
        }
        let anchor = PageAnchor {
            target: None,
            project_id: None,
            checkout: None,
            path: "design.txt".into(),
            symbol: None,
            fingerprint: None,
            seen: None,
        };
        let mut sources = Sources::default();
        assert_ne!(
            sources.measured(&owner, &anchor),
            sources.measured(&worker, &anchor)
        );
    }

    #[cfg(unix)]
    #[test]
    fn loop_repair_reuses_a_stable_sample_but_sees_replacements() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("a.rs");
        fs::write(&file, "fn run() { one() }").unwrap();
        let sample = || measure(home.path(), "a.rs", Some("run")).unwrap();
        READS.set(0);
        let reusable = files::stamp(&file).unwrap().is_some();
        let first = sample();
        assert!(first.1.is_some());
        assert_eq!(first, sample());
        let reads = READS.get();
        let replacement = home.path().join("new");
        fs::write(&replacement, "fn run() { two() }").unwrap();
        fs::rename(replacement, &file).unwrap();
        assert_ne!(first, sample());
        assert_eq!(reads, if reusable { 1 } else { 2 });
    }
    #[test]
    fn loop_repair_never_reads_an_oversize_local_anchor() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("large");
        fs::File::create(&file)
            .unwrap()
            .set_len((16 << 20) + 1)
            .unwrap();
        let a = PageAnchor {
            target: None,
            project_id: None,
            checkout: None,
            path: "large".into(),
            symbol: None,
            fingerprint: None,
            seen: None,
        };
        READS.set(0);
        let _ = Sources::default().sample(home.path(), &a);
        assert_eq!(READS.get(), 0);
    }
}
