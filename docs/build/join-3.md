## Joined

| Package | Merge | Decision |
| --- | --- | --- |
| 23, Frames | `017abe7b` | Merged first without conflicts. Its window, empty Home, sidebar, project stage line and pressable part path frame the joined pages. |
| 24, Rows | `d5711359` | Kept the Frames navigation and fitted board. Gave Rows the Home and usage rows, five-stroke marks, sortable List, project Composer and inline package editor. Home, the sidebar and the project now share one reader for stage facts. |
| 25, Tools | `c149f325` | Put Tools’ tray on the framed board and its populated sections below the part path. A package opens inside that path. Escape returns to the part, then to the originating board or List. |

Integration repairs are in `3fd1dbd3` and the regenerated pictures and recordings are in `bb5e00b5`. The join is on `main` as `ab08c5a3`.

## Repaired

- The project name appeared twice in a detached window, and Board/List occupied a second heading. The name now appears once, with both view keys on its line. A single part reads “0 of 1 part tested.”
- Home and the sidebar reuse the first page of stage facts. Summary reads cover at most four projects concurrently. Opening the List reads the remaining pages, so sorting includes every part.
- Selected connection controls could cover a neighbouring card or caption. Their placement now uses the closest usable edge. The 200-item board with 150 connections made zero idle changes in Chromium and WebKit. The native sidebar check now follows its moving edge through opening and closing.
- Home’s background jumped when New task reopened over a working agent. It now holds the frame already on screen. In a visible Mac window, 115 keys reached the Composer, with zero refused or lost and a 17 ms 95th-percentile delay.
- Updated the browser and Mac checks to use the direct folder picker, the agent menu, the terminal’s Find field and the current package review. The public guide and short product-page text use the joined controls.

Reviewed twelve 1280-pixel views in three sheets. The List uses a full-width pane so Changed is visible. The notch sheet keeps the whole screen and enlarges the count in its caption. All 46 screens have five states at three widths. All 24 motion recordings decode. Home, board and List, Part, package, tool and Composer, Popup, Find, sidebar and notch

## Stand-ins gone, and stand-ins that stay

| File | Disposition |
| --- | --- |
| `ui/src/workspace/home.tsx` | Gone. Package 23 supplies the empty Home and its direct folder key. Package 24 supplies the populated rows. |
| `ui/src/workspace/part.tsx` | Gone. Package 23 supplies the part and package path. Package 24 supplies its stage mark. Package 25 supplies tool-headed sections for the content present. |
| `ui/src/workspace/board.tsx`, `part.tsx` | Gone. Package 25 supplies the tray and tool actions in place of Add and the old section tabs. |
| `ui/src/workspace/project-stages.tsx` | Removed. The frames and rows read the same facts through `ui/src/workspace/stage-data.ts`. |
| `ui/src/workspace/part.tsx`, `core/src/plan/stages.rs` | Stays for 26. Challenge opens “No agent has challenged this part.” Tested stays false until challenge records supply the fact. |
| `ui/src/workspace/project.tsx` | Two destinations stay for 27. Vision shows the saved purpose or the project-start question. Build opens packages from a plain list. |

## Done when

Check names below run as `node scripts/<name>.cjs`. The native checks drove this checkout’s Mac window against disposable projects and cores. The picker supplied a temporary folder selection and voice used a generated tone.

| Frames | Result and evidence |
| --- | --- |
| 1. Centred popups | **Holds.** `frames-check` measured entry, exit, reduced motion and dismissal. `rows-native-check` measured New task’s horizontal centre and optical vertical position. |
| 2. Direct folder picker | **Holds.** `project-start-check` exercised an existing and a new folder. `project-surface-check --native` opened the selected folder directly. |
| 3. Terminal Find | **Holds.** `frames-check` stepped through three scrollback matches with Return and Shift-Return. Native smoke checked the Find field and terminal focus after Escape. |
| 4. Empty Home | **Holds.** `project-start-check` measured the centred heading and single Open a folder key. Native smoke started with an empty Home. |
| 8. Part path and tab | **Holds.** `frames-check` followed all three path steps, read the tab name and went up one layer per Escape. `rows-native-check` returned from the saved package to List. |
| 12. Fitted board | **Holds.** `frames-check` and `rows-native-check` found the purpose card on opening and every card after Fit. `board-check` and `connection-check` exercised the large board in both engines. |
| 15. Notch | **Holds.** `frames-check` verified empty at rest and the exact destination for a question, plan item and result. Native smoke followed a question and result. `speech-app-check` drove the native hold/release events with a generated tone, saved one thought for the last project and verified the microphone stopped. |
| 16. Sidebar | **Holds.** `frames-check` checked stage, name and count on one line and the absence of the three footer shapes. Native smoke measured the slide and its final position. |
| 17. Three-stage line | **Holds.** `project-surface-check` compared all three facts with `plan.stages`. `rows-native-check` opened Vision, Build and Plan and checked the tested count against the running core. |

