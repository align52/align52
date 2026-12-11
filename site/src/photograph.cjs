// Render the site's stills from the actual app components without a service, listener or user profile.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '../..');
const ui = path.join(root, 'ui');
const assets = path.join(root, 'site/assets/product');

async function photograph() {
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), 'align52-site-'));
  let browser;
  try {
    const { build } = await import(require.resolve('vite', {paths:[ui]}));
    const entries = { exhibits:'site/src/render.ts', stats:'ui/src/workspace/statistics-gallery/gallery.tsx' };
    await build({root, configFile:false, publicDir:false, define:{__MARK_DATA__:'{}'}, oxc:{jsx:{runtime:'automatic',importSource:'preact'}}, logLevel:'error',
      resolve:{alias:{preact:path.join(ui,'node_modules/preact'),'@tauri-apps/api':path.join(ui,'node_modules/@tauri-apps/api')}},
      build:{outDir:dist, manifest:true, rollupOptions:{input:Object.fromEntries(Object.entries(entries).map(([k,v])=>[k,path.join(root,v)]))}}});
    const manifest = JSON.parse(await fs.readFile(path.join(dist,'.vite/manifest.json')));
    function styles(key) {
      const entry = manifest[key];
      return [...(entry.imports || []).flatMap(styles), ...(entry.css || [])];
    }
    browser = await chromium.launch({timeout:15000});
    const context = await browser.newContext({deviceScaleFactor:2,reducedMotion:'reduce'});
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'tidepool.test') return route.abort();
      if (url.pathname !== '/') {
        const base = url.pathname.startsWith('/assets/') ? dist : path.join(ui,'public');
        try { return await route.fulfill({path:path.join(base,url.pathname)}); }
        catch { return route.fulfill({status:404}); }
      }
      const key = url.searchParams.get('scene') === 'stats' ? entries.stats : entries.exhibits;
      const css = [...new Set(styles(key))].map(file=>`<link rel="stylesheet" href="/${file}">`).join('');
      await route.fulfill({contentType:'text/html',body:`<!DOCTYPE html><html data-effects="still"><head><meta charset="utf-8">${css}</head><body><script type="module" src="/${manifest[key].file}"></script></body></html>`});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', e=>{ errors.push(e.message); console.error(e); });
    page.on('console', msg=>{ if(msg.type()==='error') console.error(msg.text()); });
    await fs.mkdir(assets,{recursive:true});
    const sizes = [
      ['board',1104,472,'.pb-workspace'], ['board',366,950,'.pb-workspace'],
      ['page',530,408,'.kit-frame'], ['page',366,325,'.kit-frame'],
      ['preview',530,420,'.kit-preview-pane'], ['preview',366,330,'.kit-preview-pane'],
      ['note',300,170,'.kit-tile'], ['send',640,540,'dialog'], ['send',366,510,'dialog'],
      ['sketch',592,400,'dialog'], ['sketch',398,466,'dialog'],
      ['stats',1360,1000,'.st-tab'], ['stats',366,1000,'.st-tab'],
    ];
    const geometry = {};
    for (const [scene,width,height,selector] of sizes) {
      await page.setViewportSize({width,height});
      // The statistics show the week, as the chapter's heading says.
      await page.goto('https://tidepool.test/?scene='+scene+(scene==='stats' ? '&case=week' : ''));
      const element = page.locator(selector).first();
      await element.waitFor();
      if (scene==='stats') await page.evaluate(narrow => {
        // Excerpt complete panels. Preserve each panel's native responsive layout.
        const gone = narrow ? ['Limits','Usage','Projects'] : ['Usage','Projects'];
        gone.forEach(name=>document.querySelector('.st-pn[aria-label="'+name+'"]').remove());
      },width<600);
      if (scene==='send') await page.getByRole('textbox').fill('Keep the last split visible between sets.');
      await page.evaluate(async () => {
        document.activeElement?.blur();
        document.querySelectorAll('.amark,.kit-maker-tile').forEach(mark=>mark.remove());
        await document.fonts.ready;
      });
      if (scene==='send') {
        const inside = await element.evaluate(dialog=>dialog.querySelector('footer button:last-child').getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom + 1);
        if (!inside) throw Error('Send controls fall outside the '+width+'px photograph');
      }
      const name = scene + (width<=400 && scene!=='note' ? '-narrow' : '');
      async function save(suffix) {
        const base = suffix ? name + '-' + suffix : name;
        const file = path.join(dist, base+'.png');
        await element.screenshot({path:file, animations:'disabled'});
        execFileSync('cwebp',['-quiet','-lossless',file,'-o',path.join(assets,base+'.webp')]);
      }
      await save();
      const {width:w, height:h} = await element.boundingBox();
      const layers = await require('./motion-plates.cjs')(page,element,scene,save);
      if (layers) geometry[name] = {width:w,height:h,...layers};
    }
    await fs.writeFile(path.join(root,'site/app/motion-geometry.js'),
      '// Generated from the Tidepool fixtures by scripts/render-site.cjs.\nconst motionGeometry = ' + JSON.stringify(geometry,null,2) + ';\n');
    if (errors.length) throw Error(errors.join('\n'));
    await fs.copyFile(path.join(ui,'src/kit/raster-band.svg'), path.join(root,'site/app/raster-band.svg'));
  } finally { await browser?.close(); await fs.rm(dist,{recursive:true,force:true}); }
}
module.exports = photograph;
