import { envStore } from '../workspace/environments.ts';
// Voice, recorded by the page so it is the same on every system (design §8, "What the recorder does"). The person holds
// the talk key (⌥Space, or the `talk_key` preference) in a reply field, or presses and holds the microphone control; a short click on the control
// keeps it on until the next click or Return. The microphone is asked for then and never before, heard through an
// audio worklet, turned into 16 kHz mono 16-bit samples (pcm.ts) and sent on the stream `dictation.start` opens, within
// its credit. It is stopped at once on release, when the stream is closed by the core, on any error and when the page
// loses the window. The page keeps no audio: what the worklet hands over is converted, sent and forgotten.
//
// Who writes it down is the person's choice in Settings: a speech service they consented to (`speech_by`), which the
// core calls with the recording; or, with none, this machine. Then the same samples go to the host's helper instead
// (local.ts), the page reports the level and the transcript as it grows (`dictation.report`), and when the person has
// let go, the whole transcript: the core does with it exactly what it does with a service's answer.
//
import { uuid7 } from '../client.ts';
import { call, client, pref, records, redraw } from '../page.ts';
import { type Destination, type Field, fieldDestination } from './destination.ts';
import { type Heard, feed, hear, local, model, ready, stop } from './local.ts';
import { Loud } from './loud.ts';
import { BYTES, Pcm } from './pcm.ts';


/** A press of the control shorter than this is a click: it stays on. */
const CLICK = 350;

export const talk = {
  /** The dictation this page recorded, while its row is there: recording, being written down, heard or failed. */
  id: '',
  destination: null as Destination | null,
  /** The microphone is being opened: the first time the system asks the person. */
  asking: false,
  /** Kept on by a click, until the next click or Return; else it ends with the hold. */
  latched: false,
  /** Why voice could not start: `service` for nothing set up to write it down, else the words to show. */
  said: '',
  /** It is written down on this machine, not by a speech service. */
  local: false,
  /** The checks' switch: a tone made in the page, or a recording they hand over (`clip`: 16 kHz mono 16-bit, in
   *  base64), takes the microphone's place, so no microphone is opened. */
  source: 'microphone' as 'microphone' | 'tone' | 'clip',
  clip: '',
};

/** Whether voice can be turned into text: by the speech service the person chose, or on this machine. */
const remoteSpeech = () => client.bridge.route && envStore.environmentById(client.bridge.route.target)?.providers?.includes('speech_transcription');
export const voiced = () => !!remoteSpeech() || !!pref('speech_by') || ready();
/** What the host says when its helper cannot write a dictation down. */
const WHY: Record<string, string> = {
  model: 'The local speech model is missing or damaged.',
  engine: 'Local speech recognition could not start.',
  busy: 'Another window is recording. Finish there first.',
};

type Ear = { node: AudioWorkletNode; rate: number; ctx: AudioContext; deaf(): void; close(): void };
let ear: Ear | null = null;
let opening: Ear | null = null;
let releasePending = false;
/** The attempt under way; one that was given up meanwhile sees another number. */
let attempt = 0;
let ending = 0;
/** The dictation the host's helper runs for, and how loud its recording was. */
let hearing = '';
let loud: Loud | null = null;

/** Whether this page hears anything now: the checks hold it to false after every dictation. */
export const live = () => !!ear;
/** The samples the page was handed since its recording began. */
let frames = 0;
/** For the checks, while a recording runs: its audio's state and own clock, and the samples handed over so far. Where
 *  the machine's audio does not run in real time (a virtual Mac with no sound device) the clock falls behind the wall
 *  and so do the samples. */
export const audio = () => (ear ? { state: ear.ctx.state, time: ear.ctx.currentTime, frames, rate: ear.rate } : null);
/** This page's dictation, as the core has it. */
export const mine = () => (talk.id ? records.dictations.get(talk.id) : undefined);

