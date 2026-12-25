// Check the published scroll story by a simulated clock: what it shows, in which order, and that it comes to rest. What
// is expected is written in page-story.cjs. The drawing of the glass and of the mark's strands is replaced by a recorder
// here: that they really draw is checked in verify-pages.cjs.
const assert = require('node:assert/strict');
const {installClock,settle,step} = require('./site-motion-clock.cjs');
const {installStory} = require('./page-window.cjs');
const { exercise } = require('./verify-pages.cjs');
const story = require('./page-story.cjs');
const {smooth,mix,isPhone,UNIT,LEG,WHOLE,END,LAST,stops} = story;

function near(actual,expected,tolerance=.001,what='') {
  assert.ok(Math.abs(actual-expected)<=tolerance, `${what} ${actual} differs from ${expected}`);
}
// How many lines the longest heading takes on the phone this check uses.
const LINES = 2;
const first = (width,height) => (isPhone(width) ? story.phone(width,height,LINES) : story.desk(width,height,'terminals')).camera;

// ALIGN52_STORY=1 says how long each part took.
const said=process.env.ALIGN52_STORY ? (name,from)=>console.log(name,Math.round((Date.now()-from)/100)/10+' s') : ()=>{};

// rotateX · rotateY · rotateZ as CSS applies them, turned round: how the glass is told where the board lies.
function turned({rx,ry,rz,s}) {
  const [a,b,c]=[rx,ry,rz].map(v=>v*Math.PI/180), [ca,sa,cb,sb,cc,sc]=[Math.cos(a),Math.sin(a),Math.cos(b),Math.sin(b),Math.cos(c),Math.sin(c)];
  return [cb*cc,-cb*sc,sb,sa*sb*cc+ca*sc,-sa*sb*sc+ca*cc,-sa*cb,-ca*sb*cc+sa*sc,ca*sb*sc+sa*cc,ca*cb].map(v=>v/s);
}

// The way from the first screen to the first stop: everything the glass is asked for, and where it hands over.
async function passage(page,width,height) {
  const phone=isPhone(width), pin=await page.locator('#passage').evaluate(el=>el.offsetHeight-innerHeight);
  near(pin,story.PIN*height,.51,'the passage');     // offsetHeight is a whole number.
  const start=-1-(pin/height-.62)/LEG, letter=story.letter(width,height), cam=first(width,height);
  // The letter stands where the style sheet's measures put it, whole and on the screen. Its box is read in whole pixels.
  const stands=await page.evaluate(()=>[glass.offsetHeight,glass.offsetLeft,glass.offsetTop]);
  for(const [i,key] of ['size','x','y'].entries()) near(stands[i],letter[key],.51,'the letter’s '+key);
  assert.ok(letter.x-letter.size*.46>=-1 && letter.x+letter.size*.46<=width+1 && letter.y-letter.size/2>=story.NAV && letter.y+letter.size/2<=height,'the whole letter is on the screen');

  const read=()=>page.evaluate(()=>{
    const box=s=>document.querySelector(s).getBoundingClientRect().toJSON(), hero=document.getElementById('hero'), began=document.querySelector('.phone-card.veil')??A52Board.stops[0].first, under=document.querySelector('.phone-window')??A52Board.stops[0].box;
    return {canvas:box('#gl'),stage:box('#stage'),pixels:[gl.width,gl.height],pose:poses.glass,u:A52Board.u,covered:document.documentElement.hasAttribute('data-covered'),
      world:(document.querySelector('.phone-frame')??document.getElementById('world')).style.transform,table:Number(getComputedStyle(document.getElementById('table')).opacity),
      words:Number(getComputedStyle(hero).opacity),seen:getComputedStyle(hero).visibility==='visible',move:hero.style.transform,
      began:{light:story.light(began),clip:began.style.clipPath,over:!!(under.compareDocumentPosition(began)&4),drawn:(began.querySelector?.('canvas')??began).width}};
  });
  // A place in the scroll, once the camera has come to it.
  const at=async screens=>{
    const y=Math.round(screens*height), u=Math.min(0,start+y/height/LEG);
    const took=await page.evaluate(async([y,u])=>{ scrollTo({top:y,behavior:'instant'}); await motionClock.flush(); return story.until(()=>Math.abs(A52Board.u-u)<1e-6,{most:6000}); },[y,u]);
    assert.notEqual(took,null,'the camera arrives at '+screens);
    // The glass goes on drawing while it is on the screen: one frame more, and for the flakes to come up.
    await page.evaluate(async()=>{for(let i=0;i<100;i++) motionClock.step(17); await motionClock.flush();});
    const now=await read();
    near(now.stage.y,Math.min(0,story.PIN*height-y),UNIT,'the first screen stays until its passage ends, at '+screens);
    assert.deepEqual(now.canvas,now.stage,'the canvas fills it at '+screens); assert.deepEqual(now.pixels,[width*2,height*2]);
    return {...now,y};
  };

  // The page follows a jump by its own easing: eleven a second, from where it stood.
  const rest=await at(0); near(rest.u,start,1e-9,'the camera waits at the start');
  const mid=Math.round(pin/2), want=start+mid/height/LEG;
  await page.evaluate(async y=>{ scrollTo({top:y,behavior:'instant'}); await motionClock.flush(); },mid);
  let u=start;
  for(const [ms,counts] of [[0,16],[17,17],[33,33],[130,50],[17,17]]) {    // The first frame after a rest counts as sixteen, a late one as fifty.
    await step(page,ms); u+=(want-u)*(1-Math.exp(-counts/1000*11));
    near(await page.evaluate(()=>A52Board.u),u,1e-6,'the easing after '+ms);
  }

  // What the glass is asked for, at places all along the way and back at the top.
  const glass=(now,where)=>{
    const f=story.way(now.u,start), want=story.glass(f), pose=now.pose;
    assert.equal(now.covered,false,'the glass is on the screen at '+where);
    // The board waits behind it at a thousandth: the browser then keeps it ready.
    assert.equal(now.table,.001,'the board waits unseen at '+where);
    for(const key of ['bend','night','lift','glow','shine','warm']) near(pose[key],want[key],1e-6,key+' at '+where);
    assert.equal(pose.glass,want.glass,'glass at '+where);
    assert.equal(pose.fizz.length,4); near(pose.fizz[0],want.fizz,1e-6,'the flakes at '+where); near(pose.fizz[1],.72,1e-9); near(pose.fizz[2],(phone?42:54)/stands[0],1e-9); near(pose.fizz[3],1/stands[0],1e-9);
    near(pose.place[3]/story.near(f,stands[0]),1,1e-6,'how near the letter is at '+where);
    // The words are set in steps the browser rounds to a millionth; below a hundredth they are taken away.
    near(now.words,want.words,1e-5,'the words at '+where); assert.equal(now.seen,want.words>=.01,'the words at '+where);
    if(where) near(Number(/scale\(([\d.]+)\)/.exec(now.move)[1]),want.grown,1e-4,'the words come nearer at '+where); else assert.equal(now.move,'');
    // Where the board lies for the glass. The first stop's place follows from its heading's height, a whole pixel.
    const board=story.camera(now.u,cam,stands[0],phone,start);
    turned(board).forEach((v,i)=>near(pose.turn[i],v,1e-6,'the board’s turn '+i+' at '+where));
  };
  glass(rest,0); near(rest.pose.place[0],stands[1],1e-6); near(rest.pose.place[1],stands[2],1e-6);
  assert.deepEqual([rest.pose.warm,rest.pose.bend,rest.pose.lift,rest.pose.stir.length],[0,1,1,2]);
  let before=rest;
  for(const y of [.1,.3,.55,.8,.95,1.1,1.25,1.39]) {
    const now=await at(y); glass(now,y);
    // It is through the glass, twenty-six times as near, at 1.22 screens.
    if(y<1.3) assert.ok(now.pose.place[3]>before.pose.place[3],'the letter only comes nearer, at '+y); else near(now.pose.place[3],before.pose.place[3],1e-6);
    before=now;
  }
  assert.ok(before.pose.night===1 && before.pose.bend===0 && !before.pose.glass && before.pose.lift===0 && !before.seen,'the glass has become the board');

  // Then the board itself is on the screen, under the same camera: it hands over in one pose and comes to the first stop.
  // The passage's end and what lies beyond it belong to this way.
  for(const y of [1.405,1.55,1.62,1.85,2.05]) {
    const now=await at(y); assert.ok(now.covered && now.table===1,'the board stands at '+y);
    const want=story.camera(now.u,cam,stands[0],phone,start), part=name=>RegExp(name+'\\((-?[\\d.e-]+)(?:[^,)]*, *(-?[\\d.e-]+))?').exec(now.world).slice(1).map(Number);
    near(part('rotateX')[0],want.rx,.001,'tilt at '+y); near(part('rotateY')[0],want.ry,.001,'turn at '+y); near(want.rz,0,1e-9);
    if(phone) { near(part('scale')[0],want.s/cam.s,1e-5); near(part('translate3d')[0],cam.s*(cam.x-want.x),UNIT); near(part('translate3d')[1],cam.s*(cam.y-want.y),UNIT); }
    else { near(part('scale3d')[0],want.s,1e-5); near(-part('translate3d')[0],want.x,UNIT); near(-part('translate3d')[1],want.y,UNIT); }
    // In Safari a desk's window travels as its picture and stands there itself only once the camera rests.
    if(!phone && page.context().browser().browserType().name()==='webkit') { assert.ok(now.began.light>.99 && now.began.clip==='none' && now.began.drawn>100 && now.began.over,'the first stop’s picture comes down at '+y+': '+JSON.stringify(now.began)); }
    else began(now,y,phone);
  }
  // Going back leads through the same picture to the same first screen.
  const back=await at(0); glass(back,0); near(back.u,start,1e-9);
  for(const [key,length] of [['eye',3],['from',3],['turn',9],['light',4]]) { assert.equal(rest.pose[key].length,length); rest.pose[key].forEach((v,i)=>near(back.pose[key][i],v,1e-9,key)); }
  for(const i of [0,1,2,3]) near(back.pose.place[i],rest.pose.place[i],1e-6,'the letter’s place');
}
// On the way between the first screen and the first stop the first window takes on the frame it began with, row by row.
function began(now,where,phone) {
  const high=phone?640:740, part=smooth(-.05,-.3,now.u), left=Math.max(0,high-Math.ceil(part*high/15)*15);
  assert.equal(now.began.light>0,part>0,'the first frame lies over the first window at '+where);
  if(!part) return;
  if(part===1) assert.equal(now.began.clip,'none'); else { const cut=now.began.clip.match(/[\d.]+/g).map(Number); assert.equal(cut[2]??cut[0],left,'row by row at '+where); }
  // Safari lays them over each other in the order of the document.
  assert.ok(now.began.over && now.began.drawn>100,'its picture is drawn at '+where);
}

