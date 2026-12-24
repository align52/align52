import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project, SandboxNetwork, Session } from '../../../core/proto/protocol.ts';
import { type Ask, type AskWindow, type Place, FULL_NETWORK_RISK, SandboxAsks, askWords, withNetwork } from './sandbox-ask.ts';

const shop = {
  id: 'p1', name: 'web-shop', folder: '/home/someone/web-shop', kind: 'folder', git: true,
  sandbox_images: ['node:22-bookworm'], sandbox_network: 'full', open: true,
} as unknown as Project;

/** The asking session `s` with request `id`. */
const asking = (id: string, network: SandboxNetwork = 'none', over: Partial<Session> = {}, s = 's-' + id) => ({
  id: s, project_id: 'p1', agent: 'codex', terminal_id: 't-' + s, activity: [], state: 'idle',
  sandbox_ask: { id, network }, ...over,
}) as unknown as Session;
/** The same session's row at its next change: without the request. */
const later = (row: Session, over: Partial<Session> = {}) => ({ ...row, sandbox_ask: undefined, ...over }) as Session;

const here = (place: Place = 'here', over: Partial<AskWindow> = {}): AskWindow => ({
  local: true,
  project: (id) => (id === shop.id ? shop : undefined),
  placeOf: () => place,
  keeps: () => false,
  ...over,
});

test('the window that shows the asking session holds its request, with the network it names, and starts nothing', () => {
  const asks = new SandboxAsks();
  const row = asking('a1');
  asks.hear([row], here());
  const held = asks.at('t-s-a1')!;
  assert.deepEqual(held, { id: 'a1', session: 's-a1', terminal: 't-s-a1', agent: 'codex', project: 'p1', network: 'none' });
  // It stays at the row's next change and at every one after, however long the person takes.
  for (let i = 0; i < 3; i++) asks.hear([later(row)], here());
  assert.equal(asks.at('t-s-a1'), held);
  // Another terminal has nothing to show.
  assert.equal(asks.at('t-other'), undefined);
});

test('a second request from the same session replaces the first when it does not widen network', () => {
  const asks = new SandboxAsks();
  asks.hear([asking('b1', 'full', {}, 's-b')], here());
  asks.hear([asking('b2', 'providers', {}, 's-b')], here());
  assert.equal(asks.at('t-s-b')?.id, 'b2');
  assert.equal(asks.at('t-s-b')?.network, 'providers');
  // Even when the newer one is another window's to ask about, the older one is not left here.
  asks.hear([asking('b3', 'none', {}, 's-b')], here('main'));
  assert.equal(asks.at('t-s-b'), undefined);
});

test('closing drops the request and starts nothing; a closed or replaced request cannot be opened', () => {
  const asks = new SandboxAsks();
  const started: Ask[] = [];
  asks.hear([asking('c1')], here());
  const held = asks.at('t-s-c1')!;
  assert.equal(asks.close(held), true);
  assert.equal(asks.at('t-s-c1'), undefined);
  asks.open(held, (a) => started.push(a));
  assert.deepEqual(started, []);
  // Seen once, the same request does not come back from the row.
  asks.hear([asking('c1')], here());
  assert.equal(asks.at('t-s-c1'), undefined);
  // An answer to a request that was replaced meanwhile starts nothing either.
  asks.hear([asking('c2', 'providers', {}, 's-c')], here());
  const first = asks.at('t-s-c')!;
  asks.hear([asking('c3', 'none', {}, 's-c')], here());
  asks.open(first, (a) => started.push(a));
  assert.deepEqual(started, []);
  assert.equal(asks.at('t-s-c')?.id, 'c3');
});

test('the request goes when the asking session ends or its row is gone', () => {
  const asks = new SandboxAsks();
  const one = asking('d1'), two = asking('d2');
  asks.hear([one, two], here());
  asks.hear([later(one, { state: 'ended' } as Partial<Session>), later(two)], here());
  assert.equal(asks.at('t-s-d1'), undefined);
  assert.ok(asks.at('t-s-d2'));
  asks.hear([], here());
  assert.equal(asks.at('t-s-d2'), undefined);
  // Away on an environment this computer's rows are not read: nothing is let go.
  const away = new SandboxAsks();
  away.hear([asking('d3')], here());
  away.hear([], here('here', { local: false }));
  assert.ok(away.at('t-s-d3'));
});

test('the sandbox starts only at Open the sandbox, once, with the network asked for', () => {
  const asks = new SandboxAsks();
  const started: Ask[] = [];
  asks.hear([asking('e1', 'providers')], here());
  assert.deepEqual(started, []);
  const held = asks.at('t-s-e1')!;
  asks.open(held, (a) => started.push(a));
  asks.open(held, (a) => started.push(a));
  assert.deepEqual(started.map((a) => [a.id, a.network, a.agent, a.project]), [['e1', 'providers', 'codex', 'p1']]);
  assert.equal(asks.at('t-s-e1'), undefined);
});

