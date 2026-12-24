// Typing fields ("Fine grain", round 3): verifies every typing field across the workspace, board, and kit gallery
// across all four themes at 1× and 2× DPR, in every state (empty, focused, partial, full, overflowing, refused,
// disabled, read-only, Effects: Still). Asserts zero drawn border/outline/shadow, recorded box & baseline geometry,
// dense far-end run when full/overflowing, whole-device-pixel cell alignment, real typing/selection/paste/IME, and
// zero running animations at rest.
// Usage: node scripts/fields-check.cjs [--chromium | --webkit] [--shots=<dir>] [--no-shots]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const checkEngines = require('./check-engines.cjs');
const { finishMotion, waitFinite } = require('./certain.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { buildKit, openKit } = require('./kit-shots.cjs');
const { serve, open, workspaceReady, boardWindow, emptyBoard } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { projects } = require('./projects-fixtures.cjs');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'ui/dist');
const THEMES = ['graphite', 'black', 'slate', 'umber'];
const NO_SHOTS = process.argv.includes('--no-shots');
const shotsArg = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS_DIR = NO_SHOTS ? null : path.resolve(ROOT, shotsArg ? shotsArg.slice('--shots='.length) : 'output/text-fields');
const PROTOCOL = Number(/export const VERSION = (\d+)/.exec(fs.readFileSync(path.join(ROOT, 'core/proto/protocol.ts'), 'utf8'))[1]);

const ENV_DEVBOX = '0195a000-0000-7000-8000-000000000001';
const SB_ID = '0195b000-0000-7000-8000-000000000001';

// Baseline box & baseline metrics recorded before the field family rewrite (1440×900 / 1180×760).
const BASELINE = {
  browserCode: { rowH: 44, inpH: 28, inpTopOffset: 8.5, padL: 10 },
  settingsFont: { rowH: 33, inpW: 240, inpH: 24, fontSize: 12, padL: 8 },
  // Find reserves all control slots from the first paint.
  find: { headH: 32, headW: 392, inpW: 131, inpH: 32, inpTopOffset: 0, padL: 0 },
  prompt: { sheetW: 600, sheetH: 440, taW: 598, taH: 300, taTopOffset: 1, fontSize: 15, padL: 16, padT: 16 },
};

let ENGINE = 'chromium';
let checksPassed = 0;
let shotsWritten = 0;

function check(cond, msg) {
  assert.ok(cond, `[${ENGINE}] ${msg}`);
  checksPassed++;
}

