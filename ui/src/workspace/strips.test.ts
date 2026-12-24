import assert from 'node:assert/strict';
import test from 'node:test';
import { Strips, TELL_MS, footLine, holdsOffers, pageStrip, stripKey, type PageSaid } from './strips.ts';

function clock() {
  let at = 1000;
  return { now: () => at, pass: (ms: number) => { at += ms; } };
}

test('a strip that only tells leaves after six seconds or when the person types', () => {
  const c = clock();
  const strips = new Strips<string>(c.now);
  let changes = 0;
  strips.onchange = () => changes++;
  strips.tell('a', 'Opened github.com in your browser');
  assert.equal(strips.shown('a')?.value, 'Opened github.com in your browser');
  assert.equal(strips.waits('a'), false, 'a telling strip puts no sign on the row');
  c.pass(TELL_MS - 1);
  assert.ok(strips.shown('a'));
  c.pass(1);
  assert.equal(strips.shown('a'), undefined, 'gone at six seconds, even before the timer runs');
  strips.expire();
  assert.equal(strips.shown('a'), undefined);

  strips.tell('b', 'Not opened: http://192.168.1.20:8080');
  strips.typed('other');
  assert.ok(strips.shown('b'), 'typing in another session leaves it');
  const before = changes;
  strips.typed('b');
  assert.equal(strips.shown('b'), undefined);
  assert.ok(changes > before);
  strips.expire();
});

test('a strip that asks waits, closes to the row sign, and comes back from the row', () => {
  const c = clock();
  const strips = new Strips<string>(c.now);
  strips.ask('a', 'build-box asks to open github.com');
  c.pass(TELL_MS * 10);
  strips.typed('a');
  assert.equal(strips.shown('a')?.asks, true, 'neither time nor typing takes a question away');
  strips.close('a');
  assert.equal(strips.shown('a'), undefined, 'closed, it is gone from the pane');
  assert.equal(strips.waits('a'), true, 'and the row keeps its quiet sign');
  strips.reopen('a');
  assert.equal(strips.shown('a')?.value, 'build-box asks to open github.com');
  // A newer strip in the same session takes the place of the question.
  strips.tell('a', 'Opened example.com in your browser');
  assert.equal(strips.waits('a'), false);
  strips.ask('a', 'again');
  strips.dropWhere((value) => value === 'again');
  assert.equal(strips.waits('a'), false);
  strips.close('a');
  strips.expire();
});

const base: PageSaid = { target: 't1', terminal: 'x1', kind: 'opened', host: 'github.com', program: 'gh', environment: 'build-box', sandbox: false };

test('the words of a page strip are the mockup’s', () => {
  assert.deepEqual(pageStrip(base), {
    tone: 'done', title: 'Opened github.com in your browser', sub: 'A program asked for it in this session on build-box.',
    stop: { target: 't1', environment: 'build-box' },
  });
  assert.equal(pageStrip({ ...base, program: null })?.sub, 'A program asked for it in this session on build-box.');
  // The line beside “Open in my browser” names the environment and the host, never a self-reported program name.
  const behind = pageStrip({ ...base, kind: 'asks', why: 'behind', ask: 'q1' });
  assert.equal(behind?.title, 'A program on build-box wants to open github.com');
  assert.equal(behind?.sub, 'It asked while this session was not in front. Nothing was opened.');
  assert.equal(behind?.ask, 'q1');
  assert.equal(behind?.host, 'github.com');
  assert.equal(pageStrip({ ...base, kind: 'asks', why: 'sandbox', ask: 'q2' })?.sub, 'It asked in a sandbox, which never opens a page by itself. Nothing was opened.');
  assert.equal(pageStrip({ ...base, kind: 'asks', why: 'off', ask: 'q3' })?.sub, 'It asked while opening pages from build-box is switched off. Nothing was opened.');
  const many = pageStrip({ ...base, program: null, kind: 'asks', why: 'many', ask: 'q4' });
  assert.equal(many?.title, 'A program on build-box wants to open github.com');
  assert.equal(many?.sub, 'It asked after too many pages already opened by themselves. Nothing was opened.');
  assert.equal(pageStrip({ ...base, kind: 'asks' }), undefined, 'a question without its key shows nothing');
  const held = pageStrip({ ...base, kind: 'held', host: '192.168.1.20:8080', not_https: true, local: true, address: 'http://192.168.1.20:8080' });
  assert.equal(held?.title, 'Not opened: http://192.168.1.20:8080');
  assert.equal(held?.sub, 'A program on build-box asked for it; it is not https and points into the local network.');
  assert.equal(held?.address, 'http://192.168.1.20:8080');
  assert.equal(held?.stop, undefined);
  assert.equal(pageStrip({ ...base, kind: 'settled' }), undefined);
  assert.equal(stripKey('t1', 'x1'), 't1/x1');
});

