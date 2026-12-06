// Capture every entry of the rule 8 inventory against the built UI. A screen
// whose item has gone uses the application's actual empty or parent view.
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const engine = require('./check-browser.cjs');
const { open, serve } = require('./motion-pages.cjs');
const { states, widths, screens, comparison, projectViews, now, fixture } = require('./craft-scenes.cjs');

const root = path.resolve(__dirname, '..');
async function visit(browser, url, screen, state, prepare, video) {
  const scene = fixture(state, screen);
  prepare?.(scene);
  const { records, ids, id, project, result } = scene;
  const query = screen === 'board' ? '?project='+id+'&tab=project' : '';
  const page = await open(browser, {
    label: 'workspace',
    records,
    url,
    query,
    video,
    dpr: 1,
    fixed: new Date(now),
    viewport: { width: 1280, height: 760 },
    init: 'localStorage.setItem("align52.lastProject",' + JSON.stringify(id) + ')',
  });
  page.setDefaultTimeout(12000);
  try {
    if (!query) {
      await page.waitForFunction(() => window.__ws?.ui.ready, null, { polling: 50 });
      if (screen === 'startup') await page.locator('.deck,.empty-window,.welcome').first().waitFor();
      else if (screen === 'terminal' || screen === 'preview' || screen === 'find') {
        await page.evaluate((id) => __ws.show(id), id);
        if (screen === 'find') {
          await page.evaluate(id => __ws.focusSession(id), ids.id);
          await page.locator('.xterm:visible').first().waitFor();
          await page.evaluate(id => __ws.open({kind:'find',id}), ids.id);
          if (state !== 'empty') await page.locator('.terminal-find input')
            .fill(state === 'failing' ? 'Missing cue' : state === 'longest' ? 'Rehearsal cue sheet for the first violins' : 'timer');
        }
        if (screen === 'preview') {
          const target = project.folder + '/cues.md';
          await page.evaluate(
            ({ target, id, terminal, state }) => {
              __fake.records.reads[target] =
                state === 'failing'
                  ? { err: { code: 'failed', message: 'The cue sheet could not be read.' } }
                  : {
                      kind: 'text',
                      text:
                        state === 'empty'
                          ? ''
                          : state === 'one'
                            ? 'Opening cue'
                            : Array.from(
                                { length: state === 'many' ? 200 : 4 },
                                (_, i) =>
                                  'Cue ' +
                                  (i + 1) +
                                  '   ' +
                                  (state === 'longest'
                                    ? 'Wait for the conductor to bring in the first violins. '.repeat(5)
                                    : 'Strings enter'),
                              ).join('\n'),
                    };
              const p = {
                id: 'cue-preview',
                project_id: id,
                terminal_id: terminal,
                rev: 2,
                title: 'cues.md',
                target,
                kind: 'file',
              };
              __fake.push({ t: 'change', rev: 120, sets: [{ c: 'previews', put: [p] }] });
              const tree = { id: 'preview', tabs: [p.id], active: p.id };
              __fake.push({
                t: 'change',
                rev: 121,
                sets: [
                  {
                    c: 'layouts',
                    put: [{ id, rev: 121, tree: { tree, selected: 'preview', background: [], sizes: {} } }],
                  },
                ],
              });
            },
            { target, id, terminal: ids.id, state },
          );
        }
      } else if (screen === 'result') await page.evaluate((t) => __ws.open({ kind: 'review', thought: t, report:true }), result.id);
      else if (screen.startsWith('welcome-')) {
        await page.evaluate(() => __ws.open({ kind: 'settings', at: 'about' }));
        await page.getByRole('button', { name: 'Show again' }).click();
        for (const step of ['projects', 'agents', 'voice']) {
          if (screen === 'welcome-' + step) break;
          await page.locator('.wc-skip').click();
        }
      } else if (screen === 'capture') {
        await page.locator('.bar .newt').click();
        await page.locator('#session-menu').waitFor();
      } else if (screen === 'agent-menu') {
        await require('./motion-pages.cjs').projectComposer(page,id);
        if (state !== 'empty') await page.locator('.cap>.cap-agent:visible').click();
      } else {
        const sheet = screen.startsWith('settings-')
          ? { kind: 'settings', at: screen.substring(9) }
          : {
              ...ids,
              kind: screen,
              id: screen === 'session' ? ids.session : ids.id,
              runs: { state: state === 'empty' ? 'unknown' : 'running', what: state === 'empty' ? [] : ['tail -f rehearsal.log'], session: ids.session },
              busy: records.terminals.filter(t => t.project_id === id && t.state === 'running').map(t => ({
                id: t.id, runs: {state:'running', what:[state === 'longest' ? 'tail -f ' + 'rehearsal-'.repeat(6) + t.id + '.log' : t.title], session:null}
              })),
            };
        await page.evaluate((s) => __ws.open(s), sheet);
        await page.locator('.sheet').waitFor();
      }
    }
    if (screen === 'preview') {
      await page.locator('.tab[data-id="cue-preview"]').click();
      await page.locator('[data-preview="cue-preview"]:visible').first().waitFor();
    }
    await page.evaluate(() => document.fonts.ready);
    return page;
  } catch (error) {
    const errors = page.errors.join(' | ');
    await page.context().close();
    throw Error(screen + ' ' + state + ': ' + error.message + ' ' + errors);
  }
}

