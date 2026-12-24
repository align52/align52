import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIGNIN_KEPT, SIGNIN_REMOVE, considerSignIn, noteSignInBusy, signInBusyLine, signInFootLine, signInHint,
  signInRow, signInRows, signInStrips,
  DEVICE_PAGE, googleSignInPage, deviceCode, deviceFailure, askedLine, keepsSignIn, menuSignInRows, menuSignInWords, notCarriedLine, noteSandboxSignIn, notSignedInForSandboxes,
  saidSandboxSignIn, takesCode, unreachedLine,
} from './sandbox-signin.ts';

test('only a complete Google sign-in line is sent for host validation', () => {
  const page = 'https://accounts.google.com/o/oauth2/auth?stand-in';
  assert.equal(googleSignInPage('  ' + page), undefined);
  assert.equal(googleSignInPage('  ' + page + '\r\n'), page);
  assert.equal(googleSignInPage(page.replace('com/', 'com.example/') + '\n'), undefined);
});

test('only a whole device prompt on the maker’s page yields a code', () => {
  const prompt = `   ${DEVICE_PAGE}\r\n\r\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\r\n   \x1b[94mTEST-ABCDE\x1b[0m\r\n`;
  assert.equal(deviceCode(prompt), 'TEST-ABCDE');
  assert.equal(deviceCode(prompt.slice(0, -2)), undefined);
  assert.equal(deviceCode(prompt.replace('openai.com', 'openai.com.example')), undefined);
  assert.equal(deviceCode(prompt.replace('TEST-ABCDE', 'arbitrary text')), undefined);
  assert.ok(deviceFailure('Error logging in: error sending request', false).includes('reach OpenAI'));
  assert.ok(deviceFailure('access denied', true).includes('refused'));
  assert.ok(deviceFailure('code expired', true).includes('expired'));
  assert.ok(!deviceFailure(prompt, true).includes('TEST'));
});

test('a sandbox whose start made its agent’s sign-in place says nothing of it in its pane: the menu said it', () => {
  noteSignInBusy('sb-signin', null);
  considerSignIn('sb-signin');
  assert.equal(signInFootLine('sb-signin'), undefined);
  assert.equal(signInStrips.shown('sb-signin'), undefined);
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
  considerSignIn('sb-busy');
  assert.deepEqual(signInStrips.shown('sb-busy')?.value, signInBusyLine('Codex'));
  assert.equal(signInBusyLine('Codex').title, 'Codex signs in for this sandbox only');
  // True for every cause of doing without it: another project's sandbox, a container of no project, a runtime that
  // could not say.
  assert.equal(signInBusyLine('Codex').sub, 'Another container has the kept sign-in open, or Align52 could not check that none has.');
  signInStrips.dropWhere(() => true);
  considerSignIn('sb-busy');
  assert.equal(signInStrips.shown('sb-busy'), undefined);
  // A place that could not be given to this sandbox's user, in time or at all, points to where it can be removed.
  noteSignInBusy('sb-unready', 'Claude Code', 'unready');
  considerSignIn('sb-unready');
  assert.deepEqual(signInStrips.shown('sb-unready')?.value, signInBusyLine('Claude Code', 'unready'));
  assert.equal(signInBusyLine('Claude Code', 'unready').sub, 'Align52 could not prepare the kept sign-in. If this happens again, remove it in Settings › Agents.');
  signInStrips.dropWhere(() => true);
});

/** A stand-in for the window's storage. */
const store = () => {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
};

