// Package R3 page checks and WebKit photographs at 720 and 1180 px against a fixture host
// speaking the window-to-host environment protocol.
// Usage: node scripts/remote-r3-check.cjs [--webkit] [--look-notes] [--shots=<dir>]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open } = require('./motion-pages.cjs');

const root = path.resolve(__dirname, '..');
const LOCAL_TARGET = '00000000-0000-0000-0000-000000000000';
const ENV_UBUNTU = '11111111-1111-7111-8111-111111111111';
const ENV_DEVBOX = '22222222-2222-7222-8222-222222222222';
const ENV_STAGING = '33333333-3333-7333-8333-333333333333';
const ENV_API_DEV = '44444444-4444-7444-8444-444444444444';
const ENV_TEST_RUN = '55555555-5555-7555-8555-555555555555';

const PROJ_ID = '019a8b6c-7d10-7000-8000-000000000101';
const SCRATCH_ID = '019a8b6c-7d10-7000-8000-000000000102';
const TERM_LOCAL = '019a8b6c-7d10-7000-8000-000000000201';
const SESS_LOCAL = '019a8b6c-7d10-7000-8000-000000000301';
const TERM_STAGING = '019a8b6c-7d10-7000-8000-000000000202';
const SESS_STAGING = '019a8b6c-7d10-7000-8000-000000000302';
const Q_STAGING = '019a8b6c-7d10-7000-8000-000000000402';
const TERM_DEVBOX = '019a8b6c-7d10-7000-8000-000000000203';
const SESS_DEVBOX = '019a8b6c-7d10-7000-8000-000000000303';
const TERM_API_DEV = '019a8b6c-7d10-7000-8000-000000000204';

const WIDTHS = [1180, 720];
const SHOTS_ARG = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS_DIR = SHOTS_ARG ? path.resolve(SHOTS_ARG.slice('--shots='.length)) : path.join(root, 'output/remote-r3');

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
  const now = Date.UTC(2026, 11, 9, 14, 0, 0);
  return {
    projects: [
      { id: PROJ_ID, rev: 1, name: 'payments-api', folder: '/Users/sam/work/payments-api', kind: 'folder', color: '#7aa2f7', git: true, isolate: 'busy', open: true, available: true },
      { id: SCRATCH_ID, rev: 1, name: 'Scratch', folder: '', kind: 'scratch', color: '', git: false, isolate: 'never', open: true, available: true },
    ],
    agents: [
      { id: 'claude', name: 'Claude Code', program: 'claude', shell_observer: true, supported: true, rev: 1, checked: now, own: false, note: null, checks: true, options: [], installed: true, command_fails: null, version: '2.1.0', signed_in: true, identity: 'test@example.invalid', stale: false, limited: null, events: true, resume: true, permissions: 'terminal', questions: 'terminal' },
      { id: 'codex', name: 'Codex', program: 'codex', shell_observer: true, supported: true, rev: 1, checked: now, own: false, note: null, checks: true, options: [], installed: true, command_fails: null, version: '1.8.0', signed_in: true, identity: 'test@example.invalid', stale: false, limited: null, events: true, resume: true, permissions: 'terminal', questions: 'terminal' },
    ],
    terminals: [
      { id: TERM_LOCAL, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Refactor auth', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/payments-api' },
    ],
    sessions: [
      { id: SESS_LOCAL, rev: 1, project_id: PROJ_ID, terminal_id: TERM_LOCAL, thought_id: null, agent: 'claude', name: 'Refactor auth', cwd: '/Users/sam/work/payments-api', state: 'working', activity: ['Editing auth.ts'], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-local' },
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
    ...extra,
  };
}

const linkedProject = {project:PROJ_ID, owner:LOCAL_TARGET, owner_project_id:PROJ_ID, members:[
  {target:LOCAL_TARGET, project_id:PROJ_ID, checkout:'/Users/sam/work/payments-api'},
  {target:ENV_DEVBOX, project_id:'019a8b6c-7d10-7000-8000-000000000103', checkout:'/home/sam/payments-api'},
]};
function defaultEnvironments() {
  return [
    { id: ENV_UBUNTU, name: 'Ubuntu', hops: [{ kind: 'wsl', distro: 'Ubuntu' }], state: 'offline', offline: true, asleep: true },
    { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false, machine: { build: '4.0.2', os: 'linux', arch: 'x86_64', home: '/home/sam', data: '/home/sam/.local/share/align52', capabilities: ['core', 'containers'] } },
    { id: ENV_STAGING, name: 'staging', hops: [{ kind: 'ssh', host: 'sam@staging' }], state: 'offline', offline: true },
    { id: ENV_API_DEV, name: 'api-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'api-dev', runtime: 'docker' }], state: 'online', offline: false },
    { id: ENV_TEST_RUN, name: 'test-run', hops: [{ kind: 'docker', container: 'test-run', runtime: 'docker' }], state: 'online', offline: false, sandbox: true },
  ];
}

function defaultDiscovered() {
  return [
    { name: 'buildbox', hops: [{ kind: 'ssh', host: 'sam@buildbox' }], source: 'ssh_config' },
    { name: 'Debian', hops: [{ kind: 'wsl', distro: 'Debian' }], source: 'wsl' },
    { name: 'web-dev', hops: [{ kind: 'docker', container: 'web-dev', runtime: 'docker' }], source: 'container', parent: null },
    { name: 'worker-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'worker-dev', runtime: 'docker' }], source: 'container', parent: 'devbox' },
  ];
}

// Injects a contract-faithful stage-1 fixture host into the browser page before scripts run.
function fixtureHostInit(config) {
  return `(() => {
    const cfg = ${JSON.stringify(config)};
    let environments = structuredClone(cfg.environments || []);
    let discovered = structuredClone(cfg.discovered || []);
    const boardOwners = new Set(cfg.boardOwners || []);
    const containersByTarget = cfg.containersByTarget || {};
    const folders = cfg.folders || {};
    let nextUuid = 1;
    let nextAttempt = 1;
    const log = [];
    const answers = [];
    const cancelled = [];

    window.__r3Host = {
      log,
      answers,
      cancelled,
      get environments() { return environments; },
      setEnvironments(list) {
        environments = structuredClone(list);
        window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed');
      },
      emitProgress(payload) { window.__fake.emit(payload, 'environment_progress'); },
      emitPrompt(payload) { window.__fake.emit(payload, 'environment_prompt'); },
      emitLost(payload) { window.__fake.emit(payload, 'environment_lost'); },
      emitBack(payload) { window.__fake.emit(payload, 'environment_back'); },
      setRuntime(runtime) { cfg.runtime = runtime; },
      setFolderError(path, message) { folders[path] = { error: message }; },
      setFolderPage(path, page) { folders[path] = page; },
    };

    window.__remoteHost = (name, args) => {
      if (name === 'host.environment_answer') {
        log.push({ name, target: args.target, attempt: args.attempt, prompt: args.prompt, answered: args.answer !== null });
        answers.push({ target: args.target, attempt: args.attempt, prompt: args.prompt, answer: args.answer });
        return {};
      }
      log.push({ name, args: structuredClone(args) });
      if (name === 'host.environment_projects') return {v:1,projects:cfg.projects || [],separate:[]};
      if (name === 'host.environments_list') {
        return { environments: structuredClone(environments) };
      }
      if (name === 'host.environments_discover') {
        return { discovered: structuredClone(discovered) };
      }
      if (name === 'host.environment_containers') {
        const list = (containersByTarget[args.target] || {})[args.runtime] || [];
        return { containers: structuredClone(list) };
      }
      if (name === 'host.environment_add') {
        const id = '99999999-9999-7999-8999-' + String(nextUuid++).padStart(12, '0');
        const env = { id, name: args.name, hops: structuredClone(args.hops), state: 'offline', offline: true };
        environments.push(env);
        queueMicrotask(() => window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed'));
        return { environment: structuredClone(env) };
      }
      if (name === 'host.environment_remove') {
        if (boardOwners.has(args.target)) {
          const env = environments.find((e) => e.id === args.target);
          throw { code: 'conflict', message: 'Transfer the board owner from ' + (env?.name || 'this environment') + ' before removing it.' };
        }
        environments = environments.filter((e) => e.id !== args.target);
        queueMicrotask(() => window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed'));
        return {};
      }
      if (name === 'host.environment_connect') {
        const attempt = 'att-' + String(nextAttempt++).padStart(4, '0');
        return { attempt };
      }
      // The container runtime a sandbox would start on: none unless the scene names one.
      if (name === 'host.sandbox_runtime') return { runtime: cfg.runtime ?? null, running: !!cfg.runtime };
      if (name === 'host.environment_cancel') {
        cancelled.push(structuredClone(args));
        return {};
      }
      if (name === 'host.environment_create_folder') return window.__r3Host.createFolder(args);
      if (name === 'host.environment_folders') {
        const key = args.path || environments.find(e => e.id === args.target)?.machine?.home || cfg.defaultHome || '/home/sam';
        const pageKey = args.cursor ? key + '::' + args.cursor : key;
        const entry = folders[pageKey] || folders[key];
        if (!entry) throw { code: 'gone', message: 'The folder ' + key + ' does not exist.' };
        if (entry.error) throw { code: 'denied', message: entry.error };
        return { can_create: true, ...structuredClone(entry) };
      }
      throw { code: 'unknown', message: 'no call ' + name };
    };
  })();`;
}

async function openR3(browser, url, { records, hostConfig, init = '' }) {
  const page = await open(browser, {
    label: 'workspace',
    records,
    url,
    dpr: 1,
    viewport: { width: 1180, height: 760 },
    init: fixtureHostInit(hostConfig) + '\n' + init,
  });
  page.setDefaultTimeout(12000);
  await page.waitForFunction(() => window.__ws?.ui.ready && window.__ws?.envStore?.loaded, null, { polling: 25 });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

// Inspects DOM for nested boxes, off-role typography, single-line row wrapping, and forbidden "·" in R3 surfaces.
async function auditCraft(page, label, width, selectors = []) {
  const result = await page.evaluate(({ roles, selectors }) => {
    const issues = [];
    // 1. Nested box check (mirrors scripts/flat-check.cjs).
    const keys = 'button,kbd,[role=slider],[role=switch],.surface-chip,.plan-status';
    const pictures = 'img,video,canvas,iframe,svg,.ring-o,.sw,.st,.brand,.plan-mark,.env-mark';
    const frame = '.win,.main,.side,.bar,.rail,.deck,.pane,.surface,.tabs,.tabw,.scrim,.rt-pane';
    const root = document.querySelector('dialog[open],[role=dialog]') || document.body;
    const boxes = new Set();
    const ink = (c) => c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c);
    const hasEdge = (s) => ['Top', 'Right', 'Bottom', 'Left'].every((side) =>
      parseFloat(s['border' + side + 'Width']) > 0 && ink(s['border' + side + 'Color'])) ||
      /0px 0px 0px [1-9][\d.]*px/.test(s.boxShadow);
    const nameOf = (el) => el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : '');
    for (const field of document.querySelectorAll('.rt-prompt-input')) {
      const style = getComputedStyle(field);
      const box = field.closest('.kit-field-box');
      if (['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style['border' + side + 'Width']) !== 0) ||
          style.boxShadow !== 'none' || style.outlineStyle !== 'none' || !box || !box.querySelector('.kit-field-remaining'))
        issues.push('The sign-in field must use the borderless kit field family.');
    }
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || el.closest('.xterm,[hidden],[inert]') || !el.getClientRects().length) continue;
      const s = getComputedStyle(el);
      if (s.visibility !== 'visible' || +s.opacity === 0) continue;
      const noBorder = ['Top', 'Right', 'Bottom', 'Left'].every((side) => parseFloat(s['border' + side + 'Width']) === 0);
      const writing = el.matches('.kit-field-box, .kit-field-box .kit-field, .kit-field-remaining, .kit-field-cells') &&
        noBorder && s.boxShadow === 'none' && s.outlineStyle === 'none';
      if (writing || el.closest(keys) || el.closest(pictures) || el.matches(frame)) continue;
      const edged = hasEdge(s);
      const fill = ink(s.backgroundColor) || s.backgroundImage !== 'none';
      const rounded = ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].some((k) => parseFloat(s['border' + k + 'Radius']) > 0);
      const underline = /^rgba?\([^)]+\) 0px -?[12]px 0px 0px(?: inset)?$/.test(s.boxShadow);
      // The lower half of a highlighted action continues its button's wash across a flat seam.
      // A detached inset, an outline, or a separately rounded panel still counts as a box.
      const previous = el.previousElementSibling;
      if (previous?.matches('button') && fill && !edged && s.boxShadow === 'none' &&
          s.borderTopLeftRadius === '0px' && s.borderTopRightRadius === '0px') {
        const above = getComputedStyle(previous), a = previous.getBoundingClientRect(), b = el.getBoundingClientRect();
        if (above.backgroundColor === s.backgroundColor && above.borderBottomLeftRadius === '0px' &&
            above.borderBottomRightRadius === '0px' && a.bottom === b.top && a.left === b.left && a.right === b.right) continue;
      }
      if (!(edged || (fill && rounded) || (s.boxShadow !== 'none' && !underline) || el.matches('[role=dialog]'))) continue;
      boxes.add(el);
      for (let p = el; p !== root && p.parentElement && !p.matches(':popover-open');) {
        p = p.parentElement;
        if (boxes.has(p)) {
          issues.push(`nested box: ${nameOf(p)} > ${nameOf(el)}`);
          break;
        }
      }
    }

    // 2. Font role check on R3 elements (mirrors scripts/type-check.cjs).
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

    // 3. No "·" separator inside R3 elements.
    for (const sel of ['.env-pane', '.rt-pane', '.rf-sheet', '.session-where', '.env-offline-facts']) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.textContent.includes('·')) issues.push(`forbidden middot in ${sel}: ${el.textContent.trim()}`);
      }
    }

    // 4. Single-line rows must not wrap vertically beyond their row height.
    for (const sel of ['.env-row', '.env-found', '.rt-stage', '.rf-row']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height > 44) issues.push(`wrapped row ${sel}: height=${Math.round(r.height)}px`);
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

