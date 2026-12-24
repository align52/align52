//! Publishing has two sides. A private receipt identifies exactly the copy the
//! person may replace. A self-contained HTML file is all another checkout needs.
//! Neither changes the personal page index, history, or any of its assets.
use super::*;
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek};

pub(crate) const DEFAULT: &str = "docs/align52/";
const SETTINGS: &str = ".align52/project/publishing.json";
const HEADER: &str = "<!doctype html>\n<!--align52 ";
const PREFIX: &str = "published:";

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    folder: Option<String>,
    copies: BTreeMap<String, Receipt>,
}
#[derive(Serialize, Deserialize)]
struct Receipt {
    path: String,
    digest: String,
}
#[derive(Serialize, Deserialize)]
struct Credit {
    publisher: String,
    version: String,
    title: String,
    time: Time,
}

fn folder(root: &Path, value: &str) -> Result<String, Error> {
    let relative = value.strip_suffix('/').unwrap_or(value);
    let path = files::path(root, relative)?;
    if relative.split('/').any(|p| {
        p.trim() != p
            || p.ends_with('.')
            || p.chars().any(char::is_control)
            || p.eq_ignore_ascii_case(".git")
            || p.eq_ignore_ascii_case(".align52")
    }) || path
        .ancestors()
        .take_while(|p| *p != root)
        .any(|p| p.is_file() || p.join(".git").exists())
    {
        return Err(invalid("Choose a folder inside this repository."));
    }
    Ok(format!("{relative}/"))
}

fn publisher(root: &Path) -> Option<String> {
    if !root.join(".git").exists() {
        return None;
    }
    let raw = git(root, &["config", "--get", "user.name"])?;
    let name = std::str::from_utf8(&raw).ok()?.split('<').next()?.trim();
    (!name.is_empty() && !name.contains('@') && !name.chars().any(char::is_control))
        .then(|| name.to_owned())
}

fn settings(root: &Path) -> Result<(Settings, files::Replacement), Error> {
    let path = files::path(root, SETTINGS)?;
    let before = files::optional(&path)?;
    let settings = before
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(files::read_err)?
        .unwrap_or_default();
    Ok((
        settings,
        files::Replacement {
            path,
            before,
            after: None,
        },
    ))
}

fn destination(root: &Path, path: &str) -> Result<PathBuf, Error> {
    let (parent, name) = path.rsplit_once('/').ok_or_else(conflict)?;
    folder(root, parent)?;
    let stem = name.strip_suffix(".html").ok_or_else(conflict)?;
    if files::slug(stem) != stem {
        return Err(conflict());
    }
    files::path(root, path)
}

fn credit(html: &str) -> Option<Credit> {
    let line = html.strip_prefix(HEADER)?.split_once(" -->")?.0;
    let credit: Credit = serde_json::from_str(line).ok()?;
    if credit.version.is_empty()
        || credit.publisher.is_empty()
        || credit.publisher.contains('@')
        || credit.title.is_empty()
        || [&credit.publisher, &credit.title, &credit.version]
            .iter()
            .any(|s| s.chars().any(char::is_control))
    {
        return None;
    }
    Some(credit)
}

// Only label the published bytes as published. An author's newer draft can
// disagree with the copy a teammate sees in the repository.
pub(crate) fn label(copy: &Publication, version: &str) -> String {
    let by = format!("published by {} in {}", copy.publisher, copy.path);
    if copy.foreign || version == copy.version || version == copy.digest {
        by
    } else {
        format!("changed since {by}")
    }
}

