import assert from 'node:assert/strict';
import test from 'node:test';
import { pageStrip, stopped, Strips, TELL_MS } from './strips.ts';
import {
  bringNoticeMeta,
  NOTICE_PRIORITY,
  pageNoticeMeta,
  resultNoticeMeta,
  runOrDeferNoticeExpiry,
  sandboxStopWords,
  setNoticePopoverOpen,
  setupNoticeMeta,
  signInNoticeMeta,
  sortNotices,
} from './tab-notices.ts';

test('priority orders failures ahead of asks ahead of work ahead of notices and standing sandbox', () => {
  const ordered = sortNotices([
    { id: 'sandbox', priority: NOTICE_PRIORITY.sandboxActive },
    { id: 'drive', priority: NOTICE_PRIORITY.drive },
    { id: 'result', priority: NOTICE_PRIORITY.resultPending },
    { id: 'page', priority: NOTICE_PRIORITY.pageAsks },
    { id: 'open-err', priority: NOTICE_PRIORITY.openError },
  ]);
  assert.deepEqual(
    ordered.map((x) => x.id),
    ['open-err', 'page', 'result', 'drive', 'sandbox'],
  );
});

test('pageNoticeMeta assigns exact labels, attention, sidebar words, and sign-in precedence', () => {
  const ask = pageStrip({
    target: 'env-1',
    terminal: 't-1',
    environment: 'dev-box',
    kind: 'asks',
    ask: 'a-1',
    host: 'accounts.google.com',
  })!;
  const askMeta = pageNoticeMeta(ask, true);
  assert.equal(askMeta.label, 'Review page');
  assert.equal(askMeta.tone, 'asks');
  assert.equal(askMeta.attention, true);
  assert.equal(askMeta.sidebar?.words, 'Opens accounts.google.com');

  const opened = pageStrip({
    target: 'env-1',
    terminal: 't-1',
    environment: 'dev-box',
    kind: 'opened',
    host: 'accounts.google.com',
  })!;
  const openedRegular = pageNoticeMeta(opened, false, false);
  const openedDuringSignIn = pageNoticeMeta(opened, false, true);
  assert.equal(openedRegular.label, 'Page opened');
  assert.equal(openedRegular.attention, false);
  assert.ok(openedDuringSignIn.priority < NOTICE_PRIORITY.signInSigning);

  const paste = pageStrip({
    target: 'env-1',
    terminal: 't-1',
    environment: 'dev-box',
    kind: 'opened',
    host: 'auth.example.com',
    paste: { port: 8443, taken: true },
  })!;
  const pasteMeta = pageNoticeMeta(paste, false);
  assert.equal(pasteMeta.label, 'Paste code');
  assert.equal(pasteMeta.attention, true);
  assert.equal(pasteMeta.sidebar?.words, 'Paste code');

  const portBusy = pageStrip({
    target: 'env-1',
    terminal: 't-1',
    environment: 'dev-box',
    kind: 'asks',
    ask: 'a-2',
    why: 'port',
    direct: true,
    takes: false,
    port: 8443,
    holder: 'staging',
    host: 'auth.example.com',
  })!;
  assert.equal(pageNoticeMeta(portBusy, false).label, 'Port in use');
  assert.equal(pageNoticeMeta(portBusy, false).attention, true);

  const unreached = pageStrip({
    target: 'env-1',
    terminal: 't-1',
    environment: 'dev-box',
    kind: 'unreached',
    host: 'auth.example.com',
  })!;
  assert.equal(pageNoticeMeta(unreached, false).label, 'Answer lost');
  assert.equal(pageNoticeMeta(unreached, false).tone, 'failed');
  assert.equal(pageNoticeMeta(unreached, false).attention, true);

  const stoppedNotice = stopped('dev-box');
  assert.equal(pageNoticeMeta(stoppedNotice, false).label, 'Auto-open off');
  assert.equal(pageNoticeMeta(stoppedNotice, false).attention, false);
});