// A press on the main key stirs the flakes from the left foot to the right one; then they settle. The still has none.
async function fizz(page) {
  const run=frames=>page.evaluate(n=>{for(let i=0;i<n;i++) motionClock.step(17); return poses.glass;},frames);
  const calm=await run(360); assert.deepEqual(calm.stir,[0,0]); near(calm.fizz[0],1.2,1e-9);
  await page.evaluate(()=>{ const key=document.getElementById('primary-download'); key.addEventListener('click',e=>e.preventDefault(),{once:true}); key.click(); });
  // The key's own light runs first: the letter takes it up 260 ms after the press.
  assert.deepEqual((await run(15)).stir,[0,0],'255 ms after the press');
  let frames=0;
  for(const more of [1,29,47,100]) {
    const {stir}=await run(more); frames+=more; const t=frames*.017/1.15;
    near(stir[0],mix(-.12,1.12,1-Math.pow(1-Math.min(t,1),1.6)),1e-6,'where the press is after '+frames); near(stir[1],1.1*(1-smooth(.8,3,t)),1e-6,'how strong it is after '+frames);
  }
  const settled=await run(60); assert.deepEqual(settled.stir,[0,0]); near(settled.fizz[0],calm.fizz[0],1e-9);
  const still=await page.evaluate(()=>{ A52Hero.picture(1,1,1); return poses.glass; });
  assert.equal(still.fizz[0],0); assert.deepEqual(still.stir,[0,0]);
}

