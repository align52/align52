// The shared client against recorded frames, with a bridge that keeps what the page sends.
// Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Control } from '../../core/proto/protocol.ts';
import { type Bridge, type Stream, CallError, Client, LOCAL_TARGET, Records, parseRecordKey, recordKey, targetOf } from './client.ts';

const T1 = '019a8b6c-7d10-7000-8000-000000000001';
const T2 = '019a8b6c-7d10-7000-8000-000000000002';
const Q1 = '019a8b6c-7d10-7000-8000-0000000000a1';
const thought = (id: string, rev: number, status: 'working' | 'done' = 'working') => ({
  id, rev, text: 'Fix the build', strokes: [], source: 'typed', mode: 'ask', phase: status, status, reason: null, live: true,
  project_id: null, session_id: null, brief: null, agent: 'claude', model: null, workdir: null, hold_until: null, read: false,
  created: 1, updated: 1,
});
const glance = { rev: 4, working: 1, needs_you: 0, done: 0, failed: 0, question: null, retiring: false, usage: 0 };

const welcome: Control = { t: 'welcome', v: 1, core: '019a8b6c-0000-7000-8000-000000000000', build: 'test', as: 'device', calls: ['sub'] };

/** A bridge whose core is the test: `push` delivers frames as the host would. The core has answered unless
 *  `welcomed` is false. */
function fake(welcomed = true) {
  const sent: (string | Uint8Array)[] = [];
  const host: string[] = [];
  const bridge: Bridge = { send: (f) => sent.push(f), host: (f) => host.push(f), onframe: () => {} };
  const push = (...frames: (Control | Uint8Array)[]) =>
    frames.forEach((f) => bridge.onframe(f instanceof Uint8Array ? f : JSON.stringify(f)));
  const client = new Client(bridge);
  if (welcomed) push(welcome);
  return { client, sent, host, push };
}
const settle = () => new Promise((ok) => setTimeout(ok, 0));
const data = (s: number, ...bytes: number[]) => new Uint8Array([s, 0, 0, 0, ...bytes]);
const lastCall = (sent: (string | Uint8Array)[]) => JSON.parse(sent.at(-1) as string) as { id: number; name: string; args: unknown };

test('a snapshot arrives before the reply to sub, and every change after it in order', async () => {
  const { client, sent, push } = fake();
  const records = new Records();
  let applied = 0;
  records.onchange = () => applied++;
  const rev = client.sub(['thoughts', 'glance'], records);
  await settle();
  const call = lastCall(sent);
  assert.deepEqual([call.name, call.args], ['sub', { collections: ['thoughts', 'glance'] }]);
  // The snapshot in two chunks: nothing is shown until its last one.
  push({ t: 'change', rev: 4, snap: true, more: true, sets: [{ c: 'thoughts', put: [thought(T1, 2) as never] }] });
  assert.equal(applied, 0);
  push({ t: 'change', rev: 4, snap: true, sets: [{ c: 'glance', put: [glance] }] });
  push({ t: 'reply', id: call.id, ok: { rev: 4 } });
  assert.equal(await rev, 4);
  assert.equal(applied, 1);
  assert.equal(records.thoughts.get(T1)?.status, 'working');
  assert.equal(records.glance?.working, 1);
  push({ t: 'change', rev: 5, sets: [{ c: 'thoughts', put: [thought(T1, 5, 'done') as never] }, { c: 'glance', put: [{ ...glance, rev: 5, working: 0, done: 1 }] }] });
  push({ t: 'change', rev: 6, sets: [{ c: 'thoughts', del: [T1] }] });
  assert.equal(applied, 3);
  assert.equal(records.thoughts.size, 0);
  assert.deepEqual([records.glance?.working, records.glance?.done, records.rev], [0, 1, 6]);
});

