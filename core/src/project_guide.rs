//! The on-demand board kit and page stylesheet.
//!
//! The kit lives once in Align52's data folder (`<data>/kit`), unpacked when
//! the core starts, and its references are also printed directly from embedded
//! bytes by `align52 help <topic>`. Inside a project, `install` writes only
//! `.align52/kit.css` and `.align52/.gitignore`; it never writes `.align52/guide.md`
//! or copies the kit into `.align52/guide/`.
use crate::plan::files;
use crate::roles::pages::{BIN, BUILT, CHOSEN, NOTE, READ, SHOW, STILL};
use crate::roles::sandbox;
use align52_proto::Error;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const KIT_DIR: &str = "kit";
pub const SKILL_SUBDIR: &str = "skills/align52-board";
const PLUGIN_MANIFEST_REL: &str = ".claude-plugin/plugin.json";
const PLUGIN_MANIFEST: &str = "{\n  \"name\": \"align52\",\n  \"description\": \"Align52 project board skill and page references\",\n  \"version\": \"1.0.0\"\n}\n";

const SKILL_MD: &str = include_str!("kit/SKILL.md");

/// Static files of the `align52-board` skill, relative to the skill root.
/// `references/commands.md` is generated from the CLI command constants so there is one source.
const STATIC_KIT_FILES: &[(&str, &str)] = &[
    ("SKILL.md", SKILL_MD),
    (
        "references/when-to-show.md",
        include_str!("kit/references/when-to-show.md"),
    ),
    (
        "references/forms.md",
        include_str!("kit/references/forms.md"),
    ),
    (
        "references/pieces.md",
        include_str!("kit/references/pieces.md"),
    ),
    (
        "references/answering.md",
        include_str!("kit/references/answering.md"),
    ),
    (
        "references/lifecycle.md",
        include_str!("kit/references/lifecycle.md"),
    ),
    ("references/kit.md", include_str!("kit/references/kit.md")),
    (
        "references/runnable-pages.md",
        include_str!("kit/references/runnable-pages.md"),
    ),
    (
        "references/forms/option-cards.html",
        include_str!("kit/references/forms/option-cards.html"),
    ),
    (
        "references/forms/flow.html",
        include_str!("kit/references/forms/flow.html"),
    ),
    (
        "references/forms/schema.html",
        include_str!("kit/references/forms/schema.html"),
    ),
    (
        "references/forms/screen-states.html",
        include_str!("kit/references/forms/screen-states.html"),
    ),
    (
        "references/forms/answerable.html",
        include_str!("kit/references/forms/answerable.html"),
    ),
];

/// Topic names accepted by `align52 help <topic>`.
pub const HELP_TOPICS: &[&str] = &[
    "board",
    "when-to-show",
    "forms",
    "pieces",
    "answering",
    "lifecycle",
    "kit",
    "runnable-pages",
    "commands",
    "forms/option-cards",
    "forms/flow",
    "forms/schema",
    "forms/screen-states",
    "forms/answerable",
];

/// Returns the embedded kit document for `align52 help <topic>` from the same
/// single source unpacked into `<data>/kit`.
pub fn help_topic(topic: &str) -> Option<String> {
    let key = topic
        .trim()
        .trim_end_matches(".md")
        .trim_end_matches(".html");
    match key {
        "board" | "skill" => Some(format!(
            "{}\nRead any reference directly with `align52 help <topic>` ({}).\n",
            strip_frontmatter(SKILL_MD),
            HELP_TOPICS.join(", ")
        )),
        "when-to-show" => Some(include_str!("kit/references/when-to-show.md").to_owned()),
        "forms" => Some(include_str!("kit/references/forms.md").to_owned()),
        "pieces" => Some(include_str!("kit/references/pieces.md").to_owned()),
        "answering" => Some(include_str!("kit/references/answering.md").to_owned()),
        "lifecycle" => Some(include_str!("kit/references/lifecycle.md").to_owned()),
        "kit" => Some(include_str!("kit/references/kit.md").to_owned()),
        "runnable-pages" => Some(include_str!("kit/references/runnable-pages.md").to_owned()),
        "commands" => Some(commands_md()),
        "forms/option-cards" | "option-cards" => {
            Some(include_str!("kit/references/forms/option-cards.html").to_owned())
        }
        "forms/flow" | "flow" => Some(include_str!("kit/references/forms/flow.html").to_owned()),
        "forms/schema" | "schema" => {
            Some(include_str!("kit/references/forms/schema.html").to_owned())
        }
        "forms/screen-states" | "screen-states" => {
            Some(include_str!("kit/references/forms/screen-states.html").to_owned())
        }
        "forms/answerable" | "answerable" => {
            Some(include_str!("kit/references/forms/answerable.html").to_owned())
        }
        _ => None,
    }
}

