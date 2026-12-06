# Project screen review

## Screens

The review covers **17 routes at 1280, 720 and 360 px in Chromium and WebKit at default text size**. The empty, one, many, longest and failing fixtures account for 510 before/after pairs. Additional interactions bring the total to 660 pairs. A missing item sometimes opens its parent or folder start. The small- and large-text picture requirement remains open. Screen captures

| Screen | Additional states and interactions |
| --- | --- |
| Board | Selected card, selection keys, eleven tool examples by pointer and keyboard, four connection kinds, drag, drop, copy, cut, duplicate, Undo and rejected file. |
| List | Five sorts in both directions, narrow sort control, scrolling to the thousandth part and opening it by keyboard. Names included Japanese text and emoji. |
| Part | Card face, stage, open challenges, part tools, step creation, part navigation and narrow heading. |
| Vision | Four lines, inline edit, rejected save, a second writer, comparison and cancellation. |
| Build | Ready, waiting, building, returned and kept packages, dependencies, usage and opening the relevant package. |
| Challenge | Assumption, gap, contradiction and unclear point, open and resolved rows, written answers and the disposable trial. |
| Look | Mood picture, design rules, populated and absent theme, unreadable theme file and successful retry. |
| Package | Brief, agreed picture, Build action, activity failure and retry control. |
| Package edit | New and existing briefs, empty required fields, inline field editing, rejected save and reading a newer brief. |
| Package return | Expanded and collapsed details, report with and without an agreed picture, Keep and Discard. |
| Result | Report and Changes views, failed read and a long diff with a known changed-line total. |
| Record | Day groups, initial loading, failed read, earlier entries, Decisions filter, keyboard opening and an item removed from the plan. |
| Registry | Mapped, unmapped and externally changed code, long paths, failed registry, failed suggestion and failed excerpt. Retried the last two independently. |
| Project details | Path and back navigation, Look summary, file groups, outside changes and the project’s Git switch in Settings. |
| Draft | Proposed vision and parts, selecting a proposal, amending wording, accepting the draft and reopening it. |
| Editor | Board Purpose and general part editor, focus, cancellation, stale revision and the saved wording beside a multilingual draft. |
| Settle | Working-copy and branch names, a live fixture session, cancellation and singular change counts. |

## Repaired

| What the person saw | What they see now | Owning files and picture |
| --- | --- | --- |
| At 1280 px the fact after Vision read into Plan. At 360 px the tool rail took width away from the selected card’s keys. | Each stage has 4 px between name and fact and 32 px to the next stage. The selection row spans the pane and brings the whole focused key into view. | `project.css`, `board.tsx`, `board.css`, `tool-tray.css`. Board |
| Package described three pieces for Codex. A rejected drop could print its reason over a card. | The example names the work, its drawing uses the named motion timings, and the refusal uses nearby clear space when available. | `figures.ts`, `tool-tray.tsx`, `board-hands.tsx`. Tools and drop |
| A selected connection had an ambiguous delete key and a cramped label. Its pointer target shrank with the board. | The key names the selection. The label field has room of its own and the line keeps a 24 px hit stroke across zoom. The four existing line endings and reference dashes are preserved. | `board.tsx`, `connections.tsx`, `connections.css`. Connections |
| The Part heading enlarged the amber dot like a tool drawing. Challenge questions and outcomes shifted horizontally from row to row. | The dot keeps its own size. Kind, question and outcome align down the section. The heading follows the text-size setting. | `tool-tray.css`, `challenges.tsx`, `challenges.css`, `project.css`. Part and Challenge |
| An absent theme took nearly half the Look page. Registry paths had a gap inside the filename. Failed reads offered little recovery. | The mood picture uses the available width. Paths read continuously. Each failed theme, excerpt or suggestion names its file and offers its own retry. A failed registry hides actions that require its contents. | `look.tsx`, `registry.tsx`, `project.css`. Look and registry |
| The Vision and general editors let a person adopt a newer revision without seeing its wording. An empty package editor lost its Save key. | Compare edits shows the saved wording alongside the draft. A stale package can reopen the current brief. Unavailable Save stays visible, and closing an editor returns focus to an available control. | `vision.tsx`, `project.tsx`, `vision-build.css`, `project.css`. Editors |
| Build and the brief named the same action differently. Record put detail before time and could lose the filter key during a reload. | Build and Result now match their destinations. Record reads in actor, action, time and detail order. Its filter remains available during a change. | `build-table.tsx`, `packages.tsx`, `package-result.tsx`, `part-list.tsx`, `project-record.tsx` and its CSS. Build and Record |
| Discard sounded as though it deleted files from the original project. The long-diff count included context and hunk headings. | Discard names the working copy and branch. The diff counts changed lines, including changes whose text begins with plus or minus signs. The project preference spells Git consistently. | `changes.tsx`, `sheets.tsx`, `project-settings.tsx`. Working copies and Settings |

