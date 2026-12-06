import type { FormName, PageInput } from '../index.ts';

export interface Fixture {
  form: FormName;
  label: string;
  file: string;
  source: string;
  selector?: string;
  failure?: boolean;
}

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