async function settlePage(page) {
  await finishMotion(page);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const a of document.getAnimations()) {
      if (a.effect?.getTiming().iterations !== Infinity) a.finish();
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

async function snap(locator, filename) {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await settlePage(locator.page());
  await locator.screenshot({ path: path.join(SHOTS_DIR, filename), caret: 'hide' });
  shotsWritten++;
}

async function snapClip(page, clip, filename) {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await settlePage(page);
  await page.screenshot({ path: path.join(SHOTS_DIR, filename), clip, caret: 'hide' });
  shotsWritten++;
}

/** Core invariant audit on any `.kit-field-box` (single-line, multiline, or FieldSurface). */
async function auditField(locator, label, opts = {}) {
  const {
    expectFull = false,
    expectOverflow = false,
    expectRefused = false,
    expectDisabled = false,
    expectReadOnly = false,
    expectFocused = false,
    expectEmpty = null,
    expectLines = false,
    checkPaint = false,
    stillEffects = false,
    refusedReason = null,
  } = opts;

  const page = locator.page();
  await settlePage(page);

  const info = await locator.evaluate((box) => {
    const dpr = window.devicePixelRatio || 1;
    const control = box.querySelector(':scope > .kit-field, :scope > .pb-note-text, :scope > [contenteditable], :scope > input, :scope > textarea');
    const rem = box.querySelector(':scope > .kit-field-remaining');
    const cells = rem?.querySelector(':scope > .kit-field-cells');
    const bStyle = getComputedStyle(box);
    const cStyle = control ? getComputedStyle(control) : null;
    const rStyle = rem ? getComputedStyle(rem) : null;
    const kStyle = cells ? getComputedStyle(cells) : null;
    const gBefore = rem ? getComputedStyle(rem, '::before') : null;
    const gAfter = rem ? getComputedStyle(rem, '::after') : null;
    const bRect = box.getBoundingClientRect();
    const rRect = rem ? rem.getBoundingClientRect() : null;
    const noBorders = (s) => ['Top', 'Right', 'Bottom', 'Left'].every((side) => parseFloat(s['border' + side + 'Width']) === 0);
    const noRadius = (s) => ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].every((c) => parseFloat(s['border' + c + 'Radius']) === 0);
    const cellsVar = box.style.getPropertyValue('--field-cells') || '';
    const decodedSvg = decodeURIComponent(cellsVar);
    const wMatch = /width='(\d+)'/.exec(decodedSvg);
    const hMatch = /height='(\d+)'/.exec(decodedSvg);
    const cellY = parseFloat(box.style.getPropertyValue('--field-cell-y') || '0');
    const grainY = parseFloat(box.style.getPropertyValue('--field-grain-y') || '0');
    const runningAnims = box.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
    const iconsInside = [...box.querySelectorAll('svg, .i')].filter((el) => !el.closest('[data-sign=refused]')).length;
    const probe = (expr) => {
      const el = document.createElement('span');
      el.style.color = expr;
      box.appendChild(el);
      const val = getComputedStyle(el).color;
      el.remove();
      return val;
    };
    const normalFg = probe('var(--fg)');
    const disabledInk = probe('var(--field-disabled-ink)');
    return {
      dpr,
      hasControl: !!control,
      hasRem: !!rem,
      hasCells: !!cells,
      boxNoBorder: noBorders(bStyle),
      boxNoRadius: noRadius(bStyle),
      boxNoShadow: bStyle.boxShadow === 'none',
      boxNoOutline: bStyle.outlineStyle === 'none' || parseFloat(bStyle.outlineWidth) === 0,
      ctrlNoBorder: cStyle ? noBorders(cStyle) : false,
      ctrlNoRadius: cStyle ? noRadius(cStyle) : false,
      ctrlNoShadow: cStyle ? cStyle.boxShadow === 'none' : false,
      ctrlNoOutline: cStyle ? (cStyle.outlineStyle === 'none' || parseFloat(cStyle.outlineWidth) === 0) : false,
      ctrlColor: cStyle?.color ?? '',
      ctrlWeight: cStyle?.fontWeight ?? '',
      normalFg,
      disabledInk,
      caretColor: cStyle?.caretColor ?? '',
      userSelect: cStyle?.userSelect || cStyle?.webkitUserSelect || '',
      pointerEvents: cStyle?.pointerEvents ?? '',
      remAriaHidden: rem?.getAttribute('aria-hidden') === 'true',
      remPointerEvents: rStyle?.pointerEvents ?? '',
      remVis: rStyle?.visibility ?? '',
      smoothPrompt: box.matches('.session-sheet > [data-lines]'),
      paperFill: getComputedStyle(box).backgroundImage,
      remOpacity: parseFloat(rStyle?.opacity ?? '1'),
      remW: rRect?.width ?? 0,
      remLeft: rRect?.left ?? 0,
      remRight: rRect?.right ?? 0,
      boxTop: bRect.top,
      boxLeft: bRect.left,
      boxRight: bRect.right,
      boxW: bRect.width,
      boxH: bRect.height,
      cellY,
      grainY,
      svgW: wMatch ? Number(wMatch[1]) : 0,
      svgH: hMatch ? Number(hMatch[1]) : 0,
      crispSvg: decodedSvg.includes("shape-rendering='crispEdges'"),
      cellsBgImg: kStyle?.backgroundImage ?? '',
      cellsMaskSize: kStyle?.maskSize || kStyle?.webkitMaskSize || '',
      grainBeforeMaskSize: gBefore?.maskSize || gBefore?.webkitMaskSize || '',
      grainAfterMaskSize: gAfter?.maskSize || gAfter?.webkitMaskSize || '',
      cellsTransition: kStyle?.transitionDuration ?? '0s',
      isFull: box.hasAttribute('data-full'),
      isEmpty: box.dataset.paper === 'smooth' ? control?.value === '' : box.hasAttribute('data-empty'),
      overflowY: control?.scrollHeight > control?.clientHeight,
      isLines: box.hasAttribute('data-lines'),
      paper: box.getAttribute('data-paper') ?? '',
      isRefused: box.hasAttribute('data-refused'),
      isDisabled: box.hasAttribute('data-disabled'),
      isReadOnly: box.hasAttribute('data-readonly'),
      isFocused: box.hasAttribute('data-focused') || box.getAttribute('data-show') === 'focus' || box.matches(':focus-within'),
      scrollWidth: control?.scrollWidth ?? 0,
      clientWidth: control?.clientWidth ?? 0,
      runningAnims,
      iconsInside,
    };
  });

  const wholePx = (v) => Math.abs(v - Math.round(v)) <= 0.05;

  if (info.smoothPrompt) {
    check(info.hasControl && info.paper === 'smooth' && !info.hasRem && !info.hasCells && !info.svgW,
      label+' uses smooth paper without mounting or measuring a hidden mask');
    check(info.paperFill.includes('radial-gradient'),label+' retains the paper gradient');
    if (expectFull) check(info.overflowY,label+' scrolls the long prompt');
  } else {
    check(info.hasControl && info.hasRem && info.hasCells, `${label}: uses kit field family structure`);
    check(info.remAriaHidden && info.remPointerEvents === 'none', `${label}: texture is aria-hidden and pointer-events:none`);
  }
  check(info.iconsInside === 0, `${label}: no icon inside the field (found ${info.iconsInside})`);
  check(info.boxNoBorder && info.ctrlNoBorder, `${label}: no drawn border on field or control`);
  check(info.boxNoOutline && info.ctrlNoOutline, `${label}: no outline in any state`);
  check(info.boxNoShadow && info.ctrlNoShadow, `${label}: no box-shadow ring in any state`);
  check(info.boxNoRadius && info.ctrlNoRadius, `${label}: square borderless surface (radius 0)`);
  check(info.runningAnims === 0, `${label}: no running animation at rest (found ${info.runningAnims})`);
  if (stillEffects) {
    check(info.cellsTransition === '0s', `${label}: Effects: Still removes all transitions (got ${info.cellsTransition})`);
  }
  if (expectLines) {
    check(info.isLines, `${label}: multiline data-lines set`);
    if (!info.smoothPrompt && !expectDisabled && !expectReadOnly) {
      const wantOp = expectFull && info.paper !== 'leaf' ? 0.34 : 0.5;
      check(Math.abs(info.remOpacity - wantOp) < 0.03, `${label}: multiline half-strength opacity ${info.remOpacity} ≈ ${wantOp}`);
    }
  }
  if (expectEmpty !== null) {
    check(info.isEmpty === expectEmpty, `${label}: expected empty=${expectEmpty}, got ${info.isEmpty}`);
  }
  if (expectFocused) {
    check(info.isFocused, `${label}: focus state active`);
  }
  if (expectDisabled || expectReadOnly) {
    check(!info.hasRem || info.remVis === 'hidden', `${label}: texture hidden when disabled or read-only`);
    check(info.caretColor === 'rgba(0, 0, 0, 0)', `${label}: caret transparent when disabled or read-only (got ${info.caretColor})`);
    if (expectReadOnly) {
      check(info.isReadOnly && info.userSelect !== 'none' && info.pointerEvents !== 'none', `${label}: read-only keeps selectable text`);
      check(info.ctrlColor === info.normalFg, `${label}: read-only keeps normal text tone (${info.ctrlColor} vs ${info.normalFg})`);
      check(info.ctrlColor !== info.disabledInk, `${label}: read-only is not dimmed like disabled (${info.ctrlColor})`);
    } else {
      check(info.isDisabled && info.ctrlColor === info.disabledInk, `${label}: disabled keeps dimmed tone (${info.ctrlColor} vs ${info.disabledInk})`);
    }
  } else if (!info.smoothPrompt) {
    check(info.remVis === 'visible', label+' texture visible');
    check(info.remW >= 16, `${label}: texture run >= 16px (got ${info.remW})`);
    check(info.svgW >= 16 && info.svgW % 4 === 0 && info.svgH === (info.isLines ? 32 : 24) && info.crispSvg,
      `${label}: crisp 4px-grid SVG mask (${info.svgW}×${info.svgH}, crisp=${info.crispSvg})`);
    check(wholePx(info.remRight * info.dpr) && wholePx(info.remLeft * info.dpr),
      `${label}: texture horizontal bounds land on whole device pixels at ${info.dpr}× (left=${info.remLeft}, right=${info.remRight})`);
    check(wholePx((info.boxTop + 2 + info.grainY) * info.dpr),
      `${label}: fine-grain Y origin lands on whole device pixels at ${info.dpr}× (top=${info.boxTop}, grainY=${info.grainY})`);
    if (!info.isLines) {
      check(wholePx((info.boxTop + info.cellY) * info.dpr),
        `${label}: single-line cell Y origin lands on whole device pixels at ${info.dpr}× (top=${info.boxTop}, cellY=${info.cellY})`);
    }
    check(info.cellsMaskSize === 'auto' || info.cellsMaskSize === 'auto auto', `${label}: cells mask never fractionally scaled (${info.cellsMaskSize})`);
    check(info.grainBeforeMaskSize.startsWith('64px 32px') && info.grainAfterMaskSize.startsWith('64px 32px'),
      `${label}: fine-grain mask 1:1 CSS pixels (${info.grainBeforeMaskSize})`);
  }
  if (expectFull && !info.smoothPrompt) {
    check(info.isFull, `${label}: marked data-full`);
    check(info.remW >= 16 && info.remW <= 28, `${label}: full field keeps short dense run at far end (${info.remW}px)`);
    const rightMargin = info.isLines ? (info.paper === 'leaf' ? 5 : 4) : 0;
    check(Math.abs((info.boxRight - info.remRight) - rightMargin) <= 1.5,
      `${label}: dense run sits at far right edge (gap=${(info.boxRight - info.remRight).toFixed(2)}px)`);
  }
  if (expectOverflow) {
    check(info.scrollWidth > info.clientWidth, `${label}: overflowing text scrolls natively (scrollWidth=${info.scrollWidth}, clientWidth=${info.clientWidth})`);
  }
  if (expectRefused) {
    check(info.isRefused, `${label}: data-refused active`);
    check(info.cellsBgImg.includes('linear-gradient'), `${label}: refused far-end tint gradient active (${info.cellsBgImg})`);
    if (refusedReason) {
      const reason = await refusedReason.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          sign: el.getAttribute('data-sign'),
          hasSvg: !!el.querySelector('svg'),
          text: el.textContent.trim(),
          color: s.color,
        };
      });
      check(reason.sign === 'refused' && reason.hasSvg && reason.text.length > 0,
        `${label}: refusal mark and word shown under field (${JSON.stringify(reason)})`);
    }
  }
  if (checkPaint && info.hasRem && !expectDisabled && !expectReadOnly) {
    const before = await locator.screenshot({ caret: 'hide' });
    await locator.locator(':scope > .kit-field-remaining').evaluate((el) => { el.style.visibility = 'hidden'; });
    const after = await locator.screenshot({ caret: 'hide' });
    await locator.locator(':scope > .kit-field-remaining').evaluate((el) => { el.style.removeProperty('visibility'); });
    check(before.equals(after) === info.smoothPrompt, `${label}: far-end texture paints only on textured paper`);
  }
  return info;
}

