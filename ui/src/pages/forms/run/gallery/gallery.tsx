import '../../../../tokens.css';
import '../../../../parts.css';
import '../../../../draw/draw.css';
import '../../../../craft/craft.css';
import '../../../../kit/gallery/gallery.css';
import './gallery.css';
import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import tokens from '../../../../tokens.css?raw';
import { PageFrame } from '../../../../kit/index.ts';
import { RunForm, type LiveReactProps, type RunFormProps } from '../page.tsx';
import type { CellOutput } from '../../../../../../core/proto/protocol.ts';

const data = (s: string) => new TextEncoder().encode(s);
const done = (text: string): CellOutput => ({ run: 'fixture', sequence: 1, state: 'finished', text });
const splits = [['1', '48.2'], ['2', '47.6'], ['3', '46.9']];
const table = '<table><tr><th>Lap</th><th>Seconds</th></tr>' + splits.map(r => '<tr>' + r.map(s => '<td>' + s + '</td>').join('') + '</tr>').join('') + '</table>';
// A raster attachment made by this fixture. Notebook pictures are usually
// plots, so these pixels show the actual series used in the example cells.
function plot() {
  const canvas = document.createElement('canvas');
  canvas.width = 560; canvas.height = 124;
  const c = canvas.getContext('2d')!;
  const ink = getComputedStyle(document.documentElement);
  c.fillStyle = ink.getPropertyValue('--bg'); c.fillRect(0, 0, canvas.width, canvas.height);
  c.font = '20px monospace';
  splits.forEach(([lap, value], i) => {
    c.fillStyle = ink.getPropertyValue('--fg2');
    c.fillText('Lap ' + lap, 0, 25 + i * 40);
    c.fillStyle = ink.getPropertyValue('--fg');
    c.fillRect(100, 12 + i * 40, (Number(value) - 42) * 47, 8);
    c.fillText(value + ' s', 420, 25 + i * 40);
  });
  return canvas.toDataURL('image/png').split(',')[1]!;
}
const image = plot();
const chart = { output_type: 'display_data', data: { 'image/png': image } };
const book = { nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3' } }, cells: [
  { cell_type: 'markdown', source: 'Poolside splits\nSession 12, 25 m freestyle' },
  { cell_type: 'code', source: 'splits.tail(3)', outputs: [{ output_type: 'display_data', data: { 'text/html': table } }] },
  { cell_type: 'code', source: 'plot_splits(splits)', outputs: [chart] },
  { cell_type: 'code', source: 'print(f"{len(splits)} laps")', outputs: [{ output_type: 'stream', text: '3 laps' }] },
  { cell_type: 'code', source: 'splits.loc[4]', outputs: [{ output_type: 'error', ename: 'KeyError', evalue: '4' }] },
] };
const jsx = 'export default function Splits() { return <main><h2>Poolside splits</h2><table><tbody>{[48.2,47.6,46.9].map((s,i)=><tr key={s}><th>Lap {i+1}</th><td>{s} s</td></tr>)}</tbody></table></main> }';
type Sample = { title: string; file: string; source: string; result: string; form?: string };
const samples: Record<string, Sample> = {
  notebook: { title: 'Freestyle session', file: 'splits.ipynb', form: 'notebook', source: JSON.stringify(book), result: '' },
  python: { title: 'Fastest split', file: 'fastest.py', source: 'splits = [48.2, 47.6, 46.9]\nprint(f"Fastest split: {min(splits)} s")', result: 'Fastest split: 46.9 s' },
  javascript: { title: 'Average split', file: 'average.js', source: 'const splits = [48.2, 47.6, 46.9];\nconst mean = splits.reduce((a, b) => a + b) / splits.length;\nconsole.log(mean.toFixed(1) + " s");', result: '47.6 s' },
  typescript: { title: 'Split range', file: 'range.ts', source: 'const splits: number[] = [48.2, 47.6, 46.9];\nconsole.log((Math.max(...splits) - Math.min(...splits)).toFixed(1));', result: '1.3' },
  shell: { title: 'Session files', file: 'sessions.sh', source: 'for file in sessions/*.csv; do\n  basename "$file"\ndone', result: 'freestyle.csv\nrecovery.csv' },
  sqlite: { title: 'Three quickest laps', file: 'fastest.sql', source: 'SELECT lap, seconds\nFROM splits\nORDER BY seconds\nLIMIT 3;', result: 'lap  seconds\n---  -------\n3    46.9\n2    47.6\n1    48.2' },
  jsx: { title: 'Poolside splits', file: 'splits.jsx', form: 'jsx', source: jsx, result: table },
  tsx: { title: 'Poolside splits', file: 'splits.tsx', form: 'jsx', source: 'type Seconds = number;\n' + jsx, result: table },
};
const choice = new URLSearchParams(location.search).get('form') || 'python';
const sample = samples[choice] || samples.python!;

function FixtureLive(props: LiveReactProps) {
  // The gallery's two fixed components can send one kind of data back. The
  // production adapter is supplied by the closed-frame package at the join.
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && typeof e.data?.still === 'string') latest.current.onSnapshot(e.data.still);
    };
    addEventListener('message', receive);
    return () => removeEventListener('message', receive);
  }, []);
  const theme = '<style>' + tokens + 'body{background:var(--bg);color:var(--fg);font:var(--f-text);margin:var(--sp4)}h2{font:var(--f-label)}table{font:var(--f-code);border-collapse:collapse}th,td{text-align:start;padding:var(--sp1) var(--sp4) var(--sp1) 0;border-bottom:var(--hairline) solid var(--line)}</style>';
  const report = `<script>const root = document.getElementById('root');const report = () => {if(root.hasChildNodes())parent.postMessage({still:root.innerHTML},'*')};new MutationObserver(report).observe(root,{childList:true,subtree:true,characterData:true});report();<\/script>`;
  return <iframe ref={frame} title="Fixture live preview" sandbox="allow-scripts" style={{ width:'100%', border:0 }}
    srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'">' + theme + props.document + report} />;
}
function example(after: boolean) {
  const results = new Map<number, CellOutput>();
  if (after) {
    if (choice === 'notebook') results.set(3, done(JSON.stringify({ output_type:'stream', text:'4 laps' }) + '\n'));
    else results.set(-1, { ...done(sample.result), database: choice === 'sqlite' ? 'training.sqlite' : null });
  }
  const read: RunFormProps['call'] = async args => {
    const index = args.cell ?? -1;
    if (args.action.kind === 'run' || args.action.kind === 'run_notebook') results.set(index, done(sample.form === 'notebook' ? JSON.stringify({ output_type:'stream', text:'4 laps' }) : sample.result));
    if (args.action.kind === 'save_preview') results.set(index, done(args.action.markup));
    return results.get(index) ?? null;
  };
  return <section class="g-piece" data-case={after ? 'after' : 'still'}>
    <h2>{after ? 'After a run' : 'Still'}</h2>
    <div class="g-pane"><PageFrame title={sample.title} name={'training/' + sample.file.split('.')[0]} state="draft" maker="codex" by="Codex" date="today">
      <RunForm project="tidepool" projectName="tidepool" name={sample.title} version="fixture" form={sample.form || 'cell'}
        file={sample.file} bytes={data(sample.source)} call={read} LiveFrame={FixtureLive}
        picture={choice === 'jsx' && !after ? { name: 'splits.png', bytes: Uint8Array.from(atob(image), ch => ch.charCodeAt(0)) } : undefined} />
    </PageFrame></div>
  </section>;
}
document.documentElement.dataset.effects = 'still';
render(<main class="g-sheet">{example(false)}{example(true)}</main>, document.body);
