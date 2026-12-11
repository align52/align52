// Package R6 (Agent-Sandbox) page checks and headless WebKit photographs at 720 and 1180 px.
// Usage: node scripts/remote-r6-check.cjs [--webkit] [--shots=<dir>]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open } = require('./motion-pages.cjs');

const root = path.resolve(__dirname, '..');
const PROJ_ID = '019a8b6c-7d10-7000-8000-000000000101';
const SCRATCH_ID = '019a8b6c-7d10-7000-8000-000000000102';
const TERM_LOCAL = '019a8b6c-7d10-7000-8000-000000000201';
const SESS_LOCAL = '019a8b6c-7d10-7000-8000-000000000301';
const TERM_SANDBOX = '019a8b6c-7d10-7000-8000-000000000209';
const SESS_SANDBOX = '019a8b6c-7d10-7000-8000-000000000309';
const SANDBOX_ID = '66666666-6666-7666-8666-666666666666';

const WIDTHS = [1180, 720];
const SHOTS_ARG = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS_DIR = SHOTS_ARG
  ? path.resolve(SHOTS_ARG.slice('--shots='.length))
  : path.join(root, 'docs/build/remote-r6-pictures');

function tokenRoles() {
  const css = fs.readFileSync(path.join(root, 'ui/src/tokens.css'), 'utf8');
  const spacing = Object.fromEntries([...css.matchAll(/--ls-([a-z]+):(-?[\d.]+)em/g)].map((m) => [m[1], Number(m[2])]));
  return [...css.matchAll(/--f-([a-z]+):(\d+) (?:max\(([\d.]+)px,)?(round\()?([\d.]+)px[^/]*\/\S+ var\(--(ui|mono)\);/g)]
    .map(([, name, weight, floor, , px, face]) => {
      const size = Math.max(Number(floor ?? 0), Number(px));
      return { name, face, size, weight, spacing: Math.round((spacing[name] ?? 0) * size * 1000) / 1000 };
    });
}
const ROLES = tokenRoles();

function baseRecords(extra = {}) {
  const now = Date.UTC(2026, 11, 9, 15, 0, 0);
  return {
    projects: [
      {
        id: PROJ_ID,
        rev: 1,
        name: 'payments-api',
        folder: '/Users/sam/work/payments-api',
        kind: 'folder',
        color: '#7aa2f7',
        aliases: [],
        git: true,
        isolate: 'busy',
        open: true,
        available: true,
        ...(extra.projectPatch || {}),
      },
      {
        id: SCRATCH_ID,
        rev: 1,
        name: 'Scratch',
        folder: '',
        kind: 'scratch',
        color: '',
        aliases: [],
        git: false,
        isolate: 'never',
        open: true,
        available: true,
      },
    ],
    agents: [
      { id: 'claude', name: 'Claude Code', program: 'claude', shell_observer: true, supported: true, rev: 1, checked: now, own: false, note: null, checks: true, options: [], installed: true, command_fails: null, version: '2.1.0', signed_in: true, identity: 'test@example.invalid', stale: false, limited: null, events: true, resume: true, permissions: 'terminal', questions: 'terminal' },
      { id: 'codex', name: 'Codex', program: 'codex', shell_observer: true, supported: true, rev: 1, checked: now, own: false, note: null, checks: true, options: [], installed: true, command_fails: null, version: '1.8.0', signed_in: true, identity: 'test@example.invalid', stale: false, limited: null, events: true, resume: true, permissions: 'terminal', questions: 'terminal' },
    ],
    terminals: [
      { id: TERM_LOCAL, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Audit invoices', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/payments-api' },
    ],
    sessions: [
      { id: SESS_LOCAL, rev: 1, project_id: PROJ_ID, terminal_id: TERM_LOCAL, thought_id: null, agent: 'claude', name: 'Audit invoices', cwd: '/Users/sam/work/payments-api', state: 'working', activity: ['Reading ledger.rs'], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-local' },
    ],
    thoughts: [],
    questions: [],
    results: [],
    layouts: [
      { id: PROJ_ID, rev: 1, tree: { tree: { id: 'p1', tabs: [TERM_LOCAL], active: TERM_LOCAL }, selected: 'p1', background: [], sizes: {} } },
    ],
    prefs: [{ id: 'setup_hidden', rev: 1, value: true }],
    previews: [],
    cards: [],
    looks: [],
    devices: [],
    dictations: [],
    glance: { rev: 1, working: 1, needs_you: 0, done: 0, failed: 0, question: null, retiring: false, usage: 0 },
    screens: {
      [TERM_LOCAL]: 'sam@laptop ~/work/payments-api\n❯ ',
    },
    ...extra.records,
  };
}

const SAMPLE_DIFF = `diff --git a/.gitattributes b/.gitattributes
new file mode 100644
--- /dev/null
+++ b/.gitattributes
@@ -0,0 +1 @@
+*.md text
diff --git a/src/auth.ts b/src/auth.ts
old mode 100644
new mode 100755
index 1111111..2222222 100644
--- a/src/auth.ts
+++ b/src/auth.ts
@@ -12,4 +12,5 @@ export function verifyToken(raw: string): boolean {
-  return raw.startsWith('tok_');
+  if (!raw || raw.length < 16) return false;
+  return raw.startsWith('tok_live_');
 }
diff --git a/src/sandbox-note.txt b/src/sandbox-note.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/sandbox-note.txt
@@ -0,0 +1,2 @@
+Verified inside disposable container.
+Nothing reached main until Keep.
`;
const SUBMODULE_DIFF = `diff --git a/vendor/lib b/vendor/lib
deleted file mode 160000
index 4444444..0000000
--- a/vendor/lib
+++ /dev/null
@@ -1 +0,0 @@
-Subproject commit 4444444444444444444444444444444444444444
`;

function sampleSandbox(overrides = {}) {
  return {
    id: SANDBOX_ID,
    name: 'Sandbox (payments-api)',
    project_id: PROJ_ID,
    project_name: 'payments-api',
    image: 'debian:bookworm',
    runtime: 'docker',
    network: 'providers',
    network_label: 'Model providers',
    container: 'align52-sb-666666666666',
    agent: 'claude',
    state: 'running',
    branch: 'align52/666666666666',
    destination: 'main',
    left_out: false,
    files: 2,
    insertions: 4,
    deletions: 1,
    conflict_files: null,
    created: 1733756400,
    ...overrides,
  };
}

function fixtureHostInit(config) {
  return `(() => {
    const cfg = ${JSON.stringify(config)};
    let environments = structuredClone(cfg.environments || []);
    let sandboxes = structuredClone(cfg.sandboxes || []);
    const log = [];
    let nextAttempt = 1;

    window.__r6Host = {
      log,
      get environments() { return environments; },
      get sandboxes() { return sandboxes; },
      emitProgress(payload) { window.__fake.emit(payload, 'environment_progress'); },
      emitEnvironments() { window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed'); },
      emitSandboxes() { window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed'); },
    };

    window.__remoteHost = (name, args) => {
      log.push({ name, args: structuredClone(args) });
      if (name === 'host.environments_list') return { environments: structuredClone(environments) };
      if (name === 'host.environments_discover') return { discovered: [] };
      if (name === 'host.environment_containers') return { containers: [] };
      if (name === 'host.environment_cancel') return {};
      if (name === 'host.environment_connect') return { attempt: 'att-' + String(nextAttempt++).padStart(4, '0') };
      if (name === 'host.environment_remove') {
        environments = environments.filter((e) => e.id !== args.target);
        sandboxes = sandboxes.map((s) => s.id === args.target ? { ...s, state: 'awaiting_settle', files: 4, insertions: 5, deletions: 2 } : s);
        queueMicrotask(() => {
          window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed');
          window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed');
        });
        return {};
      }
      if (name === 'host.sandbox_list') {
        const list = args.project_id ? sandboxes.filter((s) => s.project_id === args.project_id) : sandboxes;
        return { sandboxes: structuredClone(list) };
      }
      if (name === 'host.sandbox_start') {
        const id = ${JSON.stringify(SANDBOX_ID)};
        const net = args.network || 'providers';
        const netLabel = net === 'none' ? 'No network' : net === 'full' ? 'Full network' : 'Model providers';
        const sb = {
          id,
          name: 'Sandbox (' + (args.project_name || 'project') + ')',
          project_id: args.project_id,
          project_name: args.project_name || 'project',
          image: args.image,
          runtime: 'docker',
          network: net,
          network_label: netLabel,
          container: 'align52-sb-666666666666',
          agent: args.agent || null,
          state: 'running',
          branch: 'align52/666666666666',
          destination: 'main',
          left_out: false,
          files: 0,
          insertions: 0,
          deletions: 0,
          conflict_files: null,
          created: 1733756400,
        };
        const env = {
          id,
          name: sb.name,
          hops: [{ kind: 'docker', container: sb.container, runtime: 'docker' }],
          state: 'offline',
          offline: true,
          sandbox: true,
          sandbox_image: sb.image,
          sandbox_network: sb.network,
        };
        sandboxes = [...sandboxes.filter((x) => x.id !== id), sb];
        environments = [...environments.filter((x) => x.id !== id), env];
        return { environment: structuredClone(env), sandbox: structuredClone(sb) };
      }
      if (name === 'host.sandbox_end') {
        const cur = sandboxes.find((s) => s.id === args.sandbox);
        environments = environments.filter((e) => e.id !== args.sandbox);
        if (!cur) return { sandbox: null };
        const ended = { ...cur, state: 'awaiting_settle', files: 4, insertions: 5, deletions: 2 };
        sandboxes = sandboxes.map((s) => s.id === args.sandbox ? ended : s);
        queueMicrotask(() => {
          window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed');
          window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed');
        });
        return { sandbox: structuredClone(ended) };
      }
      if (name === 'host.sandbox_diff') {
        const cur = sandboxes.find((s) => s.id === args.sandbox);
        if (!cur) throw { code: 'gone', message: 'Sandbox not found.' };
        if (cur.oversized) return {sandbox:structuredClone(cur), oversized:cur.oversized, notices:[], files:[], diff:'', size:0, cut:false};
        const link = cur.changedGitlink;
        const diff = ${JSON.stringify(SAMPLE_DIFF)} + (link ? ${JSON.stringify(SUBMODULE_DIFF)} : '');
        return {
          sandbox: structuredClone(cur),
          notices: [['.gitattributes','Git settings changed'],['src/auth.ts','Made executable'],...(link ? [['vendor/lib','Submodule change refused']] : [])],
          files: [
            { path: '.gitattributes', change: 'added', insertions: 1, deletions: 0 },
            { path: 'src/auth.ts', change: 'modified', insertions: 2, deletions: 1 },
            { path: 'src/sandbox-note.txt', change: 'added', insertions: 2, deletions: 0 },
            ...(link ? [{ path: 'vendor/lib', change: 'deleted', insertions: 0, deletions: 1 }] : []),
          ],
          diff,
          size: diff.length,
          cut: false,
        };
      }
      if (name === 'host.sandbox_settle') {
        if (args.keep && sandboxes.find(s => s.id === args.sandbox)?.changedGitlink) throw {code:'failed',message:'Keep refused the changed submodule at vendor/lib.'};
        sandboxes = sandboxes.filter((s) => s.id !== args.sandbox);
        queueMicrotask(() => window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed'));
        return { outcome: args.keep ? 'kept' : 'discarded', sandbox: null };
      }
      throw { code: 'unknown', message: 'no call ' + name };
    };
  })();`;
}

async function openR6(browser, url, { records, hostConfig, init = '' }) {
  const page = await open(browser, {
    label: 'workspace',
    records,
    url,
    dpr: 1,
    viewport: { width: 1180, height: 760 },
    init: fixtureHostInit(hostConfig) + '\n' + init,
  });
  page.setDefaultTimeout(12000);
  await page.waitForFunction(() => window.__ws?.ui.ready && window.__ws?.envStore?.loaded && window.__ws?.sandboxStore?.loaded, null, { polling: 25 });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function auditCraft(page, label, width, selectors = []) {
  const result = await page.evaluate(({ roles, selectors }) => {
    const issues = [];
    const keys = 'button,kbd,[role=slider],[role=switch],.surface-chip,.plan-status';
    const pictures = 'img,video,canvas,iframe,svg,.ring-o,.sw,.st,.brand,.plan-mark,.env-mark';
    const frame = '.win,.main,.side,.bar,.rail,.deck,.pane,.surface,.tabs,.tabw,.scrim,.rt-pane,.sb-bar,.sb-diff-pane,.sb-pending-list';
    const root = document.querySelector('dialog[open],[role=dialog]') || document.body;
    const boxes = new Set();
    const ink = (c) => c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c);
    const hasEdge = (s) => ['Top', 'Right', 'Bottom', 'Left'].every((side) =>
      parseFloat(s['border' + side + 'Width']) > 0 && ink(s['border' + side + 'Color'])) ||
      /0px 0px 0px [1-9][\d.]*px/.test(s.boxShadow);
    const nameOf = (el) => el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : '');

    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || el.closest('.xterm,[hidden],[inert]') || !el.getClientRects().length) continue;
      const s = getComputedStyle(el);
      if (s.visibility !== 'visible' || +s.opacity === 0) continue;
      const alpha = /^rgba\(255, 255, 255, ([\d.]+)\)$/.exec(s.backgroundColor);
      const writing = el.matches('textarea,input,.find,.reply') &&
        alpha && [0.045, 0.06].some((v) => Math.abs(Number(alpha[1]) - v) < 0.004) &&
        s.boxShadow.split('inset').length === 2 && (s.boxShadow.includes('0px -1px 0px 0px') || s.boxShadow.includes('0px 0px 0px 1px')) && s.outlineStyle === 'none';
      if (writing || el.closest(keys) || el.closest(pictures) || el.matches(frame)) continue;
      const edged = hasEdge(s);
      const fill = ink(s.backgroundColor) || s.backgroundImage !== 'none';
      const rounded = ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].some((k) => parseFloat(s['border' + k + 'Radius']) > 0);
      const underline = /^rgba?\([^)]+\) 0px -?[12]px 0px 0px(?: inset)?$/.test(s.boxShadow);
      const previous = el.previousElementSibling;
      if (previous?.matches('button') && fill && !edged && s.boxShadow === 'none' &&
          s.borderTopLeftRadius === '0px' && s.borderTopRightRadius === '0px') {
        const above = getComputedStyle(previous), a = previous.getBoundingClientRect(), b = el.getBoundingClientRect();
        if (above.backgroundColor === s.backgroundColor && above.borderBottomLeftRadius === '0px' &&
            above.borderBottomRightRadius === '0px' && a.bottom === b.top && a.left === b.left && a.right === b.right) continue;
      }
      if (!(edged || (fill && rounded) || (s.boxShadow !== 'none' && !underline) || el.matches('[role=dialog]'))) continue;
      if (el.matches('.seg,.st-seg,.kit-view-switch')) continue; // One segmented control with its own flat track.
      boxes.add(el);
      for (let p = el; p !== root && p.parentElement && !p.matches(':popover-open');) {
        p = p.parentElement;
        if (boxes.has(p)) {
          issues.push(`nested box: ${nameOf(p)} > ${nameOf(el)}`);
          break;
        }
      }
    }

    const scope = selectors.length ? selectors.flatMap((sel) => [...document.querySelectorAll(sel)]) : [root];
    for (const container of scope) {
      for (const el of [container, ...container.querySelectorAll('*')]) {
        if (!(el instanceof HTMLElement) || el.closest('.xterm,svg,[hidden],[inert]') || !el.getClientRects().length) continue;
        const hasText = el.matches('input,textarea') || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!hasText) continue;
        const s = getComputedStyle(el);
        const first = s.fontFamily.split(',')[0].trim().replace(/"/g, '');
        const face = first === 'ui-monospace' ? 'mono' : first === 'system-ui' ? 'ui' : first;
        const size = parseFloat(s.fontSize);
        const weight = s.fontWeight;
        const ok = roles.some((r) => r.face === face && Math.abs(r.size - size) < 0.5 && r.weight === weight);
        if (!ok) issues.push(`off-role font on ${nameOf(el)}: ${face} ${size}px ${weight}`);
      }
    }

    for (const sel of ['.sb-bar', '.sb-diff-head', '.sb-pending-row', '.rt-pane', '.session-environment', '.env-pane']) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.textContent.includes('·')) issues.push(`forbidden middot in ${sel}: ${el.textContent.trim()}`);
      }
    }

    for (const sel of ['.sb-bar', '.sb-pending-row', '.rt-stage', '.env-row']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height > 44) issues.push(`wrapped row ${sel}: height=${Math.round(r.height)}px`);
      }
    }

    // No system <select> or checkbox controls in sandbox surfaces.
    for (const sel of ['.set-pane', '.sb-bar', '.sb-diff-pane']) {
      for (const container of document.querySelectorAll(sel)) {
        if (container.querySelector('select, input[type=checkbox], input[type=radio]')) {
          issues.push(`system form control inside ${sel}`);
        }
      }
    }

    return issues;
  }, { roles: ROLES, selectors });
  assert.deepEqual(result, [], `${label} @ ${width}px craft issues`);
}

