# Statistics review, 3 December 2026

**13. Sub-agent explorer — done.** Every counted child of the displayed session has its own block and list row, in descending token order. The service reads Claude’s recorded description, name or kind and Codex’s spawn assignment, nickname or role. The recorded file or thread ID identifies a child when those fields are absent. Distinct counted models stay visible. Reading older files for labels preserves their token counts. The wire still sends `more_sub_agents: 0` for older clients.

Hovering a block previews its facts. Clicking or pressing Enter pins it, and clicking again or pressing Escape releases it. Arrow keys move through the strip. A list row lights its block on hover and pins it on press. The resting head gives the combined tokens and session share, as requested in the brief. The strip shares its left edge with the Sub-agents bar. It scrolls locally when the pane is too narrow for every block at minimum width.

**14. Lines per part — done.** The added and removed totals use patina and fail, with a true minus. The two segments use the measured proportions. Zero changes show the two totals and omit the bar. The largest mapped part sets the scale for the part rows. Files outside all parts retain their own count and provenance.

## Photographs and comparison

The approved stages were photographed in Chromium at device scale 2 before implementation. The finished window was photographed in Chromium and WebKit at 1440 × 900 and scale 2. The isolated plan-copy harness had no owner usage history. A 62-child session with synthetic local agent records exercised the real reader. The line figures came from the service fixture.

The six comparisons cover rest, block hover, pinned selection with the list open, unmapped lines, mapped lines, and zero lines. Each has a full-window photograph and detail in both engines. In the open-list comparison the pinned block, name and row agree. The window uses the width of its Statistics column and retains its section heading and knowledge mark. The reference stage has its own surrounding margin. Photographs and side-by-side comparisons

## Changes outside the package files

- `scripts/statistics-check.cjs` updates the Main label and the unmapped-lines assertions and wait targets. One new behaviour assertion pins the third block in a six-child session and checks the exact selected row ID.
- `ui/package.json` exposes the existing test command as `npm test`. The requested command initially exited 1 because the script was missing. `npm run check` continues to run TypeScript and the same test list.

## Verification

| Command | Exit |
| --- | ---: |
| `npm run check` in ui, including 139 passing tests | 0 |
| `npm test` in ui, 139 passing tests | 0 |
| `npm run build` in ui | 0 |
| `node --check scripts/statistics-check.cjs` | 0 |
| `ruby scripts/workflows-test.rb`, 409 assertions | 0 |
| `BLESS=1 cargo test -p align52-proto`, including the 127-call wire check | 0 |
| `cargo fmt --check` | 0 |
| `cargo clippy --workspace --all-targets -- -D warnings` | 0 |
| `cargo build --locked --features fixtures --bin align52` | 0 |
| `cargo test --workspace --no-fail-fast` | 0 |
| `cargo test --test usage_stats --test agents_usage`, final reader recheck | 0 |
| `node scripts/statistics-check.cjs` in Chromium | 0 |
| `node scripts/statistics-check.cjs --webkit` | 0 |
| Temporary plan-copy photograph harness, including keyboard navigation, release and row-to-block selection | 0 |

The builds reported the existing Vite chunk-size and conch-parser future-compatibility warnings. No unrelated runtime failure was observed. Both worktree target directories are absent. After cleanup, `df -h /System/Volumes/Data` reported 926 GiB total, 816 GiB used, 71 GiB available and 93% capacity.

The implementation and this hand-back share one commit on `build/rv-stats`. Its full hash is available with `git log -1 --diff-filter=A --format=%H -- docs/build/review-stats.md`.
