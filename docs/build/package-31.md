# Package 31 — The owner’s read of the joined build

## Built

All seven decisions are implemented on `build/p31`. Vision, Plan and Build share a 28 px toolbar. By default, closing running work gives the person ten seconds to undo it. The process keeps running and its scrollback stays visible. The foundry plan, both UI rulebooks and the user guide describe the new behaviour.

## Turned

- **Project toolbar.** At 720 px and below, the counts leave the row and remain in tooltips and accessible names. At 420 px the gaps tighten. Board and List open their Plan view directly from Vision or Build. The project name remains the page’s accessible heading. Parts keep their visible path.
- **Countdown placement.** A tab or session counts down below its tab strip. A workspace, sidebar session or session without a visible pane counts down under the window bar. Long command names keep their full text in the tooltip. The seconds and both keys stay visible. Each target owns its deadline. Two pending tabs in the same pane get separate rows. Undo returns keyboard focus, and reduced motion keeps the one-second ticks.
- **Slats removed.** Home’s band disappears behind sheets, popovers and context menus. Earlier and Welcome lost their decorative bands. The New task key uses a plus, the working mark for a terminal without an agent uses a terminal glyph, and Appearance shows its preview only during a microphone trial.
- **Slats kept.** Home keeps its large band. The notch, Composer, reply field and Welcome microphone test keep their voice-level marks. The Appearance microphone trial and audio recording or playback keep their live readings. Home’s usage row continues to show its recorded figures.
- **Lit edges kept.** White keys carry the action edge. The selected stage, sidebar row, focused pane’s active tab and selected Settings section mark location. The shortcut recorder marks the key it is listening for. Reply, Find and sheet fields mark focus. The Home task card, Welcome card and own-model row styles light on focus. The Composer rim, action row and destination search mark the active input. The Home heading and terminal question divider use neutral hairlines.

## Waits

All seven package conditions hold. Native Windows execution was unverified. On the Mac, the native toolbar and workspace smoke checks passed. The separate Prism tray-animation check timed out with the display asleep and locked, so foreground native animation timing remains unverified. The guide uses its existing published illustrations.

## Done when

| Decision | Result and evidence |
| --- | --- |
| 1. One header row | **Holds.** All six controls fit at 360 px. All four views keep the same toolbar height and starting position. Before and after at 1280, 720 and 360 px are shown for Vision, Board, List and Build. The native Mac window passed `scripts/prism-native-check.cjs --toolbar`. |
| 2. Fit key | **Holds.** Fit and F share one opaque ground. Adding a border to F made the new regression check fail. The finished build passed all 468 flat-surface checks. Fit detail |
| 3. Signs | **Holds.** The transfer spinner paints only its stroke. I inspected all seven signs, including both forms of Loading, on dots and on a card. Board-transfer checks passed in Chromium and WebKit. Sign comparison |
| 4. Ending running work | **Holds.** `scripts/countdown-check.cjs` passed with real terminal processes in Chromium and in WebKit with reduced motion. It covered idle tab and workspace closure, Undo, focused Esc, repeat shortcuts, expiry, simultaneous deadlines, all three preferences, retained Stop history and workspace shutdown including sidebar sessions. Start and Undo, Two panes, Recording, Decoded frames |
| 5. Slats | **Holds.** The same Home scene shows the band before New task opens and a plain ground behind its popup. Home and popup |
| 6. Lit edge | **Holds.** The selected stage keeps its 2 px line. Ordinary row dividers stay neutral. The white Start key keeps its edge. Stage and dividers, Start key |
| 7. Red | **Holds.** The rulebooks reserve red for failure and keys that end running work or discard work. Close now, Stop now and the discard confirmation use red text. Ending keys, Discard confirmation |

Rust formatting and Clippy passed for core and host. The core passed 537 tests with 25 ignored by the suite. The host passed 58 tests. The UI passed type checking, all 88 tests and its production build. `scripts/ui-check.sh` passed with zero named exceptions and 705 state pictures. The user guide passed in Chromium and WebKit at six sizes.

The package is committed locally. I removed this checkout’s `core/target` and `host/target` and verified a clean working tree.
