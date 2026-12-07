const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  readline = require('node:readline');
const { spawn, spawnSync } = require('node:child_process'),
  { once } = require('node:events');
const repo = path.resolve(__dirname, '..'),
  {pageService} = require(path.join(repo, 'scripts/page-service.cjs'));
const { temporaryFolder } = require(path.join(repo, 'scripts/test-folder.cjs'));
const { timelineFixture, verifyReport } = require('./fixtures/timeline.cjs');
(async () => {
  if (process.platform !== 'darwin') throw Error('This fixture requires a macOS Review build.');
  const temp = temporaryFolder('/private/tmp/align52-native-pages-'),
    root = path.join(temp, 'Tidepool');
  const home = path.join(temp, 'home'),
    data = path.join(temp, 'data'),
    sys = '/usr/bin:/bin:/usr/sbin:/sbin';
  const profile = '(version 1)(allow default)(deny file-write* (subpath "' + os.userInfo().homedir + '"))';
  const exe =
    process.env.ALIGN52_FIXTURE_CORE ||
    path.join(
      repo,
      'host/binaries/align52-' + (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-apple-darwin',
    );
  const env = {
    PATH: sys,
    LANG: 'en_US.UTF-8',
    HOME: home,
    USERPROFILE: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    ALIGN52_PAGE_FIXTURE: '1',
    ALIGN52_DEBUG: '1',
    ALIGN52_PASSIVE: '1',
    ALIGN52_DATA: data,
    ALIGN52_CORE_EXE: exe,
    ALIGN52_CORE_BUILD: '4.0.1+pages-fixture',
  };
  fs.mkdirSync(path.join(root, '.align52/project'), { recursive: true });
  const core = await pageService(temp, undefined, env, exe);
  const { files, requests, close } = await timelineFixture(root);
  let host, watchdog;
  try {
    const proj = '01930000-0000-7000-8000-000000000033';
    await core.rpc('project.add', { id: proj, folder: root });
    const other = spawnSync(exe, ['show', 'private-note.html', 'other-page.js'], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    if (other.status !== 0) throw Error(other.stderr);
    const show = spawnSync(exe, ['show', ...files], { cwd: root, env, encoding: 'utf8' });
    if (show.status !== 0) throw Error(show.stderr);
    host = spawn('/usr/bin/sandbox-exec', ['-p', profile, path.join(repo, 'host/target/debug/align52-app')], {
      cwd: temp,
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const events = [],
      listeners = new Set();
    readline.createInterface({ input: host.stdout }).on('line', (line) => {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      events.push(e);
      if (e.event === 'page-fixture') console.log('Page report:', JSON.stringify(e.result));
      for (const cb of listeners) cb(e);
    });
    const wait = (matches, from = 0) =>
      new Promise((resolve, reject) => {
        const had = events.slice(from).find(matches);
        if (had) return resolve(had);
        const cb = (e) => {
          if (matches(e)) {
            clearTimeout(timer);
            listeners.delete(cb);
            resolve(e);
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(cb);
          reject(
            Error(
              'Fixture event missing: ' +
                events
                  .slice(-7)
                  .map((e) => JSON.stringify(e).slice(0, 200))
                  .join(' '),
            ),
          );
        }, 28000);
        listeners.add(cb);
      });
    const send = (s) => host.stdin.write(s + '\n');
    watchdog = setTimeout(() => host.kill(), 90000);
    watchdog.unref();
    await wait((e) => e.event === 'ready');
    await wait((e) => e.event === 'page-ready');
    let serial = 0;
    async function evaluate(code) {
      const id = ++serial;
      send(
        'eval workspace (async()=>{try{return {id:' +
          id +
          ',result:await (' +
          code.replaceAll('\n', ' ') +
          ')}}catch(e){return {id:' +
          id +
          ',error:String(e)}}})()',
      );
      const reply = await wait((e) => e.event === 'report' && e.data?.id === id);
      if (reply.data.error) throw Error(reply.data.error);
      return reply.data.result;
    }
    const act = (fn) => evaluate('(' + fn.toString() + ')()');
    const assert = require('node:assert/strict');
    const widthArg = process.argv.indexOf('--width');
    const width = widthArg < 0 ? 1440 : Number(process.argv[widthArg + 1]);
    assert.ok([720,1440].includes(width));
    send('resize workspace ' + width + ' 900');
    send('show project:' + proj);
    send('front');
    // Wait inside the fixture's workspace, then use the mounted board controls.
    async function element(selector) {
      await evaluate(`new Promise(resolve => {
        const get = () => document.querySelector(${JSON.stringify(selector)});
        if (get()) return resolve(true);
        const observer = new MutationObserver(() => {
          if (get()) { observer.disconnect(); resolve(true); }
        });
        observer.observe(document.body, {subtree:true, childList:true, attributes:true});
      })`);
    }
    await element('.project-tab .tab');
    await act(() => document.querySelector('.project-tab .tab').click());
    async function openTile(name) {
      await element('.zoom-bar');
      await act(() => {
        const bar = document.querySelector('.zoom-bar');
        bar.value = String(Math.round(1000 * Math.log(10) / Math.log(50)));
        bar.dispatchEvent(new Event('input', {bubbles:true}));
      });
      const tile = '[data-board-key="' + name + '"] .kit-tile';
      await element(tile);
      await evaluate('document.querySelector(' + JSON.stringify(tile) + ').dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))');
    }
    if (!process.argv.includes('--react-only')) {
      await openTile('tide-window');
      const still = await act(async () => {
        const wait = (f) =>
          new Promise((r) => {
            if (f()) return r(f());
            const obs = new MutationObserver(() => {
              if (f()) {
                obs.disconnect();
                r(f());
              }
            });
            obs.observe(document.body, { subtree: true, attributes: true, childList: true });
          });
        const frame = await wait(() => document.querySelector('.person-still iframe'));
        if (!frame.contentDocument?.querySelector('#reading')) {
          await new Promise(resolve => {
            const watch = () => {
              const doc = frame.contentDocument;
              if (!doc) return;
              if (doc.querySelector('#reading')) return resolve();
              const observer = new MutationObserver(() => {
                if (doc.querySelector('#reading')) { observer.disconnect(); resolve(); }
              });
              observer.observe(doc, {subtree:true, childList:true});
            };
            frame.addEventListener('load', watch, {once:true});
            watch();
          });
        }
        return frame.contentDocument.querySelector('#reading').textContent;
      });
      assert.equal(still, '24 minutes (still)');
      // WebKit can suspend animation frames in an occluded window. Present just
      // this fixture window using its nonactivating command; the keyboard stays put.
      send('front');
      const viewport = await act(() => ({width: innerWidth, height: innerHeight, visibility: document.visibilityState}));
      console.log('Review viewport:', JSON.stringify(viewport));
      assert.equal(viewport.width, width);
      await act(() => {
        localStorage.setItem('align52-page-test', 'workspace');
        sessionStorage.setItem('align52-page-test', 'workspace');
        [...document.querySelectorAll('button')].find((e) => e.textContent === 'Run page').click();
      });
      const proof = await wait(
        (e) => e.event === 'page-fixture-disposed' || (e.event === 'page-fixture' && !e.result?.stage),
      ).catch(async (error) => {
        const pane = await act(() => [
          document.querySelector('.page-pane')?.innerText,
          document.querySelector('.page-live-surface')?.getBoundingClientRect(),
          { visibility: document.visibilityState, screen: [screen.width, screen.height] },
        ]);
        throw Error(error.message + '; pane ' + JSON.stringify(pane));
      });
      if (proof.event === 'page-fixture-disposed')
        throw Error(
          'Child closed before readiness: ' +
            (await act(() => document.querySelector('.page-pane')?.innerText)),
        );
      const { slider, ...report } = proof.result;
      verifyReport(report);
      assert.ok(Number.isFinite(slider?.x) && Number.isFinite(slider?.y));
      send(`page-click workspace ${slider.x} ${slider.y}`);
      const changed = await wait(e => e.result?.stage === 'Slider redrawn');
      assert.equal(changed.result.visibility, 'visible');
      assert.equal(changed.result.trusted, true);
      assert.equal(changed.result.value, 50);
      assert.equal(changed.result.reading, '50 minutes (live)');
      assert.ok(Math.abs(changed.result.width - changed.result.track * 0.5) < 1);
      assert.deepEqual(changed.result.pixel, [40,117,119,255]);
      assert.deepEqual(changed.result.nextPixel, [0,0,0,0]);
      assert.deepEqual(requests, []);
      const dest = process.argv.indexOf('--pictures');
      if (dest > 0) {
        const file = path.join(temp, 'native-slider.png');
        send('page-snapshot workspace ' + file);
        assert.equal((await wait(e => e.event === 'page-snapshot')).ok, true);
        fs.mkdirSync(process.argv[dest + 1], {recursive: true});
        fs.copyFileSync(file, path.join(process.argv[dest + 1], 'native-running-' + width + '.png'));
      }
      console.log('Native child WKWebView:', JSON.stringify(proof.result));
      await act(() =>
        [...document.querySelectorAll('button')].find((e) => e.textContent === 'Return to still').click(),
      );
      await wait((e) => e.event === 'page-fixture-disposed');
      if (process.argv.includes('--html-only')) {
        console.log('Returned to still and released the native HTML child.');
        return;
      }
    }
    send('front');
    const file = 'poolside.tsx';
    await core.rpc('pages.upload', {
      name: file,
      offset: 0,
      bytes: [
        ...Buffer.from(
          fs.readFileSync(path.join(root, 'refusals.js'), 'utf8') + `
          type Lap = number;
          export default function App() {
            const lap: Lap = 47;
            const [report, setReport] = React.useState(null);
            React.useEffect(() => { checkRefusals().then(setReport) }, []);
            return <main><h2>{lap} seconds in React</h2>
              {report && <pre>{JSON.stringify(report)}</pre>}</main>;
          }`,
        ),
      ],
    });
    await core.rpc('pages.edit', {
      project_id: proj,
      edit: { kind: 'show', files: [file], name: 'poolside', threads: [], anchors: [], pieces: [] },
    });
    await openTile('poolside');
    await act(async () => {
      const key = () =>
        [...document.querySelectorAll('.page-pane button')].find(
          (e) => e.textContent.startsWith('Run preview') && !e.disabled,
        );
      if (!key())
        await new Promise((resolve) => {
          const obs = new MutationObserver(() => {
            if (key()) {
              obs.disconnect();
              resolve();
            }
          });
          obs.observe(document.body, { subtree: true, attributes: true, childList: true });
        });
      key().click();
    });
    const { version } = await core.rpc('pages.content', { project_id: proj, name: 'poolside', offset: 0 });
    let preview;
    for (let i = 0; i < 100; i++) {
      preview = await core.rpc('pages.cell', {
        project_id: proj,
        name: 'poolside',
        version,
        action: { kind: 'read' },
      });
      if (preview?.text?.includes('</pre>')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(preview?.text ?? '', /47 seconds in React/);
    const report = JSON.parse(preview.text.match(/<pre>([^<]+)<\/pre>/)[1]);
    const checks = 'network image socket file globals webkit edge app local session cookies popup navigate peer'.split(' ');
    assert.deepEqual(report, Object.fromEntries(checks.map(key => [key, true])));
    assert.deepEqual(requests, []);
    console.log('Native React refusals:', JSON.stringify(report));
    const beforeClose = events.length;
    await act(() =>
      [...document.querySelectorAll('.page-pane button')]
        .find((e) => e.textContent === 'Return to still')
        .click(),
    );
    await wait((e) => e.event === 'page-fixture-disposed', beforeClose);
    console.log('The native child rendered compiled TSX and stored its still.');
    send('back');
    console.log('Returned to still and released the native child.');
  } finally {
    clearTimeout(watchdog);
    if (host && host.exitCode === null && host.signalCode === null) {
      const exited = once(host, 'exit');
      host.stdin.end('quit\n');
      const stop = setTimeout(() => host.kill(), 3500);
      await exited;
      clearTimeout(stop);
    }
    await core.close();
    await close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
