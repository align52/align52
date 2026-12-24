//! Top-level page verbs share the authenticated project selection of the plan.
use super::{FAILED, Fail, Flags, USAGE};
use crate::{
    client::Client,
    plan::{self, pages},
};
use align52_proto::*;
use std::{
    ffi::OsString,
    io::{self, Write},
    path::{Path, PathBuf},
    process::ExitCode,
};

pub const TEACH_SHOW_OK: &str = "Next: the page is on the board. End your turn and ask the person to choose; do not build yet. After they choose: align52 chosen <name> \"…\", then build, then align52 built <name>.";
pub const TEACH_READ_CHOSEN: &str =
    "A chosen piece is decided: build it, then align52 built <name>.";

/// Whether CLI commands should emit short moment-of-use teaching hints on stderr.
///
/// Requires an active, non-empty session token AND explicit `ALIGN52_BOARD_TEACH=1`
/// (which Align52 sets only for agent sessions in projects whose board is enabled).
/// Never fires in a person's own shell, when the board is Off, or on stdout (Finding 24).
pub fn should_teach() -> bool {
    let has_token = std::env::var_os(super::TOKEN).is_some_and(|v| !v.is_empty());
    has_token
        && std::env::var_os("ALIGN52_BOARD_TEACH").as_deref() == Some(std::ffi::OsStr::new("1"))
}

/// Verified readable kit directory for the active agent session:
/// returns `Some(dir)` ONLY when `ALIGN52_KIT_DIR` is explicitly set to a real,
/// non-symlink directory whose `references/forms.md` and `references/kit.md`
/// match Align52's embedded bytes. Never falls back to a project path.
pub fn kit_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("ALIGN52_KIT_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)?;
    if !dir.is_absolute() {
        return None;
    }
    crate::plan_runs::safe_cli_path(&dir)?;
    crate::project_guide::verify_kit_skill_dir(&dir).then_some(dir)
}

