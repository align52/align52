import fs from 'node:fs';
import { resolve } from 'node:path';
const root = resolve('output/perf/stage'),
  mods = fs.realpathSync('output/perf/deps/node_modules');
const { build } = await import(mods + '/vite/dist/node/index.js');
fs.mkdirSync(root, { recursive: true });
for (const f of ['src', 'public', 'vite.config.ts', 'package.json', 'tsconfig.json'])
  fs.cpSync('ui/' + f, root + '/' + f, { recursive: true });
if (!fs.existsSync(root + '/node_modules')) fs.symlinkSync(mods, root + '/node_modules');
fs.mkdirSync('output/perf/core', { recursive: true });
fs.mkdirSync('output/perf/core/src', { recursive: true });
fs.copyFileSync('core/src/page-key.css', 'output/perf/core/src/page-key.css');
fs.mkdirSync('output/perf/core/proto', { recursive: true });
fs.copyFileSync('core/proto/protocol.ts', 'output/perf/core/proto/protocol.ts');
fs.copyFileSync('scripts/perf/window.tsx', root + '/window.tsx');
fs.writeFileSync(
  root + '/index.html',
  '<!doctype html><meta charset=utf-8><style>html,body,main{margin:0;width:100%;height:100%}</style><main></main><script type=module src="./window.tsx"></script>',
);
await build({
  root,
  configLoader: 'native',
  configFile: root + '/vite.config.ts',
  logLevel: 'error',
  build: {
    minify: false,
    target: 'esnext',
    outDir: resolve('output/perf/web'),
    rollupOptions: { input: { workspace: root + '/index.html' } },
  },
});
