// @ts-check
// Audio engine: stretched playback of the two stems, the guide synth, drone,
// metronome and microphone, all driven by one time map.
//
// Time map: a list of segments. At audio-clock time T, with segment s current,
//     song position = s.input + (T - s.output) * s.rate     (wrapped into s's loop)
// The Signalsmith Stretch nodes, the guide synth worklet and the on-screen
// playhead all evaluate this same map, which is what keeps them locked together
// at any speed.

import SignalsmithStretch from '../vendor/signalsmith-stretch.mjs';

/**
 * @typedef {Object} Seg
 * @property {number} output   audio-clock time at which the segment starts
 * @property {number} input    song position at that time (seconds)
 * @property {number} rate     playback speed (1 = original)
 * @property {boolean} active  is the position advancing
 * @property {number} loopStart
 * @property {number} loopEnd  loop is off when loopEnd <= loopStart
 * @property {number} v        1 = singer audible
 * @property {number} g        1 = guide synth audible
 * @property {number} gs       guide style override (0 exact, 1 steps, 2 plain) or -1
 * @property {string|null} tag label for practice sequences ('call', 'response', 'gap', 'end')
 * @property {number} item     index of the practice item, or -1
 */

/** @param {Seg} seg @param {number} T */
export function positionAt(seg, T) {
  if (!seg.active) return seg.input;
  let p = seg.input + Math.max(0, T - seg.output) * seg.rate;
  const len = seg.loopEnd - seg.loopStart;
  if (len > 0 && p >= seg.loopEnd) p = seg.loopStart + ((p - seg.loopStart) % len);
  return p;
}

/** @returns {Seg} */
const idleSeg = () => ({
  output: -1e9, input: 0, rate: 1, active: false, loopStart: 0, loopEnd: 0,
  v: 1, g: 1, gs: -1, tag: null, item: -1,
});

export const MIN_RATE = 0.25;
export const MAX_RATE = 1.25;
export const MIN_LOOP = 0.08;

export class Engine extends EventTarget {
  constructor() {
    super();
    /** @type {AudioContext|null} */
    this.ctx = null;
    /** @type {Seg[]} */
    this.segs = [idleSeg()];
    /** @type {Seg[]} segments not yet handed to the stretch nodes */
    this.queue = [];
    /** @type {Seg|null} */
    this.lastSent = null;
    this.rate = 1;
    this.semitones = 0;
    /** @type {{a:number,b:number}|null} */
    this.loop = null;
    this.loopOn = false;
    this.duration = 0;
    this.lead = 0.08;
    this.listen = 'voice';
    this.volumes = { voice: 1, guide: 0.8, backing: 0.5, click: 0.5, drone: 0.35 };
    this.clickOn = false;
    this.droneOn = false;
    this.saHz = 196;
    /** @type {{count:number}|null} */
    this.sequence = null;
    this._lastItem = -2;
    this._lastTag = /** @type {string|null} */ (null);
    this._wasPlaying = false;
    this.micOn = false;
    this.loaded = false;
  }

  // ------------------------------------------------------------------ set-up

