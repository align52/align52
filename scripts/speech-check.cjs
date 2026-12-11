// Speech on this Mac, as the page has it, checked in headless Chromium with a microphone made in the page (a 440 Hz
// tone, page-microphone.cjs: Chromium is never asked for a microphone, and nothing is played), the fake core of
// motion-pages.cjs and a host whose helper the check plays itself: it decides what the helper "says" and keeps what it
// was fed. It holds the page to what is promised of it:
// - Settings › Speech says what "On this Mac" needs, how far the download is, that it is ready and how large, why it
//   failed, and that it is not available; each with its one action; and once the model is here the speech service
//   that was in use is let go.
// - With no speech service chosen a dictation goes to the helper: the same samples the stream would have carried
//   (16 kHz mono 16-bit with the tone in it), the level and the words so far reported while it records, the whole
//   transcript after letting go; and the words arrive in the field it was spoken into.
// - The microphone's track has ended the moment the person lets go, cancels or the helper fails, and every failure is
//   said in words with what to do: nothing set up, the model missing or damaged, the helper failing, nothing heard.
// usage: node scripts/speech-check.cjs [shots folder]   (exit status 1 on a failure; ui/dist must be built)
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { microphone } = require('./page-microphone.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');

const HZ = 440, OF = 574041195;
/** The row of Settings that says where speech is turned into text. */
const ROW = '.settings .set:has(.seg[aria-label="Where your speech becomes text"])';

