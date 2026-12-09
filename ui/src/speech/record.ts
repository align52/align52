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
// A dictation is one of two things (the core's targets): a new thought (via the background hold-to-talk shortcut), or
// words for a reply field, which arrive in the dictation's row and are put at the field's caret for the person to send.
import type { DictationTarget } from '../../../core/proto/protocol.ts';
import { uuid7 } from '../client.ts';
import { holds, isModifier, recorder } from '../keys.ts';
import { talkKey } from '../page.ts';
import { call, client, focus, pref, records, redraw } from '../page.ts';
import { into } from '../way.ts';
import { type Heard, feed, hear, local, model, ready, stop } from './local.ts';
import { Loud } from './loud.ts';
import { BYTES, Pcm } from './pcm.ts';
import { HERE, MICROPHONE } from '../system.ts';

export type Field = HTMLTextAreaElement | HTMLInputElement;
const FIELDS = '.reply input';
/** A key held shorter than this starts nothing, as in 1.2. */
const HOLD = 150;
/** A press of the control shorter than this is a click: it stays on. */
const CLICK = 350;

export const talk = {
  /** The dictation this page recorded, while its row is there: recording, being written down, heard or failed. */
  id: '',
  kind: '' as '' | DictationTarget['kind'],
  /** The field its words are for. */
  field: null as Field | null,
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
export const voiced = () => !!pref('speech_by') || ready();
/** Why not, in words. */
const needs = () =>
  local.now?.model === 'fetching' ? `Speech on ${HERE} is still downloading (${Math.floor((100 * local.now.have) / local.now.of)}%).` : `Voice needs setting up first: on ${HERE}, or with a speech service.`;
/** What the host says when its helper cannot write a dictation down. */
const WHY: Record<string, string> = {
  model: 'The local speech model is missing or damaged.',
  engine: 'Local speech recognition could not start.',
  busy: 'Another window is recording. Finish there first.',
};

type Ear = { node: AudioWorkletNode; rate: number; ctx: AudioContext; deaf(): void; close(): void };
let ear: Ear | null = null;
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

async function open(): Promise<Ear> {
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
    return { node, rate: ctx.sampleRate, ctx, deaf, close: () => (deaf(), (node.port.onmessage = null), void ctx!.close()) };
  } catch (e) {
    deaf();
    if (ctx) await ctx.close().catch(() => {});
    throw e;
  }
}

function shut() {
  ear?.close();
  ear = null;
  clearTimeout(ending);
  ending = 0;
}
function reset() {
  Object.assign(talk, { id: '', kind: '', field: null, asking: false, latched: false, local: false });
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
    voiceStatus(talk.said);
    // The host removed a model it could not read: Settings offers it again.
    if (h.error === 'model') void model().catch(() => {});
    if (row) void call('dictation.cancel', { id }).catch(() => {});
    redraw();
  }
}

/** A capture failure stays in the status menu until the next capture begins. */
const voiceStatus = (error?: string) => void call('host.voice_status', error ? {error} : {}).catch(() => {});

