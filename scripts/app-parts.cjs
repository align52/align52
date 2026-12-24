// Lift surfaces out of the running window: their DOM, and only the style rules that match it.
// Used by render-canvas.cjs. Everything here runs in the headless page that shows the real app.
// A state a pointer or a caret would give (hover, press, focus) becomes a class, so a scene can put it on.
const STATES = [[/:hover/g, '.is-hover'], [/:active/g, '.is-active'], [/:focus-visible/g, '.is-keyed'], [/:focus-within/g, '.has-focus'],
  [/:focus/g, '.is-focus'], [/:popover-open/g, '.is-open'], [/:placeholder-shown/g, '.is-empty']];

function library({ states }) {
  const rename = (sel) => states.reduce((s, [from, to]) => s.replaceAll(from, to), sel);
  const state = new RegExp('(?:' + states.map(([, to]) => to.replace('.', '\\.')).join('|') + ')(?![\\w-])', 'g');
  // A state is absent while the window rests: inside :not() it always holds, elsewhere the element is what counts.
  const resting = (sel) => {
    const held = [];
    return sel.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, (m) => `\u0001${held.push(m) - 1}\u0002`).replace(state, '')
      .replace(/\u0001(\d+)\u0002/g, (m, i) => held[i]);
  };
  const split = (text) => {
    const out = []; let depth = 0, from = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && !depth) { out.push(text.slice(from, i).trim()); from = i + 1; }
    }
    return out.concat(text.slice(from).trim());
  };
  // A list in which a state alone would do always holds: the state comes and goes.
  const loosen = (text) => {
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const open = /^:(?:is|where)\(/.exec(text.slice(i, i + 7))?.[0];
      if (!open) { out += text[i]; continue; }
      let end = i + open.length;
      for (let depth = 1; depth; end++) depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
      const list = split(text.slice(i + open.length, end - 1));
      if (list.every(Boolean)) out += open + list.map(loosen).join(',') + ')';
      i = end - 1;
    }
    return out;
  };
  const ROOT = /^(:root|html|body)((?:\[[^\]]*\]|\.[\w-]+|:(?:not|is|where|has)\([^)]*\)|#[\w-]+)*)/;
  const used = new Map(), attributes = new Set(), frames = new Set();
  let order = 0;
  const seen = new Map();
  function hit(selector, roots) {
    let test = resting(selector).replace(/::?(before|after|placeholder|marker|backdrop|selection|-webkit-[\w-]+|-moz-[\w-]+|part\([^)]*\)|highlight\([^)]*\))/g, '');
    test = loosen(test);
    test = test.replace(/([>+~])\s*(?=[>+~])/g, '$1 * ').replace(/([>+~])\s*$/, '$1 *').replace(/^\s*(?=[>+~])/, '* ').trim() || '*';
    if (ROOT.test(test) && !test.replace(ROOT, '').trim()) return document.documentElement.matches(test) || document.body.matches(test);
    try {
      for (const el of document.querySelectorAll(test)) if (roots.some((r) => r === el || r.contains(el))) return true;
      return false;
    } catch { return false; }
  }
  // Where one part of `font` or `border` follows a whole that holds a variable, the browser gives the rule back with empty
  // values. What such a rule says is read from the style sheet's own text.
  const sources = new Map();
  const plain = (selector) => selector.replace(/\/\*[^]*?\*\//g, '').replace(/["'\s]/g, '').replace(/::(before|after)/g, ':$1');
  function whole(rule, sheet) {
    const text = rule.style.cssText;
    if (!/(?:^|; )[a-z][a-z-]*: ;/.test(text)) return text;
    if (!sources.has(sheet)) {
      let css = sheet.ownerNode.textContent;
      if (sheet.href) { const ask = new XMLHttpRequest(); ask.open('GET', sheet.href, false); ask.send(); css = ask.responseText; }
      const blocks = new Map();
      for (const [, selector, body] of css.matchAll(/([^{}]+)\{((?:[^{}"']|"[^"]*"|'[^']*')*)\}/g)) { const at = plain(selector.split(';').at(-1)); blocks.set(at, [...blocks.get(at) ?? [], body]); }
      sources.set(sheet, blocks);
    }
    const names = [...rule.style].filter((n) => text.includes(n + ': ') && !text.includes(n + ': ;'));
    const [found, more] = (sources.get(sheet).get(plain(rule.selectorText)) ?? []).filter((body) => names.every((n) => body.includes(n + ':') || body.includes(n.split('-')[0]) || /^inset|^place|^overflow/.test(n)));
    if (!found || more && more !== found) throw Error('A rule whose values the browser does not give back: ' + rule.selectorText);
    return found.trim().replace(/;$/, '') + ';';
  }
  function walk(rules, sheet, wrap, roots, base, sized = false) {
    [...rules].forEach((rule, i) => {
      const key = base + '/' + i;
      if (rule instanceof CSSStyleRule) {
        for (const raw of split(rename(rule.selectorText))) {
          const id = key + ' ' + raw;
          if (used.has(id)) continue;
          if (!hit(raw, roots)) continue;
          // A rule for a window of this size holds for this surface alone.
          const scope = sized ? '.thing-' + window.__parts.name : '.ui';
          const scoped = (ROOT.test(raw) ? raw.replace(ROOT, scope) : scope + ' ' + raw).replace(/(?<![\w.#=\[-])(textarea|input)(?![\w-])/g, 'a52-$1');
          const body = whole(rule, sheet);
          if (!body && !rule.cssRules?.length) continue;
          used.set(id, { key: seen.get(sheet) + '|' + key.slice(1), scoped, body, wrap, raw });
          for (const [, name] of raw.matchAll(/\[([\w-]+)/g)) attributes.add(name);
          for (const [, name] of body.matchAll(/attr\(([\w-]+)/g)) attributes.add(name);
          for (const m of body.matchAll(/animation(?:-name)?:\s*([^;]+)/g)) for (const w of m[1].split(/[\s,]+/)) frames.add(w);
        }
        if (rule.cssRules?.length) throw Error('Nested rule: ' + rule.selectorText);
      } else if (rule instanceof CSSMediaRule) {
        const text = rule.conditionText;
        if (/prefers-/.test(text)) walk(rule.cssRules, sheet, [...wrap, '@media ' + text], roots, key);
        else if (matchMedia(text).matches) walk(rule.cssRules, sheet, wrap, roots, key, true);
      } else if (rule instanceof CSSContainerRule) walk(rule.cssRules, sheet, [...wrap, '@container ' + (rule.containerName ? rule.containerName + ' ' : '') + rule.containerQuery], roots, key);
      else if (rule instanceof CSSSupportsRule) { if (CSS.supports(rule.conditionText)) walk(rule.cssRules, sheet, wrap, roots, key); }
    });
  }
  function styles(roots) {
    [...document.styleSheets].forEach((sheet, n) => {
      if (!seen.has(sheet)) seen.set(sheet, n + '|' + (sheet.href ?? '').split('/').pop());
      try { walk(sheet.cssRules, sheet, [], roots, ''); } catch (e) { if (!/access|Security/.test(String(e))) throw e; }
    });
  }
  function keyframes() {
    const out = {};
    const look = (rules) => { for (const r of rules) { if (r instanceof CSSKeyframesRule && frames.has(r.name)) out[r.name] = r.cssText; else if (r.cssRules) look(r.cssRules); } };
    for (const sheet of document.styleSheets) try { look(sheet.cssRules); } catch {}
    return out;
  }
  const properties = () => {
    const out = [];
    for (const sheet of document.styleSheets) try { for (const r of sheet.cssRules) if (r instanceof CSSPropertyRule) out.push(r.cssText); } catch {}
    return out;
  };
  const KEEP = new Set(['class', 'style', 'src', 'viewBox', 'd', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'x2', 'y1', 'y2', 'width', 'height', 'points', 'transform', 'fill', 'stroke',
    'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'fill-rule', 'clip-rule', 'opacity', 'fill-opacity', 'stroke-opacity', 'offset', 'stop-color', 'stop-opacity',
    'gradientUnits', 'gradientTransform', 'clip-path', 'mask', 'preserveAspectRatio', 'shape-rendering', 'text-anchor', 'dominant-baseline', 'font-size', 'font-weight', 'font-family', 'pathLength', 'vector-effect', 'dir',
    'disabled', 'data-cast', 'data-hint', 'data-board-key', 'data-machine', 'data-list-entry', 'data-mini-key', 'data-piece-overlay', 'data-selected']);
  const VOID = new Set(['IMG', 'INPUT', 'BR', 'HR']);
  const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  // Names the parts that stay themselves from one state of the window to another, so that the page can let them travel
  // (after render-window.cjs of the version with one window).
  function key(el) {
    const c = el.classList, near = (s, name) => el.closest(s)?.getAttribute(name);
    if (el.matches('header.bar')) return 'head';
    if (c.contains('tabs')) return el.closest('.pane') === document.querySelector('.pane') || !el.closest('.pane') ? 'tabs' : null;
    if (c.contains('board-key')) return 'boardkey';
    if (c.contains('tabw')) return 'tab:' + (el.querySelector('.tab')?.dataset.id ?? '').replace(/^new:.*/, 'new');
    const page = el.closest('[data-board-key]')?.dataset.boardKey ?? el.closest('[data-mini-key]')?.dataset.miniKey ?? el.closest('[data-list-entry]')?.dataset.listEntry;
    if (page && !el.closest('.pb-find')) {
      if (el.matches('[data-board-key],[data-mini-key],[data-list-entry]')) return 'tile:' + page;
      if (el.matches('.kit-thumb,.pb-mini-face,.pb-list-still')) return 'thumb:' + page;
    }
    if (c.contains('surface')) return 'body:' + [...document.querySelectorAll('.pane .surface')].indexOf(el);
    if (c.contains('page-tab-view')) return 'page';
    if (c.contains('board-plane')) return 'plane';
    if (c.contains('pb-find')) return 'finder';
    if (c.contains('pm-card')) return 'card:' + (c.contains('pm-board') ? 'board' : el.dataset.machine);
    if (c.contains('launch')) return 'launch:' + el.textContent;
    return null;
  }
  // What a field or an open list shows of itself without a pointer: that it is empty, and the row the keyboard stands on.
  const held = (el) => el.matches('textarea:placeholder-shown,input:placeholder-shown') ? ' is-empty' : el.matches('[role^=menuitem]:focus') ? ' is-focus' : '';
  let gradient = 0;
  function serialize(root, { casts = {}, drop = [], origin, within = false, keyed = false }) {
    const ids = new Map();
    for (const el of root.querySelectorAll('[id]')) if (el.closest('svg') && root.innerHTML.includes('#' + el.id)) ids.set(el.id, window.__parts.name + (gradient++).toString(36));
    const base = origin ?? root.getBoundingClientRect();
    // A dialog stands over everything the window holds: it goes last.
    const last = [];
    function write(el, top) {
      if (el.nodeType === 3) return escape(el.data);
      if (el.nodeType !== 1 || ['SCRIPT', 'STYLE', 'LINK', 'META'].includes(el.tagName)) return '';
      if (drop.some((d) => el.matches(d))) return '';
      const css = getComputedStyle(el);
      if (css.display === 'none' && !el.closest('svg')) return '';
      if (el.matches('.terminal.xterm')) {
        const id = el.closest('[data-pane]')?.querySelector('.tabw.on .tab')?.dataset.id;
        return `<div class="xterm-rows" data-cast="${casts[id] ?? ''}"></div>`;
      }
      let tag = el.tagName.toLowerCase(), attrs = '', inner;
      const attribute = (n, v) => { attrs += v === '' ? ' ' + n : ` ${n}="${v.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`; };
      if (tag === 'iframe') {
        const name = el.dataset.shot;
        if (name === '-') return '';
        if (!name) throw Error('An iframe without a picture: ' + el.outerHTML.slice(0, 200));
        const w = el.offsetWidth, h = el.offsetHeight;
        return `<img src="${name}" alt="" width="${w}" height="${h}"${el.className ? ` class="${el.className}"` : ''}${el.getAttribute('style') ? ` style="${el.getAttribute('style').replaceAll('"', '&quot;')}"` : ''}>`;
      }
      if (tag === 'dialog') tag = 'div';
      const veil = el.matches('dialog[open]') ? '<div class="veil"></div>' : '';
      const style = el.getAttribute('style') ?? '';
      for (const { name, value: given } of el.attributes) {
        const value = /^(src|href)$/.test(name) && /marks\//.test(given) ? 'assets/marks/' + given.split('/').pop() : name === 'class' ? given + held(el) : given;
        if (tag === 'image' && name === 'href') { attribute('href', value); continue; }
        if (name === 'style' || name === 'popover' || name === 'open') continue;
        // A key keeps the name a reader hears.
        if (KEEP.has(name) || attributes.has(name) || name === 'aria-label' && tag === 'button' || el.namespaceURI.endsWith('svg') && !/^(aria-|data-|role$|id$|focusable|xmlns)/.test(name)) attribute(name, value.replace(/url\(["']?#([^)"']+)["']?\)/g, (m, id) => ids.has(id) ? `url(#${ids.get(id)})` : m));
        else if ((name === 'href' || name === 'xlink:href') && value[0] === '#' && ids.has(value.slice(1))) attribute('href', '#' + ids.get(value.slice(1)));
      }
      if (keyed) { const k = key(el); if (k) attribute('data-k', k); }
      if (el.id && ids.has(el.id)) attribute('id', ids.get(el.id));
      let own = style.replace(/url\(["']?#([^)"']+)["']?\)/g, (m, id) => ids.has(id) ? `url(#${ids.get(id)})` : m);
      if (css.position === 'fixed' && !top) {
        // What stood above the window by itself is placed in the nearest box that can hold it.
        let host = el.parentElement;
        while (!within && host !== root && (veil || getComputedStyle(host).position === 'static')) host = host.parentElement;
        const r = el.getBoundingClientRect(), h = within ? base : host.getBoundingClientRect(), x = within ? 0 : host.clientLeft, y = within ? 0 : host.clientTop;
        const above = el.matches('dialog,[popover]') ? ';z-index:2000' : '';
        own += `;position:absolute;inset:auto;margin:0;left:${r.left - h.left - x}px;top:${r.top - h.top - y}px;width:${r.width}px;height:${r.height}px;max-width:none;max-height:none${above}`;
      }
      if (tag === 'canvas') {
        if (el.closest('.tide')) { if (el.previousElementSibling) return ''; inner = ''; }
        else {
          const r = [el.offsetWidth, el.offsetHeight];
          return `<img alt="" src="${el.toDataURL()}"${el.className ? ` class="${el.className}"` : ''} style="${own};width:${r[0]}px;height:${r[1]}px">`;
        }
      }
      // A field shows its text as an element of its own name, so that the app's rules for fields reach it with their own weight.
      if (tag === 'textarea' || tag === 'input') {
        if (tag === 'textarea') attribute('data-value', '');
        // A slider has a value and shows no text.
        inner = el.type === 'range' ? '' : escape(el.value || ''); tag = 'a52-' + tag;
        if (!el.value && el.placeholder) attribute('data-hint', el.placeholder);
      }
      if (own) attribute('style', own.replace(/visibility:\s*visible/g, 'visibility:inherit').replace(/\s*;\s*/g, ';').replace(/:\s+/g, ':').replace(/;$/, ''));
      inner ??= [...el.childNodes].map((n) => write(n)).join('');
      const whole = (VOID.has(el.tagName) && !tag.startsWith('a52-') ? `<${tag}${attrs}>` : `<${tag}${attrs}>${inner}</${tag}>`);
      if (veil) { last.push(veil + whole); return ''; }
      return whole;
    }
    const html = write(root, !within);
    return last.length ? html.replace(/(<\/[a-z]+>)$/, last.join('').replaceAll('$', '$$$$') + '$1') : html;
  }
  window.__parts = {
    name: '',
    styles(selectors) { styles(selectors.map((s) => document.querySelector(s)).filter(Boolean)); },
    html(selector, options) {
      const root = document.querySelector(selector);
      if (!root) throw Error('Nothing matches ' + selector);
      // What the app draws over the window, outside its tree, belongs to the picture too.
      const over = (options.over ?? []).flatMap((s) => [...document.querySelectorAll(s)]).filter((el) => !root.contains(el));
      let html = serialize(root, options);
      if (over.length) html = html.replace(/(<\/[a-z]+>)$/, over.map((el) => serialize(el, { ...options, origin: root.getBoundingClientRect(), within: true })).join('') + '$1');
      return { html, width: root.offsetWidth, height: root.offsetHeight };
    },
    rules: () => ({ rules: [...used.values()], keyframes: keyframes(), properties: properties(), root: document.documentElement.getAttribute('style') ?? '' }),
  };
}

const script = `(${library})(${JSON.stringify({ states: STATES.map(([a, b]) => [a.source, b]) })})`;

/** Runs in a blank page: what changes between two states of one surface, as steps on the element that stays. */
function changes([before, after]) {
  const parse = (h) => { const t = document.createElement('template'); t.innerHTML = h; return t.content.firstChild; };
  const ops = [];
  const kind = (n) => n.nodeType === 3 ? '#' : n.nodeName;
  function visit(a, b, path) {
    if (a.nodeType === 3) { if (a.data !== b.data) ops.push([path, 't', b.data]); return; }
    for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) ops.push([path, name, value]);
    for (const { name } of a.attributes) if (!b.hasAttribute(name)) ops.push([path, name, null]);
    if (a.hasAttribute('data-cast') && b.hasAttribute('data-cast')) return;
    const x = [...a.childNodes], y = [...b.childNodes];
    if (x.length === y.length && x.every((n, i) => kind(n) === kind(y[i]))) x.forEach((n, i) => visit(n, y[i], [...path, i]));
    else ops.push([path, '', b.innerHTML]);
  }
  visit(parse(before), parse(after), []);
  return ops;
}

module.exports = { script, changes };