async function headerMark(page,width) {
  const brand=page.locator('#brand'), mark=page.locator('#markfx');
  const box=await brand.boundingBox();
  near(box.x,Math.max(20,width*.042),UNIT);
  near(box.y,width===390?23.5:21.5,UNIT);
  const opacity = () => brand.evaluate(el => {
    const faces=[el.querySelector('.wm-a'),el.querySelector('#markfx')];
    for(const face of faces) face.getAnimations().forEach(a=>a.finish());
    return faces.map(face=>[getComputedStyle(face).opacity,getComputedStyle(face).transitionDuration]);
  });
  for (const trigger of ['focus','pointerenter']) {
    if (trigger==='focus') await brand.focus(); else await brand.dispatchEvent(trigger);
    // Its strands come with the first touch: the clock stands until they are there. The first frame sets its beginning.
    await page.waitForFunction(()=>document.querySelector('#brand .play'),null,{polling:50}); await step(page,0); await step(page,950);
    const mid=await page.evaluate(()=>poses.markfx);
    near(mid.p,.47); near(mid.dith,1); near(mid.pix,1.3);
    near(mid.t,await page.evaluate(()=>performance.now()/1000));
    near(mid.layout.size0,.3966);
    assert.deepEqual(await opacity(),[['0','0.12s'],['1','0.12s']]);
    assert.deepEqual(await brand.boundingBox(),box,'the mark stays in its place while it moves');
    await brand.dispatchEvent('pointerenter'); await step(page,949);
    assert.equal(await brand.locator('.play').count(),1);
    await step(page,1);
    assert.equal(await brand.locator('.play').count(),0);
    assert.equal(await page.evaluate(()=>poses.markfx.still),true);
    assert.deepEqual(await brand.boundingBox(),box);
    assert.deepEqual(await opacity(),[['1','0.12s'],['0','0.12s']]);
    assert.equal(await mark.evaluate(el=>el.width),width===390?80:100);
  }
  await brand.blur();
}

// Bring the camera to a stop, by its own easing.
async function travel(page,u,options) {
  const phone=await page.evaluate(()=>!!A52Board.phone), height=page.viewportSize().height;
  const took=await page.evaluate(([y,u,options])=>story.go(y,u,options),[Math.round(story.scroll(u,phone)*height),u,options??{}]);
  assert.notEqual(took,null,'the camera arrives at '+u);
}
const scene = (page,i) => page.evaluate(i=>{ const {scene}=A52Board.stops[i]; return {mode:scene.mode,state:scene.changes?.names[scene.state]??'',time:scene.time}; },i);
// The page falls silent soon after anything ends. The longest is a jump across the whole board: a tenth of a second at
// rest, up to nine stops made ready one in a frame (fifty milliseconds here), the two beside it coming out of the dark in
// a third of a second, the way back read once, and the text drawn again at its size.
const quiet = async (page,what,most=1300) => { const took=await page.evaluate(most=>story.rest(most),most); assert.notEqual(took,null,what+' is still within '+most+' ms'); return took; };

// What a scene shows, state by state, against page-story.cjs.
function windows(id,size,seen) {
  const want=story.windows[size][id];
  assert.deepEqual(seen.order,want?Object.keys(want):[''],id+' passes its states in their order');
  if(!want) return;
  for(const [state,panes] of Object.entries(want)) {
    const now=seen.states[state], what=id+' '+state;
    assert.deepEqual(now.panes.map(({tabs,on,cast})=>({tabs,on,cast})),panes.map(({tabs,on,cast})=>({tabs,on,cast})),what+': its panes, their tabs in order and the terminal in front');
    assert.ok(now.panes.every(p=>p.fronts===1 && p.bars===0) && now.bars===1,what+': one tab in front in each pane, one head in the window');
    const terminals=panes.filter(p=>p.cast);
    assert.deepEqual(now.terminals.map(t=>t.cast),terminals.map(t=>t.cast));
    now.terminals.forEach((t,i)=>{
      const [cols,rows]=terminals[i].size.split('x').map(Number);
      assert.equal(t.rows,rows,what+' '+t.cast+' has its rows'); assert.ok(t.cols<=cols && t.cols>0,what+' '+t.cast+' has its columns: '+t.cols);
      near(t.line,15,.001,what+' line'); if(t.cell!==null) near(t.cell,8,UNIT/11,what+' cell');   // Measured over a dozen letters or more.
      assert.ok(t.space==='pre' && t.over<=0 && cols*8<=t.room+.01,what+' '+t.cast+' is whole in its width: '+[t.over,cols*8,t.room]);
    });
  }
}
// Where a tab is let go: half of the pane it is over, and nothing of it afterwards.
function drops(seen,side,ghost) {
  const now=seen.states[side], {box,seen:shown,ghost:tab,ghostSeen}=now.drop, pane=now.panes[0], [left,top,right,bottom]=pane.box, low=pane.tabsBelow;
  assert.ok(shown && ghostSeen,side+': the place it will take is shown'); assert.equal(tab,ghost,side+': the tab under the pointer');
  const want=side==='over-below'?[left,(low+bottom)/2,right,bottom]:[(left+right)/2,low,right,bottom];
  box.forEach((v,i)=>near(v,want[i],UNIT,side+' edge '+i));
}
function moves(id,size,seen) {
  const {steps}=seen; assert.ok(steps.length>40,id+' takes its time');
  steps.forEach(([mode,time],i)=>{ if(i) assert.equal(Math.round((time-steps[i-1][1])*1e6)/1e6,50,id+' runs by its own clock, evenly, at '+time); assert.equal(mode,i===steps.length-1?'held':'play',id+' '+mode+' at '+time); });
  // The longest way of the pointer takes 820 ms at the least; at its fastest that is under 130 px in 50 ms.
  let fastest=0, shown=0;
  steps.forEach(([,,light,x,y],i)=>{ if(!i) return; const [,,was,a,b]=steps[i-1]; if(light>0 && was>0) { shown++; fastest=Math.max(fastest,Math.hypot(x-a,y-b)); } });
  assert.ok(fastest<=130,id+' the pointer moves '+fastest+' px in 50 ms');
  const points={terminals:1,answer:1,publish:1,start:1,sandbox:1,plan:1,board:size==='phone'?1:0,machines:0,usage:0}[id];
  assert.equal(shown>20,!!points,id+(points?' is played with the pointer: ':' needs no pointer: ')+shown); if(points) assert.ok(fastest>10,id+' the pointer goes somewhere');
  assert.equal(steps.at(-1)[2],0,id+' puts the pointer away');
}