test('a transaction cut into frames marked more is applied whole with its last frame', async () => {
  const { client, push } = fake();
  const records = new Records();
  let seen: string[] = [];
  records.onchange = () => (seen = [...records.thoughts.keys(), ...records.questions.keys()]);
  void client.sub(['thoughts', 'questions'], records);
  await settle();
  push({ t: 'change', rev: 1, snap: true, sets: [{ c: 'thoughts', put: [thought(T2, 1) as never] }] });
  push({ t: 'change', rev: 9, more: true, sets: [{ c: 'thoughts', put: [thought(T1, 9) as never] }] });
  assert.deepEqual(seen, [T2], 'half a transaction is never shown');
  const question = { id: Q1, rev: 9, thought_id: T1, session_id: null, turn: null, source: 'agent', prompt: 'Deploy?', state: 'open' };
  push({ t: 'change', rev: 9, sets: [{ c: 'thoughts', del: [T2] }, { c: 'questions', put: [question as never] }] });
  assert.deepEqual(seen, [T1, Q1]);
});

test('repeated inventory keeps unchanged agents and model lists without waking the window', () => {
  const records = new Records();
  const calls:string[] = [];
  records.onchange = (_,c) => calls.push(c ?? 'all');
  const put = (rev:number, signed_in:boolean) => records.apply({rev,sets:[]},[{c:'agents',put:[
    {id:'a',rev:1,signed_in,choices:{models:[]}} as never, {id:'b',rev:1} as never,
  ]}]);
  put(1,false);
  const a = records.agents.get('a')!, b = records.agents.get('b');
  put(2,false);
  assert.equal(records.rev,2);
  assert.equal(records.agents.get('a'),a);
  put(3,true);
  assert.ok(records.agents.get('a') !== a);
  assert.equal(records.agents.get('a')!.choices,a.choices);
  assert.equal(records.agents.get('b'),b);
  assert.deepEqual(calls,['agents','agents']);
});

test('a stream keeps within the credit each side grants and gives credit back as bytes are used', async () => {
  const { client, sent, push } = fake();
  const got: number[] = [];
  const marks: unknown[] = [];
  let closed: string | null = null;
  const opening = client.open('terminal.open', { id: T1, cols: 80, rows: 24, credit: 8 }, {
    ondata: (bytes) => got.push(...bytes),
    onmark: (m) => marks.push(m.size),
    onclose: (why) => (closed = why),
  });
  await settle();
  const call = lastCall(sent);
  assert.equal(call.name, 'terminal.open');
  // The reply and the first bytes arrive together: none are lost.
  push({ t: 'reply', id: call.id, ok: { s: 3, credit: 5, from: 0 } }, { t: 'mark', s: 3, at: 0, size: [80, 24] }, data(3, 104, 105));
  const stream = await opening;
  assert.deepEqual([got, marks], [[104, 105], [[80, 24]]]);
  // Input: five bytes may go now, the rest once the core grants more.
  stream.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  const frame = sent.at(-1) as Uint8Array;
  assert.deepEqual([...frame], [3, 0, 0, 0, 1, 2, 3, 4, 5]);
  push({ t: 'credit', s: 3, n: 10 });
  assert.deepEqual([...(sent.at(-1) as Uint8Array)], [3, 0, 0, 0, 6, 7, 8]);
  assert.equal(stream.credit, 7);
  // Output: credit goes back in batches of half the window.
  stream.consumed(2);
  assert.ok(sent.at(-1) instanceof Uint8Array, 'two bytes of eight owe no credit yet');
  stream.consumed(2);
  assert.deepEqual(JSON.parse(sent.at(-1) as string), { t: 'credit', s: 3, n: 4 });
  push({ t: 'close', s: 3, why: 'done' });
  assert.equal(closed, 'done');
});

test('a queued edit confirms the queue without guessing which connection failed', async () => {
  const {client, sent, push} = fake();
  const editing = client.call('pages.edit', {project_id:T1, edit:{
    kind:'save_note', text:'Queued', id:null, version:null, place:null, on:null,
  }});
  await settle();
  push({t:'reply', id:lastCall(sent).id, ok:{state:'queued', request:T2}});
  await assert.rejects(editing, {code:'gone', message:'Your board edit is queued.'});
  assert.equal(sent.filter(frame => typeof frame === 'string' && JSON.parse(frame).name === 'pages.edit').length,1);
});

