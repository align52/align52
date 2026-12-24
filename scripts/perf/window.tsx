// Built with the window's Vite configuration in a disposable copy under output/perf.
import './src/tokens.css';
import './src/parts.css';
import './src/draw/draw.css';
import './src/craft/craft.css';
import './src/workspace/board.css';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { render, options } from 'preact';
mockWindows('workspace');
let channel, acks=0, paused=false, firstBody=false, closed=0, tag=0, copied=0, sliced=0;
const pending = new Set(), reading = new Set();
const decode = new TextDecoder();
mockIPC((cmd, data) => {
  if (cmd === 'bridge_open') {
    channel = data.frames;
    if (window.tagged) {
      const route={target:'00000000-0000-0000-0000-000000000000',generation:1,connection:1};
      tag=JSON.stringify(route).length;
      channel.onmessage(route);
    }
  }
  if (cmd === 'bridge_received') acks++;
  if (cmd === 'bridge_send') {
    for (let at=0; at<data.length;) {
      const end = at + 4 + new DataView(data.buffer).getUint32(at,true);
      const msg = JSON.parse(decode.decode(data.subarray(at+5,end)));
      if (msg.name === 'pages.content') {
        pending.add(msg.id);
        peak = Math.max(peak, ++active);
        callsMade++;
      }
      if (msg.t === 'close' && reading.delete(msg.s)) { active--; closed++; }
      void window.rpc(msg);
      at=end;
    }
  }
  return null;
});
const { client, records } = await import('./src/page.ts');
const { PageBoard } = await import('./src/pages/board/index.ts');
const { BoardStills, subscribeBoard, readPage, readFile } = await import('./src/pages/board/wire.ts');
const { Thumbnail } = await import('./src/pages/board/thumbnail.tsx');
const { pageAddress } = await import('./src/pages/board/model.ts');
const { PageTabView } = await import('./src/pages/pane.tsx');
const project = '01930000-0000-7000-8000-000000000001';
records.projects.set(project, { id: project, name: 'Bench', open: true, kind: 'folder' });
const calls = [
  'pages.content',
  'pages.list',
  'pages.answer_read',
  'pages.answer',
  'pages.answer_sketch',
  'pages.edit',
  'pages.upload',
];
client.bridge.onframe(JSON.stringify({ t: 'welcome', v: 1, calls }));
const counter = {};
let active = 0,
  peak = 0,
  callsMade = 0,
  transferred = 0;
