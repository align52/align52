# y-join — Board changes and file-handle repair

## Built

A refused drag returns the card to its saved position and puts “Align52 could not save the board change. Try again.” directly below it. **Details** opens the system diagnosis in place. Other failed board actions use the same disclosure above the board’s lower edge. The tool hints, temporary zoom control, drawing bar and Composer from `build/y-board` are included. Card and board-edge photographs

The sidebar gives the time its measured width. “Draft from folder” fits at both 1:59 AM and 12:59 PM. Resizing a split also keeps a live terminal countdown visible when its row moves between the pane and the window.

Mac and Unix shell checks, Node checks and Rust tests own their scratch directories through shared helpers. Interruptions clean up read-only fixture boards. Mac test bundles are built and copied under `.noindex`. Ordinary native checks launch the executable directly. The updater unregisters its own relaunched copy before removing it.

Native films show the saved drag, the refused drag, the tool hints, the zoom control, drawing the diamond, CLI readback and slash-to-Start.

## Learned

The round icon appeared with Claude Code selected, the Core chip present, the task field focused and the pointer over the agent key on macOS 27.0.1. Accessibility identified it as **Siri Waveform Orb** in an AppKit dialog attached to the fixture. A WKWebView snapshot showed an intact chevron at the same instant the native window capture showed the orb covering it. Removing the agent tooltip did not remove the orb. The focused multiline task field was its anchor. Native before and after

## Turned

I used a collapsed, card-width Details disclosure so the reason and diagnosis stay together when the card returns. I left room for the Mac’s writing button beside an inline task field. The agent keeps its own chevron, tooltip and keyboard shortcut. The stacked field keeps its separate row.

The cleanup audit compared sorted folder names and registered paths. The before and after files matched byte for byte. The update test used a throwaway signing key, a loopback feed and an ad-hoc-signed app copy.

## Waits

No requested Mac or browser check remains open. Cargo’s 26 ignored tests stayed ignored, including cases that use a personal agent subscription. Apple’s notarized-release acceptance path requires a release-signed image. The Windows installer was outside this Mac run.

## Stand-ins

`scripts/y-join-scenes.cjs` supplies an installed Claude Code fixture whose account reply can be held pending. The normal app uses the configured agent. Start launched the repository’s fixture agent in a temporary home. The board, file-permission error, native pointer, project terminal and CLI readback were real.

## Done when

| Requirement | Result and evidence |
| --- | --- |
| A. Join by intent and remove duplicate feedback | Holds. Merge `19fa0038` has parents `ba49b97c` and `e5ae7282`. `board-hands-check` passed in Chromium, WebKit and the native fixture, including a read-only board, legacy file-handle errors and unexpected browser file errors. The index and tracked-file scan contain no merge conflicts. |
| B1. The sidebar fits wide times | Holds. `project-start-check` exercises two fixed UTC clock readings in both engines. The full flat suite passed 492 checks. |
| B2. Test runs leave no folders or app registrations | Holds. The full UI, smoke and two Rust runs are included in the before/after count below. Node and shell probes also passed 15 consecutive runs covering ordinary exit, failure, HUP, INT and TERM. The Rust child test covered success, panic and interruption. |
| B3. Reproduce and repair the Composer icon | Holds. The pre-fix native capture shared only 4 of the 12 expected chevron pixels. The repaired window preserved all 12 pixels at 360, 389, 390, 391, 480, 679, 680, 681 and 720 px. The fixture exercised hover, 11 frames of menu dismissal, a pending account choice, an installed agent, the Core chip, dictation readiness and the weight key. |
| C. Build and run the complete check matrix | Holds. The two tables below record the counts and results for both Rust workspaces, the UI, the supported browser engines, the native Mac fixture and the site. |
| C. Inspect the surfaces and film the native interactions | Holds. Reviewed 47 screens in both engines, including Board, Pad, Part, List and the embedded Composers. The CLI read a diamond “Signed in?” with an arrow to the box “Home”. The successful drag moved Core 65 px left and 26 px up. After the refused drag, Core returned to those exact saved coordinates. Each film was decoded and inspected. Board motion, drawing and Start, project views and Composers |
| Local handoff | Holds. All deliverables are committed locally on `build/y-join`. The working tree is clean and both Cargo target directories are removed. |

| Count from `node scripts/fixture-counts.cjs` | Before | After | Change |
| --- | ---: | ---: | ---: |
| Matching folders in `/private/tmp` | 1 | 1 | 0 |
| Matching folders in the user’s temporary directory | 14 | 14 | 0 |
| Align52 bundle paths in `lsregister -dump` | 5 | 5 | 0 |

| Checks | Result |
| --- | --- |
| UI and Rust | In `ui`, `npm run check && npm run build` passed, including 85 tests. In both `core` and `host`, `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace --no-fail-fast` passed. Core recorded 644 top-level passes plus its child lock test. Host passed all 79. |
| Browser layouts and interaction | Alignment, values, type, rows, flat surfaces, words, frames, Settings, Home, Earlier, both window joins, menus, Composer, terminal controls, links, close and countdown suites passed in their supported engines. WebKit’s terminal resize warning was reproduced before the fix and the full 18-case window-detail suite passed twice after it. |
| Browser projects, effects and speech | Board, hands, connections, tools, challenges, packages, project start, pictures, registry, surface, joined surface, Vision, Build, Record, models, movement, timing, cleanup, voice, speech and guide checks passed. |
| Native | Board, detached Project, short rail, 11 real tool hovers, flat surfaces, eight pointer destinations, menu, popup, rows, package return, project picture and surface, Prism, cost, speech app and both language orders passed. Native cost covered ten states. Prism recorded 34 drop frames and 65 spark frames with none over 33.4 ms. |
| Inventory and site | `scripts/ui-check.sh` verified 4,230 PNGs across five states, three widths, three text sizes and two engines. `node scripts/render-site.cjs`, `verify-pages.cjs --fresh --stamp`, both six-size page checks and all 34 story checks passed. |
| Packaging and lifecycle | `host/scripts/smoke.sh` reported 212 passing checks and a passing suite result. Alignment ran separately in both engines. `host/scripts/takeover-check.sh` passed 13 checks. The installer fixture, ad-hoc signing, local update to 2.0.1 and workflow tests passed. |