/** Exercises native typing, selection replacement, paste, IME composition, and horizontal scroll overflow. */
async function checkNativeBehavior(page, box, input, label) {
  await input.click();
  await input.fill('');
  const emptyW = await box.locator(':scope > .kit-field-remaining').evaluate((el) => el.getBoundingClientRect().width);

  // 1. Typing
  await page.keyboard.type('hello world');
  check((await input.inputValue()) === 'hello world', `${label}: keyboard typing reaches value`);
  const w1 = await box.locator(':scope > .kit-field-remaining').evaluate((el) => el.getBoundingClientRect().width);
  await page.keyboard.type(' monospace');
  check((await input.inputValue()) === 'hello world monospace', `${label}: additional typing reaches value`);
  const w2 = await box.locator(':scope > .kit-field-remaining').evaluate((el) => el.getBoundingClientRect().width);
  check(w2 < w1 || w1 <= 24, `${label}: texture clears as text grows (${w1} -> ${w2})`);

  // 2. Selection & replacement
  await input.evaluate((el) => el.setSelectionRange(6, 21));
  await page.keyboard.type('align');
  check((await input.inputValue()) === 'hello align', `${label}: selection replacement reaches value`);

  // 3. Paste (synthetic ClipboardEvent + insertText)
  await input.evaluate((el) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    const dt = new DataTransfer();
    dt.setData('text/plain', '-52');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    if (!ev.defaultPrevented) {
      document.execCommand('insertText', false, '-52');
    }
  });
  check((await input.inputValue()) === 'hello align-52', `${label}: paste reaches value`);

  // 4. IME composition
  await input.evaluate((el) => {
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
    el.dispatchEvent(new CompositionEvent('compositionupdate', { data: '日本', bubbles: true }));
    const next = el.value + '日本';
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, next);
    el.dispatchEvent(new InputEvent('input', { data: '日本', inputType: 'insertCompositionText', isComposing: true, bubbles: true }));
    el.dispatchEvent(new CompositionEvent('compositionend', { data: '日本', bubbles: true }));
    el.dispatchEvent(new InputEvent('input', { data: '日本', inputType: 'insertCompositionText', isComposing: false, bubbles: true }));
  });
  check((await input.inputValue()) === 'hello align-52日本', `${label}: IME composition reaches value`);

  // 5. Overflowing scroll keeps dense far-end run
  const longText = 'ghcr.io/tidepool/very-long-namespace-with-many-segments/service-runner:2026-12-17-build-999';
  await input.fill(longText);
  check((await input.inputValue()) === longText, `${label}: long overflowing value kept`);
  await auditField(box, `${label} (overflowing)`, { expectFull: true, expectOverflow: true, checkPaint: true });
  await input.fill('');
}

// Lightweight sandbox sign-in host stub (same contract as starting-check.cjs) to reach Browser code + Sandbox image.
function installSandboxSignIn({ sb, protocol }) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const fix = (window.__sb = { terminals: [], raw: null, links: new Map(), linked: new Set(), next: 1 });
  const frame = (obj) => {
    const p = enc.encode(JSON.stringify(obj)), out = new Uint8Array(5 + p.length);
    new DataView(out.buffer).setUint32(0, p.length + 1, true);
    out.set(p, 5); return out;
  };
  window.__remoteHost = (name, args = {}) => {
    if (name === 'host.sandbox_runtime') return { runtime: 'docker', running: true };
    if (name === 'host.sandbox_signins') return { kept: [] };
    if (name === 'host.sandbox_fetch_needed') return { needed: false, image: '' };
    if (name === 'host.sandbox_list') return { sandboxes: [] };
    if (name === 'host.sandbox_start') {
      const sandbox = { id: sb, name: 'Sandbox (cuegrid)', project_id: args.project_id, project_name: args.project_name, image: args.image,
        runtime: 'docker', network: args.network, network_label: 'Model providers', container: 'a52dev-sign-sb', agent: args.agent,
        state: 'running', branch: 'align52/a52a', destination: 'main', left_out: false, files: 0, insertions: 0, deletions: 0, created: Date.now() };
      const environment = { id: sb, name: sandbox.name, hops: [{ kind: 'docker', container: sandbox.container, runtime: 'docker' }],
        state: 'offline', offline: true, sandbox: true, sandbox_image: args.image, sandbox_network: args.network };
      return { environment, sandbox, preparing: null, signin_kept: 'Claude Code', signin_busy: null };
    }
    if (name === 'host.environment_connect') {
      if (args.background && !fix.linked.has(args.target)) {
        fix.linked.add(args.target);
        queueMicrotask(() => __fake.emit({ target: args.target, generation: ++fix.next }, 'environment_back'));
      }
      return { attempt: 'att-1' };
    }
    if (name === 'host.environment_page_open') return { host: 'claude.ai', paste: true };
    if (name === 'host.environment_signin_code') return { host: 'claude.ai', agent: 'Claude Code' };
    if (name === 'host.sandbox_end') return { sandbox: null };
    return {};
  };
  window.__targetFixture = {
    open(target, _gen, send) {
      const push = (c) => send(frame(c));
      fix.links.set(target, push);
      fix.raw = send;
      push({ t: 'welcome', v: protocol, as: 'device', core: 'fixture', build: 'test', calls: ['sub', 'agents.detect', 'terminal.open', 'terminal.stop'] });
    },
    send(target, _gen, bytes) {
      const push = fix.links.get(target);
      if (!push) return false;
      for (let at = 0; at < bytes.length;) {
        const len = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
        const kind = bytes[at + 4], body = bytes.subarray(at + 5, at + 4 + len);
        at += 4 + len;
        if (kind === 1) continue;
        const c = JSON.parse(dec.decode(body));
        if (c.t !== 'call') continue;
        const reply = (ok) => push({ t: 'reply', id: c.id, ok });
        if (c.name === 'sub') { push({ t: 'change', snap: true, rev: 1, sets: [] }); reply({ rev: 1 }); }
        else if (c.name === 'agents.detect') reply({ agents: [{ id: 'claude', installed: true, supported: true, signed_in: false, stale: false }] });
        else if (c.name === 'terminal.open') { const s = 100 + fix.terminals.length; fix.terminals.push({ id: c.args.id, s }); reply({ s, credit: 65536, from: 0 }); }
        else if (c.name === 'terminal.stop') reply(null);
      }
      return true;
    },
  };
  fix.sayCodePage = () => {
    const t = fix.terminals.at(-1);
    const link = 'https://claude.ai/oauth/authorize?z-' + '1'.padStart(43, 'k');
    const bytes = enc.encode(`Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${link}\x07${link}\x1b]8;;\x07\r\nPaste code here if prompted > `);
    const f = new Uint8Array(9 + bytes.length);
    new DataView(f.buffer).setUint32(0, bytes.length + 5, true);
    f[4] = 1; new DataView(f.buffer).setUint32(5, t.s, true); f.set(bytes, 9);
    fix.raw(f);
  };
  fix.page = (said) => __fake.emit({ target: sb, terminal: fix.terminals.at(-1).id, environment: 'Sandbox (cuegrid)', sandbox: true, ...said }, 'environment_page');
}

