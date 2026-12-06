## Joined

Wave two is joined locally on `build/join2` in the plan’s first-parent order. All commits stayed local. The four package branches retain their original tips. After removing `core/target` and `host/target` and committing this report, `git status --porcelain` was empty.

| Package | Merge | What the merge needed |
| --- | --- | --- |
| 7 · Code registry | `f3631ac` | Merged cleanly. This established the registry, write attribution, unmapped-code hold and reconciliation. |
| 6 · Packages and results | `abc5508` | Kept both packages’ protocol calls, access rules, CLI commands, store migrations and browser fixtures. Combined the registry’s helper input and cache with the package reviewers and result line. |
| 5 · Pictures and drawing | `9e93dbb` | Kept Pictures and Look alongside the registry and package controls on each part. Combined the picture calls, guide entries and workflow checks. |
| 8 · Home | `71a9a5e` | Kept exact review links and usage reporting alongside result actions in the notch. Combined store changes and removed the last unimplemented call handler. |

## Repaired

## Stand-ins gone, and stand-ins that stay

| File | Disposition and owner |
| --- | --- |
| `core/src/calls.rs`, `core/src/plan_runs.rs` | Gone. Package 6 supplies Build, Result and picture comparison, package 7 supplies registry reads and the turn-end hold, and package 8 supplies Home numbers. |
| `core/src/registry.rs`, `core/src/registry/runs.rs` | Gone. Package 6’s persisted job and Keep operation replace the temporary session map and test-only copy into the main folder. The joined test drives the worker’s actual hooks. |
| `core/src/home.rs` | Gone. Package 8’s three zero totals now read package 6’s results and settlements through `core/src/store.rs`. |
| `ui/src/workspace/{project,part,package-result}.tsx` | Gone. Package 5 supplies Pictures, Look and the result renderer. Package 6 supplies the editable packages and settlement controls. Package 7 supplies each part’s registry. |
| `ui/src/session-hint.ts`, `core/src/helper.rs` | Gone. Package 7 supplies the Composer’s registry matches. Packages 5, 6 and 7 connect caption checks, fresh eyes, result summaries and reconciliation to their real inputs. |
| `scripts/project-picture-check.cjs`, `scripts/motion-pages.cjs` | Stay as repeatable test inputs. Package 5’s normal path uses the selected agent, configured helper and native file transport. Package 9 repeats the drawing with signed-in clients. |
| `core/src/roles/fixture.rs`, `core/tests/packages.rs` | Stay as a scripted test worker. Package 6’s normal path launches the selected worker. The installed Codex check also exercised that path. |

## Done when

Run a browser check from the repository root as `node scripts/<script-name>`. Rust targets run from `core/` with `cargo test --locked --test <target>`. For a named Rust test, add the name after the target. Opt-in tests also take `-- --ignored --nocapture`. The local-model trials used `ALIGN52_TEST_OLLAMA` for the loopback server’s `/v1` address and `ALIGN52_TEST_MODEL=qwen3:4b`.

### 7 · Code registry

1. **Holds.** `registry a_single_tool` changed files across three parts in one tool call. The existing file and folder mappings identified each part and the writing session.
2. **Holds.** `project-registry-check.cjs` edited a mapped file outside Align52, opened Reconcile and took the proposed change. With Ollama’s `qwen3:4b`, the proposal changed the clock from 12 to 24 hours.
3. **Holds.** `registry a_stop_lists` held two stops, listed the unplaced changed file and released the turn after the CLI mapped it. `own_model a_held_stop` also showed its likely part.
4. **Holds.** `project-registry-check.cjs` opened a disposable clone of Align52, matched the UI and core counts at 467 unmapped sources and opened Core’s packages with the files still unplaced.

### 6 · Packages and results

1. **Holds.** `packages` checked that the worker wrote code and build output in its own Git worktree while the main copy retained its original bytes. The installed Codex CLI also built a ready package on Ollama in `live codex_builds_a_ready_package_on_ollama_in_a_temporary_home`.
2. **Holds.** `packages-check.cjs` displayed the four report headings beside the saved picture, decoded an SVG, rendered sealed HTML and exercised Open, Keep and Discard. The native app played saved package audio, and the host test served a saved PDF. `packages` checked the original snapshot after a project edit, a conflicting Keep, retry and restart recovery. After Keep, the test found both the worker’s code and its proposed plan edit in the project and verified removal of the worker’s worktree.
3. **Holds.** `packages worker_and_ready_dependency_keep_code_and_plan_together` refused the dependent build, then ran it after its prerequisite was kept. The first worker’s new file named its part and session. Discard removed the second worker’s file. Home reported one match, one Keep and one Discard.
4. **Holds.** `own_model marking_a_package_ready_uses_two_fresh_readers_and_no_worker` verified two review calls and no worker launch. The installed Ollama model returned marks at Ready and after Build, plus one result line. `own_model the_chosen_other_reviewer` launched two fresh reviewer processes.