test('host calls go to the host, and a failed call rejects with its code', async () => {
  const { client, sent, host, push } = fake();
  const ready = client.call('host.ready', {});
  await settle();
  const call = JSON.parse(host[0]!) as { id: number; name: string };
  assert.equal(call.name, 'host.ready');
  push({ t: 'reply', id: call.id, ok: null });
  assert.equal(await ready, null);
  const stop = client.call('thought.stop', { id: T1 });
  await settle();
  push({ t: 'reply', id: lastCall(sent).id, err: { code: 'gone', message: 'no such thought' } });
  await assert.rejects(stop, { code: 'gone' });
});

test('local window and system calls finish before welcome while service and preference calls wait', async () => {
  const { client, sent, host, push } = fake(false);
  const names = () => host.map((f) => (JSON.parse(f) as { name: string }).name);
  const local = [
    client.call('host.ready', {}), client.call('host.window', { do: 'minimize' }), client.call('host.where', {}),
    client.call('host.power', {}), client.call('host.layout', {}), client.call('host.clipboard', {}),
    client.call('host.login', {}), client.call('host.pick', { folder: true }), client.call('host.show', { surface: 'workspace' }),
    client.call('host.update', {}), client.call('host.update', { look: true, now: true }),
    client.call('host.update', { install: true }), client.call('host.restart', {}),
  ];
  const later = [
    client.call('host.open', { target: 'file.txt' }), client.call('host.frame', {}),
    client.call('host.capture_key', {}), client.call('host.answer_key', {}), client.call('host.talk_key', {}),
    client.call('host.update', { look: true }),
  ];
  const stop = client.call('thought.stop', { id: T1 });
  await Promise.resolve();
  assert.deepEqual(names(), ['host.ready', 'host.window', 'host.where', 'host.power', 'host.layout', 'host.clipboard',
    'host.login', 'host.pick', 'host.show', 'host.update', 'host.update', 'host.update', 'host.restart']);
  assert.equal(sent.length, 0);
  const reply = (f: string, index: number) => push({ t: 'reply', id: JSON.parse(f).id, ok: index });
  host.forEach(reply);
  assert.deepEqual(await Promise.all(local), local.map((_, i) => i));
  push(welcome);
  await Promise.resolve();
  assert.deepEqual(names().slice(local.length), ['host.open', 'host.frame', 'host.capture_key', 'host.answer_key', 'host.talk_key', 'host.update']);
  assert.equal(lastCall(sent).name, 'thought.stop');
  host.slice(local.length).forEach(reply);
  push({ t: 'reply', id: lastCall(sent).id, ok: null });
  assert.deepEqual(await Promise.all(later), later.map((_, i) => i));
  assert.equal(await stop, null);
});

test('a local reply cannot release a service request before version negotiation', async () => {
  const { client, sent, host, push } = fake(false);
  const stop = client.call('thought.stop', { id: T1 });
  const status = client.call('core.status', {});
  const clipboard = client.call('host.clipboard', {});
  assert.equal(host.length, 1);
  push({ t: 'reply', id: JSON.parse(host[0]!).id, ok: 'copied' });
  assert.equal(await clipboard, 'copied');
  assert.equal(sent.length, 0);
  push({ ...welcome, v: 0, calls: [] });
  await assert.rejects(stop, /waiting for the core update/);
  assert.equal(sent.length, 1);
  assert.equal(lastCall(sent).name, 'core.status');
  push({ t: 'reply', id: lastCall(sent).id, ok: null });
  await status;
});

test('the agents collection is held like any other, in the order the core lists it, and a new snapshot replaces it', async () => {
  const { client, push } = fake();
  const records = new Records();
  void client.sub(['agents'], records);
  await settle();
  const agent = (id: string, rev: number, signed_in: boolean | null) => ({ id, name: id, supported: true, stale: false, rev, checked: 1, installed: true, version: '1', signed_in,
    identity: null, events: true, resume: true, permissions: 'core', questions: 'terminal' }) as never;
  push({ t: 'change', rev: 2, snap: true, sets: [{ c: 'agents', put: [agent('claude', 2, null), agent('codex', 2, true)] }] });
  push({ t: 'change', rev: 3, sets: [{ c: 'agents', put: [agent('claude', 3, true)] }] });
  assert.deepEqual([...records.agents.keys()], ['claude', 'codex']);
  assert.equal(records.agents.get('claude')?.signed_in, true);
  push({ t: 'change', rev: 4, snap: true, sets: [{ c: 'agents', put: [agent('codex', 4, false)] }] });
  assert.deepEqual([...records.agents.keys()], ['codex']);
});