fn change(root: &Path, action: PublicationAction, markup: Option<String>) -> Result<String, Error> {
    use PublicationAction::*;
    let (mut prefs, mut save) = settings(root)?;
    let current = prefs.folder.as_deref().unwrap_or(DEFAULT).to_owned();
    let mut edits = Vec::new();
    let result = match action {
        Folder { set: None } => return Ok(current),
        Folder { set: Some(value) } => {
            let value = folder(root, &value)?;
            prefs.folder = Some(value.clone());
            value
        }
        Publish {
            ref name,
            ref version,
            ..
        }
        | Withdraw {
            ref name,
            ref version,
            ..
        } => {
            let snap = snapshot::load(root)?;
            let page = snap
                .pages
                .get(name)
                .filter(|p| &p.version == version && p.state != PageState::IdeaBin)
                .ok_or_else(conflict)?;
            let old = prefs.copies.remove(name);
            let mut existing = None;
            if let Some(copy) = &old {
                let path = destination(root, &copy.path)?;
                if let Some(before) = files::optional(&path)? {
                    if agreement::digest(before.as_bytes()) != copy.digest
                        || credit(&before).is_none()
                    {
                        return Err(invalid("The repository copy was edited outside Align52."));
                    }
                    existing = Some(files::Replacement {
                        path,
                        before: Some(before),
                        after: None,
                    });
                }
            }
            let previous = existing.as_ref().and(old.as_ref()).map(|r| &r.digest);
            match &action {
                Publish {
                    folder: expected,
                    previous: seen,
                    ..
                } => {
                    if expected != &current || previous != seen.as_ref() {
                        return Err(conflict());
                    }
                    let publisher = publisher(root)
                        .ok_or_else(|| invalid("Set a Git user name for this repository."))?;
                    let path = format!("{}{}.html", folder(root, &current)?, page.name);
                    let dest = destination(root, &path)?;
                    let before = if existing.as_ref().is_some_and(|e| e.path == dest) {
                        existing.take().and_then(|e| e.before)
                    } else {
                        if dest.exists() {
                            return Err(invalid(format!("{path} already exists.")));
                        }
                        None
                    };
                    let by = Credit {
                        publisher,
                        version: version.clone(),
                        title: page.title.clone(),
                        time: crate::effects::wall(),
                    };
                    let line = serde_json::to_string(&by)
                        .map_err(files::write_err)?
                        .replace('<', r"\u003c")
                        .replace('>', r"\u003e")
                        .replace("--", r"\u002d\u002d");
                    let body = markup
                        .filter(|s| s.starts_with("<html"))
                        .ok_or_else(|| invalid("Missing page still."))?;
                    let html = format!("{HEADER}{line} -->\n{body}\n");
                    prefs.copies.insert(
                        name.clone(),
                        Receipt {
                            path: path.clone(),
                            digest: agreement::digest(html.as_bytes()),
                        },
                    );
                    edits.push(files::Replacement {
                        path: dest,
                        before,
                        after: Some(html),
                    });
                    edits.extend(existing);
                    path
                }
                Withdraw { previous: seen, .. } => {
                    if previous != Some(seen) {
                        return Err(conflict());
                    }
                    edits.extend(existing);
                    old.ok_or_else(conflict)?.path
                }
                Folder { .. } => unreachable!(),
            }
        }
    };
    crate::project_guide::protect_board(root)?;
    save.after = Some(serde_json::to_string_pretty(&prefs).map_err(files::write_err)?);
    edits.push(save);
    files::commit(&edits)?;
    Ok(result)
}

pub(crate) fn apply(cx: &mut crate::calls::Cx, args: PagePublication) -> Option<Control> {
    let id = args.project_id;
    let project = match super::super::project(cx, Some(id)) {
        Ok(p) if !cx.core.boards.blocked(id) => p,
        Ok(_) => return Some(call::PagePublication::reply(cx.id, Err(board::denied()))),
        Err(e) => return Some(call::PagePublication::reply(cx.id, Err(e))),
    };
    let upload = match &args.action {
        PublicationAction::Publish { upload, .. } => {
            cx.link.page_uploads.borrow_mut().remove(upload)
        }
        _ => None,
    };
    crate::calls::off_thread::<call::PagePublication, _>(
        cx,
        move || {
            let markup = upload
                .map(|mut f| {
                    let mut html = String::new();
                    f.rewind()?;
                    f.read_to_string(&mut html)?;
                    Ok::<_, io::Error>(html)
                })
                .transpose()
                .map_err(files::read_err)?;
            with_lock(Path::new(&project.folder), |root| {
                change(root, args.action, markup)
            })
        },
        move |core, result| {
            if result.is_ok() {
                core.plans.reread(id);
            }
            result
        },
    )
}

