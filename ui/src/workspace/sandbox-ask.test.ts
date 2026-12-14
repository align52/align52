import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project, SandboxNetwork, Session } from '../../../core/proto/protocol.ts';
import { type AskWindow, type Place, asksToAnswer, reachWords, withNetwork } from './sandbox-ask.ts';

const shop = {
  id: 'p1', name: 'web-shop', folder: '/home/someone/web-shop', kind: 'folder', git: true,
  sandbox_image: 'node:22-bookworm', sandbox_network: 'full', open: true,
} as unknown as Project;

const asking = (id: string, network: SandboxNetwork = 'none', over: Partial<Session> = {}) => ({
  id: 's-' + id, project_id: 'p1', agent: 'codex', terminal_id: 't-' + id, activity: [],
  sandbox_ask: { id, network }, ...over,
}) as unknown as Session;

const here = (place: Place = 'here', over: Partial<AskWindow> = {}): AskWindow => ({
  local: true,
  project: (id) => (id === shop.id ? shop : undefined),
  placeOf: () => place,
  keeps: () => false,
  ...over,
});

test('the window that shows the asking session answers its request once, with the network it names', () => {
  const seen = new Set<string>();
  const answered = asksToAnswer([asking('a1')], seen, here());
  assert.equal(answered.length, 1);
  const one = answered[0]!;
  assert.equal(one.terminal, 't-a1');
  assert.equal(one.project, shop);
  assert.equal(one.network, 'none');
  // The row keeps its request until its next change: seen once, it is not answered again.
  assert.deepEqual(asksToAnswer([asking('a1')], seen, here()), []);
  // A row without a request is left alone.
  assert.deepEqual(asksToAnswer([asking('a2', 'none', { sandbox_ask: undefined })], seen, here()), []);
});

test('another window that shows the session answers; a session no window shows is answered by the window that keeps its project', () => {
  for (const place of ['main', 'w-2'] as const) assert.deepEqual(asksToAnswer([asking('b-' + place)], new Set(), here(place)), []);
  const nowhere = { placeOf: () => undefined };
  assert.deepEqual(asksToAnswer([asking('b3')], new Set(), here('here', nowhere)), []);
  assert.equal(asksToAnswer([asking('b4')], new Set(), here('here', { ...nowhere, keeps: () => true })).length, 1);
  // Seen here is answered elsewhere: it is not taken up later by this window.
  const seen = new Set<string>();
  asksToAnswer([asking('b5')], seen, here('main'));
  assert.deepEqual(asksToAnswer([asking('b5')], seen, here()), []);
});

test('a window on an environment answers nothing, and nor does a request for a project that cannot have a sandbox', () => {
  const away = new Set<string>();
  assert.deepEqual(asksToAnswer([asking('c1')], away, here('here', { local: false })), []);
  // Back on this computer, the request it saw while away is not taken up.
  assert.deepEqual(asksToAnswer([asking('c1')], away, here()), []);
  const without = (over: Partial<Project>) => here('here', { project: () => ({ ...shop, ...over }) });
  for (const over of [{ git: false }, { sandbox_image: undefined }, { sandbox_image: '  ' }, { kind: 'scratch' }] as Partial<Project>[]) {
    assert.deepEqual(asksToAnswer([asking('c2')], new Set(), without(over)), []);
  }
  assert.deepEqual(asksToAnswer([asking('c3')], new Set(), here('here', { project: () => undefined })), []);
  assert.deepEqual(asksToAnswer([asking('c4', 'none', { terminal_id: null })], new Set(), here()), []);
  assert.deepEqual(asksToAnswer([asking('c5', 'none', { agent: ' ' })], new Set(), here()), []);
});

test('the network asked for is used for this one sandbox and the project keeps its own', () => {
  const sandboxed = withNetwork(shop, 'none');
  assert.equal(sandboxed.sandbox_network, 'none');
  assert.equal(shop.sandbox_network, 'full');
  assert.equal(sandboxed.sandbox_image, shop.sandbox_image);
});

test('the notice says what the sandbox reaches in the mockup words', () => {
  assert.equal(reachWords('none'), 'No network. Asked from this session on this computer.');
  assert.equal(reachWords('providers'), 'Model providers only. Asked from this session on this computer.');
  assert.equal(reachWords('full'), 'Full network. Asked from this session on this computer.');
});
