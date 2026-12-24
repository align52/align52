// Voice, recorded by the page, checked in headless Chromium with a microphone made in the page: a 440 Hz tone
// (page-microphone.cjs: Chromium is never asked for a microphone, and nothing is played). The page's real recorder
// runs: the worklet, the conversion and the stream, against the fake core of motion-pages.cjs, which keeps the bytes.
// Words spoken into a question's reply go into its field with nothing sent, and the microphone stops on release.
// usage: node scripts/voice-check.cjs   (exit status 1 on a failure; ui/dist must be built)
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { microphone } = require('./page-microphone.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');

const HZ = 440;

async function main() {
  const engine = require('./check-browser.cjs');
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch(engine.name() === 'webkit' ? {} : { headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'] });
  const failures = [];
  const hold = async (page, ok, said) => { if (!(await ok)) failures.push(said); };
  const state = (page) => page.evaluate(() => ({ hears: window.__hears(), live: window.__speech.live(), rows: window.__fake.records.dictations?.length ?? 0, asked: window.__mics.length }));
  try {
    // Words spoken into a text field, ⌥Space held on the keyboard: they go into the field, and nothing is sent.
    const page = await open(browser, { label: 'workspace', records: Object.assign(flow(scene('busy'), 'off'), { hears: { text: 'retry it three times' } }), url: server.url, dpr: 1 });
    await microphone(page, { hz: HZ, gain: 0.5 });
    await page.reload();
    await page.locator('.newt').click();
    const field = '.pane.focus .new-composer textarea';
    await page.locator(field).waitFor();
    await page.locator(field).focus();
    await page.keyboard.type('Yes, but');
    await page.keyboard.down('Alt');
    await page.keyboard.down('Space');
    await page.waitForFunction(() => (__speech.audio()?.frames ?? 0) > (__speech.audio()?.rate ?? 0)/3);
    await hold(page, page.evaluate((field) => window.__hears() && __speech.talk.destination?.element === document.querySelector(field) && !!document.querySelector('.listening-mark:popover-open'), field), 'holding ⌥Space in a text field does not record for it');
    await page.keyboard.up('Space');
    await page.keyboard.up('Alt');
    await hold(page, state(page).then((s) => !s.hears), 'the microphone still hears after the key is let go');
    await page.waitForFunction(() => !__speech.talk.id);
    await hold(page, page.evaluate((field) => document.querySelector(field).value === 'Yes, but retry it three times' && !window.__fake.calls.includes('thought.capture'), field),
      'words spoken into a text field do not arrive in it, or something was sent');
    await hold(page, state(page).then((s) => !s.hears && !s.live && s.rows === 0), 'a microphone or a row is left after words for a field');
    for (const e of page.errors) failures.push(`the page said: ${e}`);
    await page.context().close();
  } finally {
    await browser.close();
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  voice: ${failures.length} things wrong` : 'PASS  words spoken into a text field go into it with nothing sent and leave no microphone or row');
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
