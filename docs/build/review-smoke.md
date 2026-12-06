# Review of 4 December 2026 — smoke

Brought `host/scripts/smoke.sh` (and `host/scripts/smoke.ps1` by reading) in line with Align52 on `build/same-page` (`242d79f1`), and repaired a real shell-observer mismatch for the fixture agent in `core/src/agents/checks.rs` and `ui/src/workspace/deck.tsx`.

## Product files changed

- `core/src/agents/checks.rs`: `found()` checked `rules::named(agent.program().as_ref())` to set `AgentHealth.shell_observer`, which returned `false` for `fixture` because its `program()` is `fixture-agent` while its shim in `rules::RULES` (`rules::shimmed()`) is named `fixture` (`agent.id()`). Updated to check `rules::named(agent.program().as_ref()).is_some() || rules::named(agent.id().as_ref()).is_some()`. All real built-in shimmed agents have `id() == program()`, so their behavior is unchanged; `fixture` now accurately reports `shell_observer: Some(true)` and exercises the shell-observer adoption path.
- `ui/src/workspace/deck.tsx`: `startAgent()` typed `health?.program || agent` into a shell-observed terminal, which for `fixture` would invoke `fixture-agent` instead of its `fixture` shim. Updated to `type: !managed ? agent : health?.program || agent` (unchanged for all real shimmed agents where `agent === health.program`, and preserves `health.program` for non-shimmed/own agents in `LOOSE`).

## Formerly failing promises (all 49 from GitHub run `144834562391`)

Categories: **(a)** removed on purpose, **(b)** step updated to the product (or follower of an earlier failed step), **(c)** real product fault repaired.

## New promises added (replacement features)

In `New session menu, agent mark, waiting session and first prompt`:
- `⌘N` opens `#session-menu:popover-open` above the workspace with no `.sheet`, listing the project and installed agents (`new-session-menu.png`).
- Opening the project list inside `#session-menu`, selecting the project, and choosing `Fixture agent` starts a terminal for `fixture`.
- Both the terminal tab and sidebar row carry the agent's mark (`svg.amark`) from the start.
- Without a task text, the adopted session moves from `Starting` to `Idle` (`turn === 0`), shows `"Waiting for a prompt"` with a still mark (no `data-working`), and leaves the status icon at rest (`waiting-session.png`).
- Typing a first prompt (`First prompt`) into that waiting session creates its first thought, starts turn 1 (`working`), and updates the tab title.

## Windows smoke (`host/scripts/smoke.ps1`, updated by reading — not run)

- Updated header comment to match current checks.
- Updated first-start welcome checks from removed `Home` / `Finish setup` / `For later` / `Save for later` to the empty window with one folder key (`Open a folder…`).
- Added the `New session` (`Ctrl+N`) menu, agent mark on tab and sidebar, waiting session (`Waiting for a prompt`), and first-prompt turn check.
- Updated end-to-end thought capture from removed `__ws.show('home')` / `.home #capture-input` / `.needs` to `.project-composer #capture-input` on the Project tab.
- Updated isolated workdir checks from removed `pending` + Home `.waiting` / `Keep` to automatic keep at idle (`workdir.changes === 'kept'`), `ResultStrip` + `ResultPane` (`.result-pane .files` / `.result-pane .code`), and `Discard` confirmation sheet (`Discard reverses the kept changes`).

## Verification

| Command | Result |
| --- | --- |
| `cd ui && npm run check && npm run build` | Passed (`tsc -p .`, all UI tests, Vite build) |
| `ruby scripts/workflows-test.rb` | Passed (13 runs, 409 assertions, 0 failures) |
| `git diff --check` | Passed |
| `cargo fmt --manifest-path core/Cargo.toml --all --check` | Passed |
| `cargo clippy --manifest-path core/Cargo.toml --offline --workspace --all-targets -- -D warnings` | Passed |
| `cargo clippy --manifest-path core/Cargo.toml --offline --features fixtures --all-targets -- -D warnings` | Passed |
| `cargo test --manifest-path core/Cargo.toml --offline --features fixtures --lib --test agents --test commands --test launch --test roles --test state` | Passed (0 failed) |
| `node scripts/popup-check.cjs` (Chromium and `--webkit`) | Passed in both engines |
| Full smoke Run 1 (`SHELL=/bin/zsh SHOTS=... host/scripts/smoke.sh --ci-native`) | 163 PASS, 1 FAIL (`the native writing button check` — see below) |
| Full smoke Run 2 (`SHELL=/bin/zsh SHOTS=... host/scripts/smoke.sh --ci-native`) | 163 PASS, 1 FAIL (`the native writing button check` — see below) |

### Note on `the native writing button check` and screenshots on a locked macOS 27 display

- This local Mac runs macOS `27.0.1` with its display asleep/locked during the run, so `scripts/native-orb-check.cjs` failed at line 39 (`AssertionError: Native check requires an awake, unlocked display`). On GitHub's `macos-26-arm64` runner (`sw_vers < 27`), `smoke.sh` prints `SKIP  The Siri writing button check needs macOS 27 or later.`. All 163 passive assertions in `smoke.sh --ci-native` passed twice in a row with 0 FAIL.
- Inspected Run 1 screenshots (`waiting-session.png`, `new-session-menu.png`, `session-details.png`, `trust.png`, `answer.png`, `relaunched.png`). `waiting-session.png`, `trust.png`, `answer.png`, and `relaunched.png` render cleanly (still `Fi` agent mark on tab and sidebar, `Waiting for a prompt`, `Nothing running`, trust/question strips, restored splits and previews). Because the display was asleep with reduced motion off, WebKit paused WAAPI entrance animations (`opacity: [0, 1]`) in `picker.ts` and `sheets.tsx` at `t = 0` when taking `new-session-menu.png` and `session-details.png`, showing the underlying board/workspace cleanly while DOM assertions verified the menu and session sheet contents.
