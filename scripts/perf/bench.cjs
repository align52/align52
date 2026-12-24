// From a clean checkout, on macOS with a populated local build cache.
// The only commands given a board source path are cp and the local fixture.
for (const key of ['DATA', 'TOKEN', 'SOCKET', 'SHIMS', 'PAGES_EXE']) delete process.env['ALIGN52_' + key];
for (const key of ['PILOT', 'FIRST', 'KEEP_GOING', 'DIAG']) delete process.env[key];
const path = require('node:path'),
  fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
process.chdir(root);
const out = root + '/output/perf';
const node = process.execPath;
function run(seconds, exe, args, env = {}) {
  execFileSync(exe, args, { stdio: 'inherit', timeout: seconds * 1000, killSignal: 'SIGKILL', env: { ...process.env, ...env } });
}
function task(script, seconds, env = {}) {
  run(seconds, node, ['scripts/perf/' + script + '.cjs'], env);
}
function controls() {
  task('run', 500, { DIAG: 'raw', ENGINES: 'c1,w1,c4', RUNS: '7' });
  task('run', 330, { DIAG: 'packet', ENGINES: 'c1,w1', RUNS: '7' });
  task('run', 310, { DIAG: 'settle', ENGINES: 'c1,w1,c4', RUNS: '7' });
}
if (!process.argv.includes('--controls-only')) {
  fs.mkdirSync(out, { recursive: true });
  if (fs.existsSync('.target') || fs.readdirSync(out).some((f) => f.startsWith('board')))
    throw Error('Use a clean worktree or resume the existing measurements with run.cjs');
  if (fs.existsSync(out + '/results')) fs.renameSync(out + '/results', out + '/previous-' + Date.now());
  fs.mkdirSync(out + '/results');
  fs.mkdirSync(out + '/board');
  run(120, 'cp', ['-R', process.env.ALIGN52_BOARD || '.align52', out + '/board/']);
  task('scale', 180);
  run(
    1200,
    'cargo',
    [
      'build',
      '--locked',
      '--offline',
      '--release',
      '--features',
      'fixtures',
      '--bin',
      'align52',
      '--manifest-path',
      'core/Cargo.toml',
      '-j',
      '4',
    ],
    { TMPDIR: '/private/tmp', CARGO_TARGET_DIR: '.target' },
  );
  run(
    60,
    'rustc',
    [
      '--edition',
      '2024',
      '-O',
      '--crate-type',
      'cdylib',
      '--cfg',
      'feature="fixtures"',
      'scripts/perf/counters.rs',
      '-o',
      '.target/counters.dylib',
    ],
    { TMPDIR: '/private/tmp' },
  );
  for (const prefix of [[], ['--prefix', 'ui']]) run(180, 'npm', [...prefix, 'ci', '--offline', '--no-audit', '--no-fund']);
  const build = ['--prefix', 'ui', 'run', 'build'];
  run(180, 'npm', build);
  run(180, 'npm', [...build, '--', '--sourcemap', 'hidden', '--outDir', '../output/perf/board-map']);
  task('run', 1750, { TEN: '1', RUNS: '7', ENGINES: 'c1,w1,c4' });
}
controls();
task('check', 30, { RUNS: '7', TEN: '1', CONTROLS: '1', SETTLE: '1' });
task('tables', 30);