pub fn kit_css() -> &'static str {
    static CSS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    CSS.get_or_init(|| {
        let keys = include_str!("page-key.css").replace(".kit-key", ":is(button, .kit-key)");
        format!("{}\n{keys}", include_str!("page-kit.css"))
    })
}

pub(crate) const GITIGNORE_START: &str = "# align52:guide";
pub(crate) const GITIGNORE_END: &str = "# /align52:guide";
// Ignore the contents. Git refuses the sandbox's explicit exclusion of
// .align52/project during "add --all" if the directory itself is ignored.
pub(crate) const GITIGNORE_BODY: &str = "/.gitignore\n/guide.md\n/guide/\n/kit.css\n/project/*";

pub fn commands_md() -> String {
    let sb_help = sandbox::HELP;
    let sb_diff = sandbox::DIFF_HELP;
    format!(
        r#"# Commands

```text
{SHOW}
{CHOSEN}
{BUILT}
{READ}
{STILL}
{BIN}
{NOTE}
{sb_help}
{sb_diff}
```
"#
    )
}

/// Every file of the `align52-board` skill, relative to the skill directory.
pub fn kit_files() -> Vec<(&'static str, String)> {
    let mut out: Vec<(&'static str, String)> = STATIC_KIT_FILES
        .iter()
        .map(|(rel, text)| (*rel, (*text).to_owned()))
        .collect();
    out.push(("references/commands.md", commands_md()));
    out
}

/// All files of the data kit relative to `<data>/kit`.
pub(crate) fn data_kit_files() -> Vec<(String, String)> {
    let mut out = vec![(PLUGIN_MANIFEST_REL.to_owned(), PLUGIN_MANIFEST.to_owned())];
    for (rel, content) in kit_files() {
        out.push((format!("{SKILL_SUBDIR}/{rel}"), content));
    }
    out
}

fn strip_frontmatter(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("---\n") else {
        return text;
    };
    let Some(end) = rest.find("\n---\n") else {
        return text;
    };
    &rest[end + 5..]
}

/// Standalone `.align52/guide.md`, derived from the same `SKILL.md` + `commands_md()`
/// source without broken sibling `references/...` paths.
pub fn guide() -> String {
    let body = strip_frontmatter(SKILL_MD)
        .replace(
            "Decide with `references/when-to-show.md`.",
            "Show plans when there are alternatives, an interface, states, a flow, a schema or an API.",
        )
        .replace(
            "Pick a form in `references/forms.md`.",
            "Pick a visual form (options side by side, flow, schema, or screen states).",
        )
        .replace(
            "(`references/answering.md`)",
            "(`--answer`, `--marks`, `--pick-one`)",
        )
        .replace(
            "More: `references/pieces.md` (pieces, `--on`, `--describes`), `references/answering.md` (`--answer`, `--marks`, `--pick-one`, replies), `references/lifecycle.md` (`read`, `chosen`, `built`, `still-true`, `bin`, `note`), `references/kit.md` (`.align52/kit.css`), `references/runnable-pages.md` (`--run`), `references/commands.md` (all CLI forms).",
            "More: run `align52 help <topic>` (`board`, `when-to-show`, `forms`, `pieces`, `answering`, `lifecycle`, `kit`, `runnable-pages`, `commands`) or `align52 --help`.",
        );
    format!("{body}\n{}", commands_md())
}

/// Plugin root directory for Claude Code (`--plugin-dir <data>/kit`).
pub fn kit_plugin_dir(data: &Path) -> PathBuf {
    data.join(KIT_DIR)
}

/// Skill root directory inside Align52's data folder (`<data>/kit/skills/align52-board`).
pub fn kit_skill_dir(data: &Path) -> PathBuf {
    kit_plugin_dir(data).join(SKILL_SUBDIR)
}

/// Entry file of the unpacked kit inside Align52's data folder.
pub fn kit_skill_path(data: &Path) -> PathBuf {
    kit_skill_dir(data).join("SKILL.md")
}

#[cfg(target_os = "macos")]
fn is_macos_system_alias(path: &Path) -> bool {
    matches!(path.to_str(), Some("/var" | "/tmp" | "/etc"))
}

#[cfg(not(target_os = "macos"))]
fn is_macos_system_alias(_path: &Path) -> bool {
    false
}

/// Returns `true` when `path` or any existing non-system prefix component is a symlink.
fn has_symlink_component(path: &Path) -> bool {
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if is_macos_system_alias(&current) {
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return true;
        }
    }
    false
}

