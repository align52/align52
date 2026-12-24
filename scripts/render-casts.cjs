// Turn the reviewed recordings of real sessions into screens for the page: site/canvas/sessions.json.
// From the repo root, after npm ci in ui: node scripts/render-casts.cjs
// No terminal code or escape sequence ships. Every shot keeps the recording's own clock and its whole screen.
const fs = require('node:fs');
const path = require('node:path');
const { Terminal } = require('../ui/node_modules/@xterm/xterm');
const ansi = 'black red green yellow blue magenta cyan white'.split(' ');
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function colour(c, side) {
  const n = c['get' + side + 'Color']();
  if (c['is' + side + 'Default']()) return '';
  if (c['is' + side + 'RGB']()) return '#' + n.toString(16).padStart(6, '0');
  if (n < 16) return 'var(--ansi-' + (n >= 8 || side === 'Fg' && c.isBold() ? 'bright-' : '') + ansi[n % 8] + ')';
  if (n >= 232) return 'rgb(' + Array(3).fill(8 + 10 * (n - 232)).join(',') + ')';
  return 'rgb(' + [36, 6, 1].map((d) => [0, 95, 135, 175, 215, 255][Math.floor((n - 16) / d) % 6]).join(',') + ')';
}
// A symbol from a fallback font does not keep to the cell. Each one gets a cell of its own, as in the terminal.
function glyph(chars) {
  const code = chars.codePointAt(0);
  return code > 0x2000 && !(code >= 0x2500 && code <= 0x259f) ? '<i>' + esc(chars) + '</i>' : esc(chars);
}
// The folder a recording was made in is replaced by a name of its own, at the same width.
const FOLDERS = [['/…/scratchpad/phone/pool-timer', '~/tapped'], ['~/align52', '~/tapped'], ['~/experiments/tapped-bench', '~/tapped'], ['pool-timer %', 'tapped %']];
const PHONE_FOLDERS = [['/tmp/agent/scratchpad/session-00000000000000', '~/tapped'], ['/tmp/agent/scratchpad/se', '~/tapped'],
  ['s/000000000000/scratchpad/phone/pool-timer · Read', 'Read']];
