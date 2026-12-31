// @ts-check
// One analysed song plus the listener's corrections (Sa, beat grid, bookmarks).
//
// Pitch units used across the player:
//   midi   absolute MIDI number (what was sung)
//   grid   midi - tuning: integers fall exactly on the song's own semitones
//   semi   grid - saK: semitones above Sa, which is what a swara is

import { describeScale, mod12, swaraText } from './swara.js';

/** milliseconds the line takes to change shape between Smooth and As sung */
const MORPH_MS = 380;

export class Song {
  /**
   * @param {any} a decoded analysis (see store.decodeAnalysis)
   * @param {any} user saved corrections
   * @param {any[]} scales
   */
  constructor(a, user, scales) {
    this.a = a;
    this.id = a.id;
    this.title = user.title || a.title;
    this.duration = a.duration;
    this.hop = a.hop;
    // Versions of the melody: `raw` is the pitch exactly as tracked, `smooth` the
    // same line without consonant dips and frame-to-frame jitter, and `sticky`
    // that line locked to the swaras it names, gliding from one to the next.
    // `line` is whichever one is being shown (sticky, or raw when "As sung").
    this.raw = /** @type {Float32Array} */ (a.f0);
    this.smooth = /** @type {Float32Array} */ (a.smooth || a.f0);
    this.sticky = /** @type {Float32Array} */ (a.sticky || this.smooth);
    this.exact = false;
    this.line = this.sticky;
    /** the line being morphed away from, while the view eases to the new one */
    this.morph = /** @type {{from:Float32Array,start:number}|null} */ (null);
    this.steps = /** @type {Float32Array} */ (a.steps);
    this.plain = /** @type {Float32Array} */ (a.plain);
    this.energy = /** @type {Float32Array} */ (a.energy);
    this.weak = /** @type {Uint8Array} */ (a.weak);
    this.notes = /** @type {number[][]} */ (a.notes);
    this.ornaments = /** @type {any[]} */ (a.ornaments);
    this.ornaments.forEach((o, i) => { o.index = i; });
    this.phrases = /** @type {number[][]} */ (a.phrases);
    this.anchors = /** @type {any[][]} */ (a.anchors);
    // every swara the melody lands on or touches, in order:
    // [start, end, swara on the grid, 1 for a touch (0 for a note), exact pitch]
    this.marks = this.anchors.map((x) => {
      const half = x[2] === 'P' ? x[3] / 2 : 0.03;
      return [x[0] - half, x[0] + half, Math.round(x[1]), x[2] === 'P' ? 0 : 1, x[1]];
    }).sort((x, y) => x[0] - y[0]);
    // the first swara of each phrase: these are always written out
    this.openers = new Set();
    let mi = 0;
    for (const p of this.phrases) {
      while (mi < this.marks.length && this.marks[mi][1] < p[0]) mi++;
      if (mi < this.marks.length && this.marks[mi][0] < p[1]) this.openers.add(mi);
    }
    this.tuning = a.tuningSemis;
    this.scales = scales;
    this.autoSaK = Math.round(a.tonic.midi - this.tuning);
    this.saK = Number.isFinite(user.saK) ? user.saK : this.autoSaK;
    this.transpose = user.transpose || 0;
    this.bpmMul = user.bpmMul || 1;
    this.cycle = user.cycle || 4;
    this.beatOffset = user.beatOffset || 0;
    this.beatPhase = user.beatPhase || 0;
    /** @type {{name:string,a:number,b:number}[]} */
    this.bookmarks = user.bookmarks || [];
    this.notation = 'hindustani';
    this._derive();
    // every place a loop edge may snap to
    const snaps = new Set();
    for (const p of this.phrases) { snaps.add(p[0]); snaps.add(p[1]); }
    for (const n of this.notes) { snaps.add(n[0]); snaps.add(n[1]); }
    for (const o of this.ornaments) { snaps.add(o.t0); snaps.add(o.t1); snaps.add(o.c0); snaps.add(o.c1); }
    this.snaps = Float64Array.from([...snaps].sort((x, y) => x - y));
    // pitch range actually sung, on the grid
    this.gLo = a.range[0] - this.tuning;
    this.gHi = a.range[1] - this.tuning;
  }

  _derive() {
    this.saPc = mod12(this.saK);
    this.saMidi = this.saK + this.tuning;
    this.scale = describeScale(this.a.pc_seconds, this.saPc, this.scales);
    // The detected beats, re-spaced by the listener's correction: `step` detected
    // beats per shown beat (2 = half tempo, 1.5 = two-thirds, 0.5 = double...).
    const base = /** @type {number[]} */ (this.a.tempo.beats || []);
    const step = 1 / this.bpmMul;
    let times = base;
    if (base.length > 1 && (this.bpmMul !== 1 || this.beatPhase)) {
      times = [];
      const phase = ((this.beatPhase % step) + step) % step;
      for (let k = 0; ; k++) {
        const x = phase + k * step;
        if (x > base.length - 1 + 1e-9) break;
        const i = Math.min(base.length - 2, Math.floor(x));
        times.push(base[i] + (base[i + 1] - base[i]) * (x - i));
      }
    }
    this.beats = times;
    const c = this.cycle;
    this.accents = times.map((_, i) => (((i - this.beatOffset) % c) + c) % c === 0);
    this.bpm = (this.a.tempo.bpm || 0) * this.bpmMul;
  }

  /** Frequency of Sa in Hz, before transposition. */
  get saHz() { return 440 * Math.pow(2, (this.saMidi - 69) / 12); }