// ── Deliverable 1: Settings, "Environments" ────────────────────────────────────────────────────────────
async function checkFirstEnvironment(browser, url, shots) {
  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: { environments: [], discovered: defaultDiscovered().filter(d => !d.parent) },
  });
  try {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const environments = page.getByRole('tab', { name: /^Environments/ });
    await environments.click();
    const found = page.getByRole('list', { name: 'Discovered environments' });
    await found.waitFor();
    assert.deepEqual(await page.locator('.env-list .env-name').allTextContents(), ['This computer']);
    assert.deepEqual(await found.locator('.env-name').allTextContents(), ['buildbox', 'Debian', 'web-dev']);
    assert.equal(await page.getByRole('button', { name: 'Add environment', exact: true }).getAttribute('aria-expanded'), 'true');
    shots.push(...await snapWidths(page, 'settings-first-environment', ['.env-pane']));
    assert.equal(await environments.locator('kbd').isVisible(), true);
    await page.keyboard.press('Meta+5');
    await page.getByRole('tab', { name: /^Voice/, selected: true }).waitFor();
    await page.keyboard.press('Meta+3');
    await page.getByRole('tab', { name: /^Environments/, selected: true }).waitFor();
    await found.getByRole('button', { name: /^Add buildbox,/ }).click();
    await page.locator('.env-list .env-name', { hasText: 'buildbox' }).waitFor();
    assert.equal(await found.getByRole('button', { name: /^Add buildbox,/ }).count(), 0);
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }

  const empty = baseRecords({ sessions: [], terminals: [], layouts: [], screens: {} });
  empty.projects = empty.projects.filter(p => p.kind === 'scratch');
  const first = await openR3(browser, url, { records: empty, hostConfig: { environments: [], discovered: [] } });
  try {
    await first.getByRole('button', { name: 'Settings', exact: true }).click();
    await first.getByRole('tab', { name: /^Environments/ }).click();
    await first.getByRole('button', { name: 'Enter SSH address' }).click();
    await first.getByLabel('SSH address', { exact: true }).fill('sam@first-host');
    await first.getByRole('button', { name: 'Add SSH host' }).click();
    await first.locator('.env-list .env-name', { hasText: 'first-host' }).waitFor();
    assert.deepEqual(first.errors, []);
  } finally { await first.context().close(); }
}