// What each stop is about, said by what it shows.
const say = {
  terminals(seen,size) {
    drops(seen,'over-below','zsh'); if(size==='desk') drops(seen,'over-beside',story.windows.desk.terminals.beside[1].on);
    for(const state of size==='desk'?['tabs','below','beside']:['tabs','below','sized','codex']) assert.equal(seen.states[state].drop,null,state+': nothing of the drop is left');
    const s=seen.opening.scale, last=size==='desk'?'beside':'codex', panes=seen.states[last].panes.map(p=>p.box), [left,,right,bottom]=seen.states[last].window;
    // The shell lies across the whole width below the agents, from the state it was dropped in to the end.
    for(const state of size==='desk'?['below','beside']:['below','codex']) {
      const all=seen.states[state].panes.map(p=>p.box), shell=all.at(-1), above=all.slice(0,-1);
      near(shell[3],bottom,UNIT,state+' shell'); near(shell[0],above[0][0],UNIT,state+' shell'); near(shell[2],above.at(-1)[2],UNIT,state+' shell'); near(shell[2],right,UNIT,state+' shell');
      for(const p of above) near(shell[1]-p[3],s,UNIT,state+': the shell begins where the agents end, a line of one pixel between them');
    }
    if(size==='desk') { assert.ok(panes[0][0]>left,'the sessions stand beside the panes'); near(panes[1][2]-panes[1][0],panes[0][2]-panes[0][0],UNIT,'two agents share the width'); near(panes[1][0]-panes[0][2],s,UNIT,'a line of one pixel between them'); }
  },
  board(seen,size) {
    assert.match(seen.states.board.said,size==='desk'?/11 pages 2 drafts Idea bin 0/:/11 pages Idea bin 0/);
    // The line that says it, then the key in the head.
    assert.ok(!seen.states.hidden.keys.some(k=>/^Board/.test(k) && /1/.test(k)),'no page yet'); assert.match(seen.states.arrived.said,/Board 1/);
    if(size==='desk') assert.deepEqual(seen.beats,[{tile:0},{tile:1}],'the page’s tile lands beside the terminal');
    else assert.match(seen.states.shown.said,/app 6 pages 1 draft.*Waiting on you 1.*Empty window app ?\/ ?empty-window Claude Code/);
  },
  answer(seen) {
    const {open,remark,compose,answered,next}=seen.states;
    for(const state of [open,remark,answered,next]) { assert.deepEqual(state.status,['Draft']); assert.match(state.said,/app Empty window/); }
    assert.match(open.said,/3 open/); assert.match(answered.said,/2 wanted 1 discarded/); assert.doesNotMatch(next.said,/wanted|discarded|\bopen\b/);
    // The three directions, asked in their order, by the names a reader hears.
    assert.deepEqual(['over-held','over-drop','over-resume'].map(state=>seen.states[state].keys.filter(k=>/^(Want|Discard) /.test(k))),['Held','Drop','Resume'].map(name=>['Want '+name,'Discard '+name]));
    assert.equal(open.pieces.length,3); answered.pieces.forEach((p,i)=>assert.match(p,[/Wanted$/,RegExp('“'+story.remark+'”.*Wanted$'),/Discarded$/][i]));
    assert.deepEqual(remark.field,['[Write a remark]']); assert.deepEqual(seen.states['remark-typed'].field,[story.remark]);
    assert.deepEqual(compose.field,[story.answerSent]); assert.ok(compose.keys.includes('Send to Claude Code'),'the key says where the answer goes: '+compose.keys);
    assert.deepEqual(next.pieces,[],'the next draft asks nothing any more');
  },
  publish(seen,size) {
    const {built,published}=seen.states;
    assert.deepEqual(built.status,['Truth']); assert.ok(built.keys.includes('Publish to docs/align52/')); assert.doesNotMatch(built.said,/docs\/align52\/empty-window\.html/);
    assert.match(published.said,/Published docs\/align52\/empty-window\.html/); assert.ok(!published.keys.includes('Publish to docs/align52/'));
    if(size==='phone') assert.match(seen.states.stamped.said,/Empty window Published/);
    // The tile beside it: as it was built, then with the mark, and shorter by the line that named who drew it.
    else { assert.deepEqual([seen.beats[0],seen.beats.at(-1)].map(b=>b.tile),['264x237','264x207']); assert.match(seen.beats[0].says,/^Empty window.*Claude Code/); assert.match(seen.beats.at(-1).says,/^Empty window ?Published/); }
  },
  plan(seen,size) {
    if(size==='phone') { assert.deepEqual(seen.states.finder.field,['[Page, area or note]']); assert.deepEqual(seen.states.typed.field,['window']); assert.match(seen.states.typed.said,/2 live.*Empty window.*Tab in its own window/); assert.match(seen.states.canvas.said,/app 6 pages/); return; }
    const beats=seen.beats, at=want=>beats.findIndex(b=>Object.entries(want).every(([k,v])=>b[k]===v));
    assert.deepEqual([beats[0],beats.at(-1)],Array(2).fill({view:'Board',list:0,rows:0,board:1,finder:null,near:0}),'it begins and ends as the board');
    const way=[{finder:'window'},{near:1},{view:'List',list:1,rows:12,board:0}].map(at);
    assert.ok(way.every((n,i)=>n>0 && (!i || n>way[i-1])),'a word finds a page, the camera goes to it, and the pages stand as a list: '+way);
  },
  machines(seen,size) {
    const count=story.machines[size].length;
    assert.equal(seen.beats[0].cards,0,'the board stands alone at first'); assert.equal(seen.beats.at(-1).cards,count);
    assert.equal(seen.beats.filter((b,i)=>b.away && !seen.beats[i-1]?.away).length,1,'one machine is cut off once'); assert.equal(seen.beats.at(-1).away,false,'and comes back');
    assert.equal((seen.states.cut.said.match(/Reconnecting/g)??[]).length,1); assert.equal((seen.states.back.said.match(/Connected/g)??[]).length,count);
  },
  start(seen,size) {
    const {here,agents,codex,asked,started}=seen.states, [model,effort]=story.model[size];
    assert.deepEqual(agents.menu,story.agents,'every agent can be chosen, in the app’s order, on the screen');
    assert.ok(seen.states.new.keys.includes('Start') && seen.states.new.keys.includes('Start in new sandbox') && asked.keys.includes('Start and send'));
    assert.deepEqual(asked.field,[size==='desk'?story.askedDesk:story.askedPhone]); assert.deepEqual(codex.field,['[Prompt]']);
    assert.match(codex.said,RegExp('Codex.*'+model.replaceAll('.','\\.')+' .*'+effort)); assert.match(seen.states.new.said,/Claude Code.*Sonnet 5\.5.*Medium/);
    if(size==='desk') assert.deepEqual([here.head,started.head],['tapped This computer ~/tapped','tapped devbox ~/tapped']);
  },
  sandbox(seen,size) {
    const {new:rest,asked,image,chosen,making,starting,inside}=seen.states;
    assert.ok(rest.keys.includes('Start in new sandbox') && asked.keys.includes('Start in new sandbox and send') && !rest.keys.includes('Sandbox image'),'the key stands under Start, its image waits for the hand');
    assert.deepEqual(asked.field,[story.laps]); assert.deepEqual(image.menu.slice(0,4),['debian:bookworm','node:22-bookworm','python:3.12-bookworm','rust:bookworm']);
    assert.match(chosen.said,/node:22-bookworm/); assert.match(making.said,/Getting sandbox ready/); assert.match(starting.said,/Starting Claude Code and sending prompt/);
    if(size==='desk') assert.deepEqual([rest.head,inside.head],['tapped devbox ~/tapped','tapped devbox Sandbox']);
  },
  usage(seen) {
    assert.match(seen.states[''].said,/December 2026 Day Week Month Range Total 1 to 9 Dec 322 sessions/); assert.match(seen.states[''].said,/Running now 6 sessions/);
    assert.ok(seen.beats.some(b=>b.enter) && seen.beats.some(b=>b.moved),'the figures arrive and the view is looked through'); assert.deepEqual(seen.beats.at(-1),{enter:false,moved:false},'it ends at its top');
  },
};