// ── 1. Kit gallery across all 4 themes and 1× + 2× DPR ───────────────────────────────────────────────────────────────
async function checkKitGallery(browser, kitUrl) {
  for (const dpr of [1, 2]) {
    const page = await openKit(browser, kitUrl, { viewport: { width: 1280, height: 1200 }, query: '?only=field', dpr });
    try {
      await page.locator('[data-shot=field]').waitFor();
      for (const theme of THEMES) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        await settlePage(page);
        const tag = `kit ${theme} ${dpr}×`;
        await auditField(page.locator('[data-case="dither ground, empty"] .kit-field-box'), `${tag} dither empty`, { expectEmpty: true, checkPaint: dpr === 2 && theme === 'graphite' });
        await auditField(page.locator('[data-case="dither ground, typed"] .kit-field-box'), `${tag} dither typed`, { expectEmpty: false });
        await auditField(page.locator('[data-case="dither ground, full"] .kit-field-box'), `${tag} dither full`, { expectEmpty: false, expectFull: true, checkPaint: dpr === 2 });
        await auditField(page.locator('[data-case="one line, empty"] .kit-field-box'), `${tag} one-line empty`, { expectEmpty: true });
        await auditField(page.locator('[data-case="one line, typed"] .kit-field-box'), `${tag} one-line typed`, { expectEmpty: false });
        await auditField(page.locator('[data-case="one line, with the keyboard"] .kit-field-box'), `${tag} one-line focus`, { expectEmpty: false, expectFocused: true });
        await auditField(page.locator('[data-case="several lines, empty"] .kit-field-box'), `${tag} lines empty`, { expectEmpty: true, expectLines: true });
        await auditField(page.locator('[data-case="several lines, typed"] .kit-field-box'), `${tag} lines typed`, { expectEmpty: false, expectLines: true });
        await auditField(page.locator('[data-case="refused"] .kit-field-box'), `${tag} refused`, {
          expectEmpty: false, expectRefused: true, refusedReason: page.locator('[data-case="refused"] [data-sign=refused]'),
        });
        await auditField(page.locator('[data-case="read-only"] .kit-field-box'), `${tag} read-only`, { expectEmpty: false, expectReadOnly: true });
        await auditField(page.locator('[data-case="disabled"] .kit-field-box'), `${tag} disabled`, { expectEmpty: true, expectDisabled: true });

        if (dpr === 2) {
          await snap(page.locator('[data-shot=field]'), `kit-fields-${theme}.png`);
        }
      }
      // Verify Effects: Still removes transitions on fields.
      await page.evaluate(() => { document.documentElement.dataset.theme = 'graphite'; document.documentElement.dataset.effects = 'still'; });
      await auditField(page.locator('[data-case="one line, typed"] .kit-field-box'), `kit still ${dpr}×`, { stillEffects: true });
    } finally {
      await page.context().close();
    }
  }
}

