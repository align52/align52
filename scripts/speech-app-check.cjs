// Speech on this Mac in the app itself: the debug build on a temporary data folder, passive, driven through its debug
// channel alone (app-driver.cjs). No microphone is opened, nothing is played aloud, and no key or click is sent to the
// system: what is "said" is a tone made in the page or a recording the check hands the page, which plays it into the
// same worklet a microphone feeds.
//
// What a covered window does to it (WebKit calls its page hidden; found when a run failed here while the person
// worked in another app): a page is asked for the microphone only while it is seen, the question of a hidden one
// being held until it shows, so the step that asks "got no answer"; and a recording under way ends the moment its
// window is covered, as letting go ends it (record.ts). A recording begun and ended behind another window is whole.
// So the window comes forward for the one question (`front`, the keyboard stays where it is) and goes back after
// it; behind a locked screen the question is not put, and that is said; and a part during which the window was
// covered, or lost the keyboard to another window, while it recorded is done once more: either ends a recording as
// letting go does (record.ts `lost`), which on GitHub's Mac runner cut one at 0.64 s.
//
//   node scripts/speech-app-check.cjs                      # the helper is the checks' own (speech-engine-fixture.py)
//   node scripts/speech-app-check.cjs --model <ggml file>  # then also the real helper with the real model
//
// First with the fixture helper and a small file standing in for the model: Settings says what is needed, Download
// fetches it (from a file:// address, by the same curl, checked by the same checksum), it is ready, a thought spoken
// goes through the page, the host and the helper and becomes a thought, words spoken into a field that holds text go
// into it, what the helper was fed is 16 kHz mono 16-bit with the tone in it, and no helper is left; Remove removes it.
//
// With --model (Whisper large-v3 turbo q5_0 in whisper.cpp's format, fetched once into a folder of your own: see
// host/src/speech.rs for its address and checksum) the app downloads that file the same way and writes down a German,
// an English and a mixed sentence, said by the Mac's voices into files (scripts/fixtures/speech/recordings.py): each ends as a
// thought with the right words, one as words in a field, and after each the page hears nothing and the helper's
// process is gone. It prints how long each took from the end of the recording, and the helper's memory.
const { temporaryFolder } = require('./test-folder.cjs');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, DEBUG, sleep, root } = require('./app-driver.cjs');

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const NAME = 'ggml-large-v3-turbo-q5_0.bin', SHA = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2';
const failures = [], lines = [];
const pass = (said) => lines.push('PASS  ' + said);
const note = (said) => lines.push('NOTE  ' + said);
const fail = (said, more = '') => (failures.push(said), lines.push(`FAIL  ${said}${more ? ': ' + more : ''}`));
const check = (ok, said, more) => (ok ? pass(said) : fail(said, more));
const running = (what) => { try { return execFileSync('pgrep', ['-f', what], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return []; } };

/** The page's part, the same for both helpers. */
function page(app) {
  const ask = (expr, a) => app.ask('workspace', expr, a);
  const row = () => ask(`[...document.querySelectorAll('.settings .set')].find((r) => r.querySelector('.t')?.textContent === 'Where your speech becomes text')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
  const press = (label) => ask(`([...document.querySelectorAll('.settings .set button')].find((b) => b.textContent === ${JSON.stringify(label)})?.click(), 1)`);
  const settings = async () => (await ask(`(__ws.open({ kind: 'settings', at: 'voice' }), 1)`), sleep(400));
  const later = async () => (await ask(`(__ws.dismiss(), document.querySelector('.welcome .wc')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), __ws.show('statistics'), 1)`), sleep(300));
  const quiet = () => app.until('workspace', `String(__speech.live()) + ' ' + __ws.records.dictations.size + ' ' + __speech.talk.id`, 'false 0 ', 8);
  /** Counts how often the page loses the window while it records, from now on: covered, or another window given the
   *  keyboard, each of which ends a recording (record.ts `lost`). */
  const watch = () => ask(`(window.__covered = 0, ((lost) => (document.addEventListener('visibilitychange', () => document.hidden && lost()), addEventListener('blur', lost), addEventListener('pagehide', lost)))(() => (__speech.live() || __speech.talk.asking) && __covered++), 1)`);
  const covered = () => ask(`window.__covered`);
  /** Whether the page is seen; a covered window comes forward first, until `back`. False behind a locked screen. */
  let forward = false;
  const seen = async () => !(await ask(`document.hidden`)) || (app.send('front'), (forward = true), app.until('workspace', `String(document.hidden)`, 'false', 3));
  const back = () => forward && (app.send('back'), (forward = false));
  return { ask, row, press, settings, later, quiet, watch, covered, seen, back };
}

async function withFixture(shots) {
  const tmp = temporaryFolder(path.join(os.tmpdir(), 'align52-speech-app-'));
  const model = path.join(tmp, 'model.bin'), says = path.join(tmp, 'says'), log = path.join(tmp, 'log');
  fs.writeFileSync(model, crypto.randomBytes(300000));
  fs.writeFileSync(says, 'Make the header stay on one line');
  fs.writeFileSync(log, '');
  const sum = crypto.createHash('sha256').update(fs.readFileSync(model)).digest('hex');
  const helper = path.join(root, 'host/scripts/speech-engine-fixture.py');
  const app = await launch({ exe: DEBUG, fixture: true, env: { ALIGN52_SPEECH_EXE: helper, ALIGN52_SPEECH_SOURCE: `file://${model} ${sum} 300000`, SPEECH_FIXTURE_SAYS: says, SPEECH_FIXTURE_LOG: log } });
  try {
    await app.prepare();
    const p = page(app), file = path.join(app.tmp, 'data/models', NAME);
    await p.watch();
    await p.ask(`(__speech.talk.source = 'tone')`);
    app.send('call put {"c":"prefs","id":"hold","patch":10}');
    app.send('call put {"c":"prefs","id":"speech_languages","patch":["de","en"]}');
    await sleep(400);
    await p.settings();
    check(/Needs a model first: Whisper large-v3 turbo/.test(await p.row()) && !fs.existsSync(file), 'Settings › Voice says what On this Mac needs, and nothing was fetched', await p.row());
    if (shots) await app.snapshot('workspace', path.join(shots, 'app-settings-needs.png'));
    await p.press('Download model');
    check(await app.until('workspace', `[...document.querySelectorAll('.settings .set .v')].map((v) => v.textContent).join('|')`, 'Ready, Whisper large-v3 turbo', 10) && fs.existsSync(file) && fs.readFileSync(file).equals(fs.readFileSync(model))
      && fs.readdirSync(path.dirname(file)).length === 1, 'Download fetches the model into the data folder, checked, and Settings says it is ready', await p.row());
    if (shots) await app.snapshot('workspace', path.join(shots, 'app-settings-ready.png'));
    await p.later();
    // A passive run is never given the microphone. This asks for it and records nothing: a refusal is the pass. Were
    // it ever granted, the track is stopped in the same breath, whenever the answer comes, and the check ends here,
    // loudly. The page must be seen to be asked at all (above).
    if (await p.seen()) {
      const asked = await p.ask(`Promise.race([navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => (s.getTracks().forEach((t) => t.stop()), 'GRANTED'), (e) => 'refused: ' + e.name),
        new Promise((r) => setTimeout(() => r('no answer in 10 s, the page ' + (document.hidden ? 'hidden' : 'seen')), 10000))])`);
      if (asked !== 'refused: NotAllowedError') {
        fail('A PASSIVE RUN WAS GIVEN THE MICROPHONE (or refused it in another way); its track was stopped at once and the check ends here', String(asked));
        return;
      }
      check((await p.quiet()) && running(helper).length === 0, 'a passive run is refused the microphone and nothing listens');
    } else note('the screen is locked or asleep, so the page was not asked for the microphone: a page that is not seen is not asked, and is given nothing; the host\'s rule is held by its own test (cargo test, granted)');
    p.back();
    // Wait until the page's AudioWorklet has actually delivered at least `minSec` of samples (>= Loud's 0.10 s / 3200 B
    // non-silence window in ui/src/speech/loud.ts), instead of sleeping a blind wall interval and letting go with < 0.10 s
    // on a slow soundless virtual Mac. If WebKit's AudioContext stalls at 0 samples (e.g. CoreAudio null-output HAL stall),
    // cancel cleanly and retry once with a fresh AudioContext; if still stalled, return stalled=true so the check fails
    // explicitly naming the missing runner audio precondition.
    const waitAudioSamples = async ({ minSec = 0.18, minWallMs = 0, maxWaitMs = 15000, label, restart }) => {
      const read = () => p.ask(`__speech.audio?.() ?? null`);
      for (let attempt = 0; attempt < 2; attempt++) {
        const started = Date.now();
        let last = null;
        while (Date.now() - started < maxWaitMs) {
          last = await read();
          const sec = last && last.rate ? last.frames / last.rate : 0;
          const elapsed = Date.now() - started;
          if (sec >= minSec && elapsed >= minWallMs) return { ok: true, audio: last, elapsedMs: elapsed, retried: attempt > 0 };
          // Detect an outright 0-sample stall after 2.5 s (audio clock barely advancing, zero worklet frames delivered).
          if (attempt === 0 && restart && elapsed >= 2500 && last && last.frames === 0) {
            note(`${label}: runner AudioContext stalled (${last.state}, clock=${last.time.toFixed(3)} s, frames=0 after ${elapsed} ms); cancelling and retrying once with a fresh AudioContext`);
            await p.ask(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), 1)`);
            await p.quiet();
            await restart();
            last = null;
            break;
          }
          await sleep(80);
        }
        if (last !== null) return { ok: false, audio: last, elapsedMs: Date.now() - started, retried: attempt > 0, stalled: last.frames === 0 || (last.rate ? last.frames / last.rate < minSec : true) };
      }
      const last = await read();
      return { ok: false, audio: last, elapsedMs: maxWaitMs, retried: true, stalled: true };
    };
    const audioSummary = (r) => {
      const a = r?.audio;
      const sec = a && a.rate ? (a.frames / a.rate).toFixed(3) : '0.000';
      return `audio=${a ? `${a.state} clock=${a.time.toFixed(3)}s frames=${a.frames} (${sec}s at ${a.rate}Hz)` : 'null'} elapsed=${r?.elapsedMs ?? 0}ms retried=${!!r?.retried}`;
    };

    // The Mac host sends the two edges to the workspace while Align52 is in the background.
    // Exercise that native webview and its real core with the generated tone.
    const project = await p.ask("[...__ws.records.projects.values()].find(p => p.kind === 'folder' && p.open).id");
    await p.ask(`(__ws.show(${JSON.stringify(project)}), 1)`);
    await p.later();
    await app.ask('workspace', "(__speech.talk.source = 'tone', true)");
    const lastProject = await app.until('workspace', "localStorage.getItem('align52.lastProject')", project, 5);
    const beforeHold = await p.ask("[...__ws.records.thoughts.keys()]");
    const edge = (action) => app.ask('workspace', `__TAURI_INTERNALS__.invoke('plugin:event|emit_to',{
      target:{kind:'WebviewWindow',label:'workspace'},event:'ui',payload:{do:${JSON.stringify(action)}}})`.replace(/\n/g,' '));
    const startBg = async () => {
      await edge('talk-down');
      return app.until('workspace', "__speech.live()", 'true', 5);
    };
    let live = await startBg();
    const sample3 = await waitAudioSamples({ minSec: 0.18, minWallMs: 600, label: 'background hold', restart: async () => { live = await startBg(); } });
    await edge('talk-up');
    const saved = sample3.ok && await app.until('workspace', `String(__ws.records.thoughts.size === ${beforeHold.length} &&
      document.querySelector('#session-sheet textarea')?.value.trim().length > 0)`.replace(/\n/g,' '), 'true', 10);
    const stopped = await app.until('workspace', "__speech.live()", 'false', 5);
    check(lastProject && live && sample3.ok && saved && stopped,
      'holding and releasing from another app puts words in New session and stops the microphone',
      JSON.stringify({lastProject, live, samples: audioSummary(sample3), saved, stopped, speech:await app.ask('workspace', '__speech.talk.said')}));
    await sleep(300);
    check(running(helper).length === 0, 'the helper is gone once it has answered', running(helper).join(' '));
    await p.ask("document.querySelector('#session-sheet').dispatchEvent(new Event('cancel',{cancelable:true}))");
    // Removed: the file is gone and Settings offers it again.
    await p.settings();
    await p.press('Remove speech model');
    check(await app.until('workspace', `[...document.querySelectorAll('.settings .set .v')].map((v) => v.textContent).join('|')`, 'Needs a model first', 5) && !fs.existsSync(file), 'Remove removes the model', await p.row());
    // A model that is there and cannot be read: said where the person is, and Settings offers the download again.
    // Held through the talk key's edges until the helper has reported it, so a short press cannot end it as a click.
    fs.writeFileSync(file, Buffer.concat([Buffer.from('damaged'), Buffer.alloc(300000 - 7)]));
    await p.later();
    await p.settings();
    await p.later();
    await edge('talk-down');
    const told = await app.until('workspace', `__speech.talk.said`, 'The local speech model is missing or damaged.', 6);
    await edge('talk-up');
    await p.ask("document.querySelector('#session-sheet')?.dispatchEvent(new Event('cancel',{cancelable:true}))");
    await p.settings();
    check(told && (await p.quiet()) && !fs.existsSync(file) && /Needs a model first/.test(await p.row()) && running(helper).length === 0,
      'a model the helper cannot read is said in words, with what to do; it is removed, Settings offers it again and nothing is left listening',
      JSON.stringify({ said: await p.ask(`__speech.talk.said`), file: fs.existsSync(file), row: await p.row(), helpers: running(helper).length }));
    if (shots) await app.snapshot('workspace', path.join(shots, 'app-damaged.png'));
    return await p.covered();
  } finally {
    await app.quit();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function withModel(model, shots) {
  const bytes = fs.statSync(model).size;
  const app = await launch({ exe: DEBUG, fixture: true, env: { ALIGN52_SPEECH_SOURCE: `file://${model} ${SHA} ${bytes}` } });
  const helper = path.join(app.tmp, 'data/models', NAME);
  try {
    await app.prepare();
    const p = page(app);
    await p.watch();
    await p.ask(`(__speech.talk.source = 'tone')`);
    app.send('call put {"c":"prefs","id":"hold","patch":10}');
    app.send('call put {"c":"prefs","id":"speech_languages","patch":["de","en"]}');
    await p.settings();
    await p.press('Download model');
    const seen = await app.until('workspace', `[...document.querySelectorAll('.settings .set .v')].map((v) => v.textContent).join('|')`, 'Downloading ', 5);
    if (shots) await app.snapshot('workspace', path.join(shots, 'app-downloading.png'));
    const t0 = Date.now();
    const ready = await app.until('workspace', `[...document.querySelectorAll('.settings .set .v')].map((v) => v.textContent).join('|')`, 'Ready, Whisper large-v3 turbo, 574 MB', 120);
    check(seen && ready && fs.statSync(helper).size === bytes, `the real model (${Math.round(bytes / 1e6)} MB) is fetched with its progress shown, checked against its SHA-256 and ready (${((Date.now() - t0) / 1000).toFixed(1)} s from a file on this machine)`, await p.row());
    await p.press('Remove speech model');
    check(await app.until('workspace', `[...document.querySelectorAll('.settings .set .v')].map((v) => v.textContent).join('|')`, 'Needs a model first', 5) && !fs.existsSync(helper), 'Remove removes the real model');
    return await p.covered();
  } finally {
    await app.quit();
  }
}

(async () => {
  const shots = arg('--shots');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  // A part in which something went wrong while the window was covered as it recorded is done once more: the
  // recording ended there as the recorder is built to end it, and the part says nothing about the app.
  const part = async (run) => {
    for (let again = 0, had = failures.length; ; again++) {
      const covered = await run();
      if (failures.length === had || !covered || again) return console.log(lines.splice(0).join('\n'));
      (failures.length = had), (lines.length = 0);
      console.log('NOTE  the check\'s window was covered or lost the keyboard while it recorded, which ends a recording as letting go does: this part is done once more');
    }
  };
  await part(() => withFixture(shots));
  const model = arg('--model');
  if (model) await part(() => withModel(model, shots));
  else console.log('NOTE  the real helper was not run: no --model was given');
  console.log(failures.length ? `FAIL  speech on this Mac in the app: ${failures.length} things wrong` : `PASS  speech on this Mac works in the app${model ? ', with the real helper and model too' : ' with the checks\' helper'}`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
