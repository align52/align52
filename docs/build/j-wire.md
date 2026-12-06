# Final join

## Built

- Earlier keeps its project column aligned with both `12:14 AM` and `23:59` at all three text sizes. The agent picker shows the full reading at 360 px, including “3 working, one needs you”. Record times end at the last digit or AM/PM.
- The workspace paints the same ground in Chromium and WebKit. At pixel (5, 250), both engines showed RGB (10, 10, 11) in Waiting, Incompatible, Draining and Restarting, and RGB (11, 10, 11) on loaded Home. The workspace places its popup one third of the way down the available room. Startup and agent menu / Earlier / Record
- Undo restores the original pen stroke and selection after conversion to a connection. An open Vision editor stays visible as its board narrows. The preview inventory selects the actual preview tab. Close again and Stop again retain keyboard focus after a refusal. A finished spark burst releases its canvas even when WebKit suspends animation frames. Editor and preview
- Long questions below a terminal collapse to three lines and open from the keyboard. Answer labels fit a narrow split and show in full on focus. Appearance paints the selected hue in both engines. Vision and package labels line up with wrapped values, and the Reply and Session dialogs wrap long questions consistently at large text. Large-text dialogs / Terminal and hue / Draft, brief and session
- The surface check now uses the real core for challenge revisions, Vision restore and paged package messages. It checked 17 messages of about 63 kB each. The window uses the generated protocol and the structured restart state. The site embed was regenerated, including the live notch and its accessible name.
- The close-up map covers the window, controls, motion triggers and disposable native launch. Its browser command can hold a screen open, save a still, or record a film.

## Learned

A real CLI agent can publish a board change before its next CLI read finishes. The connection check now waits for the read receipt. A native observer can also cancel the window’s long-polling plan read if it uses the same device link. The pointer check uses the driver’s separate link and verified all eight destinations. In the Mac smoke check, startup diagnostics now go to their own log, and the redirect check waits for the preview to finish its preceding checks.

On a locked Mac, WebKit can keep a finite animation at its first frame. The Prism test observed the live dialog closing and checked the tool’s end frame separately. Chromium measured typing with the capture sheet open and then measured the moving band on uncovered Home.

The Changes tab can appear before the streamed diff finishes painting. The project review now waits for the truncation notice, checks that it reports 2,998 of 3,002 changed lines, and verifies that it fits inside the scrolled pane at all nine width and text-size combinations. Chromium also passed with fourfold CPU throttling.

## Turned

- Earlier uses a single 64 px clock track multiplied by the text scale. The agent picker wraps its reading under the name when the row runs out of room.
- The committed inventory uses Chromium at default text. The other five engine and text-size combinations are temporary review copies. All six use the same frozen frontend build and the requested widths of 360, 720 and 1180 px.
- The photo fixture waits for a saved drawing to load and a resized draft to reach its measured height. WebKit could show the caption before the drawing. Chromium could photograph a draft while the resize observer was still fitting its third line. Resized draft
- Long WebKit sweeps recycle the browser between completed batches. Each case still opens a fresh context and exercises the same UI and assertions.

## Waits

The Mac reported both an asleep display and a locked screen. The display-dependent observations below need an awake, unlocked Mac.

- Smoke skipped native timing of quiet and busy capture typing and the newly uncovered Home band. Headless Chromium measured all three. Smoke also skipped asking for the real microphone from a visible page. The host permission test, simulated microphone, native speech helper and eight real-model recordings passed.
- The native cost check was attempted and could take no visible-window CPU or wakeup measurement. The Prism check skipped elapsed tool playback and elapsed popup exit. It checked the finite end frame, the reduced-motion twin and the removal of the live dialog. The native board photograph used the WKWebView content snapshot.

## Stand-ins

All 27 `serves(...)` calls below provide **older-core compatibility**. Paths are under `ui/src/`. After an update, the native host can retain the previous core while its terminals are open. [Core update lifecycle](../core-design.md)

