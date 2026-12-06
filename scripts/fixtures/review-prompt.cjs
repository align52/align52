// Runs as the terminal's Pi executable in a fixture home. The first prompt
// publishes a page. Each prompt logs complete lines read by its own PTY.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const home = (name) => path.join(process.env.HOME, name);
setTimeout(() => process.exit(0), 100000);
if (!fs.existsSync(home('publisher'))) {
  fs.writeFileSync(home('publisher'), String(process.pid));
  fs.writeFileSync(home('prompt-folder'), process.cwd());
  fs.writeFileSync(home('shown'), execFileSync('align52', ['show', 'pace.html', '--as', 'lap-pace']));
  const poll = setInterval(() => {
    if (!fs.existsSync(home('build-page'))) return;
    clearInterval(poll);
    fs.writeFileSync(home('built'), execFileSync('align52', ['built', 'lap-pace']));
  }, 50);
}
process.stdout.write('Pool session> ');
const reader = spawn(
  '/bin/sh',
  [
    '-c',
    `while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$1"
  [ "$line" != lap-pace ] || exit 0
done
exit 1`,
    'fixture-prompt',
    home('lines-' + process.pid),
  ],
  { stdio: 'inherit' },
);
process.on('exit', () => reader.kill());
reader.on('exit', (status) => {
  if (status !== 0) return process.exit(0);
  process.stdin.setRawMode(true);
  process.stdout.write('\x1b[?2004hPool session> ');
  process.stdin.on('data', (bytes) => fs.appendFileSync(home('raw-' + process.pid), bytes));
  process.stdin.resume();
  execFileSync('align52', ['hook', 'pi'], {
    input: JSON.stringify({ event: 'before_agent_start', session: 'pool', at: '1', prompt: 'Swimming' }),
  });
});
