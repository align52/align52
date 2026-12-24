import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareVersions, newerOn, updateCommand, updateMark, updateSpeaks, updateView, updateWords, type UpdateFound } from './agent-updates.ts';

const core = new URL('../../../core/', import.meta.url);

test('versions compare as the service compares them', () => {
  const { cases } = JSON.parse(readFileSync(new URL('tests/fixtures/agents/versions.json', core), 'utf8')) as { cases: [string, string, number | null][] };
  assert.ok(cases.length > 20);
  for (const [a, b, want] of cases) {
    assert.equal(compareVersions(a, b) ?? null, want, `${a} and ${b}`);
    assert.equal(compareVersions(b, a) ?? null, want && -want, `${b} and ${a}`);
  }
});

test('the commands are the ones the service runs, agent by agent', () => {
  const table = readFileSync(new URL('src/agents/update.rs', core), 'utf8').split('pub const UPDATERS')[1]!.split('];')[0]!;
  const run = [...table.matchAll(/agent: "(\w+)",\s*args: &\["(\w+)"\]/g)].map(([, agent, word]) => [agent, `${agent} ${word}`]);
  assert.equal(run.length, 4);
  for (const [agent, command] of run) assert.equal(updateCommand(agent!), command);
  for (const none of ['pi', 'nobody', 'constructor', '__proto__']) assert.equal(updateCommand(none), undefined);
});

const here = { name: 'This computer', version: '2.1.201' };
test('older is told only by a newer version on another machine', () => {
  assert.equal(newerOn('2.1.80', []), undefined);
  assert.equal(newerOn('2.1.80', [{ name: 'devbox', version: '2.1.80' }, { name: 'api-dev', version: '2.1.9' }]), undefined);
  assert.equal(newerOn('2.1.80', [here])?.name, 'This computer');
  // The newest is named, and of two alike the first.
  assert.equal(newerOn('2.1.80', [{ name: 'Ubuntu', version: '2.1.99' }, here, { name: 'devbox', version: '2.1.201' }])?.name, 'This computer');
  // What cannot be read is unknown, on either side.
  assert.equal(newerOn('nightly', [here]), undefined);
  assert.equal(newerOn(null, [here]), undefined);
  assert.equal(newerOn('2.1.80', [{ name: 'Ubuntu', version: 'nightly' }, { name: 'api-dev', version: null }]), undefined);
});

const found = (over: Partial<UpdateFound> = {}, update: Partial<NonNullable<UpdateFound['agent']['update']>> | null = {}): UpdateFound => ({
  agent: { id: 'claude', name: 'Claude Code', version: '2.1.80', ...(update ? { update: { command: 'claude update', keeps_sessions: false, ...update } } : {}) },
  machine: 'devbox', others: [here], sessions: 0, ...over,
});

test('each state says what it is', () => {
  assert.deepEqual(updateView(found()), { state: 'older', newer: here, command: 'claude update', held: undefined, fact: '2.1.80, on This computer 2.1.201', why: undefined });
  assert.equal(updateView(found({ others: [] })).state, 'current');
  assert.equal(updateView(found({ others: [] })).command, 'claude update', 'the key in Settings needs no warning');
  const run = (state: 'running' | 'asks' | 'failed' | 'unchanged', why: string | null = null) => updateView(found({}, { run: { state, from: '2.1.80', why } }));
  assert.deepEqual([run('running').state, run('running').line], ['running', 'Updating Claude Code on devbox']);
  assert.equal(updateView(found({ pressed: true })).state, 'running');
  assert.equal(run('failed', 'npm error code EACCES').line, 'Claude Code was not updated on devbox: npm error code EACCES');
  assert.equal(run('asks', '[sudo] password for sam:').line, 'claude update needs an answer: [sudo] password for sam:');
  assert.equal(run('failed', 'npm error code EACCES').why, 'npm error code EACCES');
  assert.equal(run('unchanged').line, 'Claude Code is still 2.1.80 on devbox');
  assert.equal(updateView(found({ refused: 'The machine is not connected.' })).line, 'Claude Code was not updated on devbox: The machine is not connected.');
});

test('the composer speaks of an agent only when there is something to say', () => {
  const speaks = (over: Partial<UpdateFound>, update = {}) => { const f = found(over, update); return updateSpeaks(updateView(f), f.agent.version); };
  const ended = { run: { state: 'failed', from: '2.1.80', why: null } } as const;
  assert.equal(speaks({ others: [] }), false, 'the same version everywhere');
  assert.equal(speaks({}), true, 'older');
  assert.equal(speaks({ others: [], pressed: true }), true, 'it is replaced, also where nothing newer is known');
  assert.equal(speaks({ others: [] }, ended), false, 'said in Settings, where it was asked for');
  assert.equal(speaks({}, ended), true);
  const gone = found({ others: [] }, ended);
  gone.agent = { ...gone.agent, version: null };
  assert.equal(updateSpeaks(updateView(gone), null), true, 'an update that left it unable to start is never silent');
});

test('running sessions are told of, and hold the key where the update could end them', () => {
  const keeps = updateView(found({ sessions: 2 }, { keeps_sessions: true }));
  assert.deepEqual([keeps.held, keeps.fact], [undefined, '2 running sessions keep 2.1.80']);
  const held = updateView(found({ sessions: 1 }));
  assert.deepEqual([held.held, held.fact], [updateWords.held('Claude Code', 1), 'End the running Claude Code session first']);
});

test('an agent Align52 cannot update there is still told to be older', () => {
  const view = updateView(found({}, null));
  assert.deepEqual([view.state, view.command, view.fact], ['older', undefined, '2.1.80, on This computer 2.1.201']);
  // A command the machine names is not taken from it.
  const pi = found();
  pi.agent = { ...pi.agent, id: 'pi', update: { command: 'rm -rf /', keeps_sessions: true } };
  assert.equal(updateView(pi).command, undefined);
});

test('a sandbox is named as one, and a list says the state in two words', () => {
  assert.equal(updateWords.olderThan({ name: 'Sandbox', version: '2', sandbox: true }), 'Older than in a sandbox');
  assert.equal(updateWords.olderThan(here), 'Older than on This computer');
  assert.deepEqual([updateMark('running', here), updateMark('failed', here), updateMark('current', undefined)], ['Updating', 'Older version', undefined]);
});
