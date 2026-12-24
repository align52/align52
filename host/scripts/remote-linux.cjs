// Both packagers and Cargo validate the bytes that Tauri will carry.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { execFileSync } = require('node:child_process');

const source = path.resolve(__dirname, '../../build/remote-linux');
const stage = path.resolve(__dirname, '../binaries/remote-linux');
const arches = ['x86_64', 'aarch64'];
const build = execFileSync(process.execPath, [path.join(__dirname, 'core-build.cjs')], {encoding: 'utf8'});
function requireMatch(condition, field) {
  if (!condition) throw new Error('Linux core resources failed verification (' + field + '). Run scripts/build-linux-core.sh for this checkout.');
}
function check(bytes, entry) {
  requireMatch(entry.size === bytes.length && entry.sha256 === createHash('sha256').update(bytes).digest('hex'), entry.file);
}
function verify(folder) {
  const manifest = fs.readFileSync(path.join(folder, 'manifest.json'));
  const {v, build: stamp, targets} = JSON.parse(manifest);
  requireMatch(v === 1 && stamp === build && Object.keys(targets).length === arches.length, 'manifest build or targets');
  const files = [];
  for (const arch of arches) {
    const triple = arch + '-unknown-linux-musl';
    const name = 'align52-' + triple;
    const target = targets[triple];
    requireMatch(target?.binary?.file === name && target?.gzip?.file === name + '.gz', triple);
    const file = path.join(folder, name + '.gz');
    requireMatch(fs.statSync(file).size <= 64 * 1024 * 1024, triple + ' gzip size');
    const compressed = fs.readFileSync(file);
    check(compressed, target.gzip);
    const image = gunzipSync(compressed, {maxOutputLength: 128 * 1024 * 1024});
    check(image, target.binary);
    requireMatch(image.subarray(0, 6).equals(Buffer.from([127,69,76,70,2,1])) &&
      image.readUInt16LE(18) === (arch === 'aarch64' ? 183 : 62), triple + ' ELF');
    files.push([name + '.gz', compressed]);
  }
  files.push(['manifest.json', manifest]);
  return files;
}
try {
  if (process.argv[2] === '--stage') {
    const files = verify(source);
    fs.mkdirSync(stage, {recursive: true});
    for (const [name, bytes] of files) fs.writeFileSync(path.join(stage, name), bytes);
  }
  const staged = verify(stage);
  requireMatch(fs.readdirSync(stage).length === staged.length, 'unexpected staged files');
  if (process.argv[2] === '--bundle') {
    const folder = process.argv[3];
    for (const [name, bytes] of staged) {
      requireMatch(fs.readFileSync(path.join(folder, name)).equals(bytes), name);
    }
    requireMatch(fs.readdirSync(folder).length === staged.length, 'unexpected packaged files');
  }
  if (process.argv[2] === '--check') {
    requireMatch(fs.readFileSync(path.resolve(stage, '../build.txt'), 'utf8').trim() === build, 'native sidecar');
  }
} catch (error) {
  console.error('Cannot package the remote Linux cores. ' + error.message);
  process.exitCode = 1;
}