async function open(current: () => boolean): Promise<Ear> {
  // Validate the stand-in or acquire the microphone stream BEFORE creating an AudioContext, so refused permissions or
  // invalid test sources never allocate and fire-and-forget close CoreAudio/WebAudio contexts back to back.
  let stream: MediaStream | null = null;
  let clipSamples: Int16Array | null = null;
  if (talk.source === 'clip') {
    if (!talk.clip) throw new Error('The recording that stands in for the microphone is missing.');
    const bytes = Uint8Array.from(atob(talk.clip), (c) => c.charCodeAt(0));
    clipSamples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  } else if (talk.source === 'microphone') {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This window offers no microphone.');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } else if (talk.source !== 'tone') {
    // A check named a stand-in this page does not know: an error, never the microphone.
    throw new Error(`No stand-in for the microphone is called ${String(talk.source)}.`);
  }

  let ctx: AudioContext | null = null;
  let deaf = () => stream?.getTracks().forEach((t) => t.stop());
  try {
    if (!current()) throw null;
    ctx = new AudioContext();
    let heard: AudioNode;
    if (talk.source === 'tone') {
      // A voice-like tone: 220 Hz that swells three times a second.
      const tone = ctx.createOscillator(), level = ctx.createGain(), swell = ctx.createOscillator(), depth = ctx.createGain();
      tone.frequency.value = 220;
      level.gain.value = 0.25;
      swell.frequency.value = 3;
      depth.gain.value = 0.2;
      swell.connect(depth).connect(level.gain);
      tone.connect(level);
      tone.start();
      swell.start();
      heard = level;
      deaf = () => (tone.stop(), swell.stop());
    } else if (clipSamples) {
      // The recording plays into the worklet at the pace it was spoken, and ends as letting go does.
      const clip = ctx.createBuffer(1, Math.max(1, clipSamples.length), 16000), play = ctx.createBufferSource();
      clip.copyToChannel(Float32Array.from(clipSamples, (v) => v / 32768), 0);
      play.buffer = clip;
      play.onended = () => end();
      play.start();
      heard = play;
      deaf = () => ((play.onended = null), play.stop());
    } else {
      // Unplugged, or its permission taken back: the recording ends with what it has.
      for (const t of stream!.getTracks()) t.onended = () => end();
      heard = ctx.createMediaStreamSource(stream!);
    }
    await ctx.audioWorklet.addModule(new URL('pcm-worklet.js', document.baseURI).href);
    const node = new AudioWorkletNode(ctx, 'pcm');
    // Through a closed gain, so it is heard by the worklet and never played.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    heard.connect(node).connect(mute).connect(ctx.destination);
    void ctx.resume();
    let stopped = false, closed = false;
    const stopInput = () => { if (!stopped) { stopped = true; deaf(); } };
    return { node, rate: ctx.sampleRate, ctx, deaf:stopInput, close() {
      if (closed) return;
      closed = true;
      stopInput();
      node.port.onmessage = null;
      void ctx!.close();
    } };
  } catch (e) {
    deaf();
    if (ctx) await ctx.close().catch(() => {});
    throw e;
  }
}

function shut() {
  opening?.close();
  opening = null;
  releasePending = false;
  ear?.close();
  ear = null;
  clearTimeout(ending);
  ending = 0;
}
function reset() {
  Object.assign(talk, { id: '', asking: false, latched: false, local: false });
}

/** A line from the host's helper for the dictation `id`: the transcript as it grows goes into the dictation's row
 *  while it records; the whole transcript, once the person has let go, is the dictation's (none when nothing was
 *  said, whatever the model made of the noise); a failure ends the dictation and says why. */
function heardHere(id: string, h: Heard) {
  if (hearing !== id) return;
  if (h.partial !== undefined) {
    if (ear && talk.id === id) void call('dictation.report', { id, text: h.partial }).catch(() => {});
  } else if (h.final !== undefined) {
    hearing = '';
    void call('dictation.report', { id, text: loud?.said() ? h.final : '' }).catch(() => {});
  } else if (h.error) {
    attempt++;
    const row = talk.id === id;
    shut();
    stop(id, true);
    reset();
    hearing = '';
    talk.said = WHY[h.error] ?? WHY.engine!;

    // The host removed a model it could not read: Settings offers it again.
    if (h.error === 'model') void model().catch(() => {});
    if (row) void call('dictation.cancel', { id }).catch(() => {});
    redraw();
  }
}