  async init() {
    if (this.ctx) return;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    if (!ctx.audioWorklet) {
      // browsers offer audio worklets only on a secure page: https, or localhost
      ctx.close();
      throw new Error(`the browser plays audio here only from a secure address. Open http://localhost${location.port ? `:${location.port}` : ''} instead`);
    }
    this.ctx = ctx;
    await ctx.audioWorklet.addModule('js/worklets.js');
    const opts = (/** @type {number} */ ch) => ({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [ch] });
    const makeStretch = /** @type {(c: AudioContext, o: any) => Promise<any>} */ (/** @type {any} */ (SignalsmithStretch));
    this.vocal = await makeStretch(ctx, opts(1));
    this.backing = await makeStretch(ctx, opts(2));
    this.guide = new AudioWorkletNode(ctx, 'guide-synth', {
      numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [1, 1],
    });
    const latency = await this.vocal.latency();
    this.lead = Math.min(0.16, Math.max(0.05, latency || 0.08));

    const gain = (/** @type {number} */ v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    this.master = gain(0.9);
    this.gains = {
      voice: gain(this.volumes.voice), backing: gain(this.volumes.backing),
      guide: gain(0), click: gain(this.volumes.click), drone: gain(0),
    };
    this.vocal.connect(this.gains.voice).connect(this.master);
    this.backing.connect(this.gains.backing).connect(this.master);
    this.guide.connect(this.gains.guide, 0).connect(this.master);
    this.guide.connect(this.gains.click, 1).connect(this.master);
    this.gains.drone.connect(this.master);
    this.master.connect(ctx.destination);

    // taps used for level meters and for checking the audio in tests
    this.taps = {};
    for (const name of ['voice', 'backing', 'guide']) {
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      this.gains[name].connect(an);
      this.taps[name] = an;
    }
    this._pumpTimer = setInterval(() => this._pump(), 20);
    this._applyListen();
  }

  /**
   * @param {ArrayBuffer} vocals @param {ArrayBuffer} backing
   * @param {{hop:number, exact:Float32Array, steps:Float32Array, plain:Float32Array, energy:Float32Array}} contours
   */
  async load(vocals, backing, contours) {
    const ctx = /** @type {AudioContext} */ (this.ctx);
    this.loaded = false;
    this._reset();
    await this.vocal.dropBuffers();
    await this.backing.dropBuffers();
    const [vb, bb] = await Promise.all([ctx.decodeAudioData(vocals), ctx.decodeAudioData(backing)]);
    const v = vb.getChannelData(0).slice();
    const chans = [];
    for (let c = 0; c < Math.min(2, bb.numberOfChannels); c++) chans.push(bb.getChannelData(c).slice());
    this.duration = vb.duration;
    await this.vocal.addBuffers([v], [v.buffer]);
    await this.backing.addBuffers(chans, chans.map((c) => c.buffer));
    const copy = {
      type: 'load', hop: contours.hop,
      exact: contours.exact.slice(), steps: contours.steps.slice(),
      plain: contours.plain.slice(), energy: contours.energy.slice(),
    };
    this.guide.port.postMessage(copy, [copy.exact.buffer, copy.steps.buffer, copy.plain.buffer, copy.energy.buffer]);
    this.loaded = true;
  }

  _reset() {
    this.segs = [idleSeg()];
    this.queue = [];
    this.lastSent = null;
    this.loop = null;
    this.loopOn = false;
    this.sequence = null;
    if (this.ctx && this.vocal) this._set({ active: false, input: 0 }, { when: this.ctx.currentTime });
  }

  async unload() {
    if (!this.ctx) return;
    this.pause();
    this.loaded = false;
    await this.vocal.dropBuffers();
    await this.backing.dropBuffers();
    this.setDrone(false);
  }

  // --------------------------------------------------------------- time map

  get now() { return this.ctx ? this.ctx.currentTime : 0; }

  /** Delay between the audio clock and what is actually heard. */
  get outputDelay() {
    const c = /** @type {any} */ (this.ctx);
    return c ? (c.outputLatency || c.baseLatency || 0) : 0;
  }

  /** @param {number} T @returns {Seg} */
  segAt(T) {
    const s = this.segs;
    let i = s.length - 1;
    while (i > 0 && s[i].output > T) i--;
    return s[i];
  }

  /** Song position being heard right now (or at audio-clock time T). */
  position(T) {
    const t = T === undefined ? this.now - this.outputDelay : T;
    return positionAt(this.segAt(t), t);
  }

  get playing() {
    return !!this.sequence || this.segAt(this.now).active || this.segs[this.segs.length - 1].active;
  }

  /** Current segment as heard (for labels such as "your turn"). */
  get current() { return this.segAt(this.now - this.outputDelay); }

  /**
   * Replace everything from `segs[0].output` onwards with `segs`.
   * @param {Seg[]} segs
   */
  _commit(segs) {
    const from = segs[0].output;
    this.segs = this.segs.filter((s) => s.output < from).concat(segs);
    const now = this.now;
    // keep a few seconds of history (the mic needs to look slightly back in time)
    while (this.segs.length > 2 && this.segs[1].output < now - 5) this.segs.shift();
    this.queue = segs.slice();
    this.guide.port.postMessage({ type: 'segs', segs: this.segs });
    this._pump();
  }

  /** Hand queued segments to the stretch nodes. They can hold only one pending change. */
  _pump() {
    if (!this.ctx || !this.vocal) return;
    const now = this.now;
    while (this.queue.length) {
      const seg = this.queue[0];
      const pending = this.lastSent && this.lastSent.output > now && this.segs.includes(this.lastSent);
      if (pending || seg.output - now > 0.25) break;
      this.queue.shift();
      this.lastSent = seg;
      const base = {
        output: seg.output, input: seg.input, rate: seg.rate, semitones: this.semitones,
        loopStart: seg.loopStart, loopEnd: seg.loopEnd,
      };
      this.vocal.schedule({
        ...base, active: seg.active && !!seg.v,
        formantCompensation: this.semitones !== 0, formantBaseHz: this.saHz * 1.4,
      });
      this.backing.schedule({ ...base, active: seg.active });
    }
  }

  /**
   * Change the transport from (about) now on.
   * @param {Partial<Seg>} change
   * @param {{when?:number}} [opt]
   */
  _set(change, opt = {}) {
    const now = this.now;
    const cur = this.segAt(now);
    const active = change.active ?? cur.active;
    const T = opt.when ?? (active ? now + this.lead : now);
    let input = change.input ?? positionAt(cur, T);
    const looping = this.loopOn && !!this.loop;
    if (looping && this.loop && (input < this.loop.a || input >= this.loop.b)) input = this.loop.a;
    input = Math.max(0, Math.min(this.duration || 1e9, input));
    /** @type {Seg} */
    const seg = {
      output: T, input, rate: this.rate, active,
      loopStart: looping && this.loop ? this.loop.a : 0,
      loopEnd: looping && this.loop ? this.loop.b : 0,
      v: 1, g: 1, gs: -1, tag: null, item: -1,
    };
    if (this.sequence) {
      this.sequence = null;
      this.dispatchEvent(new CustomEvent('sequence', { detail: { ended: true, cancelled: true } }));
    }
    this._commit([seg]);
    this.dispatchEvent(new Event('transport'));
  }

  // -------------------------------------------------------------- transport

  async play() {
    if (!this.ctx || !this.loaded) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    let input;
    if (this.position(this.now) >= this.duration - 0.05) input = this.loopOn && this.loop ? this.loop.a : 0;
    this._set(input === undefined ? { active: true } : { active: true, input });
  }

  pause() {
    if (!this.ctx || !this.vocal) return;
    this._set({ active: false, input: this.position() }, { when: this.now });
  }

  toggle() { return this.playing ? (this.pause(), false) : (this.play(), true); }

  /** @param {number} t */
  seek(t) {
    t = Math.max(0, Math.min(this.duration, t));
    if (this.loopOn && this.loop && (t < this.loop.a - 1e-6 || t >= this.loop.b)) {
      this.loopOn = false;                 // stepping outside the loop releases it
      this.dispatchEvent(new Event('loop'));
    }
    this._set({ input: t });
  }

  /** @param {number} r */
  setRate(r) {
    this.rate = Math.max(MIN_RATE, Math.min(MAX_RATE, r));
    this._set({});
    this.dispatchEvent(new Event('rate'));
  }

  /** @param {number} a @param {number} b @param {{jump?:boolean}} [opt] */
  setLoop(a, b, opt = {}) {
    if (b < a) [a, b] = [b, a];
    a = Math.max(0, a);
    b = Math.min(this.duration, Math.max(b, a + MIN_LOOP));
    this.loop = { a, b };
    this.loopOn = true;
    this._set(opt.jump ? { input: a } : {});
    this.dispatchEvent(new Event('loop'));
  }

  /** @param {boolean} on */
  setLoopOn(on) {
    if (!this.loop) return;
    this.loopOn = on;
    this._set({});
    this.dispatchEvent(new Event('loop'));
  }

  clearLoop() {
    this.loop = null;
    this.loopOn = false;
    this._set({});
    this.dispatchEvent(new Event('loop'));
  }

  /** Shift everything by whole semitones (to sing in your own Sa). */
  setTranspose(n) {
    this.semitones = Math.max(-12, Math.min(12, Math.round(n)));
    this.guide.port.postMessage({ type: 'transpose', value: this.semitones });
    if (this.vocal) this._set({});
    this._tuneDrone();
  }

  /**
   * Play a list of regions back to back (practice drills).
   * @param {{a:number,b:number,rate?:number,v?:number,g?:number,gs?:number,tag?:string,gap?:number}[]} items
   */
  async playSequence(items) {
    if (!this.ctx || !items.length) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    let T = this.now + this.lead + 0.05;
    /** @type {Seg[]} */
    const segs = [];
    items.forEach((it, i) => {
      const rate = it.rate ?? this.rate;
      const b = Math.max(it.b, it.a + 0.12 * rate);        // at least 120 ms of real time
      const common = { loopStart: 0, loopEnd: 0, v: it.v ?? 1, g: it.g ?? 1, gs: it.gs ?? -1, item: i };
      segs.push({ ...common, output: T, input: it.a, rate, active: true, tag: it.tag ?? 'call' });
      T += (b - it.a) / rate;
      segs.push({ ...common, output: T, input: b, rate, active: false, tag: 'gap' });
      T += Math.max(0.1, it.gap ?? 0.25);
    });
    const last = items[items.length - 1];
    segs.push({
      output: T, input: last.a, rate: this.rate, active: false, loopStart: 0, loopEnd: 0,
      v: 1, g: 1, gs: -1, tag: 'end', item: -1,
    });
    if (this.sequence) this.sequence = null;       // replaced, not cancelled
    this.loopOn = false;
    this._commit(segs);
    this.sequence = { count: items.length };
    this._lastItem = -2;
    this.dispatchEvent(new Event('transport'));
    this.dispatchEvent(new Event('loop'));
  }

  /** Call once per animation frame: raises events when things change. */
  tick() {
    if (!this.ctx) return;
    const playing = this.playing;
    if (playing !== this._wasPlaying) {
      this._wasPlaying = playing;
      this.dispatchEvent(new Event('transport'));
    }
    const cur = this.current;
    if (this.sequence) {
      if (cur.item !== this._lastItem || cur.tag !== this._lastTag) {
        this._lastItem = cur.item;
        this._lastTag = cur.tag;
        if (cur.tag === 'end') {
          this.sequence = null;
          this.dispatchEvent(new CustomEvent('sequence', { detail: { ended: true, cancelled: false } }));
        } else {
          this.dispatchEvent(new CustomEvent('sequence', { detail: { item: cur.item, tag: cur.tag } }));
        }
      }
    } else if (cur.active && !(cur.loopEnd > cur.loopStart) && this.position() >= this.duration - 0.03) {
      this._set({ active: false, input: this.duration }, { when: this.now });
      this.dispatchEvent(new Event('ended'));
    }
  }

  // ----------------------------------------------------------------- mixing

  _ramp(param, value) {
    if (this.ctx) param.setTargetAtTime(value, this.ctx.currentTime, 0.015);
  }

  _applyListen() {
    if (!this.gains) return;
    this._ramp(this.gains.voice.gain, this.listen === 'guide' ? 0 : this.volumes.voice);
    this._ramp(this.gains.guide.gain, this.listen === 'voice' ? 0 : this.volumes.guide);
    this._ramp(this.gains.backing.gain, this.volumes.backing);
    this._ramp(this.gains.click.gain, this.clickOn ? this.volumes.click : 0);
    this._ramp(this.gains.drone.gain, this.droneOn ? this.volumes.drone : 0);
  }

  /** @param {'voice'|'both'|'guide'} mode */
  setListen(mode) { this.listen = mode; this._applyListen(); }

  /** @param {number} style 0 exact, 1 steps, 2 plain */
  setGuideStyle(style) { this.guide?.port.postMessage({ type: 'style', value: style }); }

  /** @param {keyof Engine['volumes']} name @param {number} v */
  setVolume(name, v) { this.volumes[name] = v; this._applyListen(); }

  /** @param {boolean} on */
  setClick(on) {
    this.clickOn = on;
    this.guide?.port.postMessage({ type: 'click', on });
    this._applyListen();
  }

  /** @param {number[]} times @param {boolean[]} accents */
  setBeats(times, accents) {
    this.guide?.port.postMessage({
      type: 'beats', times: Float64Array.from(times), accents: Uint8Array.from(accents, (a) => (a ? 1 : 0)),
    });
  }

  // ------------------------------------------------------------------ drone

  /** @param {number} hz frequency of Sa (before transposition) */
  setSa(hz) { this.saHz = hz; this._tuneDrone(); }

  _tuneDrone() {
    if (!this.droneOsc || !this.ctx) return;
    const sa = this.saHz * Math.pow(2, this.semitones / 12);
    const freqs = [sa * 0.75, sa, sa * 1.003, sa / 2];      // Pa, Sa, Sa, kharaj Sa
    this.droneOsc.forEach((o, i) => o.frequency.setTargetAtTime(freqs[i], this.ctx.currentTime, 0.05));
  }

  /** @param {boolean} on */
  setDrone(on) {
    this.droneOn = on;
    const ctx = this.ctx;
    if (on && ctx && !this.droneOsc) {
      const n = 14;
      const real = new Float32Array(n + 1);
      const imag = new Float32Array(n + 1);
      for (let h = 1; h <= n; h++) imag[h] = (h % 2 ? 1 : 0.8) / Math.pow(h, 0.85);
      const wave = ctx.createPeriodicWave(real, imag);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      lp.connect(this.gains.drone);
      this.droneOsc = [0, 1, 2, 3].map((i) => {
        const o = ctx.createOscillator();
        o.setPeriodicWave(wave);
        const g = ctx.createGain();
        g.gain.value = [0.2, 0.26, 0.24, 0.3][i];
        // each "string" swells slowly, a little out of step with the others
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 0.21 + i * 0.07;
        const depth = ctx.createGain();
        depth.gain.value = 0.11;
        lfo.connect(depth).connect(g.gain);
        o.connect(g).connect(lp);
        o.start();
        lfo.start();
        return o;
      });
      this._tuneDrone();
    }
    if (on && ctx && ctx.state !== 'running') ctx.resume();
    this._applyListen();
  }

  // ------------------------------------------------------------- microphone

  async enableMic() {
    if (this.micOn || !this.ctx) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.micStream = stream;
    this.micSource = this.ctx.createMediaStreamSource(stream);
    this.micNode = new AudioWorkletNode(this.ctx, 'mic-pitch', { numberOfInputs: 1, numberOfOutputs: 1 });
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.micSource.connect(this.micNode).connect(mute).connect(this.ctx.destination);
    const settings = /** @type {any} */ (stream.getAudioTracks()[0].getSettings());
    const inputDelay = typeof settings.latency === 'number' ? settings.latency : 0.02;
    this.micNode.port.onmessage = (e) => {
      // the singer follows what they hear, which left the audio clock outputDelay ago
      const T = e.data.t - inputDelay - this.outputDelay;
      const seg = this.segAt(T);
      this.dispatchEvent(new CustomEvent('mic', {
        detail: {
          pos: positionAt(seg, T), moving: seg.active && T >= seg.output, tag: seg.tag, item: seg.item,
          midi: e.data.midi, clarity: e.data.clarity, rms: e.data.rms,
        },
      }));
    };
    this.micOn = true;
  }

  disableMic() {
    if (!this.micOn) return;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micSource?.disconnect();
    this.micNode?.disconnect();
    this.micOn = false;
  }

  // ------------------------------------------------------------------ levels

  /** RMS level of a tap ('voice' | 'backing' | 'guide'), for meters and tests. */
  level(name) {
    const an = this.taps?.[name];
    if (!an) return 0;
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }
}
