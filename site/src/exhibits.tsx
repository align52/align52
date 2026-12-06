// Build-time Tidepool photographs. Only the resulting stills go to the public site.
import { render } from 'preact';
import '../../ui/src/tokens.css';
import '../../ui/src/parts.css';
import '../../ui/src/draw/draw.css';
import '../../ui/src/craft/craft.css';
import '../../ui/src/workspace/window.css';
import '../../ui/src/workspace/form.css';
import '../../ui/src/kit/gallery/gallery.css';
import '../../ui/src/pages/board/board.css';
import '../../ui/src/pages/person/person.css';
import '../../ui/src/workspace/drawing-bar.css';
import { BinCount, Key, NotePaper, PageFrame, PreviewPane, Thread, Threads, Thumb, Tile, ToolRail } from '../../ui/src/kit';
import { Built, States } from '../../ui/src/kit/gallery/samples';
import { PersonGive } from '../../ui/src/pages/person/give-list';
import { SketchDialog } from '../../ui/src/pages/person/sketch-dialog';
import { I } from '../../ui/src/ui';
import './exhibits.css';

// The page authored by the example agent, used unchanged in its tile, still and server preview.
function Poolside() {
  return <svg class="poolside" viewBox="0 0 640 400" role="img" aria-label="Tidepool lap timer">
    <rect width="640" height="400" fill="#092b33"/>
    <g fill="#a8d7ce" font-family="system-ui" font-size="16" letter-spacing="2"><text x="34" y="46">TIDEPOOL</text><text x="606" y="46" text-anchor="end">LANE 04</text></g>
    <g fill="none" stroke="#317079" stroke-width="1.5">{Array.from({length:8},(_,i)=><path key={i} d={`M0 ${76+i*12} Q150 ${106+i*12} 310 ${75+i*12} T640 ${76+i*12}`}/>)}</g>
    <text x="32" y="255" fill="#f2f6ec" font-family="system-ui" style={{font:"600 80px system-ui",letterSpacing:"-5px"}}>00:46.9</text>
    <text x="37" y="287" fill="#bcdad3" font-family="system-ui" font-size="21">Last split</text>
    <path d="M34 324H606" stroke="#448088"/>
    <g font-family="system-ui" font-size="18" fill="#e2f2eb"><text x="34" y="365">Freestyle</text><text x="606" y="365" text-anchor="end">8 × 50 m</text></g>
  </svg>;
}
const pages = [
  { name:'set-storage', title:'How Tidepool stores sets', maker:'claude', by:'Claude Code', state:'truth', date:'3 Dec', Body:Built },
  { name:'poolside', title:'Poolside screen', maker:'codex', by:'Codex', state:'draft', date:'5 Dec', Body:Poolside },
  { name:'set-states', title:'States of a set', maker:'agy', by:'Antigravity', state:'truth', date:'4 Dec', Body:States },
] as const;
const idle = () => {};
function Tabs({names}: {names:string[]}) {
  return <div class="tabs">{names.map((name,i)=><div key={name} class={'tabw'+(i===0?' on':'')} data-surface="page"><div class="tab"><span class="lbl">{name}</span></div></div>)}<div class="tab-add ib"><I n="plus"/></div></div>;
}
const phase = new URLSearchParams(location.search).get('phase');
function Board() {
  const built = phase === 'built';
  const narrow = innerWidth < 600;
  const locations = narrow ? [[innerWidth-286,30],[22,306],[innerWidth-286,582]] : [[82,118],[420,44],[756,146]];
  const boxes = locations.map(([x,y])=>({x,y,w:264,h:237}));
  return <div class="pb-workspace">
    <Tabs names={['Tidepool','Claude Code','Codex']}/>
    <header class="pb-line"><span><b>3</b> pages</span><span><b>{built ? 0 : 1}</b> draft</span><BinCount count={0} form="line"/>
      <div class="kit-view-switch"><Key icon={<I n="board"/>}>Board</Key><Key rank="quiet" icon={<I n="chart"/>}>Statistics</Key></div></header>
    <div class="g-board kit-ground"><Threads width={innerWidth} height={innerHeight}>{[1,2].map(i=><Thread key={i} from={boxes[i]} to={boxes[0]} kind={i===1 && !built?'draft':'builds-on'}/>)}</Threads>
      {pages.map(({Body,...page},i)=><div class="pb-tile" key={page.name} style={{left:boxes[i].x+'px',top:boxes[i].y+'px'}}><Tile {...page} state={built ? 'truth' : page.state} selected={i===1}><Body/></Tile></div>)}
      <div class="kit-corner" data-at="rail"><ToolRail tool="select" onTool={idle}/></div>
    </div></div>;
}
function OpenPage() {
  return <PageFrame {...pages[1]} state={phase === 'draft' ? 'draft' : 'truth'} changed={phase === 'changed'} fileCount={1} actions={<><Key icon={<I n="play"/>}>Run page</Key><Key rank="quiet" cap="esc">Close page</Key></>}><Poolside/></PageFrame>;
}
function Server() {
  return <PreviewPane address="http://localhost:5173/" close={idle} reload={idle} browse={idle}><div class="page-live-surface"><Poolside/></div></PreviewPane>;
}
const note = 'Last split\nKeep the last split visible between sets.';
function Note() { return <Tile title="Last split" name="last-split" state="draft" date="5 Dec" maker="you" by="You" face={<NotePaper value={note}/>}/>; }
function Send() {
  return <PersonGive project="tidepool" name="poolside" title="Poolside screen" face={<Thumb><Poolside/></Thumb>} sessions={[{id:'pool',maker:'codex',by:'Codex',works:'Poolside screen',state:'idle'}]} agents={['codex']} bridge={{pasteIntoSession:async()=>'pasted',startSessionWithPaste:async()=>'queued',writeClipboard:async()=>{}}}/>;
}
const sketch = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${innerWidth < 480 ? '-34 0 400 240' : '0 0 400 240'}" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <path stroke="#b4d7e8" stroke-width="2.5" d="M101 42 Q173 39 262 43 L260 198 Q174 202 103 196 Z M116 66 L246 66 M120 150 L238 150"/>
  <text x="121" y="114" fill="#e0edee" font-size="28">00:46.9</text><text x="120" y="136" fill="#b4d7e8" font-size="14">Last split</text>
  <path stroke="#71ccb4" stroke-width="2.5" d="M335 106 Q307 95 264 117 M274 108 L263 117 L278 119"/><text x="297" y="134" fill="#99deca" font-size="15">keep</text>
</svg>`;
function Drawing() { return <SketchDialog project="tidepool" paper={{id:1,tool:'draw',place:{x:0,y:0},source:sketch}} caller={{upload:async()=>null,edit:async()=>''}} close={idle}/>; }
const scenes = {board:Board, page:OpenPage, preview:Server, note:Note, send:Send, sketch:Drawing};
const scene = new URLSearchParams(location.search).get('scene') as keyof typeof scenes;
const Scene = scenes[scene];
render(<Scene/>, document.body);
