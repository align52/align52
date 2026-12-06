# GitHub runner repairs

Run 46491427969 on `rebuild-phase-2` stopped in four jobs. The local verification used Apple silicon, macOS 27.0.1, Node 22.22.3 and the repository's Playwright 1.60.0. The interface and smoke jobs in the workflow use macOS 26. The public site uses Ubuntu 24.04.

## Copying the public install lines

The WebKit failure was the test's call to `navigator.clipboard.readText()` after the click. Requesting clipboard-read permission did not give Linux WebKit access to the operating system clipboard.

The WebKit test now installs a recording implementation of `writeText` before the site script loads. It clicks Copy and checks the exact array of writes for each platform's command. Chromium still grants clipboard permissions and reads back the operating system clipboard. Both engines check the Copied label and repeat the click with the clipboard API unavailable, then compare the selected text with the full command.

All 17 guide tests passed. The landing page, guide and the subsequent photographed-window story check passed in both engines. The site was rebuilt from the regenerated frozen demo, and its source and output hashes matched.

## Resize notifications in the project window

The runner printed `many` after that state had passed. The assertion was `list longest` in WebKit at large text. An instrumented run of the original page showed the board viewport and cards observed on entry. After switching to List, the Composer textarea was the only target receiving resize notifications at 360, 720 and 1180 px. Its width measurement scheduled a reset to zero height and a second height based on scrollHeight. The precise hosted error did not reproduce in 20 isolated passes or 30 repetitions of the original Record, Board and List batch on this Mac. The textarea is the inferred source on List.

The Composer now uses CSS `field-sizing: content` in engines that support it. Those engines wrap and size the draft during layout, with no textarea observer. Earlier webviews keep their measured-height fallback. In both engines a long draft in the large-text list measured 50 px high at 1180 px, grew to its 72 px cap at 720 and 360 px, then returned to 50 px at 1180 px.

Running the checks that GitHub had skipped reproduced another loop in WebKit. Opening a part and widening its pane made the Flow grid report a height of 72 px. The column-count callback turned its arrows and changed that same grid to 44 px before delivery finished. The grid now has a zero-height width probe outside the track layout. Its width follows the pane and its height is independent of the arrows. The later row test passed in both engines after this change. The page-error assertions still check every error.

## Reattaching a worker

A terminal can receive keyboard input after its stream opens and before xterm has parsed the live marker at the end of replay. In that interval, the keyboard handler discarded the input. The fixture therefore remained blocked reading its next line. The smoke was already polling the after-reopen text for 18 seconds. The earlier first-mount font change did not change the keyboard or replay handlers.

Keyboard input now uses the terminal's existing type-ahead queue during attachment and replay. The live marker flushes it, and closing or failing the attachment discards pending input. The native smoke checks that the worker printed its first line before closing the original host, that the reopened terminal contains that history, and that the same worker read the exact typed line before printing its second line and asking its question.

A controlled comparison withheld the live marker in Chromium and WebKit. The original build sent zero bytes from the typed line. The repaired build sent the exact line and Return once, after the marker. In both cases the historical cursor-position query produced no input to the worker. The standalone passive native reattachment check passed. The full smoke also reached its final section and passed reattachment on both runs, including the final committed UI.

The full local smoke exited with one failure. Its macOS 27 Siri writing-button check requires an awake, unlocked display and this Mac was locked. GitHub's macOS 26 job skips that check. The smoke also reported that it could not time the covered window or request the native microphone, and used its fixture speech service. The real speech model is optional and was absent.

## Outside project activity on Windows

The test's `UnexpectedEof` at line 2214 came from the pending `project.live` read. Immediately beforehand the test watchdog reported that it had killed the core after 60 seconds. The outside CLI read had already succeeded. Its activity signal is best-effort, so a refused signal leaves the command successful and the window waiting.

The CLI canonicalizes its project folder. On Windows this yields a verbatim drive or UNC path. `project.add` normalizes that path with `terminal::folder` before saving it. The live service previously compared the raw incoming path with the stored one. It now applies the same conversion at lookup for both activity and current-window selection, including requests from existing CLI binaries.

Confidence is high. The path representations differ on precisely this platform, and the missed signal explains both the successful command and the blocked read. The full Mac core suite passed (653 passed, 26 ignored), including the exact integration test and the existing drive and UNC normalization cases. All core targets and tests also passed a Windows x64 GNU target compile check on the Mac. Native Windows execution remains for the runner, including the subsequent installer stand-in step, which requires Windows PowerShell 5.1, the Windows .NET compiler and Windows processes.

## Workflow verification

Core and host formatting and Clippy passed. The release host bundled the changed UI and core, all 56 host tests passed, and the ad-hoc signed bundle passed identity, entitlement and deep signature checks. The workflow-rule tests, Mac installer stand-ins and JavaScript syntax checks also passed.

The public site's next step passed the photographed-window turns in Chromium and WebKit. Reattachment is the final section of the smoke script. The Windows install-line stand-ins are the only later Windows test step. Failure-artifact uploads and main-only publication take place on GitHub.