/** Starts one text dictation at the destination chosen on key-down. */
export async function begin(destination: Destination): Promise<boolean> {
  if (talk.asking || (talk.id && !talk.said)) return false;
  if (talk.id) cancel();
  talk.destination = destination;
  const remote = remoteSpeech() ? client.bridge.route : undefined;
  const here = !remote && !pref('speech_by');
  if (here && !ready()) {
    talk.said = 'Speech recognition needs to be set up.';
    redraw();
    return false;
  }
  const mine = ++attempt, id = uuid7();
  Object.assign(talk, { asking: true, said: '', local: here });
  redraw();
  let mic: Ear | null = null, helper = false;
  try {
    mic = await open(() => mine === attempt && !releasePending);
    if (mine !== attempt || releasePending) throw null;
    opening = mic;
    // What is heard before there is somewhere to send it waits, so the first word is not lost.
    const pcm = new Pcm(mic.rate), early: Uint8Array[] = [];
    let sink: ((bytes: Uint8Array) => void) | null = null, room = 0;
    const send = (bytes: Uint8Array) => {
      if (!sink) return void early.push(bytes);
      const part = bytes.subarray(0, Math.max(0, room));
      if (part.length) sink(part);
      room -= part.length;
      // The longest a recording lasts: it ends by itself, as letting go would end it.
      if (room <= 0) end();
    };
    frames = 0;
    let drained = false;
    mic.node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (mine !== attempt) return;
      if (data) { frames += data.length; send(pcm.push(data)); }
      else { drained = true; if (ear) finish(); }
    };
    if (here) {
      // The helper first: without it there is nothing to begin. It loads its model while the person speaks.
      hearing = id;
      await hear(id, pref('speech_languages'), (h) => heardHere(id, h));
      helper = true;
      if (mine !== attempt) throw null;
    }
    if (remote) await call('host.environment_key_use', { target: remote.target, usage: 'speech_transcription' });
    const heard = await client.dictate({ id, target: {kind:'text'}, local: here }, { onclose: () => { if (talk.id === id) shut(); } });
    // A stream when the core writes it down, none when this machine does.
    if (mine !== attempt || !!heard.stream === here) {
      void call('dictation.cancel', { id }).catch(() => {});
      throw mine === attempt ? new Error(here ? 'A speech service was chosen meanwhile. Try again.' : 'No speech service is set up') : null;
    }
    opening = null;
    ear = mic;
    Object.assign(talk, { id, asking: false });
    const stream = heard.stream;
    if (stream) {
      room = Math.min(heard.seconds * BYTES, stream.credit);
      sink = (bytes) => stream.write(bytes);
    } else {
      const level = (loud = new Loud());
      room = heard.seconds * BYTES;
      sink = (bytes) => {
        feed(bytes);
        if (level.push(bytes)) void call('dictation.report', { id, level: level.level }).catch(() => {});
      };
    }
    early.splice(0).forEach(send);
    if (releasePending) {
      releasePending = false;
      if (drained) finish();
      else end();
    }
    redraw();
    return true;
  } catch (e) {
    mic?.close();
    if (helper) stop(id, true);
    if (mine === attempt) {
      opening = null;
      releasePending = false;
      if (hearing === id) hearing = '';
      reset();
      if (e === null) {
        talk.destination = null;
        redraw();
        return false;
      }
      talk.said = e instanceof DOMException && e.name === 'NotAllowedError'
        ? 'Align52 needs permission to use the microphone.'
        : typeof e === 'string' && WHY[e] ? WHY[e]! : mic ? 'Speech recognition could not start.' : 'Align52 could not open the microphone.';

      if (e === 'model') void model().catch(() => {});
    }
    redraw();
    return false;
  }
}

/** The core is told once the last samples are on their way. */
function finish() {
  if (!ear) return;
  shut();
  const id = talk.id;
  // The helper's input ends with the last samples: it writes down what is left and is gone.
  if (talk.local) stop(id, false);
  void call('dictation.finish', { id }).catch(() => {
    if (talk.id !== id) return;
    reset();
    talk.said = 'Speech recognition could not finish.';

    redraw();
  });
  redraw();
}

