// The same page-role bridge as the remote window checks. No machine, Docker
// daemon or agent process is contacted. Use the normal open() with this object.
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('../remote-r4-check.cjs');
const { baseRecords, PROJ_ID, TERM_LOCAL, SESS_LOCAL, ENV_DEVBOX, ENV_UBUNTU,
  ENV_API_DEV, ENV_TEST_RUN, LOCAL_TARGET } = require('../remote-r3-check.cjs');
const { emptyBoard } = require('../motion-pages.cjs');
const id = n => '019a8b6c-7d10-7000-8000-' + String(n).padStart(12, '0');
const BENCH = id(103), LOOM = id(104);
const owner = { target: LOCAL_TARGET, project_id: PROJ_ID };

const example = 'Counts now line up from 999 to 1,000.';
const bold = line => '\x1b[1m' + line + '\x1b[22m';
const dim = line => '\x1b[2m' + line + '\x1b[22m';
const leftText = [
  '✻ ' + bold('Claude Code') + dim('  v2.1.326'), '',
  dim('> ') + bold('Line up the counts in the usage table.'), '',
  '● ' + bold('Update') + '(src/workspace/statistics.css)', dim('  ⎿  Added 2 lines'), '',
  dim('  47') + ' +  text-align: right;', dim('  48') + ' +  font-variant-numeric: tabular-nums;', '',
  '● ' + bold('Bash') + '(npm test -- statistics)', dim('  ⎿  12 passed'), '', example + '\x1b[?25l',
].join('\n');
const rightText = [
  dim('> ') + bold('Check the branch before the benchmarks.'), '',
  '● ' + bold('Bash') + '(git status -sb)', dim('  ⎿  ## main...origin/main [behind 3]'), '',
  dim('     b81d0e7  Align usage counts'), dim('     9c3e5a2  Handle short frames'),
  dim('     4f2a91c  Record benchmark times'), '',
  '● The working tree is clean.', '  Should I pull those commits first?', '', dim('> '),
].join('\n');