test('another window that shows the session asks; a session no window shows waits in the window that keeps its project', () => {
  for (const place of ['main', 'w-2'] as const) {
    const asks = new SandboxAsks();
    asks.hear([asking('f-' + place)], here(place));
    assert.equal(asks.at('t-s-f-' + place), undefined);
  }
  const nowhere = { placeOf: () => undefined };
  const other = new SandboxAsks();
  other.hear([asking('f3')], here('here', nowhere));
  assert.equal(other.at('t-s-f3'), undefined);
  const keeper = new SandboxAsks();
  keeper.hear([asking('f4')], here('here', { ...nowhere, keeps: () => true }));
  // Held while no pane shows its terminal, it shows when one does.
  assert.ok(keeper.at('t-s-f4'));
});

test('a window on an environment asks nothing, and nor does a request for a project that cannot have a sandbox', () => {
  const away = new SandboxAsks();
  away.hear([asking('g1')], here('here', { local: false }));
  assert.equal(away.at('t-s-g1'), undefined);
  // Back on this computer, the request it saw while away is not taken up.
  away.hear([asking('g1')], here());
  assert.equal(away.at('t-s-g1'), undefined);
  const without = (over: Partial<Project>) => here('here', { project: () => ({ ...shop, ...over }) });
  for (const over of [{ git: false }, { kind: 'scratch' }] as Partial<Project>[]) {
    const asks = new SandboxAsks();
    asks.hear([asking('g2')], without(over));
    assert.equal(asks.at('t-s-g2'), undefined);
  }
  // A local Git project with no remembered images still accepts a sandbox ask.
  const bare = new SandboxAsks();
  bare.hear([asking('g-bare')], without({ sandbox_images: [] }));
  assert.ok(bare.at('t-s-g-bare'));
  const none = new SandboxAsks();
  none.hear([asking('g3')], here('here', { project: () => undefined }));
  none.hear([asking('g4', 'none', { terminal_id: null })], here());
  none.hear([asking('g5', 'none', { agent: ' ' })], here());
  for (const t of ['t-s-g3', 't-s-g4', 't-s-g5']) assert.equal(none.at(t), undefined);
});

test('the network asked for is used for this one sandbox and the project keeps its own', () => {
  const sandboxed = withNetwork(shop, 'none');
  assert.equal(sandboxed.sandbox_network, 'none');
  assert.equal(shop.sandbox_network, 'full');
  assert.deepEqual(sandboxed.sandbox_images, shop.sandbox_images);
});

test('the ask says who asks for what, what it reaches, and what each key does', () => {
  assert.deepEqual(askWords('Codex', 'web-shop', 'none'), {
    title: 'Codex asks for a sandbox for web-shop',
    sub: 'No network. Asked from this session on this computer.',
    open: 'Open the sandbox',
    openHint: 'Start a sandbox for web-shop with no network and go there, where Codex starts.',
    close: 'No sandbox',
  });
  assert.equal(askWords('Codex', 'web-shop', 'providers').sub, 'Model providers only. Asked from this session on this computer.');
  assert.equal(askWords('Codex', 'web-shop', 'providers').openHint,
    'Start a sandbox for web-shop with model providers only and go there, where Codex starts.');
  assert.equal(askWords('Codex', 'web-shop', 'full').sub,
    'Full network. Asked from this session on this computer. A program in the sandbox could then send your sandbox sign-in anywhere.');
  assert.equal(FULL_NETWORK_RISK, 'A program in the sandbox could then send your sandbox sign-in anywhere.');
});

test('a waiting ask is not replaced by one asking for a wider network', () => {
  const asks = new SandboxAsks();
  asks.hear([asking('w1', 'none', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w1');
  // Attempting to widen from none -> providers or none -> full is ignored while w1 waits.
  asks.hear([asking('w2', 'providers', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w1');
  assert.equal(asks.at('t-s-w')?.network, 'none');
  asks.hear([asking('w3', 'full', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w1');
  assert.equal(asks.at('t-s-w')?.network, 'none');

  // Closing the waiting ask lets a later wider ask through.
  asks.close(asks.at('t-s-w')!);
  asks.hear([asking('w4', 'providers', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w4');
  assert.equal(asks.at('t-s-w')?.network, 'providers');
  // Attempting to widen from providers -> full while w4 waits is ignored.
  asks.hear([asking('w5', 'full', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w4');
  assert.equal(asks.at('t-s-w')?.network, 'providers');
  // Narrowing from providers -> none is permitted.
  asks.hear([asking('w6', 'none', {}, 's-w')], here());
  assert.equal(asks.at('t-s-w')?.id, 'w6');
  assert.equal(asks.at('t-s-w')?.network, 'none');
});

test('the seen list is bounded across many asks', () => {
  const asks = new SandboxAsks();
  for (let i = 0; i < 1000; i++) {
    asks.hear([asking(`m-${i}`, 'none', {}, 's-m')], here());
  }
  const seen = (asks as unknown as { seen: Set<string> }).seen;
  assert.ok(seen.size <= 100, `seen should be bounded to <= 100, got ${seen.size}`);
});
