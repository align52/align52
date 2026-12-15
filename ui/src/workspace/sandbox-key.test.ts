import assert from 'node:assert/strict';
import test from 'node:test';
import { KEEP, NAME, REMOVE, USES_KEY, considerKeyThrough, keyCore, keyFootLine, keyHint, keyMark, keyStrips, keyThrough, noteKeyThrough, noteSignInBusy, noteSignInKept, usesKey } from './sandbox-key.ts';
import { SIGNIN_KEPT, SIGNIN_REMOVE, signInBusyLine, signInHint, signInKeptLine, signInRow, signInRows } from './sandbox-signin.ts';
import { askWords } from './sandbox-ask.ts';

test('a start uses the kept key only when its line was shown before it, on the sheet and on the ask alike', () => {
  // Before this computer's core answered that a key is kept, or while it was away, the page holds none: neither the
  // sheet nor the ask shows the line, and the start carries no mark, so the host hands no key.
  const before = usesKey('claude', 'providers', false);
  assert.equal(before, false);
  assert.deepEqual(keyMark(before), {});
  assert.ok(!askWords('Claude Code', 'web-shop', 'providers', before).sub.includes(USES_KEY));
  // Once it answered: the line shows, and the start sent from there carries the mark.
  const after = usesKey('claude', 'providers', true);
  assert.equal(after, true);
  assert.deepEqual(keyMark(after), { use_key: true });
  assert.ok(askWords('Claude Code', 'web-shop', 'providers', after).sub.includes(USES_KEY));
  // Where no line is shown, no mark, whatever is kept.
  for (const [agent, network] of [['codex', 'providers'], ['claude', 'none']] as const) {
    assert.deepEqual(keyMark(usesKey(agent, network, true)), {});
  }
});

test('the key for sandboxes says who can spend it, that its owner pays without a limit, and what removing it does', () => {
  const offered = keyHint(false);
  assert.equal(offered, 'Every program in a sandbox here can then use it for model calls, billed to you without a limit; none can read it.');
  const kept = keyHint(true);
  assert.ok(/^Every program in a sandbox here can use it for model calls, billed to you without a limit\./.test(kept));
  assert.ok(/Removing it takes it from new sandboxes, not running ones\.$/.test(kept));
  assert.equal(KEEP, 'Keep for sandboxes');
  assert.equal(REMOVE, 'Remove key');
  assert.equal(NAME, 'Anthropic API key for sandboxes');
});

test('a sandbox on the key is told so once its pane shows, and only for the provider the route serves', () => {
  assert.equal(keyThrough('openai'), undefined);
  assert.deepEqual(keyThrough('anthropic'), {
    title: 'Uses your Anthropic API key',
    sub: 'Every program in this sandbox can use it for model calls, billed to you without a limit; none can read it.',
  });
  // Nothing before its pane shows, and nothing for a sandbox without the key.
  noteKeyThrough('sandbox-1', 'anthropic');
  noteKeyThrough('sandbox-2', null);
  assert.equal(keyFootLine('sandbox-1'), undefined);
  considerKeyThrough('sandbox-2');
  assert.equal(keyFootLine('sandbox-2'), undefined);
  considerKeyThrough('sandbox-1');
  assert.deepEqual(keyFootLine('sandbox-1'), { key: 'key:sandbox-1', waits: false });
  // Told once: it only tells, and leaves when the person types.
  keyStrips.dropWhere(() => true);
  considerKeyThrough('sandbox-1');
  assert.equal(keyFootLine('sandbox-1'), undefined);
});

test('a sandbox is said to use the key before its start only when the host would give it the key', () => {
  assert.equal(USES_KEY, 'Uses your Anthropic API key through Align52');
  assert.equal(usesKey('claude', 'providers', true), true);
  assert.equal(usesKey('claude', 'full', true), true);
  assert.equal(usesKey('claude', 'none', true), false);
  assert.equal(usesKey('claude', undefined, true), false);
  assert.equal(usesKey('codex', 'providers', true), false);
  assert.equal(usesKey('claude', 'providers', false), false);
});

test('a window showing an environment sends the key only to this computer’s own core, and nowhere while it is not reached', () => {
  const LOCAL = 'local', ENV = 'env-1';
  const sent: string[] = [];
  const core = (name: string) => ({ call: (what: string) => (sent.push(`${name}:${what}`), Promise.resolve(true)) });
  const cores = new Map([[LOCAL, core('local')], [ENV, core('env')]]);
  // The window shows the environment: its core is the one bound to the page, and it is reached.
  const client = (t: string) => cores.get(t);
  const reached = new Set([LOCAL, ENV]);
  for (const what of ['sandbox_key.keep', 'sandbox_key.remove', 'sandbox_key.stored']) {
    void keyCore(client, (t) => reached.has(t), LOCAL)?.call(what);
  }
  assert.deepEqual(sent, ['local:sandbox_key.keep', 'local:sandbox_key.remove', 'local:sandbox_key.stored']);
  // This computer's core not reached: nothing is sent at all, never to the environment's instead.
  reached.delete(LOCAL);
  assert.equal(keyCore(client, (t) => reached.has(t), LOCAL), undefined);
  assert.equal(sent.length, 3);
});