function host({ local, dev, bench, ubuntu, sandbox, group, lost }, config) {
  const ordinary = window.__remoteHost;
  if (lost) sessionStorage.setItem('fixture-primary',dev);
  localStorage.setItem('align52.sideWidth','252');
  if (group) localStorage.setItem('align52.projectOrder',JSON.stringify([group.owner_project_id]));
  const services = new Map();
  let rev = 100;
  window.starts = [];
  let policy = { board_level: 'mention', sandbox_network: 'providers' };
  const options = new Map();
  // Board thumbnails also run Playwright init scripts when the map returns.
  if (group && window === top) localStorage.setItem('fixture-members',JSON.stringify({ v:1, projects:[group] }));
  const change = (target,set) => {
    const push = services.get(target);
    if (push) push({t:'change',rev:++rev,sets:[set]});
    else if (target === window.__placesFixture.primary) window.__fake.push({t:'change',rev:window.__fake.nextRev(),sets:[set]});
    else throw Error('There is no subscription to this machine.');
  };
  const membership = () => {
    const map = ordinary('host.environment_projects',{});
    if (!map.projects.length) {
      const row = config.targets[local].projects.find(p=>p.kind==='folder');
      if (!row) throw Error('Choose an open project.');
      map.projects.push({project:crypto.randomUUID(),owner:local,owner_project_id:row.id,epoch:1,
        members:[{target:local,project_id:row.id,checkout:row.folder}]});
    }
    return map;
  };
  const publish = map => {
    localStorage.setItem('fixture-members',JSON.stringify(map));
    window.__fake.emit({},'project_environments_changed');
  };
  window.__placesFixture = {
    config, primary: sessionStorage.getItem('fixture-primary') ?? local, launches: [], sandboxes: [],
    // What was asked of a container runtime, each of them a process: its name, and the machine that runs it.
    asked: [],
    attach(target,push) { services.set(target,push); },
    // Each machine's looks at its agents, the updates asked of it, and what is typed into its terminals. No command
    // runs: a check says what became of an update (`agent`), or has the machine refuse it (`refuses`).
    looks: [], updates: [], typed: [],
    look(target, args, rows = config.targets[target].agents) { this.looks.push([target,args.agents ?? null,!!args.unchecked]); return rows; },
    update(target, {agent}) {
      this.updates.push([target,agent]);
      if (this.refuses) return this.refuses;
      this.agent(target,agent,row => ({update:{...row.update,run:{state:'running',from:row.version,why:null}}}));
    },
    agent(target, id, to) {
      const row = config.targets[target].agents.find(a => a.id === id);
      Object.assign(row,to(row),{rev:rev+1});
      change(target,{c:'agents',put:[row]});
    },
    // The test service only publishes records. It never spawns a shell or an agent.
    launch(target, args) {
      const {id, agent} = args;
      if (agent) window.lastCapture = args;
      const project_id = args.start?.project ?? args.project_id;
      const rows = config.targets[target];
      const cwd = rows.projects.find(p => p.id === project_id).folder;
      const tid = agent ? crypto.randomUUID() : id;
      const sid = crypto.randomUUID();
      this.launches.push([target,project_id]);
      window.starts.push({target,project:project_id,...(agent ? {agent} : {})});
      const sets = [{c:'terminals',put:[{...config.terminal,id:tid,agent:agent ?? null,rev:++rev,project_id,cwd,title:'bash'}]}];
      if (agent) sets.push(
        {c:'sessions',put:[{...config.session,id:sid,terminal_id:tid,rev,project_id,agent,cwd,name:'Bench task'}]},
        {c:'thoughts',put:[{id,rev,session_id:sid,phase:'working',project_id,agent,text:''}]},
      );
      services.get(target)({t:'change',rev,sets});
    },
    folder(target, { project_id, set }) {
      const key = target + '/' + project_id;
      if (set) options.set(key, set);
      const main = project_id !== bench;
      return { branch: main ? 'main' : 'bench', ahead: main ? 0 : null, behind: main ? (target === dev ? 3 : 0) : null,
        settings: options.get(key) ?? (main ? { isolate:'always', dev_command:'npm run dev', preview_address:'http://localhost:5173' } : { isolate:'never' }) };
    },
    lose() { window.__fake.emit({ target:dev, generation:1, code:'sleep' },'environment_lost'); },
  };
  window.__remoteHost = (name,args) => {
    if (['host.sandbox_runtime','host.sandbox_signins'].includes(name)) window.__placesFixture.asked.push(name.slice(13));
    if (name === 'host.environment_place_sandbox' && !args.start) window.__placesFixture.asked.push(args.target);
    // As the host: whether the runtime is there, and whether it answers (`stopped`). One that does not answer says
    // nothing about the sign-ins agents keep in it.
    if (name === 'host.sandbox_runtime') return {runtime:config.runtime ?? null, running:!!config.runtime && !config.stopped, git:config.git};
    if (name === 'host.sandbox_signins') return {kept:config.stopped ? null : (config.kept ?? []).map(agent => ({agent,name:agent,runtime:'docker'}))};
    if (name === 'host.environment_shared') return policy = args.set ?? policy;
    if (name === 'host.environment_place_sandbox') {
      if (args.target === ubuntu || config.noDocker) return {runtime:null, running:false};
      if (!args.start) return {runtime:'docker', running:!config.dockerStopped, git:config.farGit};
      window.__placesFixture.created=args;
      window.__placesFixture.sandboxes.push({...args,network:policy.sandbox_network});
      const target = crypto.randomUUID(), project_id = crypto.randomUUID();
      const map = membership();
      const template = config.targets[sandbox];
      config.targets[target] = {...template,projects:[{...template.projects[0],id:project_id}],
        terminals:[],sessions:[],thoughts:[],results:[],layouts:[],screens:{}};
      map.projects[0].members.push({target,project_id,checkout:'/work'});
      config.environments.push({id:target,name:'Sandbox',generation:1,state:'online',offline:false,
        sandbox:true,sandbox_machine:args.target,sandbox_project_id:args.start.project_id,sandbox_source:args.start.source,
        sandbox_network:policy.sandbox_network,sandbox_image:args.start.image,
        hops:[{kind:'docker',runtime:'docker',container:'align52-sb-fixture'}]});
      window.__fake.emit({environments:config.environments},'environments_changed');
      publish(map);
      return {runtime:'docker',sandbox:target};
    }
    if (name === 'host.environment_board_pending') return lost && args.target === dev
      ? [1,2].map(n => ({ request: 'change-'+n, conflict:null })) : [];
    if (name === 'host.environment_board_transfer') {
      const map = membership(), board = map.projects.find(p=>p.project===args.project);
      board.owner = args.owner;
      board.owner_project_id = board.members.find(m=>m.target===args.owner).project_id;
      publish(map);
      return board;
    }
    if (name === 'host.environment_place_add' || name === 'host.environment_place_remove') {
      const map = membership();
      const board = map.projects[0];
      if (args.folder) {
        const id = crypto.randomUUID();
        board.members.push({target:args.target, project_id:id, checkout:args.folder});
        change(args.target,{c:'projects',put:[{id,rev:rev+1,folder:args.folder,kind:'folder',
          name:args.folder.split('/').pop(),open:true,available:true,git:false,isolate:'busy',color:''}]});
      } else {
        const before = board.members;
        const children = config.environments.filter(e=>e.sandbox && (e.id===args.target ||
          !args.project_id && e.sandbox_machine===args.target)).map(e=>e.id);
        board.members = before.filter(m => !children.includes(m.target) &&
          (m.target !== args.target || args.project_id && m.project_id !== args.project_id));
        const del = before.filter(m => m.target===args.target && !board.members.includes(m)).map(m=>m.project_id);
        if (del.length && services.has(args.target)) change(args.target,{c:'projects',del});
        if (children.length) {
          const rows = config.environments;
          rows.splice(0,rows.length,...rows.filter(e=>!children.includes(e.id)));
          window.__fake.emit({environments:rows},'environments_changed');
        }
      }
      publish(map);
      return args.folder ? board : map;
    }
    return ordinary(name,args);
  };
}

