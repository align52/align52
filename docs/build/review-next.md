# Package "next" join notes, 4 December 2026

Joined `build/rv-rows` (`f4bdd3b7`, `23e06746`), `build/rv-path` (`ffd43c0a`), and the follow-up `build/same-page` commit (`3810d8bf`) onto `build/rv-next` (started from `1ec13574`), preserving all `build/same-page` repairs (`f24b9733`), the wide List rows and picture tiles (`PartEntries`), and the unified left breadcrumb path view menu without the old right-side view row or `PartViewSwitch`.

## Merge conflicts and resolutions

1. **`git merge build/rv-rows` -> `scripts/outline-check.cjs`**
   - *Way-back on the List*: kept the `f24b9733` repair selector `.row-keys .take-back` (which still matches `PlanRow` inside `PartEntries`) and `wayBackGoes` on `.view-foot`.
   - *Way-back in the timer part view*: kept `build/rv-rows`'s `.point-select` (replacing `.challenge-words`, since Open points now render inside `PartEntries`) paired with `f24b9733`'s `.part-foot .way-back`.

2. **`git merge build/rv-path` -> `scripts/outline-check.cjs`**
   - *Opening the timer part's List*: replaced `.part-view-switch` with `require('./part-list.cjs')(page)` from `build/rv-path` while keeping all `build/rv-rows` assertions for unified wide tiles / narrow rows and plain-group heading alignment.
   - *Post-merge width check for Rules*: updated the unconflicted hunk added by `23e06746` from `navigation[name="Plan view"] -> Rules` and `.project-page article` to `chooseView('Rules')` and `.project-rules .view-body` (since `build/rv-path` removed the right-side `Plan view` navigation and moved Rules' 980 px reading column onto `.project-rules .view-body`).

3. **`git merge build/rv-path` -> `scripts/part-canvas-check.cjs`**
   - Kept `require('./part-list.cjs').chooseView(page, 'List', { keyboard: true })` from `build/rv-path` together with `build/rv-rows`'s unified `.part-entries-shell` assertions (`Proofs`, `Diagrams`, `Mockups`, `.entry-cell-media`, and `Show on board`).

4. **`git merge build/rv-path` -> `scripts/two-drawings-check.cjs`**
   - Kept `chooseView(page, 'List')` and `chooseView(page, 'Canvas', { keyboard: true })` from `build/rv-path` together with `build/rv-rows`'s `.list-entry-row[data-board=...]` assertions.

5. **`git merge build/same-page` (`3810d8bf`)**
   - Merged cleanly with no conflicts (`.github/workflows/verify-and-publish.yml`, `core/tests/state.rs`, `scripts/story-check.cjs`).

## Repairs beyond the merges

- **`ui/src/workspace/list-entries.css`**:
  - Replaced 11 literal pixel measure values (`padding`, `border-radius`, `gap`, `column-gap`, `margin-top`) with component-local custom properties (`--entry-row-pad`, `--entry-media-radius`, `--entry-meta-gap`, `--entry-tile-gap`, `--entry-tile-top`, `--entry-tile-bottom`, `--entry-tile-col-gap`, `--entry-tile-sentence-top`) so `scripts/value-check.cjs` passes without changing computed pixels.
  - Fixed `.entry-editor` and `[data-group-draft]` left padding in plain groups to `calc(var(--entry-plain-inset) - var(--sp2))` so edited text inside the padded input/textarea aligns pixel-for-pixel with the row sentence (matching `--entry-editor-inset` in `tokens.css`).
- **`scripts/unknown-kinds-check.cjs`**:
  - Updated line 50 for `build/rv-rows`'s `EntryMakerCell`, which renders the visible agent name (`nova`) beside a decorative `WriterMark` (`label={false}`) instead of an icon-only `img` labelled `Written by nova`: now asserts both `.entry-maker .author-mark` and `/nova/i` text in `.entry-maker`.
- **`scripts/project-surface-check.cjs`**:
  - Updated the part List flow check (lines 228–239) for `build/rv-rows`'s unified `PartEntries`: expands the `Steps` region (`region[name="Steps"]`), selects the converted entry row `[data-element=...] .plan-line`, verifies Codex attribution and absence of proposals, and asserts `Escape` deselects it (`.row-keys` detaches) rather than querying the removed `.part-flow` / `.flow-node`.
- **`scripts/part-view-check.cjs`**:
  - Updated the Part List steps section checks for `build/rv-rows`'s unified `PartEntries`: targets `section.part-section[aria-label="Steps"]`, expands it, walks rows with `ArrowDown` / `ArrowUp`, uses `Add a step after Start timer` / `.row-insert` (replacing `.part-flow` / `.flow-arrow`), checks plain-group sentence alignment across `.plan-line.list-entry-plain .sentence` (visual groups like `Diagrams` keep the 76 px leading cell), and checks Codex attribution via `.entry-maker[title="Codex"]` (and visible text at widths >= 720 px, since `.entry-maker-name` intentionally hides below 420 px container width).
- **`scripts/project-picture-check.cjs`**:
  - Updated lines 744–752 (run by `scripts/render-site.cjs`) for `build/rv-path` (`.path-heading .path-up`) and `build/rv-rows` (draw-back picture now stands in `.part-entries-shell .part-section[aria-label="Mockups"]` rather than the removed `.part-face[data-view="states"]`, and `Flow` became `Steps`).
- **Site refresh (`site/app/SOURCE`, `site/app/planes/*`, `site/app/window/*`, `site/assets/product/*`, `site/index.html`)**:
  - Re-rendered via `node scripts/render-site.cjs` after the UI build; `scripts/landing-pictures.cjs` needed no changes and the landing photograph layer count stayed at 9 (`scripts/story-check.cjs` passed unchanged).

## Verification

- `cd ui && npm run check && npm test && npm run build`: exit 0 (141/141 tests, Vite build clean).
- `cargo build --manifest-path core/Cargo.toml --offline --features fixtures --bin align52 -j 4`: exit 0.
- Static & workflow checks: `value-check.cjs` (0), `motion-check.cjs` (0), `type-check.cjs` (0), `workflows-test.rb` (0), `git diff --check` (0).
- All 23 page checks passed (exit 0) in both Chromium and WebKit: `outline-check`, `part-canvas-check`, `tools-check`, `two-drawings-check`, `part-view-check`, `rows-check`, `rules-check`, `record-check`, `document-check`, `depth-check`, `one-entry-check`, `proof-check`, `statistics-check`, `same-page-check`, `arrivals-check`, `project-surface-check`, `unknown-kinds-check`, `look-project-check`, `frames-check`, `window-join-check`, `keys-check`, `board-check`, `terminal-controls-check`.
- Site checks: `render-site.cjs` (0), `verify-pages.cjs --fresh --stamp` (0, PASS), `build-site.py` (0), `guide-check.cjs` (0, 17/17), `verify-pages.cjs` (0, PASS in Chromium and WebKit), `story-check.cjs` (0, PASS in Chromium and WebKit); inspected `site/app/planes/board-medium.png` and `site/app/planes/part-medium.png`.
- Captured and inspected five 2x WebKit screenshots at 1440 px (`list-project-surface-1440.png`, `list-core-1440.png`, `part-core-list-1440.png`, `board-view-menu-1440.png`, `document-1440.png`): path sits at top left in all five with no right-side view row, and both Lists use the full 1344 px content width (5 mockup tiles across on Project surface; plain heading-aligned rows on Core).

## Follow-up join (`build/same-page` at `a2572b10`)