async function checkSettingsEnvironments(browser, url, shots) {
  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: {
      environments: defaultEnvironments(),
      discovered: defaultDiscovered(),
      boardOwners: [ENV_DEVBOX],
    },
  });
  try {
    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'environments' }));
    await page.locator('[data-env-pane]').waitFor();

    // Verify list shows This computer + the four saved machines with kind, address, and state.
    const rows = await page.locator('.env-list .env-row').evaluateAll((els) =>
      els.map((el) => ({
        name: el.querySelector('.env-name')?.textContent.trim(),
        kind: el.querySelector('.env-kind')?.textContent.trim(),
        addr: el.title,
        state: el.querySelector('.env-state')?.textContent.trim() ?? 'Connected',
      })),
    );
    assert.deepEqual(rows, [
      { name: 'This computer', kind: 'Local', addr: 'localhost', state: 'Connected' },
      { name: 'Ubuntu', kind: 'WSL 2', addr: 'wsl://Ubuntu', state: 'Asleep' },
      { name: 'devbox', kind: 'SSH', addr: 'sam@devbox', state: 'Connected' },
      { name: 'staging', kind: 'SSH', addr: 'sam@staging', state: 'Offline' },
      { name: 'api-dev', kind: 'Container', addr: 'devbox / api-dev', state: 'Connected' },
    ]);

    // Click "+ Add environment" -> discovery lists SSH config, WSL, local container, remote container ahead of manual SSH.
    await page.getByRole('button', { name: 'Add environment' }).click();
    await page.locator('.env-found').first().waitFor();
    const found = await page.locator('.env-found').evaluateAll((els) =>
      els.map((el) => ({
        name: el.querySelector('.env-name')?.textContent.trim(),
        source: el.querySelector('.env-source')?.textContent.trim(),
        addr: el.querySelector('.env-addr')?.textContent.trim(),
      })),
    );
    assert.deepEqual(found, [
      { name: 'buildbox', source: 'SSH config', addr: 'sam@buildbox' },
      { name: 'Debian', source: 'Installed WSL distribution', addr: 'wsl://Debian' },
      { name: 'web-dev', source: 'Running on this computer', addr: 'local / web-dev' },
      { name: 'worker-dev', source: 'Running on devbox', addr: 'devbox / worker-dev' },
    ]);
    // Verify manual SSH entry stands AFTER discovered rows.
    const orderOk = await page.evaluate(() => {
      const lastFound = [...document.querySelectorAll('.env-found')].at(-1);
      const manual = document.querySelector('[data-env-manual]');
      return !!(lastFound && manual && (lastFound.compareDocumentPosition(manual) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.ok(orderOk, 'Enter SSH address must appear after discovered environments');

    // Photograph Settings › Environments with discovery open (matches rt-screens.html).
    shots.push(...await snapWidths(page, 'settings-environments', ['.env-pane']));

    // Add buildbox by picking from discovery.
    await page.locator('.env-found', { hasText: 'buildbox' }).click();
    await page.locator('.env-list .env-row .env-name', { hasText: 'buildbox' }).waitFor();
    assert.equal(await page.locator('.env-found', { hasText: 'buildbox' }).count(), 0);

    // Open "Enter SSH address", verify refusal on invalid input (leading dash / shell syntax), then add valid host.
    await page.getByRole('button', { name: 'Enter SSH address' }).click();
    const sshInput = page.getByLabel('SSH address');
    await sshInput.fill('-oProxyCommand=bad');
    await page.getByRole('button', { name: 'Add SSH host' }).click();
    await page.locator('.env-manual-err').waitFor();
    assert.match(await page.locator('.env-manual-err').textContent(), /dash/i);

    await sshInput.fill('alex@gpu-box');
    await page.getByRole('button', { name: 'Add SSH host' }).click();
    await page.locator('.env-list .env-row .env-name', { hasText: 'gpu-box' }).waitFor();

    // Close discovery panel to verify clean removal confirmation on staging.
    await page.getByRole('button', { name: 'Add environment' }).click();
    await page.locator('[data-env-discover]').waitFor({ state: 'detached' });

    // The remove key takes the pointer only while its row is hovered or focused.
    // A real press must stay centred and release on that same key.
    async function removeKey(id) {
      const item = page.locator(`[data-env-id="${id}"]`);
      const measure = () => item.evaluate(el => {
        const key = el.querySelector('.env-rm'), r = key?.getBoundingClientRect();
        const hit = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { row:el.getBoundingClientRect().toJSON(), scroll:el.closest('.set-pane')?.scrollTop,
          key:r?.toJSON(), hover:key?.matches(':hover'), active:key?.matches(':active'),
          pointer:key && getComputedStyle(key).pointerEvents, hit:hit?.tagName, onKey:!!hit && key.contains(hit),
          removing:el.querySelector('[data-removing-env]')?.dataset.removingEnv };
      });
      const removal = item.locator(`[data-removing-env="${id}"]`);
      let before, pressed;
      try {
        await item.locator('.env-row').hover();
        await item.locator('.env-rm').hover();
        before = await measure();
        await page.mouse.down();
        try { pressed = await measure(); } finally { await page.mouse.up(); }
        assert.ok(before.onKey && pressed.onKey && pressed.active &&
          ['x','y','width','height'].every(k => Math.abs(before.key[k] - pressed.key[k]) <= .5));
        await removal.waitFor({ state: 'visible' });
        return removal;
      } catch (error) {
        console.error('Environment removal', JSON.stringify({id, before, pressed, after:await measure()}));
        throw error;
      }
    }

    await page.locator('[data-env-discover]').waitFor({state:'detached'});
    // Remove only accepts a pointer on a hovered row. A forced click during
    // discovery's closing fold bypasses the hit test while the rows move.
    const requestRemoval = async id => {
      const row = page.locator(`[data-env-id="${id}"] .env-row`);
      const removal = page.locator(`[data-removing-env="${id}"]`);
      try {
        await row.hover();
        await row.locator('.env-rm').click();
        await removal.waitFor();
      } catch (error) {
        const state = await page.evaluate(id => {
          const key = document.querySelector(`[data-env-id="${id}"] .env-rm`);
          const box = key?.getBoundingClientRect();
          return { id, box, pointer:key && getComputedStyle(key).pointerEvents,
            hit:box && document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.outerHTML.slice(0,200),
            removing:document.querySelector('[data-removing-env]')?.dataset.removingEnv };
        },id);
        throw Error('Environment removal ' + JSON.stringify(state) + ' ' + error);
      }
      return removal;
    };

    // Board-owner removal refusal: devbox is marked as a board owner in this fixture.
    await requestRemoval(ENV_DEVBOX);
    await page.getByRole('button', { name: 'Remove devbox connection' }).click();
    await page.locator('.env-removal-err').waitFor();
    assert.match(await page.locator('.env-removal-err').textContent(), /Transfer the board owner from devbox/);
    await page.getByRole('button', { name: 'Keep connection' }).click();

    // Removing staging: shows what stays and what goes, Keep connection cancels, Remove staging connection removes it.
    const removal = await requestRemoval(ENV_STAGING);
    assert.match(await removal.textContent(), /Remote files and sessions stay on staging\./);
    shots.push(...await snapWidths(page, 'settings-environments-remove', ['.env-pane']));

    await page.getByRole('button', { name: 'Remove staging connection' }).click();
    await page.waitForFunction((id) => !document.querySelector(`[data-env-id="${id}"]`), ENV_STAGING);
    assert.equal(await page.locator(`[data-env-id="${ENV_STAGING}"]`).count(), 0);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

// ── Deliverable 2: Starting a session ──────────────────────────────────────────────────────────────────
async function checkNewSessionEnvironment(browser, url, shots) {
  const records = baseRecords();
  require('./session-choices-check.cjs').addChoices(records, records.agents[0].checked);
  // 2a. The local-only menu exposes the highlighted agent's controls immediately.
  const localPage = await openR3(browser, url, {
    records,
    hostConfig: { environments: [] },
  });
  try {
    // No runtime, one machine. Show the folder with no menu, and the sandbox's key dim.
    await localPage.evaluate(()=>__ws.openSessionSheet());
    await localPage.locator('#session-sheet').waitFor();
    await localPage.waitForFunction(() => __r3Host.log.filter((c) => c.name === 'host.sandbox_runtime').length >= 1);
    await localPage.locator('#session-sheet .sandbox-start[aria-disabled=true]').waitFor();
    assert.ok(await localPage.getByRole('button',{name:'Machine and folder'}).isDisabled());
    // A runtime found, asked again as the sheet opens: the key starts a sandbox. One that does not exist is no place.
    await localPage.keyboard.press('Escape');
    await localPage.locator('#session-sheet').waitFor({ state: 'detached' });
    await localPage.evaluate(() => __r3Host.setRuntime('docker'));
    await localPage.evaluate(()=>__ws.openSessionSheet());
    await localPage.locator('.session-where').waitFor();
    await localPage.locator('#session-sheet .sandbox-start:enabled:not([aria-disabled])').waitFor();
    assert.ok(await localPage.getByRole('button',{name:'Machine and folder'}).isDisabled(),'one place, nothing to choose');
    assert.match(await localPage.getByRole('button', { name: 'Machine and folder', exact: true }).innerText(), /This computer/);
    assert.match(await localPage.getByRole('button',{name:'Project',exact:true}).innerText(),/payments-api/);
    await localPage.getByRole('button',{name:'Agent',exact:true}).click();
    assert.deepEqual(await localPage.getByRole('menuitemradio').allTextContents(),['Claude Code','Codex']);
    await localPage.getByRole('menuitemradio',{name:'Claude Code'}).click();
    await localPage.getByRole('button',{name:'Effort'}).click();
    assert.equal(await localPage.getByRole('slider',{name:'Effort'}).getAttribute('aria-valuetext'),'Medium');
    shots.push(...await snapWidths(localPage, 'new-session-local', ['.session-where','[role=menuitemradio]']));
    // The host can keep the selected project in its own window. Deliver its actual one-use request.
    await localPage.evaluate(id => __ws.ui.out.add(id), PROJ_ID);
    await localPage.getByRole('slider', {name:'Effort'}).press('ArrowRight');
    await localPage.keyboard.press('Escape');
    await localPage.getByRole('button',{name:'Start',exact:true}).click();
    await localPage.waitForFunction(() => __fake.windows.some(w => w.do === 'front' && w.at?.startsWith('new-session:')));
    const request = await localPage.evaluate(() => __fake.windows.find(w => w.at?.startsWith('new-session:')));
    assert.equal(request.project, PROJ_ID);
    assert.equal(await localPage.evaluate(() => __fake.calls.includes('thought.capture')), false);
    const owner = await open(browser, {label:'workspace', records, url, inContext:localPage.context(), query:'?project='+PROJ_ID});
    try {
      await owner.waitForFunction(() => __ws.ui.ready);
      await owner.evaluate(at => __fake.emit({do:'focus', at}), request.at);
      await owner.waitForFunction(() => __fake.sent?.effort === 'high');
      assert.equal(await owner.evaluate(() => __fake.sent.project_id), PROJ_ID);
      assert.equal(await owner.evaluate(at => localStorage.getItem('align52.newSession.'+at.slice('new-session:'.length)), request.at), null);
    } finally { await owner.close(); }
    assert.deepEqual(localPage.errors, []);
  } finally {
    await localPage.context().close();
  }

  // 2b. Multiple environments: Environment row appears, expands to list environments, selects devbox, returns to agents.
  const multiPage = await openR3(browser, url, {
    records: {...records, targetAgents:{[ENV_DEVBOX]:records.agents},
      targetProjects:{[ENV_DEVBOX]:[{...records.projects[0],id:linkedProject.members[1].project_id,folder:linkedProject.members[1].checkout}]}},
    hostConfig: {
      projects: [linkedProject],
      environments: [
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false, generation:1 },
        { id: ENV_UBUNTU, name: 'Ubuntu', hops: [{ kind: 'wsl', distro: 'Ubuntu' }], state: 'offline', offline: true, asleep: true },
        { id: ENV_API_DEV, name: 'api-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'api-dev', runtime: 'docker' }], state: 'online', offline: false },
      ],
    },
  });
  try {
    await multiPage.evaluate(()=>__ws.openSessionSheet());
    await multiPage.locator('#session-sheet').waitFor();
    await multiPage.locator('#session-sheet button[aria-label="Machine and folder"]').waitFor();
    assert.equal(await multiPage.locator('.session-where .machine').textContent(), 'This computer');

    // Expand environments list and select devbox, then re-open list to photograph matching rt-screens.html.
    await multiPage.locator('#session-sheet button[aria-label="Machine and folder"]').click();
    await multiPage.locator('[role=menuitemradio]').first().waitFor();
    // The chooser only lists available environments.
    assert.equal(await multiPage.getByRole('menuitemradio',{name:'Claude Code',exact:true}).count(), 0);
    await multiPage.getByRole('menuitemradio',{name:/devbox/}).click();
    assert.equal(await multiPage.locator('.session-where .machine').textContent(), 'devbox');
    await multiPage.getByRole('button',{name:'Agent',exact:true}).waitFor();

    // Re-expand to match the decided screen's open environment list and photograph at 1180 and 720.
    await multiPage.locator('#session-sheet button[aria-label="Machine and folder"]').click();
    await multiPage.getByRole('menuitemradio',{name:/devbox/,checked:true}).waitFor();
    await multiPage.mouse.move(10, 10);
    shots.push(...await snapWidths(multiPage, 'new-session-multi', ['.session-where','[role=menuitemradio]']));

    // Pick devbox again and verify collapsed menu with devbox selected.
    await multiPage.getByRole('menuitemradio',{name:/devbox/}).click();
    assert.equal(await multiPage.locator('.session-where .machine').textContent(), 'devbox');
    for (const width of WIDTHS) {
      await multiPage.setViewportSize({ width, height: 760 });
      await multiPage.getByRole('button',{name:'Agent',exact:true}).click();
      for (const agent of ['Claude Code','Codex']) await multiPage.getByRole('menuitemradio',{name:agent}).click({trial:true});
      await multiPage.getByRole('menuitemradio',{name:'Claude Code'}).click();
    }
    // Choose model and effort in the collapsed menu. The departing core receives no capture.
    const menu = multiPage.locator('#session-sheet');
    await menu.getByRole('button', {name:'Agent',exact:true}).focus();
    await menu.getByRole('button', {name:'Model', exact:true}).click();
    await multiPage.getByRole('menuitemradio', {name:'Fast', exact:true}).click();
    await menu.getByRole('button',{name:'Effort'}).click();
    await menu.getByRole('slider', {name:'Effort'}).getByText('High',{exact:true}).click();
    await multiPage.mouse.move(0, 0);
    shots.push(...await snapWidths(multiPage, 'new-session-multi-choices', ['.session-where','[role=menuitemradio]']));
    await menu.getByRole('button',{name:'Start',exact:true}).click();
    const key = 'align52.environment.launch';
    const sent = await multiPage.evaluate(() => __fake.targetCapture);
    assert.deepEqual([sent.target, sent.args.project_id, sent.args.agent, sent.args.model, sent.args.effort],
      [ENV_DEVBOX,linkedProject.members[1].project_id,'claude','fast','high']);
    const launch = {target:sent.target, source:LOCAL_TARGET, project:PROJ_ID, agent:sent.args.agent,
      pick:{model:sent.args.model,effort:sent.args.effort}};
    assert.equal(launch.target, ENV_DEVBOX);
    assert.equal(launch.agent, 'claude');
    assert.deepEqual(launch.pick, {model:'fast', effort:'high'});
    assert.equal(await multiPage.evaluate(() => __fake.calls.includes('thought.capture')), false);

    // Exercise the same choices across a primary-target switch too.
    const remoteRecords = baseRecords({remoteRoute:{target:ENV_DEVBOX, generation:1}, terminals:[], sessions:[], layouts:[]});
    const remoteProject = '019a8b6c-7d10-7000-8000-000000000103';
    Object.assign(remoteRecords.projects[0], {id:remoteProject, folder:'/home/sam/payments-api'});
    remoteRecords.agents = records.agents;
    const openDestination = request => openR3(browser, url, {
      records:remoteRecords, hostConfig:{environments:defaultEnvironments()},
      init:`sessionStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(request))});`,
    });
    const destination = await openDestination(launch);
    try {
      await destination.waitForFunction(() => __fake.sent);
      const {agent, model, effort, project_id} = await destination.evaluate(() => __fake.sent);
      assert.deepEqual({agent, model, effort, project_id}, {agent:'claude', model:'fast', effort:'high', project_id:remoteProject});
      assert.equal(await destination.evaluate(key => sessionStorage.getItem(key), key), null);
      await destination.evaluate(id=>__ws.show(id),remoteProject);
      await destination.evaluate(()=>__ws.openSessionSheet());
      const place=destination.locator('#session-sheet').getByRole('button',{name:'Machine and folder'});
      assert.equal(await place.textContent(),'devbox~/payments-api');
      assert.ok(await place.isDisabled());
      await destination.getByRole('button',{name:'Start',exact:true}).waitFor();
      assert.deepEqual(destination.errors, []);
    } finally { await destination.context().close(); }
    // Carry a real Scratch choice through the reload. The destination has
    // a different Scratch id and a folder already open.
    const source = await openR3(browser, url, {
      records: {...records, targetAgents:{[ENV_DEVBOX]:records.agents}},
      hostConfig:{environments:defaultEnvironments().filter(e => e.id === ENV_DEVBOX).map(e => ({...e, generation:1}))},
    });
    const remoteScratch = '019a8b6c-7d10-7000-8000-000000000104';
    Object.assign(remoteRecords.projects[1], {id:remoteScratch, folder:'/home/sam/.local/share/align52/scratch'});
    try {
      await source.evaluate(()=>__ws.openSessionSheet());
      await source.locator('#session-sheet button[aria-label=Project]').click();
      await source.getByRole('menuitemradio', {name:'Scratch'}).click();
      await source.locator('#session-sheet button[aria-label="Machine and folder"]').click();
      await source.getByRole('menuitemradio', {name:'devbox'}).click();
      await source.getByRole('button', {name:'Start',exact:true}).click();
      const request = await source.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key);
      assert.equal(request.scratch, true);
      const dest = await openDestination(request);
      try {
        await dest.waitForFunction(() => __fake.sent || document.querySelector('.rf-sheet'));
        assert.equal(await dest.locator('.rf-sheet').count(), 0);
        assert.equal(await dest.evaluate(() => __fake.sent.project_id), remoteScratch);
        assert.equal(await dest.evaluate(() => __fake.calls.includes('project.add')), false);
      } finally { await dest.context().close(); }
    } finally { await source.context().close(); }
    remoteRecords.agents[0].choices.models = remoteRecords.agents[0].choices.models.filter(m => m.id !== 'fast');
    const unavailable = await openDestination(launch);
    try {
      await unavailable.getByText('Claude Code has not offered the selected model on devbox. Choose a model in New session.', {exact:true}).waitFor();
      assert.equal(await unavailable.evaluate(() => __fake.calls.includes('thought.capture')), false);
    } finally { await unavailable.context().close(); }
    remoteRecords.prefs.push({id:'session_defaults', rev:1, value:[{agent:'claude', effort:'max'}]});
    const defaults = await openDestination({...launch, pick:{}});
    try {
      await defaults.waitForFunction(() => __fake.sent?.effort === 'max');
      assert.equal(await defaults.evaluate(() => __fake.sent.model), undefined);
    } finally { await defaults.context().close(); }
    assert.deepEqual(multiPage.errors, []);
  } finally {
    await multiPage.context().close();
  }
}

// ── Deliverable 3: First connection & next connection ──────────────────────────────────────────────────
async function checkFirstRollout(browser, url, shots) {
  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: {
      projects: [linkedProject],
      environments: [
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'offline', offline: true },
      ],
    },
  });
  try {
    const size = () => page.locator('#session-sheet').evaluate(el => [el.offsetWidth, el.offsetHeight]);
    await page.evaluate(()=>__ws.openSessionSheet());
    const initialSize = await size();
    await page.locator('#session-sheet button[aria-label="Machine and folder"]').click();
    await page.getByRole('menuitemradio',{name:/devbox/}).click();
    await page.waitForFunction(id => __ws.envStore.rollouts.has(id), ENV_DEVBOX);

    await page.locator(`[data-rollout="${ENV_DEVBOX}"]`).waitFor();
    const attempt1 = await page.evaluate(() => window.__ws.envStore.rollouts.get(window.__r3Host.environments[0].id).attempt);
    assert.ok(attempt1);

    // Drive all 4 stages deterministically through the contract's environment_progress event.
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitProgress({ target, attempt, generation: 1, phase: 'auth' });
      window.__r3Host.emitProgress({ target, attempt, generation: 1, phase: 'probe', os: 'linux', arch: 'x86_64' });
      window.__r3Host.emitProgress({ target, attempt, generation: 1, phase: 'push', sent: 1_050_000, total: 2_100_000 });
    }, { target: ENV_DEVBOX, attempt: attempt1 });

    await page.waitForFunction(() => document.querySelectorAll('.rt-stage[data-done="true"]').length === 2);

    assert.deepEqual(await size(), initialSize);
    await require('./review-shot.cjs')(page, 'remote-setup', async () => {
      assert.deepEqual(await size(), initialSize);
      const overflow = await page.locator('#session-sheet .session-status').evaluate(el =>
        [el, ...el.querySelectorAll('.rt-pane')].map(e => e.scrollHeight - e.clientHeight));
      assert.deepEqual(overflow, [0, 0], 'all setup steps and Cancel fit without scrolling');
    });

    // Complete push & hold terminal.open so all 4 completed steps are cleanly inspectable and photographed.
    await page.evaluate(({ target, attempt }) => {
      window.__fake.records.pendingReads = ['terminal.open'];
      window.__r3Host.emitProgress({ target, attempt, generation: 1, phase: 'push', sent: 2_100_000, total: 2_100_000 });
      window.__r3Host.emitProgress({ target, attempt, generation: 1, phase: 'ready' });
    }, { target: ENV_DEVBOX, attempt: attempt1 });

    await page.waitForFunction(() => document.querySelectorAll('.rt-stage[data-done="true"]').length === 4);
    const stageTexts = await page.locator('.rt-stage').evaluateAll((els) =>
      els.map((el) => [
        el.querySelector('.rt-num')?.textContent.trim(),
        el.querySelector('.rt-stage-name')?.textContent.trim(),
        el.querySelector('.rt-stage-detail')?.textContent.trim(),
      ]),
    );
    assert.deepEqual(stageTexts, [
      ['01', 'Sign in', 'sam@devbox'],
      ['02', 'Probe devbox', 'Linux x86_64'],
      ['03', 'Push Align52', '2.1 MB'],
      ['04', 'Connected', 'devbox'],
    ]);
    // Quiet env tag on the tab.
    assert.equal(await page.locator('.rt-pane-name').textContent(), 'devbox');

    shots.push(...await snapWidths(page, 'first-rollout', ['.rt-pane', '.tabs']));

    // Now test a SECOND connection to devbox: shows NONE of the 4 rollout steps and opens straight to the terminal.
    await page.evaluate(({ target, projId }) => {
      window.__fake.records.pendingReads = [];
      // Close the first-rollout tab so the next-connection photograph cleanly shows a fresh second connection.
      const prevTabs = [...window.__ws.ui.starting.keys()];
      for (const id of prevTabs) {
        window.__ws.ui.starting.delete(id);
        window.__ws.setLayout(projId, (l) => window.__ws.L.close(l, id));
      }
      window.__r3Host.setEnvironments([
        { id: target, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'offline', offline: true },
      ]);
    }, { target: ENV_DEVBOX, projId: PROJ_ID });

    await page.locator('#session-sheet').press('Escape');
    await page.evaluate(()=>__ws.openSessionSheet());
    await page.locator('#session-sheet').getByRole('button',{name:'Machine and folder'}).click();
    await page.getByRole('menuitemradio',{name:/devbox/}).click();
    await page.waitForFunction(([id,last]) => { const r = __ws.envStore.rollouts.get(id); return r && r.attempt !== last; }, [ENV_DEVBOX, attempt1]);

    // While connecting a second time, ZERO rollout steps are rendered!
    assert.equal(await page.locator('.rt-stage').count(), 0, 'Second connection must show none of the rollout steps');
    const attempt2 = await page.evaluate((id) => window.__ws.envStore.rollouts.get(id).attempt, ENV_DEVBOX);

    // A READY broadcast may arrive before the native host moves this page.
    // The local page must never start the selected remote agent.
    const before = await page.evaluate(() => window.__fake.calls.filter(c=>c.name === 'terminal.open').length);
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitProgress({ target, attempt, generation: 2, phase: 'probe' });
      window.__r3Host.emitProgress({ target, attempt, generation: 2, phase: 'ready' });
    }, { target: ENV_DEVBOX, attempt: attempt2 });
    assert.equal(await page.locator('.rt-stage').count(), 0);
    assert.equal(await page.evaluate(() => window.__fake.calls.filter(c=>c.name === 'terminal.open').length), before);
    const remoteRecords = baseRecords();
    remoteRecords.remoteRoute = { target: ENV_DEVBOX, generation: 2 };
    remoteRecords.screens[TERM_LOCAL] = 'sam@devbox ~/work/payments-api';
    const destination = await openR3(browser, url, { records: remoteRecords, hostConfig: {
      environments: [{ id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false }],
    } });
    try {
      await destination.waitForFunction(target => __ws.placeInFocus().target === target, ENV_DEVBOX);
      await destination.waitForFunction(id => __ws.text(id)?.includes('sam@devbox'), TERM_LOCAL);
      assert.equal(await destination.locator('.rt-stage').count(), 0);
      shots.push(...await snapWidths(destination, 'next-connection', ['.pane']));
    } finally { await destination.context().close(); }
    // Also verify failure state & cancel call work cleanly.
    await page.evaluate(({ target }) => {
      window.__r3Host.setEnvironments([
        { id: target, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'offline', offline: true },
      ]);
    }, { target: ENV_DEVBOX });
    await page.locator('#session-sheet').press('Escape');
    await page.evaluate(()=>__ws.openSessionSheet());
    await page.locator('#session-sheet').getByRole('button',{name:'Machine and folder'}).click();
    await page.getByRole('menuitemradio',{name:/devbox/}).click();
    await page.waitForFunction(([id,last]) => { const r = __ws.envStore.rollouts.get(id); return r && r.attempt !== last; }, [ENV_DEVBOX, attempt2]);
    const attempt3 = await page.evaluate((id) => window.__ws.envStore.rollouts.get(id).attempt, ENV_DEVBOX);
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitProgress({ target, attempt, generation: 3, phase: 'failed', code: 'timeout' });
    }, { target: ENV_DEVBOX, attempt: attempt3 });
    await page.locator('.rt-fail-body').waitFor();
    assert.match(await page.locator('.rt-fail-body').textContent(), /Connecting to devbox timed out\./);
    const legacy = 'This host requires keyboard-interactive sign-in, which needs OpenSSH 8.4 or newer.';
    await page.evaluate(({ target, attempt, code }) => {
      window.__r3Host.emitProgress({ target, attempt, generation: 3, phase: 'failed', code });
    }, { target: ENV_DEVBOX, attempt: attempt3, code: legacy });
    await page.locator('.rt-fail-body').getByText(legacy, { exact: true }).waitFor();
    assert.equal(await page.evaluate(()=>__r3Host.log.filter(c=>c.name==='host.environment_connect').length),3,
      'each opening has one connection, including when a result beats the agent lookup');
    shots.push(...await snapWidths(page, 'legacy-ssh-sign-in', ['.rt-fail-body']));
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

