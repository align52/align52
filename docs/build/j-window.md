The sandbox initially refused the localhost fixture server. With approval, the window checks ran in Chromium and WebKit. The full Rust suite still has two failures.

## Built

| Review item | What the person saw → what they see now | Proof |
| --- | --- | --- |
| A1. Failed Stop | A second close could bypass the first request, and a refusal appeared in the footer. The tab or sidebar entry now keeps its position and history. The ending row gives the reason and keeps keyboard focus on **Stop again** or **Close again**. | `window-join-check.cjs` refused both entry points, compared the row order and focus, then retried successfully in both browsers. |
| A2. Two Settings windows | Saving a sentence could restore an old Sending off work choice. Each window now applies its edit to a fresh read. A sentence that changed beyond recognition offers a reread. | `countdown-check.cjs` opened Behaviour twice against one disposable core, edited a sentence and Sending off work concurrently, and read both changes back from the core. |
| A3. About | A refused check could show Checking indefinitely. About now gives the failure and **Check again**, recovers a missed completion event, and opens the entire release note. A restart failure offers **Restart Align52** and manual recovery on an older host. | The join and window-detail checks exercised rejection, retry, a missed event and restart refusal. They compared the full release note, including an emoji after character 399, a combining accent and the final line. |
| A4. Hidden Home | Running tasks kept Home’s 30-second interval alive behind other content. Hiding Home or covering it with Settings now disarms the interval. Returning refreshes the times and arms one interval. | The join check counted actual interval registrations across visible, hidden, visible and covered Home. |
| A5. Core update | A window with no shared protocol could strand the person at startup. It now shows the running build and live session count, with **Wait for sessions to end** and **Restart now**. A changed count requires another press. A compatible core keeps the workspace usable while waiting. | The join check inspected bootstrap traffic, changed two live sessions to one between display and click, and observed retirement only on the requested action. It also exercised a newer protocol and measured both layouts. |
| A6. Closing and light | A countdown action in another pane could select that pane. Each action now stays with its original process while the selected tab stays selected. Earlier has a plain ground. Dark results have a focus outline. White keys, selected rows and tabs, stages, focused fields and the active Composer retain marking lines. | The process check covered the tab cross, background Stop and project close with a second window open. The join check opened Earlier. The row, frame and flat checks exercised the rendered controls. |
| C. Wording | The assumption action says **Test assumption**. The picture view says **Screen drawings** and the tray tool says **Look**. Package headings say **Left out**, **Already settled** and **Reuse**. Behaviour offers **Do the task**, **Do the task and leave a note** and **Show the plan first**. Scratch displays its saved name. | `words-check.cjs` read the controls in both engines. `guide-check.cjs` compared the guide and README. The join check supplied a personal Scratch name. |
| D. Narrow and delayed states | The empty Composer keeps its draft above its actions. Narrow previews expose Reload preview. Speech-service fields accept a full address and model. The agent menu gives the name priority. Empty Settle offers Close. New task remains usable before the core answers and preserves the typed draft. | All six interactions ran at 360 px in both engines. Composer, preview and speech and agents, Settle and startup. |
| D. Keyboard and recovery | Command-[ returns from Earlier’s focused search field. Stop now after a tab switch ends the original process and preserves the selected tab. A refused Send keeps its destination choices for retry. Cancelling the Welcome folder picker keeps the current step. | The detail check filtered 1,000 multilingual rows before pressing Back. The process and join checks exercised the remaining paths in both browsers. |

### B. Across the window

| Pair | Treatment and verification |
| --- | --- |
| Earlier and project Back | Earlier names Home and shows its platform shortcut. Project breadcrumbs name the local parent. Window-detail and flat checks passed. |
| Build and package actions | Build, Result and Review changes are the shared terms. The table and package action implementations belong to `j-surface`. |
| Move and Send | The number and action stay visible at 360 px. The destination keeps its full name. Window-detail reached the controls, Cancel and the opener by keyboard. |
| Record, Earlier and session times | Events use the person’s clock. Running durations use units such as **6 min**. Record includes the time in the accessible row name even when its clock column is hidden. Record and row checks passed. |
| Stage marks and window status | Narrow window status drops whole lower-priority counts. Its accessible status retains all counts. The join check verified needs and results together. |
| Project paths | The rail preserves the distinguishing folder end. Focus or hover reveals the full path. Window-detail exercised both at 360 px. |
| Welcome and Settings | Both name the Microphone. Agent names and actions take priority. Pressing a Welcome agent’s name reveals its full name and version. The join and Settings checks passed. |
| Failed reads | Picture, drawing, changes and Settings failures name the item and its recovery action. Window-detail, Settings and the flat suite exercised the affected surfaces. |
| Empty chooser and Composer | Empty sections are omitted. The general task field has the single placeholder **Describe a task**. The join check verified the empty Composer and row order. |
| Project navigation and Draw | The stage toolbar precedes the view controls. The tab is **Draw** and the canvas is **Drawing canvas**. The flat and window-detail checks opened and edited the drawing. |
| Terminal result and package return | Results stay beside the work and use Result, Changes and Review changes. The flat suite opened both result surfaces. Package-return controls belong to `j-surface`. |

The project-title family uses Vision’s scaled heading. The join check measured 18, 20 and 23 CSS px on the Part path at small, default and large text.

## Learned

A process can stop correctly while the window still selects the wrong pane. The WebKit regression now asserts both the stopped process ID and the selected terminal ID. A dismissed popup also keeps a painted copy briefly for its exit animation. That copy is inert.

## Turned

- Kept package 31’s **Undo**, **Move to sidebar** and the explicit **Ask** preference. The default ten-second path works inline.
- Used a same-origin Web Lock and a fresh read for Behaviour because today’s save takes the whole document. Sentence edits identify the original text and refuse ambiguous moves.
- Kept release notes whole. About rereads the host’s status after a missed event and offers recovery if the host’s one-minute check produces no result.
- Used the existing 705 pictures for inventory validation. Only the two comparison sheets accompany this join.

## Shared files

`ui/src/workspace/window.css` supplies the heading, status, path, time columns, countdown and core-update layouts. `ui/src/parts.css` supplies the Composer’s marking line. `ui/src/ui.tsx` formats event times. The guide, README, wording checks and browser fixtures use the same visible names. Project-surface edits on this branch are limited to wording, time presentation and selectors that depend on the renamed view.

## For the core and host

- Give `settings.behaviour` field-wise writes or an expected revision. A core-side operation must protect writes from other origins and CLI clients. Stable sentence IDs would also permit unambiguous edits after simultaneous moves.
- Update the generated task-size instruction in `core/src/behaviour.rs` and `core/src/plan_runs.rs`. Preserve the meanings of `just_do_it`, `do_it_and_note_it` and `show_first`, plus personal sentences and their enabled states.
- In `core/src/plan/files.rs`, write **Left out**, **Already settled** and **Reuse**. Read both those headings and **Not handling**, **Cleared first** and **Pieces to reuse** in existing packages.
- Add a restart-only `host.restart` and a structured restart-failed update state. Align the native menus and shortcut descriptions in `host/src/workspace.rs` and `core/proto/src/keys.rs` with the window. Preserve shortcut IDs and bindings.
- Have the host distinguish older and newer builds when protocol versions overlap. For an immediate restart, let the core validate the confirmed live-session set atomically. A window-side count check cannot detect every change between calls.

## Waits

The core and host contracts above remain with `j-core`. Two Rust tests failed in the full run. `a_restart_mid_turn_fails_the_thought_and_starts_nothing` also failed alone at `core/tests/loop.rs:298` when it tried to rename a project record directory before the first plan write. `agent_instructions_follow_the_last_plan_file_and_missing_keys_explain_recovery` received exit 0 instead of 78 after deleting the plan directory. That test passed alone.

## Stand-ins

- `ui/src/workspace/behaviour.tsx` merges independent window edits using the current whole-document operation. Field-wise or revision-checked writes replace that workaround.
- `ui/src/workspace/update.tsx` accepts the existing English restart diagnostic and the proposed structured state. Until the host implements `host.restart`, a rejected restart gives the quit-and-reopen instructions.

## Done when

- **A, B, C and D hold for the window.** The process, interaction and wording evidence is listed against each item above. Native contract work and package-surface ownership are explicit.
- **Window checks pass.** `npm run check` in `ui` passed type checking and all 82 tests. `npm run build` passed. `scripts/ui-check.sh --existing-pictures` passed the live checks and validated 705 existing pictures across 47 screens. `row-check.cjs` passed in Chromium and WebKit with zero named exceptions.
- **Interaction and guide checks pass.** `countdown-check.cjs`, `window-detail-check.cjs`, `window-join-check.cjs`, `words-check.cjs` and `flat-check.cjs` passed in both engines, including 468 flat-surface checks. `settings-rows-check.cjs` passed at all three text sizes. `speech-check.cjs` passed with its synthetic microphone. All 11 guide checks passed.
- **Full Rust green does not hold.** `cargo test --workspace --no-fail-fast` in `core` reported 604 passed, two failed and 25 ignored. The isolated reruns are recorded under Waits.
- **Delivery holds.** Work is committed locally on `build/j-window`. The checkout has no `core/target` or `host/target`.

## Not checked

A signed native installation, an actual app restart, OS-wide shortcut dispatch, physical microphones and personal agent sign-ins were outside these runs. The live process tests used temporary homes and real shell processes. Update tests used a host fixture.
