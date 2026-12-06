//! The project command index and the pages an agent can read before starting a command.
use crate::plan::files;
use crate::roles::pages::{BUILT, READ, SHOW, STILL};
use align52_proto::Error;
use std::path::Path;

fn index() -> String {
    format!("# Align52 pages\n\n```text\n{SHOW}\n{BUILT}\n{READ}\n{STILL}\n```\n")
}

pub fn install(root: &Path) -> Result<(), Error> {
    files::managed(
        root,
        ".align52/.gitignore",
        "# align52:guide",
        "# /align52:guide",
        Some("/.gitignore\n/guide.md\n/guide/".into()),
    )?;
    let dest = files::path(root, ".align52/guide.md")?;
    let index = index();
    if files::optional(&dest)?.as_deref() == Some(&index) {
        return Ok(());
    }
    files::atomic(&dest, index.as_bytes())
}

/// Git may collapse a whole ignored directory to one status entry. Only the exact
/// generated guide bytes are disposable. A person's extra file, edit or symlink keeps the checkout.
pub(crate) fn generated(root: &Path, relative: &str) -> bool {
    let relative = relative.trim_end_matches('/');
    if !matches!(
        relative,
        ".align52" | ".align52/guide" | ".align52/guide.md" | ".align52/.gitignore"
    ) && !relative.starts_with(".align52/guide/")
    {
        return false;
    }
    let Ok(path) = files::path(root, relative) else {
        return false;
    };
    if matches!(relative, ".align52" | ".align52/guide") {
        if !generated(root, ".align52/guide.md") {
            return false;
        }
        return std::fs::read_dir(path).is_ok_and(|mut entries| {
            entries.all(|entry| {
                entry
                    .ok()
                    .and_then(|e| e.file_name().into_string().ok())
                    .is_some_and(|name| generated(root, &format!("{relative}/{name}")))
            })
        });
    }
    let expected = match relative {
        ".align52/guide.md" => index(),
        ".align52/.gitignore" => {
            "# align52:guide\n/.gitignore\n/guide.md\n/guide/\n# /align52:guide\n".into()
        }
        _ => return false,
    };
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.len() == expected.len() as u64)
        && std::fs::read(path).is_ok_and(|bytes| bytes == expected.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn published_pages_and_help_share_the_parser_vocabulary() {
        let folder = align52_test_folder::root();
        install(&folder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/guide.md")).unwrap(),
            index()
        );
        assert!(generated(&folder, ".align52/"));
        std::fs::write(folder.join(".align52/mine.md"), "Keep this").unwrap();
        assert!(!generated(&folder, ".align52/"));
    }
}