/// Returns `true` when every path component from `root` down to `rel` is free
/// of symlinks (or missing).
fn rel_has_symlink(root: &Path, rel: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() {
            continue;
        }
        current.push(part);
        if let Ok(meta) = std::fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return true;
        }
    }
    false
}

// A fresh kit is reproducible from the executable. Build it under a private
// sibling, then publish the whole tree in one rename. A power loss can cost
// this copy, so startup always verifies the installed bytes before use and
// repairs missing or stale files. No user-authored file uses this fast path.
fn publish_new_kit(data: &Path, kit: &Path) -> std::io::Result<()> {
    use std::{fs, io::Write};
    let stage = tempfile::Builder::new().prefix(".kit-").tempdir_in(data)?;
    for (rel, content) in data_kit_files() {
        let path = stage.path().join(rel);
        fs::create_dir_all(path.parent().expect("kit file has a parent"))?;
        fs::File::create_new(path)?.write_all(content.as_bytes())?;
    }
    fs::rename(stage.path(), kit)
}

/// Unpacks the board kit into `<data>/kit/` at core startup, refreshing stale
/// regular kit files when their bytes differ and refusing any symlinked path.
/// Returns `Ok(Some(plugin_dir))` only when every expected kit file is verified
/// in place.
pub fn install_kit(data: &Path) -> Result<Option<PathBuf>, Error> {
    if has_symlink_component(data) || !data.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Ok(None);
    }
    let kit_root = kit_plugin_dir(data);
    if let Ok(meta) = kit_root.symlink_metadata()
        && (!meta.is_dir() || meta.file_type().is_symlink())
    {
        return Ok(None);
    }
    if kit_root.symlink_metadata().is_err() {
        match publish_new_kit(data, &kit_root) {
            Ok(()) => return Ok(verify_data_kit(data).then_some(kit_root)),
            Err(_) if kit_root.is_dir() => {} // A concurrent install won the rename.
            Err(e) => {
                return Err(Error::new(
                    align52_proto::Code::Failed,
                    format!("Could not install board kit: {e}"),
                ));
            }
        }
    }
    for (rel, content) in data_kit_files() {
        let full_rel = format!("{KIT_DIR}/{rel}");
        if rel_has_symlink(data, &full_rel) {
            return Ok(None);
        }
        let dest = files::path(data, &full_rel)?;
        match dest.symlink_metadata() {
            Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
                if std::fs::read(&dest).ok().as_deref() != Some(content.as_bytes()) {
                    // `<data>/kit` is Align52's own data-folder copy; refresh stale regular files on upgrade.
                    files::atomic(&dest, content.as_bytes())?;
                }
            }
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                files::atomic(&dest, content.as_bytes())?;
            }
            Err(e) => {
                return Err(Error::new(
                    align52_proto::Code::Failed,
                    format!("Could not read project file: {e}"),
                ));
            }
        }
    }
    Ok(verify_data_kit(data).then_some(kit_root))
}

/// Read-only verification that `<data>/kit` exists without symlinks and every
/// expected kit file matches this build's embedded bytes.
pub(crate) fn verify_data_kit(data: &Path) -> bool {
    if has_symlink_component(data) {
        return false;
    }
    let kit_root = kit_plugin_dir(data);
    if !kit_root
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    {
        return false;
    }
    for (rel, expected) in data_kit_files() {
        let full_rel = format!("{KIT_DIR}/{rel}");
        if rel_has_symlink(data, &full_rel) {
            return false;
        }
        let Ok(dest) = files::path(data, &full_rel) else {
            return false;
        };
        let ok = dest.symlink_metadata().is_ok_and(|m| {
            m.is_file() && !m.file_type().is_symlink() && m.len() == expected.len() as u64
        }) && std::fs::read(&dest).ok().as_deref() == Some(expected.as_bytes());
        if !ok {
            return false;
        }
    }
    true
}

