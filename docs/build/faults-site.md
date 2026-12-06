# Faults — the public site and the guide

## Built

The public demo now leaves the notch empty at rest. When Claude Code asks where to put the lap list, pressing the amber count opens the question beneath its terminal. When the timer change is ready, pressing the count opens the Result tab with Keep and Discard. Notch before and after

## Learned

The old freshness check failed before any edits. The former browser test also expected answer choices inside the notch. The replacement test presses the count and checks which question or result Align52 opens.

## Turned

## Waits

None.

## Stand-ins

The public browser demo uses sample task and speech records from `scripts/site-story.cjs` and `site/src/stage.js` in place of a running agent and microphone. The app’s compiled notch sends its usual request to open the workspace. `site/src/scene.js` displays the matching capture in place of a native window. The guide’s drawing walkthrough uses fixture agents in a temporary home.

## Done when

- **The count opens the waiting item — holds.** `node scripts/verify-pages.cjs --fresh --stamp` passed. Chromium and WebKit both opened the matching question and result when the count was pressed.
- **The guide describes challenges and Windows agents accurately — holds.** All 10 checks in `node scripts/guide-check.cjs` passed.
- **The pictures show the current app — holds.** The site renderer captured the notch, terminal, result, project board, sketch and draw-back. I compared the rendered pictures with the app’s state pictures and inspected every picture at 390 and 1440 pixels, including the higher-density variants. Before captures and after captures
- **The site uses the app’s words and passes its checks — holds.** `python3 scripts/build-site.py`, `node scripts/verify-pages.cjs --fresh`, its `--webkit` run and all 34 parts of `node scripts/story-check.cjs` passed. The window’s type check, 88 tests and build passed. The core suite passed 570 tests with 25 ignored.