test('a page a sandbox asked for says, before and after its key, that its answer does not reach the sandbox, only when it has a return address', () => {
  const sandboxed: PageSaid = { ...base, environment: 'Sandbox 1', sandbox: true, kind: 'asks', why: 'sandbox', ask: 'q9' };
  // No return address: the words as they were.
  assert.equal(pageStrip(sandboxed)?.sub, 'It asked in a sandbox, which never opens a page by itself. Nothing was opened.');
  // A return address on the sandbox's own machine: before the key, what to do instead.
  const before = pageStrip({ ...sandboxed, withheld: true });
  assert.equal(before?.title, 'A program in Sandbox 1 wants to open github.com');
  assert.equal(before?.sub, 'Asked in a sandbox: its answer will not reach it. If the page shows a code, paste it into the session.');
  // After “Open in my browser”: the host carried nothing, and the strip stays until the person types.
  const after = pageStrip({ ...sandboxed, kind: 'opened', paste: { port: 8085, taken: false, sandbox: true } });
  assert.equal(after?.title, 'Opened github.com in your browser');
  assert.equal(after?.sub, 'Its answer does not reach the sandbox. If the page shows a code, paste it into the session.');
  assert.equal(after?.keep, true);
});

test('a coding agent’s own sign-in in a sandbox says, before and after its key, that its answer goes to a program in the sandbox, and nothing more', () => {
  // The host sends no program name for a sandbox; one that came anyway is never said.
  const asks: PageSaid = { ...base, host: 'claude.com', program: 'claude', environment: 'Sandbox 1', sandbox: true, kind: 'asks', why: 'sandbox', ask: 'q9', signin: 'Claude Code', logout: 'in claude.ai Settings › Account' };
  const before = pageStrip(asks);
  assert.equal(before?.title, 'A program in Sandbox 1 wants to open claude.com');
  assert.equal(before?.sub, 'The sign-in page of Claude Code: Align52 cannot tell Claude Code from another program in Sandbox 1.');
  assert.equal(before?.key, undefined);
  // Its hint says what the sign-in grants there, and where it ends.
  assert.equal(before?.keyHint, 'Opens claude.com in the browser on this computer. Align52 cannot tell Claude Code from another program in Sandbox 1: when you finish there, its answer goes to the program that asked, and any program there can use this sign-in until you log it out in claude.ai Settings › Account.');
  const codex = pageStrip({ ...asks, host: 'auth.openai.com', signin: 'Codex', logout: 'at OpenAI' });
  assert.ok(codex?.keyHint?.endsWith('any program there can use this sign-in until you log it out at OpenAI.'), codex?.keyHint);
  // After “Open in my browser”: carried; the line says where the answer goes and leaves by itself.
  const after = pageStrip({ ...asks, kind: 'opened', paste: null });
  assert.equal(after?.title, 'Opened claude.com in your browser');
  assert.equal(after?.sub, 'When you finish there, its answer goes to the program in Sandbox 1 that asked.');
  assert.equal(after?.keep, undefined);
  for (const strip of [before, after]) assert.ok(!JSON.stringify([strip?.title, strip?.sub, strip?.keyHint]).includes('claude on'), strip?.title);
  // Its port taken here: the family's line, as for any environment.
  const taken = pageStrip({ ...asks, kind: 'opened', paste: { port: 54545, taken: true } });
  assert.equal(taken?.sub, 'Its answer does not reach Sandbox 1: another program on this computer holds port 54545 and gets it. If the page shows a code, paste it into the session.');
  // Its port waits for another sign-in: the key's hint says the answer comes back to the sandbox and keeps the warning.
  const port = pageStrip({ ...asks, why: 'port', port: 54545, holder: 'build-box', own: false });
  assert.ok(
    port?.keyHint?.includes('and its answer comes back to Sandbox 1. If that sign-in’s page is still open in your browser, finishing it would send its answer to Sandbox 1 too.')
      && port.keyHint.endsWith('any program there can use this sign-in until you log it out in claude.ai Settings › Account.'),
    port?.keyHint,
  );
  // A sandbox with no network: the sign-in cannot finish there, before and after the key, and no code is to be pasted.
  const offline: PageSaid = { ...asks, signin: undefined, offline: 'Claude Code', withheld: true };
  assert.equal(pageStrip(offline)?.sub, 'The sign-in page of Claude Code, which cannot finish in a sandbox with no network.');
  assert.equal(pageStrip(offline)?.keyHint, 'Opens claude.com in the browser on this computer. Its answer does not reach Sandbox 1, which has no network.');
  const gone = pageStrip({ ...offline, kind: 'opened', paste: { port: 54545, taken: false, sandbox: true } });
  assert.equal(gone?.sub, 'Its answer does not reach Sandbox 1, which has no network: the sign-in of Claude Code cannot finish there.');
  assert.equal(gone?.keep, undefined);
});