/// Read-only verification of `ALIGN52_KIT_DIR` for CLI help/teaching: verifies
/// `dir` has no symlinked components and its `references/forms.md` and
/// `references/kit.md` match this build's embedded bytes.
pub(crate) fn verify_kit_skill_dir(dir: &Path) -> bool {
    if has_symlink_component(dir)
        || !dir
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    {
        return false;
    }
    for (rel, expected) in [
        (
            "references/forms.md",
            include_str!("kit/references/forms.md"),
        ),
        ("references/kit.md", include_str!("kit/references/kit.md")),
    ] {
        if rel_has_symlink(dir, rel) {
            return false;
        }
        let Ok(dest) = files::path(dir, rel) else {
            return false;
        };
        let ok = dest.symlink_metadata().is_ok_and(|m| {
            m.is_file() && !m.file_type().is_symlink() && m.len() == expected.len() as u64
        }) && std::fs::read(&dest).ok().as_deref() == Some(expected.as_bytes());
        if !ok {
            return false;
        }
    }
    true
}

/// Inventory of `<data>/kit` used by `remove.rs` so removal deletes only verified
/// unmodified generated files and empty kit directories, preserving any extra or
/// modified files (review-3 R12).
#[derive(Debug, Default)]
pub(crate) struct DataKitInventory {
    pub exists: bool,
    pub removable_files: Vec<String>,
    pub foreign_or_modified: Vec<String>,
}

pub(crate) fn inspect_data_kit(data: &Path) -> DataKitInventory {
    let mut inv = DataKitInventory::default();
    let kit_root = kit_plugin_dir(data);
    let Ok(meta) = kit_root.symlink_metadata() else {
        return inv;
    };
    inv.exists = true;
    if has_symlink_component(data) || meta.file_type().is_symlink() || !meta.is_dir() {
        inv.foreign_or_modified.push(KIT_DIR.to_owned());
        return inv;
    }
    let expected: BTreeMap<String, String> = data_kit_files()
        .into_iter()
        .map(|(rel, content)| (format!("{KIT_DIR}/{rel}"), content))
        .collect();
    let mut stack = vec![KIT_DIR.to_owned()];
    while let Some(dir_rel) = stack.pop() {
        let Ok(abs) = files::path(data, &dir_rel) else {
            inv.foreign_or_modified.push(dir_rel);
            continue;
        };
        let Ok(entries) = std::fs::read_dir(&abs) else {
            inv.foreign_or_modified.push(dir_rel);
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                inv.foreign_or_modified.push(dir_rel.clone());
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                inv.foreign_or_modified.push(dir_rel.clone());
                continue;
            };
            let rel = format!("{dir_rel}/{name}");
            let Ok(m) = entry.path().symlink_metadata() else {
                inv.foreign_or_modified.push(rel);
                continue;
            };
            if m.file_type().is_symlink() {
                inv.foreign_or_modified.push(rel);
            } else if m.is_dir() {
                stack.push(rel);
            } else if let Some(expected_content) = expected.get(&rel) {
                let matches = m.is_file()
                    && m.len() == expected_content.len() as u64
                    && std::fs::read(entry.path()).ok().as_deref()
                        == Some(expected_content.as_bytes());
                if matches {
                    inv.removable_files.push(rel);
                } else {
                    inv.foreign_or_modified.push(rel);
                }
            } else {
                inv.foreign_or_modified.push(rel);
            }
        }
    }
    inv.removable_files.sort();
    inv.foreign_or_modified.sort();
    inv
}

/// Removes ONLY verified unmodified generated files inside `<data>/kit`, then
/// removes empty kit directories bottom-up, preserving any user-added or
/// modified file untouched (review-3 R12).
pub(crate) fn remove_data_kit_verified(data: &Path) -> DataKitInventory {
    let inv = inspect_data_kit(data);
    if !inv.exists || inv.foreign_or_modified.iter().any(|p| p == KIT_DIR) {
        return inv;
    }
    let expected: BTreeMap<String, String> = data_kit_files()
        .into_iter()
        .map(|(rel, content)| (format!("{KIT_DIR}/{rel}"), content))
        .collect();
    for rel in &inv.removable_files {
        let Some(expected_content) = expected.get(rel) else {
            continue;
        };
        if rel_has_symlink(data, rel) {
            continue;
        }
        let Ok(abs) = files::path(data, rel) else {
            continue;
        };
        let verified = abs.symlink_metadata().is_ok_and(|m| {
            m.is_file() && !m.file_type().is_symlink() && m.len() == expected_content.len() as u64
        }) && std::fs::read(&abs).ok().as_deref()
            == Some(expected_content.as_bytes());
        if verified {
            let _ = std::fs::remove_file(&abs);
        }
    }
    for dir_rel in [
        format!("{KIT_DIR}/{SKILL_SUBDIR}/references/forms"),
        format!("{KIT_DIR}/{SKILL_SUBDIR}/references"),
        format!("{KIT_DIR}/{SKILL_SUBDIR}"),
        format!("{KIT_DIR}/skills"),
        format!("{KIT_DIR}/.claude-plugin"),
        KIT_DIR.to_owned(),
    ] {
        if !rel_has_symlink(data, &dir_rel)
            && let Ok(abs) = files::path(data, &dir_rel)
        {
            let _ = std::fs::remove_dir(abs);
        }
    }
    inspect_data_kit(data)
}

