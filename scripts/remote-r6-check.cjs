// Package R6 (Agent-Sandbox) page checks and headless WebKit photographs at 720 and 1180 px.
// Usage: node scripts/remote-r6-check.cjs [--webkit] [--shots=<dir>]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open, emptyBoard } = require('./motion-pages.cjs');

const root = path.resolve(__dirname, '..');
const PROJ_ID = '019a8b6c-7d10-7000-8000-000000000101';
const SCRATCH_ID = '019a8b6c-7d10-7000-8000-000000000102';
const OTHER_PROJ_ID = '019a8b6c-7d10-7000-8000-000000000100';
const TERM_LOCAL = '019a8b6c-7d10-7000-8000-000000000201';
const SESS_LOCAL = '019a8b6c-7d10-7000-8000-000000000301';
const TERM_OTHER = '019a8b6c-7d10-7000-8000-000000000202';
const SESS_OTHER = '019a8b6c-7d10-7000-8000-000000000302';
const TERM_SANDBOX = '019a8b6c-7d10-7000-8000-000000000209';
const SESS_SANDBOX = '019a8b6c-7d10-7000-8000-000000000309';
const SANDBOX_ID = '66666666-6666-7666-8666-666666666666';
const SSH_ENV_ID = '77777777-7777-7777-8777-777777777777';

const WIDTHS = [720, 1180];
const SHOTS_ARG = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS_DIR = SHOTS_ARG
  ? path.resolve(SHOTS_ARG.slice('--shots='.length))
  : path.join(root, 'output/remote-r6', engine.name());