Browser scene records, injected provider failures, disposable agents, updater feeds and speech fixtures remain test data. The authenticated join checks use the service’s advertised calls. The former hand-written surface declarations and English restart-message parser are absent.

## Done when

**A and B hold.** `node scripts/window-join-check.cjs` and its `--webkit` run passed the clock, menu and startup checks. `node scripts/record-check.cjs` checked Record in both engines. Both full alignment sweeps passed. The real-core join, Mac update, popup geometry and capture tests passed with the physical-display exclusions above. The originally reported Rust formatting difference was already absent at the join base. Both previously failing restart and agent-instruction tests passed.

**C holds for every check the Mac could run.** Full physical-display coverage remains unverified for the observations in Waits. In `core`, `cargo test --workspace --no-fail-fast` passed 632 top-level tests, including 32 protocol tests, with 25 marked ignored and zero failures. The lock test also passed once in a child process, yielding 633 pass results in the log. Both the generated TypeScript and the byte-for-byte wire samples matched. The same command in `host` passed 79 tests. Both workspaces passed `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings`. Cargo reported a future-compatibility notice for the existing `conch-parser 0.1.1` dependency. The window passed `npm run check` with 83 tests and `npm run build`.

Each row names a file under `scripts/`. C means Chromium, W means WebKit, and Mac means the native WKWebView or host. Counts describe the named unit. A single suite may contain multiple assertions.

