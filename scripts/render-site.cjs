// Refresh the two direct UI copies and record the reviewed static scenes.
// The surfaces of the page's board are captures of the running window: scripts/render-canvas.cjs, render-casts.cjs
// and render-stills.cjs write them, not this script.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'site/app');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const INPUTS = [
  'ui/src', 'ui/public', 'ui/workspace.html', 'ui/vite.config.ts', 'ui/package-lock.json',
  'core/proto/samples', 'core/proto/protocol.ts', 'package-lock.json',
  'scripts/render-site.cjs',
];
function inputs(base = root) {
  // The files git keeps, so a stray local file counts for nothing, read as they are in the working tree.
  const files = execFileSync('git', ['-C', base, 'ls-files', '-z', '--', ...INPUTS], { encoding: 'utf8' }).split('\0').filter((f) => f && !/\.test\.ts$/.test(f));
  const hash = require('node:crypto').createHash('sha256');
  for (const rel of files.sort()) hash.update(rel + '\0').update(fs.readFileSync(path.join(base, rel))).update('\0');
  return hash.digest('hex');
}
// Check the published bytes too: tokens and the current captures.
function outputs() {
  const hash = require('node:crypto').createHash('sha256');
  function add(relative) {
    const file = path.join(root, relative);
    if (fs.statSync(file).isDirectory()) {
      for (const child of fs.readdirSync(file).filter(n => n !== '.DS_Store').sort()) add(relative + '/' + child);
    } else hash.update(relative + '\0').update(fs.readFileSync(file)).update('\0');
  }
  for (const rel of ['site/app/tokens.css', 'site/app/raster-band.svg', 'site/canvas', 'site/assets/board', 'site/assets/stops']) add(rel);
  return hash.digest('hex');
}
function fresh() {
  return read('site/app/SOURCE').includes('\ninputs ' + inputs() + '\noutputs ' + outputs() + '\n');
}
function main(args) {
  if (args.some(arg => !['tokens','guide'].includes(arg))) throw new Error('Expected tokens or guide');
  fs.mkdirSync(out, { recursive: true });
  if (!args.length || args.includes('tokens')) {
    fs.copyFileSync(path.join(root, 'ui/src/tokens.css'), path.join(out, 'tokens.css'));
  }
  if (!args.length || args.includes('guide')) {
    fs.copyFileSync(path.join(root, 'ui/src/kit/raster-band.svg'), path.join(out, 'raster-band.svg'));
  }
  if (!args.length) {
    fs.writeFileSync(path.join(out, 'SOURCE'), `UI inputs and reviewed site assets (scripts/render-site.cjs).
inputs ${inputs()}
outputs ${outputs()}
`);
    console.log('Stamped the UI copies and static scene assets.');
  }
}
if (require.main === module) main(process.argv.slice(2));
module.exports = { fresh };