/** Letting go: the microphone stops now, what the worklet still holds is handed over, and the core takes it from there. */
export function end() {
  if (talk.asking) {
    if (!releasePending) {
      releasePending = true;
      opening?.deaf();
      opening?.node.port.postMessage(0);
    }
    return;
  }
  if (!ear || ending) return;
  ear.deaf();
  ear.node.port.postMessage(0);
  ending = window.setTimeout(finish, 200);
}

/** Escape, at any point: nothing is captured and nothing kept. Also dismisses a dictation that failed or was heard. */
export function cancel() {
  attempt++;
  shut();
  const id = talk.id;
  if (hearing) stop(hearing, true);
  hearing = '';
  reset();
  talk.said = '';
  talk.destination = null;
  if (id) void call('dictation.cancel', { id }).catch(() => {});
  redraw();
}

/** After every change of the records: words that were heard go into their field and their row is dismissed; a
 *  dictation that is gone (it became its thought, or was cancelled elsewhere) or failed leaves no microphone on. */
export function follow() {
  if (!talk.id) return;
  const row = mine();
  // Gone or failed while the helper still runs (cancelled elsewhere, or the core waited too long): it is ended.
  if ((!row || row.phase === 'failed') && hearing === talk.id) (stop(hearing, true), (hearing = ''));
  if (!row) return (shut(), reset(), void (talk.destination = null));
  if (row.phase === 'failed') {
    shut();
    const error = row.error ?? '';
    talk.said = /could not be called|connect|unreachable|did not answer/i.test(error) ? 'Align52 could not reach the speech service.'
      : /nothing was heard/i.test(error) ? 'The microphone did not pick up any words.'
      : /refused the key|wants a key/i.test(error) ? 'The speech service needs a valid key.'
      : 'Speech recognition could not transcribe the recording.';
  }
  if (row.phase !== 'heard') return;
  if (row.text.trim() && talk.destination?.element.isConnected) talk.destination.insert(row.text);
  cancel();
}

// ——— The gestures ———

const speak = (field: Field | null) => field && void begin(fieldDestination(field));
let pressed = 0;

// “Settings” and “Timing”. A hold means record. Before speech is set up,
// only a completed click asks for setup, so the sheet stays under a held pointer.
const setupPress = new WeakMap<EventTarget, number>();

/** The microphone control: held, it records until let go; clicked, until the next click. Letting go is heard on the
 *  page, not on the control, which the row that shows the recording has replaced by then. */
export const control = {
  down(e: PointerEvent, field: Field | null) {
    if (e.button !== 0) return;
    e.preventDefault();
    if (talk.said) cancel();
    if (talk.asking || talk.id) return void (ear && end());
    const key = e.currentTarget!;
    setupPress.delete(key);
    if (!voiced()) {
      setupPress.set(key, e.timeStamp);
      return;
    }
    pressed = performance.now();
    talk.latched = false;
    for (const up of ['pointerup', 'pointercancel']) document.addEventListener(up, control.up, { capture: true, once: true });
    try {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    } catch {
      // A press the checks make has no pointer to hold on to.
    }
    speak(field);
  },
  up() {
    if (!pressed) return;
    const click = performance.now() - pressed < CLICK;
    pressed = 0;
    if (click && voiced()) talk.latched = true;
    else end();
    redraw();
  },
  /** A click opens missing setup. Keyboard activation starts or ends dictation. */
  key(e: MouseEvent, field: Field | null) {
    if (e.detail !== 0) {
      const at = setupPress.get(e.currentTarget!);
      setupPress.delete(e.currentTarget!);
      if (at !== undefined && e.timeStamp - at < CLICK && !voiced()) speak(field);
      return;
    }
    if (ear) return end();
    talk.latched = true;
    speak(field);
  },
};

// The page loses the window: the microphone stops, and the recording ends with what it has, as letting go ends it.
const lost = () => (ear || talk.asking) && end();
addEventListener('blur', lost);
addEventListener('pagehide', lost);
document.addEventListener('visibilitychange', () => document.hidden && lost());