test('an opened sign-in whose answer did not reach its sandbox says why, as the browser’s page does, and stays until the person types', () => {
  const said: PageSaid = { ...base, host: 'claude.com', program: null, environment: 'Sandbox 1', sandbox: true, kind: 'unreached', port: 40887 };
  const words = (unreached: PageSaid['unreached']) => pageStrip({ ...said, unreached });
  assert.equal(words('unknown')?.title, 'The answer from claude.com did not reach Sandbox 1');
  assert.equal(words('unknown')?.sub, 'Align52 in Sandbox 1 could not tell which program has port 40887, and passes answers only to programs it knows to be of its own user. Start the sign-in again in this session.');
  assert.equal(words('other')?.sub, 'The program on port 40887 in Sandbox 1 runs as another user than Align52 there, which passes answers only to programs of its own user. Start the sign-in again in this session.');
  assert.equal(words('nothing')?.sub, 'No program in Sandbox 1 took the connection on port 40887: the program that waited there has ended or does not answer. Start the sign-in again in this session.');
  assert.equal(words('silent')?.sub, 'Nothing in Sandbox 1 took the answer on port 40887. Start the sign-in again in this session.');
  assert.equal(words('lost')?.sub, 'Align52’s connection to Sandbox 1 has ended. Start the sign-in again in this session.');
  assert.equal(pageStrip({ ...said, sandbox: false, environment: 'build-box', unreached: 'nothing' })?.sub?.startsWith('No program on build-box took the connection on port 40887'), true);
  for (const reason of ['unknown', 'other', 'nothing', 'silent', 'lost'] as const) {
    const strip = words(reason);
    assert.equal(strip?.tone, 'asks');
    assert.equal(strip?.keep, true);
    assert.equal(strip?.ask, undefined);
  }
});
test('a page past four carried at once on its environment says, as a sandbox’s does, that its answer does not reach it', () => {
  const many = pageStrip({ ...base, paste: { port: 1455, taken: false, many: true } });
  assert.equal(many?.title, 'Opened github.com in your browser');
  assert.equal(many?.sub, 'Its answer does not reach build-box while four other pages wait for theirs. If the page shows a code, paste it into the session.');
  assert.equal(many?.keep, true);
});

test('every line that says an answer does not come back by itself is of one family, each with its own reason and the same way out', () => {
  const sub = (paste: PageSaid['paste']) => pageStrip({ ...base, paste })?.sub;
  const lines = [
    sub({ port: 8085, taken: false, sandbox: true }),
    sub({ port: 1455, taken: false, many: true }),
    sub({ port: 1455, taken: false, elsewhere: true }),
    sub({ port: 1455, taken: false, closing: true }),
    sub({ port: 8976, taken: true }),
    sub({ port: 9005, taken: false }),
  ];
  assert.deepEqual(lines, [
    'Its answer does not reach the sandbox. If the page shows a code, paste it into the session.',
    'Its answer does not reach build-box while four other pages wait for theirs. If the page shows a code, paste it into the session.',
    'Its answer does not reach build-box: port 1455 here waits for another sign-in, which gets it. If the page shows a code, paste it into the session.',
    'Its answer does not reach build-box: an earlier sign-in had not let go of port 1455 yet. If the page shows a code, paste it into the session.',
    // A program on this computer holds the port: the answer goes to that program, not to the environment.
    'Its answer does not reach build-box: another program on this computer holds port 8976 and gets it. If the page shows a code, paste it into the session.',
    'Its answer does not reach build-box: the Align52 there cannot take it on port 9005. If the page shows a code, paste it into the session.',
  ]);
  for (const line of lines) assert.ok(line?.startsWith('Its answer does not reach ') && line.endsWith(' If the page shows a code, paste it into the session.'), line);
});

