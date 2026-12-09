// The microphone's loudness, for the welcome's microphone trial: opened only when the person asks
// (`Voice.microphone()`), and closed with `close()`. Nothing is recorded and nothing leaves the page: the analyser is
// read and forgotten.
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));

type Mic = { stream: MediaStream; ctx: AudioContext; an: AnalyserNode; td: Float32Array<ArrayBuffer> };

export class Voice {
  /** Smoothed loudness, 0 to 1: quick to rise, slow to fall. */
  level = 0;
  /** Called once if the microphone goes away by itself (unplugged, or its permission taken back). */
  onend = () => {};
  private floor = 0;
  private mic: Mic | null;

  private constructor(mic: Mic) {
    this.mic = mic;
    for (const t of mic.stream.getTracks()) t.onended = () => this.mic && (this.close(), this.onend());
  }

  /** Asks for the microphone. Call it from the click that asks for it: the audio context is made inside it, before
   *  the permission prompt, so WebKit lets it run. */
  static async microphone(): Promise<Voice> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This window offers no microphone.');
    const ctx = new AudioContext();
    void ctx.resume();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      void ctx.close();
      throw e;
    }
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    an.smoothingTimeConstant = 0.35;
    const mute = ctx.createGain();
    mute.gain.value = 0;
    // Through a closed gain: it is analysed, never heard.
    ctx.createMediaStreamSource(stream).connect(an);
    an.connect(mute);
    mute.connect(ctx.destination);
    return new Voice({ stream, ctx, an, td: new Float32Array(an.fftSize) });
  }

  get open() {
    return !!this.mic;
  }

  close() {
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach((t) => t.stop());
    void this.mic.ctx.close();
    this.mic = null;
  }

  /** Reads the microphone now, `dt` seconds after the last reading. */
  update(dt: number) {
    if (!this.mic) return;
    const { an, td } = this.mic;
    an.getFloatTimeDomainData(td);
    let s = 0;
    for (let i = 0; i < td.length; i++) s += td[i]! * td[i]!;
    let lv = clamp((20 * Math.log10(Math.sqrt(s / td.length) + 1e-7) + 60) / 50); // -60 dB is silence, -10 dB is full
    // The room's own noise is learned as a floor that drops at once and creeps up slowly.
    this.floor += (lv < this.floor ? 10 : 0.06) * dt * (lv - this.floor);
    lv = clamp((lv - this.floor - 0.05) / (0.95 - this.floor));
    this.level += (lv - this.level) * (1 - Math.exp(-dt / (lv > this.level ? 0.04 : 0.28)));
  }
}
