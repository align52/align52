The sandbox refused the local fixture server. With approval, the checks ran in Chromium and WebKit.

## Built

| What the person saw | What they see now | Proof |
| --- | --- | --- |
| Answering a challenge on a pin asked the drawer to rewrite the part. | Written and drawn answers name the original pin and give its scoped read. A written correction can be pinned beside the original. If sending a saved drawing fails, **Read answer back** retries the same request. | The pin and drawn-answer checks inspected the outgoing task. A refused send and retry produced one saved drawing and one challenge answer. |
| A detailed sketch could break the task before the agent saw it. | A project draft and an unassigned draw-back save the SVG and send its absolute path and caption. A part drawing asks the agent to read the part and its mapped source. | A 9,600-point sketch crossed two upload frames in each route. The checks read the saved SVG and inspected the task text. A disposable worker followed the part read in the flat check. |
| Map code could ask a signed-out helper and hide its refusal. | Suggestions wait for sign-in. The affected code row shows the provider’s reason and offers **Ask for a suggestion**. | The registry check moved from waiting to signed in, refused the first request and returned a suggestion on retry. |
| A long package conversation could prevent the project from loading activity. | Home, the notch and project views request summary pages. Opening a package’s message count reads the first conversation page. **More messages** continues from the saved cursor. | Seventeen 63,000-character handoffs exceeded one reply. Both engines recovered from a refused second page and displayed all seventeen messages in order. The device calls below were supplied by a fixture. |
| Command-Shift-Z undid another board edit. | Command-Z goes back and Command-Shift-Z reapplies that edit in the same project and window. A new edit clears Redo. | Real-core board and connection checks restored grouped files, a duplicated part, cut children and their order, a line label and a converted pen stroke. |
| Moving a pin hid Vision’s undo. Restoring wording could seal a previously unagreed line. | **Go back** follows the edited line across unrelated changes and disappears when that line changes. Restoring a line also restores its earlier agreement. | The real core restored an agreed Purpose. The protocol fixture restored an unagreed line after a board move and invalidated Undo after another edit to that line. Older cores explain when they cannot restore the seal. |
| A changed agreement hid the send-off key on a ready package. | **Changed** stays visible alongside **Build** when the package’s dependencies are kept. The table and brief use **Build** and **Result**. Home uses **Result** for returned work. | Both package entry points dispatched. An unmet dependency stayed waiting. The table’s Build key passed a pointer hit check at 360, 720 and 1280 px. |
| The window replaced the stored Scratch name. | The sidebar and window use the name delivered by the core, including subsequent renames. | The client regression failed on the original build. It now passes for the snapshot and the change stream. The project-surface check used a renamed Scratch project. |
| A settled challenge opened as read-only prose. | A person can correct its answer or reason, or reopen the point. If another window changes the resolution, the editor preserves the draft for comparison. | The fixture refused a stale correction, supplied the other window’s answer, then accepted the corrected answer and reopened the point. |

## Learned

On a crowded board, captions pushed the selected connection’s controls 142 px from its midpoint. The controls now stay by the wire and captions move around them. Both engines passed the existing 90 px proximity check, card clearance and a new 15-character minimum for the label field.

## Turned

Board history belongs to each project in each window. Vision keeps one undo per line. A corrected challenge answer starts its own read-back. Retrying that read-back keeps its request ID.

## Shared files

- `ui/src/workspace/project.tsx` routes Vision edits to line-specific history. `plan-reader.ts` accepts a restore as a watched plan write.
- `ui/src/client.ts`, `workspace/main.tsx` and `workspace/sidebar.tsx` preserve the core’s project name. `workspace/model.ts` accepts the request ID for a drawing retry.
- The user guide, command guide, browser fixture and UI check script changed alongside the behavior.

## For the core and host

| Device operation | Contract needed by the window |
| --- | --- |
| `package.summary` | Accept `{project_id, cursor: string \| null}`. Return bounded pages with `{runs, checks, choose_reviewer, message_counts, next: string \| null}`. Counts are keyed by package. Cursors refer to one consistent read. |
| `package.messages` | Allow a device to pass `{project_id, package, after: number \| null}` and return `{messages, next: number \| null}`. Keep the existing session-scoped form. |
| `package.build` | Accept `{project_id, package, attempt}` and resolve the worker from Settings. The window uses this form when the core advertises `package.summary`. |
| `plan.restore` | Accept `{project_id, at, change_rev, if_rev}` and return `{rev}`. Verify the named line still has the saved edit. Atomically restore its preceding content and seal, including an absent line or a changed agreement. |
| `challenge.revise` | Accept `{project_id, part, point, expected, resolution}` and return `{rev}`. Compare the stored resolution with `expected`. The replacement is `{state:"open"}`, `{state:"answered", words}` or `{state:"aside", reason}`. A stale write returns a conflict. Publish a successful change to the watched plan and Record. |

## Stand-ins

`ui/src/workspace/surface-protocol.ts` declares the pending contracts. `scripts/join-surface-check.cjs` exercises them until the core implements them.

## Waits

Older cores still use combined package activity, so their frame limit remains. Settled-point writes and exact restoration of an earlier unagreed or changed seal also await the core join. No host change is required for these repairs.

## Done when

- The focused browser runner passed nine cases in each engine. All nine reproduced on the original window in both engines. The UI type check, 83 unit tests, production build and 10 guide checks passed.
- Chromium and WebKit passed the project-surface, project-picture, Vision/Build, Record, board, board-hands, connection, challenge, package and registry checks. The flat suite passed 468 checks. `scripts/ui-check.sh --existing-pictures` passed and verified the existing 705-picture inventory.
- Captured the 1,020 missing small- and large-text project frames across 17 screens, five states, three widths and two engines. The capture checked the computed text scale. Three comparison sheets are retained. Project, Vision and Build, final connection field, parts, challenges, Map code and Record.
- The Rust workspace had **605 passed, one failed and 25 ignored**. At `core/tests/loop.rs:298`, the restart test tries to rename the shared Record directory before a first plan entry creates it. The failure reproduced serially. The test needs a seeded plan or the private Record location.

## Not checked

Native windows and live external providers were outside this browser run. The new device calls still need an end-to-end run against the joined core. The branch is local, the worktree is clean, and both target directories are absent.
