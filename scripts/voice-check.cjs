// Voice, recorded by the page, checked in headless Chromium with a microphone made in the page: a 440 Hz tone
// (page-microphone.cjs: Chromium is never asked for a microphone, and nothing is played). The page's real recorder
// runs: the worklet, the conversion and the stream, against the fake core of motion-pages.cjs, which keeps the bytes.
// It holds the page to what is promised of it: the microphone is asked for only when voice is first used; what
// arrives on the stream is 16 kHz mono 16-bit with the tone in it, as long as it was held; the microphone's track has
// ended the moment the person lets go, cancels, the page loses the window, or the core closes the stream; a thought
// spoken into the empty Composer is captured, and words spoken into a reply go into its field with nothing sent.
// usage: node scripts/voice-check.cjs   (exit status 1 on a failure; ui/dist must be built)
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { microphone, askedForVoice, talkKeyCentre } = require('./page-microphone.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');

const HZ = 440;
/** What the fake core got on the dictation's stream: its length, loudest sample and the pitch of its zero crossings,
 *  from the first to the last (the microphone made in the page is silent for its first moment; a gap after that still
 *  lowers the pitch). */
const heard = () => {
  const all = Object.values(window.__fake.heard), h = all[all.length - 1];
  if (!h) return null;
  const bytes = Uint8Array.from(h.bytes), view = new DataView(bytes.buffer), s = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) s.push(view.getInt16(i, true));
  const seconds = s.length / 16000, at = s.flatMap((v, i) => (i > 0 && s[i - 1] < 0 !== v < 0 ? [i] : []));
  const hz = at.length > 1 ? (at.length - 1) / 2 / ((at[at.length - 1] - at[0]) / 16000) : 0;
  return { odd: bytes.length % 2, seconds, peak: Math.max(0, ...s.map(Math.abs)), hz };
};

