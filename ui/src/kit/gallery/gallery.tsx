// The kit's gallery: every piece in every state on the app's real ground, and one composed board. It is reached in
// the dev build at /kit.html and photographed by scripts/kit-shots.cjs. `?only=<piece>` shows one piece alone;
// `?only=board` shows the composed board as a whole window.
import '../../tokens.css';
import '../../parts.css';
import '../../draw/draw.css';
import '../../craft/craft.css';
import '../kit.css';
import './gallery.css';
import type { ComponentChildren, JSX } from 'preact';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import {
  PreviewPane, PreviewSplit, DrawingSurface, PieceOutline, CodeOutput, BinCount, ChangedSign, Dither, DitherField, Field, Key, Mark, Name, PageFrame, PageHeader, PlainName, Row, RowList, StateSign,
  Thread, Threads, Thumb, Tile, NotePaper, ToolRail, type KeyRank, type PageFacts, type Tool,
} from '../index.ts';
import { FRONTS, GONE } from '../dither.ts';
import { Built, Button, Screen, States, Ways } from './samples.tsx';

import { blankPad } from '../../workspace/pad-store.ts';

const only = new URLSearchParams(location.search).get('only');
const still = new URLSearchParams(location.search).get('effects');
if (still) document.documentElement.dataset.effects = still;

// The example project of the proposal: a swim training app, three weeks in.
const PAGES = {
  how: { title: 'How Tidepool is built', name: 'how-tidepool-is-built', state: 'truth', maker: 'claude', by: 'Claude Code', date: '14 Nov', dateTime: '2026-11-14' },
  poolside: { title: 'Poolside screen', name: 'poolside-screen', state: 'truth', maker: 'agy', by: 'Antigravity', date: '2 Dec', dateTime: '2026-12-02' },
  states: { title: 'States of a set', name: 'states-of-a-set', state: 'truth', maker: 'claude', by: 'Claude Code', date: '20 Nov', dateTime: '2026-11-20' },
  start: { title: 'Start button: Soft outline', name: 'start-button', state: 'truth', maker: 'codex', by: 'Codex', date: 'today', dateTime: '2026-12-05' },
  storage: { title: 'Where sets are stored, three ways', name: 'set-storage', state: 'draft', maker: 'agy', by: 'Antigravity', date: 'today', dateTime: '2026-12-05' },
} as const satisfies Record<string, PageFacts>;
type PageId = keyof typeof PAGES;
const BODY: Record<PageId, () => JSX.Element> = { how: Built, poolside: Screen, states: States, start: Button, storage: Ways };
const tile = (id: PageId) => {
  const { state, ...facts } = PAGES[id], Body = BODY[id];
  return { ...facts, state: state as 'draft' | 'truth', children: <Body /> };
};

