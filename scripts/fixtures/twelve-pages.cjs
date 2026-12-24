const fs = require('node:fs');
const path = require('node:path');
const { SUPPORTED_AGENTS } = require('../../ui/src/pages/person/give.ts');
const areas = ['interface','training','storage'];
const titles = [
  ['Poolside timer','Start a set','Training states','Split display'],
  ['Workout builder','Recovery intervals','Lap history','Rest timer'],
  ['Training schema','Session log','Offline storage','Device sync'],
];

// The window reads a fixed clock and the service the real one: the service's times move onto the window's clock.
function onFixedClock(folder, now) {
  const file = path.join(folder,'.align52/project/pages/index.json');
  const data = JSON.parse(fs.readFileSync(file));
  const shift = now - Date.now(), real = t => t > now - 400 * 86400000 ? t : t + shift;
  for (const page of Object.values(data)) {
    page.time = real(page.time);
    if (page.binned) page.binned.at = real(page.binned.at);
    for (const piece of page.pieces) if (piece.binned) piece.binned.at = real(piece.binned.at);
  }
  fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n');
}

async function seedPages(core, project, folder, session, now) {
  fs.writeFileSync(path.join(folder,'timer.ts'),'export const seconds = 46;\n');
  for (const [i,area] of areas.entries()) for (const [j,title] of titles[i].entries()) {
    const name = title.toLowerCase().replaceAll(' ','-');
    const mermaid = name === 'training-states', schema = name === 'training-schema';
    const file = name + (mermaid ? '.mmd' : schema ? '.sql' : '.html');
    const body = mermaid ? 'stateDiagram-v2\n    [*] --> Ready\n    Ready --> Swimming\n    Swimming --> Resting\n    Resting --> Ready' :
      schema ? 'CREATE TABLE swimmer (id INTEGER PRIMARY KEY, name TEXT);\nCREATE TABLE lap (id INTEGER PRIMARY KEY, swimmer_id INTEGER REFERENCES swimmer(id), seconds REAL);' :
      name === 'start-a-set' ? '<!doctype html><html lang="en"><body style="font:1.1em system-ui;margin:1.5em"><h1>Start a set</h1><p>Swim four lengths at an even pace.</p><ol><li>Start the poolside timer.</li><li>Record each split.</li><li>Rest for two minutes.</li></ol></body></html>' :
      '<html><body><section data-piece="reading"><svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 400 225"><rect width="400" height="225" fill="'+['#0e5a64','#1b4787','#17663f'][i]+'"/><text x="24" y="46" font-family="sans-serif" font-size="18" fill="#c6deda">'+title+'</text><text x="22" y="141" font-family="monospace" font-size="69" fill="#f3f5ea">'+['46.9 s','04 laps','100 m','02:00'][j]+'</text><path d="M24 173 H376" stroke="#799998"/><text x="24" y="201" font-family="sans-serif" font-size="14" fill="#c6deda">Lane '+(i+1)+'　 Set '+(j+1)+'</text></svg></section><section data-piece="previous">Previous split</section></body></html>';
    const source = name === 'poolside-timer'
      ? body.replace('</svg>', '<animate attributeName="opacity" values="1;.75;1" dur="2s" repeatCount="indefinite"/></svg>') : body;
    await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from(source)]});
    const dependency = j ? area+'/'+titles[i][j-1].toLowerCase().replaceAll(' ','-') : i ? 'interface/poolside-timer' : null;
    await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:[file],area,name,title,
      anchors:name === 'poolside-timer' ? ['timer.ts'] : [],pieces:[],threads:dependency ? [dependency] : []}});
    // Two built pages and two drafts per area: every card stands in its area's order, none folded away.
    if (j < 2) await core.rpc('pages.edit',{project_id:project,edit:{kind:'built',name:area+'/'+name+(j === 0 && !schema ? '/reading' : '')}});
  }
  // The fixture uses recorded identities so no agent needs to run.
  const indexFile = path.join(folder,'.align52/project/pages/index.json');
  const data = JSON.parse(fs.readFileSync(indexFile));
  data['interface/poolside-timer'].described_files_changed = true;
  Object.values(data).forEach((p,i) => {p.maker.agent = SUPPORTED_AGENTS[i%5].id;});
  data['storage/device-sync'].maker = {agent:'codex',session};
  fs.writeFileSync(indexFile,JSON.stringify(data,null,2)+'\n');
  if (!now) return;
  onFixedClock(folder,now);
  // The free draft was last touched twelve days ago: two days before time moves it, in its own place in the order.
  const moved = JSON.parse(fs.readFileSync(indexFile));
  const sync = moved['storage/device-sync'];
  sync.rank = sync.time;
  sync.time = now - 12 * 86400000;
  fs.writeFileSync(indexFile,JSON.stringify(moved,null,2)+'\n');
}

// Four weeks of synthetic turns on the same board. Dates on either side of the
// week and month boundaries make stale headline values visible in a photograph.
function boardUsage(project, now) {
  const sessions = [], writes = [], commits = [];
  const hour = 3600000;
  for (let daysAgo = 31; daysAgo >= 0; daysAgo--) {
    const day = new Date(now);
    day.setDate(day.getDate() - daysAgo);
    day.setHours(7, 0, 0, 0);
    for (const [i, agent] of ['claude', 'codex', 'agy'].entries()) {
      const session = agent + '-' + daysAgo;
      const place = [areas[i], titles[i][0].toLowerCase().replaceAll(' ', '-')].join('/');
      const turns = Array.from({length: 5}, (_, j) => {
        const time = day.getTime() + (j + i) * hour;
        const total = (1 + (daysAgo * 3 + j * 7 + i) % 11) * (3 - i) * 95000;
        const tokens = {total, input: total};
        if (j === i || j === 4 && daysAgo % 2 === 0) writes.push({project, session, agent, time, place});
        return {model:'fixture', time, end:time + hour / 2, tokens, sub_agent:j === 2, writes:[]};
      });
      const total = turns.reduce((n, t) => n + t.tokens.total, 0);
      sessions.push({project, session, agent, models:['fixture'], first:turns[0].time, last:turns.at(-1).end,
        tokens:{total}, sub_agents:{total:turns[2].tokens.total}, known:'measured', unread:0, read:now,
        turns, more_turns:0, waits:[], worker:false});
      commits.push({project, time:turns[2].time, agent, files:[{path:areas[i]+'.ts',part:place,added:13+i*7,removed:2+i}]});
    }
  }
  const limits = ['claude','codex','agy'].map((agent, i) => ({
    agent, limited:true, reading:false, windows:['five_hour','weekly'].map((kind, j) => ({
      kind, name:kind, source:['get_usage','rollout','status_payload'][i], read:now - 3 * 60000,
      state:{state:'used',percent:17 + i * 9 + j * 13,resets:now + (j ? 48 : 2) * hour},
    })),
  }));
  return {sessions, writes, commits, limits};
}

module.exports = { seedPages, boardUsage, onFixedClock };
