# Review of 3 December 2026 — joined

All checks in the table below ran on `build/same-page` commit `49cdfd594f9e2e77b0b493c7447b7b76e0f7e834` (which includes `repair`, `green`, `wire`, `limits`, `session`, `later`, `tab`, `typed`, `agents`, `starting`, and the Statistics limits update) plus the repairs in this commit on `build/rv-joined`.

## Failed jobs of GitHub run 47233781330

### 1. Board and real-core page checks (`144707653289`)

- **`flat-check` → `board-check` (Chromium)**:
  - **Proven cause**: Package `repair` (item G) changed part cards from `role="button" aria-pressed="true"` to `role="group" aria-current="true"` with an inner `Open <part>` button, so `board-check.cjs:121` clicked the inner Open button and navigated away from the project board before checking `ariaPressed` on the vanished card.
  - **Repair**: Updated `scripts/board-check.cjs` to click `.part-card` directly and assert `aria-current="true"`.
- **`board-hands-check` (WebKit, `drag 5 lands in its rectangle`)**:
  - **Proven cause**: `.project-board` used `overflow: hidden` (a scroll container) even while `showOnBoard` ran a 560 ms camera glide (`data-travel`), so `board-hands-check.cjs:176` hovered the note mid-glide, causing WebKit's `scrollIntoView` to scroll `.project-board` by `(556, 298)` and shift the note next to the sidebar where `drag 5`'s `-46 px` leftward drag released outside `.project-board` and cancelled.
  - **Repair**: Added `.project-board:is([data-travel], [data-prepare-travel]) { overflow: clip; }` in `ui/src/workspace/board.css` so browsers cannot scroll the board during a camera glide, and waited for `!data-travel, !data-prepare-travel` after `showOnBoard` in `scripts/board-hands-check.cjs`.

### 2. Mac pages (workspace-pages) (`144711582409`)

### 3. Align52 checks (`144718000281`)

- **Proven cause**: `ruby scripts/ci-scope.rb verify` exited 1 solely because the `board` and `workspace_pages` jobs failed (`board was failure, expected success`); every other job in run `47233781330` succeeded. (A later compile error on `core/tests/agents.rs:1210` missing `AgentHealth.shell_observer` from package `session` was already repaired upstream in `d76228ea` on `build/same-page`.)
- **Repair**: Repairing the `board` and `workspace_pages` failures resolves the aggregate gate.

## Checks reported failing by package `session`

- **`composer-check`**: Confirmed fixed by `green` and updated by `later`/`agents`; passes (exit 0).
- **`settings-rows-check`**: Confirmed fixed by `green` and updated by `agents`; passes across Chromium (Mac and Windows) and WebKit (Mac) (exit 0).
- **`speech-check`**: Reproduced a real product fault in both Chromium and WebKit — `.project-composer .capture.raised .cap-row.hear` stayed pinned to `grid-column: 2/-1; grid-row: 1` while recording, overflowing its row (`width: 359 px` / `185 px`), collapsing `.hear-t` to `0 px` width, and clipping `Done` off the right edge. Repaired in `ui/src/workspace/window.css` so the listening row spans `grid-column: 1/-1; grid-row: 2` when live words or recording keys are shown (and under `@container workspace-composer (max-width: 440px)`), hiding the redundant `Listening` label and decorative mic beside live words and compacting the keys at narrow widths. Before and after photographs in both engines are saved under `../../../shots/review-1203/built/joined/` (`speech-before-chromium`, `speech-before-webkit`, `speech-after-chromium`, `speech-after-webkit`); `speech-check.cjs` passes in both Chromium and WebKit (exit 0).

## Additional joined-state failures repaired

