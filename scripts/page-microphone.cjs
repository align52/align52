// A microphone made inside the page, for the checks that record in headless Chromium (speech-check, voice-check,
// frames-check): getUserMedia answers with a stream the page plays itself, a tone the check names, on a loop. Chromium is never asked for a capture device, so it never opens this Mac's own
// microphone nor asks macOS for it. (With its fake device it still read the real input's format first, and macOS
// holds that while the screen is locked.)
// In the page: `__asked`, the constraints of every request in order; `__mics`, every stream given; `__hears()`,
// whether any of them still has a live track. A request without audio, or with video, is refused, as a machine with
// a microphone and no camera refuses it.
/** In the page, before its own scripts. `hz` and `gain` (of full scale) for a tone. Each request gets a stream of its
 *  own, of one channel, whose sound is let go once all its tracks have ended. */
function standIn({ hz, gain }) {
  window.__asked = [];
  window.__mics = [];
  window.__hears = () => window.__mics.some((s) => s.getTracks().some((t) => t.readyState === 'live'));
  async function getUserMedia(constraints) {
    window.__asked.push(constraints === undefined ? undefined : JSON.parse(JSON.stringify(constraints)));
    if (!constraints?.audio || constraints.video) throw new DOMException('The stand-in microphone gives sound alone.', 'NotFoundError');
    const ctx = new AudioContext(), out = ctx.createMediaStreamDestination();
    out.channelCount = 1;
    out.channelCountMode = 'explicit';
    const source = ctx.createOscillator();
    source.frequency.value = hz;
    const level = ctx.createGain();
    level.gain.value = gain;
    source.connect(level).connect(out);
    source.start();
    // Sounding before it is handed over, as a microphone is (a context that is not let run is not waited for long).
    await Promise.race([ctx.resume(), new Promise((ok) => setTimeout(ok, 500))]);
    const stream = out.stream;
    let gone = false;
    for (const t of stream.getTracks()) {
      const stop = t.stop.bind(t);
      t.stop = () => {
        stop();
        if (!gone && stream.getTracks().every((x) => x.readyState === 'ended')) (gone = true), ctx.close().catch(() => {});
      };
    }
    window.__mics.push(stream);
    return stream;
  }
  Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { value: getUserMedia, configurable: true, writable: true });
}

/** Whether `asked` (the page's `__asked`) is the one request the page's recorder makes (ui/src/speech/record.ts):
 *  sound alone, one channel, none of the browser's voice processing, which would change what is heard. */
const askedForVoice = (asked) => asked.length === 1 && !asked[0]?.video && asked[0]?.audio?.channelCount === 1
  && ['echoCancellation', 'noiseSuppression', 'autoGainControl'].every((k) => asked[0].audio[k] === false);

/** Gives the page (or every page of a browser context) the stand-in from its next load on: `{ hz, gain }` for a tone. */
const microphone = (target, sound) => target.addInitScript(standIn, sound);

module.exports = { microphone, askedForVoice };