function Piece({ id, title, ground = false, column = false, children }: { id: string; title: string; ground?: boolean; column?: boolean; children: ComponentChildren }) {
  if (only && only !== id) return null;
  return (
    <section class="g-piece" data-shot={id}>
      <h2>{title}</h2>
      <div class={'g-stage' + (ground ? ' kit-ground' : '')} data-ground={ground ? '' : undefined} data-column={column ? '' : undefined}>{children}</div>
    </section>
  );
}
function Case({ label, width, fill = false, children }: { label: string; width?: number; fill?: boolean; children: ComponentChildren }) {
  return (
    <figure class="g-case" data-case={label} data-stretch={fill ? '' : undefined} style={width ? { width: width + 'px' } : undefined}>
      {children}
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function Tiles() {
  const [gone, setGone] = useState(false), [picked, setPicked] = useState(true);
  return (
    <Piece id="tile" title="Tile" ground>
      <Case label="truth"><Tile {...tile('poolside')} /></Case>
      <Case label="draft"><Tile {...tile('storage')} /></Case>
      <Case label="idea bin"><Tile {...tile('storage')} state="bin" /></Case>
      <Case label="your note"><Tile title="Recovery interval" name="recovery-interval" maker="you" by="You" date="today" state="draft"
        face={<NotePaper value={'Recovery interval\nKeep the last split visible between sets.'}/>} /></Case>
      <Case label="long note"><Tile {...tile('storage')} title="Rest between sets" name="rest-between-sets"
        face={<NotePaper value={'Rest between sets\nKeep the rest clock below the last split. The coach can read both from the end of the lane.\n\nStart the next interval when the swimmer pushes off. Leave the last split in view until then.'}/>} /></Case>
      <Case label="selected"><Tile {...tile('states')} selected={picked} onPress={() => setPicked(!picked)} /></Case>
      <Case label="draft, selected"><Tile {...tile('storage')} selected /></Case>
      <Case label="described files have changed"><Tile {...tile('how')} changed /></Case>
      <Case label="under the pointer"><Tile {...tile('start')} show="hover" /></Case>
      <Case label="keyboard focus"><Tile {...tile('start')} show="focus" /></Case>
      <Case label="leaving for the idea bin, at rest"><Tile {...tile('storage')} leaving /></Case>
      <Case label="leaving, played once">
        <Tile {...tile('storage')} leaving={gone} />
        <span data-play="tile"><Key rank="ordinary" onClick={() => setGone(!gone)}>{gone ? 'Bring set-storage back' : 'Send set-storage to the idea bin'}</Key></span>
      </Case>
    </Piece>
  );
}

function Headers() {
  const long: PageFacts = { ...PAGES.storage, title: 'Where the sets of a training plan are stored when the phone and the watch disagree, three ways', name: 'set-storage/both-synced' };
  return (
    <Piece id="header" title="Page header" column>
      {([['draft, 960', PAGES.storage, 960], ['truth, 960', PAGES.start, 960], ['idea bin, 960', { ...PAGES.storage, state: 'bin', name: 'start-button/paper', title: 'Start button: Paper' }, 960],
        ['truth, 560', PAGES.how, 560], ['draft, 360', PAGES.storage, 360], ['longest, 560', long, 560], ['longest, 320', long, 320]] as [string, PageFacts, number][]).map(([label, facts, width]) => (
        <Case key={label} label={label} width={width} fill><div class="g-pane"><PageHeader {...facts} /></div></Case>
      ))}
    </Piece>
  );
}

const Signs = () => (
  <Piece id="state" title="State sign">
    <Case label="with its word"><div class="g-line"><StateSign state="truth" word /><StateSign state="draft" word /><StateSign state="bin" word /></div></Case>
    <Case label="alone"><div class="g-line"><StateSign state="truth" /><StateSign state="draft" /><StateSign state="bin" /></div></Case>
    <Case label="described files have changed"><ChangedSign /></Case>
  </Piece>
);

const Names = () => (
  <Piece id="name" title="Name">
    <Case label="rest"><Name name="start-button/paper" /></Case>
    <Case label="under the pointer"><Name name="start-button/paper" show="hover" /></Case>
    <Case label="pressed"><Name name="start-button/paper" show="pressed" /></Case>
    <Case label="keyboard focus"><Name name="start-button/paper" show="focus" /></Case>
    <Case label="copied"><Name name="start-button/paper" show="copied" /></Case>
    <Case label="a page's name"><Name name="how-tidepool-is-built" /></Case>
    <Case label="as words only"><PlainName name="start-button/paper" /></Case>
  </Piece>
);

function Keys() {
  const ranks: [KeyRank, string][] = [['primary', 'Save sketch'], ['ordinary', 'Run page'], ['quiet', 'Close page']];
  return (
    <Piece id="key" title="Key">
      <div class="g-keys">
        <span />{['rest', 'under the pointer', 'pressed', 'keyboard focus', 'disabled'].map((s) => <span key={s}>{s}</span>)}
        {ranks.map(([rank, words]) => (
          <>
            <span>{rank}</span>
            <Key rank={rank} cap={rank === 'primary' ? '↩' : undefined}>{words}</Key>
            <Key rank={rank} show="hover">{words}</Key>
            <Key rank={rank} show="pressed">{words}</Key>
            <Key rank={rank} show="focus">{words}</Key>
            <Key rank={rank} disabled>{words}</Key>
          </>
        ))}
      </div>
    </Piece>
  );
}

function Rows() {
  return (
    <Piece id="rows" title="Row list">
      <Case label="Alternating row tone" width={360} fill>
        <RowList label="Pages by maker">
          <Row mark={<Mark maker="claude" />} label="Claude Code" value="12 pages" />
          <Row mark={<Mark maker="codex" />} label="Codex" value="7 pages" />
          <Row mark={<Mark maker="agy" />} label="Antigravity" value="4 pages" />
          <Row mark={<Mark maker="pi" />} label="Pi" value="1 page" />
        </RowList>
      </Case>
      <Case label="Aligned labels and raster between groups" width={360} fill>
        <RowList label="Open sessions" variant="raster"><Row mark={<Mark maker="codex" />} label="Poolside" value="idle" /><Row mark={<Mark maker="codex" />} label="Lap history" value="working" /></RowList>
        <div class="kit-raster" />
        <RowList label="New sessions" variant="raster"><Row mark={<Mark maker="pi" />} label="Pi" value="New session" /></RowList>
      </Case>
      <Case label="under the pointer, pressed, keyboard focus" width={320} fill>
        <RowList label="Row states">
          <Row mark={<Mark maker="codex" />} label="Give to Codex" note="Poolside screen" value="working" onPress={() => {}} show="hover" />
          <Row mark={<Mark maker="claude" />} label="Give to Claude Code" note="Storage" value="idle" onPress={() => {}} show="pressed" />
          <Row mark={<Mark maker="agy" />} label="Give to Antigravity" value="idle" onPress={() => {}} show="focus" />
        </RowList>
      </Case>
    </Piece>
  );
}

function SketchNameCase({ label, initial }: { label: string; initial: string }) {
  const [name, rename] = useState(initial);
  return <Case label={label} width={280} fill><DitherField hint="Sketch name" value={name} onInput={rename} /></Case>;
}

function Fields() {
  const [note, setNote] = useState('Keep the lap counter the loudest thing on the screen.\nThe start key may be quieter than it is now.');
  return (
    <Piece id="field" title="Field">
      <SketchNameCase label="dither ground, empty" initial="" />
      <SketchNameCase label="dither ground, typed" initial="Lap rhythm" />
      <SketchNameCase label="dither ground, full" initial="Pause and resume the timer between swimming intervals" />
      <Case label="one line, empty" width={280} fill><Field hint="Name" /></Case>
      <Case label="one line, typed" width={280} fill><Field hint="Name" value="lap-counter-sketch" /></Case>
      <Case label="one line, with the keyboard" width={280} fill><Field hint="Name" value="lap-counter" show="focus" /></Case>
      <Case label="several lines, empty" width={280} fill><Field hint="Note" lines /></Case>
      <Case label="several lines, typed" width={280} fill><Field hint="Note" lines value={note} onInput={setNote} /></Case>
      <Case label="disabled" width={280} fill><Field hint="Name" disabled /></Case>
    </Piece>
  );
}

const PLATE = { w: 120, h: 72 };
function Pair({ label, width, height, from, to, kind, route }: { label: string; width: number; height: number; from: [number, number]; to: [number, number]; kind: 'builds-on' | 'draft'; route?: {x:number; y:number}[] }) {
  const a = { x: from[0], y: from[1], ...PLATE }, b = { x: to[0], y: to[1], ...PLATE };
  return (
    <Case label={label}>
      <div class="g-box" style={{ width: width + 'px', height: height + 'px' }}>
        <Threads width={width} height={height}><Thread from={a} to={b} kind={kind} route={route} /></Threads>
        {[a, b].map((p, i) => <div key={i} class="g-plate" style={{ left: p.x + 'px', top: p.y + 'px', width: p.w + 'px', height: p.h + 'px' }} />)}
      </div>
    </Case>
  );
}
const ThreadsPiece = () => (
  <Piece id="thread" title="Thread" ground>
    <Pair label="builds on, side by side" width={400} height={72} from={[280, 0]} to={[0, 0]} kind="builds-on" />
    <Pair label="builds on, across" width={400} height={200} from={[280, 128]} to={[0, 0]} kind="builds-on" />
    <Pair label="builds on, above" width={240} height={240} from={[120, 168]} to={[0, 0]} kind="builds-on" />
    <Pair label="a draft's link, side by side" width={400} height={72} from={[280, 0]} to={[0, 0]} kind="draft" />
    <Pair label="a draft's link, across" width={400} height={200} from={[280, 128]} to={[0, 0]} kind="draft" />
    <Pair label="a draft's link, above" width={240} height={240} from={[120, 168]} to={[0, 0]} kind="draft" />
    {(['builds-on','draft'] as const).map(kind =>
      <Pair key={kind} label={kind === 'draft' ? 'routed draft' : 'routed strand'} width={400} height={200}
        from={[280,128]} to={[0,0]} kind={kind}
        route={[{x:280,y:164},{x:200,y:164},{x:200,y:36},{x:120,y:36}]} />)}
  </Piece>
);

function Fills() {
  const [gone, setGone] = useState(false);
  return (
    <Piece id="dither" title="Dither fill" ground>
      <Case label="truth: solid"><Dither fill="solid" class="g-swatch" /></Case>
      {FRONTS.map((_, i) => (
        <Case key={i} label={i + 1 === GONE ? `idea bin: step ${i + 1}, where it rests` : `idea bin: step ${i + 1}`}>
          <Dither fill="leaving" step={i + 1} class="g-swatch" />
        </Case>
      ))}
      <Case label="the dissolve, played once">
        <Dither fill={gone ? 'leaving' : 'solid'} class="g-swatch" />
        <span data-play="dither"><Key rank="ordinary" onClick={() => setGone(!gone)}>{gone ? 'Make this surface solid' : 'Dissolve this surface'}</Key></span>
      </Case>
    </Piece>
  );
}

const Frames = () => (
  <Piece id="frame" title="Page frame">
    <Case label="opened as a pane"><div class="g-pane" style={{ width: '760px', height: '520px' }}><PageFrame {...PAGES.poolside}><Screen /></PageFrame></div></Case>
    <Case label="the thumbnail derived from the page area"><div class="g-pane" style={{ width: '264px' }}><Thumb><Screen /></Thumb></div></Case>
    <Case label="a draft, in a narrow pane"><div class="g-pane" style={{ width: '380px', height: '520px' }}><PageFrame {...PAGES.storage}><Ways /></PageFrame></div></Case>
  </Piece>
);

/** A board's header line as the gallery shows it: the project's counts, and the idea bin's count beside them. */
const BoardLine = ({ count }: { count: number }) => (
  <div class="g-board-line"><span>5 pages</span><span>1 draft</span><BinCount count={count} /></div>
);

function Rails() {
  const [tool, setTool] = useState<Tool>('select');
  return (
    <Piece id="rail" title="Tool rail and idea bin count" ground>
      <Case label="rest"><ToolRail tool={tool} onTool={setTool} /></Case>
      <Case label="a tool's hint" width={132}><ToolRail tool="select" onTool={() => {}} hint="draw" /></Case>
      <Case label="draw selected, write pointed at" width={132}><ToolRail tool="draw" onTool={() => {}} hint="write" /></Case>
      <Case label="count, in a header line" width={320} fill><BoardLine count={22} /></Case>
      <Case label="count"><BinCount count={22} /></Case>
      <Case label="under the pointer"><BinCount count={22} show="hover" /></Case>
      <Case label="pressed"><BinCount count={22} show="pressed" /></Case>
      <Case label="keyboard focus"><BinCount count={22} show="focus" /></Case>
      <Case label="one"><BinCount count={1} /></Case>
      <Case label="many"><BinCount count={1280} /></Case>
      <Case label="floating"><BinCount count={22} form="floating" /></Case>
      <Case label="floating, under the pointer"><BinCount count={22} form="floating" show="hover" /></Case>
      <Case label="floating, pressed"><BinCount count={22} form="floating" show="pressed" /></Case>
    </Piece>
  );
}

// The composed board: its header line with the counts, and the board. Positions are the plane's; a narrow window
// shows the same plane from further right.
const AT: Record<PageId, [number, number]> = { how: [228, 300], poolside: [588, 96], states: [588, 468], start: [948, 152], storage: [948, 524] };
const TILE = { w: 264, h: 237 };
const box = (id: PageId) => ({ x: AT[id][0], y: AT[id][1], ...TILE });
function Board({ pan }: { pan: number }) {
  const [picked, setPicked] = useState<PageId | null>(null), [tool, setTool] = useState<Tool>('select');
  return (
    <div class="g-window">
    <BoardLine count={22} />
    <div class="g-board kit-ground" style={{ backgroundPosition: -pan + 'px 0' }}>
      <div class="g-plane" style={{ transform: `translateX(${-pan}px)` }}>
        <Threads width={1440} height={900}>
          <Thread from={box('poolside')} to={box('how')} />
          <Thread from={box('states')} to={box('how')} />
          <Thread from={box('start')} to={box('poolside')} />
          <Thread from={box('storage')} to={box('states')} kind="draft" />
        </Threads>
        {(Object.keys(PAGES) as PageId[]).map((id) => (
          <div key={id} style={{ position: 'absolute', left: AT[id][0] + 'px', top: AT[id][1] + 'px' }}>
            <Tile {...tile(id)} selected={picked === id} onPress={() => setPicked(picked === id ? null : id)} />
          </div>
        ))}
      </div>
      <div class="kit-corner" data-at="rail"><ToolRail tool={tool} onTool={setTool} /></div>
    </div>
    </div>
  );
}
const panFor = (width: number) => (width < 1000 ? 524 : Math.max(0, Math.round((1440 - width) / 2)));

function DrawingPieces() {
  const [pad, setPad] = useState(blankPad);
  const [selected, select] = useState(true);
  return <>
    <Piece id="drawing" title="Drawing surface"><Case label="Sketch" width={560} fill>
      <DrawingSurface project="gallery" pad={pad} update={patch => setPad(previous => ({...previous, ...patch}))} />
    </Case></Piece>
    <Piece id="outline" title="Pointed piece"><Case label="Selected piece"><div class="g-box" style={{width: '180px', height: '96px'}}>
      <PieceOutline rect={{left:12,top:12,width:156,height:72}} address="start-button/paper" selected={selected} onPoint={() => select(!selected)} />
    </div></Case></Piece>
  </>;
}

function Gallery() {
  if (only === 'board') return <div class="g-root" data-only><Board pan={panFor(innerWidth)} /></div>;
  return (
    <div class="g-root" data-only={only ?? undefined}>
      <div class="g-sheet">
        <Piece id="server" title="Dev server preview" column><Case label="Beside a terminal" width={720} fill>
          <PreviewSplit pane={<PreviewPane address="http://localhost:5173/" close={()=>{}} reload={()=>{}} browse={()=>{}}><Screen/></PreviewPane>}>
            <RowList label="Dev servers"><Row label="http://localhost:5173/" value={<Key>Open preview</Key>}/></RowList>
          </PreviewSplit>
        </Case></Piece>
        <DrawingPieces /><Tiles /><Headers /><Signs /><Names /><Keys /><Rows /><Fields /><ThreadsPiece /><Fills /><Frames /><Rails />
        <Piece id="code-output" title="Code and output" column>
          {[
            ['Text', 'print(min(splits))', '<pre>46.9</pre>'],
            ['Table', 'splits.head(1)', '<table><tr><th>Lap</th><th>Seconds</th></tr><tr><td>1</td><td>48.2</td></tr></table>'],
            ['Picture', 'plot(splits)', '<svg viewBox="0 0 160 40" width="160" height="40"><title>Lap times</title><path d="M4 5 L74 22 L154 34" fill="none" stroke="currentColor"/></svg>'],
            ['Error', 'splits[12]', '<pre>IndexError: lap index out of range</pre>']
          ].map(([label, code, out]) => <Case key={label} label={label!} width={560} fill><CodeOutput title={label!} source={code!} outputMarkup={out} /></Case>)}
        </Piece>
        <Piece id="boards" title="Composed board">
          <Case label="a wide window"><div class="g-pane" style={{ width: '1376px', height: '860px' }}><Board pan={32} /></div></Case>
          <Case label="a narrow window"><div class="g-pane" style={{ width: '720px', height: '860px' }}><Board pan={524} /></div></Case>
        </Piece>
      </div>
    </div>
  );
}

render(<Gallery />, document.body);