### 5 · Pictures and drawing

1. **Holds.** `project-picture-check.cjs` in Chromium and with `--webkit` posted each supported picture kind from the CLI, kept the caret in the posting terminal and used a tab at narrow width. Its `--native` run exercised SVG, HTML, video, audio with Slats, PDF and Quick Look.
2. **Holds.** The same browser checks rendered agent HTML in an empty-sandbox frame, checked that scripts and external resource elements were absent and observed zero requests at the test endpoint. The native check verified document isolation.
3. **Holds with the drawing fixture.** The browser check drew a stroke, sent the scratch through the core, received a CLI draw-back, settled numbered points and found the agreed SVG on its part. The native check passed a caption from the notch into Draw. Hosted drawing remains a package 9 trial.
4. **Holds.** The browser check changed the agreed SVG on disk, observed **Agreement changed** on the part, then agreed to the revised picture.
5. **Holds.** The browser check read Align52’s `ui/src/tokens.css`, measured the displayed ground colour as `#0a0a0b` and found the agent’s HTML preview on the Look strip.

### 8 · Home

1. **Holds.** `home_numbers` watched independent projects, including an externally edited question with Project closed. `home-shots.cjs <output-dir>` in Chromium and with `--engine webkit` checked Home and notch counts, exact review links, result summaries and the last-project chip.
2. **Holds.** Both engines sent a For later thought directly to a folder beyond the nine numbered shortcuts. `home_numbers` verified that the original multiline text reached that project, started one run and could be sent only once.
3. **Holds for the reporting paths tested.** `home_numbers` replayed usage for Codex, Claude Code, Antigravity, OpenCode, Pi and Qwen Code and checked Cursor’s decoder, session ownership, duplicate reports, expiry and restart. Both browsers displayed a reported zero and tokens with an unknown limit. `plan_runs native_clients_enforce_the_project_hook_and_an_outside_session_has_none` exercised installed Codex and Claude Code with temporary homes.

### Build and workflow checks

| Check | Joined result |
| --- | --- |
| Core | `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo test --workspace --no-fail-fast --locked` passed on macOS (516 passed, 25 ignored), Linux (514 passed, 25 ignored) and Windows x64 (492 passed, 23 ignored). The installed-client and Ollama trials above ran separately. |
| UI and host | `npm run check` passed type checking and all 86 tests. `npm run build` produced both pages. The macOS host passed formatting, Clippy, all 58 tests, bundle identity and deep signature verification. The native Project check also passed terminal focus and detached-window review. |
| Browser and site | The wave scripts and the workflow’s alignment, rendered states, Settings, earlier-core, cleanup, startup, models, windows and closing checks passed. The product page and guide passed at six sizes. The story passed 34 checks in Chromium and WebKit. The install scripts passed on macOS and in Windows PowerShell 5.1 and PowerShell 7. |
| Desktop smoke | `host/scripts/smoke.sh` passed in 14m 03s with zero failures, including all six settlement cases, terminal focus, previews, fixture speech and restart. The locked or sleeping display prevented capture timing and the microphone prompt. The optional speech run with a downloaded model was untested. |
| Release rehearsal | The ad-hoc macOS disk image mounted and verified. The rebuilt Windows x64 installer and portable zip each contained the app, core, ConPTY and licence. `scripts/release-feed.cjs` verified both updater signatures with a disposable key. All nine release files matched the SHA-256 manifest. Production signing, notarization and publication are release-only steps. |

## Waits

- Package 9 owns the two recordings on Align52’s own project, one with Claude Code and one with Codex, from scribble through Keep. Include the unnamed component, a mid-run plan edit, outside reconciliation and all five helper jobs. Refresh the site’s app pictures and source stamp after those runs.
- Hosted-account checks still need disposable sign-ins. Try the caption mark with ChatGPT, run fresh eyes at Ready and after Build, and repeat with a different signed-in reviewer. Compare the Codex or Antigravity period, percentage and reset against its account page, and the OpenCode, Pi and Qwen token readings against their emitted events. Cursor’s interactive trial also needs its picker integration.
- The worker attribution and Home result-total trials formerly listed under Waits are complete. Package 9 can reuse `core/tests/packages.rs` for both.
