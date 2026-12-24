// RUNS=7 TEN=1 STILLS=1 ENGINES=c1,w1 node scripts/perf/run.cjs
// Repeat with DIAG=settle. This check reads only the resulting counters.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const out = require('node:path').resolve(__dirname, '../../output/perf/results/');
const read = file => JSON.parse(fs.readFileSync(out + '/' + file + '.json'));
const methods = ['start','cold','idle','leave','warm','select','open','close','pan','zoom',
  'second','triple','ten','switch','single','sessions'];
const sum = a => a.reduce((x,y) => x+y,0);
const fields = v => v.marks.end.counters;
const val = (v, key) => fields(v)[key] || 0;
const content = v => v.calls.filter(c=>c.name==='pages.content');
const inside = v => v.dom.tiles.filter(t=>!t.off);
const outside = v => v.fits.filter(f => !inside(v).some(t => t.id===f.tile));
const forced = v => v.trace && sum(v.trace.fits.map(f=>f.forced));
const worstStep = v => v.trace && Math.max(...Object.entries(v.trace.phases)
  .filter(([name])=>/^f\d+$/.test(name)).map(([,s])=>s.total));
const runs = 7;
const scale = read('corpus');
for (const n of [1,3,10]) for (const k of ['pages','notes']) assert.equal(scale[n][k],scale.base[k]*n);
const lines = ['# Stills on the copied project','',
  'Each cell gives the median of seven trials and [minimum–maximum]. Times are in ms. Load is the one-minute average at the start of the row. CPU and layouts come from the Chromium main-thread trace. The final row is a separate cold visit with the settled-image probe.',''];
