# Every size observer that resizes what it observes

A hosted Mac failed the third time in the Board job with `AssertionError ... 'ResizeObserver loop completed with undelivered notifications.'` at `scripts/part-delivery-shots.cjs:268`, in WebKit at 1180 px after the 360 and 720 px passes (hosted job 46543684239). The two earlier repairs each found one observer by reproducing a timing: the Composer and the flow grid in [ci-green.md](ci-green.md), the Board card in ci-green3.md. This record covers all 14 observers in the window at once.

## What the error means

A browser delivers size notifications after layout. A callback that changes the size of an observed element during that delivery leaves a notification that the same pass cannot deliver, and the page reports the error. A fast machine usually has the layout settled and nothing to correct, so the error depends on timing. The cause does not: the callback wrote layout during delivery.

## The detector

`scripts/ro-guard.cjs` replaces `window.ResizeObserver` in every Playwright context before any page script runs.

| Step | What it does |
| --- | --- |
| Wrap | Each observer keeps the elements observed through it. Every wrapped callback runs the original. |
| Before | Layout sizes (computed width and height, client width and height) of every element observed through any observer. Computed sizes carry no transform, so a board camera zoom is not a resize. |
| After | The same measure after the callback and the three microtask turns that follow, which covers a Preact redraw and a layout effect that redraws again. |
| Flag | An observed element whose size differs, or an element first observed during the delivery. The record names the callback's text, the element (tag, classes, data attributes) and both sizes. |
| Fail | The check prints the record when it happens and exits with status 1 when the process ends. |

A deliberately resizing callback in a scratch page is flagged in Chromium and WebKit (37 and 18 records in 300 ms), and the process exits with status 1. The detector measures what a callback does, so it flags on any machine.

Limits. It sees only code that runs during delivery. A write made later in the same task, or one that depends on a state this Mac never reaches (a font arriving at an unlucky moment), is not flagged. For those the callbacks were read as well, below.

## All 14 observers

Reached lists the page checks whose first delivery was recorded in an unrepaired trace (`flat-check`, `board-check`, `state-pictures`, `surface-shots`, the board lane) or, for the Composer, in a run with `field-sizing` support forced off.

| Observer | What the callback writes | Verdict | Repair |
| --- | --- | --- | --- |
| `capture.tsx:341` Composer field | Textarea height, already in a frame (ci-green.md) | Clean. Reached only where `field-sizing` is missing, so it was reached with that support forced off in Chromium and WebKit. | None |
| `workspace/settings.tsx:307` list of sections | `orient` redraws the open section | Flagged in `flat-check`, both engines: the Agents list (`div.list`) grew from 560 to 637 px inside the callback, because the redraw reran the Agents marks. | Redraw in the next frame |
| `picker.ts:109` menu | `maxHeight`, `--picker-width`, `left`, `top` of the observed menu | Not triggered (24 deliveries). A menu that is observed and written is the same shape as the Composer. | Position in the next frame |
| `workspace/part-sections.tsx:49` flow grid | Column count, redrawn | Not triggered (58 deliveries). The width probe from ci-green.md keeps the observed element out of the redraw. | Column count redrawn in the next frame as well |
| `workspace/board-hands.tsx:191` transfer label | `left` and `top` of the observed label | Not triggered (6 deliveries). | Place in the next frame |
| `workspace/board-view.ts:151` board port | Camera, which is a transform, and the refit of an open editor | Clean. No layout size changed in 192 deliveries in the integration run and 201 in the others. Not deferred: the open editor still refits when its pane changes (ci-green3.md). | None |
| `workspace/agents.tsx:190` Agents list | `data-cut` on the lines, which shows or hides their Version row | Not triggered (12 deliveries) alone, but it is the element the Settings callback resized. | Marks written in the next frame |
| `workspace/connections.tsx:590` connection keys | `left` and `top` of the observed keys | Not triggered (8 deliveries). | Place in the next frame |
| `workspace/board-keys.tsx:150` selection keys | `transform` and `visibility` of the observed keys | Clean. Neither changes layout size (342 deliveries). | None |
| `workspace/deck.tsx:113` deck | A timer measures the deck | Clean, nothing written during delivery. | None |
| `workspace/board.tsx:539` Board cards | Frame, as in ci-green3.md | Clean (273 deliveries). | None |
| `workspace/terminal.ts:161` terminal viewport | A 100 ms timer refits | Clean. | None |
| `workspace/form.tsx:111` Choice rows | `--side` and a redraw of every row of the section | Not triggered (78 deliveries). The redraw changes what the observed cell holds. | Fit in the next frame |
| `motion/engine.ts:326` motion view | `data-small`, which only sets `visibility` | Clean. | None |

The one write path is `nextFrame` in `ui/src/frame.ts`: it asks for one run in the next animation frame however often it is called, and its `cancel` runs in each cleanup. Unit test: `ui/src/frame.test.ts`.

## What I could not establish

The detector did not flag the page that failed on GitHub. `part-delivery-shots` raised no record here: twice with the scratch detector on the unrepaired window (both engines, three widths, every screen), and in every guarded Board lane run after the repairs. So the GitHub error may have come from a state that only a slow machine reaches, from one of the flagged-by-reading observers above (the picker, the transfer label and the Agents list are not on that page; the flow grid, Board cards, Composer and Board camera are), or from a write that this detector cannot see. It does not show that the error cannot return. It does remove every callback that writes layout during delivery, and any future one fails with its name instead of the browser's message.

## Verification

All commands ran from the worktree root with `CI=true` and a fresh short `RUNNER_TEMP`.

| Command | Exit | Time |
| --- | --- | --- |
| `npm run check` in `ui/` (tsc and 89 tests) | 0 | under 1 s |
| `npm run build` in `ui/` | 0 | under 1 s |
| `node --check scripts/*.cjs` | 0 | |
| `ruby scripts/workflows-test.rb` (12 runs, 409 assertions) | 0 | 3 s |
| `scripts/ci-pages.sh integration true` | 0 | 334 s |
| `scripts/ci-pages.sh layout` | 0 | 519 s |
| `scripts/ci-pages.sh workspace-pages` | 0 | 183 s |
| `scripts/ci-pages.sh integration true` with four `yes` processes | 0 | 343 s |
| `node scripts/render-site.cjs` and `node scripts/verify-pages.cjs --fresh --stamp` | 0 | PASS |

The Board lanes with the guard recorded flat 153 s, board 228 s, default pictures 80 s and countdown 26 s, no slower than the numbers in ci-green3.md. A standalone `flat-check` ran in 150 s and 153 s without the guard and 152 s with it.

One standalone guarded `flat-check` exited 1 after 101 s, and its output went to `/dev/null`. The guard reports at the end of a run, so a guard failure takes the whole 150 s; the check itself stopped early. Eleven more guarded `flat-check` runs (four under four `yes` processes) and five unguarded ones passed in 150 to 177 s. I could not reproduce that one failure and cannot say what it was.

The guard stayed in as a permanent check. `ci-pages.sh` sets it through `NODE_OPTIONS`, and `check-browser.cjs` loads it for the checks that run at a desk.