- **`core/tests/launch.rs` (`a_follow_up_to_an_agent_adopted_in_a_shell_is_typed_while_its_shim_holds_it`)**:
  - **Proven cause**: After `starting` (`49cdfd59`) moved adopted sessions to `Idle` immediately, the first follow-up pasted `adopted_briefs` (including `PICTURE_INSTRUCTION` at 1,045 bytes on one line) before `event:ready` consumed it; macOS's canonical PTY line discipline (`MAX_CANON = 1,024`) dropped byte 1,024 onward with BEL (`\x07`), and `fixture-agent` fired one `turn_started` hook per line of a multi-line bracketed paste instead of one per paste, interrupting the in-flight follow-up.
  - **Repair**: Added `sys::PtyLine::canonical_eof` (`core/src/sys.rs`) and line-aware chunking in `core/src/terminal/process.rs` (`pieces`) so when a Unix PTY is in canonical mode (`ICANON`), lines longer than 256 bytes flush each chunk with `VEOF` without inserting a newline while raw-mode terminals (`-icanon`) receive bytes untouched; updated `core/src/roles/fixture.rs` to report one `turn_started` for a multi-line bracketed paste; added a >2,048-byte single-line follow-up assertion in `core/tests/launch.rs`.
- **Project board placement (`board-check`, `connection-check`, `board-hands-check`)**:
  - **Proven cause**: `projectPlaces` in `ui/src/workspace/board.tsx` placed free pins/drawings (`item.pin && !item.by_person`) in the same hand-placed tier with `rank ?? 0`, allowing unranked freehand drawings to displace hand-placed cards before async `plan.record` completed (`board-check:292`) and letting free pins push unmoved `purpose` out of position (`connection-check` `Wide barrier`).
  - **Repair**: Separated `projectPlaces` into four tiers: (0) hand-placed cards/shapes (`by_person` or recorded rank, `rank ?? Infinity`, `pad = 0`), (1) unmoved `purpose` (clears hand-placed cards, not free pins), (2) free pins/drawings (keep saved coordinates), and (3) automatic parts (clear all occupied boxes by `PROJECT_PITCH`).
- **Tool-pick race (`challenge-check` WebKit)**:
  - **Proven cause**: Clicking a board tool queued `setTool` state asynchronously, so a click on a card in the same frame read stale `tool === 'select'` in `useAt`/`choose`.
  - **Repair**: Added synchronous `toolRef` alongside `tool` state in `ui/src/workspace/board.tsx`.
- **Narrow top bar (`terminal-controls-check` Chromium & WebKit)**:
  - **Proven cause**: Package `session` renamed `.new-task-label` to `.new-session-label` but removed `.bar:has(.project-label) .new-task-label,.bar:has(.project-label) .newt kbd` from `@media(max-width:540px)` in `ui/src/workspace/window.css`, leaving `.bar-r` 226 px wide at 360 px viewport and clipping the project title.
  - **Repair**: Restored `.bar:has(.project-label) .new-session-label,.bar:has(.project-label) .newt kbd{display:none}` inside `@media(max-width:540px)` in `ui/src/workspace/window.css`.
- **Standing way-back `⌘Z` (`rules-check` Chromium & WebKit, `keys-check` Chromium)**:
  - **Proven cause**: `OfferKey` in `ui/src/workspace/board-keys.tsx` required a `.project-board` ancestor and rejected `document.body` targets, breaking `⌘Z` on non-board views (`Rules`, `List`) and on the board in Chromium when clicking `Remove this note` unmounted the focused button to `document.body`.
  - **Repair**: Checked that the visible `OfferKey` lives in the focused pane, excluded inputs/terminals/sheets/popovers/sidebars, and required `historySurface(target) === board` only when focus is inside a specific non-body element on a board.
- **Move undo wording (`depth-check` Chromium & WebKit)**:
  - **Proven cause**: `boardStepWords` in `ui/src/workspace/change-words.ts` compared `JSON.stringify(now)` against `JSON.stringify(before)` including `by_person`, so nudging an auto-placed card (setting `by_person: true`) was labelled `"Undo your change to …"` instead of `"Move … back"`.
  - **Repair**: Excluded `by_person` from the non-coordinate comparison in `boardStepWords`.
- **Outdated assertions after decided changes**:
  - `scripts/same-page-check.cjs:497`: updated part-card lookup from `getByRole('button', ...)` to `getByRole('group', ...)` (matching `repair` item G).
  - `scripts/statistics-check.cjs:294`: updated expected limit card list from 5 agents to `['claude', 'codex', 'agy']` (matching `ebd191e0` and line 309 in the same check).

