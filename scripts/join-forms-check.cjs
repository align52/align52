// The joined Pages pane and a fixture service. Give the fixture a Jupyter
// environment via ALIGN52_TEST_JUPYTER. --pictures <dir> writes pane captures.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const engine = require('./check-browser.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService } = require('./page-service.cjs');
const { open, serve } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');

const notebook = {
  metadata: { kernelspec: { name: 'python3' } },
  cells: [
    {
      cell_type: 'code',
      source: 'splits = [48.2, 47.6, 46.9]\nprint(f"{len(splits)} splits recorded")',
      outputs: [],
    },
    {
      cell_type: 'code',
      source:
        'from IPython.display import HTML, display\nrows = "".join(f"<tr><td>{i}</td><td>{t} s</td></tr>" for i, t in enumerate(splits, 1))\ndisplay(HTML(f"<table><tr><th>Lap</th><th>Split</th></tr>{rows}</table>"))',
      outputs: [],
    },
  ],
};
const names = [
  'set_notes',
  'lap_splits',
  'entries',
  'race_results',
  'heat_lanes',
  'sessions',
  'registrations',
  'heats',
  'swimmers',
  'meets',
];
const targets = [5, 5, 6, 7, 7, 8, 8, 9, -1, -1];
const schema = names
  .map(
    (n, i) =>
      'CREATE TABLE ' +
      n +
      ' (id INTEGER PRIMARY KEY,' +
      (targets[i] < 0
        ? ' name TEXT'
        : ' ' + names[targets[i]] + '_id INTEGER REFERENCES ' + names[targets[i]] + '(id)') +
      ');',
  )
  .join('\n');
const api = {
  openapi: '3.1.0',
  info: { title: 'Training sessions', version: '1.0' },
  paths: {
    '/sessions/{id}/splits': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: {
        summary: 'Read the splits recorded for a session.',
        responses: {
          200: {
            description: 'Recorded splits',
            content: { 'application/json': { schema: { type: 'array', items: { type: 'number' } } } },
          },
        },
      },
      post: {
        summary: 'Record a lap split.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { lap: { type: 'integer' }, seconds: { type: 'number' } },
              },
            },
          },
        },
        responses: { 201: { description: 'Split recorded' } },
      },
    },
  },
};
const react = `import React from 'react';
export default function Splits(){
 const [active,select]=React.useState(0),times=[48.2,47.6,46.9];
 return <main style={{background:'var(--sheet,var(--bg))',color:'var(--fg)',padding:'var(--sp6)',fontFamily:'system-ui',minHeight:'85vh'}}><h1>Poolside splits</h1>
 <p>25 m freestyle</p>{times.map((s,i)=><button key={i} style={{padding:12,marginRight:8}} onClick={()=>select(i)}>Lap {i+1}</button>)}
 <h2>{times[active]} seconds</h2></main>}`;
