// The sidebar's foot (sidebar-foot.ts): one ring per agent with a known weekly figure, each with the card its key shows, and
// how the foot keeps to its one row. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, UsageLimit } from '../../../core/proto/protocol.ts';
import { CLOSE_KEY, MORE_KEY, RING_KEY, accountOrder, foldLines, footFit, footRings, ringAccount, ringWords, signedIn } from './sidebar-foot.ts';
import { byAgent, selectFarMachines, sessionWeekly, type Placed } from './accounts.ts';
import { DAY, HOUR, MINUTE } from './statistics-usage.ts';

const plain = (s: string) => s.replace(/ /g, ' ');
const AT = Date.parse('2026-12-14T16:40Z');
const used = (kind: UsageLimit['kind'], name: string, percent: number, resets: number | null): UsageLimit =>
  ({ kind, name, state: { state: 'used', percent, resets }, read: AT, source: 'get_usage' });
const agent = (id: string, windows: UsageLimit[], extra: Partial<AgentLimits> = {}): AgentLimits =>
  ({ agent: id, plan: null, limited: true, reading: false, provider: null, current: false, windows, ...extra });
const shown = (limits: AgentLimits[] | undefined, zone = 0) =>
  footRings(limits, AT, zone).map(({ agent, name, used, lines }) => ({ agent, name, used, lines: lines.map(plain) }));

test('one ring per agent with a known weekly figure, filled to the share of the week used, its card the week first and then every other known limit', () => {
  const limits = [
    agent('claude', [
      used('five_hour', 'five_hour', 67, AT + 2 * HOUR),
      used('weekly', 'seven_day', 59, AT + 6 * DAY + 8 * HOUR),
      used('model', 'Fable', 22, null),
    ], { plan: 'max' }),
    agent('codex', [used('weekly', 'codex', 34.26, null)]),
  ];
  assert.deepEqual(shown(limits), [
    { agent: 'claude', name: 'Claude Code', used: 59, lines: ['Weekly 59 % · resets 21 Dec 00:40', 'Five hours 67 % · resets 18:40', 'Fable 22 %'] },
    { agent: 'codex', name: 'Codex', used: 34.26, lines: ['Weekly 34.3 %'] },
  ]);
  // The resets are said in the zone of the person's clock, as the Limits panel says them.
  assert.deepEqual(shown(limits, 60)[0]!.lines, ['Weekly 59 % · resets 21 Dec 01:40', 'Five hours 67 % · resets 19:40', 'Fable 22 %']);
  // The card: the week as its main line, then the others under their own names, a model's own week among them.
  const [claude] = footRings(limits, AT, 0);
  assert.deepEqual([claude!.week.label, plain(claude!.week.percent), claude!.week.resets], ['Weekly', '59 %', '21 Dec 00:40']);
  assert.deepEqual(claude!.others.map((o) => [o.label, plain(o.percent), o.resets]), [['Five hours', '67 %', '18:40'], ['Fable', '22 %', null]]);
  assert.equal(plain(ringWords(claude!)), 'Claude Code: Weekly 59 % · resets 21 Dec 00:40; Five hours 67 % · resets 18:40; Fable 22 %. Opens Statistics.');
  // Each limit carries what its meter draws, as Statistics' Limits panel draws it: the share used, and no split the
  // service did not give.
  assert.deepEqual([claude!.week, ...claude!.others].map((l) => [l.used, l.here, l.elsewhere]), [[59, undefined, undefined], [67, undefined, undefined], [22, undefined, undefined]]);
});

test('a card\'s meter splits this device from elsewhere where the service tells them apart, as the Limits panel does', () => {
  const [ring] = footRings([agent('claude', [{ ...used('weekly', 'seven_day', 59, null), elsewhere: 20 }])], AT, 0);
  assert.deepEqual([ring!.week.used, ring!.week.here, ring!.week.elsewhere], [59, 39, 20]);
});