const tight = said => said.replaceAll(' ','');       // Two words of the app stand apart by their boxes, not by a letter.
// What stands on the page for good: the pages of the board, the machines, the tiles beside the windows.
async function contents(page,size) {
  const now=await page.evaluate(()=>{ const {text}=story, S=n=>A52Board.stops.find(s=>s.name===n), all=(el,q)=>[...el.querySelectorAll(q)].map(text), plan=S('plan').box;
    return {rows:[...plan.querySelectorAll('[data-list-entry]')].map(el=>[el.dataset.listEntry,text(el)]),tiles:[...plan.querySelectorAll('[data-board-key],[data-mini-key]')].map(el=>el.dataset.boardKey??el.dataset.miniKey).sort(),
      areas:all(plan,'.pb-region > :first-child'),groups:all(plan,'.pb-bucket'),cards:[...S('machines').box.querySelectorAll('.pm-card:not(.pm-board)')].map(el=>text(el)),
      beside:Object.fromEntries(['board','publish','sandbox'].map(n=>[n,text(S(n).section.querySelector('.aside'))]))}; });
  assert.equal(now.rows.length,12);
  now.rows.forEach(([address,said],i)=>{ const [want,title,state,by]=story.pages[i]; assert.equal(address,want); assert.ok(said.startsWith(title) && said.includes(state) && (size==='phone' || said.includes(by)),want+': '+said); });
  now.cards.forEach((said,i)=>assert.ok(said.startsWith(story.machines[size][i]) && said.includes('Connected'),said)); assert.equal(now.cards.length,story.machines[size].length);
  if(size==='phone') return;
  assert.deepEqual(now.tiles,story.pages.map(([address])=>address).sort(),'every page has one tile on the board'); assert.deepEqual(now.areas.map(tight),story.areas.map(tight)); assert.deepEqual(now.groups.map(tight),['Waiting on you 1','Built 1','Waiting on you 1','Built 1'].map(tight));
  assert.match(now.beside.board,/^Empty window ?app\/empty-window ?Claude Code/); assert.match(now.beside.publish,/^Empty window ?Published/); assert.match(now.beside.sandbox,/devbox ?SSH on Linux ?Connected.*Sandbox.*Sandboxes can reach ?Nothing ?Only model providers ?Any public address/);
}

// Every stop plays once by its own clock: from the first state to the last, unmoved by scrolling at the stop,
// with a pointer that never jumps. Then the terminals run out and the page is still.
async function board(page,width,height) {
  const size=isPhone(width)?'phone':'desk', layout=await page.evaluate(()=>story.layout());
  assert.ok(layout.length>=(size==='phone'?22:24),'the page’s surfaces: '+layout.length);
  assert.deepEqual(await page.evaluate(()=>A52Board.stops.filter(s=>s.title).map(s=>[s.name,s.title.textContent])),stops);
  const tall=await page.evaluate(()=>document.documentElement.scrollHeight);
  for(let i=0;i<stops.length;i++) {
    const id=stops[i][0], from=Date.now();
    await page.evaluate(()=>story.watch(true));
    // Coming down for the first time, one thing becomes another in cells.
    let most=0; if(i) { await travelWatching(page,i,lit=>{most=Math.max(most,lit);}); assert.equal(most>60,size==='desk' || CELLS.includes(i-1),id+' is reached '+(size==='desk' || CELLS.includes(i-1)?'':'not ')+'through cells: '+most); } else await travel(page,0);
    await page.evaluate(()=>story.watch(false));
    const waits=await page.evaluate(i=>story.until(()=>A52Board.stops[i].scene.mode==='play',{most:400}),i); assert.notEqual(waits,null,id+' plays on arrival');
    // Scroll a little within the stop. The camera rests and the scene goes on.
    await page.evaluate(async()=>{ scrollBy(0,innerHeight*.12); await motionClock.flush(); motionClock.step(17); });
    assert.equal(await page.evaluate(()=>A52Board.u),i,id+' stays'); assert.equal((await scene(page,i)).mode,'play');
    const which=await page.evaluate(()=>({playing:[...document.querySelectorAll('.stop.playing')].map(el=>el.id),shown:A52Board.stops.filter(s=>story.light(s.box)>.5).map(s=>s.name),inside:document.querySelectorAll('.stop .ui').length}));
    // On a desk the stop that plays is marked, so that only its parts move. The phone's one window shows one chapter alone.
    if(size==='desk') assert.deepEqual(which.playing,[id]); else assert.deepEqual([which.shown,which.inside],[[id],0]);
    const seen=await page.evaluate(i=>story.play(i),i);
    // A scene begins while the camera eases over the last hundredths of its way, some three tenths of a second before it stands.
    assert.ok(seen.steps[0][1]<=400,id+' is looked at from its beginning: '+seen.steps[0][1]); windows(id,size,seen); moves(id,size,seen);
    assert.deepEqual(seen.sizes.length,1,id+' keeps the size of its window: '+seen.sizes);
    // A phone's agent has 26 rows and a shell below it takes some of them, until the divider is drawn down.
    assert.deepEqual([...new Set(seen.faults.map(([state,cast])=>state+' '+cast))],id==='terminals' && size==='phone'?['below report']:[],id+' shows whole terminals: '+JSON.stringify(seen.faults.slice(0,3)));
    say[id](seen,size);
    said('  '+id,from);
    await quiet(page,id);
    // The last lines may come after the scene's end: they too are whole in their panes.
    assert.deepEqual((await page.evaluate(i=>story.terminals(i),i)).filter(t=>t.below<0 || t.right<0 || t.over>0),[],id+' ends with whole terminals');
    // Only the sandbox keeps its wall; elsewhere no cell stays behind.
    assert.equal(await page.evaluate(()=>story.cells().count>0),id==='sandbox',id+' leaves no cell behind');
    assert.deepEqual(await page.evaluate(()=>story.layout()),layout,id+' leaves every surface as large as it was');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight),tall,id+' leaves the page as long as it was');
  }
  await contents(page,size);
}
// Between these chapters of a phone and the next, cells carry one thing over into another.
const CELLS=[1,4,5,7,8];
async function travelWatching(page,u,each) {
  const phone=isPhone(page.viewportSize().width), y=Math.round(story.scroll(u,phone)*page.viewportSize().height);
  const lit=await page.evaluate(async([y,u])=>{ const seen=[]; const took=await story.go(y,u,{each:()=>seen.push(story.cells().lit)}); return took===null?null:seen; },[y,u]);
  assert.notEqual(lit,null,'the camera arrives at '+u); lit.forEach(each);
}