async function main() {
  const engine = require('./check-browser.cjs');
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch(engine.name() === 'webkit' ? {} : { headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'] });
  const failures = [];
  const hold = async (page, ok, said) => { if (!(await ok)) failures.push(said); };
  const state = (page) => page.evaluate(() => ({ hears: window.__hears(), live: window.__speech.live(), rows: window.__fake.records.dictations?.length ?? 0, asked: window.__mics.length }));
  try {
    // A thought spoken into the empty Composer, the microphone control held with the pointer.
    let page = await open(browser, { label: 'workspace', records: flow(scene('normal'), 'off'), url: server.url, dpr: 1 });
    await microphone(page, { hz: HZ, gain: 0.5 });
    await page.reload();
    await hold(page, state(page).then((s) => s.asked === 0 && !s.hears), 'the microphone is asked for before voice is used');
    await page.mouse.move(...(await talkKeyCentre(page)));
    await page.mouse.down();
    // Held 2.2 s from when the microphone hears, which on a busy machine is a moment after the press. One that never
    // hears ends the check, said as what it is: nothing after it could be checked.
    if (!(await page.waitForFunction(() => window.__hears(), null, { timeout: 5000 }).then(() => true, () => false))) {
      const s = await state(page);
      throw new Error(`the microphone has not started 5 s after the press (${s.asked ? 'its track is not live' : 'no microphone was given to the page'}: ${JSON.stringify(s)})`);
    }
    await page.waitForTimeout(2200);
    await hold(page, state(page).then((s) => s.asked === 1 && s.hears && s.live && s.rows === 1), 'holding the microphone control does not record');
    await hold(page, page.evaluate(() => window.__asked).then(askedForVoice), `the microphone was not asked for once, for its sound alone in one channel with no voice processing: ${JSON.stringify(await page.evaluate(() => window.__asked))}`);
    await hold(page, page.evaluate(() => /Listening/.test(document.querySelector('.capture textarea')?.placeholder ?? '') && Number(document.querySelector('.capture .lvl')?.style.getPropertyValue('--l')) > 0.3), 'the row does not show the level while recording');
    await page.mouse.up();
    // Let go: the track has ended by the next turn of the page, before the core has said anything.
    await hold(page, state(page).then((s) => !s.hears), 'the microphone still hears after letting go');
    await page.waitForTimeout(1500);
    const h = await page.evaluate(heard);
    if (!h || h.odd || Math.abs(h.seconds - 2.2) > 0.6 || Math.abs(h.hz - HZ) > 6 || Math.abs(h.peak - 16383) > 1200) failures.push(`the recording on the stream is not 16 kHz mono 16-bit with the tone in it: ${JSON.stringify(h)}`);
    await hold(page, page.evaluate(() => window.__fake.records.thoughts.some((t) => t.source === 'voice') && [...__ws.records.thoughts.values()].some(t => t.mode === 'ask' && t.project_id && t.text === 'Make the header stay on one line')), 'a spoken thought is not captured for the project');
    await hold(page, state(page).then((s) => !s.hears && !s.live && s.rows === 0), 'a microphone or a row is left after a spoken thought');
    console.log(`recorded: ${h ? `${h.seconds.toFixed(2)} s, ${Math.round(h.hz)} Hz, peak ${h.peak}` : 'nothing'}`);
    // Escape while recording; then a recording a click keeps on, ended by the page losing the window, and by the core.
    await page.evaluate(() => { window.__fake.records.thoughts = window.__fake.records.thoughts.filter((t) => t.source !== 'voice'); window.__speech.cap.sent = null; window.__motion.redraw(); });
    await page.waitForTimeout(200);
    for (const [how, end] of [
      ['Escape', () => page.keyboard.press('Escape')], ['the page losing the window', () => page.evaluate(() => window.dispatchEvent(new Event('blur')))],
      ['the core closing the stream', () => page.evaluate(() => window.__fake.close())],
    ]) {
      await page.mouse.click(...(await talkKeyCentre(page)));
      await page.waitForTimeout(900);
      await hold(page, state(page).then((s) => s.hears && s.live), `a click on the microphone control does not keep it on (before ${how})`);
      await end();
      await page.waitForTimeout(150);
      await hold(page, state(page).then((s) => !s.hears && !s.live), `the microphone still hears after ${how}`);
      await page.waitForTimeout(1200);
      await page.evaluate(() => { const f = window.__fake; f.records.thoughts = f.records.thoughts.filter((t) => t.source !== 'voice'); window.__speech.cap.sent = null; window.__motion.redraw(); });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
    // A service error belongs to the recording that was released. Dismiss its
    // own row, then check that the next task can choose an agent again.
    const reason = 'The speech service failed (500): The model is on fire';
    const before = await page.evaluate(error => {
      __fake.records.hears = { error };
      return __ws.records.thoughts.size;
    }, reason);
    await page.mouse.move(...(await talkKeyCentre(page)));
    await page.mouse.down();
    await page.waitForFunction(() => document.querySelector('.sheet #capture-input')?.placeholder === 'Listening'
      && document.querySelector('.sheet .hear')?.dataset.phase === 'recording');
    await page.waitForFunction(() => Number(document.querySelector('.sheet .lvl')?.style.getPropertyValue('--l')) > 0.2);
    // Release a hold (a short click would latch the microphone).
    await page.waitForTimeout(600);
    await page.mouse.up();
    const failure = page.locator('.sheet .way.failed');
    await failure.getByText(reason, {exact:true}).waitFor();
    await hold(page, state(page).then(s => !s.hears && !s.live && s.rows === 1), 'a failed recording did not release its microphone');
    await failure.getByRole('button', {name:/Dismiss/}).click();
    await failure.waitFor({state:'detached'});
    await page.waitForFunction(() => !__ws.records.dictations.size);
    await hold(page, page.evaluate(count => __ws.records.thoughts.size === count, before), 'the failed recording captured a thought');
    await page.locator('.sheet .cap-agent').click();
    await page.locator('.sheet .agent-list:popover-open').waitFor();
    await page.context().close();
    // Words spoken into a question's reply, ⌥Space held on the keyboard: they go into the field, and nothing is sent.
    page = await open(browser, { label: 'workspace', records: Object.assign(flow(scene('busy'), 'off'), { hears: { text: 'retry it three times' } }), url: server.url, dpr: 1 });
    await microphone(page, { hz: HZ, gain: 0.5 });
    await page.reload();
    await page.evaluate(() => {
      const question = [...__ws.records.questions.values()].find(q => q.state === 'open' && q.source === 'agent' && q.reply_via !== 'terminal');
      __ws.open({kind:'reply',question:question.id});
    });
    await page.locator('.sheet .reply input').focus();
    await page.keyboard.type('Yes, but');
    await page.keyboard.down('Alt');
    await page.keyboard.down('Space');
    await page.waitForTimeout(1500);
    await hold(page, page.evaluate(() => window.__hears() && !!document.querySelector('.sheet .reply .lvl')), 'holding ⌥Space in a reply field does not record for it');
    await page.keyboard.up('Space');
    await page.keyboard.up('Alt');
    await hold(page, state(page).then((s) => !s.hears), 'the microphone still hears after the key is let go');
    await page.waitForTimeout(1500);
    await hold(page, page.evaluate(() => document.querySelector('.sheet .reply input').value === 'Yes, but retry it three times' && !window.__fake.calls.includes('question.answer') && !window.__fake.calls.includes('thought.capture')),
      'words spoken into a reply do not arrive in its field, or something was sent');
    await hold(page, state(page).then((s) => !s.hears && !s.live && s.rows === 0), 'a microphone or a row is left after words for a field');
    for (const e of page.errors) failures.push(`the page said: ${e}`);
    await page.context().close();
  } finally {
    await browser.close();
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  voice: ${failures.length} things wrong` : 'PASS  the page asks for the microphone only when voice is used; the recording on the stream is 16 kHz mono 16-bit with the tone in it; the microphone has ended the moment the person lets go, cancels, leaves the window or the core closes the stream; a spoken thought is captured, and words for a reply go into its field with nothing sent');
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