test('an agent without a weekly reading has no ring: an API key, a window the provider does not have, a figure nobody knows', () => {
  assert.deepEqual(shown([
    agent('claude', [], { limited: false }),
    agent('codex', [used('five_hour', 'codex', 42, AT + HOUR)]),
    agent('agy', [{ kind: 'weekly', name: 'weekly', state: { state: 'absent' }, read: AT, source: 'get_usage' }]),
    agent('pi', [{ kind: 'weekly', name: 'weekly', state: { state: 'unknown', why: 'The agent named no share used.' }, read: AT, source: 'rollout' }]),
  ]), []);
  // No agent with a reading, and no answer yet: the foot draws its Statistics key instead.
  assert.deepEqual(shown([]), []);
  assert.deepEqual(shown(undefined), []);
});

test('a ring stands only for a known weekly figure: none while the first figures are read, and no line without a figure', () => {
  // One agent's figure known, another's not yet: one ring, no placeholder.
  assert.deepEqual(shown([
    agent('claude', [used('weekly', 'seven_day', 59, null)]),
    agent('codex', [], { limited: null, reading: true }),
  ]).map((r) => r.agent), ['claude']);
  assert.deepEqual(shown([agent('claude', [], { limited: null, reading: true })]), []);
  assert.deepEqual(shown([agent('claude', [], { limited: false, reading: true })]), []);
  // Read again, an agent known to have only a five-hour window gets no ring.
  assert.deepEqual(shown([agent('codex', [used('five_hour', 'codex', 42, AT + HOUR)], { reading: true })]), []);
  // A reading under way keeps the last figure in its ring.
  assert.deepEqual(shown([agent('claude', [used('weekly', 'seven_day', 12, AT + 3 * DAY)], { reading: true })]).map((r) => r.used), [12]);
  // A five-hour window whose figure is unknown adds no line to the hint; a figure that is not a number makes no ring.
  assert.deepEqual(shown([agent('claude', [
    used('weekly', 'seven_day', 59, null),
    { kind: 'five_hour', name: 'five_hour', state: { state: 'unknown', why: 'No figure.' }, read: AT, source: 'get_usage' },
  ])]).map((r) => r.lines), [['Weekly 59 %']]);
  assert.deepEqual(shown([agent('claude', [used('weekly', 'seven_day', Number.NaN, null)])]), []);
});

test('a ring is never more than full, takes the first of several weekly windows, and names an added agent as the person does', () => {
  const rings = footRings([
    agent('claude', [used('weekly', 'seven_day', 104, AT + 30 * MINUTE), used('weekly', 'seven_day_overflow', 3, AT + DAY)]),
    agent('a1b2', [used('weekly', 'week', 0, AT + 2 * DAY)]),
  ], AT, 0, (id) => (id === 'a1b2' ? 'My agent' : 'Claude Code'));
  assert.deepEqual(rings.map((r) => [r.name, r.used, r.lines.map(plain)]), [
    // The second weekly window is another limit in the card, under the name the service gives it.
    ['Claude Code', 100, ['Weekly 104 % · resets 17:10', 'Weekly seven_day_overflow 3 % · resets 15 Dec 16:40']],
    ['My agent', 0, ['Weekly 0 % · resets 16 Dec 16:40']],
  ]);
});