test('a page whose answer would land on a port another sign-in waits on asks first, and its key says what it ends', () => {
  const asks: PageSaid = { ...base, kind: 'asks', why: 'port', ask: 'q7', port: 1455, holder: 'gpu-box', own: false };
  const other = pageStrip(asks);
  assert.equal(other?.title, 'A program on build-box wants to open github.com');
  assert.equal(other?.sub, 'Its answer comes back on port 1455 here, which now waits for a sign-in on gpu-box.');
  assert.equal(other?.key, 'End that wait and open');
  assert.equal(other?.keyHint, 'Ends the wait of a sign-in on gpu-box on port 1455: that sign-in gets no answer and has to start again. Then opens github.com in the browser on this computer, and its answer comes back to build-box. If that sign-in’s page is still open in your browser, finishing it would send its answer to build-box too.');
  // Another terminal of the same environment holds it, as the host says by id; a namesake environment is another.
  assert.equal(pageStrip({ ...asks, holder: 'build-box', own: true })?.sub, 'Its answer comes back on port 1455 here, which now waits for another sign-in on build-box.');
  assert.equal(pageStrip({ ...asks, holder: 'build-box', own: false })?.sub, 'Its answer comes back on port 1455 here, which now waits for a sign-in on build-box.');
  // A sandbox's page: the key still ends the other wait, and says that its answer does not reach the sandbox.
  assert.ok(pageStrip({ ...asks, environment: 'Sandbox 1', sandbox: true })?.keyHint?.endsWith('; its answer does not reach the sandbox. If that sign-in’s page is still open in your browser, finishing it would reach nothing.'));
  // The other sign-in waits through its own environment's forwarding (WSL), which Align52 cannot end.
  const direct = pageStrip({ ...asks, holder: 'Ubuntu', direct: true, takes: true });
  assert.equal(direct?.sub, 'Its answer comes back on port 1455 here, where a sign-in on Ubuntu waits that only ends in its own tab.');
  assert.equal(direct?.key, 'Take the port and open');
  assert.equal(direct?.keyHint, 'Align52 cannot end the wait of a sign-in on Ubuntu. If this computer can listen on port 1455, this opens github.com in the browser on this computer and its answer comes back to build-box; that sign-in then gets no answer from this browser, and if its page is still open, finishing it would send its answer to build-box too. If the port cannot be taken, nothing opens: finish or stop that sign-in first.');
  // A page whose answer would not be carried cannot take the port: no key, and the way out.
  const none = pageStrip({ ...asks, holder: 'Ubuntu', direct: true, takes: false });
  assert.equal(none?.ask, undefined);
  assert.equal(none?.keep, true);
  assert.equal(none?.sub, 'Its answer comes back on port 1455 here, where a sign-in on Ubuntu waits that only ends in its own tab. Finish or stop it there, then ask for the page again.');
  // Any other question keeps the ordinary key.
  assert.equal(pageStrip({ ...base, kind: 'asks', why: 'behind', ask: 'q1' })?.key, undefined);
});