| Check | Engine | Count | Result |
| --- | --- | --- | --- |
| align-check.cjs | C, W | 216 page visits per full sweep | Pass |
| board-check.cjs | C, W | 200 board items per engine | Pass |
| board-hands-check.cjs | C, W | 1 real-core gesture suite each | Pass |
| cadence-check.cjs | C | 5 synthetic refresh streams plus live cadence | Pass |
| carry-check.cjs | C | 3 forms, working and needs states, with and without Lumen | Pass |
| challenge-check.cjs | C, W | 4 point kinds each | Pass |
| closing-check.cjs | C, W | 27 assertions each | Pass |
| composer-check.cjs | C, W | 1 capture and project-switch suite each | Pass |
| connection-check.cjs | C, W | 4 agent connections, 200-item benchmark per engine | Pass |
| cost-check.cjs | Mac | 0 visible-window samples | Display asleep and locked |
| countdown-check.cjs | C, W | 3 saved choices and 2 concurrent deadlines each | Pass |
| earlier-check.cjs | C | 19 assertions | Pass |
| flat-check.cjs | C, W | 468 surface checks reported per invocation | Pass |
| flow-check.cjs | C, Mac | 3 effect levels, 2 typing runs each, 1 Home cadence run in C | Pass in C, native timing skipped |
| frame-check.cjs | C, W | 1 frame lifecycle each | Pass |
| frames-check.cjs | C, W | 1 navigation, frame and motion suite each | Pass |
| guide-check.cjs | Node | 11 tests | Pass |
| join-surface-check.cjs | C, W | 6 scenarios each | Pass |
| late-cleanup-check.cjs | C, W | 12 C, 6 W assertions | Pass |
| links-check.cjs | C | 1 terminal-link suite | Pass |
| look-project-check.cjs | C, W | 8 routes each | Pass |
| look-settings-check.cjs | C, W | 1 settings suite each | Pass |
| models-check.cjs | C, W | 1 model picker and job-switch suite each | Pass |
| motion-check.cjs | C | 11 keyframes, 11 tools, 5 independent steps, 2 still modes | Pass |
| native-board-check.cjs | Mac | 6 persisted positions and detached-window zoom | Pass |
| native-flat-check.cjs | Mac | 51 audited surfaces | Pass |
| native-pointer-check.cjs | Mac | 8 destinations via the real fixture-session CLI | Pass |
| package-return-native-check.cjs | Mac | 1 worker, Keep, Vision edit and Record | Pass |
| packages-check.cjs | C, W | 1 package lifecycle each | Pass |
| prism-native-check.cjs | Mac | 11 tools, 2 elapsed-motion observations skipped | Pass for available observations |
| project-picture-check.cjs | C, W | 1 CLI picture-review suite each | Pass |
| project-registry-check.cjs | C, W | 1 file reconciliation each | Pass |
| project-start-check.cjs | C, W | 3 folder starts and 5 plan editors each | Pass |
| project-surface-check.cjs | C, W | 1 paged project and two-window suite each | Pass |
| record-check.cjs | C, W | 1 day, paging, navigation and decision suite each | Pass |
| row-check.cjs | C, W | 2,043 C and 1,849 W measurements | Pass |
| rows-check.cjs | C, W | 5 sorts both ways, 3 widths each | Pass |
| rows-native-check.cjs | Mac | 11 shortcuts, 7 parts, 5 sorts and an inline save | Pass |
| settings-rows-check.cjs | C, W | 170 C and 98 W assertions | Pass |
| soak-check.cjs | C | 150 seconds of sampling | Pass |
| speech-app-check.cjs | Mac | 1 native speech suite including real helper and model | Pass with microphone-prompt skip |
| speech-check.cjs | C | 1 local-helper audio suite | Pass |
| speech-language-check.cjs | Mac | 8 recordings, 2 language orders | Pass |
| starting-check.cjs | C, W | 1 delayed-start suite each | Pass |
| states-check.cjs | PNG inventory | 705 files per matrix, 6 matrices | Pass |
| story-check.cjs | C, W | 34 story checks combined | Pass |
| subpixel-check.cjs | C | 3 band forms | Pass |
| terminal-size-check.cjs | C | 1 terminal-size lifecycle | Pass |
| tools-check.cjs | C, W | 11 tools and 6 CLI arrivals each | Pass |
| type-check.cjs | C, W | 11 type roles, 3 text sizes, 218 page visits per sweep | Pass |
| value-check.cjs | Source | 1,045 CSS declarations and inline styles | Pass |
| vision-build-check.cjs | C, W | 1 Build order and dispatch suite each | Pass |
| voice-check.cjs | C | 1 microphone and cancellation suite | Pass |
| window-detail-check.cjs | C, W | 18 scenarios each | Pass |
| window-join-check.cjs | C, W | 23 scenarios each | Pass |
| windows-check.cjs | C | 30 assertions | Pass |
| words-check.cjs | C, W | 566 C and 568 W rows, 39 states and 324 hints each | Pass |

**Inventory and site hold.** The full `scripts/ui-check.sh` photographed 47 screens × 5 states × 3 widths × 3 text sizes × 2 engines. The standard inventory contains 705 tracked PNGs. The other 3,525 frames were generated outside it. Paired comparisons covered every state, width and text size. Screen contact sheets and targeted full-size crops guided the repairs. The product page and guide passed at six sizes in both engines. `node scripts/verify-pages.cjs --fresh --stamp` passed against the regenerated embed.

**Mac and additional checks.** The unfiltered `host/scripts/smoke.sh` completed with 213 PASS lines and zero failures. Takeover passed 13 checks. The Mac installer passed 42 cases. The bundle passed four signature checks when sealed and again on independent verification. The throwaway-key updater passed 11 checks, including installation and restart. The workflow tests passed 25 assertions across five tests. All 121 CommonJS scripts parsed. The release app built. The CI fixtures saved three motion pages, 27 instrument pictures and four Home pictures per engine.

**The close-up map holds.** The map uses the same fixture routes as the inventory. All 47 inventory commands and the four additional startup states opened. The interactive browser launch, WebKit still and WebM export, and disposable native launch were exercised.

**The local checkout condition holds.** Work is committed locally on `build/j-wire`. The checkout is clean and both Rust target directories were removed.
