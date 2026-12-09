//! The project command index, page stylesheet and example pieces agents can read.
use crate::plan::files;
use crate::roles::pages::{BIN, BUILT, READ, SHOW, STILL, VISUAL};
use align52_proto::Error;
use std::path::Path;

pub const KIT_CSS: &str = include_str!("page-kit.css");
const GITIGNORE_BODY: &str = "/.gitignore\n/guide.md\n/guide/\n/kit.css";

pub fn guide() -> String {
    format!(
        r#"# Align52 pages

```text
{SHOW}
{BUILT}
{READ}
{STILL}
{BIN}
```

{VISUAL}

## HTML kit (`.align52/kit.css`)

Link `<link rel="stylesheet" href=".align52/kit.css">` in `<head>` (or `kit.css` / `../.align52/kit.css`). Align52 attaches `kit.css` automatically when you run `align52 show` — do not copy it. No JS or external requests are needed. Mark selectable pieces with `data-piece="name"`.

### Section, reason line and dither band

```html
<section data-piece="overview">
  <h2>Section heading</h2>
  <p class="why">One line for the reason.</p>
  <div class="band"></div>
</section>
```

### Option cards (`.chosen`, criteria and pips)

```html
<div class="opts">
  <div class="opt chosen">
    <h3>Option A<span class="tag">CHOSEN</span></h3>
    <dl class="crit">
      <dt>Criterion</dt><dd><span class="pip ok"></span>Exact with no extra state</dd>
      <dt>Cost</dt><dd><span class="pip warn"></span>One lookup per day</dd>
    </dl>
  </div>
  <div class="opt">
    <h3>Option B</h3>
    <dl class="crit">
      <dt>Criterion</dt><dd><span class="pip no"></span>Drifts on edits</dd>
      <dt>Cost</dt><dd><span class="pip ok"></span>Constant</dd>
    </dl>
  </div>
</div>
```

### Case grid and day boxes

```html
<table class="cases">
  <thead><tr><th>Case</th><th class="chosen">Pending today</th><th>Strict</th></tr></thead>
  <tbody>
    <tr>
      <td>After 3-day streak
        <div class="days"><i class="day on">✓</i><i class="day on">✓</i><i class="day on">✓</i><i class="day today"></i></div>
      </td>
      <td class="chosen"><span class="num">3</span></td>
      <td><span class="num warn">0</span><small>jumps to 4</small></td>
    </tr>
  </tbody>
</table>
```

### Flow of steps

```html
<div class="flow">
  <div class="step"><b>1</b>Collect dates</div>
  <div class="arrow">→</div>
  <div class="step loop"><b>2 REPEATS</b>Count backward while present</div>
  <div class="arrow">→</div>
  <div class="step"><b>3</b>Return count</div>
</div>
```

### Schema entities with links

```html
<div class="schema">
  <div class="entity"><h4>Store</h4><div>habits<span>Habit[]</span></div></div>
  <div class="link">habits<br>→</div>
  <div class="entity"><h4>Habit</h4><div>id<span>HabitId</span></div><div>name<span>string</span></div></div>
</div>
```

### Device frame and screen states

```html
<div class="states">
  <figure>
    <div class="phone">
      <h5>Monday 7 Dec</h5>
      <div class="sub">1 of 2 done</div>
      <div class="row">Stretch<span class="meta">12 days</span><span class="chk"></span></div>
      <div class="row done">Walk<span class="meta">31 days</span><span class="chk on">✓</span></div>
    </div>
    <figcaption>Today's list</figcaption>
  </figure>
</div>
```
"#
    )
}

fn sync_file(root: &Path, relative: &str, content: &str) -> Result<(), Error> {
    let dest = files::path(root, relative)?;
    if files::optional(&dest)?.as_deref() == Some(content) {
        return Ok(());
    }
    files::atomic(&dest, content.as_bytes())
}

pub fn install(root: &Path) -> Result<(), Error> {
    files::managed(
        root,
        ".align52/.gitignore",
        "# align52:guide",
        "# /align52:guide",
        Some(GITIGNORE_BODY.into()),
    )?;
    sync_file(root, ".align52/guide.md", &guide())?;
    sync_file(root, ".align52/kit.css", KIT_CSS)
}

/// Git may collapse a whole ignored directory to one status entry. Only the exact
/// generated guide and kit bytes are disposable. A person's extra file, edit or symlink keeps the checkout.
pub(crate) fn generated(root: &Path, relative: &str) -> bool {
    let relative = relative.trim_end_matches('/');
    if !matches!(
        relative,
        ".align52"
            | ".align52/guide"
            | ".align52/guide.md"
            | ".align52/kit.css"
            | ".align52/.gitignore"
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
        ".align52/guide.md" => guide(),
        ".align52/kit.css" => KIT_CSS.into(),
        ".align52/.gitignore" => {
            format!("# align52:guide\n{GITIGNORE_BODY}\n# /align52:guide\n")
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
            guide()
        );
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/kit.css")).unwrap(),
            KIT_CSS
        );
        assert!(!KIT_CSS.contains("url("));
        assert!(!KIT_CSS.contains("@import"));
        assert!(generated(&folder, ".align52/"));
        // Stale managed files are refreshed on upgrade.
        std::fs::write(folder.join(".align52/kit.css"), "/* old */").unwrap();
        std::fs::write(folder.join(".align52/guide.md"), "# old").unwrap();
        assert!(!generated(&folder, ".align52/"));
        install(&folder).unwrap();
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/kit.css")).unwrap(),
            KIT_CSS
        );
        assert_eq!(
            std::fs::read_to_string(folder.join(".align52/guide.md")).unwrap(),
            guide()
        );
        assert!(generated(&folder, ".align52/"));
        std::fs::write(folder.join(".align52/mine.md"), "Keep this").unwrap();
        assert!(!generated(&folder, ".align52/"));
    }
}