fn sync_file(root: &Path, relative: &str, content: &str) -> Result<(), Error> {
    let dest = files::path(root, relative)?;
    if files::optional(&dest)?.as_deref() == Some(content) {
        return Ok(());
    }
    files::atomic(&dest, content.as_bytes())
}

/// SHA-256 digests of `.align52/guide.md` written by earlier Align52 releases
/// (`v4.0.0`, `v4.0.1`, `v4.0.2`, `4.1.0` preview commits up to `8ad86978`),
/// kept so removal from the machine, sandbox settlement, and worktree
/// housekeeping still recognise untouched earlier guide files.
const HISTORICAL_GUIDE_MD_SHA256: &[&str] = &[
    "f20e265960b0394119d0a081de711b0c15c780631f656de8eb074132109fb439", // v4.0.0
    "afbe8a2d91803fea94718724c2f6e78ac0540c4890e79c0fde985dcdd5794400", // v4.0.1
    "58f13d320f9350b71383b7dd8095e3a3d202688257c83636ec7463a354d020be", // v4.0.2
    "daef62f986fbad1a3187acd257c01b3244e9b3160a8479ec1a599506411afbfd", // 9d1de4ff
    "25f61157aad8c2c0bc7eec1b273c27915d91f96c6a150c63fb98119009979121", // 4f6c6985
    "3d598429ed5ef3e585e773045e2fc0c59b20e5e081cd8f665a018aa2765b30eb", // 27a9de2b
    "7a2d8d8778740e92396657e3351712f8db7e781164d804e90e15b31920b932a7", // 8ad86978
];

/// SHA-256 digest of `.align52/kit.css` shipped in `v4.0.1` and `v4.0.2`.
const HISTORICAL_KIT_CSS_SHA256: &[&str] = &[
    "c95d7f7324ff9c2f10114a9575c82f04ed3f8f7bf97da36e2d16e8f7ad7ee8cb", // v4.0.1, v4.0.2
];

const V4_0_0_GITIGNORE: &str =
    "# align52:guide\n/.gitignore\n/guide.md\n/guide/\n# /align52:guide\n";

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

/// Writes `.align52/.gitignore` and `.align52/kit.css` into a project.
/// Never writes, modifies, or deletes `.align52/guide.md`.
pub fn install(root: &Path) -> Result<(), Error> {
    ignore(root)?;
    sync_file(root, ".align52/kit.css", kit_css())
}

// Also called before a first write without a terminal, and for boards already
// present when the service opens the project. Never stage or untrack a file.
pub(crate) fn protect_board(root: &Path) -> Result<(), Error> {
    if root.ancestors().any(|dir| dir.join(".git").exists()) {
        ignore(root)?;
    }
    Ok(())
}

