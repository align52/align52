# Final join of the close-up repairs

## Built

Settings is joined in merge commit `b5db4344`. A choice can change from side-by-side buttons to a menu as the pane narrows. The checked mark, keyboard focus, colours and opening motion carry through to List. The speech-service Key field has the same width as Model and shows an ellipsis when its placeholder needs more room. Settings at rest / Open Settings menus / Focus, failures, Key and List

| Conflict or duplicate | Joined behaviour |
| --- | --- |
| `form.tsx` | One `MenuChip` uses the shared picker. Arrows work from the opening keystroke, Escape returns focus, and a closing menu can reopen immediately. Settings measures two or three choices together across the section. Four or more use a chip. Colour swatches appear on the button and in its options. List retains its sort direction. |
| `form.css` | One drawn chevron, one straight checked bar and one inset item ring. Hover, press and keyboard focus preserve the bar. The shared menu opens in 220 ms and folds in 140 ms. |
| `settings.tsx` | Settings keeps its section shortcuts, visible focus and focus handoff when an action disappears. The shared sheet owns Tab, dismissal and return to its opener. Closing Settings still saves the edited start command. |
| `window.css` | Labels share a measured column. Narrow sections stack, the footer reserves room for its longest hint, and the Close key keeps its press area. Workspace controls retain their inset rings. |
| `challenges.css` | Removed the second narrow role layout. Role choices show their agent mark and chevron at 360 px. Challenge shows the reviewer who did the work. Role assignment stays in Settings. |
| Failure, focus and fieldset styles that merged cleanly | One shared failed-read row aligns retry actions. Local Settings failures use a red sign and neutral text. Recorder refusals appear in the foot. Removed the duplicate model-options fieldset reset and the second Settings Tab handler. |

## Learned

| Leftover | Result |
| --- | --- |
| B1. Read usage again | During a 2.8-second retry the key stayed in place and a loading sign appeared beside it. The sign cleared when the usage arrived. A repeated press cannot start a second read. Home photographs |
| B2. Home startup | With `SLOW_CORE=1200`, a document observer saw zero empty-project invitations before the existing project appeared, on both a fresh visit and a reload in each engine. |
| B3. Menu and notch | The host’s actual Accessibility menu matched all 18 flagged command names and shortcuts, including Back to Home, Session details and ⌘=. A debug expansion painted both outstanding task names. Folding returned to the count. Mac fixture |
| B4. Native board | A 640 × 400 window had retained a pane height of 1,136 px. The deck now measures on native resize and when its container changes size. Challenge receives the press after scrolling and the stage row stays at y = 68. The detached Draw window passed edge hit tests on all four ink keys and the new-colour field. |
| B5. Composer | At 360 px the agent and action keys fit above a full-width typing line at small, default and large text. Each button received a hit at its centre. The long selection has an ellipsis and its full name in the title. Six Composer photographs |

## Turned

- The debug host can request an expanded notch to inspect its records. Normal pointer behaviour follows the plan’s count shortcut. The Mac sheet labels the menu readings as Accessibility evidence.
- The native smoke test now drives the visible form of a Settings choice, reads recorder refusals from the foot, measures draft growth against the field’s initial height, and follows the destination popup back to its opener. The Copy check selects and copies in one page action. The countdown check waits for a completed shell command and an idle core reading before testing an idle tab or project close. The project-start check waits for Take draft to become enabled before pressing Return. Proposals can arrive while the worker is still finishing. The speech fixture completes a short pointer click and explicitly visits the project whose name it expects the notch to remember.
- Project panes up to 300 px let the stage and view controls wrap as two groups when their natural widths require it. Every stage keeps its full name.
- The 705 default-text Chromium PNGs are the committed inventory. Five additional engine and text-size matrices supplied the comparison. The close-up map includes the new checks and the route to the compact List sort in a wide window.

## Waits