pub fn teach_help_line() -> Option<String> {
    match kit_dir() {
        Some(kit) => Some(format!(
            "Forms and the board's look: {}, {} (or `align52 help <topic>`).",
            kit.join("references/forms.md").display(),
            kit.join("references/kit.md").display()
        )),
        None => Some(format!(
            "Board references: `align52 help <topic>` ({}).",
            crate::project_guide::HELP_TOPICS
                .iter()
                .take(9)
                .copied()
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

pub fn teach_show_rejected_line() -> String {
    let base = "A page: HTML plus inline <svg>, renders as a still (with a Run button for JS, or --run when the still cannot show it), no external URLs, .align52/kit.css is attached when linked.";
    match kit_dir() {
        Some(kit) => format!(
            "{base} Forms: {}",
            kit.join("references/forms.md").display()
        ),
        None => format!("{base} Run `align52 help forms` or `align52 help kit`."),
    }
}

pub const SHOW: &str = "align52 show <file> [--in <area>] [--as <name>] [--title \"…\"] [--on <name>] [--describes <path[:symbol]>]… [--pieces a,b,c] [--answer a,b,c] [--marks Want:keep,Discard:drop] [--pick-one a,b,c]… [--run \"reason\"]";
pub const CHOSEN: &str = "align52 chosen <name> \"…\"";
pub const BUILT: &str = "align52 built <name>";
pub const READ: &str = "align52 read [<name>]";
pub const STILL: &str = "align52 still-true <name>";
pub const BIN: &str = "align52 bin <name>… [--why \"…\"]";
pub const NOTE: &str = "align52 note <name> \"…\"";
pub const VISUAL: &str = "Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look. The board shows an HTML page as a still: the page's scripts do not run and its CSS animations stop at their first frame. A still shows pictures embedded as `data:` addresses in `<img>` (PNG, JPEG, GIF, WebP, AVIF, BMP) and inline `<svg>`; an animated picture shows its first frame. `<img src=\"data:image/svg+xml,…\">` is not shown, so write a vector picture as inline `<svg>`. A still loads nothing from outside the page and nothing from files beside it: name each picture or stylesheet in the command, as in `align52 show page.html chart.png`, and refer to it by that file name. A page with JavaScript gets a Run page key and runs its script only after the person presses it, so write the page to make sense as a still.";
pub const HELP_NOTE: &str = "Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look. The board shows an HTML page as a still: the page's scripts do not run and its CSS animations stop at their first frame. A still shows pictures embedded as `data:` addresses in `<img>` (PNG, JPEG, GIF, WebP, AVIF, BMP) and inline `<svg>`; an animated picture shows its first frame. `<img src=\"data:image/svg+xml,…\">` is not shown, so write a vector picture as inline `<svg>`. A still loads nothing from outside the page and nothing from files beside it: name each picture or stylesheet in the command, as in `align52 show page.html chart.png`, and refer to it by that file name. A page with JavaScript gets a Run page key and runs its script only after the person presses it, so write the page to make sense as a still. Add `--answer a,b,c` to let the person mark declared parts (default Want:keep,Discard:drop), `--marks Word:keep,Word:neutral,Word:drop` (2 to 4 marks) to set your own marks, or `--pick-one a,b,c` for mutually exclusive choices; unmarked parts stay open for you to decide, and remarks or sketches can be attached to any part or the whole page until the next version is shown. Use `align52 chosen <name> \"…\"` once the person has decided which direction or approved a draft, before building it, and `align52 built <name>` after.";

#[derive(Debug, PartialEq)]
enum Command {
    Edit(Box<PageEdit>),
    Read(Option<String>),
}
fn parse(verb: &str, args: Vec<OsString>) -> Result<Command, Fail> {
    let mut flags = Flags::parse(args, &[])?;
    let names = std::mem::take(&mut flags.words);
    let edit = |e: PageEdit| Command::Edit(Box::new(e));
    let command = match (verb, names.as_slice()) {
        ("read", []) => Command::Read(None),
        ("read", [n]) => Command::Read(Some(n.clone())),
        ("chosen", [name, text @ ..]) if !text.is_empty() => edit(PageEdit::Chosen {
            name: name.clone(),
            text: text.join(" "),
        }),
        ("built", [name]) => edit(PageEdit::Built { name: name.clone() }),
        ("still-true", [name]) => edit(PageEdit::StillTrue { name: name.clone() }),
        ("note", [target, text @ ..]) if !text.is_empty() => edit(PageEdit::Note {
            target: target.clone(),
            text: text.join(" "),
        }),
        ("bin", [_, ..]) => edit(PageEdit::Bin {
            names,
            reason: flags.take("--why"),
        }),
        ("show", [_, ..]) => {
            let mut many = |key| std::iter::from_fn(|| flags.take(key)).collect::<Vec<_>>();
            let anchors = many("--describes");
            let threads = many("--on");
            let pieces = many("--pieces")
                .iter()
                .flat_map(|s| s.split(','))
                .map(|s| s.trim().into())
                .collect();
            let answer_flags = many("--answer");
            let answer = (!answer_flags.is_empty()).then(|| {
                answer_flags
                    .iter()
                    .flat_map(|s| s.split(','))
                    .map(|s| s.trim().to_owned())
                    .collect()
            });
            let marks_flags = many("--marks");
            let marks = (!marks_flags.is_empty()).then(|| {
                marks_flags
                    .iter()
                    .flat_map(|s| s.split(','))
                    .map(|s| s.trim().to_owned())
                    .collect()
            });
            let pick_one_flags = many("--pick-one");
            let pick_one = (!pick_one_flags.is_empty()).then(|| {
                pick_one_flags
                    .iter()
                    .map(|s| s.split(',').map(|part| part.trim().to_owned()).collect())
                    .collect()
            });
            edit(PageEdit::Show(ShowPage {
                run_reason: flags.take("--run").map(|s| s.trim().to_owned()),
                fresh_name: None,
                source_path: None,
                files: names,
                area: flags.take("--in"),
                name: flags.take("--as"),
                title: flags.take("--title"),
                threads,
                anchors,
                pieces,
                answer,
                marks,
                pick_one,
            }))
        }
        _ => return Err(Fail(USAGE, format!("Use align52 {verb} --help."))),
    };
    if matches!(&command, Command::Edit(e) if matches!(e.as_ref(), PageEdit::Show(show) if show.run_reason.as_deref() == Some("")))
    {
        return Err(Fail(USAGE, "Give --run a reason.".into()));
    }
    flags.done()?;
    Ok(command)
}
fn read_input(path: &str, stdin_name: Option<&str>) -> Result<(Vec<u8>, String), Fail> {
    let file = Path::new(path);
    if path == "-" {
        use std::io::Read;
        let name = stdin_name
            .and_then(|n| n.rsplit('/').next())
            .filter(|n| !n.is_empty())
            .ok_or_else(|| {
                Fail(
                    USAGE,
                    "Use align52 show - --as <name> for standard input.".into(),
                )
            })?;
        let mut bytes = Vec::new();
        std::io::stdin()
            .lock()
            .read_to_end(&mut bytes)
            .map_err(|e| Fail(FAILED, e.to_string()))?;
        Ok((bytes, name.to_owned()))
    } else {
        let bytes = std::fs::read(file).map_err(|_| {
            let dir = file
                .parent()
                .filter(|d| !d.as_os_str().is_empty())
                .unwrap_or(Path::new("."));
            let names = std::fs::read_dir(dir)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|f| f.is_file()))
                .filter_map(|e| e.file_name().into_string().ok());
            let nearest = pages::nearest(
                file.file_name().and_then(|f| f.to_str()).unwrap_or(path),
                names,
            );
            Fail(
                FAILED,
                format!("Cannot read {path}. Give a readable file path. Nearest: {nearest}."),
            )
        })?;
        let basename = file
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok((bytes, basename))
    }
}

enum Board {
    Service(Client),
    Folder(PathBuf),
}
impl Board {
    fn open(reading: bool) -> Result<Self, Fail> {
        if std::env::var_os(super::SOCKET).is_some() || std::env::var_os(super::TOKEN).is_some() {
            return super::session("pages", vec![]).map(Self::Service);
        }
        let cwd = std::env::current_dir().map_err(|e| Fail(FAILED, e.to_string()))?;
        let root = super::folder::outside(&cwd).or_else(|error| {
            // A fresh checkout can contain publications before a personal board exists.
            cwd.ancestors()
                .find(|dir| dir.join(".git").exists())
                .filter(|dir| reading && dir.join(pages::publish::DEFAULT).is_dir())
                .map(Path::to_owned)
                .ok_or(error)
        })?;
        Ok(Self::Folder(root))
    }
    fn notes(&mut self, name: &str, version: &str) -> Result<Vec<String>, Fail> {
        match self {
            Self::Folder(root) => {
                plan::with_lock(root, |r| pages::anchors::notes(r, r, name, version)).map_err(fail)
            }
            Self::Service(c) => super::folder::rpc::<call::PagesAnchorNotes>(
                c,
                &PageAnchorNotes {
                    project_id: None,
                    name: name.into(),
                    version: version.into(),
                },
            ),
        }
    }
    fn index(&mut self) -> Result<PageIndex, Fail> {
        match self {
            Self::Service(c) => {
                let mut args = ListPages {
                    canvas: None,
                    project_id: None,
                    since: None,
                    cursor: None,
                };
                let mut index = super::folder::rpc::<call::PagesList>(c, &args)?;
                while let Some(next) = index.next.take() {
                    args.cursor = Some(next);
                    let mut part = super::folder::rpc::<call::PagesList>(c, &args)?;
                    index.pages.append(&mut part.pages);
                    index.next = part.next;
                }
                Ok(index)
            }
            Self::Folder(root) => plan::locked(root, |p| p.current_pages()).map_err(fail),
        }
    }
    fn fetch(&mut self, args: FetchPage) -> Result<PageContent, Fail> {
        match self {
            Self::Service(c) => super::folder::rpc::<call::PagesContent>(c, &args),
            Self::Folder(root) => {
                plan::locked(root, |p| p.current_page_content(args)).map_err(fail)
            }
        }
    }
    fn edit(&mut self, mut edit: PageEdit) -> Result<String, Fail> {
        let mut input = vec![];
        if let PageEdit::Show(show) = &mut edit {
            if show.files.iter().filter(|p| *p == "-").count() > 1 {
                return Err(Fail(USAGE, "Standard input can supply one file.".into()));
            }
            show.source_path = show
                .files
                .first()
                .filter(|f| *f != "-")
                .and_then(|f| std::fs::canonicalize(f).ok())
                .map(crate::terminal::folder)
                .and_then(|p| p.to_str().map(str::to_owned));
            let mut used = std::collections::BTreeSet::new();
            for path in &mut show.files {
                let (bytes, basename) = read_input(path, show.name.as_deref())?;
                *path = basename.clone();
                let mut serial = 2;
                while !used.insert(path.clone()) {
                    *path = format!("{serial}-{basename}");
                    serial += 1;
                }
                if let Self::Service(c) = self {
                    let chunk = 48 * 1024;
                    for i in 0..bytes.len().div_ceil(chunk).max(1) {
                        let at = i * chunk;
                        super::folder::rpc::<call::PagesUpload>(
                            c,
                            &UploadPage {
                                project_id: None,
                                name: path.clone(),
                                offset: Offset::new(at as u64).ok_or_else(|| {
                                    Fail(FAILED, "File size exceeds the protocol range.".into())
                                })?,
                                bytes: bytes[at..(at + chunk).min(bytes.len())].into(),
                            },
                        )?;
                    }
                } else {
                    input.push(bytes);
                }
            }
        }
        match self {
            Self::Service(c) => {
                let outcome = c
                    .call_outcome::<call::PagesEdit>(&EditPage {
                        project_id: None,
                        edit,
                    })
                    .map_err(super::ended)?;
                if let Outcome::Ok(v) = &outcome
                    && let Ok(board::BoardReceipt::Queued { request }) =
                        serde_json::from_value(v.clone())
                {
                    return Ok(format!("Queued board edit {request}."));
                }
                call::PagesEdit::result(outcome).map_err(fail)
            }
            Self::Folder(root) => {
                let agent = super::folder::outside_agent(None, |key| std::env::var(key).ok())
                    .ok()
                    .filter(|id| crate::agents::live(id).is_some())
                    .unwrap_or_else(|| "you".into());
                plan::locked(root, |p| {
                    p.edit_pages(
                        edit,
                        input,
                        PageMaker {
                            target: None,
                            agent,
                            session: None,
                        },
                    )
                })
                .map_err(fail)
            }
        }
    }
}
fn fail(e: Error) -> Fail {
    Fail(FAILED, e.message)
}
fn execute(verb: &str, args: Vec<OsString>) -> Result<(), Fail> {
    let command = parse(verb, args)?;
    let mut board = Board::open(matches!(command, Command::Read(_)))?;
    let teach = should_teach();
    match command {
        Command::Edit(edit) => {
            let is_show = matches!(*edit, PageEdit::Show(_));
            let output = board.edit(*edit)?;
            println!("{output}");
            if teach && is_show && !output.starts_with("Queued board edit ") {
                let _ = writeln!(io::stderr(), "{TEACH_SHOW_OK}");
            }
        }
        Command::Read(None) => {
            let index = board.index()?;
            let has_chosen = index.pages.iter().any(|p| {
                p.state == PageState::Chosen
                    || p.pieces
                        .iter()
                        .any(|piece| piece.state == PageState::Chosen)
            });
            println!("{}", pages::summary(&index));
            for line in pages::notes::lines(&index.notes) {
                println!("{line}");
            }
            if let Some(preview) = index.preview {
                let addresses: std::collections::BTreeSet<_> =
                    preview.servers.into_iter().map(|s| s.address).collect();
                if !addresses.is_empty() {
                    println!(
                        "Preview: {}",
                        addresses.into_iter().collect::<Vec<_>>().join(", ")
                    );
                }
            }
            if teach && has_chosen {
                let _ = writeln!(io::stderr(), "{TEACH_READ_CHOSEN}");
            }
        }
        Command::Read(Some(name)) => {
            let index = board.index()?;
            let notes = index.notes;
            let name = if index.pages.iter().any(|p| {
                p.name == name
                    || pages::key(p) == name
                    || p.pieces.iter().any(|part| part.name == name)
            }) {
                name
            } else {
                index
                    .pages
                    .iter()
                    .find(|p| {
                        p.publication.as_ref().is_some_and(|c| c.foreign)
                            && p.name.strip_prefix("published:") == Some(&name)
                    })
                    .map(pages::key)
                    .unwrap_or(name)
            };
            if let Some(note) = notes.iter().find(|n| n.id == name && n.binned.is_none())
                && board
                    .fetch(FetchPage {
                        project_id: None,
                        name: name.clone(),
                        file: None,
                        offset: Offset::ZERO,
                        version: None,
                    })
                    .is_err()
            {
                for line in pages::notes::lines([note]) {
                    println!("{line}");
                }
                return Ok(());
            }
            let mut args = FetchPage {
                project_id: None,
                name,
                file: None,
                offset: Offset::ZERO,
                version: None,
            };
            let mut content = board.fetch(args.clone())?;
            let mut bytes = std::mem::take(&mut content.bytes);
            args.name = content.name.clone();
            args.version = Some(content.version.clone());
            while let Some(next) = content.next {
                args.offset = next;
                content = board.fetch(args.clone())?;
                bytes.append(&mut content.bytes);
            }
            let pieces = if content.pieces.is_empty() {
                String::new()
            } else {
                format!(". Pieces: {}", content.pieces.join(", "))
            };
            let publication = index
                .pages
                .iter()
                .find(|p| pages::key(p) == content.name)
                .and_then(|p| p.publication.as_ref())
                .or_else(|| {
                    // The author can ask for published:<name> even when the
                    // board normally shows the draft and its mark together.
                    index
                        .pages
                        .iter()
                        .filter_map(|p| p.publication.as_ref())
                        .find(|copy| copy.digest == content.version)
                });
            println!(
                "{} ({}) — {}{}",
                content.name,
                publication
                    .map(|p| pages::publish::label(p, &content.version))
                    .unwrap_or_else(|| pages::state_word(content.state).to_owned()),
                content.title,
                pieces
            );
            if let Some(reason) = index
                .pages
                .iter()
                .find(|p| p.version == content.version)
                .and_then(|p| p.run_reason.as_deref())
            {
                println!("Run requested: {reason}");
            }
            if !content.name.starts_with("published:") {
                for note in board.notes(&content.name, &content.version)? {
                    println!("{note}");
                }
            }
            for line in pages::notes::lines(pages::notes::on(&notes, &content.name)) {
                println!("{line}");
            }
            if let Ok(text) = std::str::from_utf8(&bytes) {
                println!("{}", serde_json::to_string(text).unwrap())
            } else {
                println!(
                    "File {} ({} bytes). Open {}.",
                    content.file,
                    bytes.len(),
                    pages::stored_file(&bytes)
                )
            }
            // For an individual piece read, check that piece's own state;
            // consult sibling piece states only when reading the parent page (New Finding 22).
            let has_chosen = content.state == PageState::Chosen
                || index.pages.iter().any(|p| {
                    pages::key(p) == content.name
                        && p.version == content.version
                        && p.pieces
                            .iter()
                            .any(|piece| piece.state == PageState::Chosen)
                });
            if teach && has_chosen {
                let _ = writeln!(io::stderr(), "{TEACH_READ_CHOSEN}");
            }
        }
    }
    Ok(())
}
pub fn run(verb: &str, args: Vec<OsString>) -> ExitCode {
    let result = execute(verb, args);
    let code = super::exit(result);
    if code != ExitCode::SUCCESS && verb == "show" && should_teach() {
        let _ = writeln!(io::stderr(), "{}", teach_show_rejected_line());
    }
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_content_errors_offer_a_fix_and_nearest_names() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("button.md");
        std::fs::write(&original, "# Button").unwrap();
        let mut board = Board::Folder(root.path().to_owned());
        let show = |path: &Path| {
            PageEdit::Show(ShowPage {
                run_reason: None,
                fresh_name: None,
                source_path: None,
                files: vec![path.to_string_lossy().into_owned()],
                area: None,
                name: None,
                title: None,
                pieces: vec![],
                anchors: vec![],
                threads: vec![],
                answer: None,
                marks: None,
                pick_one: None,
            })
        };
        let missing = root.path().join("buton.md");
        let failure = board.edit(show(&missing)).unwrap_err();
        assert_eq!(failure.0, FAILED);
        assert_eq!(
            failure.1,
            format!(
                "Cannot read {}. Give a readable file path. Nearest: button.md.",
                missing.display()
            )
        );
        assert!(board.edit(show(&original)).is_ok());
        let failure = board
            .edit(PageEdit::Built {
                name: "buton".into(),
            })
            .unwrap_err();
        assert_eq!(failure.0, FAILED);
        assert_eq!(
            failure.1,
            "No page or piece named buton. Use align52 read to choose a name. Nearest: button, button/button."
        );
    }
    #[test]
    fn seven_forms() {
        let parse = |verb, args: &[&str]| {
            super::parse(verb, args.iter().map(OsString::from).collect())
                .map_err(|e| e.1)
                .unwrap()
        };
        let Command::Edit(edit) = parse(
            "show",
            &[
                "m.html",
                "--describes",
                "x:f",
                "--in",
                "art",
                "--on",
                "old",
                "--describes",
                "y",
                "--as",
                "name",
                "--title",
                "Card",
                "--run",
                "The timeline plays only when run",
                "--pieces",
                "a,b",
                "--answer",
                "a,b",
                "--marks",
                "Want:keep,Later:neutral,Discard:drop",
                "--pick-one",
                "a,b",
            ],
        ) else {
            panic!()
        };
        let PageEdit::Show(s) = *edit else { panic!() };
        assert_eq!(s.anchors, ["x:f", "y"]);
        assert_eq!(
            s.run_reason.as_deref(),
            Some("The timeline plays only when run")
        );
        assert_eq!(s.pieces, ["a", "b"]);
        assert_eq!(s.answer, Some(vec!["a".into(), "b".into()]));
        assert_eq!(
            s.marks,
            Some(vec![
                "Want:keep".into(),
                "Later:neutral".into(),
                "Discard:drop".into(),
            ])
        );
        assert_eq!(s.pick_one, Some(vec![vec!["a".into(), "b".into()]]));
        assert_eq!(s.name.as_deref(), Some("name"));
        assert_eq!(s.threads, ["old"]);
        assert_eq!(parse("read", &[]), Command::Read(None));
        assert_eq!(parse("read", &["x"]), Command::Read(Some("x".into())));
        assert_eq!(
            parse("chosen", &["x", "Use option A"]),
            Command::Edit(Box::new(PageEdit::Chosen {
                name: "x".into(),
                text: "Use option A".into(),
            }))
        );
        assert_eq!(
            parse("chosen", &["x", "Use", "option", "A"]),
            Command::Edit(Box::new(PageEdit::Chosen {
                name: "x".into(),
                text: "Use option A".into(),
            }))
        );
        assert!(super::parse("chosen", vec!["x".into()]).is_err());
        assert!(matches!(
            parse("built", &["x"]),
            Command::Edit(e) if matches!(*e, PageEdit::Built { .. })
        ));
        assert!(matches!(
            parse("still-true", &["x"]),
            Command::Edit(e) if matches!(*e, PageEdit::StillTrue { .. })
        ));
        assert_eq!(
            parse("bin", &["a", "b/c", "--why", "Replaced"]),
            Command::Edit(Box::new(PageEdit::Bin {
                names: vec!["a".into(), "b/c".into()],
                reason: Some("Replaced".into()),
            }))
        );
        assert_eq!(
            parse(
                "note",
                &["timer/split", "Tenths only\nThe pads report tenths."]
            ),
            Command::Edit(Box::new(PageEdit::Note {
                target: "timer/split".into(),
                text: "Tenths only\nThe pads report tenths.".into(),
            }))
        );
        assert_eq!(
            parse("note", &["timer", "Tenths", "only"]),
            Command::Edit(Box::new(PageEdit::Note {
                target: "timer".into(),
                text: "Tenths only".into(),
            }))
        );
        assert!(super::parse("note", vec!["timer".into()]).is_err());
        assert_eq!(
            parse("bin", &["a"]),
            Command::Edit(Box::new(PageEdit::Bin {
                names: vec!["a".into()],
                reason: None,
            }))
        );
    }
}