const span = values => {
  const a = values.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!a.length) return '—';
  assert.equal(a.length,runs);
  const number = x => +x.toFixed(2);
  return number(a[3])+' ['+number(a[0])+'–'+number(a[6])+']';
};
let checked = 0;
for (const engine of ['chromium','webkit']) {
  const series = prefix => Array.from({length:runs}, (_,i) => read(prefix+engine+'-1-'+(i+1)));
  const main = series(''), settled = series('settle-');
  const get = method => method==='final' ? settled.map(s=>s.scenarios.cold) : main.map(s=>s.scenarios[method]);
  for (const run of main) {
    const s = run.scenarios;
    for (const key of methods) {
      const row = s[key];
      assert.equal(row.errors,0);
      assert.ok(content(row).every(c=>c.rx>0 && !c.error));
      if (engine==='chromium') assert.ok(row.trace);
      checked++;
    }
    for (const key of ['cold','warm','close','second','triple','ten','pan']) {
      const v = s[key];
      assert.ok(inside(v).length && inside(v).every(t=>t.still));
      assert.equal(v.dom.images,v.dom.complete);
      assert.equal(outside(v).length,0);
      assert.ok(content(v).every(c=>inside(v).some(t=>t.id===c.tile)));
      assert.equal(v.dom.offSubDOM,0);
    }
    for (const key of ['warm','close']) {
      const v = s[key];
      assert.equal(v.fits.length,0);
      assert.equal(v.core.files,0);
      assert.equal(val(v,'frameNodes'),0);
      assert.equal(val(v,'residentCount'),inside(s.cold).length);
      assert.ok([1,2].includes(val(v,'residentFrame')));
    }
    for (const key of ['warm','close','open']) assert.equal(content(s[key]).length,0);
    if (s.cold.trace) assert.ok(forced(s.cold)<=8);
    assert.equal(inside(s.ten).length,inside(s.cold).length);
    assert.ok(s.ten.dom.tiles.length <= s.cold.dom.tiles.length);
    assert.equal(val(s.select,'r.Tile'),1);
    for (const key of ['cold','pan','ten']) {
      const calls = content(s[key]);
      assert.equal(new Set(calls.map(c=>c.ordinal)).size,calls.length);
    }
    assert.equal(val(s.select,'r.Thumbnail'),0);
    for (const key of ['pan','zoom']) {
      assert.equal(s[key].frames.length,24);
      assert.ok(s[key].frames.every((f,j)=>f.time===(j+1)*16));
      // A periodic usage reply can redraw App independently of the
      // gesture. Count it in the table and require no tile redraw either way.
      const updates = s[key].calls.filter(c=>c.name==='usage.read').length;
      assert.ok(val(s[key],'r.PageCanvas')<=updates);
      assert.equal(val(s[key],'r.Tile'),0);
    }
    assert.equal(s.single.dom.projects,30);
    assert.equal(s.single.dom.sessions,7);
    assert.equal(val(s.single,'r.Session'),1);
    assert.equal(val(s.single,'r.Workspace'),0);
    assert.ok(val(s.single,'renders')<=30);
  }
  for (const run of settled) {
    const s = run.scenarios.cold;
    assert.equal(s.errors,0);
    assert.equal(run.pictures.checked,inside(s).length);
    assert.equal(s.dom.images,s.dom.complete);
    assert.ok(run.pictures.encodes <= (engine==='webkit' ? 1 : 0));
    checked++;
  }
  lines.push('## '+engine+' '+main[0].version,'');
  const changes = out+'/reselect-'+engine+'.json';
  if (fs.existsSync(changes)) {
    assert.deepEqual(read('reselect-'+engine),{selected:1,tiles:2,thumbnails:0});
    lines.push('Switching selection updated two tiles, zero thumbnails and left one card selected.','');
  }
  const table = (keys, columns) => {
    lines.push('| Row | '+Object.keys(columns).join(' | ')+' |','|---|'+Object.keys(columns).map(()=>'---|').join(''));
    for (const key of keys) lines.push('| '+key+' | '+Object.values(columns).map(fn=>span(get(key).map(fn))).join(' | ')+' |');
    lines.push('');
  };
  table([...methods,'final'],{
    First:v=>v.marks.first?.at, Visible:v=>v.marks.visible?.at, Final:v=>v.marks.images?.at,
    Usable:v=>v.marks.usable?.at, End:v=>v.marks.end.at, Load:v=>v.load[0],
    CPU:v=>v.trace?.total, Longest:v=>v.trace?.longest, 'Tasks ≥50':v=>v.trace?.long,
  });
  table([...methods,'final'],{
    RPC:v=>v.calls.length, Out:v=>val(v,'tx'), In:v=>val(v,'rx'), Content:v=>content(v).length,
    'Content replies':v=>sum(content(v).map(c=>c.rx)), Files:v=>v.core.files, Read:v=>v.core.read,
    Renders:v=>val(v,'renders'), Added:v=>val(v,'nodes'), 'Added in frames':v=>val(v,'frameNodes'),
    DOM:v=>v.dom.dom, 'Child DOM':v=>v.dom.subDOM,
  });
  table([...methods,'final'],{
    Faces:v=>v.dom.tiles.length, Visible:v=>inside(v).length, Stills:v=>v.dom.tiles.filter(t=>t.still).length,
    Fits:v=>v.fits.length, 'Forced in fits':forced, 'First retained frame':v=>fields(v).residentFrame,
    ...Object.fromEntries(['PageCanvas','Tile','Thumbnail','Workspace','Session'].map(name=>[name,v=>val(v,'r.'+name)])),
  });
  table([...methods,'final'],{
    Images:v=>v.dom.images, Ready:v=>v.dom.complete, SVG:v=>v.dom.svg,
    Decodes:v=>v.trace?.decodes, Layouts:v=>v.trace?.layouts, Forced:v=>v.trace?.forced,
    Paints:v=>v.trace?.paints, 'Heap MB':v=>v.trace?.heap / 1e6,
    Script:v=>v.trace?.script, Style:v=>v.trace?.style, Layout:v=>v.trace?.layout,
    Paint:v=>v.trace?.paint, Other:v=>v.trace?.other, 'Core user':v=>v.core.user, 'Core sys':v=>v.core.sys,
  });
  const offCalls = v => content(v).filter(c=>!inside(v).some(t=>t.id===c.tile));
  table(['cold','warm','close','second','triple','ten','pan','zoom'],{
    Mini:v=>v.dom.tiles.filter(t=>t.mini).length, Outside:v=>v.dom.tiles.length-inside(v).length,
    'Outside stills':v=>v.dom.tiles.filter(t=>t.off && t.still).length,
    'Outside images':v=>sum(v.dom.tiles.filter(t=>t.off).map(t=>t.images)),
    'Outside DOM':v=>v.dom.offDOM, 'Outside child DOM':v=>v.dom.offSubDOM,
    'Outside calls':v=>offCalls(v).length, 'Outside replies':v=>sum(offCalls(v).map(c=>c.rx)),
  });
  lines.push('The content span covers elapsed time from the first request to the last reply, including overlapping work. It is not a prediction of the saving from a different transport.','');
  table(['cold','second','triple','ten','pan','final'],{
    'Last list':v=>Math.max(0,...v.calls.filter(c=>c.name==='pages.list'&&!c.watch).map(c=>c.done||0)),
    'First content':v=>content(v)[0].at, 'Last reply':v=>Math.max(...content(v).map(c=>c.done)),
    'Content span':v=>Math.max(...content(v).map(c=>c.done))-content(v)[0].at,
    'Largest fit':v=>Math.max(...v.fits.map(f=>f.done-f.at)),
    'CPU in fits':v=>v.trace && sum(v.trace.fits.map(f=>f.total)),
    Load:v=>v.load[0],
  });
  table(['pan','zoom'],{
    'Worst step':worstStep, 'Input CPU':v=>v.trace && v.trace.total-v.trace.phases.end.total,
    'Tail CPU':v=>v.trace?.phases.end.total, 'Input renders':v=>v.marks.f24.counters.renders||0,
    'Outside fits':v=>outside(v).length, 'Usage reads':v=>v.calls.filter(c=>c.name==='usage.read').length,
    'Canvas renders':v=>val(v,'r.PageCanvas'), 'Final input':v=>v.marks.f24.at, Load:v=>v.load[0],
  });
  lines.push('Final-image PNG encodes '+span(settled.map(r=>r.pictures.encodes))+
    ', static WebP '+span(settled.map(r=>r.pictures.webp-r.pictures.animatedWebp))+
    ', PNG address bytes '+span(settled.map(r=>r.pictures.pngURLBytes))+'.','');
}
fs.writeFileSync(out+'/stills-measurements.md',lines.join('\n'));
console.log('Passed '+checked+' observations across both engines');
