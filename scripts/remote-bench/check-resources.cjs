// Exercise the packager's real entry point against isolated copies of its inputs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'a52rt-resources-'));
try {
  const host = path.join(temp, 'host');
  const source = path.join(temp, 'build/remote-linux');
  const scripts = path.join(host, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.symlinkSync(path.join(root, 'core'), path.join(temp, 'core'), 'dir');
  fs.copyFileSync(path.join(root, 'host/tauri.conf.json'), path.join(host, 'tauri.conf.json'));
  for (const name of ['core-build.cjs', 'remote-linux.cjs', 'build.sh'])
    fs.copyFileSync(path.join(root, 'host/scripts', name), path.join(scripts, name));
  const supplied = process.argv[2] || path.join(root, 'build/remote-linux');
  fs.mkdirSync(source, { recursive: true });
  for (const name of fs.readdirSync(supplied).filter(name => name === 'manifest.json' || name.endsWith('.gz')))
    fs.copyFileSync(path.join(supplied, name), path.join(source, name));

  function run(program, args, success) {
    const result = spawnSync(program, args, { encoding: 'utf8', timeout: 30000 });
    if (result.error) throw result.error;
    if (success) assert.equal(result.status, 0, result.stderr);
    else {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Cannot package the remote Linux cores/);
    }
  }
  const verify = path.join(scripts, 'remote-linux.cjs');
  run(process.execPath, [verify, '--stage'], true);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json')));
  const nativeStamp = path.join(host, 'binaries/build.txt');
  fs.writeFileSync(nativeStamp, manifest.build);
  run(process.execPath, [verify, '--check'], true);
  fs.writeFileSync(nativeStamp, 'another-build');
  run(process.execPath, [verify, '--check'], false);
  for (const { gzip } of Object.values(manifest.targets)) {
    const image = path.join(source, gzip.file);
    fs.unlinkSync(image);
    run('bash', [path.join(scripts, 'build.sh')], false);
    fs.writeFileSync(image, 'corrupt');
    run('bash', [path.join(scripts, 'build.sh')], false);
    fs.copyFileSync(path.join(supplied, gzip.file), image);
  }
  console.log('Both missing images, both corrupt images, and a mismatched native sidecar were refused.');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