function scrub(line, cols, folders) {
  let text = Array.from({ length: cols }, (_, i) => { const c = line.getCell(i); return c.getWidth() ? c.getChars() || ' ' : ''; });
  const joined = text.map((c) => c || '\u0000').join('');
  const cells = new Map();
  for (const [from, to] of folders) for (let at = joined.indexOf(from); at >= 0; at = joined.indexOf(from, at + 1)) {
    if (cells.has(at)) continue;
    // What follows on the same line moves up; the line keeps its length.
    const tail = [...joined.slice(at + from.length)], end = to.length - from.length;
    [...to, ...tail, ...Array(-end).fill(' ')].forEach((c, i) => cells.set(at + i, c === '\u0000' ? '' : c));
  }
  return cells;
}
function row(line, cols, folders) {
  let html = '', run = '', style = '';
  const flush = () => { html += style ? '<span style="' + style + '">' + run + '</span>' : run; run = ''; };
  const cells = scrub(line, cols, folders);
  // Only the active columns are shown. xterm can keep more of a line after it became narrower.
  for (let i = 0; i < cols; i++) {
    const c = line.getCell(i);
    if (!c.getWidth()) continue;
    let fg = colour(c, 'Fg'), bg = colour(c, 'Bg');
    if (c.isInverse()) [fg, bg] = [bg || 'var(--deck-bg)', fg || 'var(--terminal-text)'];
    const css = (fg ? 'color:' + fg + ';' : '') + (bg ? 'background:' + bg + ';' : '') + (c.isBold() ? 'font-weight:bold;' : '')
      + (c.isItalic() ? 'font-style:italic;' : '') + (c.isDim() ? 'opacity:.65;' : '') + (c.isUnderline() ? 'text-decoration:underline;' : '');
    if (style !== css) { flush(); style = css; }
    run += c.isInvisible() ? ' ' : glyph(cells.get(i) ?? (c.getChars() || ' '));
  }
  flush();
  return html.trimEnd();
}
// One recording, fed to a terminal byte by byte. `shots`: for each size it had, the stretch shown, in its own seconds,
// or single moments cut together where the wait between them is long.
// `fit`: a shell's lines printed into a terminal of another size. The shell pads one line to the terminal's width.
async function session(name, shots, fit) {
  const [header, ...events] = fs.readFileSync(path.join(__dirname, 'fixtures/site', name + '.cast'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  if (header.version !== 2) throw Error('Unknown recording ' + name);
  const term = new Terminal({ cols: fit?.[0] ?? header.width, rows: fit?.[1] ?? header.height, allowProposedApi: true, scrollback: 2000 });
  const out = {};
  const screen = () => { const b = term.buffer.active; return Array.from({ length: term.rows }, (_, i) => row(b.getLine(b.viewportY + i), term.cols, name.startsWith('phone-codex') ? PHONE_FOLDERS : FOLDERS)); };
  try {
    let next = 0;
    for (let end = 0; end <= events.length; end++) {
      if (end < events.length && events[end][1] !== 'r') continue;
      const size = term.cols + 'x' + term.rows;
      for (const [slot, shot] of Object.entries(shots)) if (shot.size === size) {
        out[slot] = [];
        const times = shot.at ?? moments(events.slice(next, end), ...shot.from);
        times.forEach((seconds, i) => { shot.wait ??= []; shot.wait.push([seconds, shot.show ? shot.show[i] : Math.round((seconds - times[0]) * 1000)]); });
      }
      const due = Object.entries(shots).filter(([, s]) => s.size === size).flatMap(([slot, s]) => s.wait.map(([at, show]) => ({ slot, at, show }))).sort((a, b) => a.at - b.at);
      for (const { slot, at, show } of [...due, { at: Infinity }]) {
        let bytes = '';
        while (next < end && events[next][0] <= at) { const [, kind, text] = events[next++]; if (kind === 'o') bytes += fit ? text.replaceAll(' '.repeat(header.width - 1), ' '.repeat(fit[0] - 1)) : text; }
        if (bytes) await new Promise((done) => term.write(bytes, done));
        if (!slot) break;
        const lines = screen(), plain = lines.join('\n').replace(/<[^>]+>/g, '');
        if (/\/(Users|home)\/|[\w.+-]+@[\w.-]+\.[a-z]+|claude-\d+/i.test(plain)) throw Error('Review ' + name + ' at ' + at);
        out[slot].push({ at: show, cols: term.cols, rows: term.rows, lines });
      }
      if (end < events.length) { if (!fit) term.resize(...events[end][2].split('x').map(Number)); next = end + 1; }
    }
  } finally { term.dispose(); }
  return out;
}
// The moments a stretch was painted at: writes within one paint count as one, taken after the last of them.
function moments(events, from, to) {
  const times = [from];
  let burst = -Infinity;
  for (const [time, kind] of events) {
    if (kind !== 'o' || time <= from || time > to) continue;
    if (time - burst < 1 / 30 && times.length > 1) { times[times.length - 1] = time; continue; }
    burst = time; times.push(time);
  }
  return times;
}

(async () => {
  const reels = Object.assign({}, ...await Promise.all([
    // The terminals window: one agent over the full width, then above the shell, then beside the second agent.
    session('s1-claude', { plan: { size: '120x28', from: [12.9, 15.76] }, 'plan-below': { size: '120x18', from: [27.4, 32.6] }, 'plan-beside': { size: '60x18', from: [32.72, 38.9] } }),
    session('s1-codex', { explore: { size: '60x18', from: [53.4, 57.6] } }),
    session('s1-shell', { shell: { size: '120x9', from: [3.3, 11] } }),
    // The agent shows its page. The permission prompt in between is cut.
    session('claude-plan', { board: { size: '84x26', at: [36.9, 38.06, 38.7, 39.35, 39.9, 40.5, 42, 43.55, 44.8], show: [0, 500, 1000, 1400, 1800, 2300, 2900, 3500, 4300] } }),
    session('codex-explore', { devbox: { size: '84x26', at: [2, 10.6, 11.2, 12, 13, 14, 15.2, 20, 26, 58, 61, 63.6], show: [0, 350, 700, 1100, 1700, 2300, 2900, 3500, 4100, 4900, 5500, 6100] } }),
    session('phone-claude-plan', { laps: { size: '52x26', at: [16.7, 20.6, 21.2, 22, 26.8], show: [0, 500, 1000, 1500, 2300] } }),
    session('phone-codex-explore', { rule: { size: '52x26', at: [22, 24, 26.6, 30, 33.2], show: [0, 700, 1500, 2300, 3100] } }),
    // A test run in the shell on devbox: the wait inside it is shortened.
    session('bench-tests', { tests: { size: '84x9', at: [1.2, 2.15, 2.185, 2.23, 8.6, 8.66, 8.9, 9.12], show: [0, 400, 600, 800, 1500, 1700, 1900, 2150] } }),
    session('phone-shell-tests', { tests52: { size: '52x26', at: [1, 1.6, 2, 2.4, 2.9, 3.2, 3.6], show: [0, 400, 700, 1000, 1500, 1800, 2200] } }),
    session('s1-shell', { shell52: { size: '52x7', from: [3.3, 11] } }, [52, 7]),
    session('phone-claude-feedback', { report: { size: '52x26', at: [15.3], show: [0] } }),
  ]));
  // The shorter folder leaves one word of the status line alone on its row: it moves up to the row it belongs to.
  for (const frame of reels.rule) {
    const alone = frame.lines.findIndex((line) => line.replace(/<[^>]+>/g, '').trim() === 'Read');
    if (alone > 0) { frame.lines[alone - 1] = frame.lines[alone - 1].replace(/(~\/tapped)((?:<[^>]+>)*) {7}/, '$1 · Read$2'); frame.lines.splice(alone, 1); frame.lines.push(''); }
  }
  const ids = new Map(), rows = [];
  for (const reel of Object.values(reels)) for (const frame of reel) frame.lines = frame.lines.map((line) => {
    if (!ids.has(line)) { ids.set(line, rows.length); rows.push(line); }
    return ids.get(line);
  });
  const file = path.join(__dirname, '../site/canvas/sessions.json');
  fs.writeFileSync(file, JSON.stringify({ reels, rows }));
  console.log(Object.entries(reels).map(([n, r]) => `${n} ${r.length}`).join(', '), Math.round(fs.statSync(file).size / 1024) + ' kB');
})().catch((error) => { console.error(error); process.exitCode = 1; });
