// Build a disposable page against the actual UI components. It is never bundled
// into either window. Rule 11's signs keep exactly the same resting DOM.
const { temporaryFolder } = require('./test-folder.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { serve } = require('./motion-pages.cjs');
const ui = path.resolve(__dirname, '../ui');
async function specimen() {
  const { build } = await import(
    require('node:url').pathToFileURL(require.resolve('../ui/node_modules/vite/dist/node/index.js'))
  );
  const dir = temporaryFolder(path.join(os.tmpdir(), 'align52-craft-'));
  try {
    await build({
      root: ui,
      configFile: false,
      logLevel: 'error',
      publicDir: false,
      resolve: { alias: { preact: path.join(ui, 'node_modules/preact') } },
      oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
      build: {
        outDir: dir,
        emptyOutDir: false,
        rollupOptions: {
          input: path.resolve(__dirname, 'fixtures/craft-motion.tsx'),
          output: { entryFileNames: 'sample.js', assetFileNames: '[name][extname]' },
        },
      },
    });
    const css = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => '<link rel="stylesheet" href="/' + f + '">')
      .join('');
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><meta charset="utf-8">' +
        css +
        '<style>body{background:var(--bg);color:var(--fg);display:grid;place-items:center;min-height:100vh;font:var(--f-text)}main{min-width:14rem;padding:var(--sp3)}main>span{display:inline-flex;align-items:center;gap:var(--sp3)}</style><main></main><script type="module" src="/sample.js"></script>',
    );
    const server = await serve(dir);
    return {
      url: server.url + '/index.html',
      async close() {
        await server.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
const signs = ['working', 'loading', 'loading-spin', 'refused'];
module.exports = { specimen, signs };