// The narrowest sidebar (tokens.css --side-w 224 px, less its 1 px edge): 223 less the foot's padding (12 + 6), Settings
// (28) and the gap before it (6) leaves 171 px for the rings.
const ROOM = 223 - 18 - 28 - 6;
test('the foot keeps to one row: the rings stand closer first, then the last rings fold', () => {
  // Two rings: as they are; all five agents the app knows and a sixth: as they are.
  assert.deepEqual(footFit(2, ROOM), { close: false, shown: 2 });
  assert.deepEqual(footFit(5, ROOM), { close: false, shown: 5 });
  assert.deepEqual(footFit(6, ROOM), { close: false, shown: 6 });
  // Seven close; eight fold the last three into "+3", never a second row.
  assert.deepEqual(footFit(7, ROOM), { close: true, shown: 7 });
  assert.deepEqual(footFit(8, ROOM), { close: true, shown: 5 });
  // A narrower room, as the large text size leaves it, closes the five.
  assert.deepEqual(footFit(5, 130), { close: true, shown: 5 });
  // Whatever the count, what is drawn fits the room: the rings shown and the "+N" key; up to five, every ring.
  for (let n = 1; n <= 12; n++) {
    const fit = footFit(n, ROOM);
    const width = fit.shown * (fit.close ? CLOSE_KEY : RING_KEY) + (fit.shown < n ? MORE_KEY : 0);
    assert.ok(width <= ROOM, `${n} rings take ${width} of ${ROOM} px`);
    if (n <= 5) assert.equal(fit.shown, n, `${n} rings: all of the known agents are drawn, no "+N"`);
    assert.ok(fit.shown >= 1);
  }
});

test('the "+N" key names each folded agent with its weekly reading', () => {
  const rings = shown([agent('opencode', [used('weekly', 'week', 12, null)]), agent('pi', [used('weekly', 'week', 40.5, null)])]);
  assert.deepEqual(foldLines(rings).map(plain), ['OpenCode · Weekly 12 %', 'Pi · Weekly 40.5 %']);
});

// ——— Two accounts for one agent ———

const account = (id: string, key: string, weekly: number | null, extra: Partial<AgentLimits> = {}, resets: number | null = null, read = AT): AgentLimits =>
  ({ ...agent(id, weekly === null ? [used('five_hour', 'five_hour', 40, null)] : [{ ...used('weekly', 'seven_day', weekly, resets), read }]), account: { key, name: key + '@example.com' }, ...extra });

test('the ring shows the account used most below 100 %, the next one once it is full, and the one that resets first when all are', () => {
  assert.equal(ringAccount([{ used: 40 }, { used: 70 }, { used: 10 }]), 1, 'the account used most');
  assert.equal(ringAccount([{ used: 100 }, { used: 70 }, { used: 80 }]), 2, 'a full account gives the ring to the next below 100 %');
  assert.equal(ringAccount([{ used: 100, resets: AT + 3 * DAY }, { used: 104, resets: AT + DAY }]), 1, 'all full: the one that resets first, the ring full');
  assert.equal(ringAccount([{ used: 100, resets: AT + DAY }, { used: 100 }]), 0, 'a known reset comes before an unknown one');
  assert.equal(ringAccount([{}, { used: 5 }]), 1, 'an account without a known weekly figure never holds the ring');
  assert.equal(ringAccount([{}, {}]), -1);
  // Ties: the account signed in now, then the service's order.
  assert.equal(ringAccount([{ used: 50 }, { used: 50, current: true }]), 1);
  assert.equal(ringAccount([{ used: 50 }, { used: 50 }]), 0);
  assert.equal(ringAccount([{ used: 100, resets: AT + DAY }, { used: 100, resets: AT + DAY, current: true }]), 1);
});

test('one ring per agent with several accounts: the chosen account\'s figures, every account in its card, that one first', () => {
  const [ring] = footRings([account('claude', 'ada', 40), account('claude', 'studio', 70, { current: true }), account('claude', 'none', null)], AT, 0);
  assert.equal(ring!.used, 70);
  assert.deepEqual(ring!.accounts!.map((a) => [a.name, a.current, a.week?.used ?? null, a.others.length]),
    [['studio@example.com', true, 70, 0], ['ada@example.com', false, 40, 0], ['none@example.com', false, null, 1]]);
  assert.equal(plain(ringWords(ring!)), 'Claude Code, studio@example.com: Weekly 70 %. Opens Statistics.');
  assert.deepEqual(foldLines([ring!]).map(plain), ['Claude Code · Weekly 70 %']);
  // The first account full: the ring goes to the second.
  assert.equal(footRings([account('claude', 'ada', 100), account('claude', 'studio', 30)], AT, 0)[0]!.accounts![0]!.name, 'studio@example.com');
  // With one account, even one the service named, nothing is grouped or named.
  const [one] = footRings([account('claude', 'ada', 40)], AT, 0);
  assert.equal(one!.accounts, undefined);
  assert.equal(plain(ringWords(one!)), 'Claude Code: Weekly 40 %. Opens Statistics.');
  // An agent whose accounts have no weekly figure has no ring.
  assert.deepEqual(footRings([account('claude', 'ada', null), account('claude', 'studio', null)], AT, 0), []);
  // Statistics lists the accounts in the card's order.
  assert.deepEqual(accountOrder([account('claude', 'ada', 40), account('claude', 'studio', 70)]).map((a) => a.account!.key), ['studio', 'ada']);
});