The Mac reported a locked session and no awake display. The native cost check could take **zero** visible-window CPU or wakeup samples. Native capture cadence, elapsed Prism playback and popup exit, the physical menu-bar photograph and the real microphone permission prompt still need an awake, unlocked display. The menu readings came from the running fixture process. The notch and board pictures came from its WKWebViews.

## Stand-ins

No product stand-in was added. The scene and transport in `scripts/craft-scenes.cjs` and `scripts/motion-pages.cjs` supply delayed reads and provider failures. Native tests use the scripted agent in `core/src/roles/fixture.rs` and the speech doubles in `host/scripts/speech-fixture.py` and `host/scripts/speech-engine-fixture.py`. Native speech also ran with the real local helper and model. Agent files, project files and settings belonged to temporary fixture homes.

## Done when

**Merge and photographs hold.** The Settings branch is a parent of the merge. A tracked-file scan found no conflict markers. The 28 Settings findings and the Home, plan, terminal, popup and board regression suites were exercised on the joined build.

**The joined checks pass through the limits in Waits.** Both Rust workspaces passed `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace --no-fail-fast`. Core passed 632 top-level tests with 25 ignored. Its lock test also passed in a child process. Host passed all 79. Cargo reported the existing future-compatibility notice for `conch-parser 0.1.1`. The window passed its type check, 83 tests and production build. The browser sweep verified 67 invocations, including the corrected countdown and draft runs.

Each name in the table denotes `scripts/<name>-check.cjs` unless an extension is shown. C is Chromium, W is WebKit and Mac is the native host.

| Checks | Engine | Passing coverage or observed limit |
| --- | --- | --- |
| align, type, value | C/W, source | Both full alignment and type sweeps, 11 text roles at 3 sizes, 1,108 CSS declarations and inline styles |
| row, flat, words | C/W | 2,044 / 1,846 row measurements, 468 flat checks per invocation, 566 Settings rows across 39 states and 324 hints per engine |
| window-join, window-detail | C/W | 26 and 18 reported scenarios per engine |
| home-layout, plan-control, popup | C/W | All 3 modules in each window-join run, including delayed retries, immediate menu input, popup focus cycles and return focus |
| join-controls, home-shots.cjs | C/W | 2 slow starts, 1 retry, 3 Composer sizes and 1 cross-project Home suite per engine |
| look-settings, look-settings-closeup.cjs, settings-rows | C/W | Settings regression suite and close-up module per engine, plus 170 / 98 row assertions |
| frames, frame, starting, composer | C/W | 1 full suite per engine for each of the 4 checks |
| terminal-controls, terminal-size, links | C/W, C, C | 9 width/text combinations per engine, 1 terminal-size lifecycle, 1 terminal-link suite |
| closing, countdown, earlier, windows | C/W, C/W, C, C | 27 close assertions per engine, 3 countdown choices and 2 live deadlines per engine, 19 Earlier and 30 window assertions |
| board, board-hands, connection, tools | C/W | 200 items, 1 real-core gesture suite, 4 connections and a 200-item benchmark, 11 tools and 6 CLI arrivals per engine |
| challenge, packages, project-picture, project-registry | C/W | 4 point kinds, 1 package lifecycle, 1 CLI picture review and 1 file reconciliation per engine |
| project-start, project-surface, look-project | C/W | 3 folder starts and 5 editors, 1 paged multiwindow project, 11 project review routes per engine |
| join-surface, vision-build, rows, record, models | C/W | 6 joined scenarios, 1 Build dispatch suite, 5 sorts both ways at 3 widths, 1 Record suite and 1 model-switch suite per engine |
| motion, cadence, carry, subpixel | C | 11 tools and 5 independent motion steps, 5 synthetic cadence streams and live cadence, 3 band forms with and without Lumen, 3 subpixel forms |
| flow, soak, cost | C, Mac | 3 effect levels with 2 typing runs each and uncovered Home in C, 150 seconds of soak, native timing and cost limited by the display |
| late-cleanup, guide | C/W, Node | 12 / 6 cleanup assertions and 11 guide tests |
| native-board, native-flat, native-pointer | Mac | 6 persisted positions, detached zoom and short rail, 52 audited surfaces, ink edge hits and 8 CLI pointer destinations |
| native-menu, popup-native, rows-native, package-return-native | Mac | 18 native shortcuts, 2 notch rows, 2 popup focus cycles, 11 tool shortcuts, 7 parts, 5 sorts and 1 worker’s result through Keep |
| prism-native | Mac | 11 tools, still twin and popup dismissal. Two elapsed-motion observations need the display. |
| voice, speech, speech-app, speech-language | C, Mac | 2 browser audio suites, native recording and release with the real helper and model, 8 recordings in 2 language orders |
| states, ui-check.sh | C/W | 47 screens × 5 states × 3 widths × 3 text sizes × 2 engines = 4,230 verified PNGs. Contact sheets reviewed for every screen in both engines. |
| render-site.cjs, verify-pages.cjs, story | C/W | Regenerated the embed, passed the fresh stamp, checked the product page and guide at 6 sizes per engine, and passed all 34 story checks after assembling the site |
| host/scripts/smoke.sh, host/scripts/takeover-check.sh | Mac | 212 smoke PASS lines, zero failures and 13 takeover checks. Smoke used the workflow’s `ALIGNED=elsewhere` setting after the full alignment sweeps passed independently. |