| Rows | Result and evidence |
| --- | --- |
| 5. Project rows | **Holds.** `home-shots` checked stages, needs and working counts. `rows-native-check` opened a project by its row. |
| 6. Usage and removed totals | **Holds.** `home-shots` checked named agent rows, including a reported zero. The native Home had neither Numbers nor Matched their picture. |
| 7. Answer, Look, Result and Earlier | **Holds.** `home-shots` exercised their destinations. Native smoke answered a question and opened its result. |
| 10. Labels | **Holds.** `packages-check`, `project-registry-check` and the native editor cover Left out, Already settled, Reuse, Changed from the plan, Returned and Review. |
| 11. Inline package edit | **Holds.** `rows-check` checked field borders, save, cancel and recovery after a refused save. `rows-native-check` read the saved outcome back from the Markdown file. |
| 13. Agent first | **Holds.** `rows-check` and `rows-native-check` found the agent mark and name ahead of the field and the shortcut in its menu. `weights-shots` sent one Heavy task and observed Standard on the next. |
| 14. Project and selection | **Holds.** `rows-check` measured end truncation at three widths. The native project Composer omitted the current project. |
| 20. Five strokes and five sorts | **Holds.** `rows-native-check` counted seven marks on the board and seven in List and operated every sort key. `rows-check` verified both directions for all five columns, pagination and narrow-pane sorting. |

| Tools | Result and evidence |
| --- | --- |
| Eleven tools at the board edge | **Holds.** `tools-check` and `rows-native-check` compared tray order and drawings for all eleven tools. |
| Pick, press and use a shortcut | **Holds.** `tools-check` exercised each click and shortcut in Chromium and WebKit and saved the resulting edits. The native board accepted V, N, P, I, C and 1–6. |
| Resting shows an example and plays once | **Holds.** `tools-check` counted one play for each drawing, checked all eleven examples and verified reduced motion. The native Flow example appeared beside its key and played once. |
| Agent lights its tool and labels its place | **Holds.** `tools-check` counted six lights for six CLI writes. A native CLI proposal lit Flow and labelled the correct part while the Composer kept focus. |
| Add is gone | **Holds.** `tools-check` and `project-surface-check` exercised the tray and the replacement routes. |
| Only populated sections under their drawings | **Holds.** `tools-check` compared two parts. The picture-only part showed just Pictures. The native test opened a package from its part section. |
| Challenge opens its stand-in | **Holds.** `tools-check` reached the sentence through both the board chooser and the part tray. `rows-native-check` read the same sentence in the Mac window. |

`scripts/ui-check.sh` passed 2,287 row measurements, with `scripts/ui-check-known.json` equal to `[]`. The flat-surface checks passed 464 browser cases and 51 native views. The working Home passed its 150-second soak.

| Build and workflow checks | Result |
| --- | --- |
| Core formatting, Clippy and tests | **Pass.** Ran `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo test --workspace --no-fail-fast --locked`. macOS passed 528 tests, Linux 526 and Windows x64 502. Their conditional ignore counts were 25, 25 and 23. |
| UI and Mac host | **Pass.** Clean npm installs, `npm run check` with 88 tests, `npm run build`, host formatting, Clippy and 58 tests. The production app bundled its core and speech helper, and passed `sign-mac.sh` and `check-signed.sh` with local signing. |
| Mac smoke | **Pass.** The full `host/scripts/smoke.sh` run included folder selection, Find, question and result routing, voice, Keep and Discard, detached windows and relaunch. A separate visible `flow-check --app --debug --short --front` timed capture while the fixture agent worked. |
| Installers and public site | **Pass.** `install-check.sh` and `install-check.ps1` passed, including Windows PowerShell 5.1 and PowerShell 7. Site and check scripts parsed. `build-site.py`, `verify-pages` and all 34 Chromium/WebKit story checks passed. The site check flagged its separate, older `site/app` illustrations. Publication and release signing have separate workflow triggers. |
| Live-agent rebuild recording | **Incomplete at Keep.** Both `rebuild-loop.cjs codex` and `rebuild-loop.cjs claude` reached Returned with the local model. The recorder then counted three entries in the worktrees folder and expected one. It now follows the dispatched thought’s recorded worktree (`51f94518`). `package-return-native-check` verified that lookup with a sibling directory present and pressed Keep in the Mac window. The SVG in the project matched the returned bytes. Neither live recording proves Keep: the join was taken into `main` while the worker was still repeating the two recordings inside a container, and a second, uncommitted change to `scripts/rebuild-loop.cjs` from that attempt was lost with its copy. Join 4 repeats the two recordings. |

## Waits

- **26, Challenge and roles.** Replace the part’s Challenge sentence and supply Tested in the core. Keep the existing tray target, stage mark and shared stage reader. The role choice and challenge history still need their own records.
- **27, Vision and Build.** Keep the three stage buttons and their core facts. Replace the two temporary destinations with the four editable vision lines and the ordered package table. Package rows can use the existing package path.
- **28, Record.** The tray’s one-time light and board label show a live agent action. Changed records the latest observed edit on this device. The day-by-day record needs durable entries, a decision flag and a link to the affected item. There is no Record stand-in to remove.
- **Join 4.** Repeat `rebuild-loop.cjs codex` and `rebuild-loop.cjs claude` through Keep.
