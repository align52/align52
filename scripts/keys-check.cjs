// Port of the approved sheet's ink measurement. Work in CSS pixels, in the engine
// drawing the letters. A zero-height inline box locates the actual font baseline.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { open, serve, workspaceReady } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { pageService } = require('./page-service.cjs');
const { boardUsage } = require('./fixtures/twelve-pages.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { baseRecords, sampleSandbox, fixtureHostInit } = require('./remote-r6-check.cjs');
const root = path.resolve(__dirname,'..');
const pictures = process.argv.includes('--pictures') && path.join(root,'docs/build/keys-pictures');
const joinPictures = process.argv.includes('--join-pictures') && path.join(root,'docs/build/join-4-pictures');
const joinScreens = ['settings-agents','settings-environment-agents','new-session-environment'];
const { ENV_DEVBOX, LOCAL_TARGET } = require('./remote-r3-check.cjs');
const { addChoices } = require('./session-choices-check.cjs');
const sections = ['general','agents','environments','appearance','voice'];
const themes = ['graphite','black','slate','umber'];
const now = Date.UTC(2028,2,19,16,40);
const sizes = [1180,720];
const resizeOnly = process.argv.includes('--resize-only');

function measure() {
  const cv = document.createElement('canvas').getContext('2d');
  const offsets = new Map(), bearings=new Map();
  // WebKit returns the full advance as the horizontal 'actual' bounds. Read the
  // glyphs' alpha at 8x; the DOM range supplies the advance and starting point.
  const raster=document.createElement('canvas'), ctx=raster.getContext('2d',{willReadFrequently:true});
  function sides(font, text, advance) {
    const key=font+'|'+text;
    if(!bearings.has(key)) {
      raster.width=Math.ceil((advance+8)*8); raster.height=192;
      ctx.scale(8,8);ctx.font=font;ctx.fillText(text,4,18);
      const data=ctx.getImageData(0,0,raster.width,raster.height).data;
      let left=raster.width,right=0;
      for(let x=0;x<raster.width;x++) for(let y=0;y<raster.height;y++) if(data[4*(y*raster.width+x)+3]>=32) {
        left=Math.min(left,x);right=x+1;break;
      }
      bearings.set(key,[left/8-4,right/8-4]);
    }
    return bearings.get(key);
  }
  function baseline(cs) {
    const font = cs.font;
    if (!offsets.has(font)) {
      const probe = document.createElement('span'), marker = document.createElement('i');
      probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;white-space:nowrap';
      probe.style.font = font;
      marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      probe.append('H',marker); document.body.append(probe);
      const range = document.createRange(); range.selectNode(probe.firstChild);
      offsets.set(font,marker.getBoundingClientRect().top-range.getBoundingClientRect().top);
      probe.remove();
    }
    return offsets.get(font);
  }
  function letters(node) {
    const range = document.createRange(), text = node.textContent.trim();
    if (!text) return;
    const start = node.textContent.indexOf(text);
    range.setStart(node,start); range.setEnd(node,start+text.length);
    const box = range.getBoundingClientRect();
    if (!box.width) return;
    const style = getComputedStyle(node.parentElement);
    cv.font = style.fontStyle+' '+style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
    let shown=text;
    const container=node.parentElement;
    if(style.textOverflow==='ellipsis' && container.clientWidth < box.width-.5) {
      let lo=0, hi=text.length;
      while(lo<hi) {const mid=Math.ceil((lo+hi)/2); if(cv.measureText(text.slice(0,mid)+'…').width<=container.clientWidth) lo=mid; else hi=mid-1;}
      shown=text.slice(0,lo)+'…';
    }
    const ink = cv.measureText(shown), cap = cv.measureText('H'), base = box.top+baseline(style);
    const [left,right]=sides(cv.font,shown,ink.width);
    return {left:box.left+left,right:box.left+right,
      top:base-cap.actualBoundingBoxAscent,bottom:base, label:text};
  }
  function glyph(svg) {
    const points = [];
    for (const shape of svg.querySelectorAll('path,circle,rect,line,polyline,polygon,ellipse,image,text,use')) {
      if (shape.closest('defs') || !shape.getScreenCTM()) continue;
      const style = getComputedStyle(shape);
      if (style.display==='none' || style.visibility==='hidden') continue;
      const bb = shape.getBBox(), half = style.stroke==='none' ? 0 : parseFloat(style.strokeWidth)/2;
      if (shape.localName === 'circle' || shape.localName === 'ellipse') {
        const m=shape.getScreenCTM(), c=new DOMPoint(bb.x+bb.width/2,bb.y+bb.height/2).matrixTransform(m);
        const rx=bb.width/2+half, ry=bb.height/2+half, dx=Math.hypot(m.a*rx,m.c*ry), dy=Math.hypot(m.b*rx,m.d*ry);
        points.push({x:c.x-dx,y:c.y-dy},{x:c.x+dx,y:c.y+dy}); continue;
      }
      for (const x of [bb.x-half,bb.x+bb.width+half]) for (const y of [bb.y-half,bb.y+bb.height+half])
        points.push(new DOMPoint(x,y).matrixTransform(shape.getScreenCTM()));
    }
    if (!points.length) return;
    return {left:Math.min(...points.map(p=>p.x)),right:Math.max(...points.map(p=>p.x)),
      top:Math.min(...points.map(p=>p.y)),bottom:Math.max(...points.map(p=>p.y)),label:svg.getAttribute('class') || 'glyph'};
  }
  function collect(el, parts) {
    for (const n of el.childNodes) {
      if (n.nodeType===3) { const i=letters(n); if(i) parts.push(i); continue; }
      if (!(n instanceof Element)) continue;
      const cs=getComputedStyle(n), r=n.getBoundingClientRect();
      if (cs.display==='none'||cs.visibility==='hidden'||cs.position==='absolute'||!r.width) continue;
      if (n instanceof SVGSVGElement) { const i=glyph(n); if(i) parts.push(i); }
      else if(n.localName==='img'||!n.childNodes.length) parts.push({left:r.left,right:r.right,top:r.top,bottom:r.bottom,label:n.localName});
      else collect(n,parts);
    }
  }
  const rows=[];
  const surface=document.querySelector('[popover]:popover-open') ?? document.querySelector('dialog[open],.popup-layer:not([inert]) .sheet') ?? document;
  for (const key of surface.querySelectorAll('.kit-key')) {
    if(key.closest('[inert], [hidden], [aria-hidden=true]') || !key.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
    const r=key.getBoundingClientRect();
    if(!r.width || r.right<0 || r.left>=innerWidth || r.top>=innerHeight || r.bottom<0) continue;
    const parts=[]; collect(key,parts); parts.sort((a,b)=>a.left-b.left);
    if(!parts.length) continue;
    const L=parts[0].left-r.left, R=r.right-Math.max(...parts.map(p=>p.right));
    const centre=(Math.min(...parts.map(p=>p.top))+Math.max(...parts.map(p=>p.bottom))-r.top-r.bottom)/2;
    const gaps=parts.slice(1).map((p,i)=>p.left-parts[i].right);
    const square=key.hasAttribute('data-square');
    const label=key.getAttribute('aria-label')||key.textContent.trim();
    const errors=[];
    if(Math.abs(L-R)>.75) errors.push('insets');
    if(Math.abs(centre)>.5) errors.push('centre');
    // A card's tray fits three whole keys to its card, so its keys are the one narrower kind: 8 px beside a faced key's ink, 6 px beside a quiet one's.
    const inset=key.matches('.session-sheet .surface-chip') ? 6 : key.closest('.pb-selection[data-card]') ? (key.getAttribute('data-rank')==='quiet' ? 6 : 8) : 10;
    if(!square && (Math.abs(L+R-2*inset)>.6 || Math.min(L,R)<inset-.75 || Math.max(L,R)>inset+.75)) errors.push('width');
    // The last gap in the only flexible chip grows to meet the right edge.
    if(key.matches('.session-sheet .surface-chip:has(.machine)')) {
      if(gaps.at(-1)>6) gaps.pop();
      // The place chip has two fonts. Every box must share the key's centre,
      // even when one mark determines both extremes of the measured ink.
      for (const selector of ['.machine','.env-mark','.choice-name',':scope > .i']) {
        const part=key.querySelector(selector).getBoundingClientRect();
        if(Math.abs(part.top+part.bottom-r.top-r.bottom)>.1) errors.push('centre '+selector);
      }
    }
    if(gaps.some(g=>Math.abs(g-6)>.75)) errors.push('gap');
    rows.push({label,cls:key.className,L,R,centre,gaps,square,errors});
  }
  const selected = surface.querySelector('.row.sel:has(.selected-agent)');
  if (selected && selected.getBoundingClientRect().right > 0) {
    const mark = glyph(selected.querySelector('.ring-o'));
    const label = selected.querySelector('.task') || selected.querySelector('.lbl');
    const text = document.createTreeWalker(label,NodeFilter.SHOW_TEXT).nextNode();
    const word = text && letters(text);
    if (word && mark) {
      const left = mark.left-selected.getBoundingClientRect().left, gap = word.left-mark.right;
      if (Math.abs(left-8)>.75 || Math.abs(gap-8)>.75) throw Error('Sidebar mark insets '+left+', '+gap);
    }
  }
  return rows;
}

async function resizeHead(page, width) {
  // Read the very first layout at the new viewport size, before paint.
  // A later screenshot or a pair of animation frames can miss a clipped key.
  await page.evaluate(width => {
    window.firstQuestion = null;
    const observer = new ResizeObserver(() => {
      if (innerWidth !== width) return;
      observer.disconnect();
      const key = document.querySelector('.bar .asks-line');
      const label = key.querySelector('.what');
      const words = label.textContent.replace(/…$/, '');
      window.firstQuestion = {
        visible:label.clientWidth > 0,
        whole:label.title.startsWith(words) && (!words || !label.title[words.length] || /\s/.test(label.title[words.length])),
        overflow:[key,...key.children].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className),
      };
    });
    observer.observe(document.documentElement);
  },width);
  await page.setViewportSize({width,height:760});
  await page.waitForFunction(()=>window.firstQuestion);
  assert.deepEqual(await page.evaluate(()=>window.firstQuestion),
    {visible:true,whole:true,overflow:[]},'first question frame at '+width);

  // The viewport can change before the workspace folds the sidebar and
  // before the head gives up the path, then the machine name.
  await page.waitForFunction(width => {
    const visible = selector => !!document.querySelector(selector)?.getBoundingClientRect().width;
    return innerWidth === width && visible('.side') === (width !== 720) &&
      visible('.project-label .path') === (width === 1180) &&
      visible('.project-label .machine-name') === (width !== 720) &&
      visible('.bar .asks-line .what');
  },width);
}

async function checkHead(page, width) {
  fs.mkdirSync(path.join(root,'output/shots'),{recursive:true});
  await page.locator('.bar').screenshot({path:path.join(root,'output/shots','keys-head-'+width+'.png')});
  const head = await page.locator('.bar').evaluate(bar => {
    const find = selector => bar.querySelector(selector);
    const visible = selector => !!find(selector).getBoundingClientRect().width;
    const question = find('.asks-line .what');
    const words = question.textContent.replace(/…$/, '');
    return {
      mark:visible('.project-label .env-mark'), machine:visible('.project-label .machine-name'),
      path:visible('.project-label .path') ? find('.project-label .path').innerText : '',
      asks:['.ring-o','b','.what','.more','kbd'].every(part=>visible('.asks-line '+part)),
      whole:question.title.startsWith(words) && (!words || !question.title[words.length] || /\s/.test(question.title[words.length])),
      overflow:[...bar.querySelectorAll('.project-label,.asks-line,.asks-line > *')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className),
    };
  });
  assert.ok(head.mark && head.asks && head.whole, width+'px '+JSON.stringify(head));
  assert.deepEqual(head.overflow,[]);
  assert.equal(head.machine,width!==720,'machine name gives way after the path at '+width);
  if (width===1180) assert.match(head.path,/^(?:…|~\/projects)\/cuegrid$/);
  else assert.equal(head.path,'');
}

async function matrix(engine, url, core, project, options) {
  const browser = options.endpoint ? await chromium.connectOverCDP(options.endpoint) : await engine.launch({headless:true});
  const rows=[];
  async function capture(page, name, theme, width, scale) {
    await page.evaluate(async()=>{ await document.fonts.ready; await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))); });
    const measured = await page.evaluate(measure);
    rows.push(...measured.map(row=>({...row,screen:name,width,scale,theme})));
    if (joinPictures && engine === webkit && scale === 1 && joinScreens.includes(name)) {
      fs.mkdirSync(joinPictures, {recursive:true});
      await page.screenshot({path:path.join(joinPictures,[theme,width,name].join('-')+'.png'),animations:'disabled'});
    }
    if (pictures && engine===webkit) {
      fs.mkdirSync(pictures,{recursive:true});
      const dest=path.join(pictures,[theme,width,name].join('-'));
      if(scale===1) await page.screenshot({path:dest+'.png',animations:'disabled'});
      if(theme==='graphite' && width===1180 && ['new-session','board','settings-appearance','workspace','page','statistics'].includes(name)) {
        const crops = {
          'new-session':[['commit','#session-sheet footer [data-rank=primary]'],['raised','#session-sheet .kit-destination .surface-chip'],['quiet','#session-sheet footer [data-rank=quiet]']],
          board:[['tool','.kit-rail button[aria-pressed=true]']],
          'settings-appearance':[['segment','.choice:not(.compact) .seg [aria-checked=true]']],
          workspace:[['question-key','.asks-line'],['square','.bar .ib:visible']],
          page:[['run-key','.kit-pane-actions [data-run-hint]']],
          statistics:[['arrow','.st-nav button']],
        };
        for(const [kind,selector] of crops[name]) {
          const key=page.locator(selector).first(), box=await key.boundingBox();
          if(!box) throw Error('Missing '+kind+' key crop');
          const file=path.join(pictures,kind+'-'+scale+'x.png');
          await page.screenshot({path:file,clip:{x:Math.floor(box.x)-5,y:Math.floor(box.y)-5,width:Math.ceil(box.width)+10,height:Math.ceil(box.height)+10}});
          require('node:child_process').execFileSync('magick',[file,'-filter','point','-resize','400%',file]);
        }
      }
    }
  }
  try {
    for (const width of sizes) for(const theme of themes) {
      const full = theme==='graphite'||theme==='umber';
      for(const scale of (width===1180 && theme==='graphite' ? [1,2]:[1])) {
        const records=scene('busy',{now});
        addChoices(records, now);
        records.usage = ['claude','codex'].map((agent,i) => ({agent,plan:'Week',used:[42,31][i],limit:null,unit:'percent',resets:null}));
        records.agents.push({...records.agents[0],id:'agy',name:'Antigravity',program:'agy',supported:false,installed:true,
          choices:undefined,identity:null,version:null,signed_in:null,command_fails:'For Antigravity on this computer, agy --version exited with status 2 (permission denied).'});
        records.environments = [{id:ENV_DEVBOX,name:'devbox',hops:[{kind:'ssh',host:'devbox'}],state:'online',offline:false,generation:1}];
        records.targetAgents = {[ENV_DEVBOX]:records.agents};
        const home = records.projects.find(p => p.id === project);
        const remote = {...home, folder:'/home/sam/projects/' + home.name};
        records.targetProjects = {[ENV_DEVBOX]:[remote]};
        records.memberships = [{project, owner:LOCAL_TARGET, owner_project_id:project, members:[{target:LOCAL_TARGET,project_id:project,checkout:home.folder},
          {target:ENV_DEVBOX,project_id:project,checkout:remote.folder}]}];
        records.environmentCommands = {[ENV_DEVBOX]:{claude:'PROJECT=•••• claude'}};
        records.pageSurfaceFixture=true;
        records.prefs=records.prefs.filter(p=>p.id!=='theme');
        if(theme!=='graphite' || width===1180) records.prefs.push({id:'theme',value:theme,rev:1});
        const tree=records.layouts.find(l=>l.id===project).tree;
        tree.tree={...tree.tree.first,tabs:tree.tree.first.tabs};
        const page=await open(browser,{label:'workspace',records,url,viewport:{width,height:760},dpr:scale,fixed:now,
          projectFixture:await core.connect(),init:'if(window===top) localStorage.setItem("align52.lastProject",'+JSON.stringify(project)+')'});
        const shot=name=>capture(page,name,theme,width,scale);
        try {
          await workspaceReady(page); page.setDefaultTimeout(8000);
          await page.emulateMedia({reducedMotion:'reduce'});
          await page.evaluate(id=>__ws.show(id),project);
          await page.locator('.tab[data-id="'+records.ids.timer.terminal+'"]').first().click();
          await page.evaluate(()=>{ const q=[...__ws.records.questions.values()].find(q=>q.state==='open'); __fake.emit({do:'where',front:true,window:'workspace',place:'line',question:q.id}); });
          await page.locator('.asks-line').waitFor();
          const newSession=await page.locator('.bar .newt').boundingBox();
          assert.ok(newSession && newSession.x+newSession.width<=width,'New session fits beside the question at '+width);
          await shot('workspace');
          await checkHead(page,width);
          if (width===1180 && theme==='graphite' && scale===1) {
            // Exercise the same wider type margin as the machine-tab check.
            const wider = engine===chromium && await page.addStyleTag({content:await page.evaluate(()=>
              ['.asks-line','.project-label .path','.project-label .machine-name'].map(selector=>
                '.bar '+selector+'{font-size:'+parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)*1.05+'px}'
              ).join('\n'))});
            for (const w of [920,720,1180]) {
              await resizeHead(page,w);
              await capture(page,'resize',theme,w,scale);
              await checkHead(page,w);
            }
            if (wider) await wider.evaluate(el=>el.remove());
            if (resizeOnly) return rows.filter(r=>r.screen==='resize');
          }
          const face=await page.evaluate(()=>{
            const swatch=document.createElement('span');swatch.style.color='var(--key-face)';document.body.append(swatch);
            const canvas=document.createElement('canvas').getContext('2d');canvas.fillStyle=getComputedStyle(swatch).color;
            canvas.fillRect(0,0,1,1);swatch.remove();return [...canvas.getImageData(0,0,1,1).data].slice(0,3);
          });
          const pane={graphite:[26,26,31],black:[20,20,22],slate:[26,31,40],umber:[31,27,24]}[theme];
          assert.deepEqual(face,pane.map(c=>Math.round(c*.92+255*.08)), 'key face in '+theme);
          if(full && scale===1){
            const sidebar=page.getByRole('button',{name:'Show sidebar',exact:true});
            const reveal=await sidebar.isVisible();
            if(reveal) await sidebar.click();
            const fold=page.getByRole('button',{name:'Hide the sessions of ledger-api'});
            const selected=page.locator('.srow:has(.row.sel)').first();
            await selected.hover();
            await shot('sidebar-actions');
            await fold.click();
            await page.locator('.project-wait').filter({hasText:'2'}).waitFor();
            await shot('folded-sidebar');
            await page.getByRole('button',{name:'Show the sessions of ledger-api'}).click();
            if(reveal) await page.getByRole('button',{name:'Hide sidebar',exact:true}).click();
          }
          for(const sec of full && scale===1 ? sections:['appearance']) {
            await page.evaluate(at=>__ws.open({kind:'settings',at}),sec);
            await page.locator('#set-tab-'+sec+'[aria-selected=true]').waitFor();
            if (sec === 'agents') {
              for (const [agent,percent] of [['claude','42%'],['codex','31%']]) {
                const row = page.locator('.agent-entry[data-agent="'+agent+'"]');
                await row.locator('.agent-plan').getByText(percent,{exact:true}).waitFor();
                for (const field of ['model','effort']) {
                  const chip = row.locator('.agent-'+field+' .kit-key');
                  await chip.waitFor();
                  assert.ok((await chip.innerText()).trim(), agent+' '+field+' is labelled');
                }
              }
              const reason=page.getByText('For Antigravity on this computer, agy --version exited with status 2 (permission denied).',{exact:true});
              await reason.waitFor();
              assert.ok(await reason.evaluate(el=>{
                const text=document.createRange(); text.selectNodeContents(el);
                const name=el.closest('.agent-entry,.env-agent').querySelector('.agent-name b');
                return Math.abs(text.getBoundingClientRect().left-name.getBoundingClientRect().left)<1 &&
                  getComputedStyle(el,'::before').content==='none';
              }), 'the warning starts at the agent name without a state dot');
            }
            await shot('settings-'+sec);
            if (sec === 'environments') {
              await page.getByRole('button',{name:'Agents on devbox'}).click();
              const row=page.locator('.env-agent').filter({hasText:'Antigravity'});
              const reason=row.getByText('agy --version exited with status 2 (permission denied).',{exact:true});
              await reason.waitFor();
              assert.ok(await reason.evaluate(el=>{
                const text=document.createRange(); text.selectNodeContents(el);
                const row=el.closest('.env-agent');
                const name=row.querySelector('.agent-name').getBoundingClientRect();
                const command=row.querySelector('.agent-command').getBoundingClientRect();
                return Math.abs(text.getBoundingClientRect().left-name.left)<1 &&
                  Math.abs(el.getBoundingClientRect().right-command.right)<1 &&
                  el.getBoundingClientRect().top>=command.bottom &&
                  getComputedStyle(el,'::before').content==='none';
              }), 'the diagnostic has its own full row below the agent and command without a state dot');
              assert.equal(await page.getByLabel('Command that starts Claude Code').inputValue(),'PROJECT=•••• claude');
              await shot('settings-environment-agents');
            }
            await page.keyboard.press('Escape');
            await page.locator('.settings').waitFor({state:'detached'});
          }
          if(!full) continue;
          await page.evaluate(()=>__ws.openSessionSheet());
          await page.locator('#session-sheet').waitFor();
          await shot('new-session');
          if (scale === 1) {
            await page.locator('#session-sheet').getByRole('button',{name:'Machine and folder',exact:true}).click();
            await page.getByRole('menuitemradio',{name:/^devbox, .*cuegrid/}).click();
            const agentKey = page.getByRole('button',{name:'Agent',exact:true});
            await agentKey.click();
            assert.equal(await page.getByRole('menuitemradio',{name:'Antigravity'}).count(),0);
            await page.getByRole('menuitemradio',{name:'Claude Code'}).click();
            await shot('new-session-environment');
          }
          await page.locator('#session-sheet .kit-destination .surface-chip').first().click();
          await page.getByRole('menu').waitFor();
          const menu=page.getByRole('menu');
          assert.equal(await menu.evaluate(el=>getComputedStyle(el).borderTopLeftRadius),'12px');
          const checked=menu.locator('button[aria-checked=true]');
          assert.equal(await checked.count(),1);
          assert.equal(await checked.evaluate(el=>getComputedStyle(el).borderTopLeftRadius),'7px');
          assert.notEqual(await checked.evaluate(el=>getComputedStyle(el,'::after').content),'none');
          await shot('menu');
          await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
          await page.getByRole('tab',{name:'Project',exact:true}).first().click();
          const card=page.locator('[data-board-key="cues/timeline"] .kit-tile');
          await card.waitFor(); await card.click(); await shot('board');
          if(width===1180 && theme==='graphite' && scale===1) {
            await page.locator('.tab[aria-selected=true]').first().click({button:'right'});
            const context=page.getByRole('menu',{name:'Commands'}); await context.waitFor();
            await shot('context-menu');
            await page.keyboard.press('Escape'); await context.waitFor({state:'detached'});
          }
          await card.dblclick();
          await page.getByRole('button',{name:'Run page',exact:true}).waitFor(); await shot('page');
          if(pictures && scale===1) {
            await page.getByRole('button',{name:'Run page',exact:true}).hover();
            await shot('run-hint');
            await page.mouse.move(0,0);
          }
          if (width===720 && theme==='umber' && scale===1) {
            const run=page.getByRole('button',{name:'Run page',exact:true});
            await page.locator('.kit-key[data-asks-run]').waitFor();
            assert.equal(await run.evaluate(el=>getComputedStyle(el,'::after').opacity),'1');
            assert.equal(await run.getAttribute('title'),'The retry timeline plays when run');
            await run.click();
            await page.locator('.page-live-surface > iframe').waitFor();
            await page.getByRole('button',{name:'Return to still'}).click();
            await page.waitForFunction(()=>!document.querySelector('.kit-key[data-asks-run]'));
            const next=(await core.rpc('pages.list',{project_id:project})).pages.find(p=>p.name==='timeline');
            assert.equal(await core.rpc('device.page_run',{generation:next.generation,record:false}),true);
          }
          await page.getByRole('tab',{name:'Project',exact:true}).first().click();
          await page.locator('.pb-line .pb-find-key').click();
          await page.locator('.pb-find').waitFor();
          await shot('board-find');
          await page.keyboard.press('Escape');
          await page.locator('.pb-find').waitFor({state:'detached'});
          await page.getByRole('button',{name:'List',exact:true}).last().click();
          await page.locator('.pb-list').waitFor();
          await shot('list');
          await page.getByRole('button',{name:'Statistics',exact:true}).last().click(); await page.locator('.st-hd').waitFor(); await shot('statistics');
          assert.deepEqual(page.errors.filter(s=>!s.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
        } catch (e) {console.error(theme,width, await page.locator('body').innerText(),page.errors); throw e;} finally {await page.context().close();}
        if(!full || scale!==1) continue;
        const sandbox=sampleSandbox({name:'sandbox-666666',state:'awaiting_settle'});
        const base=baseRecords(); base.prefs.push({id:'theme',value:theme,rev:2});
        const review=await open(browser,{label:'workspace',records:base,url,viewport:{width,height:760},dpr:scale,
          init:fixtureHostInit({environments:[],sandboxes:[sandbox]})});
        try {
          await workspaceReady(review); await review.evaluate(id=>__ws.show(id),sandbox.project_id);
          await review.evaluate(()=>__r6Host.emitSandboxes());
          const sbRow = review.locator('.sb-srow > button.row').first();
          if (await sbRow.isVisible()) {
            await sbRow.click({timeout:8000});
          } else {
            await review.locator('.tabw.on .tab-key[data-tab-key="pending-sandbox"]').click({timeout:8000});
            await review.locator('.tab-notice-menu:popover-open').getByRole('button',{name:'Review sandbox diff'}).click({timeout:8000});
          }
          const keep = width === 720 ? `Keep ${sandbox.name} in main` : `Keep ${sandbox.name} changes in main`;
          await review.getByRole('button',{name:keep, exact:true}).waitFor();
          await capture(review,'sandbox',theme,width,scale);
        } finally {await review.context().close();}
      }
    }
  } finally {
    if(process.env.KEYS_REPORT) fs.writeFileSync(process.env.KEYS_REPORT+'-'+engine.name()+'.json',JSON.stringify(rows,null,2));
    await browser.close();
  }
  return rows;
}

