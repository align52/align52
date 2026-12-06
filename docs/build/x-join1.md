# Joining the popup repairs

## Built

Merged `build/x-popups` into `build/x-join1` in `f1405a20`. Its parents are the joined Home, Plan and Terminal repairs and the popup branch. Follow-up commit `c70631f9` fixes problems found while exercising the four packages together. The original finding tables are in [Home](x-home.md), [Plan](x-plan.md), [Terminal](x-terminal.md) and [Popups](x-popups.md).

| Conflicted file | What stayed and what carried over |
| --- | --- |
| `ui/src/workspace/form.tsx` | Plan and Popups each animated `MenuChip`. The shared picker opens over 220 ms and closes over 140 ms. Reduced motion makes both immediate. It keeps Plan’s compact sort label and direction, mouse-down focus in WebKit, and immediate keyboard input. Reopening resumes an interrupted fold. |
| `ui/src/workspace/form.css` | Both versions drew the selection and caret. The shared menu keeps the straight checked stripe and centred SVG chevron, with Plan’s distinct hover and press feedback. |
| `ui/src/workspace/settings.tsx` | Settings and the popup each handled Tab. The active picker owns Tab and Escape. The sheet handles Tab outside the picker and preserves arrow navigation within Settings groups. |
| `ui/src/workspace/core-update.tsx` | Home kept Restart still. Popups made the update status, build and live-session count readable separately. One component keeps the heading and action positions stable while the status changes and announces the new status. |
| `ui/src/workspace/window.css` | Both versions positioned the update panel. The popup layout centres it horizontally, one third down the available space. Home’s startup controls, stable action row and the terminal’s refusal and sending rows remain. |
| `ui/src/rings.tsx` | Terminal bounded the agent list to the project pane. Popups anchored it with `usePicker`. The hook now measures the owning pane, follows resizing and keeps the list on its opening side while filtering. |
| `scripts/window-join-check.cjs` | Both sides added checks. The join runs the plan, popup and Home assertions and measures the build and count lines, panel position and Restart position. |
| `site/docs/index.html` | Both guide edits remain, including Escape in Earlier and keyboard travel through nested pickers. The guide also covers the narrow Composer, sidebar focus and when Settings saves a start command. |

| Double work outside the conflicts | Resolution |
| --- | --- |
| List and Settings restyled the shared choice control | Table styles now apply to table buttons. The shared chip shortens its label, keeps its chevron and can draw all four focus edges. A narrow Settings row hides only the optional agent mark. |
| Home and Terminal moved focus rings inside clipped window controls | One inset rule covers sidebar rows, tab actions, Find and Preview keys. Keyboard focus follows the visible sidebar toggle through a slide or reversal. |
| Raised Composer and shared controls each painted hover, press and disabled Start | Draw, agent, destination and microphone share quiet pointer feedback. Start uses the shared disabled face. The compact Composer drops the space reserved for “Save for later” on its icon-only key. |
| Raised lists and picker styles each set row insets, selection, name truncation and the weight divider | The shared list owns these styles. In the smallest project splits, the agent menu gives the name the available width. Its activity stays available in the tooltip. |
| Core restart and terminal countdowns both needed destructive feedback | Restart, Stop, Close and their retries share the red rest, hover and press treatment. A pending action keeps the disabled treatment. |

## Learned

The photographs exposed a clipped focus ring on the Settings agent choice and a narrow Composer where Start covered the agent button. The Settings tests found a separate interaction. The countdown portal imported Preact’s compatibility layer, which made Settings save partially typed commands. The deck now uses the same measured pane widths to render each countdown exactly once, in its pane or beneath the title bar. A refused command leaves the previous saved command intact.

## Turned

At 360 and 720 px the sidebar uses its existing narrow overlay. At 1180 px the comparison shows the focused toggle during the slide. The wider List photographs use a split pane so its compact sort control is available at every window width.

## Waits

All assigned join work is complete. The popup record assigns speech Key field width, finding G7, to Settings. The Home record’s physical notch appearance remains unverified on hardware.

## Stand-ins

No production stand-ins. The browser photographs use the repository’s fixture records. The native checks use the Mac host, fixture agents and a temporary home. Speech checks use the repository’s test audio. The host build reused the local speech helper from the base checkout after its source and build script were compared.

## Done when

- **Merge and conflict markers — holds.** `git merge-base --is-ancestor build/x-popups HEAD` succeeds. `git grep -nE '^(<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|) '` returns no matches.
- **Photographs — holds.** Inspected the controls in Chromium and WebKit at 360, 720 and 1180 px, including rest, hover, focus and press from `node scripts/close-up-parts.cjs`. The six comparison sheets show Settings and List menus, core update, agent pickers, Start and Draw, Tab and Shift Tab through New task, Move and Reply, countdowns and retries, and sidebar focus and popup dismissal.
- **Build and regression checks — holds.** `npm run check && npm run build` in `ui` passed all 83 UI tests. `cargo test --workspace --no-fail-fast` passed 633 core tests and 79 host tests. The core suite marked 25 tests ignored. All 11 guide checks passed.
- **Checks from the four records — holds.** The `scripts/*-check.cjs` runs passed for `window-join`, `terminal-controls`, `align`, `type`, `row`, `flat`, `words`, `value`, `earlier`, `starting`, `frames`, `models`, `window-detail`, `terminal-size`, `countdown`, `vision-build`, `rows`, `challenge`, `record`, `packages`, `join-surface`, `look-project`, `settings-rows`, `composer`, `motion`, `voice` and `speech`. `home-shots.cjs`, `welcome-shots.cjs` and `verify-pages.cjs` passed. Each script with a WebKit run passed in both engines. Flat checked 468 surfaces. The separate `flow-check.cjs --short` run lost or refused zero keys. Both native popup and package-return checks and `host/scripts/smoke.sh --only 'Capture in a project'` passed.
- **Local delivery — holds.** The repairs, guide, checks and six sheets are committed on `build/x-join1`. The working tree is clean, the state inventory has no diff, and this copy’s `core/target` and `host/target` are deleted.