test('the page offers only what the core answers: a core of an earlier build lists fewer calls in its welcome', () => {
  const { client, push } = fake(false);
  assert.equal(client.offers('sub'), false, 'nothing is known before the welcome');
  push({ ...welcome, calls: ['sub', 'put', 'thought.capture'] });
  assert.equal(client.offers('thought.capture'), true);
  assert.equal(client.offers('route.preview'), false, 'a call 2.0.0 does not answer is not offered');
  assert.equal(client.offers('settings.project'), false);
});

test('Scratch keeps its stored name on opening and after a change', () => {
  const records = new Records();
  for (const [rev, name] of ['Loose shells', 'Scratch'].entries()) {
    const change = {t:'change' as const, rev, snap:rev === 0, sets:[]};
    records.apply(change, [{c:'projects', put:[{id:T1, rev, kind:'scratch', name, folder:'', open:true, git:false, color:'', isolate:'never', available:true}]}]);
    assert.equal(records.projects.get(T1)?.name, name);
  }
});

test('a board refusal keeps the action on the board and the OS diagnosis in Details', async () => {
  const { client, sent, push } = fake();
  const read = client.call('pages.list', {});
  await settle();
  const message = 'Align52 could not read the page index. Read the plan again.';
  const details = 'Too many open files (os error 24)';
  push({t:'reply', id:lastCall(sent).id, err:{code:'failed', message, details}});
  await assert.rejects(read, (e: unknown) => e instanceof CallError && String(e) === message && e.details === details);
});

test('a window connected to the previous core moves its OS message into Details', async () => {
  const { client, sent, push } = fake();
  const read = client.call('pages.list', {});
  await settle();
  const old = 'Cannot read the plan: Too many open files (os error 24)';
  push({t:'reply', id:lastCall(sent).id, err:{code:'failed', message:old}});
  await assert.rejects(read, (e: unknown) => e instanceof CallError &&
    String(e) === 'Align52 could not read the page index. Try again.' && e.details === old);
});

test('records are keyed by (target, id) with atomic per-target snapshots and generation fencing', () => {
  const DEVBOX = '11111111-1111-7111-8111-111111111111';
  const records = new Records();
  assert.deepEqual(parseRecordKey(recordKey(DEVBOX, T1)), { target: DEVBOX, id: T1 });
  assert.deepEqual(parseRecordKey(T1), { target: LOCAL_TARGET, id: T1 });
  assert.equal(targetOf(undefined), LOCAL_TARGET);

  // Equal record IDs and revisions on two targets stay independent.
  records.applyFor(LOCAL_TARGET, 1, { rev: 5, snap: true, sets: [] }, [{ c: 'thoughts', put: [thought(T1, 5, 'working') as never] }]);
  records.applyFor(DEVBOX, 2, { rev: 5, snap: true, sets: [] }, [{ c: 'thoughts', put: [thought(T1, 5, 'done') as never] }]);

  assert.equal(records.getRecord('thoughts', LOCAL_TARGET, T1)?.status, 'working');
  assert.equal(records.getRecord('thoughts', LOCAL_TARGET, T1)?.target, LOCAL_TARGET);
  assert.equal(records.getRecord('thoughts', DEVBOX, T1)?.status, 'done');
  assert.equal(records.getRecord('thoughts', DEVBOX, T1)?.target, DEVBOX);
  assert.equal(records.allRecords('thoughts').length, 2);

  // A stale generation for DEVBOX is discarded without disturbing DEVBOX or LOCAL_TARGET.
  const applied = records.applyFor(DEVBOX, 1, { rev: 99, snap: true, sets: [] }, [{ c: 'thoughts', put: [thought(T2, 99) as never] }]);
  assert.equal(applied, false);
  assert.equal(records.getRecord('thoughts', DEVBOX, T1)?.status, 'done');
  assert.equal(records.getRecord('thoughts', DEVBOX, T2), undefined);

  // A replacement snapshot on DEVBOX clears only DEVBOX and preserves LOCAL_TARGET's revision and rows.
  records.applyFor(DEVBOX, 3, { rev: 1, snap: true, sets: [] }, [{ c: 'thoughts', put: [thought(T2, 1) as never] }]);
  assert.equal(records.getRecord('thoughts', DEVBOX, T1), undefined);
  assert.equal(records.getRecord('thoughts', DEVBOX, T2)?.id, T2);
  assert.equal(records.getRecord('thoughts', LOCAL_TARGET, T1)?.status, 'working');
  assert.equal(records.forTarget(LOCAL_TARGET).rev, 5);
  assert.equal(records.forTarget(DEVBOX).rev, 1);

  // Other snapshots never redirect unqualified reads.
  assert.equal(records.thoughts.get(T2), undefined);
  assert.equal(records.thoughts.get(T1)?.status, 'working');
  records.dropTarget(DEVBOX);
  assert.equal(records.thoughts.get(T1)?.status, 'working');
});