// ── 2. New session sheet: Prompt, Sandbox custom image, Browser code (+ baseline geometry!) ──────────────────────────
async function checkNewSession(browser, url, dpr) {
  // First verify exact baseline geometry on the plain normal New session sheet (no Effort slider or Sandbox env row).
  const plainPage = await open(browser, { label: 'workspace', records: scene('normal'), url, dpr, viewport: { width: 1440, height: 900 } });
  try {
    await workspaceReady(plainPage);
    await plainPage.evaluate(()=>__ws.openSessionSheet());
    const plainDialog = plainPage.locator('#session-sheet');
    await plainDialog.waitFor();
    await settlePage(plainPage);
    const pm = await plainDialog.evaluate((d) => {
      const dr = d.getBoundingClientRect();
      const ta = d.querySelector('textarea');
      const tr = ta.getBoundingClientRect();
      const cs = getComputedStyle(ta);
      return {
        sheetW: Math.round(dr.width),
        sheetH: Math.round(dr.height),
        taW: Math.round(tr.width),
        taH: Math.round(tr.height),
        taTopOffset: +(tr.top - dr.top).toFixed(1),
        fontSize: parseFloat(cs.fontSize),
        padL: parseFloat(cs.paddingLeft),
        padT: parseFloat(cs.paddingTop),
      };
    });
    check(Math.abs(pm.sheetW - BASELINE.prompt.sheetW) <= 2 && Math.abs(pm.sheetH - BASELINE.prompt.sheetH) <= 2,
      `New session sheet size unchanged (${pm.sheetW}×${pm.sheetH} vs ${BASELINE.prompt.sheetW}×${BASELINE.prompt.sheetH})`);
    check(Math.abs(pm.taW - BASELINE.prompt.taW) <= 2 && Math.abs(pm.taH - BASELINE.prompt.taH) <= 1,
      `New session prompt box unchanged (${pm.taW}×${pm.taH} vs ${BASELINE.prompt.taW}×${BASELINE.prompt.taH})`);
    check(Math.abs(pm.taTopOffset - BASELINE.prompt.taTopOffset) <= 1.5 && pm.fontSize === BASELINE.prompt.fontSize && pm.padL === BASELINE.prompt.padL && pm.padT === BASELINE.prompt.padT,
      `New session prompt baseline unchanged (${JSON.stringify(pm)})`);
  } finally {
    await plainPage.context().close();
  }

  const records = scene('normal');
  require('./session-choices-check.cjs').addChoices(records, records.agents[0].checked);
  const page = await open(browser, { label: 'workspace', records, url, dpr, viewport: { width: 1440, height: 900 } });
  try {
    await workspaceReady(page);
    await page.evaluate(installSandboxSignIn, { sb: SB_ID, protocol: PROTOCOL });

    await page.evaluate(()=>__ws.openSessionSheet());
    const dialog = page.locator('#session-sheet');
    await dialog.waitFor();
    await settlePage(page);

    const promptBox = dialog.locator('.kit-field-box[data-lines]');
    const promptTa = promptBox.locator('textarea');

    // Empty focused prompt
    await auditField(promptBox, `New session prompt empty (${dpr}×)`, { expectLines: true, expectEmpty: true, expectFocused: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(dialog, 'new-session-prompt-empty.png');

    // Partial prompt (blurred so rest state is checked, then focused)
    await promptTa.fill('Check the lap count.');
    await auditField(promptBox, `New session prompt partial focused (${dpr}×)`, { expectLines: true, expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(dialog, 'new-session-prompt-partial.png');

    // A full prompt still has smooth paper.
    await promptTa.fill([
      'Check the lap count when a lap is deleted during an interval set and keep the timer running.',
      'Leave the earlier splits in their original order so the poolside clock matches the printed sheet.',
      'Try an empty pool before you send the results for review, and check narrow widths as well.',
      'If a lane sensor drops a beat, keep the previous reading visible until the next valid turn arrives.',
      'Write a short note on the board if anything in the pacing table still shifts on resize.',
    ].join('\n').repeat(3));
    await auditField(promptBox, `New session prompt many-line full (${dpr}×)`, { expectLines: true, expectEmpty: false, expectFull: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(dialog, 'new-session-prompt-full-many-lines.png');

    // Sandbox custom image field ("Other image…")
    await page.getByRole('button', { name: 'Sandbox image', exact: true }).click();
    const imgMenu = page.locator('.sb-image-menu:popover-open');
    await imgMenu.getByRole('menuitem', { name: 'Other image…', exact: true }).click();
    const imgBox = imgMenu.locator('.sb-image-field');
    const imgInput = imgBox.locator('input');
    await auditField(imgBox, `Sandbox image empty focused (${dpr}×)`, { expectEmpty: true, expectFocused: true });
    if (dpr === 2) await snap(imgMenu, 'sandbox-image-empty.png');
    await imgInput.fill('node:22');
    await auditField(imgBox, `Sandbox image partial (${dpr}×)`, { expectEmpty: false });
    await imgInput.fill('ghcr.io/tidepool/web-runner:22-bookworm');
    await auditField(imgBox, `Sandbox image full (${dpr}×)`, { expectEmpty: false, expectFull: true, expectOverflow: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(imgMenu, 'sandbox-image-full.png');
    // Refused state
    await imgInput.fill('-bad-image');
    await imgMenu.getByRole('button', { name: 'Use image', exact: true }).click();
    await imgMenu.locator('.sb-image-err').waitFor();
    await auditField(imgBox, `Sandbox image refused (${dpr}×)`, {
      expectEmpty: false, expectRefused: true, refusedReason: imgMenu.locator('.sb-image-err'),
    });
    if (dpr === 2) await snap(imgMenu, 'sandbox-image-refused.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sb-image-menu:popover-open'));

    // Browser code row (also locks prompt as readOnly!)
    await promptTa.fill('Fix the lap count.');
    await settlePage(page);
    const unlockedPrompt = await dialog.evaluate((d) => {
      const dr = d.getBoundingClientRect();
      const box = d.querySelector('.kit-field-box[data-lines]');
      const br = box.getBoundingClientRect();
      const ta = box.querySelector('textarea');
      const tr = ta.getBoundingClientRect();
      const cs = getComputedStyle(ta);
      return {
        deckH: +d.querySelector('.sandbox-deck').getBoundingClientRect().height.toFixed(2),
        boxLeft: +(br.left - dr.left).toFixed(2),
        boxTop: +(br.top - dr.top).toFixed(2),
        boxW: +br.width.toFixed(2),
        boxH: +br.height.toFixed(2),
        taLeft: +(tr.left - dr.left).toFixed(2),
        taTop: +(tr.top - dr.top).toFixed(2),
        taW: +tr.width.toFixed(2),
        taH: +tr.height.toFixed(2),
        color: cs.color,
        fontWeight: cs.fontWeight,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
      };
    });
    await page.keyboard.press('Shift+Meta+Enter');
    await page.waitForFunction(() => __sb.terminals.length === 1);
    await page.evaluate(() => __sb.page({ kind: 'asks', why: 'sandbox', ask: 'ask-1', host: 'claude.ai', signin: 'Claude Code' }));
    await page.evaluate(() => __sb.page({ kind: 'unreached', unreached: 'nothing', host: 'claude.ai', port: 54545 }));
    await page.evaluate(() => __sb.sayCodePage());
    await page.getByRole('button', { name: 'Paste code', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#session-sheet')?.dataset.signin === 'paste');
    await settlePage(page);

    // Locked prompt is readOnly -> normal tone & weight, no texture, no caret, non-editable, fixed origin.
    await auditField(promptBox, `New session prompt readOnly (${dpr}×)`, { expectLines: true, expectReadOnly: true });
    const lockedPrompt = await dialog.evaluate((d) => {
      const dr = d.getBoundingClientRect();
      const box = d.querySelector('.kit-field-box[data-lines]');
      const br = box.getBoundingClientRect();
      const ta = box.querySelector('textarea');
      const tr = ta.getBoundingClientRect();
      const cs = getComputedStyle(ta);
      return {
        deckH: +d.querySelector('.sandbox-deck').getBoundingClientRect().height.toFixed(2),
        boxLeft: +(br.left - dr.left).toFixed(2),
        boxTop: +(br.top - dr.top).toFixed(2),
        boxW: +br.width.toFixed(2),
        boxH: +br.height.toFixed(2),
        taLeft: +(tr.left - dr.left).toFixed(2),
        taTop: +(tr.top - dr.top).toFixed(2),
        taW: +tr.width.toFixed(2),
        taH: +tr.height.toFixed(2),
        color: cs.color,
        fontWeight: cs.fontWeight,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        readOnly: ta.readOnly,
      };
    });
    check(
      lockedPrompt.boxLeft === unlockedPrompt.boxLeft &&
      lockedPrompt.boxTop === unlockedPrompt.boxTop &&
      lockedPrompt.boxW === unlockedPrompt.boxW &&
      lockedPrompt.boxH === unlockedPrompt.boxH - (lockedPrompt.deckH - unlockedPrompt.deckH) &&
      lockedPrompt.taLeft === unlockedPrompt.taLeft &&
      lockedPrompt.taTop === unlockedPrompt.taTop &&
      lockedPrompt.taW === unlockedPrompt.taW &&
      lockedPrompt.taH === lockedPrompt.boxH && lockedPrompt.deckH > unlockedPrompt.deckH,
      `New session locked prompt keeps its origin and yields what the code line takes in the deck (${JSON.stringify(unlockedPrompt)} vs ${JSON.stringify(lockedPrompt)})`,
    );
    check(
      lockedPrompt.color === unlockedPrompt.color &&
      lockedPrompt.fontWeight === unlockedPrompt.fontWeight &&
      lockedPrompt.fontSize === unlockedPrompt.fontSize &&
      lockedPrompt.lineHeight === unlockedPrompt.lineHeight,
      `New session locked prompt keeps normal text tone and weight (${JSON.stringify(lockedPrompt)})`,
    );
    check(lockedPrompt.readOnly, `New session locked prompt is readOnly (${dpr}×)`);
    await promptTa.click();
    await page.keyboard.type('extra');
    check((await promptTa.inputValue()) === 'Fix the lap count.', `New session locked prompt cannot be edited (${dpr}×)`);
    await dialog.locator('.session-signin-code input').focus();

    const codeRow = dialog.locator('.session-signin-code');
    const codeBox = codeRow.locator('.kit-field-box');
    const codeInput = codeBox.locator('input');
    const bm = await codeRow.evaluate((row) => {
      const rr = row.getBoundingClientRect();
      const sp = row.querySelector('span').getBoundingClientRect();
      const inp = row.querySelector('input');
      const ir = inp.getBoundingClientRect();
      const cs = getComputedStyle(inp);
      return {
        rowH: Math.round(rr.height),
        inpH: Math.round(ir.height),
        inpTopOffset: +(ir.top - rr.top).toFixed(1),
        spanCenter: +(sp.top + sp.height / 2 - rr.top).toFixed(1),
        inpCenter: +(ir.top + ir.height / 2 - rr.top).toFixed(1),
        padL: parseFloat(cs.paddingLeft),
      };
    });
    check(Math.abs(bm.rowH - BASELINE.browserCode.rowH) <= 1 && Math.abs(bm.inpH - BASELINE.browserCode.inpH) <= 1,
      `Browser code row height unchanged (${bm.rowH}px / inp ${bm.inpH}px)`);
    check(Math.abs(bm.inpTopOffset - BASELINE.browserCode.inpTopOffset) <= 1 && Math.abs(bm.spanCenter - bm.inpCenter) <= 1 && bm.padL === BASELINE.browserCode.padL,
      `Browser code baseline unchanged (${JSON.stringify(bm)})`);

    await auditField(codeBox, `Browser code empty focused (${dpr}×)`, { expectEmpty: true, expectFocused: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(dialog, 'new-session-browser-code-empty.png');
    await codeInput.fill('7K2P');
    await auditField(codeBox, `Browser code partial (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(dialog, 'new-session-browser-code-partial.png');
    if (dpr === 2) {
      await checkNativeBehavior(page, codeBox, codeInput, 'Browser code');
    }
    await codeInput.fill('7K2P6GH4MW9QX8RT5VY3NP2LK7J6HF4DC2BA9ZX8CV7BN6MQ5WR4TY3UI2OP1AS');
    await auditField(codeBox, `Browser code overflowing (${dpr}×)`, { expectEmpty: false, expectFull: true, expectOverflow: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(dialog, 'new-session-browser-code-full.png');
  } finally {
    await page.context().close();
  }
}

// ── 3. Settings: Appearance (Font + Still), Agents (CommandField + assignments + refused), Environments, Voice / Speech ──
async function checkSettings(browser, url, dpr) {
  const records = projects('settings');
  const page = await open(browser, { label: 'workspace', records, url, dpr, viewport: { width: 1180, height: 760 } });
  try {
    await workspaceReady(page);
    const goSection = async (at) => {
      await page.evaluate((a) => { window.__ws.ui.sheet = { kind: 'settings', at: a }; window.__motion.redraw(); }, at);
      await page.locator(`#set-tab-${at}[aria-selected=true]`).waitFor();
      await settlePage(page);
    };

    // Appearance › Terminal Font (+ baseline geometry + Effects: Still)
    await goSection('appearance');
    const fontRow = page.locator('.set-pane .set:has(> .t:text-is("Font"))');
    const fontBox = fontRow.locator('.kit-field-box');
    const fontInput = fontBox.locator('input');
    const fm = await fontRow.evaluate((row) => {
      const rr = row.getBoundingClientRect();
      const lbl = row.querySelector('.t').getBoundingClientRect();
      const inp = row.querySelector('input');
      const ir = inp.getBoundingClientRect();
      const cs = getComputedStyle(inp);
      return {
        rowH: Math.round(rr.height),
        inpW: Math.round(ir.width),
        inpH: Math.round(ir.height),
        labelCenter: +(lbl.top + lbl.height / 2 - rr.top).toFixed(1),
        inpCenter: +(ir.top + ir.height / 2 - rr.top).toFixed(1),
        fontSize: parseFloat(cs.fontSize),
        padL: parseFloat(cs.paddingLeft),
      };
    });
    check(Math.abs(fm.rowH - BASELINE.settingsFont.rowH) <= 1 && fm.inpW === BASELINE.settingsFont.inpW && fm.inpH === BASELINE.settingsFont.inpH,
      `Settings Font row geometry unchanged (${JSON.stringify(fm)})`);
    check(Math.abs(fm.labelCenter - fm.inpCenter) <= 1.5 && fm.fontSize === BASELINE.settingsFont.fontSize && fm.padL === BASELINE.settingsFont.padL,
      `Settings Font baseline unchanged (${JSON.stringify(fm)})`);
    await auditField(fontBox, `Settings Font empty (${dpr}×)`, { expectEmpty: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(page.locator('.sheet'), 'settings-appearance-font.png');
    await fontInput.focus();
    await fontInput.fill('JetBrains Mono');
    await auditField(fontBox, `Settings Font partial focused (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    if (dpr === 2) await checkNativeBehavior(page, fontBox, fontInput, 'Settings Font');
    // Effects: Still -> zero transitions
    await page.getByRole('radio', { name: 'Still' }).click().catch(() => page.getByRole('button', { name: 'Still' }).click());
    await page.waitForFunction(() => document.documentElement.dataset.effects === 'still');
    await auditField(fontBox, `Settings Font Still effects (${dpr}×)`, { stillEffects: true });
    await page.getByRole('radio', { name: 'Full' }).click().catch(() => page.getByRole('button', { name: 'Full' }).click());

    // Agents › Start command (no icon inside, leading assignments in --lit-ice, refused with pixel ×)
    await goSection('agents');
    const cmdRow = page.locator('.agent-entry[data-agent=claude] .agent-command');
    const cmdBox = cmdRow.locator('.kit-field-box');
    const cmdInput = cmdBox.locator('input.ag-cmd');
    await auditField(cmdBox, `Settings Agents Start command empty (${dpr}×)`, { expectEmpty: true, checkPaint: dpr === 2 });
    await cmdInput.fill('MODE=dev claude --model sonnet');
    const hasAssignments = await cmdInput.evaluate((el) => el.hasAttribute('data-assignments') && getComputedStyle(el).backgroundImage.includes('linear-gradient'));
    check(hasAssignments, `Settings Agents Start command keeps leading assignment highlight (${dpr}×)`);
    await auditField(cmdBox, `Settings Agents Start command partial (${dpr}×)`, { expectEmpty: false });
    if (dpr === 2) await snap(page.locator('.sheet'), 'settings-agents-command.png');
    // Trigger refusal via a flag the core refuses (--resume)
    await cmdInput.fill('claude --resume abc');
    await cmdInput.press('Enter');
    const cmdRefused = cmdRow.locator('[data-sign=refused]');
    await cmdRefused.waitFor();
    await auditField(cmdBox, `Settings Agents Start command refused (${dpr}×)`, {
      expectEmpty: false, expectRefused: true, refusedReason: cmdRefused,
    });
    if (dpr === 2) await snap(cmdRow, 'settings-agents-command-refused.png');
    await cmdInput.press('Escape');

    // Environments › Enter SSH address (empty, partial, refused)
    await goSection('environments');
    const enterSshBtn = page.getByRole('button', { name: 'Enter SSH address' });
    if (!(await enterSshBtn.isVisible().catch(() => false))) {
      await page.getByRole('button', { name: 'Add environment' }).click();
    }
    await enterSshBtn.click();
    const sshBox = page.locator('.env-ssh-field');
    const sshInput = sshBox.locator('input.env-ssh-input');
    await auditField(sshBox, `Settings Environments SSH empty (${dpr}×)`, { expectEmpty: true });
    await sshInput.fill('-oProxyCommand=bad');
    await page.getByRole('button', { name: 'Add SSH host' }).click();
    const sshErr = page.locator('.env-manual-err');
    await sshErr.waitFor();
    await auditField(sshBox, `Settings Environments SSH refused (${dpr}×)`, {
      expectEmpty: false, expectRefused: true, refusedReason: sshErr,
    });
    if (dpr === 2) await snap(page.locator('.env-manual'), 'settings-environments-ssh-refused.png');

    // Speech sheet (`consent.tsx`): Address (readOnly selectable), Model, Key (password)
    await page.evaluate(() => { window.__ws.open({ kind: 'speech' }); });
    await page.locator('.terms').waitFor();
    await settlePage(page);
    const speechAddr = page.locator('.terms .set:has(> .t:text-is("Address")) .kit-field-box');
    const speechModel = page.locator('.terms .set:has(> .t:text-is("Model")) .kit-field-box');
    const speechKey = page.locator('.terms .set:has(> .t:text-is("Key")) .kit-field-box');
    await auditField(speechAddr, `Speech Address readOnly (${dpr}×)`, { expectEmpty: false, expectReadOnly: true });
    await auditField(speechModel, `Speech Model (${dpr}×)`, { expectEmpty: false });
    await auditField(speechKey, `Speech Key password empty (${dpr}×)`, { expectEmpty: true });
    await speechKey.locator('input').fill('sk-test-12345678');
    await auditField(speechKey, `Speech Key password typed (${dpr}×)`, { expectEmpty: false });
    if (dpr === 2) await snap(page.locator('.sheet'), 'speech-sheet.png');
  } finally {
    await page.context().close();
  }
}

// ── 4. Terminal Find (+ baseline geometry!) ──────────────────────────────────────────────────────────────────────────
async function checkTerminalFind(browser, url, dpr) {
  const records = scene('busy');
  const screenText = [
    '12:04:29.104 WARN core::retry attempt=1 delay=200ms refused',
    '12:04:30.305 WARN core::retry attempt=2 delay=400ms refused',
    'retry once, retry twice, Retry thrice',
  ].join('\n');
  records.screens = Object.fromEntries(records.terminals.map((t) => [t.id, screenText]));
  const page = await open(browser, { label: 'workspace', records, url, dpr, viewport: { width: 1180, height: 760 } });
  try {
    await workspaceReady(page);
    const pId = Object.values(records.ids.projects)[0];
    await page.evaluate((id) => window.__ws.show(id), pId);
    await page.locator('.pane').first().waitFor();
    await page.evaluate(() => {
      window.__ws.ui.find = window.__ws.current().id;
      window.__motion.redraw();
    });
    const find = page.locator('.terminal-find');
    await find.waitFor();
    await settlePage(page);

    const findBox = find.locator('.kit-field-box');
    const findInput = findBox.locator('#find-text');
    const fm = await find.locator('.find-head').evaluate((head) => {
      const hr = head.getBoundingClientRect();
      const inp = head.querySelector('#find-text');
      const ir = inp.getBoundingClientRect();
      const cs = getComputedStyle(inp);
      return {
        headH: Math.round(hr.height),
        headW: Math.round(hr.width),
        inpW: Math.round(ir.width),
        inpH: Math.round(ir.height),
        inpTopOffset: +(ir.top - hr.top).toFixed(1),
        padL: parseFloat(cs.paddingLeft),
      };
    });
    check(fm.headH === BASELINE.find.headH && Math.abs(fm.headW - BASELINE.find.headW) <= 2 && Math.abs(fm.inpW - BASELINE.find.inpW) <= 2 && fm.inpH === BASELINE.find.inpH,
      `Find box dimensions unchanged (${JSON.stringify(fm)} vs ${JSON.stringify(BASELINE.find)})`);
    check(fm.inpTopOffset === BASELINE.find.inpTopOffset && fm.padL === BASELINE.find.padL,
      `Find baseline unchanged (${JSON.stringify(fm)})`);

    await auditField(findBox, `Terminal Find empty focused (${dpr}×)`, { expectEmpty: true, expectFocused: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(find, 'terminal-find-empty.png');
    await findInput.fill('retry');
    await auditField(findBox, `Terminal Find partial (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(find, 'terminal-find-partial.png');
    await findInput.fill('total_laps_completed_across_all_pool_sessions');
    await auditField(findBox, `Terminal Find full overflowing (${dpr}×)`, { expectEmpty: false, expectFull: true, expectOverflow: true, checkPaint: dpr === 2 });
    if (dpr === 2) await snap(find, 'terminal-find-full.png');
  } finally {
    await page.context().close();
  }
}

// ── 5. Remote Sign-in (`SignInPane`) + Remote Folder (`RemoteFolderSheet`) ───────────────────────────────────────────
async function checkRemoteFields(browser, url, dpr) {
  const records = scene('busy');
  const page = await open(browser, { label: 'workspace', records, url, dpr, viewport: { width: 1180, height: 760 } });
  try {
    await workspaceReady(page);
    await page.evaluate((envId) => {
      window.__remoteHost = (name) => {
        if (name === 'host.environments') {
          return { environments: [{ id: envId, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online' }] };
        }
        if (name === 'host.environment_folders') {
          return { can_create: true, path: '/home/sam/work', entries: [{ name: 'payments-api', path: '/home/sam/work/payments-api' }, { name: 'billing-worker', path: '/home/sam/work/billing-worker' }] };
        }
        return {};
      };
      window.__ws.envStore.environments = [{ id: envId, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online' }];
      window.__ws.envStore.loaded = true;
    }, ENV_DEVBOX);

    // Remote folder picker (`rf-filter`)
    await page.evaluate((envId) => { window.__ws.open({ kind: 'remote-folder', target: envId }); }, ENV_DEVBOX);
    const rfSheet = page.locator(`[data-remote-folder="${ENV_DEVBOX}"]`);
    await rfSheet.waitFor();
    await page.locator('.rf-row').first().waitFor();
    const rfBox = rfSheet.locator('.rf-filter-field');
    const rfInput = rfBox.locator('input.rf-filter');
    await auditField(rfBox, `Remote folder empty (${dpr}×)`, { expectEmpty: true });
    await rfInput.fill('billing');
    await auditField(rfBox, `Remote folder partial (${dpr}×)`, { expectEmpty: false });
    if (dpr === 2) await snap(page.locator('.sheet'), 'remote-folder.png');

    await page.getByRole('button', { name: 'New folder', exact: true }).click();
    await auditField(rfBox, `New folder empty (${dpr}×)`, { expectEmpty: true, expectFocused: true });
    await rfInput.fill('lap-times');
    await auditField(rfBox, `New folder named (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    await page.keyboard.press('Escape');
    check(await rfInput.inputValue() === 'billing', 'Escape restores the filter');

    // Remote sign-in password (`SignInPane` inside New session)
    await page.keyboard.press('Escape');
    await page.evaluate((envId) => {
      window.__ws.envStore.prompts.set(envId, {
        target: envId, attempt: 'att-1', prompt: 'p-1', kind: 'password', label: "sam@devbox's password:",
      });
      window.__ws.openSessionSheet({target:envId,project_id:__ws.ui.view,checkout:'/home/sam/work/payments-api'});
    }, ENV_DEVBOX);
    const rtPane = page.locator('.rt-pane.rt-prompt');
    await rtPane.waitFor();
    const rtBox = rtPane.locator('.rt-prompt-field');
    const rtInput = rtBox.locator('input.rt-prompt-input');
    await auditField(rtBox, `Remote sign-in password empty (${dpr}×)`, { expectEmpty: true, expectFocused: true });
    const secret = 'hunter2-secret-value-99';
    await rtInput.fill(secret);
    await auditField(rtBox, `Remote sign-in password typed (${dpr}×)`, { expectEmpty: false, expectFocused: true, checkPaint: dpr === 2 });
    // Secret must never appear in any attribute, inline style, or textContent of the field box!
    const leaked = await rtBox.evaluate((el, s) => el.outerHTML.includes(s) || el.textContent.includes(s), secret);
    check(!leaked, `Remote sign-in password secret never leaks into DOM or CSS (${dpr}×)`);
    if (dpr === 2) await snap(rtPane, 'remote-signin.png');
  } finally {
    await page.context().close();
  }
}

// ── 6. Board: NoteWriter (FieldSurface), Area rename, SketchDialog (Sketch name + Sketch text), DrawingBar (hex) ────
async function checkBoardFields(browser, url, dpr) {
  const now = Date.UTC(2026, 3, 18, 12, 0);
  const records = scene('busy');
  const project = Object.values(records.ids.projects)[0];
  const pages = [
    { name: 'poolside-timer', area: 'interface', title: 'Poolside timer', form: 'html', files: [], maker: { agent: 'claude' }, time: now, version: 'v1', state: 'draft', pieces: [], threads: [], anchors: [], described_files_changed: false },
    { name: 'last-split', area: 'interface', title: 'Last split', form: 'html', files: [], maker: { agent: 'codex' }, time: now - 1000, version: 'v2', state: 'draft', pieces: [], threads: [], anchors: [], described_files_changed: false },
  ];
  const projectFixture = Object.assign(async (name, args) => {
    if (name === 'pages.list') {
      if (args.since === '1') return new Promise(() => {});
      return { version: '1', areas: ['interface'], pages, notes: [], tidy: { free: [], due: {} } };
    }
    if (name === 'pages.content') {
      return { ...pages[0], file: 'poolside-timer.html', bytes: [...Buffer.from('<html><body style="background:#0e5a64;color:#fff;font:24px sans-serif;padding:24px">01:32</body></html>')] };
    }
    return null;
  }, { calls: [...emptyBoard.calls, 'pages.content', 'pages.edit', 'pages.upload'] });

  const copy = boardWindow(records, project);
  const page = await open(browser, { label: 'workspace', url, records: copy, query: `?project=${project}&window=w1`, viewport: { width: 1280, height: 860 }, dpr, fixed: now, projectFixture });
  try {
    await page.locator('[data-board-key="interface/poolside-timer"] .kit-tile').waitFor();
    await settlePage(page);

    // A. Board NoteWriter on a card leaf (`FieldSurface` + `contentEditable`)
    await page.getByRole('button', { name: 'Write', exact: true }).click();
    const tile = page.locator('[data-board-key="interface/poolside-timer"]');
    await tile.locator('.kit-tile').click();
    const noteBox = tile.locator('.pb-note[data-writing]');
    const noteText = noteBox.locator('.pb-note-text');
    await noteText.waitFor();
    const assertNoteFillsCard = async (when) => {
      const m = await tile.evaluate((t) => {
        const face = t.querySelector(':scope > .kit-tile').getBoundingClientRect();
        const leaf = t.querySelector('.pb-open').getBoundingClientRect();
        const note = t.querySelector('.pb-note[data-writing]').getBoundingClientRect();
        return {
          faceL: +face.left.toFixed(2), faceR: +face.right.toFixed(2), faceW: +face.width.toFixed(2),
          leafL: +leaf.left.toFixed(2), leafR: +leaf.right.toFixed(2),
          noteL: +note.left.toFixed(2), noteR: +note.right.toFixed(2), noteW: +note.width.toFixed(2),
        };
      });
      check(
        Math.abs(m.leafL - m.faceL) <= 0.5 && Math.abs(m.leafR - m.faceR) <= 0.5 &&
        Math.abs(m.noteL - m.faceL) <= 0.5 && Math.abs(m.noteR - m.faceR) <= 0.5,
        `Board note writer fills card width exactly (${when}, ${dpr}×): ${JSON.stringify(m)}`,
      );
    };
    await auditField(noteBox, `Board note writer empty focused (${dpr}×)`, { expectLines: true, expectEmpty: true, expectFocused: true, checkPaint: dpr === 2 });
    await assertNoteFillsCard('empty');
    if (dpr === 2) await snap(tile.locator('.pb-open'), 'board-note-empty.png');

    await page.keyboard.type('Lap counter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Start at zero.');
    await auditField(noteBox, `Board note writer partial (${dpr}×)`, { expectLines: true, expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(tile.locator('.pb-open'), 'board-note-partial.png');

    await page.keyboard.press('Enter');
    await page.keyboard.type('[ ] Keep the timer visible from lane four at every turn');
    await auditField(noteBox, `Board note writer full (${dpr}×)`, { expectLines: true, expectEmpty: false, expectFull: true, checkPaint: dpr === 2 });
    await assertNoteFillsCard('full');
    if (dpr === 2) await snap(tile.locator('.pb-open'), 'board-note-full.png');
    await page.keyboard.press('Escape');

    // B. Board Area rename (`pb-rename-field`)
    await page.locator('[data-area="interface"] h2 button').click();
    await page.getByRole('button', { name: 'Rename area', exact: true }).click();
    const renameBox = page.locator('.pb-selection .pb-rename-field');
    await renameBox.waitFor();
    await auditField(renameBox, `Board area rename (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(page.locator('.pb-selection'), 'board-area-rename.png');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    // C. SketchDialog (`Sketch name` + `Sketch text`) & DrawingBar (`Colour as hex`)
    await page.getByRole('button', { name: 'Draw', exact: true }).click();
    const sketchDlg = page.locator('dialog.person-sketch');
    await sketchDlg.waitFor();
    await settlePage(page);
    const sketchNameBox = sketchDlg.locator('header .kit-field-box');
    await auditField(sketchNameBox, `Sketch name empty (${dpr}×)`, { expectEmpty: true });
    await sketchNameBox.locator('input').fill('Lane split diagram');
    await auditField(sketchNameBox, `Sketch name partial (${dpr}×)`, { expectEmpty: false });

    // Open DrawingBar colour hex field (`Add colour`)
    await sketchDlg.getByRole('button', { name: 'Add colour', exact: true }).click();
    const colourPop = page.locator('.colour-field:popover-open');
    await colourPop.waitFor();
    const hexBox = colourPop.locator('.colour-hex-field');
    const hexInput = hexBox.locator('input.colour-hex');
    await auditField(hexBox, `DrawingBar colour hex valid (${dpr}×)`, { expectEmpty: false });
    if (dpr === 2) await snap(colourPop, 'drawing-bar-hex.png');
    await hexInput.fill('#zzzz');
    await auditField(hexBox, `DrawingBar colour hex refused (${dpr}×)`, { expectEmpty: false, expectRefused: true });
    await page.keyboard.press('Escape');

    // Open Sketch text input (click Text tool then canvas)
    await sketchDlg.getByRole('button', { name: 'Text', exact: true }).click();
    const svgBox = await sketchDlg.locator('svg[aria-label="Drawing canvas"]').boundingBox();
    await page.mouse.click(svgBox.x + svgBox.width / 2, svgBox.y + svgBox.height / 2);
    const sketchTextBox = sketchDlg.locator('.kit-sketch-label .kit-field-box');
    await sketchTextBox.waitFor();
    await auditField(sketchTextBox, `Sketch text empty focused (${dpr}×)`, { expectEmpty: true, expectFocused: true });
    await sketchTextBox.locator('input').fill('Split 01:32');
    await auditField(sketchTextBox, `Sketch text partial (${dpr}×)`, { expectEmpty: false, expectFocused: true });
    if (dpr === 2) await snap(sketchDlg, 'sketch-dialog.png');
  } finally {
    await page.context().close();
  }
}

async function main() {
  const kitTemp = temporaryFolder();
  await buildKit(kitTemp);
  const server = await serve(DIST);
  const kitServer = await serve(kitTemp);
  try {
    for (const engine of checkEngines()) {
      ENGINE = engine.name();
      const browser = await engine.launch();
      try {
        await checkKitGallery(browser, kitServer.url);
        for (const dpr of [1, 2]) {
          await checkNewSession(browser, server.url, dpr);
          await checkSettings(browser, server.url, dpr);
          await checkTerminalFind(browser, server.url, dpr);
          await checkRemoteFields(browser, server.url, dpr);
          await checkBoardFields(browser, server.url, dpr);
        }
        console.log(`PASS ${ENGINE} fields-check (${checksPassed} assertions${SHOTS_DIR ? `, ${shotsWritten} pictures -> ${path.relative(ROOT, SHOTS_DIR)}` : ''})`);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await kitServer.close();
    await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