test('signInNoticeMeta, bringNoticeMeta, setupNoticeMeta, resultNoticeMeta and sandboxStopWords', () => {
  assert.equal(signInNoticeMeta(undefined).label, 'Sign in');
  assert.equal(signInNoticeMeta(undefined).attention, true);
  assert.equal(signInNoticeMeta({ phase: 'signing' }).label, 'Signing in…');
  assert.equal(signInNoticeMeta({ phase: 'signing' }).attention, false);
  assert.equal(signInNoticeMeta({ phase: 'signing', pastes: true }).label, 'Paste code');
  assert.equal(signInNoticeMeta({ phase: 'signing', pastes: true }).attention, true);
  assert.equal(signInNoticeMeta({ phase: 'signed-in' }).label, 'Signed in');
  assert.equal(signInNoticeMeta({ phase: 'timed-out' }).tone, 'failed');
  assert.equal(signInNoticeMeta({ phase: 'ended' }).tone, 'failed');

  const doneView = {
    title: 'Claude Code is ready on build-box, set up as on this computer',
    rows: [['Skills', '2']] as [string, string][],
    stayed: 'Sign-ins stayed on this computer.',
    failed: [],
    left: [],
  };
  assert.equal(bringNoticeMeta({ phase: 'offer', holds: '2 skills' }).label, 'Bring setup');
  assert.equal(bringNoticeMeta({ phase: 'bringing', done: 1, parts: 3 }).label, 'Copying setup…');
  assert.equal(bringNoticeMeta({ phase: 'done', view: doneView }).label, 'Setup copied');
  assert.equal(
    bringNoticeMeta({ phase: 'done', view: { ...doneView, key: 'One MCP server needs its key on build-box.' } }).label,
    'Key needed',
  );
  assert.equal(bringNoticeMeta({ phase: 'failed', partly: true, reason: 'x' }).label, 'Partial copy');
  assert.equal(bringNoticeMeta({ phase: 'failed', partly: false, reason: 'x' }).label, 'Copy failed');

  assert.equal(setupNoticeMeta('installing').label, 'Installing…');
  assert.equal(setupNoticeMeta('checking').label, 'Checking…');
  assert.equal(setupNoticeMeta('failed').label, 'Install failed');
  assert.equal(setupNoticeMeta('failed').tone, 'failed');

  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: false, discarding: false, unheard: false, changes: 'pending' }).label, 'Review changes');
  assert.equal(resultNoticeMeta({ conflict: true, discardFailed: false, discarding: false, unheard: false, changes: 'pending' }).label, 'Merge conflict');
  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: true, discarding: false, unheard: false, changes: 'pending' }).label, 'Discard failed');
  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: false, discarding: true, unheard: false, changes: 'pending' }).label, 'Discarding…');
  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: false, discarding: false, unheard: true, changes: 'pending' }).label, 'No outcome');
  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: false, discarding: false, unheard: false, changes: 'kept' }).label, 'Changes kept');
  assert.equal(resultNoticeMeta({ conflict: false, discardFailed: false, discarding: false, unheard: false, changes: 'discarded' }).label, 'Discarded');

  assert.equal(sandboxStopWords('Stopped because this computer had less than 5 GB free.'), 'Low disk');
  assert.equal(sandboxStopWords('Stopped because free space could not be read.'), 'Disk check failed');
  assert.equal(sandboxStopWords('Stopped by a previous version of Align52.'), 'Disk limit');
  assert.equal(sandboxStopWords(null), 'Low disk');
});

test('Strips.hold pauses timed notice expiry while its detail popover is open', () => {
  let now = 1000;
  const strips = new Strips<{ title: string }>(() => now);
  strips.tell('k1', { title: 'Opened' });
  strips.hold('k1', true);
  now += TELL_MS + 500;
  assert.ok(strips.shown('k1'), 'timed notice stays while held open');
  strips.hold('k1', false);
  assert.equal(strips.shown('k1'), undefined, 'deferred expiry runs as soon as popover closes');
});

test('Strips.waiting returns closed asking page so sidebar keeps showing host', () => {
  const strips = new Strips<{ host: string }>();
  strips.ask('k1', { host: 'accounts.google.com' });
  strips.close('k1');
  assert.equal(strips.shown('k1'), undefined);
  assert.deepEqual(strips.waiting('k1'), { host: 'accounts.google.com' });
});

test('runOrDeferNoticeExpiry defers expiry until all notice popovers close', () => {
  let ran = 0;
  setNoticePopoverOpen('tab-1', true);
  runOrDeferNoticeExpiry(() => { ran += 1; });
  assert.equal(ran, 0);
  setNoticePopoverOpen('tab-1', false);
  assert.equal(ran, 1);
  assert.ok(TELL_MS > 0);
});
