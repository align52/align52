# Window review

**The report and eight comparison sheets are ready. The final browser verification and closing commit are blocked by the resumed session’s permissions.**

The largest improvements are visible at 360 px. A person can identify the project, reach the full folder path, choose an agent without covering the draft, and reach Cancel in a long Move dialog. Undo kept the selected shell process running while a second countdown continued.

## Screens

The baseline covers **23 screens at 360, 720 and 1280 px**, with small, default and large text in Chromium and WebKit. That is 2,070 pictures across the empty, one, many, longest and failing fixture sets. A fixture name describes its input. Some screens show the same state for several inputs.

| Screens | States and interactions examined |
| --- | --- |
| Home, Earlier | No open project, one project, many projects, needs-you rows, search, long names, status counts and Back to Home |
| Welcome projects, Welcome agents, Welcome voice | Folder picker, agent choices, microphone, setup failure, Skip and completion |
| Terminal, Find, Session | Project path, sidebar, tabs and splits, scrollback, matches, no matches, session details, follow-up and stop |
| Reply, Send, Capture, Agent menu | Multiple answers and destinations, empty and populated drafts, refusal, selection by keyboard and pointer |
| Move, Close tab, Close workspace, Stop | Long choices, dialog placement and focus, tab and session countdowns, workspace countdown, simultaneous deadlines, Undo and expiry |
| Preview, Picture, Draw | Empty and populated previews, failed reads, narrow splits, drawing controls and canvas in a pane |
| Speech, Notch | Consent, listening, transcription, synthetic microphone failure, idle notch, one and several waiting items |
| Result, Settle | Result and Changes views, retained work, discard wording and changed-line counts |

Raw pictures are under each screen’s `window` directory. `before` is the original build, `first-pass` is the first repair build, and the direct engine directories contain the later captures. The first repair pass produced 1,602 pictures. The later pass produced 1,115, including focused-path and agent-selection pictures. The countdown screens also have 21 pictures from live shell fixtures in `process`. Screen pictures

## Repaired

| What the person saw | What they see now | Files and pictures |
| --- | --- | --- |
| Empty Home offered Draw and New task beside Open a folder. The project path could disappear entirely. The narrow status rail clipped later counts. | Empty Home offers Open a folder. A focused or hovered project name reveals the full path. The rail shows its highest-priority count, with all counts available to assistive technology. | `workspace/home.tsx`, `main.tsx`, `window.css`. Home and project path |
| Small dialogs sat high. Long choices could push Move or Send past the window edge. Returning from a popup could lose keyboard focus. | Dialogs sit in the centre. Choices shorten at their ends, keep their full accessible names, and leave the footer visible. Closing a popup returns focus to its opener when available. | `workspace/sheets.tsx`, `model.ts`, `window.css`. Session details and Move and Send |
| Earlier showed Escape beside Home. The Project tab did not show its switching key. | Earlier says “Back to Home” with the platform shortcut. Find names the surface it searches. A Project tab sharing its strip shows its switching key. | `workspace/main.tsx`, `chrome.tsx`, `deck.tsx`, `terminal-find.tsx`. Navigation |
| Choosing an agent could cover the Composer’s draft and action row. The placeholder rotated. A refused draft still offered Start. | The agent has its own row. Its selected option is visible, and the menu opens above the draft when space permits. The placeholder stays put. A failed send retains the draft and offers “Send again”. A follow-up addresses the existing session. | `capture.tsx`, `rings.tsx`, `weights.tsx`, `workspace/session.tsx`. Composer |
| A countdown named a program without distinguishing the tab being closed from the session being stopped. | The row names the target and action. The deadline and Undo stay alongside the immediate action. Full commands are available on focus or hover. Two processes, expiry, second press, Escape, Undo and retained history passed in both engines. | `workspace/countdown.tsx`, `sheets.tsx`, `model.ts`. Live countdowns |
| Speech consent left the recipient implicit. Discard could read as deletion of the original project files. | Consent names the service and the moment it receives the recording. Microphone and model failures have named recovery actions. Discard identifies the working copy, branch and change counts. | `workspace/consent.tsx`, `welcome.tsx`, `speech/record.ts`, `changes.tsx`. Speech and changes |
| A preview could squeeze another split into an already narrow pane. The notch reserved its maximum width for short recording labels. | A narrow preview shares its terminal’s tab strip. Draw opens in the workspace. Picture and drawing failures name the item to read again. The recording requests space for its label, up to the existing maximum. | `workspace/model.ts`, `preview.tsx`, `picture.tsx`, `draw.tsx`, `scratch-canvas.tsx`, `notch/main.tsx`. Preview, Draw and notch and Read retries |
| A failed terminal open displaced the activity footer. About truncated release notes and confused a failed restart with a failed update check. | The affected pane offers a retry. Earlier and Session also show history-read failures locally. About can show the whole release note and distinguishes a failed restart. | `workspace/deck.tsx`, `model.ts`, `past.ts`, `update.tsx`. Dedicated before-and-after pictures for these failures are outstanding. |

