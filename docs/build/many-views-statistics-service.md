# Many views, package S: what the statistics views need from the service

The two statistics windows of the proposal (across projects, and inside one project) draw from one call, `usage.read`. This package gives that call what the mocked windows draw and the service lacked. It builds no view. The code is `core/src/usage/stats.rs` (joins, waits, lines, the live sessions, the project view, the background reading of plan, record and git), `core/src/usage/limits.rs` (Claude Code's own reading of the week), `core/src/usage.rs` (the call), the tables `usage_waits`, `usage_commits` and `usage_heads` at the end of `core/src/store.rs`, and the types in `core/proto/src/usage.rs`. `docs/build/usage-service.md` still describes the tokens and limits underneath.

## Built

A page check gives the service its figures with `fixture.usage` (only a core built with its test fixtures answers): sessions with their turns (stored as a reading would; a session's `worker` stands as given, where a real session's is set from the service's own worker terminals), limits, waits, record lines, commits (a file may name its part in place of the registry) and live sessions given as they are. Everything else runs as with real files.

## The call, for the view package

```ts
usage.read(args: {
  day?: "YYYY-MM-DD",          // the day whose sessions and lanes to give; today when absent
  zone: number,                // minutes east of UTC
  refresh: boolean,            // read limits, files, plans and git again now
  project?: ProjectId,         // narrows `sessions` and adds `project`
  from?: "YYYY-MM-DD", to?: "YYYY-MM-DD",  // the period, inclusive, within the last 30 days; the seven days to today when absent
}) → {
  read, reading, sources, limits,      // as before; limits[i].provider is Claude Code's reading of the week;
                                       // sources[i].sub_agents: Known (unknown where the agent reports none) and
                                       // sources[i].short: bool (its own count can run short of what it used)
  days,                                // 30 days by day, agent, model, project
  sessions: UsageSession[],            // the day's; each turn with writes[], each session with waits[] and worker
  period: { from, to },
  now: UsageNow[],
  projects: UsageShare[],
  project: ProjectUsage | null,
}
```

What each window draws, and from where:

| Mock | Field |
|---|---|
| Now: mark, agent, project, words, since, tokens | `now[]`: `agent`, `project`, `state`, `doing[0].word` with `doing[0].name`, `since`, `tokens` |
| Limits | `limits[]` as before; absent windows say `absent` |
| The Claude plan's own reading of the week | `limits[claude].provider`: `week.requests`, `week.sessions`, `week.advice[].title`, `surfaces[]` (100 % from Claude Code) |
| Tokens per day | `days[]` |
| Which project took what, in no project | `projects[]`, `project: null` for in no project |
| Sub-agents' part of the week | `projects[].sub_agents` or `days[].sub_agents` |
| This week in a project: tokens, sessions, workers, sub-agents | `projects[]` row of the project; `project.sessions[]` with `worker` and `more_sessions` |
| Tokens by part, no part written | `project.parts[]`, the row without `part` last |
| Lines per part, package under way, from its package | `project.lines[]` (`from: commits` or `package`), `project.runs[]` |
| Who did what today: lanes, blocks named by part, ticks, waits | `sessions[]` of `day`: `turns[].time/end`, `turns[].writes[].part` and `.time`, `waits[]` |
| The hover: 11:40 to 14:02, tokens, plan writes, built at | a turn's span and tokens, its `writes.length`; `project.runs[].last` |
| Where one session went | `project.sessions[]`: `main`, `sub_agents[]` |

The blessed example, `core/proto/samples/reply-usage.read.json`, abridged to what is new:

`fixture.usage` (device, fixture builds only), as a page check sends it:

A fixture's turns are stored one row per turn; a fixture sub-agent turn goes with its session's turn by time, so its tokens count as estimated. Waits, writes and commits accumulate; `now` rows come after the live sessions.

## Measured, estimated, unknown

- Measured: every token counter as before; a write's time and part (the record's line and the plan); a wait's start and end (the service saw the question open and close); lines added and removed (git's own numbers, a worktree's measured diff); the provider's figures, as the provider's.
- Measured by its link, estimated by its split: a part's `tokens` is measured where a turn wrote to that one part and its sub-agents name its prompt; `estimated` holds the share from turns that wrote to several parts (split by writes) and from sub-agents tied by time.
- A tie by time (`joined: "time"`) is certain in the sense stated above (one candidate), not a guess among several; a line with several candidates stays untied.
- Unknown: a write no turn takes (counted in `writes.writes`, not in `by_session` or `by_time`); lines of a file no part holds (`part: null`); a commit's session where it names no agent or several, or where no or several sessions of it were in a turn (`session: null`); lines when the folder is no git checkout or git cannot be asked (`lines_known: "unknown"` with `lines_note`); `since` of a session whose change the service did not see; `tokens` of a live session before its first turn was read.
- No money figure is added. `agent_cost_usd` stays Claude Code's own estimate where it was.

## Turned

## Waits

- The views are not built (package after this one).
- The record's own `when` is the system's clock; in a test with the fixture clock held elsewhere, a write and a turn must be made on the same clock (the test reads the line's time back).
- Codex threads name no parent prompt; their tokens go with their session's turn by time, as estimated. Antigravity and Copilot report no sub-agents.
- A write by an agent whose session works outside the project's folder (a worker in a copy of the project started outside Align52) is tied to no turn: its session is not the project's, and the line names no session.
- An entry removed from the plan no longer tells its part; its writes count toward no part (`part: null`) unless the key itself is a part's.
- The figures against the owner's real data were checked outside the repository; they are in the hand-back, not here.

## Seam

- `core/src/store.rs`: one migration appended after `SCHEMA_USAGE` (`SCHEMA_USAGE_STATS`, `CREATE … IF NOT EXISTS`). A package that also appends a migration must keep both entries in one order at the join.
- `core/proto/tests/wire.rs`: `Name::ALL.len()` is 126 and devices' calls 86 with `fixture.usage`; a package that adds a call adds to both.
- `core/proto/tests/project/wire.rs`: only the `usage.read` example changed.
- `core/src/effects.rs` (`published` calls `usage::stats::observe`), `core/src/live.rs` (`marks` for the live sessions, and `usage::touched` where a mark appears or goes), `core/src/registry.rs` (`Owners`: the registry asked which element holds a file), `core/src/calls.rs` (`fixture.usage`), `docs/core-design.md` (the row of `usage.read`): small hunks, outside the usage files.
- `core/tests/packages.rs`: one test appended at the end.

## Done when

1. `core/tests/usage_stats.rs` `a_turn_is_named_by_the_part_it_wrote_and_a_wait_by_when_it_began_and_ended` (a write from a session's terminal joins its turn; the sub-agent's tokens go with it; part tokens and coverage); `usage::stats::tests::a_write_joins_the_turn_of_its_session_and_an_unnamed_one_only_when_one_session_ran`.
2. The same service test: the wait's start and end, `now` waiting since the question, the notice on a wait.
3. `lines_per_part_come_from_git_through_the_registry_and_a_commit_names_its_session` (registry folder mapping, unmapped file, a person's commit without session); `core/tests/packages.rs` `statistics_name_each_run_by_its_part_and_count_the_lines_git_counts` (a run's part, and the commits' lines equal `git log --numstat`); `usage::stats::tests::git_log_reads_as_commits_with_their_files_and_one_agent`.
4. `usage::limits::tests::the_providers_reading_of_the_week_passes_through_by_field_name`, on the real answer's shape with an unknown field and the fix prompt left unread.
5. The first service test: `now` with state, since, the live mark's verb, place, part and name, tokens and the agent's session; the notice on a live mark.
6. The first and third service tests: `projects` with the project's row and the row in no project.
7. `samples_match_byte_for_byte` and `protocol.ts` blessed; `a_page_check_gives_the_service_turns_waits_writes_lines_and_live_sessions` for `fixture.usage`.
