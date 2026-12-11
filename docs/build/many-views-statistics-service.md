# Statistics service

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
