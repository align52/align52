import type { FormName, PageInput } from '../index.ts';

export interface Fixture {
  form: FormName;
  label: string;
  file: string;
  source: string;
  selector?: string;
  failure?: boolean;
}

export const STREAK_FIXTURE: Fixture = {
  form: 'markdown',
  label: 'Streak counting rules',
  file: 'streaks.md',
  source: [
    '# Streak counting rules',
    '## Decision: derive streaks from history, never store a counter',
    'Compute `currentStreak` on demand from `checkIns[habitId]` rather than caching `{ currentStreak, lastCheckedOn }` on each `Habit`.',
    [
      '| | Computed from `checkIns` (chosen) | Stored counter on `Habit` |',
      '| --- | --- | --- |',
      '| Reversible un-check | Always exact (`13 -> 12`, `1 -> 0`) with zero extra state | Must carefully track prior streak or break on edits |',
      '| Midnight rollover | Automatically resets missed streaks at read time; no background job | Requires stale-date checks on every read |',
      '| Future past-day edits | Immediately reflects edits to yesterday or earlier | Drifts out of sync unless recomputed anyway |',
      '| Performance | O(streak length) `Set.has()` lookups — microseconds | O(1) |',
    ].join('\n'),
    '## Decision: today-in-progress keeps the streak alive',
    'When `today` is not checked yet, start counting backward from `yesterday`. Only drop to `0` once a full calendar day (`yesterday`) has passed without a check-in.',
    [
      '| | Pending-today alive (chosen) | Strict today only | Completed days only (exclude today) |',
      '| --- | --- | --- | --- |',
      '| Morning after 3-day streak (today unchecked) | Shows `3` ("3 days") — day isn\'t over yet | Shows `0` ("No streak yet") until checked, then jumps to `4` | Shows `3` |',
      '| Immediately after checking today | Increments to `4` ("4 days") | Jumps `0 -> 4` | Stays `3` until midnight (no feedback) |',
      '| Immediately after un-checking today | Drops cleanly back to `3` | Drops `4 -> 0` | Stays `3` |',
      '| Morning after missing yesterday | `0` ("No streak yet") | `0` | `0` |',
    ].join('\n'),
    '## Edge-case reference',
    [
      '| | On read | On write |',
      '| --- | --- | --- |',
      '| Reversible un-check | Always exact (`13 -> 12`, `1 -> 0`) with zero extra state | Must track prior streak or break on edits |',
      '| Midnight rollover | Resets missed streaks at read time; no background job | Requires stale-date checks on every read |',
      '| Future past-day edits | Immediately reflects edits to yesterday or earlier | Drifts out of sync unless recomputed anyway |',
      '| Performance | O(streak length) `Set.has()` lookups — microseconds | O(1) |',
    ].join('\n'),
    '## State transitions across a week',
    [
      '| Case | Streak | Today | Yesterday | Un-check | Rollover | Complexity |',
      '| --- | ---: | --- | --- | --- | --- | --- |',
      '| Active run | 4 | Checked | Checked | Drops to 3 | Resets at midnight | `O(k)` |',
      '| Morning pending | 3 | Pending | Checked | Stays 3 | Holds until midnight | `O(k)` |',
      '| Missed yesterday | 0 | Pending | Missed | Stays 0 | Already zero | `O(1)` |',
      '| Backfill edit | 6 | Checked | Checked | Recomputes | No background job | `O(k)` |',
    ].join('\n'),
    '## Stored identifiers and digests',
    [
      '| Key | Token | Notes |',
      '| --- | --- | --- |',
      '| Recomputation strategy | `align52_storage_history_compute_reversible_streak_without_cached_counter_v2` | Wraps after underscores without breaking ordinary words |',
      '| Snapshot digest | `9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08` | Unbroken hex digest wraps inside its cell with no overflow |',
    ].join('\n'),
    '> Derived counts stay accurate across offline edits, timezone shifts, and un-checks.',
    '- Store local calendar dates as `YYYY-MM-DD` strings.\n- Count backward until the first missing day.',
    '```ts\nexport function currentStreak(days: Set<string>, today: string, yesterday: string): number {\n  let cursor = days.has(today) ? today : yesterday;\n  let total = 0;\n  while (days.has(cursor)) { total += 1; cursor = previousDay(cursor); }\n  return total;\n}\n```',
    '---',
    'All date comparisons use the local calendar day recorded with the check-in.',
  ].join('\n\n'),
};