test('a sandbox whose start made its agent’s sign-in place says once that a sign-in made there stays, and how to end it', () => {
  noteSignInKept('sb-signin', 'Claude Code');
  considerKeyThrough('sb-signin');
  const line = keyStrips.shown('sb-signin')?.value;
  assert.deepEqual(line, signInKeptLine('Claude Code'));
  assert.equal(line?.title, 'Claude Code keeps its sign-in for your sandboxes');
  assert.equal(line?.sub, 'Sign in here once. Programs in your sandboxes can read it. Settings › Agents removes it.');
  // Once only: the pane showing again tells nothing more.
  keyStrips.dropWhere(() => true);
  considerKeyThrough('sb-signin');
  assert.equal(keyStrips.shown('sb-signin'), undefined);
  // Nothing noted, nothing told.
  noteSignInKept('sb-none', null);
  considerKeyThrough('sb-none');
  assert.equal(keyStrips.shown('sb-none'), undefined);
});

test('a sandbox that uses the kept key never also says its sign-in is kept: the key goes first, as the sheet said', () => {
  noteKeyThrough('sb-both', 'anthropic');
  noteSignInKept('sb-both', 'Claude Code');
  considerKeyThrough('sb-both');
  assert.deepEqual(keyStrips.shown('sb-both')?.value, keyThrough('anthropic'));
  keyStrips.dropWhere(() => true);
  considerKeyThrough('sb-both');
  assert.equal(keyStrips.shown('sb-both'), undefined);
});

test('a kept sign-in in Settings says what it is, who can read it, and what removing it does and does not do', () => {
  const claude = { agent: 'claude', name: 'Claude Code', runtime: 'docker' };
  assert.equal(signInRow(claude.name), 'Claude Code sign-in');
  assert.equal(SIGNIN_KEPT, 'Kept for every sandbox');
  assert.equal(SIGNIN_REMOVE, 'Remove from sandboxes');
  assert.equal(signInHint(claude), 'Every program in a sandbox here can read it and replace it: the next sandbox’s Claude Code works on whatever sign-in is there. Signing out of Claude Code in a sandbox removes it for every sandbox. Removing it makes the next sandbox ask Claude Code to sign in again; open sandboxes must end first. It does not end the sign-in at Anthropic.');
  // Signing out differs by agent, and each row says only its own agent's.
  const codex = signInHint({ agent: 'codex', name: 'Codex', runtime: 'docker' });
  assert.ok(codex.includes(' Signing out of Codex in a sandbox does not remove it; Remove from sandboxes does. '));
  assert.ok(!codex.includes('Claude Code') && !signInHint(claude).includes('Codex'));
  assert.ok(codex.endsWith('It does not end the sign-in at OpenAI.'));
  // One row per agent, whichever runtimes keep one.
  assert.deepEqual(signInRows([claude, { ...claude, runtime: 'podman' }]).map((k) => k.runtime), ['docker']);
  assert.deepEqual(signInRows([]), []);
});

test('a sandbox that started while another project’s sandbox had the kept sign-in open says once that its sign-in is its own', () => {
  noteSignInBusy('sb-busy', 'Codex');
  considerKeyThrough('sb-busy');
  assert.deepEqual(keyStrips.shown('sb-busy')?.value, signInBusyLine('Codex'));
  assert.equal(signInBusyLine('Codex').title, 'Codex signs in for this sandbox only');
  // True for every cause of doing without it: another project's sandbox, a container of no project, a runtime that
  // could not say.
  assert.equal(signInBusyLine('Codex').sub, 'Another container has the kept sign-in open, or Align52 could not check that none has.');
  keyStrips.dropWhere(() => true);
  considerKeyThrough('sb-busy');
  assert.equal(keyStrips.shown('sb-busy'), undefined);
  // The key goes first here too.
  noteKeyThrough('sb-busy-key', 'anthropic');
  noteSignInBusy('sb-busy-key', 'Claude Code');
  considerKeyThrough('sb-busy-key');
  assert.deepEqual(keyStrips.shown('sb-busy-key')?.value, keyThrough('anthropic'));
  keyStrips.dropWhere(() => true);
  // A place that could not be given to this sandbox's user, in time or at all, points to where it can be removed.
  noteSignInBusy('sb-unready', 'Claude Code', 'unready');
  considerKeyThrough('sb-unready');
  assert.deepEqual(keyStrips.shown('sb-unready')?.value, signInBusyLine('Claude Code', 'unready'));
  assert.equal(signInBusyLine('Claude Code', 'unready').sub, 'Align52 could not prepare the kept sign-in. If this happens again, remove it in Settings › Agents.');
  keyStrips.dropWhere(() => true);
});