fn read(root: &Path, path: &str) -> Option<(Credit, String)> {
    let path = destination(root, path).ok()?;
    if !path.is_file() {
        return None;
    }
    // A publish folder can also hold unrelated (and very large) HTML files.
    let mut file = fs::File::open(path).ok()?;
    let mut header = [0; HEADER.len()];
    file.read_exact(&mut header).ok()?;
    if header != HEADER.as_bytes() {
        return None;
    }
    let mut html = HEADER.to_owned();
    file.read_to_string(&mut html).ok()?;
    Some((credit(&html)?, html))
}

// A reserved address cannot be the target of an edit (personal names are slugs).
pub(super) fn content(
    root: &Path,
    args: &FetchPage,
) -> Result<Option<(PageContent, Vec<u8>)>, Error> {
    let Some(name) = args.name.strip_prefix(PREFIX) else {
        return Ok(None);
    };
    let (prefs, _) = settings(root)?;
    let file = format!("{name}.html");
    if args.file.as_ref().is_some_and(|f| f != &file) || files::slug(name) != name {
        return Err(conflict());
    }
    let path = format!("{}{file}", prefs.folder.as_deref().unwrap_or(DEFAULT));
    let (by, html) = read(root, &path).ok_or_else(conflict)?;
    let version = agreement::digest(html.as_bytes());
    if args.version.as_ref().is_some_and(|v| v != &version) {
        return Err(conflict());
    }
    Ok(Some((
        PageContent {
            name: args.name.clone(),
            title: by.title,
            state: PageState::Truth,
            form: "html".into(),
            file,
            version,
            pieces: vec![],
            bytes: vec![],
            next: None,
        },
        html.into_bytes(),
    )))
}

// One status call per snapshot, including staged, ignored and untracked files.
// -z keeps spaces and non-ASCII folder names literal.
fn uncommitted<'a>(root: &Path, paths: impl Iterator<Item = &'a str>) -> Option<BTreeSet<String>> {
    let mut args = vec![
        "--literal-pathspecs",
        "status",
        "--porcelain",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--ignored",
        "--",
    ];
    let start = args.len();
    args.extend(paths);
    if args.len() == start {
        return Some(BTreeSet::new());
    }
    Some(
        git(root, &args)?
            .split(|b| *b == 0)
            .filter_map(|line| std::str::from_utf8(line.get(3..)?).ok().map(str::to_owned))
            .collect(),
    )
}

