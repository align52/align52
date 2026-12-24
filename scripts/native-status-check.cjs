// “Terminals first”. One disposable host, a fixture agent, and a synthetic audio stream.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync,spawnSync,spawn} = require('node:child_process');
const {launch, DEBUG, sleep, root} = require('./app-driver.cjs');
const {temporaryFolder} = require('./test-folder.cjs');
async function check() {
  const tmp = temporaryFolder();
  const ax = path.join(tmp,'status-item');
  execFileSync('swiftc',[path.join(__dirname,'fixtures/status-item.swift'),'-o',ax]);
  const transcript = path.join(tmp,'says');
  fs.writeFileSync(transcript,'Record a cue');
  const app = await launch({exe:DEBUG,fixture:true,active:true,fixtureWindowOnly:true,prefs:{setup_hidden:true,talk_key:{control:true,alt:true,shift:true,meta:false,code:'KeyV'}},
    env:{ALIGN52_SPEECH_MODEL:transcript,ALIGN52_SPEECH_EXE:path.join(root,'host/scripts/speech-engine-fixture.py'),SPEECH_FIXTURE_SAYS:transcript,SPEECH_FIXTURE_LOG:path.join(tmp,'tone.log')}});
  const read = (...args) => spawnSync(ax,[String(app.pid),DEBUG,...args],{encoding:'utf8',timeout:8000});
  const display = read('display').stdout.trim();
  assert(['awake','asleep','locked'].includes(display));
  let peer;
  async function background() {
    if(display !== 'awake') { app.send('where behind'); return; }
    app.send('where system');
    peer?.kill();
    peer=spawn(ax,[String(app.pid),DEBUG,'peer'],{stdio:'ignore',env:{...process.env,HOME:tmp,CFFIXED_USER_HOME:tmp}});
    for(let i=0;i<40;i++) {
      if(read('peer-front',String(peer.pid)).status===0) return;
      await sleep(100);
    }
    throw Error('The foreground fixture did not receive the keyboard');
  }
  function talk(down) {
    const command=down?'talk-down':'talk-up';
    if(display==='awake') assert.equal(read(command,String(peer.pid)).status,0,'The foreground fixture must own the key');
    else app.send(command);
  }
  const status = async (matches) => {
    let state;
    for(let i=0;i<90;i++) {
      state = await app.state();
      assert(state.windows.includes('workspace') && state.windows.every(w=>['workspace','new-session'].includes(w)));
      if(matches(state.status)) return state.status;
      await sleep(100);
    }
    throw Error('Status did not arrive: '+JSON.stringify(state));
  };
  const out = process.env.ALIGN52_STATUS_EVIDENCE;
  const frames=[], captions=[];
  let rolling=false,film;
  async function captureFrames() {
    while(rolling) {
      const file=path.join(tmp,String(frames.length).padStart(5,'0')+'.png');
      const time=Date.now();
      await app.snapshot('workspace',file);
      frames.push({file,time});
      await sleep(200);
    }
  }
  async function record(name) {
    const state = await app.state();
    const axRead = read('read');
    console.log(name,JSON.stringify({windows:state.windows,status:state.status,ax:axRead.stdout.trim(),axExit:axRead.status}));
    if(out) {
      const detail=state.status.error || (name==='waiting' ? state.status.prompts[0]?.label : null);
      captions.push({time:Date.now(),text:[name, 'Accessibility read '+axRead.stdout.trim().split(' Align52')[0],detail].filter(Boolean).join(' — ')});
      await app.snapshot('workspace',path.join(out,name+'.png'));
    }
    return axRead;
  }
  try {
    if(out) { fs.mkdirSync(out,{recursive:true}); rolling=true; film=captureFrames(); film.catch(()=>{}); }
    console.log('Display',display);
    await app.prepare();
    await status(s=>s.description==='Align52');
    await record('rest');
    const project=await app.ask('workspace','__ws.ui.view');
    fs.writeFileSync(path.join(app.project,'waiting.steps'),'event:ready\nevent:turn_started\nask:Which cue starts the timer?\nevent:turn_finished:Cue checked\n');
    const task=await app.ask('workspace','__ws.uuid7()');
    await background();
    await app.rpc('thought.capture',{id:task,project_id:project,agent:'fixture',source:'typed',text:'script:waiting.steps',strokes:[]});
    const waiting=await status(s=>s.prompts.length===1);
    const prompt=waiting.prompts[0];
    assert.match(prompt.label,/fixture.*Tea card.*Which cue starts the timer/i);
    const access=await record('waiting');
    await app.ask('workspace',"(__ws.command('new-terminal'),1)");
    assert(await app.until('workspace',"__ws.current()?.id !== '"+prompt.terminal+"'",'true'));
    const selected=read('choose','Which cue starts the timer?');
    console.log('AX selection',selected.status,selected.stdout.trim(),selected.stderr.trim());
    assert.equal(selected.status,0,selected.stderr);
    app.send('where system');
    assert(await app.until('workspace',"__ws.current()?.id",prompt.terminal));
    const caret=await app.until('workspace',"document.activeElement === __ws.engines.get(__ws.current()?.id)?.term.textarea",'true');
    console.log('caret',await app.ask('workspace',"({tag:document.activeElement?.outerHTML.slice(0,180),sheet:__ws.ui.sheet,active:__ws.ui.active})"));
    if(display==='awake') {
      assert.equal(read('host-front').status,0,'Choosing the terminal must bring Align52 forward');
      assert(caret);
    }
    await record('terminal');
    app.send('affirm');
    await status(s=>!s.prompts.length);
    // Keep the real capture path, replacing only the microphone, model and transcription process.
    await app.ask('workspace',"(__speech.talk.source='tone',__ws.open({kind:'settings',at:'voice'}),true)");
    await app.until('workspace',"document.querySelector('.set-pane')?.innerText",'Ready',5);
    await background();
    app.send('where behind'); app.send('capture');
    assert(await app.until('workspace',"!!document.querySelector('.pane.focus .new-composer textarea')",'true'));
    assert(await app.until('workspace',"(__speech.talk.source='tone')",'tone'));
    await background();
    talk(true);
    let recording;
    try {
      await status(s=>s.description==='Align52 recording' && s.level>0);
      recording=await record('recording');
    } finally { talk(false); }
    await status(s=>s.description==='Align52');
    assert(await app.until('workspace',"document.querySelector('.pane.focus .new-composer textarea')?.value",'Record a cue'));
    await record('draft');
    await app.rpc('put',{c:'prefs',id:'speech_by',patch:{server:'http://127.0.0.1:1',model:'fixture'}});
    app.send('talk-down');
    await status(s=>s.level>0);
    app.send('talk-up');
    assert(await app.until('workspace',"document.querySelector('.speech-failure span')?.textContent",'Align52 could not reach the speech service.'));
    assert.equal(access.status,0,'Accessibility must expose the waiting status item');
    assert.match(access.stdout,/terminal waits/);
    assert.equal(selected.status,0,'Accessibility must choose the waiting terminal');
    if(display!=='awake') console.log('System keyboard focus and display footage require an awake, unlocked display.');
    assert.match(recording.stdout,/recording/);
  } finally {
    peer?.kill();
    rolling=false;
    try {
      if(film) {
        await film;
        const list=path.join(tmp,'frames.txt');
        fs.writeFileSync(list,frames.map(({file,time},i)=>"file '"+file+"'\nduration "+((frames[i+1]?.time??Date.now())-time)/1000+"\n").join(''));
        // The locked display permits WebView pictures and AX reads. Keep the observed status as a subtitle track.
        const subtitle=path.join(tmp,'status.srt');
        const stamp=t=>new Date(Math.max(0,t-frames[0].time)).toISOString().slice(11,23).replace('.',',');
        fs.writeFileSync(subtitle,captions.map((c,i)=>(i+1)+'\n'+stamp(c.time)+' --> '+stamp(captions[i+1]?.time??Date.now())+'\n'+c.text+'\n').join('\n'));
        execFileSync('ffmpeg',['-loglevel','error','-y','-f','concat','-safe','0','-i',list,'-i',subtitle,'-map','0:v','-map','1:s','-vf','scale=960:-2,fps=8','-pix_fmt','yuv420p','-crf','24','-c:s','mov_text','-metadata:s:s:0','title=Fixture status','-disposition:s:0','default','-movflags','+faststart',path.join(out,'zN-native.mp4')]);
      }
    } finally {await app.quit();}
  }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