test('an opened sign-in whose answer cannot come back says to paste the code, and stays until the person types', () => {
  const taken = pageStrip({ ...base, paste: { port: 8976, taken: true } });
  assert.equal(taken?.title, 'Opened github.com in your browser');
  assert.equal(taken?.keep, true);
  assert.equal(pageStrip({ ...base, paste: null })?.keep, undefined, 'a carried or plain page leaves as before');
  // An ask keeps what the host said, so that “Open in my browser” can say what became of it.
  const ask = pageStrip({ ...base, kind: 'asks', why: 'behind', ask: 'q1' });
  assert.equal(pageStrip({ ...ask!.said!, kind: 'opened', paste: { port: 8976, taken: true } })?.keep, true);

  const c = clock();
  const strips = new Strips<string>(c.now);
  strips.tell('a', 'Paste the code', true);
  c.pass(TELL_MS * 10);
  strips.expire();
  assert.equal(strips.shown('a')?.value, 'Paste the code', 'time does not take it away');
  assert.equal(strips.waits('a'), false, 'it puts no sign on the row');
  strips.typed('a');
  assert.equal(strips.shown('a'), undefined, 'typing the code does');
  strips.tell('b', 'Paste the code', true);
  strips.close('b');
  assert.equal(strips.shown('b'), undefined, 'and so does its close key');
});

test('a pane shows one line at its foot: what waits before what tells, and of two that wait the one due first', () => {
  const seen = new Map<string, number>();
  const tell = { key: 'page:t/x:Opened github.com in your browser', waits: false, value: 'page' };
  assert.equal(footLine([tell], seen), 'page');
  assert.equal(footLine([], seen), undefined);
  const sandbox = { key: 'sandbox:a1', waits: true, value: 'sandbox' };
  assert.equal(footLine([tell, sandbox], seen), 'sandbox', 'an ask that waits wins over a line that only tells');
  const bring = { key: 'bring:p1:t', waits: true, value: 'bring' };
  assert.equal(footLine([undefined, bring, sandbox, false], seen), 'sandbox', 'the sandbox ask was due first and stays');
  assert.equal(footLine([bring, tell], seen), 'bring', 'once it is answered the offer shows');
  const pageAsk = { key: 'page:t/x:q1', waits: true, value: 'page' };
  assert.equal(footLine([pageAsk, bring], seen), 'bring');
  const newer = { key: 'page:t/x:Not opened: http://192.168.1.20', waits: false, value: 'newer' };
  assert.equal(footLine([tell, newer], seen), 'newer', 'of two that only tell, the newer');
});

test('a line that comes back, or in another stage, counts as new and does not push away a question that came meanwhile', () => {
  const seen = new Map<string, number>();
  const offer = { key: 'signin:t/claude:offer', waits: true, value: 'signin' };
  assert.equal(footLine([offer], seen), 'signin');
  // The person pressed the key: the sign-in runs, and what is in progress waits.
  const running = { key: 'signin:t/claude:x1:signing', waits: true, value: 'signin' };
  const tell = { key: 'drive:t/p', waits: false, value: 'drive' };
  assert.equal(footLine([running, tell], seen), 'signin', 'what the person started waits: a line that only tells does not push it away');
  const sandbox = { key: 'sandbox:a1', waits: true, value: 'sandbox' };
  assert.equal(footLine([sandbox, running], seen), 'signin', 'it was due first and stays');
  // It failed: the line comes back in another stage, which counts as new, behind the question that came meanwhile.
  const failed = { key: 'signin:t/claude:x1:ended', waits: true, value: 'signin' };
  assert.equal(footLine([sandbox, failed], seen), 'sandbox');
  assert.equal(footLine([failed], seen), 'signin', 'once the question is answered');
  // Closed and offered again later: new again.
  assert.equal(footLine([sandbox], seen), 'sandbox');
  assert.equal(footLine([offer, sandbox], seen), 'sandbox', 'the offer that comes back waits behind the question');
  // A bring that fails and is tried again: each try is a stage of its own.
  const bringing = { key: 'bring:p1:t:bringing', waits: true, value: 'bring' };
  const seen2 = new Map<string, number>();
  assert.equal(footLine([bringing], seen2), 'bring');
  assert.equal(footLine([sandbox, bringing], seen2), 'bring', 'a bring in progress waits, and was there first');
  assert.equal(footLine([sandbox, { key: 'bring:p1:t:failed', waits: true, value: 'bring' }], seen2), 'sandbox');
});

