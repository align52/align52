# Pictures review, 3 December 2026

**Pictures is complete on `build/rv-pictures`.** A press opens the chosen picture and its sentence in the same picture-panel component used beside a terminal. It fits on opening. A double press switches between fit and 100% of the intrinsic image dimensions. Pinch or Command-scroll enlarges further, dragging pans, and the arrow keys follow the part’s pictures. Escape returns focus to the opening picture and restores the reading position. A narrow project pane gives the picture its full width.

| Place | Before this round | Result |
| --- | --- | --- |
| Document | Pressing a chapter picture selected the entry. Pictures attached under other entries had no opening action. | Done. The picture opens the panel. Its caption retains the entry action. A single picture fills the available column up to its own width, two share it, and longer strips show a partial neighbour. Hover adds one ice hairline. |
| Part List and other inline pictures | The cover strip, images beside expanded entries, open pin details, Look galleries, before-and-after comparisons and saved result pictures had no enlargement action. Recording transport had its own controls. | Done. The image opens the panel, including the saved file for a result snapshot. Recording controls remain available. |
| Rows, card foot and canvas | A part’s group thumbnail opened its board. An outline mockup row selected the entry and offered “Show mockup on canvas.” A card foot selected the card. A canvas press selected the mockup and a double press framed it. Pin rows selected their entry. | Existing actions retained. |
| Record | A picture-write row showed a glyph and a statement. Pressing followed the written thing to its canvas or opened the record detail. | Existing action retained. The Record has no reduced image to enlarge. |

## Comparison and photographs

The approved stage 07 shows a Build chapter with one placeholder and supplies the chapter alignment. The package brief supplies the viewer behaviour. The owner’s screenshot 92 shows the strip above an individual part’s List. Both that strip and the actual Document chapter were photographed. Project surface on the current copy has nine pictures. Its Document places a flow before the strip, and the strip shows two whole images and the edge of a third. The photographs retain the real aspect ratios and captions. The hover ring leaves their positions fixed.

The comparison gallery pairs the stage with 24 real-window photographs at 2× and links to the original files. Both engines show rest, hover, fit, 100% and Escape in both views. The Document also shows a panned detail and the next picture. Escape restored the Document to scroll position 3060 in both engines. Chromium reached 188% with a simulated Command-wheel event and WebKit reached 175% with a simulated pinch. The input check used browser events. The real-plan photographs exercise drawings. Recording playback and saved result snapshots were not exercised in that sequence.

## Integration hunks

The Document, picture renderer and part strip own the visual changes. Outside those components, `project.tsx` and `deck.tsx` host the panel in Project and Result. `part.tsx` accounts for the complete strip when rendering the remaining galleries. `part-list.tsx` and `board-pin.tsx` pass the opening action to an expanded pin detail. `authored.tsx` supplies the two versions of a changed picture. `picture-live.tsx` keeps the controls with a fullscreen recording. The `--pictures-only` branch in `scripts/same-page-look.cjs` uses its existing disposable-copy service.

## Verification

| Command | Exit | Result |
| --- | --- | --- |
| `cd ui && npm run check` | 0 | TypeScript and 139 tests |
| `cd ui && npm test` | 0 | 139 tests |
| `cd ui && npm run build` | 0 | Production bundle |
| `node --check scripts/document-check.cjs` and `node --check scripts/same-page-look.cjs` | 0 each | Script syntax |
| `ruby scripts/workflows-test.rb` | 0 | 13 tests, 409 assertions |
| `node scripts/document-check.cjs` and `node scripts/document-check.cjs --webkit` | 0 each | Exact file opens, Escape restores the opener and scroll, existing Document behaviour passes |
| `node scripts/same-page-look.cjs` with the plan and service arguments from `briefs/rv-fit.md`, the pictures output folder and `--pictures-only` | 0 | Chromium and WebKit sequentially, at 1440 × 900 and device scale 2 |
| `git diff --check` | 0 | Clean |

The first Chromium check found a stale expectation in the existing Document check. A docked note now belongs to the Rehearsal timer canvas after the links package. Its assertion now checks that exact destination. During photography the service reported its live-watch limit and read the temporary plan on demand. The production build reported its existing chunk-size warning.

Neither `core/target` nor `host/target` exists in this worktree. The Data volume reported 74 GiB available and 92% capacity.

The final commit hash is recorded with the photographs. It is also available with `git log -1 --diff-filter=A --format=%H -- docs/build/review-pictures.md`.
