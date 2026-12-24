require('./fixture-environment.cjs').clearSession();
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function buildFixtureCore() {
  const manifest = path.resolve(__dirname, '../core/Cargo.toml');
  const build = execFileSync('cargo', [
    'build', '--locked', '--features', 'fixtures', '--bin', 'align52',
    '--manifest-path', manifest, '--message-format=json-render-diagnostics',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const events = build.trim().split('\n').map(line => JSON.parse(line));
  const binary = events.find(event => event.target?.name === 'align52' && event.executable);
  if (!binary) throw Error('Cargo did not produce the align52 fixture binary');
  return binary.executable;
}

module.exports = { buildFixtureCore };
if (require.main === module) console.log(buildFixtureCore());