async function snapWidths(page, name, auditSelectors = []) {
  const paths = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 760 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await auditCraft(page, name, width, auditSelectors);
    const out = path.join(SHOTS_DIR, `${name}-${width}.png`);
    await page.screenshot({ path: out, animations: 'disabled', caret: 'hide' });
    paths.push(out);
  }
  return paths;
}

// 1. Settings › Projects (Sandbox image + network) and New session visibility before/after image is set.
async function checkSettingsAndNewSession(browser, url, shots) {
  const records = baseRecords();
  require('./session-choices-check.cjs').addChoices(records, records.agents[0].checked);
  const page = await openR6(browser, url, {
    records,
    hostConfig: { environments: [], sandboxes: [] },
  });
  try {
    // Before sandbox_image is set: New session must NOT show Environment / Sandbox.
    await page.locator('.bar .newt').click();
    await page.locator('#session-sheet').waitFor();
    assert.equal(await page.locator('.session-environment').count(), 0, 'No Sandbox choice before image is configured');
    shots.push(...await snapWidths(page, 'new-session-before-sandbox', ['.session-environment','[role=menuitemradio]']));
    await page.keyboard.press('Escape');

    // Open Settings › Projects: verify Sandbox image and Sandbox network rows.
    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'projects' }));
    const imageInput = page.getByLabel('payments-api sandbox image');
    await imageInput.waitFor();

    // Invalid image refused inline without sending put.
    await imageInput.fill('--privileged');
    await imageInput.press('Enter');
    await page.locator('.sb-image-err').waitFor();
    assert.match(await page.locator('.sb-image-err').textContent(), /dash/i);
    assert.equal(await page.evaluate(() => __fake.puts.some((p) => p.patch?.sandbox_image)), false);

    // Valid image accepted and saved.
    await imageInput.fill('debian:bookworm');
    await imageInput.press('Enter');
    await page.waitForFunction(() => __ws.records.projects.get('019a8b6c-7d10-7000-8000-000000000101')?.sandbox_image === 'debian:bookworm');
    assert.equal(await page.locator('.sb-image-err').count(), 0);

    // Network choice updates project record (None -> Model providers).
    const netGroup = page.getByRole('radiogroup', { name: 'payments-api sandbox network' });
    await netGroup.getByRole('radio', { name: 'None' }).click();
    await page.waitForFunction(() => __ws.records.projects.get('019a8b6c-7d10-7000-8000-000000000101')?.sandbox_network === 'none');
    await netGroup.getByRole('radio', { name: 'Model providers' }).click();
    await page.waitForFunction(() => __ws.records.projects.get('019a8b6c-7d10-7000-8000-000000000101')?.sandbox_network === 'providers');

    shots.push(...await snapWidths(page, 'settings-project-sandbox', ['.set-pane']));
    await page.evaluate(() => __ws.dismiss());

    await page.locator('.bar .newt').click();
    await page.locator('#session-sheet').waitFor();
    await page.locator('[aria-label="Environment"]').click();
    await page.locator('[role=menuitemradio]', { hasText: 'Sandbox' }).waitFor();
    assert.match(
      await page.locator('[role=menuitemradio]', { hasText: 'Sandbox' }).textContent(),
      /Sandbox.*Model providers/,
    );
    assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['This computer', 'SandboxModel providers']);
    // A configured sandbox and a saved remote share the same destination menu.
    await page.evaluate(() => {
      __r6Host.environments.push({id:'22222222-2222-7222-8222-222222222222',name:'Devbox',hops:[{kind:'ssh',host:'devbox'}],state:'offline',offline:true});
      __r6Host.emitEnvironments();
    });
    await page.getByRole('menuitemradio',{name:'Devbox',exact:true}).waitFor();
    shots.push(...await snapWidths(page, 'new-session-with-sandbox', ['.session-environment','[role=menuitemradio]']));

    // Pick Sandbox, start Claude Code -> calls host.sandbox_start and renders rollout steps.
    await page.locator('[role=menuitemradio]', { hasText: 'Sandbox' }).click();
    assert.equal(await page.locator('.session-environment .choice-name').textContent(), 'SandboxModel providers');
    await page.getByRole('button',{name:'Start Claude Code',exact:true}).click();

    await page.locator(`[data-rollout="${SANDBOX_ID}"]`).waitFor();
    const startCall = await page.evaluate(() => __r6Host.log.find((e) => e.name === 'host.sandbox_start'));
    assert.ok(startCall, 'host.sandbox_start must be called');
    assert.equal(startCall.args.image, 'debian:bookworm');
    assert.equal(startCall.args.network, 'providers');
    assert.equal(startCall.args.agent, 'claude');

    // Progress rollout to push step and photograph.
    await page.evaluate((id) => {
      const attempt = __ws.envStore.rollouts.get(id).attempt;
      __r6Host.emitProgress({ target: id, attempt, generation: 1, phase: 'probe', os: 'linux', arch: 'aarch64' });
      __r6Host.emitProgress({ target: id, attempt, generation: 1, phase: 'push', os: 'linux', arch: 'aarch64', sent: 4_200_000, total: 9_800_000 });
    }, SANDBOX_ID);
    await page.locator('.rt-stage', { hasText: 'Start sandbox' }).waitFor();
    shots.push(...await snapWidths(page, 'sandbox-rollout', ['.rt-pane']));
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