const hook = options.__r;
options.__r = (v) => {
  const k = v.type?.name;
  if (
    [
      'PageBoard',
      'ProjectPages',
      'PageCanvas',
      'Tile',
      'Thumbnail',
      'PageTabView',
      'PointableStill',
    ].includes(k)
  )
    counter[k] = (counter[k] || 0) + 1;
  hook?.(v);
};
window.packet = encoded => {
  const b = Uint8Array.from(atob(encoded), c=>c.charCodeAt(0));
  if (!b[4]) {
    const msg = JSON.parse(decode.decode(b.subarray(5)));
    if (msg.t === 'reply' && pending.delete(msg.id)) {
      if (msg.ok?.transfer) reading.add(msg.ok.transfer.s);
      else active--;
    }
    if (msg.t === 'close' && reading.delete(msg.s)) active--;
  }
  if (paused && b[4]) {
    if (!reading.has(new DataView(b.buffer).getUint32(5,true)) || firstBody) return;
    firstBody=true;
  }
  transferred += b.length;
  if (!window.inspectPackets || !b[4]) return channel.onmessage(b.buffer);
  const {set, slice}=Uint8Array.prototype;
  Uint8Array.prototype.set=function(src,...rest) {
    if (src.buffer===b.buffer && src.byteOffset>=9) copied+=src.byteLength;
    return set.call(this,src,...rest);
  };
  Uint8Array.prototype.slice=function(...args) {
    if (this.buffer===b.buffer) sliced++;
    return slice.apply(this,args);
  };
  try { channel.onmessage(b.buffer); }
  finally { Object.assign(Uint8Array.prototype,{set,slice}); }
};
const tick = () => new Promise(requestAnimationFrame);
const stills = new BoardStills(project);
const page = await window.pick();
const thumb = (key) => (
  <div key={key} class="kit-thumb" style={{ width: 252 }}>
    <Thumbnail page={page} stills={stills} />
  </div>
);
// Separate from timed rows. Hold back the rest of the body after one
// real frame so leaving the viewport and closing a tab are deterministic.
window.checkDelivery = async pages => {
  const values=await Promise.all(pages.map(p=>stills.get(p)));
  if (!values.every(x=>x.markup)) throw Error('missing still');
  const summary={callsMade, transferred, acks, tag, copied, sliced};
  const root=document.querySelector('main');
  const big=pages.find(p=>p.files[0].digest===window.large);
  const wait=async test=>{
    for (let i=0;i<500;i++) {
      if (test()) return;
      await tick();
    }
    throw Error('missing transfer event '+JSON.stringify({active,closed,firstBody,callsMade,pending:pending.size,reading:[...reading]}));
  };
  let stop;
  const canvas = await new Promise((resolve,reject) => {
    stop = subscribeBoard(project,{onSnapshot:resolve,onError:reject});
  });
  const cases = {};
  let requests = callsMade, cancels = closed;
  const count = (name, calls, stops) => {
    const seen = [callsMade-requests,closed-cancels];
    if (seen[0] !== calls || seen[1] !== stops) throw Error(name+' '+seen);
    cases[name] = seen;
    requests=callsMade; cancels=closed;
  };
  const previews=new BoardStills(project);
  paused=true;
  render(<div class="pb-port" style={{width:'400px',height:'400px',overflow:'hidden'}}>
    <div data-board-key={pageAddress(big)} style={{width:'250px',height:'180px'}}>
      <Thumbnail page={big} stills={previews}/>
    </div>
  </div>, root);
  await wait(()=>firstBody);
  await tick(); await tick();
  root.querySelector('[data-board-key]').style.transform='translateY(2000px)';
  await wait(()=>closed===1);
  count("tile leaves",1,1);
  firstBody=false;
  render(<PageTabView project={project} projectName="Bench" page={big} address={pageAddress(big)}/>,root);
  await wait(()=>firstBody);
  render(null,root);
  await wait(()=>closed===2);
  count("page alone closes",1,1);
  const address=pageAddress(big);
  const display = signal=>readPage(project,address,big,undefined,signal);
  const aborted = promise=>promise.then(()=>{throw Error('fulfilled after abort');},e=>{
    if (e.name!=='AbortError') throw e;
  });
  const early=new AbortController();
  early.abort();
  await aborted(display(early.signal));
  await aborted(previews.get(big,early.signal));
  count("already aborted",0,0);

  // The actual opened-page cleanup must leave a pending tile alive.
  firstBody=false;
  render(<PageTabView project={project} projectName="Bench" page={big} address={address}/>,root);
  await wait(()=>firstBody);
  const a=new AbortController(), b=new AbortController();
  const tile=aborted(previews.get(big,a.signal));
  const other=aborted(previews.get(big,b.signal));
  await tick();
  render(null,root);
  await tick();
  count("page closes with tiles",1,0);
  a.abort(); await tile;
  count("first tile leaves",0,0);
  b.abort();
  // Rejoin before the old microtasks can run, including the tile cache.
  firstBody=false;
  const next = new AbortController();
  const replacement=aborted(previews.get(big,next.signal));
  await other;
  await wait(()=>firstBody && closed===3);
  count("last leaves and immediate retry",1,1);
  const opened=new AbortController();
  const pageWait=aborted(display(opened.signal));
  next.abort(); await replacement;
  count("tile leaves with page",0,0);
  opened.abort(); await pageWait; await tick();
  count("last page closes",0,1);

  // A direct primary waiter survives display cancellation too.
  firstBody=false;
  const direct=new AbortController(), d=new AbortController();
  const primary=aborted(readFile(project,address,big,direct.signal));
  const cancelled=aborted(display(d.signal));
  await wait(()=>firstBody);
  d.abort(); await cancelled;
  count("primary stays",1,0);
  direct.abort(); await primary; await tick();
  count("primary leaves",0,1);

  // Cancel before the core has assigned a stream, then let its reply
  // arrive. Only that specific stream may receive a close.
  paused=false;
  const late=new AbortController();
  const old=aborted(display(late.signal));
  late.abort();
  const retry=display();
  await old;
  const completed=await retry;
  await wait(()=>closed===6);
  count("abort before header and retry",2,1);
  if (!completed.markup || await display()!==completed) throw Error('lost fresh display');
  late.abort();
  count("successful hit",0,0);

  // Force a real refusal twice on the same address and version.
  const stale={...page,version:'01930000-0000-7000-8000-000000999999'};
  for(let i=1;i<=2;i++) {
    await previews.get(stale).then(()=>{throw Error('accepted stale page');},e=>{
      if (e.code!=='conflict') throw e;
    });
    count("failed version "+i,1,0);
  }
  const last=new AbortController(), keep=new AbortController();
  const unwanted=aborted(previews.get(page,last.signal));
  const needed=readPage(project,pageAddress(page),page,undefined,keep.signal);
  await Promise.resolve();
  last.abort();
  await unwanted;
  if (!(await needed).markup) throw Error('missing surviving page');
  keep.abort(); await tick();
  count("survivor completes and late abort",1,0);
  // Upgrading the preview's parked watch must leave completed sources
  // attached to the same owner while exposing the actual bin accounting.
  let closeBin;
  const full = await new Promise((resolve,reject) => {
    closeBin = subscribeBoard(project,{onSnapshot:resolve,onError:reject},true);
  });
  if (!canvas.canvasOnly || canvas.bin_disk || full.canvasOnly || !full.bin_disk ||
      full.version !== canvas.version || full.pages.length !== canvas.pages.length)
    throw Error('missing bin accounting or inconsistent board');
  if (!(await readPage(project,pageAddress(page),page)).markup) throw Error('lost page');
  count("bin opens with cached page",0,0);
  closeBin();
  stop();
  return {...summary,closed,cases};
};
window.run = async (mode) => {
  const root = document.querySelector('main');
  const before = { ...counter },
    transfers = callsMade,
    received = transferred;
  peak = 0;
  performance.mark('beginMeasure');
  const t = performance.now();
  if (mode === 'hits') {
    const v = stills.get(page);
    for (let i = 0; i < 10000; i++) if (stills.get(page) !== v) throw Error('cache miss');
    return { wall: performance.now() - t, calls: callsMade - transfers };
  }
  const board = mode === 'canvas' || mode === 'edit';
  if (mode === 'edit') await window.publish();
  else if (mode === 'canvas') render(<PageBoard project={project} projectName="Bench" />, root);
  else if (mode === 'open')
    render(
      <PageTabView project={project} projectName="Bench" page={page} address={pageAddress(page)} />,
      root,
    );
  else render(thumb(mode), root);
  let stable = 0,
    last = 0;
  const frames = () => [...root.querySelectorAll('iframe')];
  for (let n = 0; n < 8000; n++) {
    await tick();
    const f = frames();
    if (
      !active &&
      f.length > 0 &&
      f.every((el) => el.contentDocument?.querySelector('[data-page-ground]')) &&
      (!board || f.length === last) &&
      (mode !== 'edit' || callsMade > transfers)
    ) {
      if (++stable === (board ? 12 : 2)) break;
    } else stable = 0;
    last = f.length;
    if (performance.now() - t > 60000) break;
  }
  const done = performance.now();
  performance.mark('endMeasure');
  const f = frames(),
    docs = [document, ...f.map((el) => el.contentDocument).filter(Boolean)];
  const images = docs.flatMap((d) => [...d.images]);
  return {
    wall: done - t,
    stable,
    peak,
    calls: callsMade - transfers,
    replyChars: transferred - received,
    surfaces: root.querySelectorAll('.pb-thumbnail').length,
    frames: f.length,
    elements: docs.reduce((s, d) => s + d.querySelectorAll('*').length, 0),
    nodes: docs.reduce((s, d) => {
      let k = 0,
        w = d.createTreeWalker(d, NodeFilter.SHOW_ALL);
      while (w.nextNode()) k++;
      return s + k;
    }, 0),
    images: images.length,
    loaded: images.filter((im) => im.complete && im.naturalWidth).length,
    renders: Object.fromEntries(Object.keys(counter).map((k) => [k, counter[k] - (before[k] || 0)])),
  };
};
