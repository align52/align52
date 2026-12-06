const fs = require('node:fs');
const path = require('node:path');
const { temporaryFolder } = require('../test-folder.cjs');
const { buildFixtureCore } = require('../fixture-core.cjs');
const { pageService } = require('../page-service.cjs');

async function reviewProject(output) {
  const temp = temporaryFolder('/private/tmp/align52-proof-');
  const root = path.join(temp, 'Pool'),
    home = path.join(temp, 'home'),
    bin = path.join(home, '.local/bin');
  fs.mkdirSync(root);
  fs.mkdirSync(bin, { recursive: true });
  const exe = buildFixtureCore();
  fs.symlinkSync(process.execPath, path.join(home, 'node'));
  fs.symlinkSync(exe, path.join(bin, 'align52'));
  // Agent discovery also searches machine-wide program directories. Shadow
  // every supported maker in the disposable home's first program directory.
  for (const agent of ['claude', 'codex', 'opencode', 'agy'])
    fs.writeFileSync(path.join(bin, agent), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  fs.writeFileSync(
    path.join(bin, 'pi'),
    `#!/bin/sh
case "$1" in
--version) echo 1.5.2; exit;;
--offline) printf 'provider model\\nfixture local\\n'; exit;;
esac
exec "$HOME/node" "$HOME/prompt.cjs"
`,
    { mode: 0o700 },
  );
  fs.copyFileSync(path.join(__dirname, 'review-prompt.cjs'), path.join(home, 'prompt.cjs'));
  const env = {
    PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    LANG: 'en_US.UTF-8',
    HOME: home,
    USERPROFILE: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    ALIGN52_DEBUG: '1',
    ALIGN52_PASSIVE: '1',
    ALIGN52_PAGE_FIXTURE: '1',
    ALIGN52_PICK: root,
    ALIGN52_OPEN: '/usr/bin/false',
    ALIGN52_CORE_EXE: exe,
    ALIGN52_CORE_BUILD: '4.0+board-proof',
    ALIGN52_DATA: path.join(temp, 'data'),
  };
  const core = await pageService(temp, bin, env, exe);
  return { temp, root, home, env, core, output };
}
module.exports = { reviewProject };
