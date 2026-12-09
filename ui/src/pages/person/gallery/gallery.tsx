import { render } from 'preact';
import { useState } from 'preact/hooks';
import '../../../tokens.css';
import '../../../parts.css';
import '../../../draw/draw.css';
import '../../../craft/craft.css';
import '../../../kit/gallery/gallery.css';
import { Key, PageFrame, Tile, type GiveSession } from '../../../kit/index.ts';
import { Screen } from '../../../kit/gallery/samples.tsx';
import '../person.css';
import { SketchDialog } from '../sketch-dialog.tsx';
import { PersonGive } from '../give-list.tsx';
import { PointableStill } from '../pointable-still.tsx';
import type { SessionPromptBridge } from '../give.ts';
import './gallery.css';

const query = new URLSearchParams(location.search);
const example = query.get('case') || 'select';
const facts = { name: 'interface/poolside-screen', title: 'Poolside screen', maker: 'codex', by: 'Codex', date: 'Today', state: 'truth' } as const;
const sessions: GiveSession[] = [
  { id: 'pool', maker: 'codex', by: 'Codex', works: 'Poolside screen', state: 'working' },
  { id: 'store', maker: 'claude', by: 'Claude Code', works: 'Set storage', state: 'idle' },
  { id: 'watch', maker: 'agy', by: 'Antigravity', works: 'Watch controls', state: 'idle' },
];
const pieces = [{ name: 'paper', state: 'draft' }, { name: 'glass', state: 'draft' }] as const;
function buttonOptions() {
  const tokens = getComputedStyle(document.documentElement);
  const token = (name: string) => tokens.getPropertyValue(name).trim();
  return `<style>html{background:${token('--bg')}}body{margin:${token('--sp4')};}svg{display:block;width:100%;height:auto}</style>
    <svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 640 190" font-family="system-ui,sans-serif">
      <g data-piece="paper" title="Paper">
        <rect x="16" y="24" width="280" height="128" rx="8" fill="${token('--fg')}"/>
        <text x="40" y="58" font-size="16" fill="${token('--bg')}">Paper</text>
        <text x="40" y="115" font-size="38" fill="${token('--bg')}">Start set</text>
      </g>
      <g data-piece="glass" title="Glass">
        <rect x="344" y="24" width="280" height="128" rx="8" fill="none" stroke="${token('--fg3')}"/>
        <text x="368" y="58" font-size="16" fill="${token('--fg2')}">Glass</text>
        <text x="368" y="115" font-size="38" fill="${token('--fg')}">Start set</text>
      </g>
    </svg>`;
}
const markup = buttonOptions();
const project = 'tidepool';
const output = (action: string, value: string) => {
  document.body.dataset.action = action;
  document.body.dataset.value = value;
};
const bridge: SessionPromptBridge = {
  async pasteIntoSession(id, text) { output(id, text); return 'pasted'; },
  async resumeSession(_, id, text) { output('resume:' + id, text); return 'queued'; },
  async startSessionWithPaste(_, agent, text) { output(agent, text); return 'queued'; },
  async writeClipboard(text) { output('copy', text); },
};
function Gallery() {
  const [name, select] = useState<string | undefined>(example === 'give' ? facts.name : undefined);
  const [drawing, setDrawing] = useState(example === 'draw');
  const give = <PersonGive project={project} name={name} sessions={sessions} agents={['codex', 'claude', 'agy']} bridge={bridge} />;
  return <main class="person-gallery" tabIndex={-1} aria-label="Person tools">
    {example === 'draw' && <Key onClick={() => setDrawing(true)}>Draw</Key>}
    {drawing && <SketchDialog project={project} paper={{id:1,tool:'draw',place:{x:0,y:0}}}
      caller={{upload:async () => null, edit:async () => 'Show sketch.'}} close={() => setDrawing(false)}/>}
    {example === 'piece' ? <>
      <PageFrame {...facts} title="Start button" name="interface/start-button" onCopy={bridge.writeClipboard}>
        <PointableStill name="interface/start-button" form="svg" markup={markup} pieces={pieces}
          selected={name} onPoint={select} />
      </PageFrame>
      {give}
    </> : <div class="person-board-case kit-ground">
      <div class="person-case-body">
        <Tile {...facts} selected={name === facts.name} onPress={() => select(name === facts.name ? undefined : facts.name)}><Screen /></Tile>
        {give}
      </div>
    </div>}
  </main>;
}
render(<Gallery />, document.body);