## Touched files

- **Product files (8)**: `core/src/sys.rs`, `core/src/terminal/process.rs`, `core/src/roles/fixture.rs`, `ui/src/workspace/board.css`, `ui/src/workspace/board.tsx`, `ui/src/workspace/board-keys.tsx`, `ui/src/workspace/change-words.ts`, `ui/src/workspace/window.css`
- **Test and check files (6)**: `core/tests/launch.rs`, `scripts/board-check.cjs`, `scripts/board-hands-check.cjs`, `scripts/outline-check.cjs`, `scripts/same-page-check.cjs`, `scripts/statistics-check.cjs`
- **Documentation (1)**: `docs/build/review-joined.md`

## Verification table (on `49cdfd594f9e2e77b0b493c7447b7b76e0f7e834`)

### Build, unit, Rust and workflow checks

| Check | Engine / target | Exit code |
| --- | --- | ---: |
| `cd ui && npm run check` (`tsc -p .` + 141 UI unit tests) | node | 0 |
| `cd ui && npm run build` | vite | 0 |
| `ruby scripts/workflows-test.rb` (13 runs, 409 assertions) | ruby | 0 |
| `sh scripts/install-names.sh` | sh | 0 |
| `for f in scripts/*.cjs site/*.js; do node --check "$f"; done` | node | 0 |
| `git diff --check` | git | 0 |
| `bash scripts/install-check.sh` | shell | 0 |
| `cargo fmt --manifest-path core/Cargo.toml --check` | rust (macOS) | 0 |
| `cargo clippy --manifest-path core/Cargo.toml --offline --workspace --all-targets -- -D warnings` | rust (macOS) | 0 |
| `cargo test --manifest-path core/Cargo.toml --offline --workspace --no-fail-fast` | rust (macOS) | 0 |
| `cargo test --manifest-path core/Cargo.toml --offline --features fixtures --no-fail-fast` | rust (macOS) | 0 |
| `cargo fmt --manifest-path host/Cargo.toml --check` | rust (macOS) | 0 |
| `cargo clippy --manifest-path host/Cargo.toml --offline -- -D warnings` | rust (macOS) | 0 |
| `cargo test --manifest-path host/Cargo.toml --offline` (57/57 passed) | rust (macOS) | 0 |

### Workflow page checks (sequential, with `scripts/ro-guard.cjs`)