async function matrix({ dist, out, selected = screens, variants = states, sizes = widths, inspect, textSize }) {
  const server = await serve(path.resolve(dist)),
    browsers = require('./matrix-browser.cjs')(engine);
  try {
    // Each batch uses separate contexts. Every screen has a fresh copy of the
    // records, including the settings and the keyboard focus.
    for (const state of variants) {
      for (let i = 0; i < selected.length; i += 3) {
        const browser = await browsers.batch();
        const results = await Promise.allSettled(
          selected.slice(i, i + 3).map(async (screen) => {
            const page = await visit(browser, server.url, screen, state, textSize && (scene => {
              scene.records.prefs = scene.records.prefs.filter(p => p.id !== 'text_size');
              scene.records.prefs.push({id:'text_size', value:textSize, rev:100});
            }));
            try {
              for (const width of sizes) {
                await page.setViewportSize({ width, height: 760 });
                await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
                // Rule 1. A failure reason can be longer than the normal value.
                // Check its actual bounds at the narrowest width.
                if (width === 360 && state === 'failing' && screen === 'welcome-voice') {
                  assert(
                    await page.locator('.wc-d [data-sign=failed]').evaluate((e) => {
                      const b = e.getBoundingClientRect();
                      return b.left >= 0 && b.right <= innerWidth;
                    }),
                    'Voice failure must fit its page',
                  );
                }
                // A resized Composer fits its draft after the resize observer runs. Photograph its final height.
                if (screen === 'agent-menu') {
                  await page.waitForFunction(()=>{
                    const field=document.querySelector('#capture-input');
                    return !field || field.clientHeight+1>=Math.min(field.scrollHeight,parseFloat(getComputedStyle(field).maxHeight));
                  });
                }
                if (screen === 'editor' && state !== 'failing') {
                  const field = page.locator('.vision-edit textarea');
                  assert(await field.evaluate(el => {const r=el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth+1;}),'The open board editor stays in view after resizing');
                }
                if (textSize) assert.equal(await page.evaluate(() => Number(getComputedStyle(document.documentElement).getPropertyValue('--ts'))),
                  {small:.92,default:1,large:1.15}[textSize], screen+' rendered text size');
                if (inspect) await inspect(page, { screen, state, width });
                if (out) {
                  const dir = path.join(out, screen);
                  fs.mkdirSync(dir, { recursive: true });
                  await page.screenshot({
                    path: path.join(dir, state + '-' + width + '.png'),
                    animations: 'disabled',
                    caret: 'hide',
                  });
                }
              }
              assert.deepEqual(page.errors, [], screen + ' ' + state);
            } finally {
              await page.context().close();
            }
          }),
        );
        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length) throw Error(failed.map((r) => r.reason.stack).join('\n'));
      }
      console.log(state + ' — ' + selected.length + ' screens at ' + sizes.join(', '));
    }
  } finally {
    await browsers.close();
    await server.close();
  }
}
module.exports = { matrix, visit };
if (require.main === module) {
  const before = process.argv.includes('--compare');
  matrix({
    dist: process.env.ALIGN52_SURFACE_DIST || path.join(root, 'ui/dist'),
    out: process.env.ALIGN52_STATE_OUT || path.join(root, 'output/rebuild/states'),
    selected: process.env.ALIGN52_SCREENS?.split(',') || (before ? comparison : screens),
    textSize: process.env.TEXT || 'default',
    variants: before ? ['many'] : states,
    sizes: before ? [1280] : widths,
  }).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
