// Exercise the laptop Settings connection while a remote workspace is primary.
// Run with ui/dist built. An optional output directory receives the two photographs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webkit } = require('playwright');
const { serve, open, workspaceReady } = require('../motion-pages.cjs');
const { baseRecords, TERM_LOCAL, PROJ_ID, ENV_DEVBOX, LOCAL_TARGET } = require('../remote-r3-check.cjs');

const root = path.resolve(__dirname, '../..');
const note = 'fixture-key-absent';
const version = Number(/export const VERSION = (\d+)/.exec(fs.readFileSync(path.join(root, 'core/proto/protocol.ts'), 'utf8'))[1]);

function laptop(local, version, theme = 'graphite') {
  let reply;
  const key = 'S1B_WINDOW_KEY';
  const value = crypto.randomUUID();
  const masked = key + '=•••• claude';
  window.startCheck = { key, value, masked, saved: false, leaked: false };
  window.__targetFixture = {
    open(target, generation, send) {
      if (target !== local) throw Error('Expected the laptop subscription.');
      reply = obj => {
        const payload = new TextEncoder().encode(JSON.stringify(obj));
        const frame = new Uint8Array(5 + payload.length);
        new DataView(frame.buffer).setUint32(0, 1 + payload.length, true);
        frame.set(payload, 5);
        send(frame);
      };
      reply({ t:'welcome', v:version, as:'device', core:'laptop', build:'fixture', calls:['sub','put'] });
    },
    send(target, generation, bytes) {
      if (target !== local) {
        const text = new TextDecoder().decode(bytes);
        if (text.includes(key) || text.includes(value)) window.startCheck.leaked = true;
        return false;
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let at = 0; at < bytes.length;) {
        const end = at + 4 + view.getUint32(at, true);
        const c = JSON.parse(new TextDecoder().decode(bytes.subarray(at + 5, end)));
        at = end;
        if (c.name === 'sub') {
          reply({t:'change',snap:true,rev:1,sets:[{c:'prefs',put:[{id:'theme',rev:1,value:theme}]}]});
          reply({t:'reply',id:c.id,ok:{rev:1}});
        } else if (c.name === 'put' && c.args.id === 'agent_commands') {
          window.startCheck.saved = c.args.patch.some(row => row.agent === 'claude' && row.command === key+'='+value+' claude');
          reply({t:'change',rev:2,sets:[{c:'prefs',put:[{id:'agent_commands',rev:2,value:[{agent:'claude',command:masked}]}]}]});
          reply({t:'reply',id:c.id,ok:{rev:2}});
        }
      }
      return true;
    }
  };
}

// Host storage is represented by its masked reply, as in the actual Tauri call.
function environmentHost(environment) {
  let saved = '';
  window.__remoteHost = (name, args) => {
    if (name === 'host.environments_list') return {environments: [environment]};
    if (name === 'host.environments_discover') return {discovered: []};
    if (args.target !== environment.id) throw Error('Unexpected environment');
    if (name === 'host.environment_command_set') {
      if (args.agent !== 'claude' || args.command !== 'A52_MARK=1 claude') throw Error('Unexpected environment command');
      saved = 'A52_MARK=•••• claude';
    }
    if (name === 'host.environment_commands' || name === 'host.environment_command_set') return {commands:{claude:saved}};
    return {};
  };
}

async function main() {
  const output = process.argv[2];
  if (output) fs.mkdirSync(output, {recursive:true});
  const records = baseRecords({
    screens: {[TERM_LOCAL]: [note, 'ordinary-argument', ''].join('\n')},
    environments: [{id:ENV_DEVBOX,name:'devbox',hops:[{kind:'ssh',host:'devbox'}],state:'online',offline:false,generation:1}],
    remoteRoute: {target:ENV_DEVBOX, generation:1}
  });
  const project = records.projects[0], session = records.sessions[0], terminal = records.terminals[0];
  project.name = 'project';
  project.folder = session.cwd = terminal.cwd = '/home/bench/project';
  terminal.title = session.name = 'Fixture session';
  session.activity = [];

  const server = await serve(path.join(root, 'ui/dist'));
  let browser;
  try {
    browser = await webkit.launch({headless:true});
    for (const width of [720,1180]) {
      const page = await open(browser, {label:'workspace', records, dpr:1, url:server.url, viewport:{width,height:760},
        init:`(${laptop})(${JSON.stringify(LOCAL_TARGET)}, ${version})`});
      await workspaceReady(page);
      await page.evaluate(() => __ws.open({kind:'settings',at:'agents'}));
      const input = page.getByRole('textbox', {name:'Command that starts Claude Code'});
      await input.fill(await page.evaluate(() => startCheck.key+'='+startCheck.value+' claude'));
      await input.press('Enter');
      await page.waitForFunction(() => startCheck.saved && document.querySelector('#command-claude')?.value === startCheck.masked);
      await page.evaluate(id=>{__ws.dismiss();__ws.show(id);}, PROJ_ID);
      await page.waitForFunction(([id,n])=>(__ws.text(id)||'').includes(n), [TERM_LOCAL,note]);
      assert.equal(await page.evaluate(()=>startCheck.leaked), false);
      await page.evaluate(()=>document.fonts.ready);
      if (output && !process.argv.includes('--environments-only')) await page.screenshot({path:path.join(output,`remote-${width}.png`),animations:'disabled'});
      await page.context().close();
    }
    records.agents.push({...records.agents[0], id:'agy', name:'Antigravity', program:'agy', supported:false,
      signed_in:null, command_fails:'Antigravity cannot start on this machine.'});
    for (const theme of ['graphite','slate']) for (const width of [720,1180]) {
      const current = {...records, prefs:[...(records.prefs || []).filter(p => p.id !== 'theme'), {id:'theme',value:theme,rev:1}]};
      const page = await open(browser, {label:'workspace', records:current, dpr:1, url:server.url, viewport:{width,height:760},
        init:`(${laptop})(${JSON.stringify(LOCAL_TARGET)}, ${version}, ${JSON.stringify(theme)});(${environmentHost})(${JSON.stringify(records.environments[0])})`});
      await workspaceReady(page);
      await page.evaluate(() => __ws.open({kind:'settings',at:'environments'}));
      await page.getByRole('button', {name:'Agents on devbox'}).press('Enter');
      const input = page.getByRole('textbox', {name:'Command that starts Claude Code'});
      await input.fill('A52_MARK=1 claude');
      await input.press('Enter');
      await page.waitForFunction(() => document.getElementById('command-claude')?.value === 'A52_MARK=•••• claude');
      await page.getByText('Antigravity cannot start on this machine.', {exact:true}).waitFor();
      await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
      await page.evaluate(() => document.fonts.ready);
      if (output) await page.screenshot({path:path.join(output,`environments-${theme}-${width}.png`),animations:'disabled'});
      await page.context().close();
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
