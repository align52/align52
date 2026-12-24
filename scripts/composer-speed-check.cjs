// node scripts/composer-speed-check.cjs --chromium (or --webkit)
// Assert work and end states, never the speed of the runner's display.
const assert = require('node:assert/strict');
const {run}=require('./composer-speed.cjs');
const chromium=!process.argv.includes('--webkit');
async function suite(part) {
  const {rows}=await run(true,part);
  const named=name=>rows.filter(r=>r.name===name);
  if (process.env.SPEED_DEBUG) require('node:fs').writeFileSync('output/check-'+part+'.json',JSON.stringify(rows));
  const arrivals = ['agents','models','signin','connect reply','connect error','retry error','detect first','detect repeat'];
  for (const r of rows) {
    const where=part+' '+r.name+' #'+r.id;
    const opening = part==='composer' && r.name==='open' ||
      part==='conditions' && ['cold','warm','tenth'].includes(r.name);
    const switching = part==='composer' && /^switch(1|20)$/.test(r.name);
    const limit = opening || switching ? 30 :
      part==='conditions' && arrivals.includes(r.name) || part==='composer' && r.name==='answers' ? 20 :
      part==='composer' && /^(press|agents\+|effort[+-]|levels[+-]|model[+-])$/.test(r.name) ? 12 : undefined;
    if (limit!==undefined) assert(r.components<=limit,where+' rendered '+r.components+' > '+limit+' '+JSON.stringify(r.render));
    if (chromium && (opening || r.toDraft)) assert.equal(r.windowLayouts,1,where+' window layouts');
    if (/^(type|paste|return |deferred|places (focus|interval)|rest|background)/.test(r.name))
      assert.equal(r.components,0,where+' renders '+JSON.stringify(r.render));
    if (/^(type|paste)/.test(r.name)) assert.equal(r.storage,0,where+' storage reads');
    if (/^(return |rest|deferred|arrival)/.test(r.name)) {
      if (chromium) assert.equal(r.layout,0,where+' layout');
      assert.equal(r.draftRO,0,where+' draft resize');
    }
    if (r.name.startsWith('places ')) {
      assert(r.calls?.includes('host.environment_projects'),where+' refreshed');
      assert(r.calls?.includes('host.environment_board_pending'),where+' checked outboxes');
    }
    if (r.enter!==undefined) {
      assert.deepEqual(r.transitions,[],where+' entry transitions');
      assert.deepEqual(r.easing,[],where+' computed enter durations');
      assert.equal(r.components,0,where+' sweep renders');
      if (chromium) assert.deepEqual(r.outside,[],where+' invalidations outside the entered and left controls');
    }
    if (r.name==='resize') {
      assert.equal(r.fields,1,where+' tide deliveries');
      if (chromium) assert.equal(r.layout,1,where+' layouts');
    }
    if (r.name==='background') {
      assert.equal(r.draftRO,0,where+' observer');
      assert.equal(r.fields,0,where+' frames');
    }
    if (part==='conditions' && ['agents','models','signin','connect reply','connect error','retry error'].includes(r.name)) {
      assert.equal(r.shift,0,where+' prompt position');
      assert.equal(r.shifts,0,where+' layout shifts');
    }
  }
  if (part==='composer') {
    assert.equal(named('open').length,1);
    assert.ok(named('answers').length>0);
    assert.equal(named('press').length,5);
    assert.equal(named('agents+').length,5);
    for (const n of ['effort+','effort-','levels+','levels-','model+','model-']) assert.equal(named(n).length,1,n);
    for (const n of ['switch1','switch20']) {
      assert.equal(named(n).length,4,n);
      assert.equal(named(n).filter(r=>r.toDraft).length,2,n);
    }
    assert.equal(named('type').length,5);
    assert.equal(named('resize').length,20);
    assert.equal(named('background').length,1);
  }
  if (part==='conditions') {
    for (const name of ['cold','tenth',...arrivals]) assert.equal(named(name).length,1,name);
    assert.equal(named('warm').length,8);
  }
  if (part==='conditions') for (const gap of [30000,600000])
    assert.equal(named('return '+gap).length,4);
  for (const name of new Set(rows.filter(r=>r.enter!==undefined).map(r=>r.name)))
    assert.equal(named(name).length,10,name);
  console.log('PASS',part,rows.length,'samples');
}
(async()=>{
  for (const part of ['composer','conditions','hover','machines']) {
    try { await suite(part); }
    catch (e) { console.error(e); process.exitCode=1; }
  }
  // The same limits where the deck says why no sandbox can start.
  process.env.SPEED_RUNTIME='none';
  try { await suite('composer'); }
  catch (e) { console.error(e); process.exitCode=1; }
})();
