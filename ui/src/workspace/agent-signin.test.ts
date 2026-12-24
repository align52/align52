import assert from 'node:assert/strict';
import test from 'node:test';
import { isSignInTerminal, offersSignIn, signInArgv, signInCommand, signInStage, signInStrip, signInWaits, signInWords } from './agent-signin.ts';

const out = { supported: true, installed: true, command_fails: null, checks: true, signed_in: false };
const ssh = { hop: 'ssh', sandbox: false };

test('an agent named after what every object has gets no offer and no command', () => {
  for (const agent of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(offersSignIn(agent, out, ssh), false, agent);
    assert.equal(signInCommand(agent), undefined, agent);
    assert.equal(signInArgv(agent), undefined, agent);
  }
});

test('the sign-in is offered only where the agent is there, runs, and says it is not signed in', () => {
  assert.equal(offersSignIn('claude', out, ssh), true);
  assert.equal(offersSignIn('codex', out, { hop: 'wsl', sandbox: false }), true);
  // Signed in, or it could not be told: nothing is offered.
  assert.equal(offersSignIn('claude', { ...out, signed_in: true }, ssh), false);
  assert.equal(offersSignIn('claude', { ...out, signed_in: null }, ssh), false);
  assert.equal(offersSignIn('claude', { ...out, checks: false }, ssh), false);
  // Not there, not running there, or started with a command of the person's that fails: the set-up's business.
  assert.equal(offersSignIn('claude', { ...out, installed: false }, ssh), false);
  assert.equal(offersSignIn('claude', { ...out, supported: false }, ssh), false);
  assert.equal(offersSignIn('claude', { ...out, command_fails: 'No program claude.' }, ssh), false);
  assert.equal(offersSignIn('claude', undefined, ssh), false);
  // A sandbox, a person's own container, this computer: never.
  assert.equal(offersSignIn('claude', out, { hop: 'ssh', sandbox: true }), false);
  assert.equal(offersSignIn('claude', out, { hop: 'docker', sandbox: false }), false);
  assert.equal(offersSignIn('claude', out, { hop: undefined, sandbox: false }), false);
  // An agent that signs in when it starts, or one Align52 has no command for.
  assert.equal(offersSignIn('pi', out, ssh), false);
  assert.equal(offersSignIn('agy', out, ssh), false);
  assert.equal(offersSignIn('fixture', out, ssh), false);
});

test('the terminal runs the agent’s own sign-in command and carries no secret', () => {
  assert.equal(signInCommand('claude'), 'claude auth login');
  assert.equal(signInCommand('codex'), 'codex login');
  const google = signInArgv('agy', true)!;
  assert.ok(google[2]?.endsWith('exec agy login --no-browser'));
  assert.ok(isSignInTerminal({ argv: google, project_id: null }));
  assert.equal(isSignInTerminal({ argv: google, project_id: 'p' }), false);
  assert.equal(signInArgv('agy'), undefined);
  const device = signInArgv('codex', true)!;
  assert.ok(device[2]?.endsWith('exec codex login --device-auth'));
  assert.ok(isSignInTerminal({ argv: device, project_id: null }));
  assert.ok(isSignInTerminal({ argv: signInArgv('codex')!, project_id: null }));
  assert.equal(signInCommand('opencode'), 'opencode auth login');
  assert.equal(signInArgv('pi'), undefined);
  const argv = signInArgv('claude')!;
  const script = argv[2] ?? '';
  assert.deepEqual(argv.slice(0, 2), ['sh', '-c']);
  assert.equal(argv.length, 3);
  assert.ok(script.startsWith('cd "$HOME" || exit 1; printf \'$ %s\\n\' \'claude auth login\';'), script);
  assert.ok(script.endsWith('; exec claude auth login'), script);
  assert.ok(script.includes('PATH="$PATH:$HOME/.local/bin:$HOME/.opencode/bin"'), script);
  // Nothing in it sets an opener, a token or a key: the environment's terminals have the opener already.
  assert.ok(!/BROWSER|TOKEN|KEY|https?:/i.test(script), script);
});

