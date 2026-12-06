# Home close-up repairs

## Built

Repaired all 24 assigned findings. Home and Earlier now share a reading column. The window waits for the first core snapshot before offering workspace actions. The user guide covers startup, saved thoughts, Earlier search and keyboard focus after Welcome.

Workspace filenames below are relative to `ui/src/workspace/`.

| Finding | Result | Files | Picture |
| --- | --- | --- | --- |
| 1 | Repaired. Project stages align across rows, including a missing folder. Usage amounts share a right edge. | `home.tsx`, `home.css` | Home rows |
| 2 | Repaired. Projects and Usage each have one divider beneath the heading. | `home.css` | Home rows, Usage |
| 3, 4 | Repaired. Needs you leaves a gap before Answer, Look and Result. The heading mark and Earlier key line up with the row marks and keys below. | `home.tsx`, `home.css` | Needs you |
| 5, 6 | Repaired. The whole saved thought opens on Home and Earlier. Opening it keeps the row height and centres its actions. The time stays at the trailing edge wherever it fits. | `home.tsx`, `home.css` | Saved thoughts |
| 7, 8 | Repaired. A failed usage read and its retry appear under Usage. At 720 px the full reset time fits beside the period. | `home.tsx`, `home.css` | Usage readings and failure |
| 9 | Repaired. At 360 px, project and agent names keep the available space alongside their key or reading. Secondary details give way first. | `home.tsx`, `home.css` | Narrow Home |
| 10, 17 | Repaired. Settings, the sidebar rows and Show sidebar have complete keyboard focus outlines at the window edges. | `window.css` | Window focus |
| 11, 12 | Repaired. Sidebar stages and session times end on one edge. A long session takes the name column, and its full model remains available in the tooltip. | `sidebar.tsx`, `window.css` | Sidebar |
| 13 | Repaired. Switching between Home and Earlier preserves both column edges and the centre line. | `home.tsx`, `home.css` | Shared column |
| 18 | Repaired. Narrow Earlier rows keep the task title and time legible. The project label gives way before it can overlap the title. | `home.css` | Narrow Earlier |
| 19, 20 | Repaired. Entered search text uses the foreground colour. Escape clears a query and keeps the field focused. Escape in an empty field returns to Home. | `home.tsx`, `home.css` | Earlier search |
| 25 | Repaired. Core update separates its heading, status, build and session count from the two actions. Restart stays in place while Align52 waits or restarts. | `core-update.tsx`, `window.css` | Core update |
| 26, startup | Repaired. New task and Settings wait for the first snapshot. An empty Home then offers to open a folder. A failed startup offers Try again. | `main.tsx`, `window.css` | Startup |
| 27, 28 | Repaired. All three Welcome steps keep their heading, primary key and footer in place. An empty agent list draws no divider. | `welcome.tsx`, `welcome.css` | Welcome steps |
| 29 | Repaired. A failed speech model shows its marked reason once, beside the download action. | `welcome.tsx`, `welcome.css` | Welcome voice |
| 30, 31 | Repaired. The notch count has a closed focus outline. The count and recording indicator meet the housing flush and retain their rounded outer corner. | `ui/src/notch/main.tsx`, `ui/src/notch/notch.css` | Notch geometry |

## Learned

Project and session rows open native macOS context menus. The project menu opens terminals, agent sessions and a project window. The session menu opens the terminal or its details and can move, stop or close the session. I photographed both in the native fixture. Sidebar menus

The session checks also exposed a delayed tab activation that could take focus from **Stop again** or **Close again**. The terminal now respects the focused retry key. The regression check schedules both focus changes in the same frame. Files are `model.ts` and `scripts/window-join-check.cjs`.

## Turned

- At narrow widths, a saved thought keeps its actions ahead of its time. The shared Home and Earlier column retains the board’s 820 px wide layout where space permits.
- A cancelled folder picker leaves Welcome on its Projects step. Leaving Welcome returns focus to Home’s available primary action, including **Open a folder…** on an empty Home.
- For finding 31, I used the host’s cutout anchor and corner radius in the notch fixture. The join fills the housing corner without enlarging the click target. The free-standing indicator keeps both bottom corners rounded.

## Waits

No assigned finding remains open. The notch result was verified with host geometry in the fixture. Physical display appearance remains unverified.

## Stand-ins

No production stand-ins. The comparison sheets use the browser fixtures in `scripts/state-pictures.cjs` and `scripts/motion-pages.cjs`. The sidebar menu sheet uses the macOS host and an isolated fixture agent.

## Done when

- **Findings and photographs — holds.** The eight JPEG sheets show all 24 repairs and both native menus. The browser comparison runs covered Chromium and WebKit at 360, 720 and 1180 px with small, default and large text. Each sheet is under 300 kB.
- **Home behavior — holds.** `node scripts/home-shots.cjs <temporary-folder>` passed in Chromium and with `--engine webkit`. It opened attention items across projects, sent a saved thought to its chosen project and checked usage from reporting agents.
- **Window and visual checks — holds.** `(cd ui && npm run check && npm run build)` passed, including 83 UI tests. All seven `node scripts/<name>-check.cjs` gates passed for `align`, `type`, `row`, `flat`, `words`, `value` and `window-join`. Both engines passed the window join. The flat-surface check passed 468 measurements.
- **Screen behavior — holds.** The Earlier compatibility, startup, Welcome, frames, models, window-detail, terminal-size and countdown scripts passed. The guide passed its 11 checks. The new measurements run from `scripts/window-join-check.cjs`, `scripts/home-layout-check.cjs`, `scripts/frames-check.cjs` and `scripts/starting-check.cjs`.
- **Core and native host — holds.** `cargo test` passed in both `core` and `host`. The native `host/scripts/smoke.sh --only 'Capture in a project'` check passed with a temporary home.
- **Handoff — holds.** The work is committed locally on `build/x-home`. The working tree is clean and this copy’s `core/target` and `host/target` were removed.
