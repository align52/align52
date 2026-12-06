# Align52 rebuild plan 2 — agents

## Read

Files read in full, grouped by directory. References below are relative to the repository.

- Plan and guides — `docs/rebuild-plan.md`, `docs/ui-rules.md`, `docs/build/join-4.md`, `docs/project-command.md`, `site/docs/index.html`.
- Core — `core/Cargo.toml` and, under `core/src/`, `main.rs`, `command.rs`, `client.rs`, `calls.rs`, `agents.rs`, `launch.rs`, `shim.rs`, `helper.rs`, `chatgpt.rs`, `isolate.rs`, `secrets.rs`, `roles.rs`, `behaviour.rs`, `local_model.rs`, `own.rs`, `packages.rs`, `plan.rs`, `plan_runs.rs`.
- All of `core/src/agents/` — `antigravity.rs`, `checks.rs`, `claude.rs`, `codex.rs`, `copilot.rs`, `cursor.rs`, `dialect.rs`, `instructions.rs`, `opencode.rs`, `opencode.js`, `opencode-plan.js`, `pi.rs`, `plain.rs`, `plan.rs`, `plan/shell.rs`, `quota.rs`, `rules.rs`.
- Other command and instruction paths under `core/src/` — `roles/project.rs`, `roles/message.rs`, `roles/fixture.rs`, `roles/shim.rs`, `plan/board.rs`, `plan/challenge.rs`, `plan/files.rs`, `plan/stages.rs`, `registry/runs.rs`, `terminal/process.rs`.
- Agent-facing window paths under `ui/src/workspace/` — `board-drag.ts`, `challenges.tsx`, `draw.tsx`, `drawing-request.ts`, `package-activity.ts`, `part-face.tsx`, `project-start.tsx`, `registry.tsx`.
- Fixtures and contracts — `core/tests/project_contract.rs`, `core/tests/secrets.rs`, `core/tests/common/helper_jobs.rs`, `core/proto/samples/call-package.messages.json`, `core/proto/samples/reply-package.messages.json`. Additional protocol, store, launch and test call sites are cited below. This checkout has no tracked `integrations/`, standalone `SKILL.md` or root `AGENTS.md`. Align52 generates its project block and harness-specific instructions at runtime.

## Repaired

The agent-area run passed **380 tests**, with **22 ignored**. The protocol suite passed **30**. After the last sign-in, language and empty-return changes, I reran the affected suites, including the new probe regression. All ran with a temporary home and the shared four-job Cargo target. The review is committed locally on `build/r-agents`.

## For the window

- **Challenge answers on a pin can rewrite the whole part.** Raise a point at a drawing pin and answer it in words. The window looks for the pin among plan elements, falls back to the part, then asks the drawer to replace the part sentence. Include the original pin key and its scoped read. Ask for a change to the specific item the answer concerns. `ui/src/workspace/challenges.tsx:64`.
- **A detailed sketch can exceed the task input before an agent sees it.** Draft a new project from a sketch whose SVG exceeds 64 KiB. The window embeds the SVG in `thought.capture.text`. An unassigned draw-back does the same. Save the sketch and send its readable path and caption. The part-drawing request can likewise use the scoped read for steps and decisions. `ui/src/workspace/draw.tsx:111`, `:145`, `ui/src/workspace/project-start.tsx:37`, `ui/src/workspace/part-face.tsx:49`, `core/proto/src/args.rs:376`.
- **Code suggestions can fail silently.** A waiting or failed ChatGPT preference counts as available. When the helper call throws, Map code clears an internal flag and shows no error. Check the sign-in state, show the returned reason, and let the person retry. `ui/src/workspace/registry.tsx:21`, `:61`.
- **Package activity in the window still exceeds one reply.** The large-handoff reproduction above also exceeds the whole-project reply used by Home, the notch and the part. Fetch the summary these views need and page through conversation history when opened. `ui/src/workspace/package-activity.ts:12`, `core/src/packages.rs:92`.

## For another area

## Owner's call

## Not checked

- Live Claude Code, Codex and Antigravity turns, the owner’s sign-ins, the OS credential stores, installed Align52 cores and the Mac window were excluded by the review instructions. Harness evidence here comes from temporary stand-ins, recorded hook payloads and real CLI subprocesses. The signed recordings in `docs/build/join-4.md` are earlier evidence.
- Windows and Linux native execution were unavailable in this macOS checkout. I traced Unix search paths and Windows executable resolution in `core/src/terminal/process.rs`, plus Claude’s `auth status --json`, Codex’s `login status` and Antigravity’s `models` probes. The Antigravity adapter explicitly disables Windows at `core/src/agents/antigravity.rs:230`. The Linux credential refusal was exercised with synthetic command results.
- Chromium, WebKit, frame times and the protected window changes belong to the other reviews. The window findings above come from the checked-out source and protocol bounds.