The repairs and six sheets are committed locally on `build/l-project`. The working tree is clean and nothing was pushed.

The final UI type check, 88 unit tests, production build, eight guide tests and 705-picture inventory passed. During the review, the two engines passed 468 flat-surface checks and the project, board, connection, tool, challenge, registry, package, row and Record suites. The independent typography check measured 209 keys at small text, 418 at default and 209 at large.

## Words

- Took **Build**, **Result**, **Review changes**, **Read package activity again**, **Keep the plan in Git**, **1 open point** and **1 token**, with plurals for other counts.
- Took **Delete connection**, **Delete {n} connections**, **Delete selected pins and connections**, **Connection label** and **Build the steep timer** for the drawing and its accessible example.
- Took **Compare edits**, **The package brief changed.**, **Read current brief**, **Ask for a suggestion**, **Read code again** and **Read theme again**, with the named item or file in each failure.
- Took the Record sentence **{actor} {action} at {time}**, adding the detail only when present. Took the specified Discard, cleanup and diff-preview wording. The guide now describes comparing drafts, opening the diff and removing a working copy after Keep. [User guide](../../site/docs/index.html)
- Kept **Try it** because Foundry explicitly names the assumption action. The shared picture viewer’s **Read again** also appears inside Package. Its owner has the specified **Read picture again** change in the words review.

## Shared files

- `ui/src/drawings/figures.ts` owns the visible Package example. The drawing and its accessible description now agree.
- `ui/src/changes.tsx` owns the working-copy language and diff counts for all result surfaces. `ui/src/workspace/sheets.tsx` renders those values in Changes and Settle.
- `site/docs/index.html` carries the corresponding user-guide updates. The project changes use the existing dark tokens.

## For the core and host

- The core still emits “1 open challenges” and registry diagnostics that refer to “reconcile”. The part name and singular count are available to the core. [Challenge](../../core/src/plan/challenge.rs) and [registry](../../core/src/registry.rs)
- The worker brief and plain-text report reader use “Turned”, while the window shows “Changed from the plan”. Accept both headings and preserve the stored JSON field. [Packages](../../core/src/packages.rs)
- Keep can commit the changes and then fail to remove the copy. The window currently distinguishes that outcome from a checkout race using diagnostic prose. A structured outcome would let both callers identify the correct recovery. [Working-copy settlement](../../core/src/isolate.rs)
- No core or host files changed in this review.

## Owner's call

- Keep **Try it** for this join. If the owner wants the object named on every action, change the window and guide together to **Test assumption**.
- Keep **Look** for the design space. If the picture destination needs a clearer distinction, use **Screen drawings** for that collection and preserve existing saved picture classifications.

## Not checked

- I inspected enlarged details from all 660 retained before/after pairs, plus full frames and the six repair sheets. Small- and large-text pictures are missing. The original capture driver changed a DOM attribute that the workspace reset on redraw. I excluded those files and changed both drivers to write the fixture preference and assert the computed scale before capture.
- The resumed sandbox denied the local fixture server and headless browser launches. The browser connector also required unavailable approval. This blocked replacement pictures, a final complete `ui-check.sh` run and browser verification of the last focus and field-width edits. Sheet 2 predates the final connection-field widening. The long-diff and singular-count extra pictures are from WebKit.
- The interaction suites exercised documented shortcuts, pointer operations and representative focus paths. Every control state, every focus transition after Undo or removal, and the full continuous zoom range remain unverified.
- The browser fixtures exercised reduced motion, CLI arrivals and disposable agents. Native windows, personal agents, live provider calls and the installed applications were outside this review. No core or host target directory was present in this checkout.
