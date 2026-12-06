# Keep the Siri writing button out of Align52

## Built

Align52 hides the Mac’s Siri writing button across its windows. Removing the 24 px reserved for Siri puts the Composer field back beside the agent key. The user guide describes the microphone key and emoji shortcut. Before and after

## Learned

On macOS 27.0.1, the unchanged build showed **Siri Waveform Orb** in an attached AppKit dialog while the terminal’s hidden textarea had the caret. The native capture shows the button covering part of `paper`. The patched terminal shows the whole word. Original window and Patched window

## Turned

Each Mac window sets `writingToolsBehavior` to `.none` before WebKit copies its configuration. Align52 makes wry’s web-view subclass answer `NO` to `allowsWritingToolsAffordance`. Both changes check that the selector exists. The document and each focused editor carry `writingsuggestions="false"` on Mac, including xterm’s hidden textarea. [WebKit regression](https://github.com/WebKit/WebKit/pull/76932) and [Per-view gate](https://github.com/diffplug/dormouse/pull/825)

## Waits

Earlier macOS releases were unavailable for a native run. Live microphone transcription remains unverified.

## Stand-ins

`scripts/native-orb-check.cjs` opens the real fields in a disposable app bundle. It uses the frozen project from `core/tests/fixtures/project-plan`, the agent fixtures from `scripts/y-join-scenes.cjs` and a seeded agent question for Reply. `scripts/speech-app-check.cjs` substitutes generated audio and a test speech helper for the live microphone and transcription model.

## Done when

| Requirement | Result and evidence |
| --- | --- |
| Every web view suppresses the button | Holds on macOS 27.0.1. The workspace, notch, detached Project and detached Draw views each reported Writing Tools behavior `-1` and their own affordance method answering false. Settings and popups run in the workspace view. |
| Native proof with real focus | Holds. With the host from `eee0b1ca` saved as `host/target/debug/align52-orb-baseline`, `node scripts/native-orb-check.cjs --before` detected the orb. On the patched build, `host/scripts/smoke.sh --only "Siri writing button"` passed with zero matches across 11 five-second samples covering the filled and cleared Composer, New task, Settings, board note, Draw caption, Reply, terminal, terminal Find, Earlier search and project search. Before readings and After readings |
| Composer spacing and regressions | Holds. `composer-check`, `look-project-check` and `window-join-check` passed with their default and `--webkit` invocations. The Composer check measures the field against the grid gap at 1180, 720 and 360 px. |
| Text services | Holds for the fixture checks. The Composer committed **ê** through native composition on the Mac’s German keyboard layout. Control-Command-Space opened the system emoji picker. With `--spelling`, the native orb check read the deliberately misspelled word in Settings as `AXMisspelled`. `node scripts/speech-app-check.cjs` inserted the helper’s words at the caret through the microphone key. |
| Builds and local handoff | Holds. The UI type check, 85 UI tests and production build passed. Host formatting, Clippy with warnings denied and all 79 host tests passed. The core suite passed with 26 ignored tests. The work is committed on `build/y-orb`, the working tree is clean and both Cargo target directories were deleted. |
