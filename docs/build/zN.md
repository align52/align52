# zN. Align52’s status menu

## Built

The terminal and capture controls live in the workspace. The menu bar icon on macOS and the tray icon on Windows and Linux show when a terminal waits or a background recording is in progress.

| What the notch showed or accepted | Where it went |
| --- | --- |
| Housing, animated forms, hover expansion and the Windows screen-edge tab | Removed. At rest the menu bar shows Align52’s mark in the system colours. |
| Amber count, expanded list and shortcut to the next item | One amber dot. The native menu lists each waiting terminal by agent, project and first prompt line. Choosing a row opens that terminal and focuses its keyboard. |
| Result key and returned-work announcement | The result stays in the window’s Result tab and project Record. Returning work produces no Dock badge, notification or sound. |
| Global capture key | Tap to open New task. Hold to speak from another app. The configured talk key also records from another app. Both work after the workspace window closes. |
| Recording form, input level and destination label | The status icon meters live input. Releasing the key sends the spoken task to the last visited open project, or to For later. A capture failure becomes the first menu item until the next capture. |
| Typing, reviewing words and editing a capture | New task and the Composer keep the editable text, agent, destination and drawing. During dictation in a field, pressing E before release keeps the words for editing. |

The status menu keeps Open Align52, Settings… and Quit Align52. Appearance keeps Text size and Full or Still effects for workspace motion and working agent marks. Voice keeps speech recognition, language and the talk shortcut. Welcome keeps its microphone test. The Form, Colour, custom hue, Lumen, microphone-driven appearance preview, separate Off effect and Windows tab-display choices went.

At 390 px, Project and Result stay readable while the session title gives way. All 13 known agent IDs use their product marks. Entries and pins with a missing, unknown or “external” author show a neutral dot with “Unknown agent” in the hint.

## Learned

The Mac fixture’s Accessibility menu exposed “Fixture agent — Tea card — Which cue starts the timer?” Choosing it switched from a different terminal to the intended pane. Accessibility then reported recording and rest. The Windows desktop fixture selected the same prompt and verified that the terminal’s own text area had the keyboard. Its system talk shortcut registered input at level 98, sent “Record a cue” and returned to rest. A private Linux desktop exercised the real GTK status item, D-Bus menu and X11 shortcut. Each host reported only the workspace throughout.

## Turned

- The menu lists the oldest waiting terminal first and uses the first nonblank prompt line. Each terminal gets one row. Recording takes visual precedence, and the dot returns if a terminal still waits.
- The previous Off preference maps to Still. System reduced motion and low power continue to reduce workspace motion.
- The Windows build used the ARM64 build script in a temporary checkout. Its usual SSH wrapper pushes a Git ref. The existing GitHub branch-protection job retains its required historical name.
- Linux is verified as a source build. Opening at login in `host/src/login.rs` and a confined preview frame in `host/src/workspace.rs` still require Linux integrations. The packaged hosts remain macOS and Windows.

## Waits

The Mac display was locked. Accessibility selection, window identity, the synthetic recording and the capture failure were verified. Physical keyboard focus, the system-delivered talk keystroke and full-display footage still need an awake Mac. The native Writing Tools and live-cost checks require that display. The native board drag timed out waiting for rendered drop frames. Both browser drag checks and the native board’s content-only zoom and position checks passed. The final Mac smoke run recorded 173 passes and one failure, the Writing Tools check.

Windows kept the fixture icon in tray overflow. Its native popup and focused terminal are visible in the film. The recording level comes from the running host. The Windows shell did not expose the icon itself for a verified pixel capture.

## Stand-ins

- `site/app/window/fixture.js` supplies the product page’s sample records and host calls to the real built window. Desktop Align52 uses the core and native host.
- `core/src/roles/fixture.rs` supplies the scripted terminal agent. `scripts/native-status-check.cjs`, `host/scripts/speech-engine-fixture.py`, `scripts/winvm/status.ps1` and `scripts/linux-status-check.py` supply a synthetic tone and local transcription. The Linux check supplies a private desktop panel. The operating systems provide the menus.

## Done when

1. **Remove the notch — holds.** The window, page, host calls, shortcuts, fixtures and inventory pictures are gone. Searching `ui/src`, `host/src`, `core/src`, `scripts`, `site`, both READMEs, the UI rules, handbook and project command guide for “notch” returned no matches.
2. **Move terminal prompts and recording to the status menu — holds in the fixtures.** `scripts/native-status-check.cjs`, `scripts/winvm/status.ps1` and `scripts/linux-status-check.py` exercised the menu and capture lifecycle. The Mac film shows the fixture window with timed Accessibility readings. The Windows film shows the fixture window and its native tray popup. Mac film and Windows film.
3. **Remove settings without a subject — holds.** `look-settings-check.cjs` and the full `scripts/ui-check.sh` passed. The inventory has 43 screens, five states and three widths, verified at all three text sizes in Chromium and WebKit. Appearance and Welcome and Voice.
4. **Rebuild the product page and update the guide and plan — holds.** `scripts/render-site.cjs` generated the pictures. `verify-pages.cjs --fresh` passed at six widths in each engine. The fresh stamp, story check and all 17 guide checks passed. The owner’s decision is under “Terminals first”. Product page.
5. **Fix narrow tabs and author marks — holds.** `scripts/status-window-check.cjs` verified all product marks, unknown authors on entries and pins, keyboard routing and the three-tab strip in both engines. 390 px tabs and author marks.

**All checks passing — does not hold on the locked Mac.** The window type check, 88 UI tests and production build passed. Both Rust workspaces passed formatting, Clippy with warnings denied and their tests on macOS, with 653 core tests and 56 host tests passing. The Linux host passed 53 tests. The script checks ran in both engines wherever supported, with the native exceptions in Waits. `host/scripts/takeover-check.sh` passed.

The package is committed locally on `build/zN`. The final checks were `git status --porcelain` and `test ! -e core/target && test ! -e host/target`.