const proof = (name) => path.join(root, 'output/shots', name + '-' + engine.name() + '.png');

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
      // This computer has a container runtime, so New session offers Sandbox.
      if (name === 'host.sandbox_runtime') return { runtime: 'docker', running: true };
      if (name === 'host.sandbox_signins' && cfg.kept) return { kept: cfg.kept };
      if (name === 'host.sandbox_signin_remove' && cfg.kept) {
        cfg.kept = cfg.kept.filter(k => k.agent !== args.agent);
        return {};
      }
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
        return { sandboxes: structuredClone(args.sandbox ? list.filter(s => s.id === args.sandbox) : list) };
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
          title: args.title || null,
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
          sandbox_project_id: args.project_id,
          sandbox_image: sb.image,
          sandbox_network: sb.network,
        };
        sandboxes = [...sandboxes.filter((x) => x.id !== id), sb];
        environments = [...environments.filter((x) => x.id !== id), env];
        return { environment: structuredClone(env), sandbox: structuredClone(sb) };
      }
      if (name === 'host.sandbox_title') {
        const cur = sandboxes.find((s) => s.id === args.sandbox);
        if (!cur) return { sandbox: null };
        const next = { ...cur, title: args.title };
        sandboxes = sandboxes.map((s) => s.id === args.sandbox ? next : s);
        queueMicrotask(() => window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed'));
        return { sandbox: structuredClone(next) };
      }
      if (name === 'host.sandbox_end') {
        if (window.__r6Host.holdEnd) return new Promise((_, reject) => {
          window.__r6Host.failEnd = () => reject({ code:'failed', message:'Docker did not respond.' });
        });
        const cur = sandboxes.find((s) => s.id === args.sandbox);
        environments = environments.filter((e) => e.id !== args.sandbox);
        if (!cur) return { sandbox: null };
        if (cur.clean) {
          sandboxes = sandboxes.filter(s => s.id !== cur.id);
          queueMicrotask(() => {
            window.__fake.emit({ environments: structuredClone(environments) }, 'environments_changed');
            window.__fake.emit({ sandboxes: structuredClone(sandboxes) }, 'sandboxes_changed');
          });
          return { sandbox: null };
        }
        const ended = { ...cur, title: args.title || cur.title || null, state: 'awaiting_settle', files: cur.changedGitlink ? 4 : 3, insertions: 5, deletions: cur.changedGitlink ? 2 : 1 };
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

async function openR6(browser, url, { records, hostConfig, init = '', projectFixture, dpr = 1 }) {
  const page = await open(browser, {
    label: 'workspace',
    records,
    url,
    dpr,
    viewport: { width: 1180, height: 760 },
    init: fixtureHostInit(hostConfig) + '\n' + init,
    ...(projectFixture ? { projectFixture } : {}),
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
    const frame = '.win,.main,.side,.bar,.rail,.deck,.pane,.surface,.tabs,.tabw,.scrim,.rt-pane,.sb-diff-pane,.tab-notice-menu';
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
      const noBorder = ['Top', 'Right', 'Bottom', 'Left'].every((side) => parseFloat(s['border' + side + 'Width']) === 0);
      const writing = el.matches('.kit-field-box, .kit-field-box .kit-field, .kit-field-remaining, .kit-field-cells') &&
        noBorder && s.boxShadow === 'none' && s.outlineStyle === 'none';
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

    for (const sel of ['.sb-diff-head', '.sb-srow', '.rt-pane', '.session-where', '.env-pane']) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.textContent.includes('·')) issues.push(`forbidden middot in ${sel}: ${el.textContent.trim()}`);
      }
    }

    for (const sel of ['.rt-stage', '.env-row']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height > 44) issues.push(`wrapped row ${sel}: height=${Math.round(r.height)}px`);
      }
    }
    for (const sel of ['.sb-srow .sb-head', '.sb-srow .sb-facts']) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height > 24) issues.push(`wrapped sandbox line ${sel}: height=${Math.round(r.height)}px`);
      }
    }

    for (const footer of document.querySelectorAll('.sb-diff-actions')) {
      const buttons = [...footer.querySelectorAll('button')].map(el => el.getBoundingClientRect()).filter(r => r.width);
      for (const r of buttons) {
        if (r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) issues.push('review key outside the pane');
        if (Math.abs(r.top - buttons[0].top) > 2) issues.push('review keys split across lines');
      }
    }

    // No system <select> or checkbox controls in sandbox surfaces.
    for (const sel of ['.set-pane', '.sb-diff-pane']) {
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

// 1. New session Sandbox + image picker.
async function checkSettingsAndNewSession(browser, url, shots) {
  const records = baseRecords();
  for (const [id, name] of [['agy','Antigravity'], ['pi','Pi'], ['opencode','OpenCode']])
    records.agents.push({...records.agents[0], id, name, program:id});
  require('./session-choices-check.cjs').addChoices(records, records.agents[0].checked);
  records.agents[0].choices.models.splice(2, 0, ...['Sonnet 5.5', 'Haiku 5.5', 'Sonnet 4.6'].map(label => ({id:label, label, efforts:[]})));
  const page = await openR6(browser, url, {
    records,
    hostConfig: { environments: [], sandboxes: [], kept: [
      {agent:'claude',name:'Claude Code',runtime:'docker'}, {agent:'agy',name:'Antigravity',runtime:'docker'},
    ] },
  });
  try {
    const head = page.locator('.row.w.on');
    await require('./review-shot.cjs')(page, 'sidebar-head', async width => {
      if (width < 800) await page.getByRole('button', {name:'Show sidebar'}).click();
      await head.hover();
      const geometry = await head.evaluate(row => {
        const rect = el => el.getBoundingClientRect();
        const middle = el => rect(el).left + rect(el).width / 2;
        const centre = el => rect(el).top + rect(el).height / 2;
        return {
          clipped: row.querySelector('.lbl').scrollWidth > row.querySelector('.lbl').clientWidth,
          marks: [middle(row.querySelector('.cellmark')), middle(row.parentNode.querySelector('.row.s .st'))],
          centres: [row, ...row.querySelectorAll('.actions-here button .i')].map(centre),
        };
      });
      assert.ok(Math.abs(geometry.marks[0] - geometry.marks[1]) < 0.5, JSON.stringify(geometry));
      assert.equal(new Set(geometry.centres).size, 1);
      assert.equal(geometry.clipped, false, 'the project name fits beside the keys');
    });
    await page.mouse.move(0,0);
    // Every local Git project can start in a sandbox even when no image was ever configured.
    await page.evaluate(()=>__ws.openSessionSheet());
    await page.locator('#session-sheet').waitFor();
    await page.getByRole('button', {name:'Agent', exact:true}).click();
    const rowHeights = () => page.locator('.surface-menu button').evaluateAll(rows => rows.map(row => row.offsetHeight));
    const heights = await rowHeights();
    await page.getByRole('menuitemradio', {name:'Claude Code'}).click();
    await page.getByRole('button', {name:'Model', exact:true}).click();
    await page.mouse.move(0,0);
    await require('./review-shot.cjs')(page, 'model-menu', async () => {
      assert.equal(new Set([...heights, ...await rowHeights()]).size, 1);
      const more = page.getByRole('menuitem', {name:'More models'});
      assert.equal(await more.getAttribute('title'), null);
      assert.equal(await page.locator('.surface-menu').evaluate(el => el.scrollHeight - el.clientHeight), 0);
    });
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name:'Agent', exact:true}).click();
    await page.getByRole('menuitemradio', {name:'Antigravity'}).click();
    const boxKey = page.locator('#session-sheet .sandbox-start'), where = page.locator('#session-sheet [aria-label="Machine and folder"]');
    await boxKey.waitFor();
    // One place, so nothing to choose: a sandbox that does not exist yet is not one.
    assert.ok(await where.isDisabled());
    // A pool machine with no project folder must not appear.
    await page.evaluate(() => {
      __r6Host.environments.push({id:'22222222-2222-7222-8222-222222222222',name:'Devbox',hops:[{kind:'ssh',host:'devbox'}],state:'offline',offline:true});
      __r6Host.emitEnvironments();
    });
    await page.waitForFunction(() => __ws.envStore.environments.some(e => e.name === 'Devbox'));
    assert.ok(await where.isDisabled());
    shots.push(...await snapWidths(page, 'new-session-with-sandbox', ['.session-where','.sandbox-start']));

    // The image stands beside the key that starts it, debian:bookworm preselected.
    assert.equal(await where.locator('.choice-name').textContent(), '~/work/payments-api');
    assert.equal(await page.locator('[aria-label="Sandbox image"] .choice-name').textContent(), 'debian:bookworm');

    const agent = page.getByRole('button', {name:'Agent', exact:true});
    await agent.click();
    const allowed = await page.getByRole('menuitemradio').allTextContents();
    // Every agent that starts here. One no sandbox can hold is offered too, and then the sandbox's key says so.
    assert.deepEqual([...allowed].sort(), ['Antigravity', 'Claude Code', 'Codex', 'OpenCode', 'Pi']);
    assert.equal((await agent.innerText()).trim(), 'Antigravity');
    assert.equal(await page.getByRole('menuitemradio', {name:'Antigravity'}).getAttribute('aria-checked'), 'true');
    await page.mouse.move(0, 0);
    await page.screenshot({path:proof('agy-agents'), animations:'disabled', caret:'hide'});
    await page.getByRole('menuitemradio', {name:'Pi'}).click();
    await page.locator('#session-sheet .sandbox-start[aria-disabled=true]').waitFor();
    assert.equal(await page.locator('#session-sheet .sandbox-why').textContent(), 'Pi does not run in sandboxes');
    await agent.click();
    await page.getByRole('menuitemradio', {name:'Claude Code'}).click();
    await page.locator('#session-sheet .sandbox-start:enabled:not([aria-disabled])').waitFor();

    // Open image menu -> test invalid Other image… refusal, then valid custom image.
    await page.locator('[aria-label="Sandbox image"]').click();
    await page.getByRole('menuitem', { name: 'Other image…' }).click();
    const imgInput = page.getByRole('textbox', { name: 'Image' });
    await imgInput.fill('--privileged');
    await imgInput.press('Enter');
    await page.locator('.sb-image-err').waitFor();
    assert.match(await page.locator('.sb-image-err').textContent(), /dash/i);
    assert.equal(await page.evaluate(() => __fake.puts.some((p) => p.patch?.sandbox_images)), false);

    // Pick debian:bookworm and start Claude Code -> calls host.sandbox_start and renders rollout steps.
    await page.getByRole('menuitemradio', { name: /debian:bookworm/ }).click();
    await boxKey.click();

    await page.locator(`[data-rollout="${SANDBOX_ID}"]`).waitFor();
    const startCall = await page.evaluate(() => __r6Host.log.find((e) => e.name === 'host.sandbox_start'));
    assert.ok(startCall, 'host.sandbox_start must be called');
    assert.equal(startCall.args.image, 'debian:bookworm');
    assert.equal(startCall.args.network, 'providers');
    assert.equal(startCall.args.agent, 'claude');
    // Successful sandbox start remembers the used image on the real project.
    await page.waitForFunction(() => (__ws.records.projects.get('019a8b6c-7d10-7000-8000-000000000101')?.sandbox_images ?? []).includes('debian:bookworm'));

    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'agents' }));
    const saved = page.locator('.set').filter({ hasText: 'Antigravity sign-in' });
    await saved.getByText('Kept for every sandbox').waitFor();
    await saved.scrollIntoViewIfNeeded();
    await saved.screenshot({path:proof('agy-settings'), animations:'disabled'});
    await saved.getByRole('button', {name:'Remove from sandboxes'}).click();
    await saved.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(() => __r6Host.log.filter(e => e.name === 'host.sandbox_signin_remove').map(e => e.args.agent)), ['agy']);
    await page.getByText('Claude Code sign-in', {exact:true}).waitFor();
    await page.evaluate(() => __ws.dismiss());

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

