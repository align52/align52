import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvironmentStore } from './environments.ts';
import {
  SANDBOX_TARGET,
  SandboxStore,
  hasSandboxImage,
  isSandboxDiffTab,
  sandboxChoiceForProject,
  sandboxDiffTab,
  sandboxIdFromDiffTab,
  sandboxNetworkLabel,
  validateSandboxImage,
} from './sandbox.ts';

test('sandbox helpers offer Sandbox only for git projects with a configured image', () => {
  assert.equal(hasSandboxImage(undefined), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: undefined }), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: '   ' }), false);
  assert.equal(hasSandboxImage({ git: false, sandbox_image: 'debian:bookworm' }), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: 'debian:bookworm' }), true);
});

test('validateSandboxImage accepts OCI image references and rejects flags or shell syntax', () => {
  assert.deepEqual(validateSandboxImage(''), { image: '' });
  assert.deepEqual(validateSandboxImage('  debian:bookworm  '), { image: 'debian:bookworm' });
  assert.deepEqual(validateSandboxImage('ghcr.io/acme/dev:1.0'), { image: 'ghcr.io/acme/dev:1.0' });
  assert.ok('error' in validateSandboxImage('--privileged'));
  assert.ok('error' in validateSandboxImage('alpine;rm -rf /'));
  assert.ok('error' in validateSandboxImage('alpine latest'));
  assert.ok('error' in validateSandboxImage('alpine:'));
});

test('sandbox network labels, New session choice, and session tag', () => {
  assert.equal(sandboxNetworkLabel('none'), 'No network');
  assert.equal(sandboxNetworkLabel('providers'), 'Model providers');
  assert.equal(sandboxNetworkLabel('full'), 'Full network');
  const env = sandboxChoiceForProject({ sandbox_image: 'alpine:latest', sandbox_network: 'none' });
  assert.equal(env.id, SANDBOX_TARGET);
  assert.equal(env.name, 'Sandbox');
  assert.equal(env.sandbox, true);
  assert.equal(env.sandbox_image, 'alpine:latest');
  assert.equal(env.sandbox_network, 'none');

  const envStore = new EnvironmentStore();
  const id = '11111111-1111-7111-8111-111111111111';
  envStore.setEnvironments([{
    id,
    name: 'Sandbox (payments)',
    hops: [{ kind: 'docker', container: 'align52-sb-a1b2c3d4e5f6', runtime: 'docker' }],
    state: 'online',
    offline: false,
    sandbox: true,
    sandbox_image: 'debian:bookworm',
    sandbox_network: 'providers',
  }]);
  assert.equal(envStore.sessionPresentation(id, 'term-1').tag, 'Sandbox');
});

test('SandboxStore tracks running and awaiting_settle sandboxes and diff tab IDs', () => {
  const store = new SandboxStore();
  const id = '11111111-1111-7111-8111-111111111111';
  const tab = sandboxDiffTab(id);
  assert.equal(isSandboxDiffTab(tab), true);
  assert.equal(sandboxIdFromDiffTab(tab), id);
  store.upsert({
    id,
    name: 'sandbox-a1b2c3',
    project_id: 'p1',
    project_name: 'payments-api',
    image: 'debian:bookworm',
    runtime: 'docker',
    network: 'providers',
    network_label: 'Model providers',
    container: 'align52-sb-a1b2c3d4e5f6',
    state: 'running',
    branch: 'align52/a1b2c3d4e5f6',
    destination: 'main',
    left_out: false,
    files: 0,
    insertions: 0,
    deletions: 0,
    created: 1,
  });
  assert.equal(store.forProject('p1').length, 1);
  assert.equal(store.awaitingSettle('p1').length, 0);
  store.upsert({ ...store.byId(id)!, state: 'awaiting_settle', files: 2, insertions: 10, deletions: 3 });
  assert.equal(store.awaitingSettle('p1').length, 1);
  store.remove(id);
  assert.equal(store.byId(id), undefined);
});
