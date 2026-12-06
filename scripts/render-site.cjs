// Copy the app's design tokens and refresh the guide's product pictures, then stamp site/app/SOURCE.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'site/app');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/** What the site's app-derived files are made from: the app's pages, protocol, fixtures and this recipe.
 *  When this hash differs from site/app/SOURCE, something here would make other tokens or guide pictures. */
const INPUTS = [
  'ui/src', 'ui/public', 'ui/workspace.html', 'ui/vite.config.ts', 'ui/package-lock.json',
  'core/proto/samples', 'core/proto/protocol.ts', 'package-lock.json',
  'scripts/render-site.cjs',
  'site/src',
];
function inputs(base = root) {
  // The files git keeps, so a stray local file counts for nothing, read as they are in the working tree.
  const files = execFileSync('git', ['-C', base, 'ls-files', '-z', '--', ...INPUTS], { encoding: 'utf8' }).split('\0').filter((f) => f && !/\.test\.ts$/.test(f));
  const hash = require('node:crypto').createHash('sha256');
  for (const rel of files.sort()) hash.update(rel + '\0').update(fs.readFileSync(path.join(base, rel))).update('\0');
  return hash.digest('hex');
}
// Check the published bytes too: tokens and the guide's workspace pictures.
function outputs() {
  const hash = require('node:crypto').createHash('sha256');
  function add(relative) {
    const file = path.join(root, relative);
    if (fs.statSync(file).isDirectory()) {
      for (const child of fs.readdirSync(file).filter(n => n !== '.DS_Store').sort()) add(relative + '/' + child);
    } else hash.update(relative + '\0').update(fs.readFileSync(file)).update('\0');
  }
  for (const rel of ['site/app/tokens.css', 'site/app/raster-band.svg', 'site/app/motion-geometry.js', 'site/assets/product']) add(rel);
  return hash.digest('hex');
}
function fresh() {
  return read('site/app/SOURCE').includes('\ninputs ' + inputs() + '\noutputs ' + outputs() + '\n');
}
function stamp() {
  const commit = execFileSync('git', ['-C', root, 'log', '-1', '--format=%h', '--', 'ui', 'scripts/motion-pages.cjs'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(out, 'SOURCE'), `Made by scripts/render-site.cjs from ui/ at ${commit}.\ninputs ${inputs()}\noutputs ${outputs()}\n`);
  console.log('Stamped the tokens and guide pictures.');
}

function tokens() {
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(path.join(root, 'ui/src/tokens.css'), path.join(out, 'tokens.css'));
}

async function main(args) {
  if (args.some(arg => !['tokens', 'guide'].includes(arg))) throw new Error('Expected tokens or guide');
  const all = !args.length;
  if (all || args.includes('tokens')) tokens();
  if (all || args.includes('guide')) {
    await require('../site/src/photograph.cjs')();
  }
  if (all) stamp();
}
if (require.main === module) main(process.argv.slice(2)).catch((e) => (console.error(e), process.exit(1)));
module.exports = { fresh };