// 2. Active sandbox session (Sandbox tab key + detail popover with network label & End sandbox, Environments row, Missing agent, Diff review Keep/Discard).
async function checkActiveSandboxAndDiff(browser, url, shots) {
  const sb = sampleSandbox({ name: 'sandbox-666666', changedGitlink: true, title: 'Check tokens', removed_files: [{ path: 'build/cache.bin', bytes: 1048576 }] });
  const sbEnded = sampleSandbox({
    id: '66666666-6666-7666-8666-666666666661',
    name: 'sandbox-666661',
    title: 'Pool export',
    agent: 'claude',
    state: 'awaiting_settle',
    created: 1733756300,
  });
  const sbReady = sampleSandbox({
    id: '66666666-6666-7666-8666-666666666662',
    name: 'sandbox-666662',
    title: 'Import times',
    agent: 'codex',
    state: 'running',
    created: 1733756500,
  });
  const sbEnv = {
    id: SANDBOX_ID,
    name: sb.name,
    hops: [{ kind: 'docker', container: sb.container, runtime: 'docker' }],
    state: 'online',
    offline: false,
    generation: 1,
    sandbox: true,
    sandbox_project_id: PROJ_ID,
    sandbox_image: sb.image,
    sandbox_network: sb.network,
    machine: { build: '4.0.2', os: 'linux', arch: 'aarch64' },
  };
  const sbReadyEnv = {
    id: sbReady.id,
    name: sbReady.name,
    hops: [{ kind: 'docker', container: 'align52-sb-666666666662', runtime: 'docker' }],
    state: 'connecting',
    offline: false,
    sandbox: true,
    sandbox_project_id: PROJ_ID,
    sandbox_image: sbReady.image,
    sandbox_network: sbReady.network,
  };
  const WORK_PROJ_ID = '019a8b6c-7d10-7000-8000-000000000991';
  const recs = baseRecords({
    projectPatch: { sandbox_images: ['debian:bookworm', 'ghcr.io/payments/dev:1'], sandbox_network: 'providers' },
    records: {
      terminals: [
        { id: TERM_LOCAL, rev: 1, project_id: PROJ_ID, kind: 'shell', title: 'Audit invoices', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/payments-api' },
        { id: TERM_OTHER, rev: 1, project_id: OTHER_PROJ_ID, kind: 'shell', title: 'DB audit', agent: 'codex', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/Users/sam/work/other-service' },
      ],
      sessions: [
        { id: SESS_LOCAL, rev: 1, project_id: PROJ_ID, terminal_id: TERM_LOCAL, thought_id: null, agent: 'claude', name: 'Audit invoices', cwd: '/Users/sam/work/payments-api', state: 'idle', activity: [], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-local' },
        { id: SESS_OTHER, rev: 1, project_id: OTHER_PROJ_ID, terminal_id: TERM_OTHER, thought_id: null, agent: 'codex', name: 'DB audit', cwd: '/Users/sam/work/other-service', state: 'idle', activity: [], turn: 1, adopted: true, lost: false, exit: null, resume: 'r-other' },
      ],
      layouts: [
        { id: PROJ_ID, rev: 1, tree: { tree: { id: 'p1', tabs: ['project', TERM_LOCAL], active: TERM_LOCAL }, selected: 'p1', background: [], sizes: {} } },
      ],
      screens: {
        [TERM_LOCAL]: 'sam@laptop ~/work/payments-api\n❯ ',
        [TERM_SANDBOX]: 'sandbox@payments-api /work\n❯ claude --dangerously-skip-permissions\nUpdating src/auth.ts…\n',
      },
    },
  });
  recs.projects.push({
    id: OTHER_PROJ_ID,
    rev: 1,
    name: 'other-service',
    folder: '/Users/sam/work/other-service',
    kind: 'folder',
    color: '#9ece6a',
    git: true,
    isolate: 'busy',
    open: true,
    available: true,
  });

  const boardProjects = [];
  const boardFixture = Object.assign(async (name, args) => {
    if (name === 'pages.content') {
      return { bytes: [...Buffer.from('Checkout notes')], file: 'checkout-notes.md', form: 'markdown', version: '1', next: null };
    }
    if (name !== 'pages.list') return null;
    if (args?.project_id) boardProjects.push(args.project_id);
    if (args?.since !== undefined) return new Promise(() => {});
    return {
      version: '1',
      areas: [],
      notes: [],
      pages: [{
        name: 'checkout-notes',
        title: 'Checkout notes',
        form: 'markdown',
        files: [],
        maker: { agent: 'you', name: 'You' },
        time: 1733756400000,
        version: '1',
        state: 'draft',
        pieces: [],
        threads: [],
        anchors: [],
        described_files_changed: false,
      }],
    };
  }, { calls: [...emptyBoard.calls, 'pages.content'] });
  const sandboxTargetInit = `(() => {
    const enc = new TextEncoder(), dec = new TextDecoder();
    const packet = (obj) => {
      const p = enc.encode(JSON.stringify(obj)), out = new Uint8Array(5 + p.length);
      new DataView(out.buffer).setUint32(0, p.length + 1, true);
      out.set(p, 5);
      return out;
    };
    const stream = (s, text) => {
      const p = enc.encode(text), out = new Uint8Array(9 + p.length);
      new DataView(out.buffer).setUint32(0, p.length + 5, true);
      out[4] = 1;
      new DataView(out.buffer).setUint32(5, s, true);
      out.set(p, 9);
      return out;
    };
    const links = new Map();
    let nextStream = 1;
    const targetId = ${JSON.stringify(SANDBOX_ID)};
    const workSets = [
      {
        c: 'projects',
        put: [
          { id: ${JSON.stringify(WORK_PROJ_ID)}, rev: 1, name: 'work', folder: '/work', kind: 'folder', color: '', git: false, isolate: 'never', open: true, available: true },
          { id: '019a8b6c-7d10-7000-8000-000000000992', rev: 1, name: 'Scratch', folder: '', kind: 'scratch', color: '', git: false, isolate: 'never', open: true, available: true },
        ],
        del: [],
      },
      {
        c: 'terminals',
        put: [
          { id: ${JSON.stringify(TERM_SANDBOX)}, rev: 1, project_id: ${JSON.stringify(WORK_PROJ_ID)}, kind: 'shell', title: 'Check tokens', agent: 'claude', state: 'running', exit: null, cols: 100, rows: 30, cwd: '/work' },
        ],
        del: [],
      },
      {
        c: 'sessions',
        put: [
          { id: ${JSON.stringify(SESS_SANDBOX)}, rev: 1, project_id: ${JSON.stringify(WORK_PROJ_ID)}, terminal_id: ${JSON.stringify(TERM_SANDBOX)}, thought_id: null, agent: 'claude', name: 'Check tokens', cwd: '/work', state: 'working', activity: ['Editing src/auth.ts'], turn: 2, adopted: true, lost: false, exit: null, resume: null },
        ],
        del: [],
      },
    ];
    window.__terminalStops = [];
    if (window.__extra) workSets[1].put.push({ ...workSets[1].put[0], id: window.__extra, title: 'Build', agent: null });
    const screenText = 'sandbox@payments-api /work\\r\\n❯ claude --dangerously-skip-permissions\\r\\nUpdating src/auth.ts…\\r\\n';
    window.__targetFixture = {
      open(target, generation, send) {
        links.set(target + '/' + generation, send);
        queueMicrotask(() => send(packet({ t: 'welcome', v: 1, as: 'device', core: 'sandbox-fixture', build: 'test', calls: ['sub', 'terminal.open', 'terminal.resize', 'terminal.runs', 'terminal.stop', 'agents.detect'] })));
      },
      send(target, generation, args) {
        const send = links.get(target + '/' + generation);
        if (!send) return false;
        const buf = args instanceof Uint8Array ? args : new Uint8Array(args);
        const reply = (c) => {
          if (c.t !== 'call') return;
          if (c.name === 'sub') {
            send(packet({ t: 'change', snap: true, rev: 1, sets: target === targetId ? workSets : [] }));
            send(packet({ t: 'reply', id: c.id, ok: { rev: 1 } }));
          } else if (c.name === 'terminal.open') {
            const s = nextStream++;
            send(packet({ t: 'reply', id: c.id, ok: { s, credit: 1 << 20, from: 0 } }));
            setTimeout(() => {
              send(stream(s, screenText));
              send(packet({ t: 'mark', s, at: 0, live: true }));
            }, 0);
          } else if (c.name === 'terminal.runs') {
            send(packet({ t:'reply', id:c.id, ok:{ state: c.args.id === window.__extra && !window.__busyExtra ? 'idle' : 'busy', what:[], session:null } }));
          } else if (c.name === 'terminal.stop') {
            window.__terminalStops.push(c.args.id);
            const term = workSets[1].put.find(t => t.id === c.args.id);
            send(packet({ t:'change', rev:2, sets:[{ c:'terminals', put:[{ ...term, rev:2, state:'exited', exit:0 }], del:[] }] }));
            send(packet({ t:'reply', id:c.id, ok:null }));
          } else if (c.name === 'terminal.resize') {
            send(packet({ t: 'reply', id: c.id, ok: null }));
          } else if (c.name === 'agents.detect') {
            send(packet({ t: 'reply', id: c.id, ok: { agents: [] } }));
          } else {
            send(packet({ t: 'reply', id: c.id, ok: null }));
          }
        };
        for (let at = 0; at < buf.length;) {
          const len = new DataView(buf.buffer, buf.byteOffset + at, 4).getUint32(0, true);
          if (buf[at+4] === 0) reply(JSON.parse(dec.decode(buf.subarray(at+5, at+4+len))));
          at += 4 + len;
        }
        return true;
      },
    };
  })();`;
  const sshEnv = {
    id: SSH_ENV_ID,
    name: 'devbox',
    hops: [{ kind: 'ssh', host: 'devbox' }],
    state: 'online',
    offline: false,
    sandbox: false,
  };
  // Closing one of two stops only that terminal. Use the other cross on the last,
  // busy one. The host reports no review for a copy with only board records.
  for (const via of ['sidebar', 'tab']) {
    const extra = '019a8b6c-7d10-7000-8000-000000000219';
    const clean = via !== 'tab';
    const page = await openR6(browser, url, {
      records: recs, projectFixture: boardFixture,
      hostConfig: { environments: [sbEnv], sandboxes: [{...sb, clean, changedGitlink:false, removed_files:[]}] },
      init: 'window.__extra=' + JSON.stringify(extra) + ';window.__busyExtra=' + (via === 'tab') + ';' + sandboxTargetInit,
    });
    try {
      await page.waitForFunction(({target, extra}) => __ws.records.forTarget(target).terminals.has(extra), {target:SANDBOX_ID, extra});
      await page.evaluate(({proj, term, extra}) => {
        __ws.setLayout(proj, l => __ws.L.open(__ws.L.open(l, term), extra));
        __motion.redraw();
      }, {proj:PROJ_ID, term:TERM_SANDBOX, extra});
      const row = id => page.locator('.sb-srow[data-id="' + id + '"]');
      const tab = id => page.locator('.tabw:has(> .tab[data-id="' + id + '"])');
      const close = async where => {
        const cross = where.locator('> .x');
        const rect = await cross.boundingBox();
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        assert.deepEqual(await page.evaluate(() => [...__ws.ui.openErrors]), []);
        await cross.click({timeout:3000});
      };
      const count = name => page.evaluate(name => __r6Host.log.filter(l => l.name === name).length, name);
      await close(via === 'sidebar' ? tab(extra) : row(extra));
      await tab(extra).waitFor({state:'detached'});
      await row(extra).waitFor({state:'detached'});
      assert.deepEqual(await page.evaluate(() => __terminalStops), [extra]);
      assert.equal(await count('host.sandbox_end'), 0);
      assert.equal(await row(TERM_SANDBOX).getAttribute('data-sandbox-state'), 'running');
      const last = via === 'sidebar' ? row(TERM_SANDBOX) : tab(TERM_SANDBOX);
      assert.match(await last.locator('> .x').getAttribute('aria-label'), /End sandbox/);
      await close(last);
      await tab(TERM_SANDBOX).waitFor({state:'detached', timeout:3500});
      assert.equal(await count('host.sandbox_end'), 1);
      assert.deepEqual(await page.evaluate(() => __terminalStops), [extra]);
      assert.equal(await page.locator('[data-ending], [data-removing-env], .sb-discard-confirm').count(), 0);
      assert.equal(await count('host.sandbox_settle'), 0);
      await page.mouse.move(600, 40);
      // Leave space for the ordinary local sessions' full activity lines in the pictures.
      {
        const handle = page.getByRole('separator', { name:'Sidebar width' });
        for (let i = 0; i < 6; i++) await handle.press('ArrowRight');
        await page.mouse.move(600, 40);
      }
      if (clean) {
        assert.equal(await page.locator('.sb-srow, .sb-diff-pane').count(), 0);
        assert.equal(await count('host.sandbox_diff'), 0);
        if (via === 'sidebar') await page.screenshot({path:proof('end-clean'), animations:'disabled'});
      } else {
        const footer = page.locator('.sb-diff-actions');
        await footer.getByText('Keep ' + sb.name + ' changes in main').waitFor();
        assert.equal(await count('host.sandbox_diff'), 1);
        assert.equal(await page.locator('dialog[open], .sb-diff-pane .file[title^=".align52/"]').count(), 0);
        await page.screenshot({path:proof('end-changed'), animations:'disabled'});
        await footer.getByText('Discard ' + sb.name + ' changes').click();
        await page.getByText('Discarded', {exact:true}).waitFor();
        assert.equal(await count('host.sandbox_settle'), 1);
        assert.deepEqual(await page.evaluate(() => __r6Host.log.find(l => l.name === 'host.sandbox_settle').args), { sandbox:SANDBOX_ID, keep:false });
        assert.equal(await page.locator('dialog[open], .sb-discard-confirm, .sb-srow').count(), 0);
      }
      assert.deepEqual(page.errors, []);
    } finally { await page.context().close(); }
  }

  const page = await openR6(browser, url, {
    records: recs,
    hostConfig: { environments: [sbEnv, sbReadyEnv, sshEnv], sandboxes: [sb, sbEnded, sbReady] },
    projectFixture: boardFixture,
    init: sandboxTargetInit,
  });
  try {
    // Wait for the real secondary target-pages link to deliver the sandbox's /work snapshot and auto-bind its terminal
    // under payments-api, then focus the sandbox session tab and start the Getting ready sandbox connection.
    await page.waitForFunction(({ target, term }) => __ws.records.forTarget(target).terminals.has(term), { target: SANDBOX_ID, term: TERM_SANDBOX });
    await page.evaluate(({ term, readyId, projId }) => {
      __ws.setLayout(projId, (l) => __ws.L.open(l, term));
      __ws.envStore.beginConnect(readyId, 'att-ready');
      __motion.redraw();
    }, { term: TERM_SANDBOX, readyId: sbReady.id, projId: PROJ_ID });

    // Point 1: No project row for a sandbox — /work never appears in the sidebar.
    const workspaceNames = await page.locator('.side section.ws > .row.w .name .lbl').allTextContents();
    assert.deepEqual(workspaceNames, ['other-service', 'payments-api'], 'Sandbox /work must never become a sidebar project row');

    // The project stays the same while the machine and folder follow the front tab.
    assert.equal(await page.locator('.bar .crumb b').textContent(), 'payments-api');
    assert.equal(await page.locator('.bar .crumb .machine').innerText(), 'This computer');
    assert.equal(await page.locator('.bar .crumb .path').innerText(), 'Sandbox');
    // The machine by its mark, the sandbox on it by Docker's.
    assert.equal(await page.locator('.bar .crumb .machine .env-mark').count(), 1);
    assert.equal(await page.locator('.bar .crumb .place-box .env-docker').count(), 1);
    assert.equal(await page.locator('.bar .crumb .env-mark').count(), 2);
    assert.equal(await page.locator('.tab[data-id="project"]').count(), 1, 'Project tab must stay visible alongside sandbox session');

    // Point 2: All three sandbox states appear under payments-api with Docker mark, Sandbox label, and state words.
    // The active sandbox carries its standing "Sandbox" key on its tab (never a pane strip or bar); one press opens its detail.
    const sbKey = page.locator(`.tabw:has(.tab[data-id="${TERM_SANDBOX}"]) .tab-key`);
    await sbKey.waitFor();
    assert.equal(await page.locator('.sb-bar, .sb-pending-list, .strip').count(), 0, 'No bar or strip over or under the sandbox terminal');
    await page.waitForFunction((id) => (__ws.text(id) || '').includes('sandbox@payments-api'), TERM_SANDBOX);
    const surfaceHeight = await page.locator('.pane.focus .surface').evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(surfaceHeight > 200, `Terminal surface keeps full height under tab bar (got ${surfaceHeight}px)`);
    assert.equal(await sbKey.textContent(), 'Sandbox');
    assert.equal(await sbKey.locator('.env-docker').count(),1);
    assert.equal(await page.locator('.tab-dock-in .machine:visible').count(),1);
    await sbKey.click();
    const sbDetail = page.locator(`[data-sandbox-detail="${SANDBOX_ID}"]`);
    await sbDetail.waitFor();
    assert.equal(await sbDetail.locator('[data-sandbox-network]').textContent(), 'Model providers');
    assert.equal(await sbDetail.locator('.sb-refused').count(), 0);
    await page.keyboard.press('Escape');
    await sbDetail.waitFor({ state: 'detached' });

    // The proxy can refuse a request after the last sandboxes_changed event.
    // Ask again on each opening, without a new key or resizing an open menu.
    const one = ['www.googleapis.com:443'];
    const several = [...one, 'antigravity-cli-auto-updater-974169037036.us-central1.run.app:443', 'play.googleapis.com:443'];
    const setRefused = (hosts, emit = false) => page.evaluate(({ id, hosts, emit }) => {
      __r6Host.sandboxes.find(s => s.id === id).refused_hosts = hosts;
      if (emit) __r6Host.emitSandboxes();
    }, { id: SANDBOX_ID, hosts, emit });
    for (const [width, hosts, name] of [[720, several, null], [1180, one, 'one'], [1180, several, 'several']]) {
      await page.setViewportSize({width, height:760});
      await setRefused(hosts);
      await sbKey.click();
      await sbDetail.waitFor();
      assert.equal(await sbDetail.locator('.sb-refused dt').textContent(), 'Refused hosts');
      assert.deepEqual(await sbDetail.locator('.sb-refused dd').allTextContents(), hosts);
      assert.deepEqual(await sbDetail.locator('button').allTextContents(), ['End sandbox']);
      assert.ok(await sbDetail.locator('.sb-refused').evaluate(el =>
        el.scrollWidth <= el.clientWidth + 1 && [...el.children].every(row =>
          row.getBoundingClientRect().height <= parseFloat(getComputedStyle(row).lineHeight) + 1)));
      await auditCraft(page, 'refused hosts', width, ['[data-sandbox-detail]']);
      const menu = page.locator('.tab-notice-menu:popover-open');
      if (name) await page.screenshot({path:proof('refused-' + name), animations:'disabled', caret:'hide'});
      const box = await menu.boundingBox();
      const endBox = await sbDetail.locator('button').boundingBox();
      await setRefused([...hosts, 'another.example:8443'], true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(await menu.boundingBox(), box);
      assert.deepEqual(await sbDetail.locator('button').boundingBox(), endBox);
      await page.keyboard.press('Escape');
      await sbDetail.waitFor({ state: 'detached' });
    }
    // A maximum-length name remains selectable in full without pushing the menu off screen.
    const longest = ('a'.repeat(63) + '.').repeat(3) + 'b'.repeat(61) + ':65535';
    await setRefused([longest, ...Array.from({ length: 15 }, (_, i) => 'host-' + i + '.example:443')]);
    await sbKey.click();
    await sbDetail.waitFor();
    assert.equal(await sbDetail.locator('.sb-refused dd').count(), 16);
    assert.equal(await sbDetail.locator('.sb-refused dd').first().textContent(), longest);
    assert.ok(await sbDetail.locator('.sb-refused').evaluate(el => {
      el.scrollLeft = el.scrollWidth;
      const name = el.querySelector('dd').getBoundingClientRect();
      return name.right <= el.getBoundingClientRect().right + 1 && name.right <= innerWidth && name.height < 24;
    }));
    await page.keyboard.press('Escape');
    await sbDetail.waitFor({ state: 'detached' });
    await setRefused(several);
    assert.ok(await page.evaluate(id => __r6Host.log.some(l => l.name === 'host.sandbox_list' && l.args.sandbox === id), SANDBOX_ID));

    const projSection = page.locator(`.side section.ws[data-workspace="${PROJ_ID}"]`);
    const runningRow = projSection.locator(`.sb-srow[data-sandbox="${SANDBOX_ID}"]`);
    assert.equal(await runningRow.getAttribute('data-sandbox-state'), 'running');
    assert.equal(await runningRow.locator('.task').textContent(), 'Check tokens');
    assert.equal(await runningRow.locator('.sb-kind .env-docker').count(), 1);
    assert.equal(await runningRow.locator('.sb-kind').textContent(), 'Sandbox');
    assert.equal(await runningRow.locator('.sb-state').textContent(), 'Running');
    assert.equal(await runningRow.locator('.sb-ended').count(), 0);

    const readyRow = projSection.locator(`.sb-srow[data-sandbox="${sbReady.id}"]`);
    assert.equal(await readyRow.getAttribute('data-sandbox-state'), 'getting_ready');
    assert.equal(await readyRow.locator('.task').textContent(), 'Import times');
    assert.equal(await readyRow.locator('.sb-kind .env-docker').count(), 1);
    assert.equal(await readyRow.locator('.sb-kind').textContent(), 'Sandbox');
    assert.equal(await readyRow.locator('.sb-state').textContent(), 'Starting');

    const reviewRow = projSection.locator(`.sb-srow[data-sandbox="${sbEnded.id}"]`);
    assert.equal(await reviewRow.getAttribute('data-sandbox-state'), 'awaiting_review');
    assert.equal(await reviewRow.locator('.task').textContent(), 'Pool export');
    assert.equal(await reviewRow.locator('.sb-ended').textContent(), 'Ended');
    assert.equal(await reviewRow.locator('.sb-kind .env-docker').count(), 1);
    assert.equal(await reviewRow.locator('.sb-kind').textContent(), 'Sandbox');
    assert.equal(await reviewRow.locator('.sb-state').textContent(), 'Review');
    assert.equal(await reviewRow.locator('.sb-state').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, 'Awaiting review must fit without truncation at default sidebar width');
    assert.equal(await reviewRow.locator('> .x').count(), 0, 'Awaiting review row stays until Keep or Discard');
    const edge = page.getByRole('separator', { name:'Sidebar width' });
    await edge.press('Home');
    await page.mouse.move(700, 500);
    await page.waitForFunction(() => document.querySelector('.side').getBoundingClientRect().width === 180);
    assert.equal(await edge.getAttribute('aria-valuenow'), await edge.getAttribute('aria-valuemin'));
    const checkState = async (row, word, compact) => {
      const box = await row.locator(compact ? '.compact-state' : '.sb-state').evaluate(el => {
        const rect = el.getBoundingClientRect(), parent = el.parentElement.getBoundingClientRect();
        const kind = el.previousElementSibling.getBoundingClientRect();
        return {
          word: el.textContent, visible: getComputedStyle(el).visibility === 'visible', fits: el.scrollWidth <= el.clientWidth + 1,
          left: rect.left, right: rect.right, before: kind.right, end: parent.right, hint: el.title,
        };
      });
      assert.equal(box.word, word);
      assert.ok(box.visible && box.fits && box.left >= box.before && box.right <= box.end + 1 && box.hint.length > word.length, word + ' ' + JSON.stringify(box));
      if (!compact) await row.screenshot({path:proof('sidebar-' + word.toLowerCase()), animations:'disabled'});
    };
    const rows = [[readyRow,'Starting'], [runningRow,'Running'], [reviewRow,'Review']];
    for (const [row, word] of rows) await checkState(row, word, false);
    const density = async (value, rev) => page.evaluate(({value, rev}) => {
      __fake.push({ t:'change', rev, sets:[{c:'prefs', put:[{id:'session_rows', value, rev}]}] });
    }, {value, rev});
    await density('one_line', 305);
    await readyRow.locator('.compact-state').waitFor();
    for (const [row, word] of rows) await checkState(row, word, true);
    await density('two_lines', 306);
    await readyRow.locator('.sb-state').waitFor();
    await edge.dblclick();
    // Ordinary awaiting-review sandboxes do not show a pending notice while the sidebar is visible.
    assert.equal(await page.locator('.tab-key[data-tab-key="pending-sandbox"], .tab-key[data-tab-key="sandbox-stopped"]').count(), 0);
    shots.push(...await snapWidths(page, 'sandbox-session-active', ['.bar', '.side', '.tabs']));

    // Clicking the Project tab opens the real project's board (not /work's).
    await page.locator('.tab[data-id="project"]').click();
    await page.locator('[data-board-key="checkout-notes"]').waitFor();
    assert.equal(await page.locator('.bar .crumb .machine').innerText(), 'This computer');
    assert.equal(await page.locator('.bar .crumb .path').innerText(), '~/work/payments-api');
    assert.ok(boardProjects.includes(PROJ_ID), `Project board must load for ${PROJ_ID} (got ${boardProjects})`);
    assert.ok(!boardProjects.includes('019a8b6c-7d10-7000-8000-000000000991'), 'Project board must never load for /work');
    await page.locator(`.tab[data-id="${TERM_SANDBOX}"]`).click();
    await sbKey.waitFor();

    // Clicking the Awaiting review sidebar row opens its review tab and selects the row.
    await reviewRow.locator('> button.row').click();
    const endedDiffPane = page.locator(`[data-sandbox-diff="${sbEnded.id}"]`);
    await endedDiffPane.waitFor();
    assert.equal(await endedDiffPane.locator('.sb-refused').count(), 0);
    assert.ok((await reviewRow.locator('> button.row').getAttribute('class') || '').includes('sel'));
    // While Check tokens is live in a sandbox, Send to agent on Pool export's review tab excludes it.
    await endedDiffPane.getByRole('button', { name: `Send ${sbEnded.name} diff to agent` }).click();
    const liveReviewCompose = page.locator('dialog.kit-compose[open]');
    await liveReviewCompose.waitFor();
    await liveReviewCompose.getByRole('button', { name: 'Destination' }).click();
    const liveMenuOptions = await page.locator('.session-destinations [role="menuitemradio"]').allTextContents();
    assert.ok(liveMenuOptions.some((t) => t.includes('Audit invoices')), `expected local session in ${JSON.stringify(liveMenuOptions)}`);
    assert.ok(!liveMenuOptions.some((t) => t.includes('Check tokens')), `live sandbox session must be excluded from review Send to agent: ${JSON.stringify(liveMenuOptions)}`);
    assert.ok(!liveMenuOptions.some((t) => t.includes('DB audit')), `other project session must be excluded: ${JSON.stringify(liveMenuOptions)}`);
    assert.ok(!liveMenuOptions.some((t) => t.includes('devbox')), `remote environment must be excluded: ${JSON.stringify(liveMenuOptions)}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await liveReviewCompose.waitFor({ state: 'detached' });
    // Switch back to the running sandbox session via its sidebar row.
    await runningRow.locator('> button.row').click();
    await sbKey.waitFor();

    // A sandbox belongs to a machine and has no separate environment row.
    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'environments' }));
    await page.locator('.env-list').waitFor();
    assert.equal(await page.locator('.env-item[data-env-id="'+SANDBOX_ID+'"]').count(),0);
    assert.match(await page.locator('.env-projects').first().textContent(), /payments-api/);
    await page.evaluate(() => __ws.dismiss());

    // Disk-stop notice appears on the tab key (failed state) and sidebar row when a sandbox stops due to low disk.
    const reason = "The sandbox stopped because this computer's disk has less than 5 GB free.";
    const diskStopped = sampleSandbox({
      id: '66666666-6666-7666-8666-666666666663',
      name: 'sandbox-666663', title: 'Build',
      state: 'awaiting_settle',
      stop_reason: reason,
    });
    await page.evaluate(row => {
      __r6Host.sandboxes.push(row);
      __r6Host.emitSandboxes();
    }, diskStopped);
    const stoppedKey = page.locator('.tabw.on .tab-key[data-tab-key="sandbox-stopped"]');
    await stoppedKey.waitFor();
    assert.equal(await projSection.locator(`.sb-srow[data-sandbox="${diskStopped.id}"] .sb-state`).textContent(), 'Halted');
    assert.equal(await projSection.locator(`.sb-srow[data-sandbox="${diskStopped.id}"] .sb-state`).getAttribute('title'), reason);
    await edge.press('Home');
    await page.mouse.move(700, 500);
    await page.waitForFunction(() => document.querySelector('.side').getBoundingClientRect().width === 180);
    await checkState(projSection.locator(`.sb-srow[data-sandbox="${diskStopped.id}"]`), 'Halted', false);
    await edge.dblclick();
    await stoppedKey.click();
    await page.locator('[data-sandbox-pending]').getByText(reason, {exact:true}).waitFor();
    assert.equal(await page.locator('[data-sandbox-pending] .diff').count(), 0);
    assert.equal(await page.getByRole('button', {name:'Review sandbox diff'}).count(), 1);
    shots.push(...await snapWidths(page, 'sandbox-disk-stop', ['.tab-notice-menu']));
    await page.keyboard.press('Escape');
    await page.evaluate(id => {
      const i = __r6Host.sandboxes.findIndex((s) => s.id === id);
      if (i >= 0) __r6Host.sandboxes.splice(i, 1);
      __r6Host.emitSandboxes();
    }, diskStopped.id);

    // The cross and context menu share the in-flight request. Leave the failure visible for retry.
    await edge.press('Home');
    await page.waitForFunction(() => document.querySelector('.side').getBoundingClientRect().width === 180);
    await page.evaluate(() => { __r6Host.holdEnd = true; });
    await runningRow.hover();
    await runningRow.locator('> .x').click();
    await page.mouse.move(700, 500);
    await edge.focus();
    await runningRow.locator('.sb-state', { hasText:'Ending' }).waitFor({timeout:3000});
    await checkState(runningRow, 'Ending', false);
    await runningRow.locator('> button.row').click({button:'right'});
    await page.getByText('End sandbox',{exact:true}).click();
    assert.equal(await page.evaluate(() => __r6Host.log.filter(l => l.name === 'host.sandbox_end').length), 1);
    await page.mouse.move(700, 500);
    await page.evaluate(() => { __r6Host.holdEnd = false; __r6Host.failEnd(); });
    await edge.focus();
    await runningRow.locator('.sb-state', { hasText:'Failed' }).waitFor({timeout:3000});
    await checkState(runningRow, 'Failed', false);
    await page.evaluate(() => __ws.clearError());
    await edge.dblclick();
    // Open Sandbox tab key -> click End sandbox -> host.sandbox_end runs, sandbox terminal tab closes, diff tab opens immediately with Keep & Discard.
    await sbKey.click();
    await page.locator(`[data-sandbox-detail="${SANDBOX_ID}"]`).getByRole('button', { name: 'End sandbox' }).click();
    const diffPane = page.locator(`[data-sandbox-diff="${SANDBOX_ID}"]`);
    await diffPane.waitFor();
    assert.equal(await page.locator(`.tab[data-id="${TERM_SANDBOX}"]`).count(), 0, 'Ended sandbox terminal tab must close');
    assert.equal(await projSection.locator('.srow:not(.sb-srow)').count(), 1, 'Ended sandbox must not leave a duplicate local session row');
    assert.equal(await runningRow.getAttribute('data-sandbox-state'), 'awaiting_review');
    assert.equal(await runningRow.locator('.sb-ended').textContent(), 'Ended');
    assert.equal(await runningRow.locator('.sb-state').textContent(), 'Review');
    await diffPane.getByRole('button',{name:'Git settings changed .gitattributes'}).waitFor();
    await diffPane.getByRole('button',{name:'Made executable src/auth.ts'}).waitFor();
    assert.match(await diffPane.textContent(), /src\/auth\.ts/);
    assert.match(await diffPane.textContent(), /src\/sandbox-note\.txt/);
    assert.match(await diffPane.locator('.sb-removed-row').textContent(), /Removed to free spacebuild\/cache.bin1,048,576 B/);
    assert.deepEqual(await diffPane.locator('.sb-refused dd').allTextContents(), several);
    await page.screenshot({path:proof('refused-review'), animations:'disabled', caret:'hide'});
    const notices = diffPane.getByLabel('Sandbox review notices');
    assert.deepEqual(await notices.locator('.path').allTextContents(), ['.gitattributes', 'src/auth.ts', 'vendor/lib']);
    assert.ok(await notices.evaluate(el => el.getBoundingClientRect().bottom <= el.parentElement.querySelector('.files:not(.sb-review-notices)').getBoundingClientRect().top + 1));
    // Destructive quiet key first, ordinary sharing key, primary Keep at right.
    const actionGeom = await diffPane.locator('.sb-diff-actions').evaluate((footer) => {
      const buttons = [...footer.querySelectorAll('button')];
      return buttons.map((b) => {
        const r = b.getBoundingClientRect();
        return { text: b.innerText.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
    });
    assert.deepEqual(actionGeom.map((b) => b.text), [`Discard ${sb.name} changes`, `Send ${sb.name} diff to agent`, `Keep ${sb.name} changes in main`]);
    assert.deepEqual(await diffPane.locator('.sb-diff-actions button').evaluateAll(bs => bs.map(b => b.dataset.rank)), ['quiet','ordinary','primary']);
    assert.equal(await diffPane.locator('.sb-diff-actions button').first().getAttribute('data-tone'), 'gone');
    assert.ok(actionGeom[2].left > actionGeom[1].right);
    assert.ok(Math.abs(actionGeom[2].top - actionGeom[0].top) <= 2, 'Action row buttons stay on one line');
    shots.push(...await snapWidths(page, 'sandbox-diff-review', ['.sb-diff-pane']));
    await notices.getByRole('button', { name: /vendor\/lib/ }).click();
    assert.match(await diffPane.locator('[id="sb-diff-vendor/lib"]').textContent(), /Subproject commit/);

    // Send to agent opens the shared composer with only this project's local sessions, copies and sends the short prompt.
    await diffPane.getByRole('button', { name: `Send ${sb.name} diff to agent` }).click();
    const compose = page.locator('dialog.kit-compose[open]');
    await compose.waitFor();
    assert.equal(await compose.locator('header strong').textContent(), `${sb.name} diff`);
    assert.equal(await compose.locator('header .kit-compose-aside').textContent(), 'payments-api');
    assert.equal(await compose.locator('.kit-destination .kit-compose-aside').textContent(), 'This computer');
    // Destination picker offers Audit invoices (local payments-api), never the sandbox's own session, other projects, or remote environments.
    const destBtn = compose.getByRole('button', { name: 'Destination' });
    await destBtn.click();
    const menuOptions = await page.locator('.session-destinations [role="menuitemradio"]').allTextContents();
    assert.ok(menuOptions.some((t) => t.includes('Audit invoices')), `expected local session in ${JSON.stringify(menuOptions)}`);
    assert.ok(!menuOptions.some((t) => t.includes('Check tokens')), `sandbox session must be excluded: ${JSON.stringify(menuOptions)}`);
    assert.ok(!menuOptions.some((t) => t.includes('DB audit')), `other project session must be excluded: ${JSON.stringify(menuOptions)}`);
    assert.ok(!menuOptions.some((t) => t.includes('devbox')), `remote environment must be excluded: ${JSON.stringify(menuOptions)}`);
    assert.equal(
      await page.evaluate(() => __r6Host.log.some((e) => e.name === 'host.environment_board_sessions')),
      false,
      'sandbox review composer must not query remote environment sessions',
    );
    await page.locator('.session-destinations [role="menuitemradio"]').filter({ hasText: 'Audit invoices' }).click();
    await compose.locator('textarea').fill('Can the counter still be off by one?');
    shots.push(...await snapWidths(page, 'sandbox-diff-send', ['dialog.kit-compose']));
    const expectedPrompt = `Review ${sb.name} in payments-api. Can the counter still be off by one? Read the changes with \`align52 sandbox diff ${sb.name}\`.`;
    await compose.getByRole('button', { name: 'Copy as a prompt' }).click();
    await compose.getByText('Prompt copied.', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__fake.clipboard), expectedPrompt);
    assert.ok(!expectedPrompt.includes('verifyToken'), 'diff text itself is never pasted');
    await compose.getByRole('button', { name: 'Send to Claude Code' }).click();
    await compose.waitFor({ state: 'detached' });
    await page.waitForFunction(
      ({ term, expected }) => window.__fake.terminalInput.some((entry) => entry.term === term && entry.text === expected + '\r'),
      { term: TERM_LOCAL, expected: expectedPrompt },
    );
    // Return to the diff tab to continue verifying Discard and Keep.
    await page.locator(`.tab[data-id="sandbox-diff:${SANDBOX_ID}"]`).click();
    await diffPane.waitFor();

    // The failed Keep leaves the copy available for an explicit Discard.
    await diffPane.getByRole('button', { name: `Keep ${sb.name} changes in main` }).click();
    await diffPane.getByText('Keep refused the changed submodule at vendor/lib.', {exact:true}).waitFor();
    const settleCall = await page.evaluate(() => __r6Host.log.find((e) => e.name === 'host.sandbox_settle'));
    assert.deepEqual(settleCall.args, { sandbox: SANDBOX_ID, keep: true });

    // A missing agent in a sandbox offers only the shell.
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
    assert.ok((await missing.textContent()).includes('No agent installed in ' + sb.name));
    assert.equal(await missing.locator('.rt-missing-sub').count(), 0);
    assert.deepEqual(await missing.locator('button').allTextContents(), ['Open shell in ' + sb.name]);
    await page.mouse.move(0,0);
    await require('./review-shot.cjs')(page, 'missing-agent');
    shots.push(...await snapWidths(page, 'sandbox-missing-agent', ['.rt-pane']));

    const large = sampleSandbox({id:'66666666-6666-7666-8666-666666666668', name:'Packaging sandbox', state:'awaiting_settle', oversized:'release/archive.tar', low_disk_discard_bytes:12345678, removed_files:[{path:'build/archive',bytes:3000000000}]});
    await page.evaluate(row => { __r6Host.sandboxes.push(row); __r6Host.emitSandboxes(); }, large);
    const largeKey = page.locator('.tabw.on .tab-key[data-tab-key="sandbox-stopped"]');
    await largeKey.waitFor();
    await largeKey.click();
    await page.locator('.tab-notice-menu:popover-open .tn-pending-item').filter({hasText:large.name}).getByRole('button', {name:'Review sandbox diff'}).click();
    const refused = page.locator(`[data-sandbox-diff="${large.id}"]`);
    await refused.getByText('Changes exceed 2 GiB').waitFor();
    assert.equal(await refused.locator('.sb-size-row bdi').textContent(), large.oversized);
    assert.equal(await refused.getByRole('button', {name:/^Keep /}).count(), 0);
    assert.ok(await refused.getByRole('button', {name:`Discard ${large.name} changes`}).isEnabled());
    await refused.getByText('Removed to free space').waitFor();
    await refused.getByText('Below the disk floor after recovery').waitFor();
    assert.equal(await refused.getByRole('button', {name:`Discard ${large.name} changes`}).getAttribute('data-rank'), 'quiet');
    shots.push(...await snapWidths(page, 'sandbox-oversized', ['.sb-size-row', '.sb-diff-actions']));

    // A second sandbox with unchanged gitlinks can still Keep from its Awaiting review sidebar row, and leaves the sidebar once kept.
    const ordinary = sampleSandbox({id:'66666666-6666-7666-8666-666666666667', name:'Ordinary sandbox', title:'Ordinary sandbox', state:'awaiting_settle'});
    await page.evaluate(row => { __r6Host.sandboxes.push(row); __r6Host.emitSandboxes(); }, ordinary);
    const ordinaryRow = projSection.locator(`.sb-srow[data-sandbox="${ordinary.id}"]`);
    await ordinaryRow.waitFor();
    assert.equal(await ordinaryRow.locator('.sb-ended').textContent(), 'Ended');
    assert.equal(await ordinaryRow.locator('.sb-state').textContent(), 'Review');
    await ordinaryRow.locator('> button.row').click();
    const ordinaryDiff = page.locator(`[data-sandbox-diff="${ordinary.id}"]`);
    await ordinaryDiff.getByRole('button', { name: `Keep ${ordinary.name} changes in main` }).click();
    assert.equal(await ordinaryDiff.locator('[data-sandbox-settled]').textContent(), 'Kept in main');
    await ordinaryRow.waitFor({ state: 'detached' });

    assert.deepEqual(page.errors, []);
  } finally {
    await page.context().close();
  }
}

async function checkRemoteReview(browser, url, shots) {
  // A stopped sandbox is still reviewed on the machine that owns its copy.
  const remote = sampleSandbox({
    id: '66666666-6666-7666-8666-666666666669', name: 'sandbox-0db064',
    title: 'try upgrade', sandbox_machine: SSH_ENV_ID, state: 'awaiting_settle', agent: 'codex',
    project_name: 'tapped', destination: 'bench', files: 3, insertions: 5,
  });
  const records = baseRecords({ projectPatch: { name: 'tapped', folder: '/Users/sam/projects/tapped' } });
  records.terminals[0].title = records.sessions[0].name = 'Usage rows';
  records.terminals[0].cwd = records.sessions[0].cwd = records.projects[0].folder;
  const dev = { id: SSH_ENV_ID, name: 'devbox', hops: [{ kind: 'ssh', host: 'devbox' }], state: 'online', offline: false };
  const page = await openR6(browser, url, { dpr: 2, records, hostConfig: { environments: [dev], sandboxes: [remote] } });
  const capture = async name => {
    const file = proof('remote-sandbox-review-' + name);
    await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
    shots.push(file);
  };
  const changeMachine = patch => page.evaluate(machine => {
    __ws.envStore.setEnvironments([machine]);
    __motion.redraw();
  }, { ...dev, ...patch });
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const project = page.locator(`.side section.ws[data-workspace="${PROJ_ID}"]`);
    await project.locator(`.sb-srow[data-sandbox="${remote.id}"] > button.row`).focus();
    await page.keyboard.press('Enter');
    const review = page.locator(`[data-sandbox-diff="${remote.id}"]`);
    const save = review.locator('.sb-diff-actions [data-rank="primary"]');
    await save.waitFor();
    assert.equal(await review.locator('.sb-machine').innerText(), 'devbox');
    assert.equal(await review.locator('.sb-diff-send').count(), 0);
    for (const width of [1180, 760]) {
      await page.setViewportSize({ width, height: 760 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await capture(width);
      await auditCraft(page, 'remote-sandbox', width, ['.sb-diff-actions', '.sb-diff-title-row']);
    }
    await changeMachine({ state: 'offline', offline: true });
    await save.waitFor({ state: 'detached' });
    await review.getByText('Offline', { exact: true }).waitFor();
    await capture('offline');
    assert.equal(await review.locator('.sb-diff-actions button').count(), 0);
    await changeMachine({ name: 'benchmarkbox' });
    await save.waitFor();
    await capture('long');
    await auditCraft(page, 'remote-sandbox', 760, ['.sb-diff-actions', '.sb-diff-title-row']);
    await save.focus();
    await page.keyboard.press('Enter');
    await review.getByText('Kept in bench', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => __r6Host.log.filter(l => l.name === 'host.sandbox_settle').at(-1).args),
      { sandbox: remote.id, keep: true });
    assert.deepEqual(page.errors, []);
  } finally { await page.context().close(); }
}

async function main() {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(proof("review")), { recursive: true });
  const srv = await serve(path.join(root, 'ui/dist'));
  const browser = await engine.launch({ headless: true });
  const shots = [];
  try {
    await checkRemoteReview(browser, srv.url, shots);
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