## Words

Applied sentence case to the window commands and used the reviewed names for New task, New terminal, New project, Open terminal, Session details, Find in terminal, Find in Earlier, Show sidebar, Hide sidebar, Split right, Split down, and terminal text size. The project is “Scratch”, its drawing tab is “Draw”, and its canvas is “Drawing canvas”. Agent and weight controls, preview and drawing retries, speech consent, failure messages, counts, percentages and elapsed times use the reviewed wording. The user guide reflects the window, shortcut and narrow-preview changes.

Kept **Undo** on countdowns and **Move to sidebar** on the tab action because package 31 explicitly names those controls. Kept the project Composer’s context-specific prompt where the plan asks for it. “Restart Align52” awaits a host operation that can perform the action.

## Shared files

- `ui/src/workspace/window.css` controls dialog centring, narrow title and status rows, countdowns, Composer placement and control targets.
- `ui/src/parts.css` supplies the agent option’s selected and keyboard-focus states and gives its name space before the activity summary. Removed styles for the retired rotating placeholder.
- `ui/src/way.css` brings the reply microphone to the shared 24 px control height.
- `ui/src/ui.tsx` formats elapsed times consistently, including “40 s”, “6 min” and “2 h”.

## For the core and host

- Align the macOS menu in `host/src/workspace.rs` and shortcut descriptions in `core/proto/src/keys.rs` with the reviewed window labels. Otherwise the same command has different names in the window, native menu and shortcut settings.
- Give update failures a structured operation and expose a restart-only action in `host/src/update.rs`. The window currently recognises the host’s restart diagnostic. About can then offer “Restart Align52” without repeating an installation.

## Owner’s call

For manually arranged terminal splits that become very narrow, keep the arrangement and let the person choose **Focus pane**. Automatically collapsing every split would change the workspace they arranged. The repair changes where an associated preview sits.

## Not checked

The final UI type check, all 82 unit tests and production build passed. Before the last corrections, the repository UI check completed 2,079 row measurements with zero exceptions and verified the 705-picture inventory. Composer, closing, detached windows, links, terminal sizing, older-core compatibility, speech, voice and cleanup checks passed during the review.

The later browser matrix stopped before every state had a new picture. The final static checks passed for the 705-picture inventory, named CSS values and 11 keyframes. I inspected the overviews for all 23 screens, the five-state narrow comparisons and enlarged details. Individual enlarged inspection of every capture, every control state, the thousand-row search with multilingual names, and the countdown matrix at all nine width/text combinations remain unverified. The independent process checks used 1100 × 660 px.

The final pictures exposed a Composer row-order error with no agent, clipped preview actions, cramped speech-service fields, and a truncated agent name. I corrected those, the empty Settle text, and a Capture fixture that accidentally supplied a session ID. Those corrections passed type checking and the build. Their new pictures are outstanding. The last delayed-start run exposed a New task button disappearing before the core answered. I changed the condition to wait for the core. The flat suite reached WebKit before a Board-to-Part selector matched two images. I tightened the selector to wait for the Part view. Neither final browser rerun completed. The notch’s native hit area and the installed window were outside this browser-only review.

The two repair commits on `build/l-window` are `7026f11e` and `77f1d36d`. The report, comparison sheets, remaining evidence and late corrections are present in the worktree. The resumed sandbox denied browser launch, loopback listening and creation of the linked Git worktree’s `index.lock`. The closing commit and clean status remain outstanding. This copy contains no `core/target` or `host/target`.