function placesFixture(scene = 'work', { configure, projectFixture = emptyBoard } = {}) {
  if (!['empty','one','work','lost','long','many'].includes(scene)) throw Error('Unknown places fixture');
  const solo = scene === 'one' || scene === 'empty';
  const project = (id,name,folder) => ({...baseRecords().projects[0],id,name,folder});
  function records(projects) {
    return baseRecords({projects:[...projects,baseRecords().projects[1]], terminals:[],sessions:[],layouts:[],screens:{},origins:{},
      startup: projects[0]?.id ?? null});
  }
  function run(r, project_id, n, name, agent, state, screen) {
    const cwd = r.projects.find(p => p.id === project_id).folder;
    const terminal_id = n === 1 ? TERM_LOCAL : id(200+n);
    r.terminals.push({...baseRecords().terminals[0], id:terminal_id, project_id, cwd, title:name, agent});
    if (agent) r.sessions.push({...baseRecords().sessions[0], id:n === 1 ? SESS_LOCAL : id(300+n), terminal_id,project_id,
      cwd, name, agent, state, activity:state === 'working' ? ['Reading frames'] : []});
    r.screens[terminal_id] = screen;
    let layout = r.layouts.find(l => l.id === project_id);
    if (!layout) {
      layout = {...baseRecords().layouts[0],id:project_id};
      layout.tree.tree = {id:'p1',tabs:[],active:terminal_id};
      r.layouts.push(layout);
    }
    layout.tree.tree.tabs.push(terminal_id);
  }
  const main = project(PROJ_ID,'tapped','/Users/sam/projects/tapped');
  const local = records(scene === 'empty' ? [] : solo ? [main] : [main,project(LOOM,'loom','/Users/sam/projects/loom')]);
  const remote = project(PROJ_ID,'tapped','/home/sam/projects/tapped');
  const bench = project(BENCH,'tapped-bench','/home/sam/experiments/' + (scene === 'long' ? 'measurements/'.repeat(15) : '') + 'tapped-bench');
  const dev = records([remote,bench]), box = records([project(PROJ_ID,'Sandbox','/work')]);
  dev.remoteRoute = { target: ENV_DEVBOX, generation: 1 };
  const targets = {[LOCAL_TARGET]:local,[ENV_DEVBOX]:dev,[ENV_TEST_RUN]:box,[ENV_UBUNTU]:records([]),[ENV_API_DEV]:records([])};
  targets[ENV_UBUNTU].agents = local.agents.slice(0,1);
  targets[ENV_API_DEV].agents = local.agents.slice(1);
  const environments = [
    {id:ENV_DEVBOX,name:scene === 'long' ? 'benchmarkbox' : 'devbox',hops:[{kind:'ssh',host:'sam@devbox'}]},
    {id:ENV_TEST_RUN,name:'Sandbox',sandbox:true,sandbox_machine:ENV_DEVBOX,sandbox_project_id:PROJ_ID,
      hops:[{kind:'ssh',host:'sam@devbox'},{kind:'docker',runtime:'docker',container:'align52-sb-test'}]},
    {id:ENV_UBUNTU,name:'Ubuntu',hops:[{kind:'wsl',distro:'Ubuntu'}]},
    {id:ENV_API_DEV,name:'api-dev',hops:[{kind:'docker',runtime:'docker',container:'api-dev'}]},
  ];
  const members = [{...owner,checkout:main.folder},{target:ENV_DEVBOX,project_id:PROJ_ID,checkout:remote.folder},
    {target:ENV_DEVBOX,project_id:BENCH,checkout:bench.folder},{target:ENV_TEST_RUN,project_id:PROJ_ID,checkout:'/work'}];
  if (!solo) {
    run(local,PROJ_ID,1,'Usage rows','claude','idle',leftText);
    run(local,PROJ_ID,2,'Frame reader','codex','working','Reading frames');
    run(local,LOOM,3,'Save drafts','codex','idle','Save drafts');
    run(dev,PROJ_ID,4,'hello','claude','idle',rightText);
    run(dev,BENCH,5,'bash',null,'idle','sam@devbox ~/experiments/tapped-bench');
    run(box,PROJ_ID,6,'try upgrade','codex','idle','Upgrade complete');
    box.sessions[0].thought_id = id(501);
    box.thoughts.push({id:id(501),rev:1,project_id:PROJ_ID,session_id:id(306),text:'try upgrade',agent:'codex',source:'typed',
      strokes:[],phase:'done',status:'done',mode:'ask',live:false,read:false,created:1,updated:1});
    box.results.push({id:id(601),rev:1,thought_id:id(501),session_id:id(306),turn:1,kind:'answer',summary:'Upgrade complete'});
    if (scene === 'many') for (const target of [ENV_UBUNTU,ENV_API_DEV]) {
      targets[target].projects.unshift(remote);
      members.push({target,project_id:PROJ_ID,checkout:remote.folder});
    }
  }
  const group = solo ? null : {project:id(700),owner:LOCAL_TARGET,owner_project_id:PROJ_ID,epoch:1,members};
  const version = Number(/export const VERSION = (\d+)/.exec(fs.readFileSync(path.resolve(__dirname,'../../core/proto/protocol.ts'),'utf8'))[1]);
  const config = { targets, version, terminal:baseRecords().terminals[0],session:baseRecords().sessions[0], environments: (solo ? [] : environments).map(e => ({...e,state:'online',offline:false,generation:1,
    machine:{os:'linux',arch:'x86_64',home:'/home/sam',capabilities:[]}})), calls:[...emptyBoard.calls,'agents.detect','settings.folder','thought.capture'] };
  configure?.({local,dev,box,main,remote,bench,group,config});
  const args = {local:LOCAL_TARGET,dev:ENV_DEVBOX,bench:BENCH,ubuntu:ENV_UBUNTU,sandbox:ENV_TEST_RUN,group,lost:scene==='lost'};
  const init = '(config=>{('+fixture.toString()+')(config);('+host.toString()+')('+JSON.stringify(args)+',config);})('+JSON.stringify(config)+');';
  return { label:'workspace', init, records:{...local,fixtureTargets:targets},projectFixture };
}
module.exports = { placesFixture, owner, BENCH, LOOM, example, id };
