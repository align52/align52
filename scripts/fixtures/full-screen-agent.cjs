// A stand-in for an agent that draws the whole screen and scrolls itself, for what measures and checks the wheel (a real
// agent is never run by a check): it turns on what the recorded ones turn on, shows a long list above a fixed foot, and
// for the wheel reports it reads moves the list and writes its picture anew, whole and with one write, in a synchronized
// frame (mode 2026). The foot tells how many reports it read and how many pictures it wrote. `q` ends it.
const out = process.stdout, FOOT = 4;
let at = 400, reports = 0, pictures = 0;
const tint = (r, g, b, s) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
const lines = [
  (i) => `${tint(215, 119, 87, '⏺')} \x1b[1mUpdate\x1b[22m(ui/src/workspace/terminal.ts)`,
  (i) => `      ${tint(136, 136, 136, i)}  ${tint(249, 38, 114, 'const')} rows = buffer.${tint(166, 226, 46, 'lines')}.get(${tint(190, 132, 255, i)});`,
  (i) => `      \x1b[48;2;34;92;43m${i} + ${tint(248, 248, 242, `  if (view) follow(view, ${i});`)}\x1b[49m`,
  (i) => `  The answer an agent gives is mostly plain words, and a line of them has few colours or none (${i}).`,
];
function paint() {
  const { columns, rows } = out;
  pictures++;
  let s = '\x1b[?2026h\x1b[?25l';
  for (let y = 0; y < rows - FOOT; y++) s += `\x1b[${y + 1};1H${lines[(at + y) % lines.length](at + y)}\x1b[K`;
  const rule = tint(136, 136, 136, '─'.repeat(columns));
  s += `\x1b[${rows - 3};1H${rule}\x1b[${rows - 2};1H❯ \x1b[K\x1b[${rows - 1};1H${rule}`;
  s += `\x1b[${rows};1H  reports ${reports} pictures ${pictures} at ${at}\x1b[K\x1b[${rows - 2};3H\x1b[?25h\x1b[?2026l`;
  out.write(s);
}
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  const all = data.toString();
  let moved = 0;
  for (const m of all.matchAll(/\x1b\[<(64|65);\d+;\d+M/g)) moved += m[1] === '64' ? -1 : 1, reports++;
  if (moved) at = Math.max(0, at + moved), paint();
  if (all.includes('q')) out.write('\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l\x1b[?2004l', () => process.exit(0));
});
out.on('resize', paint);
out.write('\x1b[?2004h\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h');
paint();