pub(super) fn include(root: &Path, index: &mut PageIndex) {
    let Ok((prefs, _)) = settings(root) else {
        return;
    };
    let current = prefs.folder.as_deref().unwrap_or(DEFAULT);
    let valid = folder(root, current).is_ok();
    let writable = valid && publisher(root).is_some();
    let mut paths = BTreeSet::new();
    let mut occupied = BTreeSet::new();
    if valid && let Ok(entries) = fs::read_dir(root.join(current)) {
        for entry in entries.flatten() {
            if let Ok(name) = entry.file_name().into_string()
                && name.ends_with(".html")
            {
                paths.insert(format!("{current}{name}"));
                occupied.insert(name);
            }
        }
    }
    let owners: BTreeMap<_, _> = prefs
        .copies
        .iter()
        .map(|(key, r)| (&r.path, (key, &r.digest)))
        .collect();
    paths.extend(owners.keys().copied().cloned());
    let dirty = uncommitted(
        root,
        owners
            .keys()
            .map(|p| p.as_str())
            .filter(|p| destination(root, p).is_ok()),
    );
    let mut changes = vec![];
    for path in paths {
        let Some((by, html)) = read(root, &path) else {
            continue;
        };
        let digest = agreement::digest(html.as_bytes());
        let own = owners
            .get(&path)
            .filter(|(_, hash)| **hash == digest)
            .and_then(|(name, _)| {
                index
                    .pages
                    .iter_mut()
                    .find(|p| key(p) == **name && p.state != PageState::IdeaBin)
            });
        let info = Publication {
            publisher: by.publisher,
            version: by.version,
            digest: digest.clone(),
            foreign: own.is_none(),
            committed: own.is_some() && dirty.as_ref().is_some_and(|files| !files.contains(&path)),
            path: path.clone(),
        };
        changes.push(info.clone());
        if let Some(page) = own {
            page.publication = Some(info);
        } else if let Some(file) = path.strip_prefix(current) {
            let name = file.trim_end_matches(".html");
            index.pages.push(BoardPage {
                publication: Some(info),
                publish_folder: None,
                area: None,
                name: format!("{PREFIX}{name}"),
                title: by.title,
                form: "html".into(),
                files: vec![PageFile {
                    name: file.into(),
                    digest: digest.clone(),
                }],
                version: digest,
                time: by.time,
                maker: PageMaker {
                    agent: "published".into(),
                    session: None,
                    target: None,
                },
                state: PageState::Truth,
                kept_on_board: Some(true),
                runnable: Some(false),
                run_reason: None,
                place: None,
                generation: None,
                followed_file: None,
                anchor_watch: None,
                selected: None,
                pieces: vec![],
                threads: vec![],
                anchors: vec![],
                described_files_changed: false,
                binned: None,
                chosen_note: None,
                rank: None,
                touched: None,
                answers: None,
            });
        }
    }
    if !changes.is_empty() {
        index.pages.sort_by_key(key);
    }
    if writable {
        for page in &mut index.pages {
            if page.state == PageState::IdeaBin || page.name.starts_with(PREFIX) {
                continue;
            }
            let receipt = prefs.copies.get(&key(page));
            let stale = receipt.is_some_and(|copy| {
                page.publication.is_none()
                    && !destination(root, &copy.path).is_ok_and(|path| !path.exists())
            });
            let file = format!("{}.html", page.name);
            let own = page
                .publication
                .as_ref()
                .is_some_and(|copy| copy.path == format!("{current}{file}"));
            if !stale && (own || !occupied.contains(&file)) {
                page.publish_folder = Some(current.to_owned());
            }
        }
    }
    if !changes.is_empty() || writable {
        let eligible: Vec<_> = index
            .pages
            .iter()
            .filter(|p| p.publish_folder.is_some())
            .map(key)
            .collect();
        index.version.push_str(&agreement::digest(
            &serde_json::to_vec(&(current, eligible, changes)).unwrap(),
        ));
    }
}