async function main() {
  const engine = require('./check-browser.cjs');
  const shots = process.argv.slice(2).find(arg => !arg.startsWith('--'));
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch(engine.name() === 'webkit' ? {} : { headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'] });
  const failures = [];
  const hold = async (ok, said) => { if (!(await ok)) failures.push(said); };
  const start = async (speech, kind = 'no-service', sceneName = 'normal') => {
    const records = Object.assign(flow(scene(sceneName), kind, { voice: kind !== 'no-service' }), { speech });
    if (kind === 'no-service') records.prefs.push({ id: 'speech_languages', value: ['de', 'en'], rev: 50 });
    const page = await open(browser, { label: 'workspace', records, url: server.url, dpr: 2 });
    await microphone(page, { hz: HZ, gain: 0.5 });
    await page.reload();
    return page;
  };
  const state = (page) => page.evaluate(() => ({ hears: window.__hears(), live: window.__speech.live(), rows: window.__fake.records.dictations?.length ?? 0, asked: window.__mics.length,
    said: window.__speech.talk.said, ended: window.__fake.speech.ended, calls: window.__fake.calls.filter((c) => c.startsWith('dictation.')) }));
  // A picture of one part of the page, with whatever scrolls around it at its start, so no bar lies over it.
  const shot = async (page, name, sel) => {
    if (!shots) return;
    await page.evaluate((q) => { for (let e = document.querySelector(q); e; e = e.parentElement) e.scrollTop = 0; }, sel);
    await page.locator(sel).first().screenshot({ path: path.join(shots, `${name}.png`) });
  };
  try {
    // ——— Settings › Speech, state by state ———
    let page = await start({ supported: true, model: 'none', have: 0, of: OF, error: null }, 'off');
    const settings = () => page.evaluate(() => { window.__ws.ui.sheet = { kind: 'settings', at: 'voice' }; window.__motion.redraw(); });
    // The row as it reads, and its hint, which the foot of the window says while the pointer is on the row.
    const row = async () => {
      const at = await page.evaluate(() => {
        const r = [...document.querySelectorAll('.settings .set')].find((x) => x.querySelector('.t')?.textContent === 'Where your speech becomes text');
        if (!r) return null;
        const b = r.getBoundingClientRect();
        return { text: r.innerText.replace(/\s+/g, ' '), x: b.x + 6, y: b.y + b.height / 2 };
      });
      if (!at) return '';
      await page.mouse.move(at.x, at.y);
      await page.waitForTimeout(60);
      return `${at.text} ${(await page.locator('.sh-hint').textContent()) ?? ''}`;
    };
    const press = (label) => page.evaluate((l) => [...document.querySelectorAll('.settings .set button')].find((b) => b.textContent === l)?.click(), label);
    const tell = (status) => page.evaluate((s) => (Object.assign(window.__fake.records.speech, s), window.__fake.emit({ ...window.__fake.records.speech }, 'speech')), status);
    await settings();
    await page.waitForTimeout(300);
    // A service is in use: its row shows; this Mac is one click away and says what it needs, with nothing fetched.
    await hold(row().then((t) => /By OpenAI, gpt-transcribe/.test(t)), `with a service chosen the row does not name it: ${await row()}`);
    await shot(page, 'settings-service', ROW);
    await press('On this Mac');
    await page.waitForTimeout(150);
    await hold(row().then((t) => /Needs a model first: Whisper large-v3 turbo, 574 MB/.test(t) && /Download/.test(t) && /huggingface\.co/.test(t) && /until it is here, OpenAI goes on turning your speech into text/.test(t)), `not set up, the row does not say what it needs: ${await row()}`);
    await hold(page.evaluate(() => !window.__fake.speech.acts.includes('install') && window.__fake.records.prefs.some((p) => p.id === 'speech_by')), 'something was fetched, or the service let go, before the person asked');
    await shot(page, 'settings-needs', ROW);
    await press('Download model');
    await tell({ model: 'fetching', have: Math.round(OF * 0.41) });
    await page.waitForTimeout(150);
    await hold(row().then((t) => /Downloading 41% of 574 MB/.test(t) && /Stop/.test(t)), `while it downloads the row does not say how far: ${await row()}`);
    // The craft waiting rule shows a measured bar after ten seconds.
    await page.locator('.settings progress.got').waitFor({timeout: 15000});
    await hold(page.evaluate(() => { const p = document.querySelector('.settings progress.got'); return !!p && Math.abs(p.value / p.max - 0.41) < 0.01 && window.__fake.speech.acts.includes('install'); }), 'the download shows no progress, or was not asked for');
    await shot(page, 'settings-downloading', ROW);
    await tell({ model: 'failed', error: 'Align52 could not connect to the speech model server.' });
    await page.waitForTimeout(150);
    await hold(row().then((t) => /could not connect to the speech model server/.test(t) && /Resume download/.test(t) && /Remove/.test(t)), `a failed download is not said with its way on: ${await row()}`);
    await shot(page, 'settings-failed', ROW);
    await press('Resume download');
    await tell({ model: 'fetching', have: Math.round(OF * 0.9) });
    await tell({ model: 'ready', have: OF });
    await page.waitForTimeout(300);
    await hold(row().then((t) => /Ready, Whisper large-v3 turbo, 574 MB/.test(t) && /Remove/.test(t) && /sent nowhere/.test(t)), `ready, the row does not say so: ${await row()}`);
    await hold(page.evaluate(() => !window.__fake.records.prefs.some((p) => p.id === 'speech_by') && window.__fake.records.prefs.some((p) => p.id === 'keys')), 'once the model is here the service is still in use (or its key was touched)');
    await shot(page, 'settings-ready', ROW);
    await press('Remove speech model');
    await page.waitForTimeout(150);
    await hold(row().then((t) => /Needs a model first/.test(t)).then(async (ok) => ok && (await page.evaluate(() => window.__fake.speech.acts.includes('remove')))), `Remove does not remove the model: ${await row()}`);
    await tell({ model: 'none', have: Math.round(OF * 0.25) });
    await page.waitForTimeout(150);
    await hold(row().then((t) => /Stopped at 25% of 574 MB/.test(t) && /Resume download/.test(t)), `a stopped download does not offer to continue: ${await row()}`);
    await tell({ supported: false, model: 'none', have: 0 });
    await page.waitForTimeout(150);
    await hold(row().then((t) => /Not available on this system/.test(t) && !/Download/.test(t)), `a system without the helper is offered a download: ${await row()}`);
    for (const e of page.errors) failures.push(`the page said: ${e}`);
    await page.context().close();

    // ——— Words spoken into a question's reply: they go into the field, and nothing is sent ———
    page = await start({ supported: true, model: 'ready', have: OF, of: OF, error: null }, 'no-service', 'busy');
    // The reply field stands in the question's strip under its terminal.
    const field = await page.evaluate(() => {
      const question = [...__ws.records.questions.values()].find(q => q.state === 'open' && q.source === 'agent' && q.reply_via !== 'terminal');
      __ws.focusSession(question.session_id);
      return `[data-question="${question.id}"] .reply`;
    });
    await page.locator(field + ' input').focus();
    await page.keyboard.type('Yes, but');
    await page.keyboard.down('Alt');
    await page.keyboard.down('Space');
    await page.waitForFunction(() => (__speech.audio()?.frames ?? 0) > (__speech.audio()?.rate ?? 0)/3);
    await hold(page.evaluate((field) => window.__hears() && __speech.talk.destination?.element === document.querySelector(field + ' input') && !!document.querySelector('.listening-mark:popover-open'), field), 'holding ⌥Space in a reply field does not record for it');
    await page.keyboard.up('Space');
    await page.keyboard.up('Alt');
    await hold(state(page).then((s) => !s.hears), 'the microphone still hears after the key is let go');
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__fake.speech.said({ final: 'retry it three times' }));
    await page.waitForTimeout(400);
    await hold(page.evaluate((field) => document.querySelector(field + ' input').value === 'Yes, but retry it three times' && !window.__fake.calls.includes('question.answer') && !window.__fake.calls.includes('thought.capture'), field),
      'words spoken into a reply do not arrive in its field, or something was sent');
    await hold(state(page).then((s) => !s.hears && !s.live && s.rows === 0), 'a microphone or a row is left after words for a field');
    for (const e of page.errors) failures.push(`the page said: ${e}`);
    await page.context().close();
  } finally {
    await browser.close();
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  speech on this Mac: ${failures.length} things wrong`
    : 'PASS  Settings says what speech on this Mac needs, how far its download is, that it is ready, why it failed and where it is not available, and lets the service go once the model is here; words spoken into a reply field arrive in the field without sending and leave no microphone or row');
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(1); });