  /** @param {number} pc pitch class on the tuned grid */
  setSaPc(pc) {
    // keep Sa in the octave that best fits the singing
    const mid = (this.gLo + this.gHi) / 2;
    let best = this.saK;
    let bestD = 1e9;
    for (let k = pc; k < 100; k += 12) {
      const d = Math.abs(mid - (k + 6));
      if (d < bestD) { bestD = d; best = k; }
    }
    this.saK = best;
    this._derive();
  }

  /** @param {{bpmMul?:number, cycle?:number, beatOffset?:number}} change */
  setBeatGrid({ bpmMul, cycle, beatOffset }) {
    if (bpmMul !== undefined && bpmMul !== this.bpmMul) { this.bpmMul = bpmMul; this.beatPhase = 0; }
    if (cycle !== undefined) this.cycle = cycle;
    if (beatOffset !== undefined) this.beatOffset = beatOffset;
    this._derive();
  }

  /** Make the beat nearest to time t the first beat of the cycle. */
  setBeatOneAt(t) {
    const base = /** @type {number[]} */ (this.a.tempo.beats || []);
    if (base.length < 2) return;
    // where t falls, counted in detected beats
    let i = 0;
    while (i < base.length - 2 && base[i + 1] <= t) i++;
    const x = i + (t - base[i]) / (base[i + 1] - base[i]);
    // the grid may also be moved by half a detected beat, for a tracker that locked on to the off-beats
    const step = 1 / this.bpmMul;
    const res = Math.min(step, 0.5);
    const snapped = Math.max(0, Math.round(x / res) * res);
    this.beatPhase = ((snapped % step) + step) % step;
    this.beatOffset = Math.round((snapped - this.beatPhase) / step) % this.cycle;
    this._derive();
  }

  /** Show the melody as sung (true) or locked to its swaras (false). */
  setExact(on) {
    if (!!on === this.exact) return;
    this.morph = { from: this.line, start: performance.now() };
    this.exact = !!on;
    this.line = this.exact ? this.raw : this.sticky;
  }

  /** How far the switch between lines has got: 0 just switched, 1 done. */
  morphProgress() {
    if (!this.morph) return 1;
    const k = (performance.now() - this.morph.start) / MORPH_MS;
    if (k >= 1) { this.morph = null; return 1; }
    return k * k * (3 - 2 * k);
  }

  /**
   * The swara being sung at time t, with its neighbours.
   * `on` is false in the slide between two swaras and in silence.
   * @returns {{i:number, k:number, on:boolean, silent:boolean, frac:number}|null}
   */
  swaraAt(t) {
    const m = this.marks;
    let lo = 0;
    let hi = m.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (m[mid][0] <= t) lo = mid + 1; else hi = mid;
    }
    const i = lo - 1;
    if (i < 0) return null;
    const [a, b, k] = m[i];
    const on = t <= b;
    const silent = !on && this.gridAt(t) <= 0 && t - b > 0.12;
    return { i, k, on, silent, frac: Math.min(1, (t - a) / Math.max(0.01, b - a)) };
  }

  /**
   * Pitch (grid units, 0 if unvoiced) at time t, on the line being shown, or on
   * what was really sung when `sung` is true (cents read-outs, scoring your voice).
   */
  gridAt(t, sung = false) {
    const line = sung && !this.exact ? this.smooth : this.line;
    const f = t / this.hop;
    const i = Math.floor(f);
    if (i < 0 || i + 1 >= line.length) return 0;
    const m0 = line[i];
    const m1 = line[i + 1];
    if (m0 <= 0) return 0;
    return (m1 > 0 ? m0 + (m1 - m0) * (f - i) : m0) - this.tuning;
  }

  inScale(k) { return this.scale.inScale[mod12(k - this.saK)]; }

  /** Plain-text swara for a grid pitch. */
  name(grid) { return swaraText(Math.round(grid) - this.saK, this.notation, this.saPc); }

  /** Anchors (turning points and held notes) between two times. */
  anchorsBetween(a, b) {
    return this.anchors.filter((x) => x[0] >= a && x[0] <= b);
  }

  /** Written notation for an ornament or any list of anchor points. */
  notate(points) {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i][1];
      if (i > 0) out.push(p > points[i - 1][1] + 0.3 ? '↗' : p < points[i - 1][1] - 0.3 ? '↘' : '→');
      out.push(this.name(p));
    }
    return out.join(' ');
  }

  /** Sargam for the held notes between two times, phrase breaks as commas. */
  notateRange(a, b) {
    const parts = [];
    let lastEnd = -1;
    for (const n of this.notes) {
      if (n[1] < a || n[0] > b) continue;
      if (lastEnd >= 0 && n[0] - lastEnd > 0.35) parts.push(',');
      parts.push(this.name(n[2]));
      lastEnd = n[1];
    }
    return parts.join(' ').replace(/ ,/g, ',');
  }

  userData() {
    return {
      title: this.title !== this.a.title ? this.title : undefined,
      saK: this.saK !== this.autoSaK ? this.saK : undefined,
      transpose: this.transpose || undefined,
      bpmMul: this.bpmMul !== 1 ? this.bpmMul : undefined,
      cycle: this.cycle !== 4 ? this.cycle : undefined,
      beatOffset: this.beatOffset || undefined,
      beatPhase: this.beatPhase || undefined,
      bookmarks: this.bookmarks.length ? this.bookmarks : undefined,
    };
  }
}
