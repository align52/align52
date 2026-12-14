import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentSetupOffer } from '../client.ts';
import { failureSentence, offersSetup, setupReason, setupStopped, setupStrip, setupWords } from './agent-setup.ts';

const REFUSAL = 'Align52 gives an installer no administrator rights.';
const claude: AgentSetupOffer = {
  agent: 'claude',
  name: 'Claude Code',
  command: 'curl -fsSL https://claude.ai/install.sh | bash',
  argv: ['sh', '-c', 'made-up script'],
  refusal: REFUSAL,
};
const missing = { installed: false, supported: true, command_fails: null };
const there = { installed: true, supported: true, command_fails: null };

test('a set-up is offered only where this computer has an installer and the agent is simply not there', () => {
  assert.equal(offersSetup(missing, claude), true);
  // No installer from this computer: a container, a sandbox, a shared machine, an agent with none.
  assert.equal(offersSetup(missing, null), false);
  assert.equal(offersSetup(missing, undefined), false);
  // The agent is there: nothing to install, whatever else keeps it from running.
  assert.equal(offersSetup(there, claude), false);
  assert.equal(offersSetup({ ...there, command_fails: 'Claude Code cannot start on this machine.' }, claude), false);
  // The person starts it with a command of their own that fails, or it does not run there at all.
  assert.equal(offersSetup({ ...missing, command_fails: 'Align52 finds no program named devbox for the command of Claude Code' }, claude), false);
  assert.equal(offersSetup({ ...missing, supported: false }, claude), false);
  // An environment that says nothing of the agent is offered nothing.
  assert.equal(offersSetup(undefined, claude), false);
});

test('the offer and the installing state say the mockup’s words, with the names in them', () => {
  assert.equal(setupWords.missing('Claude Code', 'build-box'), 'Claude Code is not on build-box yet');
  assert.equal(setupWords.setUp, 'Set up');
  assert.equal(setupWords.show, 'Show what will run');
  assert.equal(setupWords.terminal, 'Do it in a terminal instead');
  assert.equal(setupWords.terminalTitle('build-box'), 'Opens a shell on build-box. Nothing is run for you.');
  assert.equal(setupWords.installing('Claude Code', 'build-box'), 'Installing Claude Code on build-box');
  assert.equal(setupWords.shell('build-box'), 'Open a shell on build-box');
});

test('a failed install says one sentence with the agent, the environment and the reason', () => {
  const full = setupReason(claude, 'build-box', {
    state: 'exited',
    exit: 1,
    lines: ['Setting up Claude Code…', 'Error: no space left on device, writing ~/.local/share/claude'],
  });
  assert.equal(full, 'the disk on build-box is full');
  assert.equal(failureSentence('Claude Code', 'build-box', full!), 'Claude Code was not installed on build-box: the disk on build-box is full.');
  assert.equal(setupWords.failed('Claude Code', 'build-box'), 'Claude Code was not installed on build-box');
  assert.equal(setupWords.failedMeans(full!), 'The installer stopped: the disk on build-box is full. Its last lines are above. Align52 changed nothing else there.');
  // A reason that already names the installer is not said twice.
  assert.equal(setupWords.failedMeans('the installer ended with exit code 3'),
    'The installer ended with exit code 3. Its last lines are above. Align52 changed nothing else there.');
});

test('the strip under the installer has one way on in each state', () => {
  const at = (phase: 'installing' | 'checking' | 'failed', reason?: string) => setupStrip({ phase, reason, offer: claude }, 'build-box');
  assert.deepEqual(at('installing'), {
    title: 'Installing Claude Code on build-box',
    means: 'The maker’s own installer, running as you. Its lines are above.',
    failed: false,
    keys: ['stop'],
  });
  // Looking for the agent again asks nothing and offers nothing: it is short, and the agent starts or the failure follows.
  assert.deepEqual(at('checking'), { title: 'Looking for Claude Code on build-box', means: null, failed: false, keys: [] });
  assert.deepEqual(at('failed', 'the disk on build-box is full'), {
    title: 'Claude Code was not installed on build-box',
    means: 'The installer stopped: the disk on build-box is full. Its last lines are above. Align52 changed nothing else there.',
    failed: true,
    keys: ['again', 'shell'],
  });
  assert.equal(setupWords.again, 'Try again');
  assert.equal(setupWords.stop, 'Stop');
  // A failure is never without its reason.
  assert.ok(at('failed').means!.startsWith('The installer ended before Align52 could read why.'));
});

