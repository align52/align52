// Exercise flow control and integrity on a disposable board. Save counts only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { base, frame, save, start, uuid } from './peer.mjs';
import { args, list, visible } from './board.mjs';

const folder = base + '/boardTransfer';
if (!fs.existsSync(folder)) fs.cpSync(base + '/board', folder, { recursive: true });
const c = await start(fs.mkdtempSync(base+'/board-'), undefined, true, 'page',
  process.argv.includes('--debug') ? process.env.ALIGN52_FIXTURE_CORE : undefined);
try {
  const { peer } = c;
  const id = uuid(1);
  await peer.call('project.add', { id, folder });
  const path = (f) => folder + '/.align52/project/pages/files/' + f.digest;
  const size = (p) => fs.statSync(path(p.files[0])).size;
  const pages = visible(await list(peer)).filter((p) => p.form === 'html' && !p.selected);
  const [big, other] = pages.sort((a, b) => size(b) - size(a));
  assert(size(big) > 5_000_000);
  const cap = 65536 - 9;
  const request = (p, credit) => ({...args(p), offset:0,
    transfer:{credit, companions:p.files.slice(1).map(f=>f.name)}});
  const first = await peer.call('pages.content', {...args(big), offset:0});
  assert.equal(first.next,49152);
  const source = Buffer.concat(big.files.map(f=>fs.readFileSync(path(f))));
  assert(source.subarray(0, first.next).equals(Buffer.from(first.bytes)));
  const bad = request(big, cap);
  for (const changes of [{version:uuid(999)}, {file:'../outside'}, {offset:1},
    {transfer:{credit:cap, companions:['../outside']}}, {transfer:{credit:0,companions:[]}}])
    await assert.rejects(peer.call('pages.content', {...bad, ...changes}));

  peer.manualTransfer = true;
  const chunks = new Map(), closes = new Map(), order = [];
  let wake;
  const until = async predicate => {
    while (!predicate()) await new Promise(resolve=>{wake=resolve;});
  };
  peer.data = (s, data) => {
    assert(data.length <= cap && data.length);
    if (!chunks.has(s)) chunks.set(s,[]);
    chunks.get(s).push(data);
    order.push(s);
    wake?.();
  };
  peer.event = e => {
    if (e.t === 'close') closes.set(e.s,e.why);
    wake?.();
  };
  const read = async (p, credit=cap) => {
    const reply = await peer.call('pages.content', request(p,credit));
    assert.deepEqual(reply.transfer.lengths,p.files.map(f=>fs.statSync(path(f)).size));
    assert(reply.next == null && !reply.bytes.length);
    if (p === big) for (const k of ['name','title','pieces','state','form','file','version'])
      assert(JSON.stringify(reply[k])===JSON.stringify(first[k]), k);
    const s = reply.transfer.s;
    await until(()=>chunks.has(s));
    return s;
  };
  const grant = (s, n=4*cap) => ({t:'credit',s,n});
  const finish = async s => {
    let count=0;
    while (!closes.has(s)) {
      if (chunks.get(s).length >= count+2 || !count) {
        peer.send(grant(s, count ? 2*cap : 4*cap));
        count=chunks.get(s).length;
      }
      await until(()=>closes.has(s) || chunks.get(s).length >= count+2);
    }
    return closes.get(s);
  };
  const paused = await read(big);
  const sibling = await read(other);
  const term = await peer.call('terminal.open',{id:uuid(18),cols:80,rows:24,credit:4096,
    start:{project:id,argv:['/usr/bin/perl','-e','alarm 20; $|=1; print "ready"; <STDIN>']}});
  await until(()=>closes.has(term.s) || Buffer.concat(chunks.get(term.s) ?? []).includes('ready'));
  const output=Buffer.concat(chunks.get(term.s));
  assert(output.includes('ready'), 'terminal '+output.length+' bytes, close '+closes.get(term.s));
  await peer.call('terminal.stop',{id:uuid(18)});
  assert.equal(chunks.get(paused).length,1);
  assert.equal(chunks.get(paused)[0].length,cap);
  const t = c.sample();
  peer.send({t:'close',s:paused});
  peer.send(grant(paused));
  await peer.call('core.status');
  const stopped = c.elapsed(t);
  assert.equal(stopped.io.media?.read ?? 0,0);
  assert.equal(chunks.get(paused).length,1);

  const full = await read(big);
  const fixture = await peer.call('fixture.stream',{send:100, credit:0, chunk:100});
  const from = order.length;
  peer.socket.write(Buffer.concat([grant(full),grant(sibling),grant(fixture.s,100)].map(frame)));
  await until(()=>order.includes(fixture.s) && chunks.get(full).length>=5);
  const beforeTerminal = order.slice(from,order.indexOf(fixture.s)).filter(s=>s===full).length;
  assert(beforeTerminal<=1);
  await until(()=>chunks.get(sibling).length>1);
  const beforeStill = order.slice(from,order.indexOf(sibling,from)).filter(s=>s===full).length;
  assert(beforeStill<=1);
  if (!closes.has(sibling)) await finish(sibling);
  assert(Buffer.concat(chunks.get(sibling)).equals(Buffer.concat(other.files.map(f=>fs.readFileSync(path(f))))));
  assert.equal(await finish(full),'done');
  assert(Buffer.concat(chunks.get(full)).equals(source));

  // Replace one byte beyond the current grant, leaving file length unchanged.
  const torn = await read(big);
  const pos = size(big)-1;
  const fd=fs.openSync(path(big.files[0]),'r+');
  try {
    fs.writeSync(fd,Buffer.from([source[pos]^255]),0,1,pos);
    assert.equal(await finish(torn),'gone');
  } finally {
    fs.writeSync(fd,source,pos,1,pos);
    fs.closeSync(fd);
  }
  // A fresh device connection to the owner sees only the live binding.
  const owner=uuid(30);
  const bind={
    member_target:owner, project_id:id, owner_project_id:id,
    project:uuid(31), epoch:1, owner, members:[
      {target:owner,project_id:id,checkout:fs.realpathSync(folder)},
      {target:uuid(32),project_id:uuid(33),checkout:'/fixture'},
    ],
  };
  const host=await c.connect('host');
  await host.call('remote.project_bind',bind);
  const linked=await c.connect();
  const linkedData=[];
  linked.data=(_,b)=>linkedData.push(b);
  await assert.rejects(linked.call('pages.content',{...bad,owner:{...bind,epoch:2}}));
  const delivered=await linked.call('pages.content',{...request(big,4*cap),owner:bind});
  assert.equal(delivered.transfer.s,1);
  assert(Buffer.concat(linkedData).equals(source));
  save('transfer',{primary:size(big), bytes:source.length, frames:chunks.get(full).length,
    largest:Math.max(...chunks.get(full).map(b=>b.length))+9, cancelledAt:cap, afterCancel:stopped.io.media?.read??0,
    beforeTerminal, beforeStill, linked:delivered.received, changed:closes.get(torn), rejected:6});
  console.log('Ordered, credit limited, cancelled, interleaved, verified.');
} finally {
  await c.stop();
}