// Back up from the first stop, whose scene has played: the hand-over is the same, and the first screen is as it was.
async function home(page,width,height) {
  await travel(page,0); await quiet(page,'the first stop'); assert.deepEqual(await scene(page,0).then(s=>[s.mode,s.state]),['held',isPhone(width)?'codex':'beside'],'the first stop stands as its scene left it');
  const seen=await page.evaluate(async phone=>{ const steps=[], look=()=>{ const el=phone?document.querySelector('.phone-card.veil'):A52Board.stops[0].first; steps.push({u:A52Board.u,covered:document.documentElement.hasAttribute('data-covered'),began:{light:story.light(el),clip:el.style.clipPath,over:!!((phone?document.querySelector('.phone-window'):A52Board.stops[0].box).compareDocumentPosition(el)&4),drawn:(el.querySelector?.('canvas')??el).width}}); };
    scrollTo({top:0,behavior:'instant'}); await motionClock.flush(); const took=await story.until(()=>A52Board.u<=A52Hero.start()+1e-9,{by:2,most:6000,each:look}); return took===null?null:steps; },isPhone(width));
  assert.ok(seen && seen.length>10); const under=seen.filter(s=>s.covered);
  assert.ok(under.length>8 && under.some(s=>s.u<-.3),'the board is seen on the way up: '+under.map(s=>s.u.toFixed(2))); under.forEach(s=>began(s,s.u.toFixed(3),isPhone(width)));
  await page.evaluate(()=>{for(let i=0;i<4;i++) motionClock.step(17);});
  assert.deepEqual(await scene(page,0),{mode:'ready',state:'tabs',time:0},'out of sight the first scene begins again');
  // The scenes that come first on the way down stand ready at their beginning; the others stand as they were left.
  const size=isPhone(width)?'phone':'desk', ready=isPhone(width)?1:2, states=id=>Object.keys(story.windows[size][id]??{'':0});
  assert.deepEqual(await page.evaluate(n=>A52Board.stops.slice(0,n).map(({name,scene})=>[name,scene.mode,scene.changes?.names[scene.state]??'']),stops.length),stops.map(([id],i)=>i<ready?[id,'ready',states(id)[0]]:[id,'rest',states(id).at(-1)]),'every scene at the top');
  assert.deepEqual(await page.evaluate(()=>[scrollY,document.documentElement.hasAttribute('data-covered'),Number(getComputedStyle(hero).opacity)]),[0,false,1]);
}

// Between two stops one thing becomes another in cells. On the way there are cells, at both ends there are none, and the
// way back is the way there. What counts is what the page itself has drawn, not a picture asked for by the check.
async function flights(page,width,height) {
  const phone=isPhone(width);
  await page.evaluate(()=>story.watch(true));
  const cells=()=>page.evaluate(()=>story.cells());
  if(phone) return chapters(page,height,cells);
  // The flights are worked out while the page is quiet; the pictures they read have to be loaded for that.
  await page.waitForFunction(()=>{ motionClock.idle(); return A52Board.links.every(l=>l.flight!==undefined); },null,{polling:50});
  assert.deepEqual(await page.evaluate(()=>A52Board.links.map(l=>[l.a??null,l.b??null,(l.flight?.n??0)>200])),[...Array(8).keys()].map(i=>[i,i+1,true]).concat([[null,null,true]]),'every flight has its cells');
  const pin=await page.locator('#passage').evaluate(el=>el.offsetHeight-innerHeight), at=async u=>{
    const y=Math.round(pin+(story.scroll(u,false)-story.PIN)*height);
    const [there,look]=await page.evaluate(async y=>{ scrollTo({top:y,behavior:'instant'}); await motionClock.flush(); let was; const took=await story.until(()=>{ const now=A52Board.u===was; was=A52Board.u; return now && !(A52Board.u%1===0); },{by:50,most:6000}); return [took===null?null:A52Board.u,story.cells()]; },y);
    assert.notEqual(there,null); near(there,u,.5/.6/height,'the camera stands on the way at'); return look;     // Half a pixel of a scroll position, on the shortest way of .6 of a screen.
  };
  const go=async i=>{ await travel(page,i,{by:50}); await page.evaluate(async()=>{ for(let t=0;t<450;t+=50) { motionClock.step(50); await motionClock.settled(); } });
    if(i<stops.length) { const left=await page.evaluate(i=>[...A52Board.stops[i].section.querySelectorAll('.forming')].filter(el=>el.style.opacity!=='' && Number(el.style.opacity)<1).length,i); assert.equal(left,0,i+' stands whole'); }
    assert.equal((await cells()).lit,await wall(page,i),i+' stands without cells of the way'); };
  for(let i=0;i<END;i++) {
    if(i===WHOLE-1) continue;                   // The pull-back is the camera's alone; it is looked at below.
    await go(i+1); await go(i);
    // A camera that turns round on the way passes the same pictures again: they depend on where it is, and on nothing else.
    const there=[]; for(const f of [.35,.6]) there.push(await at(i+f)); await at(i+.75);
    for(const f of [.6,.35]) { const again=await at(i+f), way=there.pop(); assert.ok(way.lit>60,i+f+' cells on the way: '+way.lit); assert.deepEqual([again.lit,again.sum],[way.lit,way.sum],i+f+' looks the same on the way back'); }
    // Once it has arrived the scene there has begun, and the way back starts from what it shows by then.
    await go(i+1); assert.ok((await at(i+.5)).lit>60,i+' cells on the way back');
  }
  await go(WHOLE-1); assert.equal((await at(WHOLE-.5)).lit,0,'the camera pulls back without cells');
  // Coming back up a stop stands as its scene left it. A click plays it again.
  await go(3); await go(2);
  assert.deepEqual(await scene(page,2).then(s=>[s.mode,s.state]),['held','next'],'the answered page stands as it was left');
  await page.mouse.click(...await page.evaluate(()=>{const r=A52Board.stops[2].section.getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2];}));
  assert.deepEqual(await scene(page,2).then(s=>[s.mode,s.state]),['play','open'],'a click plays it again from its beginning');
}
// The sandbox's wall is made of cells that stay.
const wall = async (page,i) => stops[i]?.[0]==='sandbox' ? page.evaluate(()=>story.cells().lit) : 0;