test("a remote preview URL and a dictation destination keep their wire values", () => {
  const records = new Records();
  const target = '11111111-1111-7111-8111-111111111111';
  records.applyFor(target, 1, { rev: 1, snap: true, sets: [] }, [
    { c: 'previews', put: [{ id: T1, target: 'http://127.0.0.1:5173/' } as never] },
    { c: 'dictations', put: [{ id: T2, target: { kind: 'capture' } } as never] },
  ]);
  assert.equal(records.forTarget(target).previews.get(T1)?.target, 'http://127.0.0.1:5173/');
  assert.deepEqual(records.forTarget(target).dictations.get(T2)?.target, {kind:'capture'});
  assert.equal(records.forTarget(target).previews.get(T1)?.sourceTarget, target);
});

test('environment host calls go to the host immediately before the core welcome', async () => {
  const { client, host, push } = fake(false);
  const DEVBOX = '11111111-1111-7111-8111-111111111111';
  const listed = client.call('host.environments_list', {});
  const answered = client.call('host.environment_answer', { target: DEVBOX, attempt: T1, prompt: T2, answer: null });
  await settle();
  const names = host.map((f) => (JSON.parse(f) as { name: string }).name);
  assert.deepEqual(names, ['host.environments_list', 'host.environment_answer']);
  push(
    { t: 'reply', id: (JSON.parse(host[0]!) as { id: number }).id, ok: { environments: [] } },
    { t: 'reply', id: (JSON.parse(host[1]!) as { id: number }).id, ok: {} },
  );
  assert.deepEqual(await listed, { environments: [] });
  assert.deepEqual(await answered, {});
});

test('only remote transactions have a four-frame byte budget, including the final part', () => {
  for (const remote of [false, true]) {
    const { client } = fake();
    let closed = 0;
    Object.assign(client.bridge, { remote, invalidFrame: () => { closed++; } });
    const padded = (more: boolean) => JSON.stringify({ t: 'change', rev: 1, more, sets: [], padding: 'x'.repeat(900000) });
    for (let i = 0; i < 4; i++) client.bridge.onframe(padded(true));
    assert.equal(closed, 0);
    client.bridge.onframe(padded(false));
    assert.equal(closed, remote ? 1 : 0);
  }
});

test('a remote file delivers exactly MAX_FILE bytes and closes its stream on the next byte', async () => {
  const { client, sent, push } = fake();
  Object.assign(client.bridge, { remote: true });
  let bytes = 0;
  let why = '';
  const opened = client.read({ path: '/fixture', credit: 65536 }, {
    ondata(this: Stream, chunk) { bytes += chunk.length; this.consumed(chunk.length); },
    onclose(reason) { why = reason ?? ''; },
  });
  await settle();
  push({ t: 'reply', id: lastCall(sent).id, ok: { stream: { s: 7, credit: 0 }, size: 1 } });
  const { stream } = await opened;
  const chunk = new Uint8Array(4 + 32768);
  chunk[0] = 7;
  for (let i = 0; i < 512; i++) push(chunk);
  assert.equal(bytes, 16 << 20);
  assert.equal(stream?.closed, false);
  push(data(7, 1));
  assert.equal(stream?.closed, true);
  assert.equal(why, 'overflow');
  push(chunk);
  assert.equal(bytes, 16 << 20);
  assert.deepEqual(JSON.parse(sent.at(-1) as string), { t: 'close', s: 7 });
});