#[cfg(unix)]
pub(in crate::plan) fn watch(root: &Path, index: &PageIndex, paths: &mut BTreeSet<PathBuf>) {
    use crate::watch::file;
    file(paths, &root.join(SETTINGS));
    if let Ok((prefs, _)) = settings(root)
        && let Ok(dir) = folder(root, prefs.folder.as_deref().unwrap_or(DEFAULT))
        && let Some(parent) = root.join(dir).ancestors().find(|p| p.is_dir())
    {
        paths.insert(parent.to_owned());
    }
    for info in index.pages.iter().filter_map(|p| p.publication.as_ref()) {
        file(paths, &root.join(&info.path));
    }
    let dot = root.join(".git");
    let (dir, common) = if dot.is_dir() {
        (dot.clone(), dot)
    } else if dot.is_file() {
        // Linked worktrees have a private index and a shared repository config.
        let Some(value) = git(root, &["rev-parse", "--git-dir", "--git-common-dir"])
            .and_then(|b| String::from_utf8(b).ok())
        else {
            return;
        };
        let mut lines = value.lines();
        let (Some(dir), Some(common)) = (lines.next(), lines.next()) else {
            return;
        };
        (root.join(dir), root.join(common))
    } else {
        return;
    };
    file(paths, &common.join("config"));
    for name in ["config.worktree", "index", "HEAD", "logs/HEAD"] {
        file(paths, &dir.join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use PublicationAction::*;

    fn repo() -> tempfile::TempDir {
        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init", "-q"]).unwrap();
        git(temp.path(), &["config", "user.name", "Mira"]).unwrap();
        git(
            temp.path(),
            &["config", "user.email", "hidden@example.test"],
        )
        .unwrap();
        temp
    }
    fn show(root: &Path, text: &str) -> BoardPage {
        locked(root, |plan| {
            plan.edit_pages(
                PageEdit::Show(ShowPage {
                    files: vec!["usage-rows.html".into()],
                    area: Some("app".into()),
                    name: Some("usage-rows".into()),
                    title: Some("Usage rows".into()),
                    run_reason: None,
                    fresh_name: None,
                    source_path: None,
                    threads: vec![],
                    anchors: vec![],
                    pieces: vec![],
                    answer: None,
                    marks: None,
                    pick_one: None,
                }),
                vec![text.as_bytes().to_vec()],
                PageMaker {
                    agent: "you".into(),
                    session: None,
                    target: None,
                },
            )?;
            Ok(plan.current_pages()?.pages.remove(0))
        })
        .unwrap()
    }
    fn publish(root: &Path, page: &BoardPage) -> Result<String, Error> {
        change(
            root,
            Publish {
                name: key(page),
                version: page.version.clone(),
                folder: DEFAULT.into(),
                upload: "still".into(),
                previous: page.publication.as_ref().map(|p| p.digest.clone()),
            },
            Some("<html><body>Usage</body></html>".into()),
        )
    }
    fn withdraw(root: &Path, page: &BoardPage) -> Result<String, Error> {
        change(
            root,
            Withdraw {
                name: key(page),
                version: page.version.clone(),
                previous: page.publication.as_ref().unwrap().digest.clone(),
            },
            None,
        )
    }
    #[test]
    fn only_the_published_version_is_shared_and_withdraw_keeps_the_private_page() {
        let temp = repo();
        let root = temp.path();
        let first = show(root, "v1");
        let index_file = root.join(DIR).join(INDEX);
        let before = fs::read(&index_file).unwrap();
        let path = publish(root, &first).unwrap();
        assert_eq!(path, "docs/align52/usage-rows.html");
        assert_eq!(before, fs::read(&index_file).unwrap());
        let html = fs::read_to_string(root.join(&path)).unwrap();
        assert!(html.contains("Mira") && html.contains(&first.version) && !html.contains('@'));
        let current = index(root).unwrap().pages.remove(0);
        let copy = current.publication.as_ref().unwrap();
        assert!(!copy.foreign && !copy.committed && copy.version == first.version);
        git(root, &["add", "--", &path]).unwrap();
        assert!(
            !index(root).unwrap().pages[0]
                .publication
                .as_ref()
                .unwrap()
                .committed
        );
        git(
            root,
            &["-c", "commit.gpgsign=false", "commit", "-qm", "Published"],
        )
        .unwrap();
        assert!(
            index(root).unwrap().pages[0]
                .publication
                .as_ref()
                .unwrap()
                .committed
        );
        let next = show(root, "v2");
        assert_ne!(next.version, next.publication.as_ref().unwrap().version);
        assert!(summary(&index(root).unwrap()).contains("changed since published by Mira"));
        let saved = fetch(
            root,
            FetchPage {
                project_id: None,
                name: "published:usage-rows".into(),
                file: None,
                offset: Offset::ZERO,
                version: Some(copy.digest.clone()),
            },
        )
        .unwrap();
        assert_eq!(saved.bytes, html.as_bytes());
        assert_eq!(
            label(copy, &saved.version),
            "published by Mira in docs/align52/usage-rows.html"
        );
        assert!(publish(root, &first).is_err());
        publish(root, &next).unwrap();
        let page = index(root).unwrap().pages.remove(0);
        assert_eq!(page.version, page.publication.as_ref().unwrap().version);
        assert!(withdraw(root, &next).is_err());
        withdraw(root, &page).unwrap();
        assert!(!root.join(path).exists());
        assert!(index(root).unwrap().pages[0].publication.is_none());
        assert_eq!(
            snapshot::load(root).unwrap().pages["app/usage-rows"].version,
            next.version
        );
    }
    #[test]
    fn a_teammate_reads_the_file_without_importing_or_overwriting_it() {
        let temp = repo();
        let root = temp.path();
        let path = publish(root, &show(root, "private")).unwrap();
        let other = repo();
        let dir = other.path();
        fs::create_dir_all(dir.join(DEFAULT)).unwrap();
        fs::copy(root.join(&path), dir.join(&path)).unwrap();
        fs::write(dir.join(DEFAULT).join("other.html"), "unrelated").unwrap();
        let list = index(dir).unwrap();
        assert_eq!(list.pages.len(), 1);
        let page = &list.pages[0];
        assert!(page.publication.as_ref().unwrap().foreign);
        assert!(summary(&list).contains("published by Mira"));
        let part = fetch(
            dir,
            FetchPage {
                project_id: None,
                name: key(page),
                version: Some(page.version.clone()),
                file: None,
                offset: Offset::ZERO,
            },
        )
        .unwrap();
        assert!(
            String::from_utf8(part.bytes)
                .unwrap()
                .contains("<body>Usage")
        );
        assert!(!dir.join(DIR).exists());
        assert!(publish(dir, &show(dir, "different")).is_err());
        let conflict = index(dir).unwrap();
        assert_eq!(conflict.pages.len(), 2);
        assert!(conflict.pages.iter().all(|p| p.publish_folder.is_none()));
        let current = index(root).unwrap().pages.remove(0);
        fs::write(root.join(&path), "external edit").unwrap();
        assert!(index(root).unwrap().pages[0].publish_folder.is_none());
        assert!(withdraw(root, &current).is_err());
        assert!(publish(root, &current).is_err());
        assert_eq!(
            fs::read_to_string(root.join(&path)).unwrap(),
            "external edit"
        );
    }
    #[test]
    fn a_changed_folder_only_moves_the_copy_on_a_new_publication() {
        let temp = repo();
        let root = temp.path();
        let old = publish(root, &show(root, "first")).unwrap();
        change(
            root,
            Folder {
                set: Some("review notes".into()),
            },
            None,
        )
        .unwrap();
        let page = show(root, "revised");
        assert!(root.join(&old).exists());
        assert_eq!(page.publish_folder.as_deref(), Some("review notes/"));
        let upload = Some("<html><body>Revised</body></html>".to_owned());
        let next = change(
            root,
            Publish {
                name: key(&page),
                version: page.version,
                folder: "review notes/".into(),
                upload: "file".into(),
                previous: Some(page.publication.unwrap().digest),
            },
            upload,
        )
        .unwrap();
        assert_eq!(next, "review notes/usage-rows.html");
        assert!(!root.join(old).exists());
        assert!(root.join(&next).exists());
        assert!(
            !index(root).unwrap().pages[0]
                .publication
                .as_ref()
                .unwrap()
                .committed
        );
    }

    #[test]
    fn only_a_person_can_publish_and_the_credit_never_contains_an_email() {
        assert_eq!(call::Name::PagePublication.access(), call::Access::Device);
        let temp = repo();
        let root = temp.path();
        git(root, &["config", "user.name", "Mira <hidden@example.test>"]).unwrap();
        let page = show(root, "first");
        let path = publish(root, &page).unwrap();
        let body = fs::read_to_string(root.join(path)).unwrap();
        assert_eq!(credit(&body).unwrap().publisher, "Mira");
        assert!(!body.contains("hidden@example.test"));
        git(root, &["config", "user.name", "hidden@example.test"]).unwrap();
        let page = show(root, "second");
        assert!(page.publish_folder.is_none());
        assert!(publish(root, &page).is_err());
        withdraw(root, &page).unwrap();
    }

    #[test]
    fn publish_folders_stay_inside_the_repository() {
        let temp = repo();
        let root = temp.path();
        let set = |s: &str| {
            change(
                root,
                Folder {
                    set: Some(s.into()),
                },
                None,
            )
        };
        for bad in [
            "",
            "/tmp",
            "../out",
            "a/../b",
            "./here",
            "docs//bad",
            ".git/info",
            ".align52/project",
            "C:\\bad",
        ] {
            assert!(set(bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.parent().unwrap(), root.join("link")).unwrap();
            assert!(set("link/sub").is_err());
        }
        assert_eq!(set("notes/design").unwrap(), "notes/design/");
        assert_eq!(
            change(root, Folder { set: None }, None).unwrap(),
            "notes/design/"
        );
        let other = repo();
        assert_eq!(
            change(other.path(), Folder { set: None }, None).unwrap(),
            DEFAULT
        );
    }
}
