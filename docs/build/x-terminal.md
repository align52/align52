# Terminal close-up repairs

## Built

All 22 assigned finding references were repaired. The table uses file names relative to `ui/src/workspace/` unless a path begins with `ui/`.

| Finding | Status | Change in Align52 | Files |
| --- | --- | --- | --- |
| Terminal 1, Motion 1 | Repaired | A split keeps the timer, Undo and Close now or Stop now visible and clickable. The program name gives way first. | `countdown.tsx`, `deck.tsx`, `window.css` |
| Terminal 2 | Repaired | The sending key looks unavailable. Close again and Stop again stay red. | `countdown.tsx` |
| Terminal 3 | Repaired | A refusal wraps under its first word, with space above and below. Sending and retry actions align at the right edge. | `window.css` |
| Terminal 4 | Repaired | The full countdown description opens in a rounded panel within the row’s bounds. | `window.css` |
| Terminal 5 | Repaired | Draw uses the interface typeface. Its close key takes the drawing icon’s place on hover or keyboard focus. | `deck.tsx`, `window.css` |
| Terminal 6 | Repaired | Result has its own icon and a **Move tab to…** menu item. Draw and Result show ⌘W in their menus. Preview destinations use the file name. Moving the pointer away restores the tab icon after a click. | `deck.tsx`, `model.ts`, `window.css` |
| Terminal 7 | Repaired | New terminal, tab actions, Find and Preview header keys keep their keyboard rings inside their clipped controls. | `window.css` |
| Terminal 8 | Repaired | Find stays above the terminal scrollbar and follows the terminal when a countdown or project pointer is present. | `window.css` |
| Terminal 9 | Repaired | Find has a 24 px field with a visible focus line and centred previous, next and close keys with hover and press feedback. | `terminal-find.tsx`, `window.css` |
| Terminal 10 | Repaired | Image Preview puts actions in the centred three-dot menu before they clip. File and error recovery actions keep their button edges. | `preview.tsx`, `window.css` |
| Terminal 11 | Repaired | An expanded question scrolls within its pane through the last answer and Reply. The timestamp stays on one line, wrapped answers keep their padding, and T aligns with the numbered keys. | `window.css` |
| Terminal 12 | Repaired | Keep is centred. Result and retry keys have space below the preceding prose. Empty Changes omits the file index. Narrow file lists and diffs share a left edge and wrap inside the pane. | `sheets.tsx`, `project.css`, `ui/src/parts.css` |
| Terminal 13 | Repaired | In a narrow project pane, the Composer gives the prompt its own line. The agent and action keys keep a common row, and a refusal stays inside the Composer. | `window.css`, `project.css` |
| Terminal 14 | Repaired | The project agent picker opens within its pane and preserves the padding and edge around keyboard-focused options. | `ui/src/rings.tsx`, `window.css` |
| Terminal 15 | Repaired | A file link’s hint names the file and floats above the scrollback count. Both remain readable together. | `terminal.ts`, `window.css` |
| Terminal 16, Native 1 | Repaired | The short project name stays readable as the folder path shortens. The full path appears above dividers and lets clicks reach the tabs below. | `window.css` |
| Terminal 17 | Repaired | Focus pane becomes Show all panes in the same title-bar position and restores the original split. | `main.tsx`, `window.css` |
| Terminal 18 | Repaired | The panes follow the sidebar edge throughout opening, closing and reversal. One sidebar toggle remains visible. | `main.tsx`, `window.css` |
| Terminal 20 | Repaired | A dragged tab has a raised surface, edge and shadow against the destination pane. | `window.css` |
| Native 7 | Repaired | A failed Result gives the recorded reason and Open terminal. A launch failure or missing terminal offers Try again. | `sheets.tsx`, `project.css` |

Before-and-after photographs are grouped by control.

1. Countdown, refusal and sending
2. Draw, Result and tab dragging
3. Keyboard focus, Find and Preview
4. Preview recovery, questions and file links
5. Result, Changes and failed tasks
6. Project Composer and agent picker
7. Project title, focused pane and sidebar motion

## Learned

At 720 px, the original countdown occupied 663 px in a 395 px pane. The adjacent terminal received clicks meant for its keys. At the halfway point of the original sidebar slide, the sidebar edge was at 112 px, the panes still started at 224 px and two toggles were visible. The repaired frame measured 112 px for both edges and showed one toggle.

## Turned

- Below a pane width of 180 px, the countdown moves beneath the window title so its timer and both labelled keys fit on one line. Widening the pane moves the same pending action back.
- A narrow focused pane shows the visible and total pane counts on the restore key. Its accessible name and tooltip say “Show all panes”.
- Failed Result uses Home’s failure reason and recovery action. A real report or saved changes remain available beneath the failure.
- After a narrow-pane measurement, the WebKit flat-surface check now double-clicks the board card’s name so both clicks have the same target while its picture resizes. The change is in `scripts/surface-shots.cjs`.
- The user guide documents the countdown, pane controls, Move tab to…, Preview actions, scrolling a question and failed Result in `site/docs/index.html`.

## Waits

No assigned repair is pending. Native 1 and 7 were verified in Chromium and WebKit with the workspace fixture and the notch’s report-opening event. A physical macOS window was not exercised. The public site’s existing app screenshots predate these repairs. The Home and popups workers own the sidebar and Settings rings, the Composer parts themselves, and the leaving sheet.

## Stand-ins

No product stand-ins were added. Browser checks use the repository’s disposable bridge. The countdown integration check uses a real core and temporary processes.

## Done when

- **Every assigned finding has a disposition and a picture — holds.** The table covers Terminal 1–18 and 20, Motion 1, and Native 1 and 7. Seven JPEG sheets show the original and repaired controls. Each is under 300 kB.
- **The repaired controls work across sizes and engines — holds.** `node scripts/terminal-controls-check.cjs` and its `--webkit` run exercised 360, 720 and 1180 px at small, default and large text. The checks hit-test countdown keys, resize a live countdown through the smallest split and back, restore focused panes, reach Reply, open the picker, inspect Changes and open the terminal from a failed Result. The release workflow runs both engines.
- **Build and regression checks pass — holds.** `(cd ui && npm run check && npm run build)` and `(cd core && cargo test --workspace --no-fail-fast --offline)` passed. The UI passed 83 tests and the core passed 633. Under `scripts/`, `align-check.cjs`, `type-check.cjs`, `row-check.cjs`, `flat-check.cjs`, `words-check.cjs`, `value-check.cjs` and `window-join-check.cjs` passed. The flat check covered 468 surfaces. `frames-check.cjs`, `motion-check.cjs`, `terminal-size-check.cjs` and `countdown-check.cjs` passed. Window joins and countdowns passed in both engines. The guide passed `guide-check.cjs` and the built site passed `verify-pages.cjs` in both engines.
- **Local delivery and cleanup — holds.** The changes, guide, checks, report and photographs are committed on `build/x-terminal`. The working tree is clean and the core and host target directories are absent.
