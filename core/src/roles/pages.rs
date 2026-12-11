//! Top-level page verbs share the authenticated project selection of the plan.
use super::{FAILED, Fail, Flags, USAGE};
use crate::{
    client::Client,
    plan::{self, pages},
};
use align52_proto::*;
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::ExitCode,
};

pub const SHOW: &str = "align52 show <file> [--in <area>] [--as <name>] [--title \"…\"] [--on <name>] [--describes <path[:symbol]>]… [--pieces a,b,c] [--run \"reason\"]";
pub const CHOSEN: &str = "align52 chosen <name> \"…\"";
pub const BUILT: &str = "align52 built <name>";
pub const READ: &str = "align52 read [<name>]";
pub const STILL: &str = "align52 still-true <name>";
pub const BIN: &str = "align52 bin <name>… [--why \"…\"]";
pub const NOTE: &str = "align52 note <name> \"…\"";
pub const VISUAL: &str = "Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look.";
pub const HELP_NOTE: &str = "Show a picture where one exists: a screen as HTML, states and flows as a diagram, data as a schema, options side by side with the chosen one marked, examples drawn. Words only for the reason. `.align52/kit.css` gives HTML the board's look (examples in `.align52/guide.md`). Use `align52 chosen <name> \"…\"` once the person has decided which direction or approved a draft, before building it, and `align52 built <name>` after.";

#[derive(Debug, PartialEq)]
enum Command {
    Edit(PageEdit),
    Read(Option<String>),
}
fn parse(verb: &str, args: Vec<OsString>) -> Result<Command, Fail> {
    let mut flags = Flags::parse(args, &[])?;
    let names = std::mem::take(&mut flags.words);
    let command = match (verb, names.as_slice()) {
        ("read", []) => Command::Read(None),
        ("read", [n]) => Command::Read(Some(n.clone())),
        ("chosen", [name, text @ ..]) if !text.is_empty() => Command::Edit(PageEdit::Chosen {
            name: name.clone(),
            text: text.join(" "),
        }),
        ("built", [name]) => Command::Edit(PageEdit::Built { name: name.clone() }),
        ("still-true", [name]) => Command::Edit(PageEdit::StillTrue { name: name.clone() }),
        ("note", [target, text @ ..]) if !text.is_empty() => Command::Edit(PageEdit::Note {
            target: target.clone(),
            text: text.join(" "),
        }),
        ("bin", [_, ..]) => Command::Edit(PageEdit::Bin {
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
            Command::Edit(PageEdit::Show(ShowPage {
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
            }))
        }
        _ => return Err(Fail(USAGE, format!("Use align52 {verb} --help."))),
    };
    if matches!(&command, Command::Edit(PageEdit::Show(show)) if show.run_reason.as_deref() == Some(""))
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
    fn open() -> Result<Self, Fail> {
        if std::env::var_os(super::SOCKET).is_some() || std::env::var_os(super::TOKEN).is_some() {
            return super::session("pages", vec![]).map(Self::Service);
        }
        let cwd = std::env::current_dir().map_err(|e| Fail(FAILED, e.to_string()))?;
        Ok(Self::Folder(super::folder::outside(&cwd)?))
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
                    return Ok(format!(
                        "The board’s machine is away. Queued board edit {request}."
                    ));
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
    let mut board = Board::open()?;
    match command {
        Command::Edit(edit) => println!("{}", board.edit(edit)?),
        Command::Read(None) => {
            let index = board.index()?;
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
        }
        Command::Read(Some(name)) => {
            let index = board.index()?;
            let notes = index.notes;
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
            println!(
                "{} ({}) — {}{}",
                content.name,
                pages::state_word(content.state),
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
            for note in board.notes(&content.name, &content.version)? {
                println!("{note}");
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
        }
    }
    Ok(())
}
pub fn run(verb: &str, args: Vec<OsString>) -> ExitCode {
    super::exit(execute(verb, args))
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
        let Command::Edit(PageEdit::Show(s)) = parse(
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
            ],
        ) else {
            panic!()
        };
        assert_eq!(s.anchors, ["x:f", "y"]);
        assert_eq!(
            s.run_reason.as_deref(),
            Some("The timeline plays only when run")
        );
        assert_eq!(s.pieces, ["a", "b"]);
        assert_eq!(s.name.as_deref(), Some("name"));
        assert_eq!(s.threads, ["old"]);
        assert_eq!(parse("read", &[]), Command::Read(None));
        assert_eq!(parse("read", &["x"]), Command::Read(Some("x".into())));
        assert_eq!(
            parse("chosen", &["x", "Use option A"]),
            Command::Edit(PageEdit::Chosen {
                name: "x".into(),
                text: "Use option A".into(),
            })
        );
        assert_eq!(
            parse("chosen", &["x", "Use", "option", "A"]),
            Command::Edit(PageEdit::Chosen {
                name: "x".into(),
                text: "Use option A".into(),
            })
        );
        assert!(super::parse("chosen", vec!["x".into()]).is_err());
        assert!(matches!(
            parse("built", &["x"]),
            Command::Edit(PageEdit::Built { .. })
        ));
        assert!(matches!(
            parse("still-true", &["x"]),
            Command::Edit(PageEdit::StillTrue { .. })
        ));
        assert_eq!(
            parse("bin", &["a", "b/c", "--why", "Replaced"]),
            Command::Edit(PageEdit::Bin {
                names: vec!["a".into(), "b/c".into()],
                reason: Some("Replaced".into()),
            })
        );
        assert_eq!(
            parse(
                "note",
                &["timer/split", "Tenths only\nThe pads report tenths."]
            ),
            Command::Edit(PageEdit::Note {
                target: "timer/split".into(),
                text: "Tenths only\nThe pads report tenths.".into(),
            })
        );
        assert_eq!(
            parse("note", &["timer", "Tenths", "only"]),
            Command::Edit(PageEdit::Note {
                target: "timer".into(),
                text: "Tenths only".into(),
            })
        );
        assert!(super::parse("note", vec!["timer".into()]).is_err());
        assert_eq!(
            parse("bin", &["a"]),
            Command::Edit(PageEdit::Bin {
                names: vec!["a".into()],
                reason: None,
            })
        );
    }
}