test('a remote snapshot that exceeds its row budget leaves the last complete revision intact', async () => {
  const records = new Records();
  const change = { t: 'change', rev: 1, snap: true, sets: [] } as const;
  const snapshot = (rev: number, ids: string[]) => records.applyFor(T1, 1, { ...change, sets: [], rev },
    [{ c: 'thoughts', put: ids.map(id => thought(id, rev) as never), del: [] }]);
  snapshot(1, [T2]);
  await assert.rejects(Promise.resolve().then(() => snapshot(2, Array.from({ length: 1025 }, (_, i) => String(i)))), { message: 'The environment sent too many records.' });
  assert.equal(records.forTarget(T1).rev, 1);
  assert.deepEqual([...records.forTarget(T1).thoughts.keys()], [T2]);
});

test('two links independently own call 1, stream 1, terminal offsets and incomplete snapshots', async () => {
  const { TargetLinks } = await import('./client.ts');
  const sent: Array<[string, number, string | Uint8Array]> = [];
  const unexpected = () => { throw Error("Frames must use their target link."); };
  const bridge: Bridge = { send: unexpected, host: unexpected, onframe: unexpected,
    sendTo: (t,g,f) => { sent.push([t,g,f]); } };
  const links = new TargetLinks(bridge), records = new Records();
  const a = links.attach(T1, 1)!, b = links.attach(T2, 1)!;
  const push = (t: string, c: Control | Uint8Array, g = 1) => bridge.onTargetFrame!(t,g,c instanceof Uint8Array ? c : JSON.stringify(c));
  const read = [a,b].map(peer => peer.sub(['thoughts'], records));
  for (const t of [T1,T2]) push(t,welcome);
  await Promise.resolve();
  assert.deepEqual(sent.map(([t,g,f]) => [t,g,JSON.parse(String(f)).id]), [[T1,1,1],[T2,1,1]]);
  push(T1,{t:'change',snap:true,rev:4,more:true,sets:[{c:'thoughts',put:[thought(Q1,4) as never]}]});
  push(T2,{t:'change',snap:true,rev:4,sets:[{c:'thoughts',put:[thought(Q1,4,'done') as never]}]});
  assert.equal(records.forTarget(T1).thoughts.size, 0);
  push(T1,{t:'change',snap:true,rev:4,sets:[]});
  for (const t of [T1,T2]) push(t,{t:'reply',id:1,ok:{rev:4}});
  await Promise.all(read);
  assert.deepEqual([T1,T2].map(t=>records.forTarget(t).thoughts.get(Q1)?.status), ['working','done']);
  const bytes: number[][] = [[],[]];
  const opens = [a,b].map((peer,i) => peer.open('terminal.open',{id:Q1,cols:80,rows:24,credit:8,from:i*10},
    {ondata: data => bytes[i]!.push(...data)}));
  await Promise.resolve();
  for (const [i,t] of [T1,T2].entries()) push(t,{t:'reply',id:2,ok:{s:1,credit:8,from:i*10}});
  const streams = await Promise.all(opens);
  push(T2,data(1,7)); push(T1,data(1,3));
  assert.deepEqual(bytes, [[3],[7]]);
  assert.deepEqual(streams.map(s=>s.from), [0,10]);
  streams[1]!.write(Uint8Array.of(9));
  assert.deepEqual(sent.at(-1), [T2,1,data(1,9)]);
  const pending = a.call('core.status', {});
  await Promise.resolve();
  links.lost(T1,1);
  await assert.rejects(pending,/disconnected/);
  assert.equal(streams[0]!.closed,true);
  push(T1,data(1,8));
  push(T2,data(1,4));
  assert.deepEqual(bytes, [[3],[7,4]]);
  assert.equal(links.attach(T1,1),undefined);
  assert.ok(links.attach(T1,2));
  push(T1,{t:'change',rev:9,sets:[{c:'thoughts',del:[Q1]}]});
  assert.equal(records.forTarget(T1).rev,4);
  assert.equal(records.forTarget(),records.forTarget(LOCAL_TARGET));
});