async function main() {
  const temp=temporaryFolder(), folder=path.join(temp,'cuegrid');
  fs.mkdirSync(folder);
  const core=await pageService(temp);
  const server=await serve(path.join(root,'ui/dist'), Number(process.env.KEYS_PROXY_PORT) || 0);
  try {
    const project=scene('beside',{now}).ids.projects.cuegrid;
    await core.rpc('fixture.clock',{now});
    await core.rpc('project.add',{id:project,folder});
    await core.rpc('fixture.usage',boardUsage(project,now));
    for(const engine of (process.argv.includes('--webkit')?[webkit]:process.argv.includes('--chromium')?[chromium]:[chromium,webkit])) {
      for(const [name,source] of [['timeline','<h2>Retry timeline</h2><p>First attempt</p><script>document.body.dataset.playing="true"</script>'],['schedule','<h2>Rehearsal schedule</h2><p>Four cues in the first act</p>']]){
        await core.rpc('pages.upload',{name:name+'.html',offset:0,bytes:[...Buffer.from(source)]});
        await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:[name+'.html'],name,area:'cues',title:name==='timeline'?'Retry timeline':'Rehearsal schedule',anchors:[],pieces:[],threads:[],run_reason:name==='timeline'?'The retry timeline plays when run':null}});
      }
      const rows=await matrix(engine,server.url,core,project,{endpoint:process.env.KEYS_CDP});
      const failures=rows.filter(row=>row.errors.length);
      console.log(engine.name(),rows.length,'keys,',failures.length,'failed');
      const sheet = rows.filter(r=>r.screen.startsWith('new-session'));
      console.log(sheet.length,'New session keys,',sheet.filter(r=>r.errors.length).length,'failed');
      if (failures.length) console.log('Failures by key',failures.reduce((n,r)=>({...n,[r.cls]:(n[r.cls]||0)+1}),{}));
      assert.equal(failures.length,0,JSON.stringify(failures.slice(0,12)));
    }
    if (resizeOnly) return;
    const readTimeline=async()=>(await core.rpc('pages.list',{project_id:project})).pages.find(p=>p.name==='timeline');
    const before=await readTimeline();
    assert.equal(await core.rpc('device.page_run',{generation:before.generation,record:false}),true);
    await core.rpc('pages.upload',{name:'timeline.html',offset:0,bytes:[...Buffer.from('<script>document.title="Second timeline"</script>')]});
    await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:['timeline.html'],area:'cues',name:'timeline',anchors:[],pieces:[],threads:[],run_reason:'Play the second timeline'}});
    const after=await readTimeline();
    assert.notEqual(after.generation,before.generation);
    assert.equal(await core.rpc('device.page_run',{generation:after.generation,record:false}),false);
  } finally {await core.close(); await server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