test('the strip says what the key does, where the sign-in is kept and who can use it', () => {
  const offer = signInStrip(undefined, 'Claude Code', 'build-box');
  assert.deepEqual(offer, {
    tone: 'asks',
    title: 'Claude Code is not signed in on build-box',
    sub: 'Then kept on build-box, for programs that run as you and its administrators.',
    keys: ['sign-in'],
    waits: true,
    closes: true,
  });
  assert.equal(signInWords.key('build-box'), 'Sign in on build-box');
  // The whole sentence, with the machine's administrators, is the key's hint; the line under the title stays short.
  assert.equal(signInWords.keyHint('Claude Code', 'build-box'), 'Runs Claude Code’s own sign-in command in a new tab on build-box, and opens its page in your browser here. The sign-in is then kept on build-box, where every program that runs as you, and that machine’s administrators, can use it.');
  assert.ok(offer.sub.length <= 80, offer.sub);
  const signing = signInStrip({ phase: 'signing' }, 'Claude Code', 'build-box');
  assert.equal(signing.title, 'Signing in to Claude Code on build-box');
  assert.deepEqual(signing.keys, ['stop']);
  assert.equal(signing.closes, false);
  assert.equal(signing.sub, 'Finish in your browser. Its last page answers the agent on build-box, and this leaves by itself.');
  // Its page opened and its answer is not carried back (port in use here, or four other pages wait there): the line
  // claims no answer, it asks for the code.
  const pastes = signInStrip({ phase: 'signing', pastes: true }, 'Claude Code', 'build-box');
  assert.equal(pastes.sub, 'Finish in your browser, then paste the code its last page shows into the sign-in tab.');
  assert.deepEqual(pastes.keys, ['stop']);
  // The offer, a running sign-in (the person started it) and an unfinished one wait; while it runs, the line of the page
  // it opened shows in its place (strips.ts `behind`).
  assert.equal(signing.waits, true);
  assert.equal(signInWaits({ phase: 'signing' }), true);
  assert.equal(signInWaits(undefined), true);
  assert.equal(signInWaits({ phase: 'ended' }), true);
  assert.equal(signInWaits({ phase: 'signed-in' }), false);
  // Each state of each sign-in is a stage of its own at the foot, so a line that comes back counts as new.
  assert.equal(signInStage(undefined), 'offer');
  assert.ok(signInStage({ terminal: 'x1', phase: 'signing' }) !== signInStage({ terminal: 'x1', phase: 'ended' }));
  assert.ok(signInStage({ terminal: 'x1', phase: 'ended' }) !== signInStage({ terminal: 'x2', phase: 'ended' }));
  const done = signInStrip({ phase: 'signed-in' }, 'Claude Code', 'build-box');
  assert.equal(done.title, 'Claude Code is signed in on build-box');
  assert.equal(done.waits, false, 'a line that only tells leaves by itself');
  assert.equal(done.sub, 'Kept on build-box, for programs that run as you and its administrators.');
  const late = signInStrip({ phase: 'timed-out' }, 'Claude Code', 'build-box');
  assert.equal(late.title, 'Claude Code is not signed in on build-box');
  assert.ok(/did not answer in ten minutes/.test(late.sub), late.sub);
  assert.deepEqual(late.keys, ['again']);
  const ended = signInStrip({ phase: 'ended' }, 'Codex', 'build-box');
  assert.ok(/Codex still says it is not signed in/.test(ended.sub), ended.sub);
});

test('sign-in commands change to $HOME before executing', () => {
  for (const agent of ['claude', 'codex', 'opencode']) {
    const argv = signInArgv(agent)!;
    const script = argv[2] ?? '';
    const cd = script.indexOf('cd "$HOME"');
    const exec = script.indexOf('exec ');
    assert.ok(cd >= 0 && cd < exec, `${agent}: ${script}`);
  }
});