**The control inventory holds.** All 47 `close-up-parts.cjs` runs completed at `many`, 720 px, WebKit. Earlier search, New task and Reply now have 24 px minimum press heights, including Reply in Find, Terminal and Result. Of 1,302 controls, 44 retained a requested flag. The overlapping counts comprise 4 text-overflow readings without CSS ellipsis, 3 ancestor readings, 37 overlap readings and 6 narrow targets. The numbers below are the tool’s control indices. Control crops

| Screen and controls | Why the flag remains |
| --- | --- |
| Agent picker 4 Claude Code, 5 Codex, 6 Choose task weight | The reported ancestor is the sheet body. The open popover paints in the top layer, outside that clipping context. All three controls remain visible and reachable. |
| Agent picker 10 and New task 7, Start | The 24 px key reports 30 px scroll height with visible overflow. The 18 px text face and 14 px Return mark fit in full. |
| Home 1 Show sidebar, 2 Draw, 3 New task, 198 Rehearsal 86, 199 Rehearsal 87 | The two scrolled project rows pass behind the fixed title bar. The audit compares their unclipped rectangles. Each row receives a hit when scrolled into view. |
| Part 1 Cuegrid, 2 Draw, 3 New task, 216 Cue 195, 217 Cue 196 | The same fixed-bar geometry as Home. The two cue rows scroll under the title controls. |
| Terminal 11 and 16 New terminal, 12 zsh, 15 Fix the flaky export test, 23/24 width/height dividers | The 7 px drag strips meet at pane boundaries and touch tab edges. Both dividers are also keyboard adjustable. |
| Result 12 and 21 New terminal, 17 zsh, 20 Fix the flaky export test, 28/29 dividers | The same two narrow, intersecting pane dividers and adjacent tab edges. |
| Preview 11 and 17 New terminal, 12 zsh, 15 Fix the flaky export test, 16 cues.md, 20/21 dividers | The same divider intersections, including the preview’s tab. |
| Terminal 17 and Result 22, export-test question | The three-line clamp paints an ellipsis. The scanner only detects the single-line CSS ellipsis property. Activating the question reveals the full text. |
| Editor 20 Purpose, 27–30 Connect from top/right/bottom/left, 32 Cue sheet | The four drag handles straddle the selected card’s perimeter. Its bottom handle also meets the next card. The cropped handle and real connection gesture were checked. |
| Draw 11 Add text and 12 Drawing canvas | Add text is an intentional button over the canvas. Its centre starts a label. The remaining canvas receives drawing input. |

**Local handoff holds.** The work, regenerated site, inventory and eight comparison sheets are committed on `build/x-join2`. The working tree is clean. Both Rust target directories were removed.