/** Starts a dictation for `target`, its words for `field`. False when it could not start; `talk.said` says why. */
export async function begin(target: DictationTarget, field: Field | null): Promise<boolean> {
  if (talk.id || talk.asking) return false;
  voiceStatus();
  const here = !pref('speech_by');
  if (here && !ready()) {
    talk.said = 'service';
    voiceStatus(needs());
    redraw();
    return false;
  }
  const mine = ++attempt, id = uuid7();
  Object.assign(talk, { asking: true, said: '', kind: target.kind, field, local: here });
  redraw();
  let mic: Ear | null = null, helper = false;
  try {
    mic = await open();
    if (mine !== attempt) throw null;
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
    mic.node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => (data ? ((frames += data.length), send(pcm.push(data))) : finish());
    if (here) {
      // The helper first: without it there is nothing to begin. It loads its model while the person speaks.
      hearing = id;
      await hear(id, pref('speech_languages'), (h) => heardHere(id, h));
      helper = true;
      if (mine !== attempt) throw null;
    }
    const heard = await client.dictate({ id, target, local: here }, { onclose: shut });
    // A stream when the core writes it down, none when this machine does.
    if (mine !== attempt || !!heard.stream === here) {
      void call('dictation.cancel', { id }).catch(() => {});
      throw mine === attempt ? new Error(here ? 'A speech service was chosen meanwhile. Try again.' : 'No speech service is set up') : null;
    }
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
    redraw();
    return true;
  } catch (e) {
    mic?.close();
    if (helper) stop(id, true);
    if (mine === attempt) {
      if (hearing === id) hearing = '';
      reset();
      talk.said = e instanceof DOMException && e.name === 'NotAllowedError'
        ? `The microphone was not allowed. Align52 can be allowed in ${MICROPHONE}.`
        : typeof e === 'string' ? (WHY[e] ?? e) : e instanceof Error ? e.message : String(e);
      voiceStatus(talk.said);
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
  void call('dictation.finish', { id }).catch((e) => {
    if (talk.id !== id) return;
    reset();
    talk.said = e instanceof Error ? e.message : String(e);
    voiceStatus(talk.said);
    redraw();
  });
  redraw();
}

/** Letting go: the microphone stops now, what the worklet still holds is handed over, and the core takes it from there. */
export function end() {
  if (talk.asking) return cancel();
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
  if (id) void call('dictation.cancel', { id }).catch(() => {});
  redraw();
}

/** Puts words into the reply field they were spoken for at its caret; nothing is sent. */
function place(words: string) {
  const el = talk.field?.isConnected ? talk.field : null;
  if (!el || !words.trim()) return;
  const { text, caret } = into(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, words);
  el.value = text;
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  focus(el);
}

/** After every change of the records: words that were heard go into their field and their row is dismissed; a
 *  dictation that is gone (it became its thought, or was cancelled elsewhere) or failed leaves no microphone on. */
export function follow() {
  if (!talk.id) return;
  const row = mine();
  // Gone or failed while the helper still runs (cancelled elsewhere, or the core waited too long): it is ended.
  if ((!row || row.phase === 'failed') && hearing === talk.id) (stop(hearing, true), (hearing = ''));
  if (!row) return (shut(), reset());
  if (row.phase === 'failed') {
    shut();
    if (row.error && row.error !== talk.said) { talk.said = row.error; voiceStatus(row.error); }
  }
  if (row.phase !== 'heard') return;
  place(row.text);
  cancel();
}

// ——— The gestures ———

const speak = (field: Field | null) => void begin({ kind: 'text' }, field);

/** The reply field speech goes to when it has the keyboard; none inside a terminal. */
function fieldNow(): Field | null {
  const at = document.activeElement;
  if (at instanceof Element && at.closest('.xterm')) return null;
  return at instanceof Element && at.matches(FIELDS) ? (at as Field) : null;
}

let wait = 0, held = false, pressed = 0;
document.addEventListener('keydown', (e) => {
  const busy = talk.asking || !!talk.id;
  // Escape cancels at any point; Return ends a recording that a click keeps on.
  if (e.key === 'Escape' && (busy || talk.said)) cancel();
  else if (e.key === 'Enter' && ear && talk.latched) end();
  else if (!recorder.on && holds(e, talkKey()) && fieldNow()) {
    if (!e.repeat && !wait && !held && !busy) {
      const field = fieldNow();
      wait = window.setTimeout(() => {
        wait = 0;
        held = true;
        talk.latched = false;
        speak(field);
      }, HOLD);
    }
  } else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
// Letting go of the key or of any modifier held with it ends it: with Command held, a Mac never says the key came up.
document.addEventListener('keyup', (e) => {
  if (e.code !== talkKey().code && !isModifier(e)) return;
  clearTimeout(wait);
  wait = 0;
  if (held) (held = false), end();
}, true);

// “Settings” and “Timing”. A hold means record. Before speech is set up,
// only a completed click asks for setup, so the sheet stays under a held pointer.
const setupPress = new WeakMap<EventTarget, number>();

/** The microphone control: held, it records until let go; clicked, until the next click. Letting go is heard on the
 *  page, not on the control, which the row that shows the recording has replaced by then. */
export const control = {
  down(e: PointerEvent, field: Field | null) {
    if (e.button !== 0) return;
    e.preventDefault();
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
