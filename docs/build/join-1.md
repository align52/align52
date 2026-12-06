## Joined

Wave one is joined on `build/join1` in four local merge commits. Of the 27 acceptance checks, 25 hold in the environments tested. Two still need signed-in accounts.

| Package | Merge | What the join needed |
| --- | --- | --- |
| 1 · The plan in the core | `c216f7e` | Merged cleanly. The file reader, writer, watcher, agreement seals and project command became the shared implementation. |
| 3 · Runs that know the plan | `0c84310` | Kept both sets of protocol registrations, store queries, service state, dependencies and guide entries. Connected accepted edits to the running sessions after the merge. |
| 4 · Models and the cuts | `8e164c5` | Kept Behaviour and Models with their own shortcuts. Removed discovery and model placing while preserving the lookup that takes a worker to its main project. Combined the direct-launch and start-brief checks. |
| 2 · The Project surface | `d4c631b` | Combined Project tabs, detached windows and keyboard handling with ordinary and local agent menus. Kept the per-project plan switches, aliases and worker isolation together in Settings. |

The join is committed locally. The working tree is clean, the four package branches retain their original tips, and this copy's `core/target` and `host/target` were removed. Nothing was pushed.

## Repaired

- Rewording a proposal preserves its author, ID, element key and position. First drafts use the same revision check and file transaction as the plan writer. A stale draft cannot overwrite work that arrived while the helper was reading.
- A window edit, Take or external file edit now reaches the session inbox through the same watcher. A run reads the accepted Markdown with the plan parser, without loading pictures or proposals into the brief. Agent picture placement records the shown bytes for the turn-end check.
- The Project browser check now opens real device connections to a disposable core. It checks file writes, external saves, agreements and a README-based first draft. The native check sends a proposal from the terminal and reviews it in the detached window.
- Older cores get the terminal workspace and the settings they advertise. Restored keyboard ownership when a sheet opens before a pending terminal focus. Updated speech checks for direct capture and For later, the shortcut collision test and checks that raced a short-lived agent. The plan reader skips macOS AppleDouble sidecars on shared volumes.
- The Windows smoke check waits for the task at the end of the start brief, then asks its fixture for a fresh reply. The macOS idle check allows the 7.2-second focus animation to finish before requiring two seconds with no drawing.

## Stand-ins gone, and stand-ins that stay

| File | Disposition |
| --- | --- |
| `core/src/{calls.rs,plan/service.rs,plan/watch.rs,plan_runs.rs}` | Gone this wave. The amendment and draft handlers, accepted-change publication, brief reader and shown-file fingerprint all use their owning implementations. The fixture-only change publisher is gone from the protocol. |
| `scripts/project-surface-check.cjs`, `core/tests/project_plan.rs`, `ui/src/workspace/{settings,projects}.tsx` | Gone this wave. The visible Project page runs against the real file service, and the first draft goes through the helper. Both Settings panes and the project controls are present. The socket client, simulated browser window host and optional deterministic model remain as test inputs. |
| `ui/src/workspace/{project,part}.tsx` | Package 5 replaces the Look strip and picture summaries. Package 6 replaces the package fields with build and result controls. Package 7 fills the registry under each part. |
| `core/src/calls.rs`, `core/src/plan_runs.rs` | Package 6 owns `package.build`, `package.result` and the comparison with the agreed picture. Package 7 owns `registry.read` and the unmapped-code hold. Package 8 owns `home.numbers`. |
| `ui/src/session-hint.ts`, `ui/src/model-options.ts`, `core/src/helper.rs` | Package 7 supplies real registry matches. Packages 5–7 connect their helper jobs to pictures, builds, results and reconciliation. Build and Reconcile can reuse the existing model picker. Package 9 checks all five jobs in place. |

## Done when

Run Rust test targets from `core/` with `cargo test --locked --test <target>`. For the opt-in checks, append the test name and `-- --ignored --nocapture`. The Project page check is `node scripts/project-surface-check.cjs` from the repository root.

### 1 · The plan in the core

### 2 · The Project surface

1. **Holds.** The Project page check opened Align52's purpose, seven parts and five open questions with no terminal running.
2. **Holds.** The same check saw the part saved by an external editor without refreshing the page.
3. **Holds.** The page kept a pending edit through a revision conflict. After Save, the check read the new sentence from `purpose.md`.
4. **Holds.** The browser measured the dashed border and checked the Codex mark. With `--native`, a terminal proposed Delivery, the person reworded it and took it, and the reopened page showed Agreed.
5. **Holds.** Both native hosts opened a separate Project window and folded the tab back on close. The commands were the Project check with `--native` on macOS and `host/scripts/smoke.ps1 -Target x86_64` on Windows.
6. **Holds.** The split-page test kept the same terminal textarea through an editor save and pop-out. macOS switched back to the last of two terminals with its caret intact. On Windows, the same ConPTY shell answered `6*7` before detaching and `11*7` after closing Project. Its textarea still held focus.
7. **Holds.** Both folder actions landed on Project. With the helper off, the new folder opened empty. With Ollama enabled, a folder containing a tide-clock README acquired proposed purpose and parts. Only proposal files were written.