// ── Deliverable 4: Sign-in (all 4 prompts + strict secret leak audit) ──────────────────────────────────
async function checkSignIn(browser, url, shots) {
  const SECRET_PW = 'super-secret-password-987654';
  const SECRET_PP = 'super-secret-passphrase-123456';
  const SECRET_OTP = '849201';
  const consoleMessages = [];

  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: {
      projects: [linkedProject],
      environments: [
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'offline', offline: true },
      ],
    },
  });
  page.on('console', (m) => consoleMessages.push(m.text()));

  try {
    await page.evaluate(()=>__ws.openSessionSheet());
    await page.locator('#session-sheet button[aria-label="Machine and folder"]').click();
    await page.getByRole('menuitemradio',{name:/devbox/}).click();
    await page.locator(`[data-rollout="${ENV_DEVBOX}"]`).waitFor();
    const attempt = await page.evaluate((id) => window.__ws.envStore.rollouts.get(id).attempt, ENV_DEVBOX);

    // 4a. Password prompt
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitPrompt({ target, attempt, generation: 1, prompt: 'pr-pw', kind: 'password', label: 'Password for sam' });
    }, { target: ENV_DEVBOX, attempt });
    await page.locator('[data-signin="password"]').waitFor();
    assert.equal(await page.locator('[data-signin="password"] .key').textContent(), 'Connect to devbox');
    assert.equal(await page.locator('[data-signin="password"] .rt-quiet').textContent(), 'Cancel sign-in');
    await page.locator('[data-signin="password"] input').fill(SECRET_PW);
    shots.push(...await snapWidths(page, 'sign-in-password', ['.rt-prompt']));
    await page.getByRole('button', { name: 'Connect to devbox' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-signin="password"]'));

    // 4b. Key passphrase prompt
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitPrompt({ target, attempt, generation: 1, prompt: 'pr-pp', kind: 'passphrase', label: "Enter passphrase for key '/fixture/id_ed25519':" });
    }, { target: ENV_DEVBOX, attempt });
    await page.locator('[data-signin="passphrase"]').waitFor();
    assert.equal(await page.locator('[data-signin="passphrase"] .key').textContent(), 'Unlock key and connect to devbox');
    await page.locator('[data-signin="passphrase"] input').fill(SECRET_PP);
    shots.push(...await snapWidths(page, 'sign-in-passphrase', ['.rt-prompt']));
    await page.getByRole('button', { name: 'Unlock key and connect to devbox' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-signin="passphrase"]'));

    // 4c. One-time code prompt
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitPrompt({ target, attempt, generation: 1, prompt: 'pr-otp', kind: 'challenge', label: "(sam@devbox) Enter passphrase for key '/fixture/id_ed25519':" });
    }, { target: ENV_DEVBOX, attempt });
    await page.locator('[data-signin="challenge"]').waitFor();
    assert.equal(await page.locator('[data-signin="challenge"] .key').textContent(), 'Connect to devbox');
    assert.equal(await page.locator('[data-signin="challenge"] label').textContent(), "(sam@devbox) Enter passphrase for key '/fixture/id_ed25519':");
    assert.equal(await page.locator('[data-signin=challenge] input').getAttribute('type'), 'password');
    shots.push(...await snapWidths(page, 'sign-in-challenge', ['.rt-prompt']));
    await page.locator('[data-signin="challenge"] input').fill(SECRET_OTP);
    await page.getByRole('button', { name: 'Connect to devbox' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-signin="challenge"]'));

    // 4d. Unknown host key prompt
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitPrompt({
        target, attempt, generation: 1, prompt: 'pr-hk', kind: 'host_key',
        label: 'ED25519 fingerprint\nSHA256:LRc9+jdYYjhVtzIcH8gy7GFvjiPkUn0HkiED0Mv4xaQ',
      });
    }, { target: ENV_DEVBOX, attempt });
    await page.locator('[data-signin="host_key"]').waitFor();
    assert.equal(await page.locator('[data-signin="host_key"] .key').textContent(), 'Trust devbox and connect');
    assert.match(await page.locator('[data-signin="host_key"] .rt-finger').textContent(), /SHA256:LRc9\+jdYYjhVtzIcH8gy7GFvjiPkUn0HkiED0Mv4xaQ/);
    assert.match(await page.locator('[data-signin="host_key"] .rt-meaning').textContent(), /Accepting saves this key for future connections to devbox\./);
    shots.push(...await snapWidths(page, 'sign-in-host-key', ['.rt-prompt']));
    await page.getByRole('button', { name: 'Trust devbox and connect' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-signin="host_key"]'));

    // 4e. Cancel sends answer: null.
    await page.evaluate(({ target, attempt }) => {
      window.__r3Host.emitPrompt({ target, attempt, generation: 1, prompt: 'pr-cancel', kind: 'password', label: 'Password for sam' });
    }, { target: ENV_DEVBOX, attempt });
    await page.locator('[data-signin="password"] input').fill('abandoned-secret');
    await page.getByRole('button', { name: 'Cancel sign-in' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-signin="password"]'));

    // Verify exact answers delivered to host (and nowhere else).
    const received = await page.evaluate(() => window.__r3Host.answers);
    assert.deepEqual(received.map((a) => [a.prompt, a.answer]), [
      ['pr-pw', SECRET_PW],
      ['pr-pp', SECRET_PP],
      ['pr-otp', SECRET_OTP],
      ['pr-hk', 'yes'],
      ['pr-cancel', null],
    ]);

    // Strict security audit: NO typed secret appears in DOM, window.__ws, envStore, records, localStorage, or console logs!
    const leaked = await page.evaluate((secrets) => {
      const seen = [];
      const inspectText = (where, text) => {
        for (const s of secrets) if (text.includes(s)) seen.push(`${where} contains secret`);
      };
      inspectText('DOM', document.documentElement.innerHTML);
      for (const el of document.querySelectorAll('input,textarea')) {
        inspectText('input.value', el.value || '');
      }
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        inspectText(`localStorage[${k}]`, `${k}=${localStorage.getItem(k)}`);
      }
      const safeDump = (obj) => {
        const visited = new WeakSet();
        return JSON.stringify(obj, (_, val) => {
          if (val instanceof Map) return [...val.entries()];
          if (val instanceof Set) return [...val.values()];
          if (val && typeof val === 'object') {
            if (val instanceof Node || val instanceof Window) return undefined;
            if (visited.has(val)) return undefined;
            visited.add(val);
          }
          return val;
        });
      };
      inspectText('envStore', safeDump(window.__ws.envStore));
      inspectText('ui', safeDump(window.__ws.ui));
      inspectText('records', safeDump(window.__ws.records));
      return seen;
    }, [SECRET_PW, SECRET_PP, SECRET_OTP, 'abandoned-secret']);
    assert.deepEqual(leaked, [], 'Typed secrets must never leak into DOM, model, records, or storage');
    for (const s of [SECRET_PW, SECRET_PP, SECRET_OTP, 'abandoned-secret']) {
      assert.ok(!consoleMessages.some((m) => m.includes(s)), 'Typed secrets must never enter console logs');
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

// ── Deliverable 5: Rows (sidebar-states) ───────────────────────────────────────────────────────────────
async function checkSidebarStates(browser, url, shots) {
  const rec = baseRecords({
    terminals: [
      { id: TERM_LOCAL, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Refactor auth', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/payments-api', target: LOCAL_TARGET },
      { id: TERM_STAGING, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Check retries', agent: 'codex', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/home/sam/payments-api', target: ENV_STAGING },
      { id: TERM_DEVBOX, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Load test', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/home/sam/payments-api', target: ENV_DEVBOX },
    ],
    sessions: [
      { id: SESS_LOCAL, rev: 1, project_id: PROJ_ID, terminal_id: TERM_LOCAL, thought_id: null, agent: 'claude', name: 'Refactor auth', cwd: '/Users/sam/work/payments-api', state: 'working', activity: ['Working'], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-local', target: LOCAL_TARGET },
      { id: SESS_STAGING, rev: 1, project_id: PROJ_ID, terminal_id: TERM_STAGING, thought_id: null, agent: 'codex', name: 'Check retries', cwd: '/home/sam/payments-api', state: 'working', activity: ['Waiting'], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-staging', target: ENV_STAGING },
      { id: SESS_DEVBOX, rev: 1, project_id: PROJ_ID, terminal_id: TERM_DEVBOX, thought_id: null, agent: 'claude', name: 'Load test', cwd: '/home/sam/payments-api', state: 'working', activity: ['Running load test'], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-devbox', target: ENV_DEVBOX },
    ],
    questions: [
      { id: Q_STAGING, rev: 1, thought_id: null, session_id: SESS_STAGING, turn: 1, source: 'permission', prompt: 'Allow running cargo test?', detail: null, reply_via: 'terminal', state: 'open', answer: null, kind: 'confirm', target: ENV_STAGING },
    ],
    layouts: [
      { id: PROJ_ID, rev: 1, tree: { tree: { id: 'p1', tabs: [TERM_LOCAL, TERM_STAGING, TERM_DEVBOX], active: TERM_LOCAL }, selected: 'p1', background: [], sizes: {} } },
    ],
  });

  const page = await openR3(browser, url, {
    records: rec,
    hostConfig: {
      environments: [
        { id: ENV_STAGING, name: 'staging', hops: [{ kind: 'ssh', host: 'sam@staging' }], state: 'online', offline: false },
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false },
        { id: ENV_API_DEV, name: 'api-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'api-dev', runtime: 'docker' }], state: 'online', offline: false },
      ],
    },
  });
  try {
    // Wait for initial live cues to be recorded before simulating staging offline + devbox sleep + api-dev missing agent.
    await page.locator(`.srow[data-id="${TERM_STAGING}"]`).waitFor();

    // 1. staging goes offline (was waiting at prompt -> keeps Last seen waiting + amber mark + dimmed row).
    // 2. devbox loses connection with code 'sleep' -> Reconnecting after sleep (not dimmed offline).
    // 3. api-dev has no agent installed -> Start session row + MissingAgentPane with two actions.
    await page.evaluate(({ staging, devbox, apiDev, projId, termApi }) => {
      window.__r3Host.emitLost({ target: staging, generation: 2, code: 'network' });
      window.__r3Host.emitLost({ target: devbox, generation: 2, code: 'sleep' });
      // Seed api-dev target slice with zero installed agents and launch a session on api-dev.
      window.__ws.records.applyFor(apiDev, 1, { rev: 1, snap: true, sets: [] }, [{
        c: 'agents',
        put: [{ id: 'claude', name: 'Claude Code', program: 'claude', supported: true, rev: 1, checked: 1, own: false, note: null, checks: true, options: [], installed: false, command_fails: null, version: null, signed_in: null, identity: null, stale: false, limited: null, events: true, resume: true, permissions: null, questions: null }],
      }]);
      window.__ws.envStore.registerRemoteTab({ target: apiDev, id: termApi, project: projId, agent: 'claude', title: 'Start session', connecting: false });
      window.__ws.envStore.setMissingAgent({ target: apiDev, id: termApi, project: projId, agent: 'claude' });
      window.__ws.setLayout(projId, (l) => window.__ws.L.open(l, termApi));
    }, { staging: ENV_STAGING, devbox: ENV_DEVBOX, apiDev: ENV_API_DEV, projId: PROJ_ID, termApi: TERM_API_DEV });

    await page.locator(`[data-missing-agent="${ENV_API_DEV}"]`).waitFor();

    // Assert: local row has ZERO .env-tag; remote rows HAVE .env-tag.
    assert.equal(await page.locator(`.srow[data-id="${TERM_LOCAL}"] .env-tag`).count(), 0, 'Local session must have no env tag');
    assert.equal(await page.locator(`.srow[data-id="${TERM_STAGING}"] .env-tag`).textContent(), 'staging');
    assert.equal(await page.locator(`.srow[data-id="${TERM_DEVBOX}"] .env-tag`).textContent(), 'devbox');
    assert.equal(await page.locator(`.srow[data-id="${TERM_API_DEV}"] .env-tag`).textContent(), 'api-dev');

    // Assert: offline staging row is dimmed with "Offline" + "Last seen waiting" and keeps data-s="asks".
    const stagingRow = page.locator(`.srow[data-id="${TERM_STAGING}"] .row.s`);
    assert.equal(await stagingRow.getAttribute('data-offline'), 'true');
    assert.equal(await stagingRow.getAttribute('data-s'), 'asks');
    assert.match(await stagingRow.locator('.env-offline-facts').textContent(), /Offline\s*Last seen waiting/);

    // Assert: devbox row is NOT offline-dimmed and says "Reconnecting after sleep".
    const devboxRow = page.locator(`.srow[data-id="${TERM_DEVBOX}"] .row.s`);
    assert.equal(await devboxRow.getAttribute('data-offline'), null);
    assert.match(await devboxRow.textContent(), /Reconnecting after sleep/);

    // Assert: api-dev row says "No agent installed", tab has envtag "api-dev", pane has both exact actions.
    const apiRow = page.locator(`.srow[data-id="${TERM_API_DEV}"] .row.s`);
    assert.match(await apiRow.textContent(), /Start session/);
    assert.match(await apiRow.textContent(), /No agent installed/);
    assert.equal(await page.locator('.tabw.on .env-tag').textContent(), 'api-dev');
    assert.equal(await page.locator('.rt-missing-title').textContent(), 'No agent installed in api-dev');
    assert.equal(await page.locator('.rt-missing-sub').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Open shell in api-dev' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Choose environment' }).count(), 0);

    // Offline and reconnecting remote sessions must not be counted as live waiting/working in the rail or project header.
    assert.equal(await page.locator('.ws .needs-you, .ws [aria-label="A terminal waits"]').count(), 0);
    const rowOrder = await page.locator('.ws .srow').evaluateAll((els) => els.map((e) => e.dataset.id));
    assert.deepEqual(rowOrder, [TERM_LOCAL, TERM_STAGING, TERM_DEVBOX, TERM_API_DEV]);

    shots.push(...await snapWidths(page, 'sidebar-states', ['.side', '.rt-missing', '.tabs']));

    // Verify "Open shell in api-dev" replaces the notice with a live terminal in api-dev!
    await page.evaluate((termApi) => {
      window.__fake.records.screens[termApi] = 'root@api-dev:/work# ';
    }, TERM_API_DEV);
    await page.getByRole('button', { name: 'Open shell in api-dev' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-missing-agent]'));
    assert.equal(await page.locator('.tabw.on .env-tag').textContent(), 'api-dev');

    // Verify environment_back clears "Reconnecting after sleep" on devbox.
    await page.evaluate((devbox) => window.__r3Host.emitBack({ target: devbox, generation: 3 }), ENV_DEVBOX);
    await page.waitForFunction((id) => !document.querySelector(`.srow[data-id="${id}"]`)?.textContent.includes('Reconnecting'), TERM_DEVBOX);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

// ── Deliverable 6: Remote folder picker ────────────────────────────────────────────────────────────────
async function checkRemoteFolderPicker(browser, url, shots) {
  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: {
      environments: [
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false },
      ],
      defaultHome: '/home/sam',
      folders: {
        '/': { path: '/', entries: [{ name: 'home', path: '/home' }, { name: 'srv', path: '/srv' }] },
        '/home': { path: '/home', entries: [{ name: 'sam', path: '/home/sam' }] },
        '/home/sam': {
          path: '/home/sam',
          entries: [
            { name: 'work', path: '/home/sam/work' },
            { name: 'sandbox-experiments-with-a-very-long-directory-name-for-ellipsis-check', path: '/home/sam/sandbox-experiments-with-a-very-long-directory-name-for-ellipsis-check' },
          ],
          next: 'page-2',
        },
        '/home/sam::page-2': {
          path: '/home/sam',
          entries: [{ name: 'tools', path: '/home/sam/tools' }],
        },
        '/home/sam/work': {
          path: '/home/sam/work',
          entries: [
            { name: 'payments-api', path: '/home/sam/work/payments-api' },
            { name: 'billing-worker', path: '/home/sam/work/billing-worker' },
          ],
        },
        '/home/sam/work/payments-api': { path: '/home/sam/work/payments-api', entries: [] },
        '/srv': { error: 'Permission denied reading /srv.' },
      },
    },
  });
  try {
    // The remote chooser is addressed explicitly. New project always opens on this computer.
    await page.evaluate(target => __ws.open({kind:'remote-folder',target}), ENV_DEVBOX);
    await page.locator(`[data-remote-folder="${ENV_DEVBOX}"]`).waitFor();
    await page.locator('.rf-row', { hasText: 'work' }).waitFor();

    // Verify local OS picker was NOT called and contract host.environment_folders WAS called.
    assert.equal(await page.evaluate(() => window.__fake.picked.length), 0);

    // Photograph home directory with pagination row & long folder name at 1180 and 720.
    shots.push(...await snapWidths(page, 'remote-folder', ['.sheet']));

    // Load next page via cursor.
    await page.getByRole('button', { name: 'Load more folders' }).click();
    await page.locator('.rf-row', { hasText: 'tools' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Load more folders' }).count(), 0);

    // Navigate into /home/sam/work -> filter -> navigate into payments-api (empty subfolders) -> open it!
    await page.locator('.rf-row', { hasText: 'work' }).click();
    await page.locator('.rf-row', { hasText: 'payments-api' }).waitFor();
    await page.getByLabel('Filter folders or enter path').fill('billing');
    assert.equal(await page.locator('.rf-row').count(), 1);
    assert.match(await page.locator('.rf-row').textContent(), /billing-worker/);
    await page.getByLabel('Filter folders or enter path').fill('');

    // Navigate up to /home/sam via Up button.
    await page.getByRole('button', { name: 'Parent folder' }).click();
    await page.locator('.rf-row', { hasText: 'work' }).waitFor();

    // Navigate to unreadable /srv via direct path entry -> shows failure + retry, then navigate to /home/sam/work/payments-api.
    await page.getByLabel('Filter folders or enter path').fill('/srv');
    await page.getByRole('button', { name: 'Go to path' }).click();
    await page.locator('.rf-error').waitFor();
    assert.match(await page.locator('.rf-error').textContent(), /Permission denied/);

    await page.getByLabel('Filter folders or enter path').fill('/home/sam/work/payments-api');
    await page.getByRole('button', { name: 'Go to path' }).click();
    await page.locator('.rf-empty').waitFor();
    assert.match(await page.locator('.rf-empty').textContent(), /No subfolders in payments-api/);

    // Commit Open payments-api -> calls project.add with the remote path!
    await page.getByRole('button', { name: 'Open payments-api' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-remote-folder]'));
    const addedProject = await page.evaluate(() =>
      [...window.__ws.records.projects.values()].find((p) => p.folder === '/home/sam/work/payments-api'),
    );
    assert.ok(addedProject, 'Remote folder picker must open the chosen folder as a project');
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

async function checkNewFolder(browser, url, shots) {
  const parent = '/home/sam/projects';
  const drive = 'D:\\';
  const work = drive + 'Sam\\projects';
  const page = await openR3(browser, url, {
    records: baseRecords(),
    hostConfig: {
      environments: [
        { id: ENV_DEVBOX, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false },
        { id: ENV_STAGING, name: 'studio', hops: [{ kind: 'ssh', host: 'sam@studio' }], state: 'online',
          offline: false, machine: { os: 'windows', home: work, arch: 'x86_64', build: '4.1.0' } },
      ],
      defaultHome: parent,
      folders: {
        [parent]: { path: parent, entries: ['inference', 'research', 'reports'].map(name => ({ name, path: parent + '/' + name })) },
        [work]: { path: work, entries: ['inference', 'research'].map(name => ({ name, path: work + '\\' + name })) },
        [drive]: { path: drive, entries: [{ name: 'Sam', path: drive + 'Sam' }] },
        [drive + 'Sam']: { path: drive + 'Sam', entries: [{ name: 'projects', path: work }] },
        [work + '\\research']: { path: work + '\\research', entries: [], can_create: false },
      },
    },
  });
  const sheet = page.locator('.sheet:has(.rf-sheet)');
  const field = sheet.locator('.rf-filter');
  const newFolder = sheet.getByRole('button', { name: 'New folder', exact: true });
  const primary = sheet.locator('.sh-f [data-rank=primary]');
  const back = sheet.locator('.sh-f button', { hasText: 'Back' });
  const up = sheet.getByRole('button', { name: 'Parent folder' });
  const size = () => sheet.evaluate(el => [el.offsetWidth, el.offsetHeight]);
  const creates = () => page.evaluate(() => window.__r3Host.log.filter(e => e.name === 'host.environment_create_folder').map(e => e.args));
  const shot = async name => {
    await page.mouse.move(2, 2);
    await auditCraft(page, name, 720, ['.sheet']);
    const file = path.join(SHOTS_DIR, name + '.png');
    await sheet.screenshot({ path: file, animations: 'disabled', caret: 'initial' });
    shots.push(file);
  };
  try {
    await page.setViewportSize({ width: 720, height: 760 });
    await page.evaluate(id => {
      window.__r3Host.createFolder = args => {
        if (args.name === 'research') return { refusal: 'exists' };
        if (args.name === 'denied') return { refusal: 'permission' };
        if (args.name === 'offline') throw { message: 'raw stderr' };
        return new Promise(resolve => { window.finishFolder = resolve; });
      };
      window.__ws.open({ kind: 'remote-folder', target: id });
    }, ENV_DEVBOX);
    await newFolder.waitFor();
    assert.equal(await newFolder.getAttribute('data-rank'), 'quiet');
    assert.match(await primary.textContent(), /Open projects/);
    const fixed = await size();
    await shot('folder-rest');
    const firstRow = await sheet.locator('.rf-row').first().boundingBox();
    await field.fill('rese');
    await field.press('ArrowDown');
    const before = await sheet.locator('.rf-row').boundingBox();
    await newFolder.click();
    assert.equal(await field.inputValue(), '');
    assert.equal(await field.getAttribute('placeholder'), 'New folder name');
    assert.ok(await field.evaluate(e => e === document.activeElement));
    assert.deepEqual(await size(), fixed);
    assert.deepEqual(await sheet.locator('.rf-row').boundingBox(), before);
    assert.ok(await sheet.locator('.rf-row').isDisabled());
    assert.ok(await sheet.locator('.rf-list').evaluate(e => +getComputedStyle(e).opacity < 1));
    assert.ok(await up.isDisabled());
    assert.equal(await primary.count(), 0);
    await field.press('Enter');
    await field.fill('draft');
    await back.click();
    assert.equal(await field.inputValue(), 'rese');
    assert.match(await primary.textContent(), /Open research/);
    await newFolder.click();
    await field.press('Escape');
    assert.equal(await field.inputValue(), 'rese');
    await field.fill('');
    await newFolder.click();
    for (const bad of ['..', 'a/b', 'a\\b', '-p', 'é'.repeat(128)]) {
      await field.fill(bad);
      await field.press('Enter');
      await sheet.locator('[role=alert]').waitFor();
      assert.deepEqual(await size(), fixed);
    }
    assert.deepEqual(await creates(), []);
    for (const [name, message] of [
      ['denied', 'No permission to make a folder in projects'],
      ['offline', 'Could not make offline in projects'],
      ['research', 'research is already in projects'],
    ]) {
      await field.fill(name);
      await primary.click();
      await sheet.getByText(message, { exact: true }).waitFor();
      assert.equal(await field.inputValue(), name);
      assert.ok(await field.evaluate(e => e === document.activeElement));
      assert.deepEqual(await size(), fixed);
    }
    assert.deepEqual(await sheet.locator('.rf-row').first().boundingBox(), firstRow);
    await shot('folder-refusal');
    await field.fill('lap-times');
    assert.equal(await sheet.locator('[role=alert]').count(), 0);
    assert.match(await primary.textContent(), /Create and open lap-times/);
    assert.deepEqual(await size(), fixed);
    await shot('folder-naming');
    await field.press('Enter');
    await primary.filter({ hasText: 'Creating lap-times' }).waitFor();
    assert.ok(await primary.isDisabled());
    await field.press('Enter');
    await field.press('Escape');
    assert.deepEqual(await size(), fixed);
    await shot('folder-creating');
    const calls = await creates();
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.at(-1), { target: ENV_DEVBOX, path: parent, name: 'lap-times' });
    await page.evaluate(path => window.finishFolder({ path }), parent + '/lap-times');
    await sheet.waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(path => [...window.__ws.records.projects.values()].some(p => p.folder === path), parent + '/lap-times'));

    await page.evaluate(id => {
      window.__ws.open({ kind: 'remote-folder', target: id, onPick: path => { window.pickedFolder = path; } });
    }, ENV_STAGING);
    await newFolder.waitFor();
    assert.deepEqual(await sheet.locator('.rf-crumb').allTextContents(), [drive, 'Sam', 'projects']);
    assert.match(await primary.textContent(), /Open projects/);
    await shot('folder-windows');
    await up.click();
    await sheet.locator('.rf-crumb.current', { hasText: 'Sam' }).waitFor();
    await sheet.locator('.rf-crumb').first().click();
    await sheet.locator('.rf-crumb.current', { hasText: drive }).waitFor();
    assert.ok(await up.isDisabled());
    assert.ok((await primary.textContent()).includes('Open ' + drive));
    await field.fill(work);
    await field.press('Enter');
    await sheet.locator('.rf-row', { hasText: 'research' }).click();
    await sheet.locator('.rf-empty').waitFor();
    assert.equal(await newFolder.count(), 0, 'older cores only offer Open');
    await up.click();
    await newFolder.click();
    await field.fill('Com1.log');
    await field.press('Enter');
    await sheet.getByText('Windows cannot use this folder name').waitFor();
    assert.equal((await creates()).length, 4);
    const literal = "Sam's %TEMP% & $(work)";
    await field.fill(literal);
    await primary.click();
    await primary.filter({ hasText: 'Creating' }).waitFor();
    assert.deepEqual((await creates()).at(-1), { target: ENV_STAGING, path: work, name: literal });
    await page.evaluate(path => window.finishFolder({ path }), work + '\\' + literal);
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.pickedFolder), work + '\\' + literal);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const server = await serve(path.join(root, 'ui/dist'));
  const browser = await engine.launch({ headless: true });
  const shots = [];
  try {
    if (process.argv.includes('--look-notes')) {
      await checkNewSessionEnvironment(browser, server.url, shots);
      await checkSignIn(browser, server.url, shots);
      console.log('PASS sign-in field and agent selection at 720 and 1180 px');
      return;
    }
    await checkFirstEnvironment(browser, server.url, shots);
    await checkSettingsEnvironments(browser, server.url, shots);
    console.log('PASS 1: settings-environments');
    await checkNewSessionEnvironment(browser, server.url, shots);
    console.log('PASS 2: new-session-environment');
    await checkFirstRollout(browser, server.url, shots);
    console.log('PASS 3: first-rollout');
    await checkSignIn(browser, server.url, shots);
    console.log('PASS 4: sign-in');
    await checkSidebarStates(browser, server.url, shots);
    console.log('PASS 5: sidebar-states');
    await checkRemoteFolderPicker(browser, server.url, shots);
    console.log('PASS 6: remote-folder');
    await checkNewFolder(browser, server.url, shots);
    console.log('PASS 7: new folder and Windows navigation');
    console.log(`Captured ${shots.length} photographs in ${SHOTS_DIR}`);
    for (const p of shots) console.log('  ' + p);
  } finally {
    await browser.close();
    await server.close();
  }
}

module.exports = { baseRecords, PROJ_ID, TERM_LOCAL, SESS_LOCAL, ENV_DEVBOX, ENV_UBUNTU, ENV_API_DEV, ENV_TEST_RUN, LOCAL_TARGET };
if (require.main === module) main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
