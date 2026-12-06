# Links review, 3 December 2026

**Item 20, variant B is complete**, including the count destinations and the card-head correction.

A docked line was the project board's rendering of a saved pin. The pin's `part` key names its owner. A note, picture, file or other pin without a manual placement used to appear under that part's card. The List already read that association. The part canvas now reads those same pins by their existing IDs, including pins in older plans. Opening a count makes no plan write.

## 1. Project cards — done

At both 100% and 45% the card ends at its own edge. Each attached entry contributes to its kind's count. The window runs the existing fit algorithm against the measured card rectangle, and the service uses the card alone when finding space for a new part. Saved coordinates stay in place. Connection routing still clears rows attached to a drawing *inside* a part, including a protocol note under an architecture drawing.

The drop target follows the card outline. The number changes in place over 160 ms, or immediately with reduced motion. In WebKit on the review-plan copy, moving one of four notes to the project board reduced the count to three. Dragging it back restored four. The landing outline and the card matched within half a CSS pixel.

## 2. Count and subject links — done

| Entry | Destination |
| --- | --- |
| Mockups | The part canvas, framing and selecting its mockups |
| Diagrams | The part canvas, framing and selecting its state, architecture or choice diagrams |
| Flows | The part canvas, framing and selecting its flows and lanes |
| Proofs | The part canvas, framing and selecting its proof boards |
| Notes, Pictures, Files, Pins | The part canvas, framing and selecting the entries of the chosen kind |
| Rules | Rules, scrolled to this part's rules with their rows marked |
| Open points | The List, opened to this part's outstanding points |
| Project path counts | The List, filtered to Parts or Packages |
| Record and open-point subjects | The subject on its canvas. A historical Record entry whose subject has gone retains its historical destination. |

Tab walks the selected Near card's counts. Enter follows one. Escape and the path back key restore the card selection and project camera. Pressing a count follows directly. Moving beyond the existing drag threshold moves the card. The title face has no count links. List group counts retain their folding control.

On the copy, both engines framed the two mockups together, selected all four notes, marked the single rule and opened Core's four outstanding points. The existing card check also verifies both diagram IDs, a card drag starting on Notes with a single position write, and the absence of dock rows and summaries on both faces.

## 3. Card head — done

The measurements below are CSS pixels at 100%. Chromium and WebKit agreed in all four states (rest, pointer over Mockups, selected, keyboard focus on Mockups). The card measured **280 × 244**. The rectangle of the card and each of its six counts had zero change in position, width or height.

| Measurement | Result |
| --- | --- |
| Tile left / counts left / sentence left | 622 / 622 / 622 |
| Open key right / Open points right | 878 / 878 |
| Tile top / tile left / key top / key right insets | 12 / 12 / 12 / 12 |
| Tile and key | 28 × 28 each, 6 px radius |
| Tile to name | 10 px |
| Title card at 45%, in board coordinates | Tile and name 24 px from the left, tile 48 px, actions 20 px from the top and right |

## Photographs and differences from the proposal

Open the side-by-side gallery. The folder is `shots/review-1203/built/links/` in the shared worktree parent. It includes the approved right-hand stage captured before implementation, both browser engines at 2×, three head states at 3× and the measurements for each state.

The app keeps its 280 px card and picture foot. The sketch shows a 230 px card with three count kinds. Core has six on the photographed copy, so the dense row uses 8 px gaps and breaks “Open points” between its two words. All six numbers share a baseline. Core's sentence and thumbnails come from the plan, with two more previews in its foot. The mockups are separated on the canvas, so the camera frames both with some other, unselected boards between them. The real-plan copy lacked the proposal's four notes. They were added through the service on the disposable copy for the photographs. Read markers may differ between captures as the copy is visited.

## Scope

The view changes are in the workspace board, card, part canvas, List, Rules, Record, challenges, project facts and navigation. Outside those views, `ui/src/capture.tsx` prevents dragging a scoped pin into the composer from also adding its part. In `core/src/plan/board.rs` the initial placement calculation dropped its obsolete dock-height allowance and the existing size test now covers an attached project note. The six affected page checks are listed below.

## Verification

| Command | Exit and result |
| --- | --- |
| In `ui/`, `npm run check`, `npm test`, `npm run build` | 0 each. TypeScript passed. Each unit run passed 139 tests. |
| `node --check` on each of the six changed scripts below | 0 each |
| `ruby scripts/workflows-test.rb` | 0. 13 runs, 409 assertions. |
| `node scripts/part-canvas-check.cjs`, then with `--webkit` | 0 each |
| `node scripts/outline-check.cjs`, then with `--webkit` | 0 each |
| `node scripts/board-hands-check.cjs --webkit` | 0 |
| `node scripts/tools-check.cjs --webkit` | 0 |
| `node scripts/frames-check.cjs --webkit` | 0 |
| `node scripts/record-check.cjs` | 0, Chromium and WebKit |
| In `core/`, `cargo build --offline --locked --features fixtures --bin align52 -j 3` | 0 |
| In `core/`, `cargo fmt --all --check`, `cargo clippy --offline --locked --workspace --all-targets -j 3 -- -D warnings` | 0 each |
| `node scripts/same-page-look.cjs --plan "$plan_copy" --core core/target/debug/align52 --out "$shots" --board-only` with temporary capture hooks | 0 at 2× and 3× in both engines. The 2× run also checked camera restoration and the WebKit drop. The subject-link photographs use the same command. |
| `node scripts/same-page-look.cjs --plan "$plan_copy" --core core/target/debug/align52 --out "$shots" --parts core` | 0 in both engines, with the original review plan and the standard capture script. |
| In `core/`, `RUST_TEST_THREADS=2 cargo test --offline --locked --workspace --no-fail-fast -j 3` | 0. The placement regression passed and the suite retained its ordinary manual-test exclusions. |
| `git diff --cached --check` | 0 |

`core/target`, `host/target` and `host/binaries` were absent after cleanup. `df -h /System/Volumes/Data` exited 0 and reported 926 GiB total, 809 GiB used, 80 GiB available and 92% capacity.

No unrelated functional failure surfaced. Vite reported its large-chunk advisory and Cargo reported the existing future-compatibility warning for `conch-parser`.

Full implementation commit. It also resolves with `git log -1 --format=%H --diff-filter=A -- docs/build/review-links.md`.