test('entries from more than one machine group by agent, then by account; one account read twice keeps the newer reading', () => {
  const grouped = byAgent([
    account('claude', 'ada', 40, {}, null, AT - HOUR),
    account('codex', 'x', 10),
    account('claude', 'studio', 70),
    account('claude', 'ada', 45, { current: true }, null, AT),
    agent('agy', [used('weekly', 'gemini-weekly', 12, null)]),
  ]);
  assert.deepEqual(grouped.map((g) => [g.agent, g.accounts.map((a) => a.account?.key ?? null)]), [['claude', ['ada', 'studio']], ['codex', ['x']], ['agy', [null]]]);
  const ada = grouped[0]!.accounts[0]!;
  assert.equal((ada.windows[0]!.state as { percent: number }).percent, 45, 'the newer reading wins');
  assert.equal(ada.current, true);
  // An older reading that comes later does not replace a newer one.
  const again = byAgent([account('claude', 'ada', 45, {}, null, AT), account('claude', 'ada', 40, {}, null, AT - HOUR)]);
  assert.equal((again[0]!.accounts[0]!.windows[0]!.state as { percent: number }).percent, 45);
  assert.deepEqual(byAgent(undefined), []);
});

// ——— Accounts on more than one machine ———

const far = (l: AgentLimits, from = 'WSL Ubuntu'): Placed => ({ ...l, from });

test('another machine joins only with a named account; this machine\'s entries stay as they are', () => {
  // A nameless figure from another machine belongs to nobody anyone can say: left out, never a second account.
  assert.deepEqual(byAgent([account('claude', 'ada', 40), far(agent('claude', [used('weekly', 'seven_day', 90, null)]))]).map((g) => g.accounts.length), [1]);
  assert.deepEqual(footRings([account('claude', 'ada', 40), far(agent('claude', [used('weekly', 'seven_day', 90, null)]))], AT, 0)[0]!.used, 40);
  // Nor does a named far account join where this machine's own entry names none: nobody can say they differ.
  assert.equal(byAgent([agent('claude', [used('weekly', 'seven_day', 40, null)]), far(account('claude', 'studio', 70))])[0]!.accounts.length, 1);
  // An agent read only on another machine, with its account named, shows.
  assert.equal(footRings([far(account('codex', 'x', 20, { current: true }))], AT, 0)[0]!.used, 20);
});

test('a far account joins and says where it is signed in; signed in here as well says only "signed in"', () => {
  const [ring] = footRings([account('claude', 'ada', 40, { current: true }), far(account('claude', 'studio', 70, { current: true }))], AT, 0);
  assert.deepEqual(ring!.accounts!.map((a) => [a.name, a.current, a.on, signedIn(a.current, a.on)]),
    [['studio@example.com', false, ['WSL Ubuntu'], 'signed in on WSL Ubuntu'], ['ada@example.com', true, [], 'signed in']]);
  // The same account signed in on both machines: "signed in", no place.
  const [both] = byAgent([account('claude', 'ada', 40, { current: true }), far(account('claude', 'ada', 41, { current: true }), 'build box'), account('claude', 'studio', 10)]);
  assert.deepEqual(both!.accounts.map((a) => [a.account!.key, a.current ?? false, a.on ?? []]), [['ada', true, []], ['studio', false, []]]);
});

