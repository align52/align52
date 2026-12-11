// The local page harness receives the owner's live index and each durable
// transfer result on a private pipe. Only the two chosen owner IDs can move.
const { webkit } = require('playwright');
const { open, serve, boardWindow, workspaceReady, emptyBoard } = require('../motion-pages.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const alias = process.env.A52RT_SSH_HOST;
if (!alias) throw Error("Set A52RT_SSH_HOST to the test machine’s SSH alias.");
const root = path.resolve(__dirname, '../..');
const lines = readline.createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
const next = async () => JSON.parse((await lines.next()).value);
async function run() {
  const initial = await next(),
    project = initial.project.id;
  let board = initial.mapping;
  const target = board.members[1].target;
  const env = {
    id: target,
    name: alias,
    hops: [{ kind: 'ssh', host: alias }],
    state: 'online',
    offline: false,
  };
  const records = {
    projects: [initial.project],
    prefs: [{ id: 'setup_hidden', rev: 1, value: true }],
    environments: [env],
  };
  const fixture = Object.assign(
    async (name, args) => {
      if (name === 'pages.list') return args.since === undefined ? initial.index : new Promise(() => {});
      if (name === 'pages.content') {
        assert.equal(args.name, 'vm-card');
        assert.equal(args.offset, 0);
        return initial.content;
      }
      if (name === 'settings.project') return { agents_md: true, board_level: 'mention' };
      return null;
    },
    {
      calls: [
        ...new Set([...emptyBoard.calls, 'settings.project', 'pages.list', 'pages.content', 'pages.edit']),
      ],
    },
  );
  const http = await serve(path.join(root, 'ui/dist'));
  let browser;
  try {
    browser = await webkit.launch({ headless: true });
    const shots = path.join(root, 'docs/build/remote-real-machine-pictures');
    fs.mkdirSync(shots, { recursive: true });
    for (const width of [720, 1180]) {
      const page = await open(browser, {
        url: http.url,
        label: 'workspace',
        viewport: { width, height: 760 },
        dpr: 1,
        records: boardWindow(records, project),
        projectFixture: fixture,
        query: '?project=' + project + '&window=w1',
      });
      await workspaceReady(page);
      await page.locator('[data-board-key="vm-card"]').waitFor({ timeout: 8000 });
      await page.getByText('offline-note', { exact: true }).first().waitFor({ timeout: 8000 });
      await page
        .locator('.pb-thumbnail .kit-note-paper')
        .filter({ hasText: 'Remote decision' })
        .first()
        .waitFor({ timeout: 8000 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(shots, 'board-' + width + '.png'), animations: 'disabled' });
      await page.context().close();
    }
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 760 } });
    await ctx.exposeFunction('moveReal', async (owner) => {
      assert.ok(board.members.some((m) => m.target === owner));
      console.log('MOVE ' + owner);
      const result = await next();
      assert.equal(result.owner, owner);
      board = result;
      return board;
    });
    const init = ({ mapping, env }) => {
      let board = mapping;
      window.__remoteHost = (name) => {
        if (name === 'host.environments_list') return { environments: [env] };
        if (name === 'host.environment_board_pending') return [];
        if (name === 'host.environment_projects') return { v: 1, projects: [board], separate: [] };
        if (name === 'host.environment_project_boards') return { projects: [board] };
        return {};
      };
      const wrap = (api) => {
        const invoke = api.invoke.bind(api);
        api.invoke = async (cmd, args, opts) => {
          if (cmd === 'bridge_host') {
            const q = JSON.parse(args.frame);
            if (q.name === 'host.environment_board_transfer') {
              if (q.args.project !== board.project) throw Error('wrong board');
              board = await window.moveReal(q.args.owner);
              return JSON.stringify({ t: 'reply', id: q.id, ok: board });
            }
          }
          return invoke(cmd, args, opts);
        };
        return api;
      };
      let api = window.__TAURI_INTERNALS__;
      if (api) wrap(api);
      else
        Object.defineProperty(window, '__TAURI_INTERNALS__', {
          configurable: true,
          get: () => api,
          set: (v) => {
            api = wrap(v);
          },
        });
    };
    const settings = await open(browser, {
      url: http.url,
      label: 'workspace',
      inContext: ctx,
      records,
      projectFixture: fixture,
      init: '(' + init.toString() + ')(' + JSON.stringify({ mapping: board, env }) + ')',
    });
    settings.setDefaultTimeout(9000);
    await workspaceReady(settings);
    await settings.waitForFunction(() => window.__ws.envStore.loaded);
    await settings.evaluate(() => __ws.open({ kind: 'settings', at: 'projects' }));
    const owner = settings.getByRole('button', { name: /Board owner/i }).first();
    for (const dest of [target, board.members[0].target]) {
      await owner.click();
      const options = settings.getByRole('menuitemradio');
      const selected =
        dest === target
          ? options.filter({ hasText: alias })
          : options.filter({ hasNotText: alias });
      await selected.click();
      const button = settings.getByRole('button', { name: /^Transfer board to / });
      await button.click();
      await button.waitFor({ state: 'hidden' });
      assert.equal(board.owner, dest);
    }
    console.log('BOARD complete');
  } finally {
    await browser?.close();
    await http.close();
  }
}
run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
