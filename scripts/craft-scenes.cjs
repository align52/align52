// “Twelve rules of craft”, rule 8. Drive the built pages through their normal
// routes. Fixture records live only in this browser context.
const { scene } = require('./motion-pages.cjs');
const { sheetStates } = require('./flat-check.cjs');
const sample = (name) => structuredClone(require('../core/proto/samples/reply-' + name + '.json').ok);
const states = ['empty', 'one', 'many', 'longest', 'failing'];
const widths = [360, 720, 1180];
const settings = sheetStates({})
  .filter((s) => s.at)
  .map((s) => s.at);
const sheets = sheetStates({})
  .filter((s) => !s.at)
  .map((s) => s.kind);
const projectViews = ['board'];
const screens = [
  'startup',
  'agent-menu',
  'terminal',
  'result',
  'preview',
  ...projectViews,
  ...settings.map((s) => 'settings-' + s),
  ...sheets,
  'find',
  ...['projects', 'agents', 'voice'].map((s) => 'welcome-' + s),
];
const comparison = ['startup', 'terminal', 'board', 'settings-agents', 'settings-models', 'settings-about'];
const long =
  'The rehearsal timer keeps the remaining time visible when the conductor changes the running order during a performance';
const now = Date.UTC(2026, 10, 27, 12);
function fixture(state, screen) {
  const empty = state === 'empty',
    one = state === 'one',
    many = state === 'many',
    longest = state === 'longest',
    failing = state === 'failing';
  const records = scene('busy', { now });
  const project = records.projects[0],
    id = project.id;
  const result = records.thoughts.find((t) => t.workdir);
  const terminal = records.terminals[0];
  const question = records.questions[0];
  const ids = {
    project: id,
    id: terminal.id,
    thought: result.id,
    session: records.sessions[0].id,
    question: question.id,
  };
  project.name = longest ? long : 'Cuegrid';
  records.prefs.push({ id: 'motion_ambient', value: 'still', rev: 1 }, { id: 'setup_hidden', value: true, rev: 1 });
  if (longest) {
    for (const t of records.thoughts) t.text = long;
    for (const q of records.questions) q.prompt = long + '?';
    for (const s of records.sessions) s.name = long;
    Object.assign(records.sessions[0], { local_server: 'http://127.0.0.1:11434/v1', model: long });
  }
  if (empty || one) {
    records.projects = records.projects.filter((p) => p.id === id || p.kind === 'scratch');
    for (const col of ['thoughts', 'sessions', 'terminals', 'results', 'questions', 'agents']) {
      records[col] = empty ? [] : records[col].slice(0, 1);
    }
    records.layouts = [];
    records.glance = {
      ...records.glance,
      working: +one,
      needs_you: records.questions.length,
      done: 0,
      failed: 0,
      question: records.questions[0]?.id ?? null,
    };
    if (screen === 'startup' && empty) project.open = false;
  }
  if ((screen === 'result' || screen === 'settle') && (one || (empty && screen === 'result'))) {
    records.thoughts = [result];
    const diffs = records.diffs?.[result.id];
    if (diffs) {
      diffs.files = empty ? [] : diffs.files.slice(0, 1);
      if (empty) diffs.text = '';
    }
  }
  if (screen === 'preview' && empty) records.terminals = [terminal];
  if (failing) {
    records.faults = { 'agents.usage': 'The agent usage could not be read.' };
    if (screen === 'result') records.faults['thought.changes'] = 'The package changes could not be read.';
    if (screen === 'settings-models') records.faults['settings.models'] = 'The local model settings could not be read.';
    records.refuse = 'The project closed before the task was saved.';
    records.glance = { ...records.glance, failed: 1 };
    project.available = false;
    for (const a of records.agents) {
      a.signed_in = false;
      a.note = 'The agent could not sign in.';
    }
    records.speech = {
      supported: true,
      model: 'failed',
      have: 0,
      of: 1600000000,
      error: 'The speech model could not be read.',
    };
    records.screens[terminal.id] = 'The rehearsal command failed.\r\nThe cue sheet could not be read.';
  }
  if (screen.startsWith('settings-')) {
    const set = (id,value) => { records.prefs = records.prefs.filter(p=>p.id!==id).concat({id,value,rev:2}); };
    const words = '京都の設計図 🫖 Répétition — ' + long;
    if (screen === 'settings-thoughts') {
      records.login = {state:one ? 'on' : 'off'};
      if (longest) set('keep_days', 12345);
      if (failing) for (const name of ['host.capture_key','host.login','host.answer_key']) records.faults[name] = 'Host unavailable';
    }
    if (screen === 'settings-about') {
      records.update = empty ? {state:'off'} : failing ? {state:'failed',version:null,why:'Offline'} :
        longest || many ? {state:'available',version:'2.1.326',notes:words.repeat(8)} : {state:'current',version:'2.1.0'};
      if (failing) records.faults.version = 'Version unavailable';
    }
    if (screen === 'settings-projects' && empty) records.projects = records.projects.filter(p=>p.kind!=='folder');
    if (screen === 'settings-agents' && longest) records.agents[0].name = words;
    // Usage stands in each agent's row (lead's decision 6): one reading, two agents, a long plan name, or a failed read.
    if (screen === 'settings-agents' && !empty) {
      records.usage = sample('agents.usage');
      if (!one) records.usage.push({agent:'claude',plan:'5-hour window',resets:null,used:41,limit:null,unit:'percent'});
      if (longest) records.usage[0].plan = words;
    }
    if (screen === 'settings-terminal' && longest) set('terminal_font', words);
    if (screen === 'settings-models' && (one || many || longest)) {
      set('own_model',{address:'http://127.0.0.1:11434/v1',model:longest ? words : 'qwen3:4b'});
      records.localAgents = one ? ['codex'] : ['claude','codex'];
      if (!one) set('chatgpt',{state:'signed_in',name:'Rehearsal studio',model:null,error:null});
    }
    if (screen === 'settings-voice' && !failing) {
      records.speech = {supported:true,model:empty?'none':'ready',have:empty?0:574000000,of:574000000,error:null};
      if (many || longest) set('speech_languages',['de','en','fr','pl']);
      if (longest) set('speech_by',{server:'https://speech.example',model:words});
    }
  }
  if (screen === 'find') {
    records.terminals = [terminal];
    records.screens[terminal.id] = (empty ? '' : Array.from({ length: many ? 8 : 1 }, (_, i) =>
      'Cue ' + (i+1) + '  Check rehearsal timer').join('\r\n'));
  }
  if (many && screen === 'startup') {
    for (let i = 1; i < 200; i++)
      records.projects.push({
        ...project,
        id: 'cue-folder-' + i,
        name: 'Rehearsal ' + i,
        folder: '/fixture/rehearsals/' + i,
      });
  }
  if (screen === 'settings-agents' && !empty) {
    records.usage = sample('agents.usage');
    if (!one) records.usage.push({agent:'claude',plan:'Five hours',resets:null,used:41,limit:null,unit:'percent'});
    if (longest) records.usage[0].plan = long;
  }
  return { records, ids, id, project, result };
}
module.exports = { states, widths, screens, comparison, projectViews, sheets, settings, now, long, fixture };