test('one account read on two machines is one: the newer reading wins, and a machine that drops out takes its figures', () => {
  const older = account('claude', 'ada', 40, { current: true }, null, AT - HOUR), newer = far(account('claude', 'ada', 55, {}, null, AT));
  const [one] = byAgent([older, newer]);
  assert.equal(one!.accounts.length, 1);
  assert.equal((one!.accounts[0]!.windows[0]!.state as { percent: number }).percent, 55);
  assert.equal(one!.accounts[0]!.current, true, 'signed in here stays this machine\'s word');
  // One account from two machines is not grouped or named.
  const [ring] = footRings([older, newer], AT, 0);
  assert.equal(ring!.accounts, undefined);
  assert.equal(plain(ringWords(ring!)), 'Claude Code: Weekly 55 %. Opens Statistics.');
  // Two accounts while both machines answer; one, ungrouped, once the far one is gone.
  const studio = far(account('claude', 'studio', 70));
  assert.equal(footRings([older, studio], AT, 0)[0]!.accounts!.length, 2);
  assert.equal(footRings([older], AT, 0)[0]!.accounts, undefined);
});

test('one account on two machines joins window by window: the newer reading of each wins, a window one machine knows stays', () => {
  const here = { ...agent('claude', [{ ...used('weekly', 'seven_day', 40, null), read: AT - HOUR }, used('model', 'Fable', 31, null)]), account: { key: 'ada', name: 'ada@example.com' }, current: true };
  const there = far({ ...agent('claude', [{ ...used('weekly', 'seven_day', 55, null), read: AT }, used('five_hour', 'five_hour', 20, null)]), account: { key: 'ada', name: 'ada@example.com' } });
  const [one] = byAgent([here, there]);
  assert.deepEqual(one!.accounts[0]!.windows.map((w) => [w.name, (w.state as { percent: number }).percent]), [['seven_day', 55], ['Fable', 31], ['five_hour', 20]]);
  const [ring] = footRings([here, there], AT, 0);
  assert.equal(ring!.accounts, undefined, 'one account: not grouped');
  assert.deepEqual([ring!.week.used, ...ring!.others.map((o) => o.label)], [55, 'Five hours', 'Fable']);
});

test('the split into this device and elsewhere stays only where this machine\'s own reading won', () => {
  const key = { key: 'ada', name: 'ada@example.com' };
  const here = { ...agent('claude', [{ ...used('weekly', 'seven_day', 40, null), read: AT - HOUR, elsewhere: 10 }, { ...used('five_hour', 'five_hour', 30, null), read: AT, elsewhere: 12 }]), account: key, current: true };
  const there = far({ ...agent('claude', [{ ...used('weekly', 'seven_day', 55, null), read: AT, elsewhere: 5 }, { ...used('five_hour', 'five_hour', 25, null), read: AT - HOUR, elsewhere: 3 }]), account: key });
  const [ring] = footRings([here, there], AT, 0);
  // The week came from the other machine: its share, no split. The five hours are this machine's: split as read here.
  assert.deepEqual([ring!.week.used, ring!.week.here, ring!.week.elsewhere], [55, undefined, undefined]);
  assert.deepEqual([ring!.others[0]!.used, ring!.others[0]!.here, ring!.others[0]!.elsewhere], [30, 18, 12]);
});

test('an account with no known figure holds no ring and makes no group', () => {
  const empty = { ...agent('claude', []), account: { key: 'new', name: 'new@example.com' }, current: true };
  // The account signed in now, before its first reading, beside one with figures: one account known, so no grouping.
  const [ring] = footRings([empty, account('claude', 'ada', 40)], AT, 0);
  assert.equal(ring!.used, 40);
  assert.equal(ring!.accounts, undefined);
  // Its agent's only entry, with nothing known: no ring.
  assert.deepEqual(footRings([empty], AT, 0), []);
  assert.deepEqual(footRings([agent('codex', [])], AT, 0), []);
});

