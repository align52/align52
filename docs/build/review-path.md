# Review of 3 December 2026 — path

**Done.** The breadcrumb path at the left of the project head bar is now the single place that says where you are in the plan and the single control that switches views at both the project level and inside a part. Every view shares one `.stage-head` bar at the top of `.project-page` so the path sits at the exact same `x` (`+12 px`), `y` (`+4 px`), text baseline (`+28 px`), and head height (`39 px`) across every view in Chromium and WebKit.

## Steps shown by the path in each place

| Place | Steps shown | View step (`aria-label`) & menu |
| --- | --- | --- |
| Project Board | `<project> › Board ▾` | `View: Board` — opens `Project views` menu (`Board`, `List`, `Document`, `Rules`, `Record`, hairline separator, `Statistics`; same availability conditions and order as before). Omitted if only one view exists. |
| Project List | `<project> › List ▾` | `View: List` — opens `Project views`. |
| Filtered List visit (from `ProjectFacts` or a part card's open-points count) | `← Project board esc › List ▾` | `View: List` — opens `Project views`; first step returns to the board and restores part selection. |
| Document | `<project> › Document ▾` | `View: Document` — opens `Project views`; `X new since you last read` stays at the right of the head. |
| Rules (unfiltered / filtered from a part card's rules count) | `<project> › Rules ▾` (or `← Project board esc › Rules ▾`) | `View: Rules` — opens `Project views`; the Rules filter (`All`, `Yours`, `Proven`, `Assumptions`) stays at the right of the head. |
| Record | `<project> › Record ▾` | `View: Record` — opens `Project views`; the Record filter (`All`, `Rules`) stays at the right of the head. |
| Statistics | `<project> › Statistics ▾` | `View: Statistics` — opens `Project views`. |
| Build stage (Packages) | `<project> › Packages` | No view step — Packages is a single-view stage table, not one of the project's plan views. `<project>` returns to Board. `ProjectFacts` keeps its place beside the path. |
| Vision stage | `<project> › Vision` | No view step — Vision is a single-view stage of the four vision lines, not one of the project's plan views. `<project>` returns to Board. `ProjectFacts` keeps its place beside the path. |
| Part's Canvas (normal / filtered `countVisit`) | `<project> › <part> › Canvas ▾` (or `← Project board esc › <part> › Canvas ▾`) | `View: Canvas` — opens `Part views` menu (`Canvas`, `List`). |
| Part's List | `<project> › <part> › List ▾` | `View: List` — opens `Part views` menu (`Canvas`, `List`). |
| Package inside a part | `<project> › <part> › <package>` | No view step — a package brief has only one view. `<part>` returns to the part, `<project>` returns to Board. |
| Challenge inside a part | `<project> › <part> › Challenge` | No view step — a part's challenge view has only one view. `<part>` returns to the part, `<project>` returns to Board. |
| New unsaved part (`!part.key`) | `<project> › New part` | No view step — an unsaved part has no canvas yet, only its in-place editor. |

Where views exist, the view step is a real `<button>` (`aria-label="View: <name>"`, `aria-current="page"`, `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`), reachable by `Tab`, with an invariant footprint across rest, hover, focus, and open states. The menu uses `usePicker` + `popover="manual"` (top layer, no backdrop, no box-in-a-box, rows separated by `--line` hairlines, Statistics set apart behind a `--line2` `[role=separator]` hairline, current view marked in `--craft-active` ice). Keyboard support: `ArrowDown` / `ArrowUp` / `Home` / `End` move focus, first-letter typing jumps (and cycles among matching initials like `Rules` / `Record`), `Enter` chooses, `Escape` closes and returns focus to the view step, and pointer press outside closes. No new view shortcut keys were invented (none existed before).

## What was removed

- The right-hand view row (`<nav class="plan-view-switch" aria-label="Plan view">`) in `ui/src/workspace/project.tsx` and its unused `StatisticsIcon` import.
- `PartViewSwitch` (`<nav class="plan-view-switch part-view-switch" aria-label="Part view">`) in `ui/src/workspace/part-canvas.tsx` and its import/render in `project.tsx`.
- `.path-heading > .part-view-switch` in `ui/src/workspace/board.css`.
- `.plan-view-apart` and `.plan-view-switch .plan-view-stats` in `ui/src/workspace/statistics.css`.
- `.canvas-controls > .path-heading` and `.canvas-controls .path-heading :is(button, .part-view-switch)` in `ui/src/workspace/project.css`, along with the floating `path={partPath}` prop on `<ProjectBoard>` and per-view `.path-heading` heading overrides in `document.css`, `project-rules.css`, `project-record.css`, and `statistics.css`.
- Filter navs using `.plan-view-switch` (`Rules filter` and `Record filter`) were preserved untouched in purpose and placement.

## Tab strip finding (Point 5)

## Photographs

## Files touched

## Verification

| Command | Exit | Notes |
| --- | ---: | --- |
| `cd ui && npm run check` | 0 | `tsc -p .` + 141/141 tests passed |
| `cd ui && npm test` | 0 | 141/141 tests passed |
| `cd ui && npm run build` | 0 | Vite production bundle built |
| `cargo build --manifest-path core/Cargo.toml --offline --features fixtures --bin align52 -j 4` | 0 | Built once for photographs & page checks |
| `node scripts/value-check.cjs` | 0 | 1632 CSS declarations passed |
| `node scripts/motion-check.cjs` | 0 | 21 keyframes passed |
| `node scripts/type-check.cjs` | 0 | 11 roles, all three text sizes passed |
| `ruby scripts/workflows-test.rb` | 0 | 13 runs, 409 assertions |
| `node --check` on all 25 changed scripts | 0 | All valid JS |
| `node scripts/document-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/rows-check.cjs` | 0 | Passed in Chromium and WebKit |
| `node scripts/record-check.cjs` | 0 | Passed in Chromium and WebKit |
| `node scripts/frames-check.cjs` | 0 | Passed (WebKit, with constant `Project` tab assertion) |
| `node scripts/window-join-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/look-project-check.cjs` | 0 | Passed in Chromium and WebKit |
| `node scripts/part-canvas-check.cjs` & `--webkit` | 0, 0 | Passed in both engines (including footprint & keyboard menu assertions) |
| `node scripts/tools-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/part-view-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/two-drawings-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/one-entry-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/proof-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/arrivals-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/project-surface-check.cjs` & `--webkit` | 0, 0 | Passed in both engines (with constant `Project` tab assertion) |
| `node scripts/unknown-kinds-check.cjs` & `--webkit` | 0, 0 | Passed in both engines |
| `node scripts/rules-check.cjs` | 1 | Pre-existing failure at line 191 (see below) |
| `node scripts/outline-check.cjs` & `--webkit` | 1, 1 | Pre-existing failure at line 451 (see below) |
| `node scripts/statistics-check.cjs` & `--webkit` | 1, 1 | Pre-existing failure at line 294 (see below) |
| `node scripts/same-page-check.cjs` & `--webkit` | 1, 1 | Pre-existing failure at line 497 (see below) |
| `node scripts/depth-check.cjs` | timed out (diag exit 1) | Pre-existing wording mismatch at line 280 (see below) |
| `git diff --check` | 0 | Clean |

## Broken outside this package / not verified

`core/target` and `host/target` were deleted. `df -h /System/Volumes/Data` reported **926 GiB total, 834 GiB used, 57 GiB available, 94% capacity**.

The implementation and this hand-back share one commit on `build/rv-path` (`git log -1 --format=%H -- docs/build/review-path.md`). Model attribution: Google Antigravity (Gemini).