async function main() {
  const temp = temporaryFolder(),
    root = path.join(temp, 'tidepool');
  fs.mkdirSync(root);
  fs.symlinkSync(process.env.ALIGN52_TEST_JUPYTER, path.join(root, '.venv'), 'dir');
  const core = await pageService(temp);
  let browser, server;
  try {
    const records = scene('beside'),
      project = records.ids.projects.cuegrid;
    await core.rpc('project.add', { id: project, folder: root });
    const add = async (name, file, source) => {
      await core.rpc('pages.upload', { name: file, offset: 0, bytes: [...Buffer.from(source)] });
      await core.rpc('pages.edit', {
        project_id: project,
        edit: { kind: 'show', name, title: name, files: [file], pieces: [], threads: [], anchors: [] },
      });
    };
    await add(
      'Fastest split',
      'fastest.py',
      'splits = [48.2, 47.6, 46.9]\nprint(f"Fastest split: {min(splits)} s")',
    );
    await add('Session splits', 'splits.ipynb', JSON.stringify(notebook));
    await add('Poolside splits', 'poolside.tsx', react);
    await add('Training API', 'training.openapi.json', JSON.stringify(api));
    await add('Meet storage', 'meet.sql', schema);
    const folded = '<details class="forms-code-fold"><summary>Venue</summary>Pool</details>';
    await add('Authored page', 'agent.html', folded);
    await add(
      'Training record',
      'training.d.ts',
      'interface Training { session: { course: { venue: string } } }',
    );
    Object.assign(
      records.projects.find((p) => p.id === project),
      { name: 'Tidepool', folder: root },
    );
    records.pageSurfaceFixture = true;
    server = await serve(path.resolve(__dirname, '../ui/dist'));
    browser = await engine.launch();
    const page = await open(browser, {
      label: 'workspace',
      records,
      url: server.url,
      viewport: { width: 1280, height: 940 },
      dpr: 2,
      query: '?project=' + project,
      projectFixture: await core.connect(),
    });
    page.setDefaultTimeout(15000);
    await page.getByRole('button', { name: 'Pages', exact: true }).click();
    const pane = page.locator('.page-pane'),
      frame = page.frameLocator('iframe[title="Page content"]');
    const show = async (name) => {
      await page.getByLabel('Page name').fill(name);
      await page.getByRole('button', { name: 'Open page' }).click();
      await pane.locator('.kit-head-title').waitFor();
    };
    const save = async (name) => {
      if (!process.argv.includes('--pictures')) return;
      const out = process.argv[process.argv.indexOf('--pictures') + 1];
      fs.mkdirSync(out, { recursive: true });
      await pane.screenshot({ path: path.join(out, name + '.png') });
    };
    await show('fastest-split');
    await pane.getByRole('button', { name: 'Run this cell in Tidepool' }).click();
    await page
      .frameLocator('iframe[title="Python content"]')
      .getByText('Fastest split: 46.9 s', { exact: true })
      .waitFor();
    await save('python');
    await show('session-splits');
    await pane.getByRole('button', { name: 'Run cell 1 in Tidepool' }).click();
    await page
      .frameLocator('iframe[title="Cell 1 content"]')
      .getByText('3 splits recorded', { exact: true })
      .waitFor({ timeout: 40000 });
    await pane.getByRole('button', { name: 'Run cell 2 in Tidepool' }).click();
    await page.frameLocator('iframe[title="Cell 2 content"]').getByText('46.9 s', { exact: true }).waitFor();
    await save('notebook');
    await pane.getByRole('button', { name: 'Return to still' }).click();
    await pane.getByRole('button', { name: 'Run cell 2 in Tidepool' }).click();
    await page
      .frameLocator('iframe[title="Cell 2 content"]')
      .getByText(/name 'splits' is not defined/)
      .first()
      .waitFor({ timeout: 35000 });
    const life = {
      ...notebook,
      cells: [
        {
          cell_type: 'code',
          source: 'import os, pathlib\npathlib.Path("kernel.pid").write_text(str(os.getpid()))\nvalue = 41',
          outputs: [],
        },
        { cell_type: 'code', source: 'print(value + 1)', outputs: [] },
      ],
    };
    const pidFile = path.join(root, 'kernel.pid');
    const released = async (pid) => {
      for (let i = 0; i < 200; i++) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          if (error.code === 'ESRCH') return;
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail('The closed notebook still has a kernel.');
    };
    await add('Kernel lifetime', 'life.ipynb', JSON.stringify(life));
    for (const change of ['revision', 'close']) {
      await show('kernel-lifetime');
      await pane.getByRole('button', { name: 'Run cell 1 in Tidepool' }).click();
      await pane.getByRole('button', { name: 'Run cell 2 in Tidepool' }).click();
      await page
        .frameLocator('iframe[title="Cell 2 content"]')
        .getByText('42', { exact: true })
        .waitFor({ timeout: 35000 });
      // On the second revision the first cell must have written the new PID.
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (change === 'revision') {
        await add(
          'Kernel lifetime',
          'life.ipynb',
          JSON.stringify({ ...life, metadata: { ...life.metadata, revision: 2 } }),
        );
      } else {
        await pane.getByRole('button', { name: 'Close pages' }).click();
      }
      await released(pid);
      fs.unlinkSync(pidFile);
    }
    await page.getByRole('button', { name: 'Pages', exact: true }).click();
    await show('poolside-splits');
    await pane.getByRole('button', { name: 'Run preview in Tidepool' }).click();
    const live = page.frameLocator('iframe[title="Closed page view"]').frameLocator('iframe');
    await live.getByRole('heading', { name: 'Poolside splits' }).waitFor();
    await live.getByRole('button', { name: 'Lap 3' }).click();
    await live.getByRole('heading', { name: '46.9 seconds' }).waitFor();
    const { version } = await core.rpc('pages.content', {
      project_id: project,
      name: 'poolside-splits',
      offset: 0,
    });
    for (let i = 0; ; i++) {
      const saved = await core.rpc('pages.cell', {
        project_id: project,
        name: 'poolside-splits',
        version,
        action: { kind: 'read' },
      });
      if (saved?.text.includes('46.9 seconds')) break;
      assert.ok(i < 100, 'the latest React output reached the service');
      await new Promise((r) => setTimeout(r, 25));
    }
    await save('react-live');
    await pane.getByRole('button', { name: 'Return to still' }).click();
    await page
      .frameLocator('iframe[title="React still"]')
      .getByRole('heading', { name: 'Poolside splits', includeHidden: true })
      .waitFor();
    await save('react-still');
    await show('training-api');
    await frame.getByText('GET /sessions/{id}/splits', { exact: true }).waitFor();
    await save('openapi');
    await show('meet-storage');
    await frame.locator('.forms-code-entity').nth(9).waitFor();
    assert.equal(await frame.locator('.entity-name').count(), 10);
    await save('schema');
    await show('training-record');
    const summary = frame.locator('summary');
    await summary.click();
    assert.equal(await frame.locator('details[open]').count(), 1);
    await show('authored-page');
    await frame.getByText('Venue', { exact: true }).waitFor();
    await frame.locator('summary').click({ force: true });
    assert.equal(await frame.locator('details[open]').count(), 0);
    assert.equal(await frame.locator('body').evaluate((b) => b.inert), true);
    console.log(
      engine.name() +
        ': joined run forms, native disclosure boundary, ten tables and a fresh notebook after return passed.',
    );
  } finally {
    await browser?.close();
    await server?.close();
    await core.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
