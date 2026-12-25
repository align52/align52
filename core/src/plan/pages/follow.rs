//! Only an explicitly submitted, byte-identical project source can become a live link.
use super::*;

fn sql_schema(text: &str) -> bool {
    let source = text.to_ascii_lowercase();
    let mut words = source
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|w| !w.is_empty());
    while let Some(word) = words.next() {
        if matches!(word, "create" | "alter" | "drop") {
            let item = words.by_ref().find(|w| {
                !matches!(
                    *w,
                    "or" | "replace" | "unique" | "temporary" | "temp" | "materialized"
                )
            });
            if matches!(
                item,
                Some(
                    "table"
                        | "schema"
                        | "view"
                        | "type"
                        | "index"
                        | "extension"
                        | "sequence"
                        | "domain"
                )
            ) {
                return true;
            }
        }
    }
    false
}

pub(super) fn definition(file: &str, text: &str) -> Option<&'static str> {
    let lower = file.to_ascii_lowercase();
    let ext = lower.rsplit('.').next()?;
    Some(match ext {
        "ipynb" => "notebook",
        "prisma" => "prisma",
        "dbml" => "dbml",
        "graphql" | "gql" | "graphqls" => "graphql",
        "proto" => "protobuf",
        "sql" if sql_schema(text) => "sql",
        "json" => {
            let v: serde_json::Value = serde_json::from_str(text).ok()?;
            if v.get("openapi").is_some() || v.get("swagger").is_some() {
                "openapi"
            } else if v.get("asyncapi").is_some() {
                "asyncapi"
            } else if lower.ends_with(".schema.json")
                || v.get("$schema")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| s.contains("json-schema.org/"))
                || v.get("$defs").is_some()
                || (v.get("properties").is_some() && v.get("type").is_some())
            {
                "json-schema"
            } else {
                return None;
            }
        }
        "yaml" | "yml" => {
            let mut keys = text.lines().filter_map(|line| {
                line.split_once(':')
                    .map(|(key, _)| key.trim_matches(['"', '\'']))
            });
            if lower.ends_with(".schema.yaml")
                || lower.ends_with(".schema.yml")
                || text
                    .lines()
                    .any(|line| line.starts_with("$schema:") && line.contains("json-schema.org/"))
            {
                "json-schema"
            } else if keys.clone().any(|k| k == "asyncapi") {
                "asyncapi"
            } else if keys.any(|k| k == "openapi" || k == "swagger") {
                "openapi"
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

pub(super) fn source(root: &Path, hint: Option<&str>, form: &str, input: &[u8]) -> Option<String> {
    if !matches!(
        form,
        "notebook"
            | "openapi"
            | "asyncapi"
            | "json-schema"
            | "sql"
            | "prisma"
            | "dbml"
            | "graphql"
            | "protobuf"
    ) {
        return None;
    }
    // The project lock uses the ordinary drive or UNC spelling. Wire clients may
    // send the verbatim spelling returned by Windows canonicalize.
    let source = crate::terminal::folder(PathBuf::from(hint?));
    let rel = if source.is_absolute() {
        source.strip_prefix(root).ok()?
    } else {
        source.as_path()
    };
    let rel = rel
        .iter()
        .map(|p| p.to_str())
        .collect::<Option<Vec<_>>>()?
        .join("/");
    let file = files::path(root, &rel).ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.len() == input.len() as u64 && fs::read(file).ok()?.as_slice() == input)
        .then_some(rel)
}

pub(super) fn refresh(root: &Path, page: &mut BoardPage) -> Result<bool, Error> {
    let Some(path) = page
        .followed_file
        .as_deref()
        .and_then(|p| files::path(root, p).ok())
    else {
        return Ok(false);
    };
    static SEEN: std::sync::Mutex<BTreeMap<PathBuf, (files::Stamp, String)>> =
        std::sync::Mutex::new(BTreeMap::new());
    let stamp = files::stamp(&path).ok().flatten();
    if let Some(stamp) = stamp
        && let Some((saved, digest)) = SEEN.lock().unwrap().get(&path)
        && *saved == stamp
        && *digest == page.files[0].digest
    {
        return Ok(false);
    }
    if !path.is_file() {
        return Ok(false);
    }
    let Ok(bytes) = fs::read(&path) else {
        return Ok(false);
    };
    let digest = agreement::digest(&bytes);
    if let Some(stamp) = stamp
        && files::stamp(&path).ok().flatten() == Some(stamp)
    {
        let mut recent = SEEN.lock().unwrap();
        if recent.len() >= 256 {
            recent.pop_first();
        }
        recent.insert(path, (stamp, digest.clone()));
    }
    if digest == page.files[0].digest {
        return Ok(false);
    }
    let blob = files::path(root, &stored_file(&bytes))?;
    if !blob.exists() {
        files::atomic(&blob, &bytes)?;
    }
    let old = page.files[0].clone();
    page.files[0].digest = digest;
    for piece in &mut page.pieces {
        if piece.state == PageState::IdeaBin && piece.source.is_none() {
            piece.source = Some(PieceSource {
                file: old.clone(),
                form: page.form.clone(),
                selector: Some(piece.name.clone()),
            });
        }
        if let Some(source) = &mut piece.source
            && piece.state != PageState::IdeaBin
            && source.file == old
        {
            source.file = page.files[0].clone();
        }
    }
    page.time = crate::effects::wall();
    anchors::accept(root, page, false);
    page.described_files_changed = false;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nine_definition_forms_follow_only_the_submitted_project_file() {
        let cases = [
            ("api.yaml", "openapi: 3.1.0\r\npaths: {}\r\n", "openapi"),
            ("events.yml", "asyncapi: 3.0.0", "asyncapi"),
            (
                "schema.json",
                r#"{"type":"object","properties":{}}"#,
                "json-schema",
            ),
            ("store.sql", "create table books (id int);", "sql"),
            ("db.prisma", "model Book {}", "prisma"),
            ("db.dbml", "Table books {}", "dbml"),
            ("books.graphql", "type Book {}", "graphql"),
            ("books.proto", "message Book {}", "protobuf"),
            ("work.ipynb", r#"{"cells":[]}"#, "notebook"),
        ];
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        let maker = PageMaker {
            target: None,
            agent: "fixture".into(),
            session: None,
        };
        for (file, first, expected) in cases {
            let relative = format!("src/{file}");
            let path = root.join(&relative);
            fs::write(&path, first).unwrap();
            let submit = ShowPage {
                run_reason: None,
                fresh_name: None,
                files: vec![file.into()],
                source_path: Some(path.to_str().unwrap().into()),
                name: Some("definitions".into()),
                title: None,
                area: None,
                threads: vec![],
                anchors: vec![],
                pieces: vec![],
                answer: None,
                marks: None,
                pick_one: None,
            };
            locked(&root, |p| {
                p.edit_pages(
                    PageEdit::Show(submit),
                    vec![first.as_bytes().into()],
                    maker.clone(),
                )
            })
            .unwrap();
            locked(&root, |p| {
                p.edit_pages(
                    PageEdit::Built {
                        name: "definitions".into(),
                    },
                    vec![],
                    maker.clone(),
                )
            })
            .unwrap();
            fs::write(&path, format!("{first}\n")).unwrap();
            let current = locked(&root, |p| p.current_pages())
                .unwrap()
                .pages
                .remove(0);
            assert_eq!(current.form, expected);
            assert_eq!(current.followed_file, Some(relative));
            assert_eq!(current.state, PageState::Truth);
            assert_eq!(
                current.files[0].digest,
                agreement::digest(format!("{first}\n").as_bytes())
            );
            assert!(!current.described_files_changed);
        }
        assert!(source(&root, Some("../other.sql"), "sql", b"").is_none());
        assert!(source(&root, Some("src/db.prisma"), "prisma", b"different").is_none());
    }
}