test('a far machine cannot overwrite local readings with a future timestamp, spoof bad account names, or exceed count and length bounds', () => {
  // Future timestamp from a far machine does not overwrite this computer's reading at AT.
  const local = account('claude', 'ada', 40, { current: true }, null, AT);
  const future = far(account('claude', 'ada', 99, {}, null, AT + 365 * DAY));
  const [ring] = footRings([local, future], AT, 0);
  assert.equal(ring!.used, 40);
  assert.equal(ring!.accounts, undefined);

  // Small clock skew (e.g. +2 min) from a far machine is clamped to now so it cannot beat local AT.
  const skewed = far(account('claude', 'ada', 88, {}, null, AT + 2 * MINUTE));
  const [skewRing] = footRings([local, skewed], AT, 0);
  assert.equal(skewRing!.used, 40);

  // Bad account names (bidi override, newline, whitespace, control char) from a far machine are refused.
  const badNames = [
    'evil\u202emoc.elpmaxe@a',
    'bad\nline@example.com',
    'with space@example.com',
    'esc\x1b[31m@example.com',
    'a'.repeat(321) + '@example.com',
  ];
  for (const [i, name] of badNames.entries()) {
    const spoof = far({ ...account('claude', `bad${i}`, 95), account: { key: `bad${i}`, name } });
    const [r] = footRings([local, spoof], AT, 0);
    assert.equal(r!.accounts, undefined, `expected bad account name refused: ${JSON.stringify(name)}`);
  }

  // Far machine flooding many accounts, many windows, and huge names is bounded.
  const flood = Array.from({ length: 40 }, (_, i) =>
    far({
      ...agent('claude', Array.from({ length: 30 }, (_, j) => ({
        ...used('model', `m${j}_\u202e${'x'.repeat(200)}`, 10 + (j % 50), null),
        read: AT,
      }))),
      account: { key: `k${i}`, name: `u${i}@example.com` },
    }, 'flood-box'),
  );
  const grouped = byAgent([local, ...flood], AT);
  const claude = grouped.find((g) => g.agent === 'claude')!;
  assert.ok(claude.accounts.length <= 17, `accounts should be bounded, got ${claude.accounts.length}`);
  for (const acc of claude.accounts) {
    assert.ok(acc.windows.length <= 16, `windows should be bounded, got ${acc.windows.length}`);
    for (const w of acc.windows) {
      assert.ok(w.name.length <= 64, `window name too long: ${w.name.length}`);
      assert.ok(!/[\p{Cc}\p{Cf}]/u.test(w.name), `control/format char left in window name`);
    }
  }

  // sessionWeekly also ignores bad or future-only remote entries so a single account is not exposed.
  assert.deepEqual(
    sessionWeekly('claude', [local], [far({ ...account('claude', 'other', 80, {}, null, AT + 365 * DAY) })], AT),
    { percent: 40, account: undefined },
  );
  assert.deepEqual(
    sessionWeekly('claude', [local], [far({ ...account('claude', 'other', 80), account: { key: 'other', name: 'bad\u202e@example.com' } })], AT),
    { percent: 40, account: undefined },
  );
});

test('sandboxes are excluded from far machine limit queries', () => {
  const envs = [
    { id: 'ssh-1', name: 'build-box', sandbox: false },
    { id: 'sb-1', name: 'sandbox-a1b2c3', sandbox: true },
    { id: 'wsl-1', name: 'Ubuntu' },
  ];
  assert.deepEqual(
    selectFarMachines(envs, 'local', 'local', () => true),
    [{ target: 'ssh-1', name: 'build-box' }, { target: 'wsl-1', name: 'Ubuntu' }],
  );
  assert.deepEqual(
    selectFarMachines(envs, 'ssh-1', 'local', () => true),
    [{ target: 'local', name: 'this computer' }, { target: 'wsl-1', name: 'Ubuntu' }],
  );
});