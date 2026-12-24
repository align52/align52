// Compare decoded RGBA values, including alpha. No filtering or tolerance.
const fs = require('node:fs');
const {PNG} = require('../../node_modules/playwright-core/lib/utilsBundle.js');
const assert = require('node:assert/strict');
const results = [];
for (const engine of ['chromium','webkit']) {
  for (const pose of ['100','30','140','page']) {
    const read = phase => PNG.sync.read(fs.readFileSync('output/shots/'+engine+'-'+phase+'-'+pose+'.png'));
    const a = read('before'), b = read(process.argv[2] || 'after');
    const {width,height} = a;
    assert.equal(b.width,width);
    assert.equal(b.height,height);
    let count = 0, x1 = width, y1 = height, x2 = 0, y2 = 0;
    for (let i=0; i<width*height; i++) {
      if (a.data.readUInt32LE(i*4) === b.data.readUInt32LE(i*4)) continue;
      const x = i%width, y = Math.floor(i/width);
      x1=Math.min(x,x1); y1=Math.min(y,y1); x2=Math.max(x,x2); y2=Math.max(y,y2);
      count++;
    }
    results.push({engine,pose,width,height,count,bounds:count ? [x1,y1,x2,y2] : null});
  }
}
console.table(results);
fs.writeFileSync('output/perf/results/pixels.json',JSON.stringify(results,null,2));
assert.ok(results.every(row=>!row.count));