test('the offer says what setting up does and, behind its disclosure, what runs', () => {
  assert.equal(setupWords.does, 'Setting it up installs it.');
  assert.equal(setupWords.runs, 'The maker’s own installer. Runs as you. No administrator rights.');
  assert.equal(setupWords.tab('Claude Code'), 'Set up Claude Code');
});

test('an installer that asks for administrator rights has failed, with that as the reason', () => {
  const asked = 'the installer asked for administrator rights, and Align52 runs it without them';
  assert.equal(setupReason(claude, 'Ubuntu', { state: 'exited', exit: 77, lines: ['Installing xz', REFUSAL] }), asked);
  // Also when the installer went on and ended well: it did not get what it asked for.
  assert.equal(setupReason(claude, 'Ubuntu', { state: 'exited', exit: 0, lines: [REFUSAL, 'done'], found: missing }), asked);
  // An agent that is there and runs is no failure, whatever was printed on the way.
  assert.equal(setupReason(claude, 'Ubuntu', { state: 'exited', exit: 0, lines: [REFUSAL, 'installed'], found: there }), null);
});

test('each way an install ends has its reason', () => {
  const reason = (end: Parameters<typeof setupReason>[2]) => setupReason(claude, 'build-box', end);
  assert.equal(reason({ state: 'exited', exit: 0, lines: ['Claude Code 2.1.346 is installed.'], found: there }), null);
  assert.equal(reason({ state: 'exited', exit: 127, lines: ['sh: 1: curl: not found'] }), 'the installer needs curl, which build-box does not have');
  assert.equal(reason({ state: 'exited', exit: 127, lines: ['sh: bash: command not found'] }), 'the installer needs bash, which build-box does not have');
  assert.equal(reason({ state: 'exited', exit: 0, lines: ['curl: (6) Could not resolve host: claude.ai'], found: missing }),
    'the installer’s address could not be reached from build-box');
  assert.equal(reason({ state: 'exited', exit: 3, lines: ['something else'] }), 'the installer ended with exit code 3');
  assert.equal(reason({ state: 'lost', exit: null, lines: [] }), 'the connection to build-box ended before the installer finished');
  // A pipe into a shell ends well when the download printed nothing: the agent is looked for, and is not there.
  assert.equal(reason({ state: 'exited', exit: 0, lines: [], found: missing }),
    'the installer ended without an error, but Claude Code is still not on build-box');
  assert.equal(reason({ state: 'exited', exit: 0, lines: [], found: { ...there, command_fails: 'Claude Code cannot start on this machine.' } }),
    'the installer ended without an error, but Claude Code cannot start on build-box');
  // Every reason is a clause that begins with “the” and has no full stop of its own.
  for (const end of [{ state: 'exited', exit: 1, lines: [] }, { state: 'lost', exit: null, lines: [] }] as const) {
    assert.ok(/^the .*[^.]$/.test(reason(end)!));
  }
});

test('an installer the person ended is stopped, not failed', () => {
  assert.equal(setupStopped({ state: 'exited', exit: 129 }), true);
  assert.equal(setupStopped({ state: 'exited', exit: 130 }), true);
  assert.equal(setupStopped({ state: 'exited', exit: null }), true);
  assert.equal(setupStopped({ state: 'exited', exit: 1 }), false);
  assert.equal(setupStopped({ state: 'exited', exit: 0 }), false);
  assert.equal(setupStopped({ state: 'lost', exit: null }), false);
});
