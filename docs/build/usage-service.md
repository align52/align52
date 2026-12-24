# Usage in the service

The service reads, from the agents' own session files on this machine, how many tokens each session used, turn by turn, and keeps the limits each provider last reported. `usage.read` gives a view everything it draws. No view is built here. The code is `core/src/usage.rs` (collection, the calls, Settings' figures), `core/src/usage/read.rs` (one reader per file format), `core/src/usage/limits.rs` (limits), the tables at the end of `core/src/store.rs`, and the types in `core/proto/src/usage.rs`.

## Privacy

Only numbers, ids, model names, folders and times are taken from the agents' files. A line is parsed only when a fast byte search finds a record type that counts (`"type":"assistant"`, `"type":"token_count"`, …); its typed reading skips every other field, the text of a message included, unread. Nothing of a message is stored, logged or sent. No credential file and no keychain is opened. The service never calls a provider's server; Claude Code's limits come from a short `claude` process that answers a control request without a model request. The repository's fixtures are synthetic.

## How it reads

- Each file is followed under a key (its path; a Codex file by its name, so that Codex's archive does not count it twice) with the byte after the last whole line read. A reading reads from there to the file's end as it was when opened. A last line without its newline is still being written and is read next time. A file shorter than its offset was replaced and is read from its start, where what was counted before is not counted again (Claude Code by message id, Codex by its running total, Antigravity by step).
- At a turn's end the hooks Align52 already gives the agents call `session.turn_usage` with the session's file (Claude Code and Codex at `Stop`, Antigravity when idle in a conversation, Copilot at `agentStop`). The service accepts only a `.jsonl` file inside the agent's own folder, answers at once, and reads afterwards on a thread of its own: the named file, a Claude Code session's `subagents` files, the Codex threads in the same day's folder.
- At start and every five minutes a background pass lists every session file of the four agents changed in the last 30 days, reads what changed in batches of up to 128 MB on a thread of its own, and writes each batch on the service's thread. One reading runs at a time; what is asked meanwhile runs after it. Sessions run outside Align52's terminals are found so; a session's project is the Align52 project whose folder holds the session's folder.
- Turns are stored in parts of 15 minutes, so that a turn that runs past midnight counts on each day by the time of its records in every time zone. `usage.read` joins a turn's parts again.
- Tables: `usage_files` (offsets), `usage_seen` (the largest counts per Claude Code message), `usage_sessions`, `usage_turns`, `usage_limits`. Each row's document is JSON read with unknown fields ignored. Turns and sessions older than 31 days and files not read for 32 days go at the end of each whole pass.

## Sources per agent

| Agent | File | Counts | Model | Sub-agents |
|---|---|---|---|---|
| Claude Code | `~/.claude/projects/<folder>/<session>.jsonl` (`CLAUDE_CONFIG_DIR` where set) | `type=assistant`: `message.usage.{input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens}`, each `message.id` once with its largest counts; a turn is the user record with a `promptId` that is no tool result (`sourceToolAssistantUUID`, `toolUseResult`) and no note (`isMeta`) | `message.model`; `<synthetic>` is Claude Code's own and left out | `<session>/subagents/agent-*.jsonl`, each with its own offset, counted in the parent session |
| Codex | `~/.codex/sessions/Y/M/D/rollout-*.jsonl`, `archived_sessions/` (`CODEX_HOME` where set) | `token_usage_record.usage` per model response where Codex writes it (0.172); before that, the running total `event_msg/token_count.info.total_token_usage` | `turn_context.model` | a spawned thread's file: its first `session_meta` names it (`id`), its parent (`parent_thread_id`) and its root session (`session_id`), in which it counts |
| Antigravity | `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl` | `PLANNER_RESPONSE.{input_tokens, output_tokens, cache_read_tokens}`, each step once | the row's `model` | none reported |
| Copilot | `~/.copilot/session-state/<session>/events.jsonl` (`COPILOT_HOME` where set) | `session.shutdown.data.modelMetrics.<model>.usage.{inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens}`; one per run of a session, a resumed run counts from zero, so the runs add up | the metrics' key | none |
| OpenCode, Cursor, Pi, Qwen | their hook payload, as before (`session.usage`) | not in `usage.read` | | |

OpenCode keeps its sessions in its own SQLite database; the service has SQLite but no reader for that schema yet. Antigravity's fuller record is its conversation database, whose rows are protobuf; the service has no protobuf reader and gets none.

## Measured, estimated, unknown

- Measured: every token counter of Claude Code, Codex, Antigravity and Copilot that its record names. A counter an agent does not record is absent, never zero: Antigravity has no cache write and no reasoning, Claude Code no reasoning apart from its output. `total` is input, output and both caches; for Codex it is Codex's own `total_tokens`.
- Short by its source: Antigravity's transcript can miss a generation its database holds; each Antigravity session says so in its `note`.
- Estimated: `agent_cost_usd`, Claude Code's own `cost-state.totalCostUSD`, passed on as its own estimate. No other money figure exists.
- Unknown: a record that should name its counts and does not is counted in the session's `unread` and named in its `note`, never as zero. Limits the service could not read are `unknown` with the reason.

## Limits

Each window: kind (five-hour, weekly, model, spend, other), the provider's name, `used` with percent and reset, `absent` when the provider reports that the account has no such window, or `unknown`; when it was read and from where.

- Claude Code: the control request `get_usage` to `claude -p --input-format stream-json --output-format stream-json --verbose` (the request written on its input, the `control_response` read, the input closed; no model request; at most 12 s), run in Align52's own folder for Claude Code, one process at a time, when a Claude Code turn ends and the last reading is over five minutes old, and when `usage.read` asks with `refresh`. Read: `rate_limits.five_hour`, `.seven_day` (`null` is absent, a missing key unknown), further `rate_limits` windows per model, `model_scoped[]`, `limits[]`, `spend`/`extra_usage`, `subscription_type` as the plan and `rate_limits_available` as whether the account has subscription limits. A build with the test fixtures never runs it.
- When `get_usage` fails or the installed Claude Code does not know it, its windows are unknown with the reason and Align52's folder for Claude Code gets the file `limits-by-status-line`. While that file is there, a run Align52 starts or adopts gets a `statusLine` in the `--settings` it already passes, running `align52 hook claude status-line`, which draws nothing and passes `rate_limits.{five_hour, seven_day}.{used_percentage, resets_at}` on; only when the person's user settings (`settings.json`, `settings.local.json`), managed settings and the project's `.claude/settings*.json` have no `statusLine`. A settings file that cannot be read counts as having one. A good `get_usage` reading removes the file.
- Codex: `rate_limits` in each `token_count`, keyed by `limit_id`; 300 minutes is the five-hour window, 10080 the weekly; a snapshot that names windows but not a five-hour or weekly one says that one is absent; a newer snapshot of a limit drops the windows it no longer names. `plan_type` is the plan.
- Antigravity: `quota.<bucket>.{remaining_fraction, reset_time}` from the status its title script is told, passed at the turn's end.
- Copilot: none recorded.
- A window whose reset has passed is unknown in `usage.read` until read again.

## Settings › Agents

`agents.usage` keeps its shape. Claude Code's row was the size of its last request (`Last request`); it is now `Last session`, what the agent's latest session used with its sub-agents. Codex's and Antigravity's `Last session` come from the same reading. Antigravity's `context_window.total_*` was labelled a session total: on the captured runs in `core/tests/fixtures/agents/agy` its `total_input_tokens` grew by 90 between two states while the response between them used 9,651 input tokens, `total_output_tokens` is the sum of the outputs, and `used_percentage` is `total_input_tokens / context_window_size`. It is the conversation's context as it stands, now shown as `Context in use`. A worker's `Used` in the package table is its session's whole count with sub-agents, read by the service, for every agent whose files it reads; it was the last record per message of isolated Claude Code workers only. The page also refreshes on `glance.usage`.

## Protocol

- `usage.read` (device) `{day?, zone, refresh}` → `{read, reading, sources[], limits[], days[], sessions[]}`: per agent how its figures are known; each agent's plan, whether it has subscription limits and its windows; tokens per day for the last 30 days by agent, model and project with the sub-agents' part; the sessions with turns on `day` in `zone`, each with terminal, folder, project, models, first and last time, counters, sub-agent counters, the agent's cost estimate, `known`, `note`, `unread`, when it was read, and its turns on that day (at most 120 a session and 2,400 in all; `more_turns` counts the rest).
- `session.turn_usage` (session) `{transcript?, session?, limits[]}`.
- `glance.usage` is the time the figures last changed: the notice a view reads again on.
- The statistics views' figures beyond tokens and limits (the parts each turn wrote to, waits on the person, lines per part, live sessions, shares per project, Claude Code's own reading of the week, the view of one project, `fixture.usage`) are in `docs/build/many-views-statistics-service.md`.

## Counting repeated records

Claude Code can repeat a message for each content block and later report zero usage. The collector keeps the largest count for each message ID across reads. Sub-agent messages contribute their own usage.

Codex per-response records include compaction. A repeated token count must count once. The service keeps the provider’s total separately from input and output because the fields can differ. The first session metadata record identifies a thread when the file also contains its parent’s metadata.

Antigravity transcripts can omit a generation that appears in the conversation database. The session note records that limitation.