test('the menu knows an agent is not signed in for sandboxes only from the place’s existence and the agent’s own word', () => {
  const kept = [{ agent: 'claude', name: 'Claude Code', runtime: 'docker' }];
  // Only agents that keep a sign-in for every sandbox; no runtime or no answer about places: nothing is known.
  assert.equal(keepsSignIn('opencode'), false);
  assert.equal(notSignedInForSandboxes('opencode', [], 'docker', undefined), false);
  assert.equal(notSignedInForSandboxes('claude', undefined, 'docker', undefined), false);
  assert.equal(notSignedInForSandboxes('claude', kept, null, undefined), false);
  // No place for it on the runtime sandboxes start on: not signed in, whatever was said before.
  assert.equal(notSignedInForSandboxes('codex', kept, 'docker', true), true);
  assert.equal(notSignedInForSandboxes('claude', kept, 'podman', true), true);
  // A place, and the agent last said in a sandbox it is not signed in: not signed in. Said nothing, or signed in: the
  // start key stays.
  const s = store();
  assert.equal(saidSandboxSignIn('claude', s), undefined);
  assert.equal(notSignedInForSandboxes('claude', kept, 'docker', saidSandboxSignIn('claude', s)), false);
  noteSandboxSignIn('claude', false, s);
  assert.equal(notSignedInForSandboxes('claude', kept, 'docker', saidSandboxSignIn('claude', s)), true);
  noteSandboxSignIn('claude', true, s);
  assert.equal(notSignedInForSandboxes('claude', kept, 'docker', saidSandboxSignIn('claude', s)), false);
  // An agent that keeps no sign-in for sandboxes leaves no record.
  noteSandboxSignIn('pi', false, s);
  assert.equal(saidSandboxSignIn('pi', s), undefined);
});

test('the menu’s sign-in says what the person allows, true for a kept sign-in and for one this sandbox alone keeps', () => {
  assert.deepEqual(menuSignInRows(false), [
    ['Request', 'Unverified program in the sandbox'],
    ['Sign-in', SIGNIN_KEPT],
    ['Read or edit', 'Any program in those sandboxes'],
  ]);
  assert.equal(SIGNIN_KEPT, 'Kept for every sandbox');
  assert.deepEqual(menuSignInRows(true).map(([, v]) => v), ['Unverified program in the sandbox', 'Kept for this sandbox only', 'Any program in this sandbox']);
  const w = menuSignInWords;
  assert.equal(w.key('Claude Code'), 'Sign in to Claude Code for sandboxes');
  assert.equal(w.open('claude.ai'), 'Open claude.ai in browser');
  assert.equal(w.starting('Claude Code', true), 'Starting Claude Code and sending prompt');
  assert.equal(w.starting('Codex', false), 'Starting Codex');
});

test('only the agent whose own sign-in takes a typed code is offered Paste code', () => {
  assert.equal(takesCode('claude'), true);
  assert.equal(takesCode('agy'), true);
  assert.equal(keepsSignIn('agy'), true);
  const google = { agent: 'agy', name: 'Antigravity', runtime: 'docker' };
  assert.ok(signInHint(google).endsWith('at Google.'));
  assert.equal(notSignedInForSandboxes('agy', [], 'docker', undefined), true);
  assert.equal(notSignedInForSandboxes('agy', [google], 'docker', true), false);
  assert.equal(takesCode('codex'), false);
  assert.equal(takesCode('opencode'), false);
});

test('every reason the browser’s answer did not reach the sign-in is one short line', () => {
  const lines = [
    ...(['nothing', 'other', 'unknown', 'silent', 'lost', undefined] as const).map((why) => unreachedLine(why)),
    notCarriedLine({ port: 54545, taken: true }), notCarriedLine({ port: 54545, taken: false, many: true }),
    notCarriedLine({ port: 54545, taken: false, elsewhere: true }), notCarriedLine({ port: 54545, taken: false, closing: true }),
    notCarriedLine({ port: 54545, taken: false, sandbox: true }), notCarriedLine({ port: 54545, taken: false }),
    askedLine({ target: 't', terminal: 'x', kind: 'asks', ask: 'a', offline: 'Claude Code' }, 'Claude Code')!,
    askedLine({ target: 't', terminal: 'x', kind: 'asks', ask: 'a', why: 'port', port: 54545, signin: 'Claude Code' }, 'Claude Code')!,
    askedLine({ target: 't', terminal: 'x', kind: 'asks', ask: 'a', withheld: true }, 'Claude Code')!,
    askedLine({ target: 't', terminal: 'x', kind: 'held', failed: true }, 'Claude Code')!,
    menuSignInWords.noAnswer, menuSignInWords.didNot('Claude Code'),
  ];
  for (const line of lines) assert.ok(line && line.length <= 52 && !line.includes('\n') && !line.endsWith('.'), line);
  assert.equal(unreachedLine('lost'), 'The connection to the sandbox ended');
  // The agent's own sign-in page, asked for in the sandbox: the menu's key opens it.
  assert.equal(askedLine({ target: 't', terminal: 'x', kind: 'asks', ask: 'a', why: 'sandbox', signin: 'Claude Code' }, 'Claude Code'), undefined);
});