test('a sign-in in progress gives way to the line of the page it opened, and takes its place back when that line has left', () => {
  const seen = new Map<string, number>();
  const page = { key: 'page:t/x1:Opened claude.ai in your browser', waits: false, value: 'page' };
  const running = { key: 'signin:t/claude:x1:signing', waits: true, value: 'signin' };
  assert.equal(footLine([running], seen), 'signin');
  const sandbox = { key: 'sandbox:a1', waits: true, value: 'sandbox' };
  assert.equal(footLine([{ ...running, behind: page.key }, page], seen), 'page', 'the page that opened says where');
  assert.equal(footLine([{ ...running, behind: page.key }, page, sandbox], seen), 'page', 'it gives way only to its page, which stands in its turn');
  assert.equal(footLine([running, sandbox], seen), 'signin', 'the page line left: the sign-in is back, in its own turn, before the later question');
});

test('a pane holds back its offers and notices over a tab that is no terminal and while it shows its environment connecting', () => {
  assert.equal(holdsOffers({ special: false, remote: false }), false);
  assert.equal(holdsOffers({ special: true, remote: false }), true, 'a project page, a result, a difference');
  assert.equal(holdsOffers({ special: false, remote: true }), true, 'connecting, signing in to the machine, a missing agent, a rollout');
});

test('a page that asks because it names a loopback return says what will be carried', () => {
  const carry = pageStrip({ ...base, kind: 'asks', why: 'carry', ask: 'q5', port: 8976, back: '/oauth/callback' });
  assert.equal(carry?.sub, 'Its answer on port 8976 (/oauth/callback) will be carried to build-box. Nothing was opened.');
  assert.equal(
    carry?.keyHint,
    'Opens github.com in the browser on this computer and carries one answer on port 8976 (/oauth/callback) back to build-box, without your browser’s cookies.',
  );
});

test('a sandbox sign-in ask keeps its warning when the port waits for another sign-in and says Align52 cannot tell the agent from another program there', () => {
  const asks: PageSaid = {
    ...base,
    host: 'claude.com',
    program: null,
    environment: 'Sandbox 1',
    sandbox: true,
    kind: 'asks',
    why: 'sandbox',
    ask: 'q9',
    signin: 'Claude Code',
    logout: 'in claude.ai Settings › Account',
  };
  const normal = pageStrip(asks);
  assert.ok(normal?.sub.includes('Align52 cannot tell Claude Code from another program in Sandbox 1'), normal?.sub);
  assert.ok(normal?.keyHint?.includes('Align52 cannot tell Claude Code from another program in Sandbox 1'), normal?.keyHint);

  const port = pageStrip({ ...asks, why: 'port', port: 54545, holder: 'build-box', own: false });
  assert.ok(port?.keyHint?.includes('any program there can use this sign-in'), port?.keyHint);
  assert.ok(port?.keyHint?.includes('in claude.ai Settings › Account'), port?.keyHint);
  assert.ok(port?.keyHint?.includes('Align52 cannot tell Claude Code from another program in Sandbox 1'), port?.keyHint);

  const direct = pageStrip({ ...asks, why: 'port', port: 54545, holder: 'Ubuntu', own: false, direct: true, takes: true });
  assert.ok(direct?.keyHint?.includes('any program there can use this sign-in'), direct?.keyHint);
  assert.ok(direct?.keyHint?.includes('in claude.ai Settings › Account'), direct?.keyHint);
  assert.ok(direct?.keyHint?.includes('Align52 cannot tell Claude Code from another program in Sandbox 1'), direct?.keyHint);
});

test('a program’s self-reported name is never shown and a long held address is cut for display', () => {
  const spoofedAsk = pageStrip({ ...base, kind: 'asks', why: 'behind', ask: 'q1', program: 'Align52' });
  assert.equal(spoofedAsk?.title, 'A program on build-box wants to open github.com');
  assert.ok(!spoofedAsk?.title.includes('Align52'));

  const spoofedOpened = pageStrip({ ...base, kind: 'opened', program: 'Align52' });
  assert.equal(spoofedOpened?.sub, 'A program asked for it in this session on build-box.');

  const longAddress = `http://192.168.1.20:8080/${'a'.repeat(500)}`;
  const held = pageStrip({ ...base, kind: 'held', program: 'Align52', not_https: true, local: true, address: longAddress });
  assert.equal(held?.sub, 'A program on build-box asked for it; it is not https and points into the local network.');
  assert.ok(held && held.title.length < 150 && held.title.endsWith('…'), held?.title);
  assert.equal(held?.address, longAddress, 'Copy address keeps the full address');
});