// 2. Active sandbox session (Sandbox tag, SandboxBar with network label + End sandbox, Environments row, Missing agent, Diff review Keep/Discard).
async function checkActiveSandboxAndDiff(browser, url, shots) {
  const sb = sampleSandbox({changedGitlink:true, removed_files:[{path:'build/cache.bin', bytes:1048576}]});
  const sbEnv = {
    id: SANDBOX_ID,
    name: sb.name,
    hops: [{ kind: 'docker', container: sb.container, runtime: 'docker' }],
    state: 'online',
    offline: false,
    sandbox: true,
    sandbox_image: sb.image,
    sandbox_network: sb.network,
    machine: { build: '4.0.2', os: 'linux', arch: 'aarch64' },
  };
  const recs = baseRecords({
    projectPatch: { sandbox_image: 'debian:bookworm', sandbox_network: 'providers' },
    records: {
      terminals: [
        { id: TERM_LOCAL, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Audit invoices', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/payments-api' },
        { id: TERM_SANDBOX, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Rewrite token checks', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/work' },
      ],
      sessions: [
        { id: SESS_LOCAL, rev: 1, project_id: PROJ_ID, terminal_id: TERM_LOCAL, thought_id: null, agent: 'claude', name: 'Audit invoices', cwd: '/Users/sam/work/payments-api', state: 'idle', activity: [], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-local' },
        { id: SESS_SANDBOX, rev: 1, project_id: PROJ_ID, terminal_id: TERM_SANDBOX, thought_id: null, agent: 'claude', name: 'Rewrite token checks', cwd: '/work', state: 'working', activity: ['Editing src/auth.ts'], turn: 2, adopted: true, lost: false, exit: null, resume: null },
      ],
      layouts: [
        { id: PROJ_ID, rev: 1, tree: { tree: { id: 'p1', tabs: [TERM_LOCAL, TERM_SANDBOX], active: TERM_SANDBOX }, selected: 'p1', background: [], sizes: {} } },
      ],
      screens: {
        [TERM_LOCAL]: 'sam@laptop ~/work/payments-api\n❯ ',
        [TERM_SANDBOX]: 'sandbox@payments-api /work\n❯ claude --dangerously-skip-permissions\nUpdating src/auth.ts…\n',
      },
    },
  });

  const page = await openR6(browser, url, {
    records: recs,
    hostConfig: { environments: [sbEnv], sandboxes: [sb] },
  });
  try {
    // Bind TERM_SANDBOX to SANDBOX_ID in envStore (stage-1/stage-2 tab target mapping).
    await page.evaluate(({ term, target }) => {
      __ws.envStore.tabTarget.set(term, target);
      __motion.redraw();
    }, { term: TERM_SANDBOX, target: SANDBOX_ID });

    // Verify SandboxBar and Sandbox tag on tab and sidebar row.
    const bar = page.locator(`[data-sandbox-bar="${SANDBOX_ID}"]`);
    await bar.waitFor();
    await page.waitForFunction((id) => (__ws.text(id) || '').includes('sandbox@payments-api'), TERM_SANDBOX);
    const surfaceHeight = await page.locator('.pane.focus .surface').evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(surfaceHeight > 200, `Terminal surface must stay visible below SandboxBar (got ${surfaceHeight}px)`);
    assert.equal(await bar.locator('[data-sandbox-network]').textContent(), 'Model providers');
    assert.equal(await page.locator(`.tab[data-id="${TERM_SANDBOX}"] .env-tag`).textContent(), 'Sandbox');
    const sideTags = await page.locator('.side .env-tag').allTextContents();
    assert.ok(sideTags.includes('Sandbox'), 'Sidebar row must show quiet Sandbox tag');
    shots.push(...await snapWidths(page, 'sandbox-session-active', ['.sb-bar', '.side', '.tabs']));

    const reason = "The sandbox stopped because this computer's disk has less than 5 GB free.";
    await page.evaluate(reason => {
      Object.assign(__r6Host.sandboxes[0], {state:'awaiting_settle', stop_reason:reason});
      __r6Host.emitSandboxes();
    }, reason);
    await page.locator('[data-sandbox-pending]').getByText(reason, {exact:true}).waitFor();
    assert.equal(await page.locator('[data-sandbox-pending] .diff').count(), 0);
    assert.equal(await page.getByRole('button', {name:'Review sandbox diff'}).count(), 1);
    shots.push(...await snapWidths(page, 'sandbox-disk-stop', ['.sb-pending-list']));
    await page.evaluate(() => {
      delete __r6Host.sandboxes[0].stop_reason;
      __r6Host.sandboxes[0].state = 'running';
      __r6Host.emitSandboxes();
    });

    // Settings › Environments shows live Sandbox row and sandbox-specific End confirmation.
    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'environments' }));
    await page.locator(`[data-env-id="${SANDBOX_ID}"]`).waitFor();
    assert.equal(await page.locator(`[data-env-id="${SANDBOX_ID}"] .env-kind`).textContent(), 'Sandbox');
    await page.locator(`[data-env-id="${SANDBOX_ID}"] .env-rm`).click({ force: true });
    await page.locator(`[data-removing-env="${SANDBOX_ID}"]`).waitFor();
    assert.match(await page.locator(`[data-removing-env="${SANDBOX_ID}"]`).textContent(), /Unkept changes wait in its diff\./);
    await page.getByRole('button', { name: 'Keep running' }).click();
    await page.evaluate(() => __ws.dismiss());

    // Click End sandbox -> host.sandbox_end runs, diff tab opens immediately with Keep & Discard.
    await bar.getByRole('button', { name: 'End sandbox' }).click();
    const diffPane = page.locator(`[data-sandbox-diff="${SANDBOX_ID}"]`);
    await diffPane.waitFor();
    await diffPane.getByRole('button',{name:'Git settings changed .gitattributes'}).waitFor();
    await diffPane.getByRole('button',{name:'Made executable src/auth.ts'}).waitFor();
    assert.match(await diffPane.textContent(), /src\/auth\.ts/);
    assert.match(await diffPane.textContent(), /src\/sandbox-note\.txt/);
    assert.match(await diffPane.locator('.sb-removed-row').textContent(), /Removed to free spacebuild\/cache.bin1,048,576 B/);
    const notices = diffPane.getByLabel('Sandbox review notices');
    assert.deepEqual(await notices.locator('.path').allTextContents(), ['.gitattributes', 'src/auth.ts', 'vendor/lib']);
    assert.ok(await notices.evaluate(el => el.getBoundingClientRect().bottom <= el.parentElement.querySelector('.files:not(.sb-review-notices)').getBoundingClientRect().top + 1));
    assert.match(await diffPane.textContent(), /Keep in main/);
    assert.match(await diffPane.textContent(), /Discard sandbox changes/);
    shots.push(...await snapWidths(page, 'sandbox-diff-review', ['.sb-diff-pane']));
    await notices.getByRole('button', { name: /vendor\/lib/ }).click();
    assert.match(await diffPane.locator('[id="sb-diff-vendor/lib"]').textContent(), /Subproject commit/);

    // Discard confirmation band appears inline and cancels cleanly.
    await diffPane.getByRole('button', { name: 'Discard sandbox changes' }).click();
    await diffPane.locator('.sb-discard-confirm').waitFor();
    await diffPane.getByRole('button', { name: 'Keep diff open' }).click();

    // The failed Keep leaves the copy available for an explicit Discard.
    await diffPane.getByRole('button', { name: 'Keep in main' }).click();
    await diffPane.getByText('Keep refused the changed submodule at vendor/lib.', {exact:true}).waitFor();
    const settleCall = await page.evaluate(() => __r6Host.log.find((e) => e.name === 'host.sandbox_settle'));
    assert.deepEqual(settleCall.args, { sandbox: SANDBOX_ID, keep: true });

    // Missing agent inside a sandbox container: leaves container unchanged.
    await page.evaluate(({ id, proj, env }) => {
      __ws.envStore.setEnvironments([env]);
      const tabId = '019a8b6c-7d10-7000-8000-000000000299';
      __ws.envStore.registerRemoteTab({ target: id, id: tabId, project: proj, agent: 'claude', title: 'Start session', connecting: false });
      __ws.envStore.setMissingAgent({ target: id, id: tabId, project: proj, agent: 'claude' });
      __ws.setLayout(proj, (l) => __ws.L.open(l, tabId));
      __motion.redraw();
    }, { id: SANDBOX_ID, proj: PROJ_ID, env: sbEnv });
    const missing = page.locator(`[data-missing-agent="${SANDBOX_ID}"]`);
    await missing.waitFor();
    assert.match(await missing.textContent(), /No agent installed in Sandbox \(payments-api\)/);
    assert.match(await missing.textContent(), /Align52 leaves the container unchanged\./);
    shots.push(...await snapWidths(page, 'sandbox-missing-agent', ['.rt-pane']));

    const large = sampleSandbox({id:'66666666-6666-7666-8666-666666666668', name:'Packaging sandbox', state:'awaiting_settle', oversized:'release/archive.tar', low_disk_discard_bytes:12345678, removed_files:[{path:'build/archive',bytes:3000000000}]});
    await page.evaluate(row => { __r6Host.sandboxes.push(row); __r6Host.emitSandboxes(); }, large);
    await page.locator('.sb-pending-row').filter({hasText:large.name}).getByRole('button').click();
    const refused = page.locator(`[data-sandbox-diff="${large.id}"]`);
    await refused.getByText('Changes exceed 2 GiB').waitFor();
    assert.equal(await refused.locator('.sb-size-row bdi').textContent(), large.oversized);
    assert.ok(await refused.getByRole('button', {name:'Keep in main'}).isDisabled());
    assert.ok(await refused.getByRole('button', {name:'Discard sandbox changes'}).isEnabled());
    await refused.getByText('Removed to free space').waitFor();
    await refused.getByText('Below the disk floor after recovery').waitFor();
    assert.equal(await refused.getByRole('button', {name:'Discard sandbox changes'}).getAttribute('data-rank'), 'primary');
    shots.push(...await snapWidths(page, 'sandbox-oversized', ['.sb-size-row', '.sb-diff-actions']));

    // A second sandbox with unchanged gitlinks can still Keep from the review.
    const ordinary = sampleSandbox({id:'66666666-6666-7666-8666-666666666667', name:'Ordinary sandbox', state:'awaiting_settle'});
    await page.evaluate(row => { __r6Host.sandboxes.push(row); __r6Host.emitSandboxes(); }, ordinary);
    await page.locator('.sb-pending-row').filter({hasText:ordinary.name}).getByRole('button').click();
    const ordinaryDiff = page.locator(`[data-sandbox-diff="${ordinary.id}"]`);
    await ordinaryDiff.getByRole('button', { name: 'Keep in main' }).click();
    assert.equal(await ordinaryDiff.locator('[data-sandbox-settled]').textContent(), 'Kept in main');
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const srv = await serve(path.join(root, 'ui/dist'));
  const browser = await engine.launch({ headless: true });
  const shots = [];
  try {
    await checkSettingsAndNewSession(browser, srv.url, shots);
    await checkActiveSandboxAndDiff(browser, srv.url, shots);
  } finally {
    await browser.close();
    await srv.close();
  }
  console.log(`remote-r6-check OK (${browser.browserType().name()}, ${shots.length} photographs in ${SHOTS_DIR})`);
  for (const p of shots) console.log('  ' + path.relative(root, p));
}

module.exports = {baseRecords, sampleSandbox, fixtureHostInit};
if (require.main === module) main().catch((err) => {
  console.error(err);
  process.exit(1);
});
