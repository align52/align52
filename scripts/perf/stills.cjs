// Private visual comparison on the same copied project as the window benchmark.
// Run STILLS_SHOTS=before, rebuild, then STILLS_SHOTS=after with ENGINES=c1,w1.
const fs = require('node:fs');
const { PNG } = require('playwright-core/lib/utilsBundle');
module.exports = async function shots(page, engine, root, measure) {
  const phase = process.env.STILLS_SHOTS;
  const dir = root + '/output/shots/';
  fs.mkdirSync(dir, {recursive:true});
  const counts = {};
  async function capture(name, selector = '.pb-workspace') {
    await page.evaluate(async () => {
      // The zoom control fades after its linger interval. Compare at rest.
      await bench.delay(2500);
      await bench.quiet(550);
      await bench.until(() => [...document.querySelectorAll('iframe')].every(f =>
        [...f.contentDocument.images].every(i => i.complete)));
    });
    const path = dir + engine + '-' + name;
    const bytes = await page.locator(selector).screenshot({path:path + '-' + phase + '.png'});
    if (phase !== 'after') return;
    const before = PNG.sync.read(fs.readFileSync(path + '-before.png'));
    const after = PNG.sync.read(bytes);
    if (before.width !== after.width || before.height !== after.height) throw Error('bounds changed');
    let pixels = 0, max = 0;
    for (let i=0; i<after.data.length; i+=4) {
      let d=0;
      for (let j=i; j<i+4; j++) d=Math.max(d, Math.abs(after.data[j]-before.data[j]));
      if (d) pixels++;
      max=Math.max(max,d);
      after.data.writeUInt32BE(d ? 0xff4040ff : 0x202020ff,i);
    }
    if (pixels) fs.writeFileSync(path+'-diff.png',PNG.sync.write(after));
    counts[name] = {width:after.width,height:after.height,pixels,max};
    console.log(name,counts[name]);
  }
  // STILLS_SHOTS=switch checks the second selection independently of
  // the timed first selection, so it cannot change the open-page row.
  if (phase==='switch') {
    await measure('select');
    const changed = await page.evaluate(async () => {
      const port = document.querySelector('.pb-port').getBoundingClientRect();
      const next = [...document.querySelectorAll('.pb-tile > .kit-tile:not([data-selected])')].find(tile => {
        const r = tile.getBoundingClientRect();
        return r.right>port.left && r.left<port.right && r.bottom>port.top && r.top<port.bottom;
      });
      if (!next) throw Error('A second visible card is needed');
      bench.begin('reselect');
      next.click();
      await bench.until(() => next.hasAttribute('data-selected'));
      const c = bench.finish().marks.end.counters;
      return {selected:document.querySelectorAll('.kit-tile[data-selected]').length,
        tiles:c['r.Tile'] || 0, thumbnails:c['r.Thumbnail'] || 0};
    });
    require('node:assert/strict').deepEqual(changed,{selected:1,tiles:2,thumbnails:0});
    fs.writeFileSync(root+'/output/perf/results/reselect-'+engine+'.json',JSON.stringify(changed));
    await capture('selected');
    return;
  }
  await capture('rest');
  await measure('select');
  await capture('selected');
  await measure('open');
  await capture('page','.page-tab-view');
  await measure('close');
  await capture('back');
  for (const [name,scale] of [['far',0.3],['near',1.4]]) {
    await page.evaluate(z => {
      const port = document.querySelector('.pb-port'), p = port.getBoundingClientRect();
      bench.wheel(0,-Math.log(z / +port.querySelector('.board-plane').dataset.zoom)/0.009,true,p.x+p.width/2,p.y+p.height/2);
    },scale);
    await capture(name);
  }
  if (phase==='after') fs.writeFileSync(root+'/output/perf/results/pixels-'+engine+'.json',JSON.stringify(counts,null,2));
};
