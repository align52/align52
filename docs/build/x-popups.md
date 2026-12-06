# Popups, sheets and menus

## Built

Tab and Shift‑Tab visit every enabled control in the active popup. Escape closes the top popup and returns focus to its opener. New task stays in place while its pickers open, filter and scroll. The user guide describes the keyboard behaviour in `site/docs/index.html`.

The numbers below come from Gemini (G), Haiku (A), Home (H), Motion (M) and Native (N). Each entry lists the product change and its source files. Paths starting with `workspace/` are under `ui/src/`, as are the other UI filenames.

| Findings | Result | Change and files |
| --- | --- | --- |
| G1, A1, A2, A3, M5 | Repaired | Tab and Shift‑Tab reach every enabled field and button. Move also handles Escape if focus has fallen back to the page. Escape from Reply’s field closes Reply. Escape from a picker restores its opening key or field. Leaving Voice or agent setup returns to the draft control that opened it. `picker.ts`, `workspace/sheets.tsx`, `workspace/model.ts`, `page.ts`, `question.tsx`, `workspace/settings.tsx`, `workspace/consent.tsx` |
| G2, G25 | Repaired | Long answers wrap. Talk stays inside Reply and its focus ring clears the field underline. `question.tsx`, `parts.css`, `workspace/window.css` |
| G3, H21 | Repaired | Opening a destination keeps the heading, draft and key in place. A long list scrolls through its last project inside the window. `capture.tsx`, `picker.ts`, `parts.css` |
| G4, G14, A8 | Repaired | Core update sits one third down the free space. The heading follows the restart, build and session count have separate lines, and both actions share a row. Restart stays red on hover, press and disable when it would end live work. `workspace/core-update.tsx`, `workspace/window.css`, `parts.css` |
| G5, G13, A6 | Repaired | Agent and destination pickers have a rounded hairline. Search and empty rows have even insets. Filtering preserves the side on which it opened. `rings.tsx`, `picker.ts`, `parts.css` |
| G6, A7, H16, H24, N5 | Repaired | Draw, agent and destination use quiet controls with pointer feedback. Draw has a padded target at least 24 px high. `capture.tsx`, `parts.css`, `workspace/window.css` |
| G8 | Repaired | Session labels and values share columns. On narrow screens the complete file and line counts sit under the branch. Full model and branch names are available on hover. `workspace/session.tsx`, `workspace/window.css` |
| G9, G21 | Repaired | Speech uses amber for an unencrypted address and red for failed validation. Labels align with the heading, fields sit beside labels when space permits, the service selector responds to a press, and the footer clears the last line. `workspace/consent.tsx`, `workspace/consent.css` |
| G10, G11 | Repaired | Move explains when no other pane is open. Move and Send give a wrapped choice room and show all four sides of its focus ring. `workspace/sheets.tsx`, `workspace/window.css` |
| G12, H23 | Repaired | The draft scrolls at exactly three whole lines. The heading has even space above and below. `workspace/window.css` |
| G15, N3 | Repaired | A closing sheet keeps its visible shortcut caps, focus treatment and scroll position throughout the fade. `picker.ts`, `workspace/sheets.tsx`, `workspace/model.ts`, `page.ts` |
| G16, M4 | Repaired | Agent, weight, destination and shared choice menus open from their key over 220 ms and fold back over 140 ms. Both changes are immediate with reduced motion. `picker.ts`, `rings.tsx`, `weights.tsx`, `capture.tsx`, `workspace/form.tsx` |
| G17, G18, H14 | Repaired | Model names get the available row width. Activity stays on one line, signed-out marks use amber, and weight and sign-in labels align with agent names under a straight divider. `rings.tsx`, `parts.css` |
| G19, G24 | Repaired | One scrim covers the title bar and sidebar. Primary and quiet keys have the same height in dialog footers. `workspace/window.css` |
| G20 | Repaired | Shared choice menus have a straight selection mark, a centred chevron and a 4 px gap to the trigger. `workspace/form.tsx`, `workspace/form.css`, `picker.ts` |
| G22, A4, H15, N2 | Repaired | Empty Start has a distinct disabled face. The return arrow and label centre together for Start, Send and Save for later. Talk centres its icon at narrow widths. `capture.tsx`, `parts.css`, `workspace/window.css` |
| G23, H22 | Repaired | Destination and weight lists give rows and highlights equal insets on both sides. `capture.tsx`, `weights.tsx`, `parts.css` |
| G26 | Repaired | The keep confirmation names the running agent, the session, the changes and the terminal history. `workspace/sheets.tsx` |
| H26, popup | Repaired | New task shows “Starting…” while connecting. The microphone waits and a typed draft can be queued for delivery. `capture.tsx`, `workspace/sheets.tsx`, `workspace/window.css` |
| A5 | Repaired | Before speech is configured, holding Talk keeps the pressed key and draft in place through release. A short click opens Voice setup. Configured speech still starts recording on press. `speech/record.ts`, `scripts/speech-check.cjs`, `site/docs/index.html` |
| G7 | Declined in this package | The speech Key field’s width was reproduced in the speech comparison. The repair brief assigns that field in `workspace/consent.tsx` to the Settings worker. |

## Learned

Native WKWebView skipped intermediate buttons when the sheet handled Tab only at the ends. The new native test sends real forward and backward Tab events. The browser check also compares the visible shortcut labels and their widths on the last live frame and the first exit frame.

## Turned

The destination and weight lists open beside their keys so the draft stays still. A full agent reading is available on hover when it cannot fit on one line. A hold means dictation. A click can open Voice setup, where the handbook places a one-time choice. During startup, a typed task keeps the existing queue behaviour. At narrow widths the core’s live-session count stays visible above the actions and in Restart’s accessible name.

## Waits

G7 belongs to the Settings worker. All eight findings in the second popup review (Haiku, 6a) are covered above.

## Stand-ins

Browser checks use fixture records from `scripts/state-pictures.cjs` and the local service in `scripts/motion-pages.cjs`. Speech checks use the tone in `scripts/page-microphone.cjs` in place of microphone hardware. The native check runs the Mac host and core with `core/src/roles/fixture.rs` in place of an installed agent, in a disposable home.

## Done when

- **Findings and photographs.** The before and after runs each produced 235 stills per engine. Width-dependent controls were photographed in Chromium and WebKit at 360, 720 and 1180 px with small, default and large text. The eight comparison sheets are New task, agent and weight pickers, long destinations, focus and motion, Reply, Move and Send, Session and Settle, speech and scrim and core update and shared menus.
- **Keyboard and motion.** `node scripts/window-join-check.cjs` passed in Chromium and with `--webkit`. It measures complete focus cycles, return focus, menu gaps and timing, scroll bounds, destructive-key states and shortcut caps at dismissal. `node scripts/popup-native-check.cjs` passed in the Mac window for New task and its agent picker.
- **Build and craft checks.** `(cd ui && npm run check && npm run build)` passed with 83 tests. The core workspace tests and 79 host tests passed. The required `align-check`, `type-check`, `row-check`, `flat-check`, `words-check` and `value-check` scripts passed, including 468 flat-surface checks.
- **Neighbouring screens.** `window-detail-check`, `frames-check`, `composer-check`, `starting-check` and `settings-rows-check` passed in their supported engines. `motion-check`, `voice-check` and `speech-check` passed. `flow-check --short` passed with zero lost or refused keys when run separately from the screenshot sweep.
- **Delivery.** The repairs, guide, checks and eight JPEGs are committed locally on `build/x-popups`. The worktree is clean and both Rust target directories have been removed.