### 3 · Runs that know the plan

1. **Holds.** Both installed clients answered a live picker task on Ollama with MARIGOLD and INDIGO, facts supplied only by the project's purpose and decision. The worker test in `isolate` confirmed that the main folder supplies the brief.
2. **Holds.** The opt-in `plan_runs native_clients` check attempted a direct plan write with both installed clients. The next model request contained the refusal and the project command. The target file was absent.
3. **Holds.** `plan_runs` checked the next launch for the added sentence and the absence of the disabled sentence. `settings-rows-check.cjs` exercised editing and reopening Behaviour.
4. **Holds for delivery and silence on Ollama.** Each client was asked to read `note.txt` and return the project's flower, colour and docket word. During its first request, an editor added the docket word LILAC to `decided.md`. A loopback relay saw that sentence in the next request. Neither transcript commented on the edit. Claude Code returned LILAC. Codex returned CHECK, so it received the instruction but missed that fact.
5. **Holds.** `plan_runs` verified an unchanged idle turn number after an edit and delivery on the next prompt. The terminal-line adapter check also waited beyond its delivery timer.
6. **Holds.** `plan_runs` checked existing configuration in disposable homes. Both installed clients then made the same write outside Align52 with no Align52 hook.

### 4 · Models and the cuts

1. **Holds.** `plan_models` observed Working in the selected project, no hold and one launch when the capture was repeated.
2. **Holds.** `speech` matched a recorded project name without creating a task. `composer-check.cjs` verified the visible switch in Chromium and WebKit.
3. **Holds.** `plan_models` checked the retired calls against the core's advertised capabilities and verified direct capture without a route record. The sidebar name matcher runs locally.
4. **Holds.** `models-check.cjs` exercised the five Models rows, a job switch and both picker entries. `earlier-check.cjs` verified that Placing was absent.
5. **Does not hold in full.** `own_model installed_ollama_answers_each_helper_job` produced a draft, a part match, a picture comparison, review marks and a result line on `qwen3:4b`. The ChatGPT grant and Responses fixture passed the same five jobs. A live ChatGPT account requires browser approval.
6. **Holds.** `chatgpt` and `own_model` counted requests across all five jobs. Repeating them with the helper off made zero additional requests.
7. **Does not hold in full.** `models-check.cjs` recorded the actual picker captures. `live picker_local_agent_finishes` replayed them through the real core and both agents finished on Ollama. Ordinary picker captures omitted the local override. Completion on each agent's own service needs a signed-in test account.
8. **Holds.** The live picker and hook checks used disposable agent homes, configuration and credentials. Per-run model selection went through the child process.

The core passed `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo test --workspace --no-fail-fast --locked` on macOS (497 passed, 22 ignored), Linux (495 passed, 22 ignored) and Windows x64 (474 passed, 20 ignored). The UI passed `npm run check` (85 tests) and `npm run build`. All 57 macOS host tests passed, as did host formatting, Clippy, bundle identity, ad-hoc signing and the disk image check.

The workflow's browser checks passed for layout, Settings, compatibility with an earlier core, startup, closing and detached windows. `scripts/build-site.py`, `verify-pages.cjs` and `story-check.cjs` passed for the product page and guide. The install-line checks passed on macOS and in Windows PowerShell 5.1 and PowerShell 7.

The Windows x64 installer and portable zip contained the app, core, ConPTY files and licence. `scripts/release-feed.cjs` verified the Mac and Windows updater signatures with a disposable key, and every file matched its SHA-256 manifest. Production signing, notarization and publication require a release.

`host/scripts/smoke.sh` passed on macOS, including the measured capture flow, idle rendering, voice, previews and a full restart. The speech check used its fixture helper. The optional run against a downloaded speech model needs a model file. All 53 native Windows smoke checks passed on the test desktop.

## Waits

- Wave two can start from this joined branch. Its join order is 7, 6, 5, 8. Package 9 owns the site picture refresh and the two recorded end-to-end runs.
- In a disposable signed-in account, run `cargo test --test chatgpt signed_in_chatgpt_answers_each_helper_job -- --ignored --nocapture`. With Ollama still configured, select ordinary Claude Code and Codex and verify a completed task on each default service. Repeat the mid-run edit on both hosted models and inspect their next action and transcript.
- Cursor and Antigravity still need signed-in adapter trials. Pi and Aider need working local installations before they qualify for an Ollama picker entry.
