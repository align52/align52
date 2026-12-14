import assert from 'node:assert/strict';
import test from 'node:test';
import { DriveTold, NEW_MS, driveNotice, driveStrips, mintedAt, windowsDrive } from './drive-notice.ts';
import { TELL_MS, Strips } from './strips.ts';
import { CONTAINER_KEEPS, keepsInside } from './container-note.ts';

/** A UUID v7 minted at `ms`. */
const v7 = (ms: number) => {
  const hex = ms.toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-0123456789ab`;
};

function memory() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
}

test('every drive letter under /mnt counts, nothing else does', () => {
  const cases: [string, string | undefined][] = [
    ['/mnt/c', 'C'], ['/mnt/c/', 'C'], ['/mnt/d/work/app', 'D'], ['/mnt/z/x', 'Z'],
    ['//mnt//e/./src', 'E'], ['/home/ada/../../mnt/f/app', 'F'],
    ['/mnt/c/..', undefined], ['/mnt/cache', undefined], ['/mnt/C/app', undefined], ['/mnt/1/app', undefined],
    ['/mnt/wsl/docker', undefined], ['/mnt', undefined], ['/mnt/', undefined], ['mnt/c/app', undefined],
    ['/home/ada/mnt/c/app', undefined], ['C:\\Users\\ada\\app', undefined],
    ['\\\\wsl$\\Ubuntu\\mnt\\c\\app', undefined], ['\\\\wsl.localhost\\Ubuntu\\home\\ada', undefined], ['', undefined],
  ];
  for (const [path, drive] of cases) assert.equal(windowsDrive(path), drive, path);
});

test('the notice names the drive and the Linux folder, and its key copies a command that moves nothing by itself', () => {
  const n = driveNotice('my app', "/mnt/d/work/my app's/", 'Ubuntu')!;
  assert.equal(n.title, 'my app is on the Windows drive D:, where an agent works slowly');
  assert.equal(n.sub, "A Linux folder such as ~/my app's is faster. Copy command gives the command that copies it there.");
  assert.equal(n.command, `cp -a -- '/mnt/d/work/my app'\\''s' ~/'my app'\\''s'`);
  assert.ok(n.hint!.endsWith('run in a terminal on Ubuntu. Nothing moves until you run it, and the folder on D: stays as it is.'));
  // The top of a drive is no project to copy whole: no key then.
  const top = driveNotice('d', '/mnt/d', 'Ubuntu')!;
  assert.equal(top.command, undefined);
  assert.equal(top.sub, 'A folder in the Linux files of Ubuntu, under ~, is faster.');
  assert.equal(driveNotice('app', '/home/ada/app', 'Ubuntu'), undefined);
});

test('a project counts as new only while its UUID v7 is young', () => {
  assert.equal(mintedAt(v7(1_765_000_000_000)), 1_765_000_000_000);
  assert.equal(mintedAt('not-an-id'), undefined);
  assert.equal(mintedAt('0192f0c4-1b2a-4c3d-8e4f-0123456789ab'), undefined); // a v4
  const now = 1_765_000_000_000;
  const told = new DriveTold(memory(), () => now);
  const folder = '/mnt/c/Users/ada/app';
  assert.equal(told.due('t', { id: v7(now - NEW_MS - 1), folder, kind: 'folder' }, true), false, 'an older project reopened');
  assert.equal(told.due('t', { id: v7(now - 1000), folder, kind: 'folder' }, true), true);
});

test('it is said once for each new project, on WSL only, on a Windows drive only', () => {
  const now = 1_765_000_000_000;
  const store = memory();
  const told = new DriveTold(store, () => now);
  const a = { id: v7(now - 500), folder: '/mnt/c/Users/ada/a', kind: 'folder' };
  const b = { id: v7(now - 400), folder: '/mnt/e/b', kind: 'folder' };
  assert.equal(told.due('wsl', a, false), false, 'not a WSL environment');
  assert.equal(told.due('wsl', { ...a, folder: '/home/ada/a' }, true), false, 'a Linux folder');
  assert.equal(told.due('wsl', { ...a, kind: 'scratch' }, true), false);
  assert.equal(told.due('wsl', a, true), true);
  assert.equal(told.due('wsl', a, true), false, 'said once');
  assert.equal(told.due('wsl', b, true), true, 'each new project, every drive');
  // Another window, or after a restart, reads the same store.
  assert.equal(new DriveTold(store, () => now).due('wsl', a, true), false);
  // A store that holds nothing readable starts over without failing.
  store.setItem('align52.driveTold', '{oops');
  assert.equal(new DriveTold(store, () => now).due('other', a, true), true);
});

test('the notice leaves by itself after six seconds, or when the person types', () => {
  let at = 0;
  const strips = new Strips<string>(() => at);
  strips.tell('t/p', 'drive');
  assert.ok(strips.shown('t/p'));
  at += TELL_MS;
  assert.equal(strips.shown('t/p'), undefined);
  strips.tell('t/p', 'drive');
  strips.dropWhere(() => true);
  assert.equal(strips.shown('t/p'), undefined);
  assert.ok(driveStrips instanceof Strips);
});

test('the list of containers to add says what building one again removes', () => {
  assert.ok(keepsInside({ hops: [{ kind: 'docker', container: 'devbox', runtime: 'docker' }] }));
  assert.ok(keepsInside({ hops: [{ kind: 'ssh', host: 'devbox' }, { kind: 'docker', container: 'web', runtime: 'podman' }] }));
  assert.ok(!keepsInside({ hops: [{ kind: 'wsl', distro: 'Ubuntu' }] }));
  assert.ok(!keepsInside({ hops: [{ kind: 'ssh', host: 'devbox' }] }));
  assert.ok(CONTAINER_KEEPS.includes('sign-ins'));
  assert.ok(CONTAINER_KEEPS.endsWith('building it again removes them.'));
});