export const fixtures: Fixture[] = [
  {
    form: 'markdown', label: 'Markdown', file: 'poolside.md',
    source: [
      '# Poolside screen',
      'The next set stays readable from the end of the lane. The [training plan](https://example.com/plan) has the full session.',
      'Start of a set\n--------------',
      '- [x] Show the target distance\n- [ ] Add the rest interval',
      '| Set | Distance |\n| --- | ---: |\n| Warm-up | 200 m |\n| Main | 800 m |',
      '```text\npace: 01:45 / 100 m\n```',
    ].join('\n\n'),
  },
  STREAK_FIXTURE,
  {
    form: 'mermaid', label: 'Mermaid flowchart', file: 'start.mmd', selector: 'lap',
    source: 'flowchart TD\nready[Ready] --> lap[Swim a lap]\nlap --> count[Save lap]',
  },
  {
    form: 'mermaid', label: 'Mermaid state diagram', file: 'timer.mmd',
    source: 'stateDiagram-v2\n[*] --> Swimming\nSwimming --> Resting : Lap saved\nResting --> [*]',
  },
  {
    form: 'mermaid', label: 'Mermaid sequence', file: 'sync.mmd',
    source: 'sequenceDiagram\nparticipant W as Watch\nparticipant P as Phone\nW->>P: Send lap\nP-->>W: Lap saved',
  },
  {
    form: 'mermaid', label: 'Mermaid entity diagram', file: 'session.mmd',
    source: 'erDiagram\nSESSION ||--o{ LAP : records\nSESSION {\n string id PK\n date started\n}\nLAP {\n string id PK\n int meters\n}',
  },
  {
    form: 'mermaid', label: 'Mermaid timeline', file: 'delivery.mermaid',
    source: 'timeline\n    title Poolside release\n    section Prototype\n        Week 1 : Test the timer : Log laps by hand\n        Week 2 : Pair a watch\n               : Test offline sync\n    section Release\n        Week 3 : Ship to swim coaches',
  },
  {
    form: 'dot', label: 'Graphviz DOT', file: 'storage.gv',
    source: 'digraph Storage {\n  log [label="Lap log", shape=box];\n  queue [label="Sync queue", shape=box];\n  db [label="Training history", shape=cylinder];\n  log -> queue; queue -> db;\n}',
  },
  {
    form: 'csv', label: 'CSV table', file: 'sets.csv',
    source: 'Set,Distance (m),Rest (s),Average pace,Heart rate (bpm),Watch battery (%)\nWarm-up,200,30,01:58,126,94\nMain,800,45,01:45,158,87\nCool-down,200,0,02:04,118,83',
  },
  {
    form: 'json-table', label: 'JSON table', file: 'lanes.json',
    source: JSON.stringify([
      { Lane: 'North', Swimmers: 4, 'Open laps': 2 },
      { Lane: 'Centre', Swimmers: 3, 'Open laps': 4 },
      { Lane: 'South', Swimmers: 2, 'Open laps': 5 },
    ]),
  },
  {
    form: 'vega-lite', label: 'Vega-Lite chart', file: 'laps.vl.json',
    source: JSON.stringify({
      $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
      title: 'Lap time by weekday',
      description: 'Lap time in seconds from Monday to Friday',
      data: { values: [
        { Day: 'Mon', Seconds: 112 }, { Day: 'Tue', Seconds: 110 }, { Day: 'Wed', Seconds: 107 },
        { Day: 'Thu', Seconds: 109 }, { Day: 'Fri', Seconds: 105 },
      ] },
      mark: { type: 'line', point: true },
      height: 145,
      width: 225,
      encoding: {
        x: { field: 'Day', type: 'ordinal', sort: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], axis: { title: null, labelAngle: 0 } },
        y: { field: 'Seconds', type: 'quantitative', scale: { domain: [100, 115] } },
      },
    }),
  },
  {
    form: 'latex', label: 'LaTeX formula', file: 'pace.tex',
    source: String.raw`\text{Pace}_{100} = \frac{100\,t}{d}, \quad d \gt 0`,
  },
  {
    form: 'latex', label: 'Invalid formula', file: 'broken.tex',
    source: String.raw`\frac{100t}{`, failure: true,
  },
  {
    form: 'json-table', label: 'Empty JSON table', file: 'empty.table.json',
    source: '[]',
  },
];

export const asInput = (fixture: Fixture): PageInput =>
  ({ file: fixture.file, bytes: new TextEncoder().encode(fixture.source), selector: fixture.selector });