// The phone's window goes from one chapter to the next by its own clock. Halfway is halfway, there and back.
async function chapters(page,height,cells) {
  const kinds=['slide','cells','same','camera','cells','cells','rise','cells','cells'], times={cells:1050,slide:680,same:260,camera:680,rise:680};
  const look=()=>page.evaluate(()=>{ const b=A52Board, [a,c]=[Math.floor(b.u),Math.ceil(b.u)].map(i=>b.stops[i]), moved=s=>[...new Set([...s.box.querySelectorAll('.pane > *,.pane > * > *')].map(el=>el.style.translate).filter(Boolean))].join(); return {u:b.u,lower:moved(a),upper:moved(c),light:Number(getComputedStyle(c.box).opacity),shown:b.stops.filter(s=>getComputedStyle(s.box).visibility==='visible').map(s=>s.index)}; });
  const settle_=i=>page.evaluate(async i=>{ const s=A52Board.stops[i]; return s.title ? story.until(()=>s.scene.mode==='held',{by:50,most:30000}) : 0; },i);
  assert.equal(await page.evaluate(()=>A52Board.links.length),kinds.length);
  await travel(page,0); assert.notEqual(await settle_(0),null);
  for(const [i,kind] of kinds.entries()) {
    const ms=i===8?1300:times[kind], half=async to=>{
      // Every chapter comes to rest; at the end the tide goes on.
      const runs=await page.evaluate(()=>A52Board.u)===LAST; if(!runs) await quiet(page,'chapter '+i);
      await page.evaluate(async y=>{ scrollTo({top:y,behavior:'instant'}); await motionClock.flush(); },Math.round(story.scroll(to,true)*height));
      // The first frame after a rest counts as sixteen milliseconds.
      await page.evaluate(async left=>{ motionClock.step(0); for(;left>0;left-=50) motionClock.step(Math.min(50,left)); },ms/2-(runs?0:16));
      return {...await look(),...await cells()};
    }, whole=()=>page.evaluate(async left=>{ for(;left>0;left-=50) motionClock.step(Math.min(50,left)); motionClock.step(17); await motionClock.settled(); },ms/2);
    const there=await half(i+1); await whole(); const down=await look(); assert.deepEqual([down.u,down.shown,(await cells()).lit],[i+1,[i+1],0],i+1+' is reached, alone and without cells');
    if(i<8) { assert.equal((await scene(page,i+1)).mode,'play',i+1+' begins'); assert.notEqual(await settle_(i+1),null,i+1+' ends by its own clock'); }
    const back=await half(i); await whole(); const up=await look(); assert.deepEqual([up.u,up.shown,(await cells()).lit>0],[i,[i],stops[i][0]==='sandbox'],i+' is reached again');
    assert.equal((await scene(page,i)).mode,'held',i+' stands as it was left');
    // Between two boards the camera goes back. The plan ends at its list, where there is no board: from there it slides.
    for(const [now,how] of [[there,kind],[back,i===3?'slide':kind]]) {
      near(now.u,i+.5,1e-6,'halfway'); assert.deepEqual(now.shown,[i,i+1]);
      if(how==='cells') assert.ok(now.lit>600,i+' cells on the way: '+now.lit); else assert.equal(now.lit,0,i+' has no cells');
      if(how==='slide') assert.deepEqual([now.lower,now.upper],['-89.6px','224px']); if(how==='rise') assert.equal(now.upper,'0px 280px'); if(how==='same') near(now.light,.5,1e-3);
      if(how==='camera') near(now.light,smooth(.25,.6,.5),1e-3);
    }
    await travel(page,i+1); if(i<8) assert.notEqual(await settle_(i+1),null,i+1+' ends again');
  }
}