fn ignore(root: &Path) -> Result<(), Error> {
    use crate::plan::pages::git;
    const IGNORE: &str = ".align52/.gitignore";
    if root.ancestors().any(|dir| dir.join(".git").exists())
        && let Some(paths) = git(root, &["ls-files", "-z", "--", IGNORE, files::DIR])
    {
        let tracked = paths.split(|b| *b == 0).filter(|s| !s.is_empty());
        if tracked.clone().any(|p| p.starts_with(b".align52/project/")) {
            static WARNED: std::sync::Mutex<std::collections::BTreeSet<PathBuf>> =
                std::sync::Mutex::new(std::collections::BTreeSet::new());
            if WARNED.lock().unwrap().insert(root.to_owned()) {
                crate::serve::say(format_args!(
                    "Git already tracks board files in {}. They remain tracked.",
                    root.display()
                ));
            }
            if tracked.clone().any(|p| p == IGNORE.as_bytes()) {
                return Ok(());
            }
            // Keep the guide and kit's existing rules. The board remains tracked.
            if !root.join(IGNORE).exists() {
                files::managed(
                    root,
                    IGNORE,
                    GITIGNORE_START,
                    GITIGNORE_END,
                    Some(GITIGNORE_BODY.trim_end_matches("\n/project/*").to_owned()),
                )?;
            }
            return Ok(());
        }
        if tracked.clone().any(|p| p == IGNORE.as_bytes()) {
            // A linked worktree shares its repository's local exclusions.
            let value = |flag| {
                git(root, &["rev-parse", flag])
                    .and_then(|b| String::from_utf8(b).ok())
                    .map(|s| s.trim_end().to_owned())
                    .ok_or_else(|| {
                        Error::new(align52_proto::Code::Failed, "Cannot locate Git exclusions.")
                    })
            };
            let dir = root.join(value("--git-common-dir")?);
            let prefix = value("--show-prefix")?;
            let mut escaped = String::new();
            for c in prefix.chars() {
                if c.is_control() {
                    return Err(Error::new(
                        align52_proto::Code::Failed,
                        "Invalid Git prefix.",
                    ));
                }
                if matches!(c, '*' | '?' | '[' | '\\') {
                    escaped.push('\\');
                }
                escaped.push(c);
            }
            let tag = format!("align52:board:{}", sha256_hex(prefix.as_bytes()));
            let rules = ["project/*", "kit.css", "guide/", "guide.md"]
                .map(|p| format!("/{escaped}.align52/{p}"))
                .join("\n");
            return files::managed(
                &dir,
                "info/exclude",
                &format!("# {tag}"),
                &format!("# /{tag}"),
                Some(rules),
            );
        }
    }
    files::managed(
        root,
        IGNORE,
        GITIGNORE_START,
        GITIGNORE_END,
        Some(GITIGNORE_BODY.into()),
    )
}