| Check | Engine | Exit code |
| --- | --- | ---: |
| `scripts/build-site.py` | python | 0 |
| `scripts/guide-check.cjs` | chromium+webkit | 0 |
| `scripts/verify-pages.cjs` | chromium+webkit | 0 |
| `scripts/story-check.cjs` | chromium+webkit | 0 |
| `scripts/earlier-check.cjs` | chromium | 0 |
| `scripts/project-registry-check.cjs` | chromium | 0 |
| `scripts/same-page-service.cjs` | chromium | 0 |
| `scripts/test-folder-check.cjs` | node | 0 |
| `scripts/value-check.cjs` | chromium | 0 |
| `scripts/motion-check.cjs` | chromium | 0 |
| `scripts/frames-check.cjs` | chromium | 0 |
| `scripts/record-check.cjs` | chromium | 0 |
| `scripts/window-join-check.cjs` | chromium | 0 |
| `scripts/window-join-check.cjs` | webkit | 0 |
| `scripts/models-check.cjs` | chromium | 0 |
| `scripts/windows-check.cjs` | chromium | 0 |
| `scripts/motion-pages.cjs` | chromium | 0 |
| `scripts/instrument-shots.cjs` | chromium | 0 |
| `scripts/settings-rows-check.cjs` | chromium+webkit | 0 |
| `scripts/late-cleanup-check.cjs` | chromium | 0 |
| `scripts/starting-check.cjs` | chromium | 0 |
| `scripts/words-check.cjs` | chromium | 0 |
| `scripts/type-check.cjs` | chromium | 0 |
| `scripts/flat-check.cjs` | chromium | 0 |
| `scripts/tools-check.cjs` | webkit | 0 |
| `scripts/part-view-check.cjs` | chromium | 0 |
| `scripts/part-view-check.cjs --drawing-history` | chromium+webkit | 0 |
| `scripts/part-delivery-shots.cjs` | chromium | 0 |
| `scripts/board-hands-check.cjs` | webkit | 0 |
| `scripts/connection-check.cjs` | chromium | 0 |
| `scripts/connection-check.cjs` | webkit | 0 |
| `scripts/challenge-check.cjs` | webkit | 0 |
| `scripts/packages-check.cjs` | webkit | 0 |
| `scripts/vision-build-check.cjs` | chromium | 0 |
| `scripts/same-page-check.cjs` | webkit | 0 |
| `scripts/arrivals-check.cjs` | chromium | 0 |
| `scripts/arrivals-check.cjs` | webkit | 0 |
| `scripts/proof-check.cjs` | chromium | 0 |
| `scripts/proof-check.cjs` | webkit | 0 |
| `scripts/countdown-check.cjs` | webkit | 0 |
| `scripts/speech-check.cjs` | chromium | 0 |
| `scripts/speech-check.cjs` | webkit | 0 |
| `scripts/z-shell-check.cjs` | chromium | 0 |
| `scripts/rows-check.cjs` | chromium | 0 |
| `scripts/closing-check.cjs` | chromium | 0 |
| `scripts/terminal-controls-check.cjs` | chromium | 0 |
| `scripts/terminal-controls-check.cjs` | webkit | 0 |
| `scripts/composer-check.cjs` | chromium | 0 |
| `scripts/outline-check.cjs` | chromium | 0 |
| `scripts/outline-check.cjs` | webkit | 0 |
| `scripts/part-canvas-check.cjs` | chromium | 0 |
| `scripts/part-canvas-check.cjs` | webkit | 0 |
| `scripts/two-drawings-check.cjs` | chromium | 0 |
| `scripts/two-drawings-check.cjs` | webkit | 0 |
| `scripts/name-reveal-check.cjs` | chromium | 0 |
| `scripts/name-reveal-check.cjs` | webkit | 0 |
| `scripts/beside-check.cjs` | chromium | 0 |
| `scripts/beside-check.cjs` | webkit | 0 |
| `scripts/rules-check.cjs` | chromium | 0 |
| `scripts/rules-check.cjs` | webkit | 0 |
| `scripts/keys-check.cjs` | chromium | 0 |
| `scripts/keys-check.cjs` | webkit | 0 |
| `scripts/depth-check.cjs` | chromium | 0 |
| `scripts/depth-check.cjs` | webkit | 0 |
| `scripts/document-check.cjs` | chromium | 0 |
| `scripts/document-check.cjs` | webkit | 0 |
| `scripts/one-entry-check.cjs` | webkit | 0 |
| `scripts/statistics-check.cjs` | chromium | 0 |
| `scripts/statistics-check.cjs` | webkit | 0 |
| `scripts/look-project-check.cjs` | chromium | 0 |

## Not reproduced or verified here

- Linux (`ubuntu-latest`) and Windows (`windows-latest`) `core` Rust suites, including the Linux `O_NOCTTY | O_NONBLOCK` branch of `sys::PtyLine::canonical_eof`, and Windows `scripts/install-check.ps1`.
- Native macOS app smoke (`host/scripts/smoke.sh --ci-native`), full Tauri release bundle (`host/scripts/build.sh`), ad-hoc/Developer ID signing (`host/scripts/sign-mac.sh`), and `verify-pages.cjs --fresh --stamp` (site pictures were deliberately left untouched; `render-site.cjs` was not run).
- `popup-check.cjs` failure from run `47233781330` could not be reproduced on the joined state because package `session` replaced the New Task modal and rewrote `popup-check.cjs`; `window-join-check.cjs` passes in both engines.

## Cleanup and disk space

Removed `core/target`, `host/target`, temporary `host/binaries`, and `build/` in this worktree. `df -h /System/Volumes/Data` reports **926 GiB total, 815 GiB used, 76 GiB available, 92% capacity**.