// The camera pulls back, the window closes around the whole board and empties into the lettering.
async function ending(page,width,height) {
  const phone=isPhone(width), ident=page.locator('#ident'), over=phone?LAST:END;
  const things=()=>page.evaluate(()=>A52Board.stops.filter(s=>s.photo).map(({box,photo})=>[box,photo].map(el=>[story.light(el),...story.box(el)])));
  const tide=()=>page.evaluate(()=>{ const c=document.querySelector('#end .tide canvas'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let sum=0; for(let i=0;i<d.length;i+=4) sum=(sum*31+d[i]+d[i+3])%4294967291; return [c.width*c.height>1000,sum]; });
  const stay=WHOLE-1;                          // The last stop.
  const played=async()=>assert.notEqual(await page.evaluate(i=>story.until(()=>A52Board.stops[i].scene.mode==='held',{by:50,most:30000}),stay),null,'the last stop ends by its own clock');
  if(!phone) {
    await travel(page,WHOLE); await quiet(page,'the whole board');
    const seen=await things(), frame=await page.locator('#chrome').boundingBox(); assert.equal(seen.length,9);
    seen.forEach(([[live],[light,left,top,right,bottom]],index)=>{
      // Each stop stands there once, as its picture. The page is published where it was answered: that place has one, not two.
      assert.deepEqual([live,light],index===2?[0,0]:[0,1],stops[index][0]+' stands there once'); if(index===2) return;
      assert.ok(left>=frame.x && right<=frame.x+frame.width && top>=frame.y+60 && bottom<=frame.y+frame.height,'the whole board stands in the window: '+index);
    });
  } else { await travel(page,stay); await played(); }
  // The lettering waits for the camera: on a desk until it has arrived, on a phone until a little over half of the way.
  const from=phone?stay:WHOLE, watch=async(to,done)=>{
    const steps=await page.evaluate(async([y,to,gone])=>{ const steps=[], look=()=>steps.push([A52Board.u,document.getElementById('ident').classList.contains('pre')]); scrollTo({top:y,behavior:'instant'}); await motionClock.flush(); look();
      const took=await story.until(()=>gone===null?A52Board.u===to:steps.at(-1)[1]===gone,{most:9000,each:look}); return took===null?null:steps; },[Math.round(story.scroll(to,phone)*height),to,done]);
    assert.ok(steps && steps.length>5,'the way to '+to); return steps;
  };
  assert.equal(await ident.evaluate(el=>el.classList.contains('pre')),true,'the lettering waits');
  const down=await watch(over,false), [end,open]=[down.pop(),down];
  assert.ok(open.every(([u,pre])=>pre && (phone?u-from<=.55:u<over)) && (phone?end[0]-from>.55 && end[0]-from<.63:end[0]===over),'the lettering begins when the window is reached: '+[open.at(-1),end]);
  await letters(page,phone);
  if(!phone) assert.ok((await things()).every(([a,b])=>a[0]===0 && b[0]===0),'the board is empty');
  assert.equal((await page.evaluate(()=>story.cells())).lit,0,'every cell has come to rest');
  // Only the tide goes on: it is what asks for the one frame that is left.
  assert.equal(await page.evaluate(()=>motionClock.pending()),1,'one thing runs'); const [some,one]=await tide(); await page.evaluate(async()=>{for(let i=0;i<30;i++) motionClock.step(17);}); const [,two]=await tide(); assert.ok(some && one!==two,'and that is the tide');
  // Going back empties the lettering again, within the last third of the way, and fills the board. Then all is still.
  const up=await watch(from,null); assert.ok(up.every(([u,pre])=>pre===(u-from<.3)),'the lettering goes on the way back: '+up.find(([u,pre])=>pre!==(u-from<.3)));
  await quiet(page,'the page behind the end'); const [,away]=await tide(); await step(page,500); assert.equal((await tide())[1],away,'the tide sleeps when it is left');
  if(!phone) assert.ok((await things()).every(([[live],[light]],i)=>live===0 && light===(i===2?0:1)),'the board is full again');
  await travel(page,5); await quiet(page,'a stop that has played');
  // Reached again, the lettering is written again.
  await travel(page,from); if(phone) await played(); await watch(over,false); await pose(page,0);
}
// The lettering: every face takes its time, an eighteenth after the other, and the A lands.
async function pose(page,ms) {
  const state=await page.locator('#ident').evaluate(el=>({landing:el.querySelector('.gl').style.transform,
    faces:[...el.querySelectorAll('.gl')].flatMap((g,i)=>[...g.querySelectorAll('.fc')].map((face,j)=>{
      const strand=el.querySelectorAll('.st[data-g="'+i+'"]')[j], cut=document.querySelector(strand.getAttribute('mask').slice(4,-1)+' .cut');
      return {i,tone:Number(face.dataset.tone),opacity:Number(face.style.opacity),strands:strand.style.display,width:Number(cut.getAttribute('stroke-width')),k:Number(cut.dataset.k)};
    }))}));
  near(parseFloat(state.landing.slice(11)),(1-smooth(0,700,ms))*-26,1e-4,'the A lands at '+ms); assert.equal(state.faces.length,18);
  for(const f of state.faces) {
    const u=(ms-f.i*150-(f.tone?90+f.tone*45:0))/620;
    near(f.opacity,smooth(.76,1,u),1e-5,'a face at '+ms); assert.equal(f.strands,u>0 && u<1?'inline':'none');
    if(u>0 && u<1) near(f.width,Math.max(0,2*(f.k*9-.9-8.9*Math.pow(smooth(0,1,u),1.25))),.0051,'a strand at '+ms);     // Written with two decimals.
  }
}
async function letters(page,phone) {
  await pose(page,0); let elapsed=0;
  for(const ms of [150,540,700,1200,2299,2300]) { await step(page,ms-elapsed); elapsed=ms; await pose(page,ms); }
  // It is written once: the pointer does not begin it again, and it stays.
  await page.locator('#ident').dispatchEvent('pointerenter'); await step(page,540); await pose(page,2300);
  // The steps above are long ones, and a frame moves the phone's window by fifty milliseconds at the most.
  if(phone) assert.notEqual(await page.evaluate(end=>story.until(()=>A52Board.u===end,{most:1300}),LAST),null,'the last window arrives');
}

// Record shader inputs independently of GPU performance.
async function motion(browser,url) {
  const page = await browser.newPage({deviceScaleFactor:2});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(installClock); await page.addInitScript(installStory);
  await page.addInitScript(()=>{window.poses={};});
  await page.route('**/engine.js',route=>route.fulfill({contentType:'text/javascript',body:`
    window.poses ??= {};
    window.A52Engine = (canvas,options) => ({layout:{...options},resize(w,h){canvas.width=w;canvas.height=h;},setPalette(){},
      palettes(){return [{name:'verdant',css:['rgb(0,200,130)','rgb(10,100,240)','rgb(100,10,250)']}]},
      render(p,env){poses[canvas.id]={p,...env,layout:this.layout}; return {ui:p>.6?0:1};}});
  `}));
  await page.route('**/hero-e-glass.js',route=>route.fulfill({contentType:'text/javascript',body:`
    window.A52Glass = canvas => ({load:async()=>{},size(w,h){canvas.width=w;canvas.height=h;},draw(s){ poses.glass={...s,turn:[...s.turn],from:[...s.from]}; }});
  `}));
  try {
    for (const [width,height] of [[1440,900],[1024,768],[390,844]]) {
      // A page that becomes narrow loads itself again as the phone's: the size is set while none is open.
      await page.goto('about:blank'); await page.setViewportSize({width,height});
      await page.goto(url);
      await page.waitForFunction(()=>window.A52Board && A52Hero.COVER===-.6,null,{polling:50});
      await page.evaluate(async()=>{ scrollTo(0,0); await document.fonts.ready; });
      await settle(page);
      for(const [name,part] of [['passage',passage],['flakes',fizz],['header mark',headerMark],['scenes',board],['way home',home],['flights',flights],['ending',ending]]) { const from=Date.now(); await part(page,width,height); said(width+' '+name,from); }
      await page.evaluate(()=>scrollTo(0,0));
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.waitForFunction(()=>document.documentElement.classList.contains('flat'),null,{polling:50})
        .catch(async()=>{ throw Error(errors.join(' | ')+width+' reduced motion: '+await page.evaluate(()=>[document.documentElement.className,document.readyState,!!window.A52Board,matchMedia('(prefers-reduced-motion: reduce)').matches].join(' '))); });
      assert.equal(await page.locator('#gl').isVisible(),false);
      const [wide,below]=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight-document.body.offsetHeight]);
      assert.ok(wide<=width,width+' without motion the page is as wide as the screen: '+wide); near(below,0,1,'without motion the page ends with its content');   // Both are whole numbers.
      assert.deepEqual(await page.evaluate(()=>{ poses.glass=null; for(let i=0;i<30;i++) motionClock.step(17); return [poses.glass,motionClock.pending()]; }),[null,0],'without motion the glass is asked for nothing');
      await page.emulateMedia({reducedMotion:'no-preference'});
      await page.waitForFunction(()=>window.A52Board && !document.documentElement.classList.contains('flat'),null,{polling:50});
    }
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
}

exercise(motion).catch(error=>{console.error(error);process.exitCode=1;});