/// Git may collapse a whole ignored directory to one status entry. Only exact
/// generated stylesheet, gitignore, or earlier-release `guide.md` bytes are
/// disposable. A person's extra file, edit or symlink keeps the checkout.
pub(crate) fn generated(root: &Path, relative: &str) -> bool {
    let relative = relative.trim_end_matches('/');
    if !matches!(
        relative,
        ".align52" | ".align52/guide.md" | ".align52/kit.css" | ".align52/.gitignore"
    ) {
        return false;
    }
    let Ok(path) = files::path(root, relative) else {
        return false;
    };
    if relative == ".align52" {
        if !(generated(root, ".align52/kit.css") || generated(root, ".align52/guide.md")) {
            return false;
        }
        return path
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
            && std::fs::read_dir(path).is_ok_and(|mut entries| {
                entries.all(|entry| {
                    entry
                        .ok()
                        .and_then(|e| e.file_name().into_string().ok())
                        .is_some_and(|name| generated(root, &format!("{relative}/{name}")))
                })
            });
    }
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 64 * 1024 {
        return false;
    }
    let Ok(bytes) = std::fs::read(&path) else {
        return false;
    };
    match relative {
        ".align52/guide.md" => {
            bytes == guide().as_bytes()
                || HISTORICAL_GUIDE_MD_SHA256.contains(&sha256_hex(&bytes).as_str())
        }
        ".align52/kit.css" => {
            bytes == kit_css().as_bytes()
                || HISTORICAL_KIT_CSS_SHA256.contains(&sha256_hex(&bytes).as_str())
        }
        ".align52/.gitignore" => {
            let expected = format!("{GITIGNORE_START}\n{GITIGNORE_BODY}\n{GITIGNORE_END}\n");
            bytes == expected.as_bytes()
                || bytes == V4_0_0_GITIGNORE.as_bytes()
                || bytes == expected.replace("/project/*\n", "").as_bytes()
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_untracked_boards_are_excluded_and_tracked_ignore_files_stay_intact() {
        use crate::plan::pages::git;
        for tracked in ["none", "board", "ignore"] {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path();
            git(root, &["init", "-q"]).unwrap();
            let page = ".align52/project/pages/index.json";
            std::fs::create_dir_all(root.join(".align52/project/pages")).unwrap();
            std::fs::write(root.join(page), "{}").unwrap();
            let ignore = root.join(".align52/.gitignore");
            std::fs::write(&ignore, "/mine\n").unwrap();
            if tracked != "none" {
                git(
                    root,
                    &[
                        "add",
                        "-f",
                        "--",
                        if tracked == "board" {
                            page
                        } else {
                            ".align52/.gitignore"
                        },
                    ],
                )
                .unwrap();
            }
            let before = git(root, &["ls-files", "-s"]).unwrap();
            for _ in 0..2 {
                install(root).unwrap();
            }
            assert_eq!(git(root, &["ls-files", "-s"]).unwrap(), before);
            assert_eq!(
                git(root, &["check-ignore", "--", page]).is_some(),
                tracked != "board"
            );
            assert_eq!(std::fs::read_to_string(root.join(page)).unwrap(), "{}");
            let text = std::fs::read_to_string(ignore).unwrap();
            assert!(text.starts_with("/mine\n"));
            if tracked != "none" {
                assert_eq!(text, "/mine\n");
            }
            assert!(!root.join(".gitignore").exists());
        }
    }

    #[test]
    fn published_pages_and_help_share_the_parser_vocabulary() {
        let folder = align52_test_folder::root();
        install(&folder).unwrap();
        assert!(
            !folder.join(".align52/guide.md").exists(),
            "install must not write .align52/guide.md into a project"
        );
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/kit.css")).unwrap(),
            kit_css()
        );
        assert!(
            !folder.join(".align52/guide").exists(),
            "no kit copy should be written into the project"
        );
        assert!(!kit_css().contains("url("));
        assert!(!kit_css().contains("@import"));
        assert!(generated(&folder, ".align52/"));
        std::fs::write(folder.join(".align52/kit.css"), "/* old */").unwrap();
        assert!(!generated(&folder, ".align52/"));
        install(&folder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/kit.css")).unwrap(),
            kit_css()
        );
        assert!(!folder.join(".align52/guide.md").exists());
        assert!(generated(&folder, ".align52/"));
        // An existing edited .align52/guide.md is untouched by install and keeps `.align52/` non-disposable.
        std::fs::write(folder.join(".align52/guide.md"), "# personal notes").unwrap();
        install(&folder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/guide.md")).unwrap(),
            "# personal notes"
        );
        assert!(!generated(&folder, ".align52/"));
        std::fs::remove_file(folder.join(".align52/guide.md")).unwrap();
        std::fs::write(folder.join(".align52/mine.md"), "Keep this").unwrap();
        assert!(!generated(&folder, ".align52/"));
    }

    #[test]
    fn data_kit_unpacks_once_verifies_and_cli_help_topics_share_one_source() {
        let dir = align52_test_folder::root();
        let data = dir.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let plugin = install_kit(&data).unwrap().expect("data kit installed");
        assert_eq!(plugin, kit_plugin_dir(&data));
        assert!(verify_data_kit(&data));
        assert!(verify_kit_skill_dir(&kit_skill_dir(&data)));
        assert!(plugin.join(".claude-plugin/plugin.json").is_file());

        // Second install is idempotent and does not replace unchanged files (inode stays identical on Unix).
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let ino_before = std::fs::metadata(kit_skill_path(&data)).unwrap().ino();
            assert_eq!(install_kit(&data).unwrap(), Some(plugin.clone()));
            let ino_after = std::fs::metadata(kit_skill_path(&data)).unwrap().ino();
            assert_eq!(
                ino_before, ino_after,
                "install_kit must not rewrite unchanged kit files"
            );
        }

        let skill = std::fs::read_to_string(kit_skill_path(&data)).unwrap();
        assert!(
            skill.contains("A note is for what is still open on a page and ends with the build.")
        );
        assert!(skill.contains("Do not record who decided what and when: a built page says what is, not what must stay."));
        for topic in HELP_TOPICS {
            let text = help_topic(topic).unwrap_or_else(|| panic!("missing topic {topic}"));
            assert!(!text.trim().is_empty(), "empty topic {topic}");
        }
        // Embedded help matches the unpacked data-kit files byte for byte.
        assert_eq!(
            help_topic("forms").unwrap(),
            std::fs::read_to_string(kit_skill_dir(&data).join("references/forms.md")).unwrap()
        );
        assert_eq!(
            help_topic("answering").unwrap(),
            std::fs::read_to_string(kit_skill_dir(&data).join("references/answering.md")).unwrap()
        );
        assert_eq!(
            help_topic("commands").unwrap(),
            std::fs::read_to_string(kit_skill_dir(&data).join("references/commands.md")).unwrap()
        );

        // Symlink replacing a kit file is refused without writing through it.
        #[cfg(unix)]
        {
            let target = dir.join("outside-target.md");
            std::fs::write(&target, "DO NOT OVERWRITE\n").unwrap();
            let skill_file = kit_skill_path(&data);
            std::fs::remove_file(&skill_file).unwrap();
            std::os::unix::fs::symlink(&target, &skill_file).unwrap();
            assert_eq!(install_kit(&data).unwrap(), None);
            assert!(!verify_data_kit(&data));
            assert_eq!(
                std::fs::read_to_string(&target).unwrap(),
                "DO NOT OVERWRITE\n"
            );
        }
    }

    #[test]
    fn incomplete_kit_is_repaired_before_it_can_be_used() {
        let data = tempfile::tempdir().unwrap();
        let data = data.path();
        let interrupted = data.join(".kit-unpublished");
        std::fs::create_dir(&interrupted).unwrap();
        assert!(!verify_data_kit(data));
        let kit = install_kit(data).unwrap().unwrap();
        assert!(verify_data_kit(data));
        std::fs::remove_file(kit_skill_path(data)).unwrap();
        std::fs::write(kit.join(PLUGIN_MANIFEST_REL), b"partial").unwrap();
        assert!(!verify_data_kit(data));
        assert_eq!(install_kit(data).unwrap(), Some(kit));
        assert!(verify_data_kit(data));
        assert!(interrupted.exists());
    }

    #[test]
    fn data_kit_removal_preserves_user_files_and_modified_kit_files() {
        let dir = align52_test_folder::root();
        let data = dir.join("data");
        std::fs::create_dir_all(&data).unwrap();
        install_kit(&data).unwrap().unwrap();
        let extra = kit_plugin_dir(&data).join("my-extra.txt");
        std::fs::write(&extra, "keep me").unwrap();
        // Also modify a RECOGNIZED kit file at its expected path (review-4 weak-test repair).
        let modified_kit_file = kit_skill_dir(&data).join("references/kit.md");
        std::fs::write(&modified_kit_file, "my personal kit notes\n").unwrap();

        let after = remove_data_kit_verified(&data);
        assert!(after.exists);
        assert_eq!(std::fs::read_to_string(&extra).unwrap(), "keep me");
        assert_eq!(
            std::fs::read_to_string(&modified_kit_file).unwrap(),
            "my personal kit notes\n",
            "modified recognized kit file must be preserved byte for byte"
        );
        // Unmodified generated kit files were removed individually.
        assert!(!kit_skill_path(&data).exists());
        assert!(!kit_skill_dir(&data).join("references/forms.md").exists());

        std::fs::remove_file(&extra).unwrap();
        std::fs::remove_file(&modified_kit_file).unwrap();
        let final_inv = remove_data_kit_verified(&data);
        assert!(!final_inv.exists);
        assert!(!kit_plugin_dir(&data).exists());
    }

    #[test]
    fn r6_item_8_generated_recognizes_historical_guide_md_and_clean_4_1_dot_align52() {
        let folder = align52_test_folder::root();
        // 1. Clean 4.1 install writes only kit.css & .gitignore, no guide.md, and is recognized.
        install(&folder).unwrap();
        assert!(!folder.join(".align52/guide.md").exists());
        assert!(generated(&folder, ".align52"));
        assert!(generated(&folder, ".align52/kit.css"));
        assert!(generated(&folder, ".align52/.gitignore"));

        // 2. Exact authentic v4.0.0 `.align52/guide.md` and `.align52/.gitignore` are recognized.
        let v4_0_0_guide = "# Align52 pages\n\n```text\nalign52 show <file> [--in <area>] [--as <name>] [--title \"…\"] [--on <name>] [--describes <path[:symbol]>]… [--pieces a,b,c]\nalign52 built <name>\nalign52 read [<name>]\nalign52 still-true <name>\n```\n";
        std::fs::write(folder.join(".align52/guide.md"), v4_0_0_guide).unwrap();
        assert!(generated(&folder, ".align52/guide.md"));
        assert!(generated(&folder, ".align52"));

        // 3. One-byte edit to legacy guide.md is rejected (never disposable).
        std::fs::write(
            folder.join(".align52/guide.md"),
            format!("{v4_0_0_guide}\n"),
        )
        .unwrap();
        assert!(!generated(&folder, ".align52/guide.md"));
        assert!(!generated(&folder, ".align52"));

        // 4. v4.0.0-only folder (no kit.css, only v4.0.0 guide.md + v4.0.0 .gitignore) is recognized.
        let legacy = align52_test_folder::root();
        std::fs::create_dir_all(legacy.join(".align52")).unwrap();
        std::fs::write(legacy.join(".align52/guide.md"), v4_0_0_guide).unwrap();
        std::fs::write(legacy.join(".align52/.gitignore"), V4_0_0_GITIGNORE).unwrap();
        assert!(generated(&legacy, ".align52"));
    }
}
