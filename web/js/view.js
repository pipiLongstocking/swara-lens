// @ts-check
// The scrolling swara view and the whole-song minimap.

import { drawSwara, ORNAMENT_INFO } from './swara.js';
import { fmtTime } from './store.js';

export const C = {
  bg: '#181715', gutter: '#1f1e1b', raised: '#252320',
  ink: '#faf9f5', soft: '#a09d96', faint: 'rgba(250,249,245,0.07)',
  coral: '#cc785c', teal: '#5db8a6', amber: '#e8a55a',
};
const FONT = '"Inter", system-ui, sans-serif';
const SERIF = '"Cormorant Garamond", "Iowan Old Style", Georgia, serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';

const GUTTER = 54;
const RULER = 24;
const STRIP = 46;
const ROW_MIN = 23;      // px a swara lane gets by default, so names have room

const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};

/** Fit a canvas to its CSS box at device resolution. Returns CSS size. */
export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/**
 * Stroke the pitch contour between two times. Shared by the main view and the lens.
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('./model.js').Song} song
 * @param {(t:number)=>number} X @param {(g:number)=>number} Y
 * @param {{from:number,to:number,color:string,width:number,weakAlpha?:number,array?:Float32Array,stride?:number}} o
 */
export function strokeContour(ctx, song, X, Y, o) {
  const arr = o.array || song.line;
  // just after a switch of line, ease from the old shape to the new one
  const k = o.array ? 1 : song.morphProgress();
  const from = k < 1 && song.morph ? song.morph.from : null;
  const hop = song.hop;
  const stride = o.stride || 1;
  const i0 = Math.max(0, Math.floor(o.from / hop) - 1);
  const i1 = Math.min(arr.length - 1, Math.ceil(o.to / hop) + 1);
  const strong = new Path2D();
  const weak = new Path2D();
  let prev = false;
  let prevWeak = false;
  let px = 0;
  let py = 0;
  for (let i = i0; i <= i1; i += stride) {
    let m = arr[i];
    if (m <= 0) { prev = false; continue; }
    if (from && from[i] > 0) m = from[i] + (m - from[i]) * k;
    const x = X(i * hop);
    const y = Y(m - song.tuning);
    const wk = song.weak[i] === 1 && o.weakAlpha !== undefined;
    const path = wk ? weak : strong;
    if (!prev) path.moveTo(x, y);
    else {
      if (wk !== prevWeak) path.moveTo(px, py);
      path.lineTo(x, y);
    }
    prev = true;
    prevWeak = wk;
    px = x;
    py = y;
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = o.width;
  ctx.strokeStyle = o.color;
  ctx.stroke(strong);
  if (o.weakAlpha !== undefined) {
    ctx.save();
    ctx.globalAlpha *= o.weakAlpha;
    ctx.stroke(weak);
    ctx.restore();
  }
}

/** Swara lanes: one row per semitone, scale notes emphasised. */
export function drawLanes(ctx, song, Y, x0, x1, gLo, gHi, rowH) {
  for (let k = Math.floor(gLo); k <= Math.ceil(gHi); k++) {
    const y = Y(k);
    const rel = (((k - song.saK) % 12) + 12) % 12;
    const inScale = song.inScale(k);
    if (inScale) {
      ctx.fillStyle = rel === 0 ? rgba(C.coral, 0.10) : 'rgba(250,249,245,0.028)';
      ctx.fillRect(x0, y - rowH / 2, x1 - x0, rowH);
    }
    ctx.strokeStyle = rel === 0 ? rgba(C.coral, 0.55) : rel === 7 ? 'rgba(250,249,245,0.22)'
      : inScale ? 'rgba(250,249,245,0.11)' : 'rgba(250,249,245,0.04)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, Math.round(y) + 0.5);
    ctx.lineTo(x1, Math.round(y) + 0.5);
    ctx.stroke();
  }
}

export class View {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./engine.js').Engine} engine
   * @param {{onSeek:(t:number)=>void, onLoop:(a:number,b:number)=>void, onOrnament:(o:any)=>void,
   *          onUserScroll:()=>void}} handlers
   */
  constructor(canvas, engine, handlers) {
    this.canvas = canvas;
    this.engine = engine;
    this.h = handlers;
    /** @type {import('./model.js').Song|null} */
    this.song = null;
    this.t0 = 0;
    this.pps = 150;
    this.gLo = 48;
    this.gHi = 72;
    this.follow = true;
    this.autoPitch = true;     // move the lanes when the melody is about to leave them
    this._aim = /** @type {number|null} */ (null);   // where the bottom of the window is heading
    this._fitH = 0;
    this._last = 0;
    this._since = 0;           // seconds since the window last chose somewhere new to go
    this._typical = /** @type {{id:string,v:number}|null} */ (null);
    this.snap = true;
    this.guideStyle = 0;
    this.showGuide = false;
    /** @type {{pos:number,g:number}[]} */
    this.mic = [];
    /** @type {any} */
    this.selected = null;
    /** @type {{a:number,b:number}|null} region a practice drill is working on */
    this.focus = null;
    this.ghost = false;
    this.hover = /** @type {{x:number,y:number}|null} */ (null);
    this.drag = /** @type {any} */ (null);
    this.pending = /** @type {{a:number,b:number}|null} */ (null);
    this.tags = /** @type {{x:number,y:number,w:number,h:number,o:any}[]} */ ([]);
    this.w = 0;
    this.hgt = 0;
    this._bind();
  }

  /** @param {import('./model.js').Song} song */
  setSong(song) {
    this.song = song;
    this.t0 = 0;
    this.mic = [];
    this.selected = null;
    this.focus = null;
    this.fitPitch();
  }

  /** Lowest and highest pitch the window may show. */
  _pitchLimits() {
    const s = /** @type {import('./model.js').Song} */ (this.song);
    return [Math.floor(s.gLo) - 2.5, Math.ceil(s.gHi) + 2.5];
  }

  /**
   * Choose how many swaras fit on screen. A song that all but fits is shown
   * whole and the lanes never move. A wider one gets lanes of a readable
   * height, and the window moves with the melody (see _followPitch).
   */
  fitPitch() {
    const s = this.song;
    if (!s) return;
    const [lo, hi] = this._pitchLimits();
    const plotH = this.hgt ? this.plotH : 440;
    const rows = plotH / ROW_MIN;
    // wide enough to hold a typical six seconds of this song without moving,
    // as long as that leaves the lanes readable
    let span = Math.max(12, rows, Math.min(this._typicalRange() + 5, plotH / 16));
    if (hi - lo <= rows * 1.25 || span > (hi - lo) * 0.9) span = hi - lo;
    const r = span >= hi - lo ? null : this._range(this.t0, this.t1);
    const mid = r ? (r[0] + r[1]) / 2 : (lo + hi) / 2;
    this.gLo = mid - span / 2;
    this.gHi = mid + span / 2;
    this.autoPitch = true;
    this._fitH = this.hgt ? this.plotH : 0;
    this._clampPitch();
    this._aim = this.gLo;
  }

  _clampPitch() {
    const s = this.song;
    if (!s) return;
    const [lo, hi] = this._pitchLimits();
    const span = this.gHi - this.gLo;
    const at = span >= hi - lo ? (lo + hi - span) / 2 : Math.max(lo, Math.min(hi - span, this.gLo));
    this.gLo = at;
    this.gHi = at + span;
  }

  /** How many semitones six seconds of this song usually cover (nine times in ten). */
  _typicalRange() {
    const s = this.song;
    if (!s) return 12;
    if (this._typical && this._typical.id === s.id) return this._typical.v;
    const heights = [];
    for (let t = 0; t < s.duration; t += 1) {
      const r = this._range(t, t + 6);
      if (r) heights.push(r[1] - r[0]);
    }
    heights.sort((a, b) => a - b);
    const v = heights.length ? heights[Math.floor(heights.length * 0.9)] : 12;
    this._typical = { id: s.id, v };
    return v;
  }

  /** Lowest and highest pitch sung between two times, or null if nothing is. */
  _range(a, b) {
    const s = this.song;
    if (!s) return null;
    const line = s.line;
    const i0 = Math.max(0, Math.floor(a / s.hop));
    const i1 = Math.min(line.length, Math.ceil(b / s.hop));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = i0; i < i1; i += 2) {
      const m = line[i];
      if (m > 0) {
        if (m < lo) lo = m;
        if (m > hi) hi = m;
      }
    }
    return hi < 0 ? null : [lo - s.tuning, hi - s.tuning];
  }

  /**
   * Keep the melody inside the window. The lanes stay where they are until the
   * voice is about to leave them; then they glide once, far enough to hold the
   * next few seconds as well. Stops once the listener moves them by hand.
   */
  _followPitch(pos, playing, dt) {
    const s = this.song;
    if (!s || !this.autoPitch || this.drag) return;
    if (this.hgt && Math.abs(this.plotH - this._fitH) > 24) this.fitPitch();   // the window was resized
    const span = this.gHi - this.gLo;
    const [lo, hi] = this._pitchLimits();
    if (span >= hi - lo) return;                       // everything is on screen already
    const room = Math.min(2, span * 0.12);             // kept clear above and below the melody
    const ahead = playing && this.follow;
    const from = ahead ? pos - 0.6 : this.t0;
    let aim = this._aim ?? this.gLo;
    const leaves = (/** @type {number[]|null} */ r, /** @type {number} */ m) => !!r && (r[0] < aim + m || r[1] > aim + span - m);
    this._since += dt;
    // move when the voice is about to leave the window; otherwise at most every two
    // seconds, so a rising phrase is met with one glide and not a string of small ones
    const need = this._range(from, ahead ? pos + 2.5 : this.t1);
    const voice = ahead ? this._range(pos - 0.1, pos + 0.5) : null;
    const urgent = ahead ? leaves(voice, 0.75) : leaves(need, room);
    if (need && (urgent || (this._since > 2 && leaves(need, room)))) {
      // the smallest move that holds as much of what is coming as will fit
      let r = null;
      for (const secs of ahead ? [9, 6, 4, 2.5] : [0]) {
        const far = ahead ? this._range(from, pos + secs) : need;
        if (far && far[1] - far[0] <= span - 2 * room - 1) { r = far; break; }
      }
      if (r) aim = Math.max(r[1] + room + 0.5 - span, Math.min(r[0] - room - 0.5, aim));
      else {
        // taller than the window: stay with the voice itself
        const v = voice || need;
        const mid = (v[0] + v[1]) / 2;
        aim = Math.max(mid + room + 1 - span, Math.min(mid - room - 1, aim));
      }
      this._since = 0;
    }
    this._aim = Math.max(lo, Math.min(hi - span, aim));
    const d = this._aim - this.gLo;
    if (Math.abs(d) < 0.004) return;
    this.gLo += d * (1 - Math.exp(-Math.min(0.1, dt) / 0.3));
    this.gHi = this.gLo + span;
  }

  // ------------------------------------------------------------- geometry

  get plotW() { return Math.max(50, this.w - GUTTER); }
  get plotH() { return Math.max(50, this.hgt - RULER - STRIP); }
  get rowH() { return this.plotH / (this.gHi - this.gLo); }
  get t1() { return this.t0 + this.plotW / this.pps; }
  X = (/** @type {number} */ t) => GUTTER + (t - this.t0) * this.pps;
  Y = (/** @type {number} */ g) => RULER + (this.gHi - g) * this.rowH;
  timeAt(x) { return this.t0 + (x - GUTTER) / this.pps; }
  gridAtY(y) { return this.gHi - (y - RULER) / this.rowH; }

  clampT0() {
    const s = this.song;
    if (!s) return;
    const span = this.plotW / this.pps;
    this.t0 = Math.max(-span * 0.35, Math.min(s.duration - span * 0.3, this.t0));
  }

  zoom(factor, x = GUTTER + this.plotW * 0.35) {
    const t = this.timeAt(x);
    this.pps = Math.max(18, Math.min(1600, this.pps * factor));
    this.t0 = t - (x - GUTTER) / this.pps;
    this.clampT0();
  }

  centerOn(t, frac = 0.35) {
    this.t0 = t - (this.plotW * frac) / this.pps;
    this.clampT0();
  }

  /** Zoom and scroll so [a, b] fills most of the view. */
  fitRange(a, b, pad = 0.18) {
    const len = Math.max(0.2, b - a);
    this.pps = Math.max(18, Math.min(1600, this.plotW / (len * (1 + 2 * pad))));
    this.t0 = a - len * pad;
    this.clampT0();
  }

  snapTime(t) {
    const s = this.song;
    if (!s || !this.snap) return t;
    const arr = s.snaps;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < t) lo = mid + 1; else hi = mid;
    }
    let best = t;
    let bestD = 8 / this.pps;
    for (const i of [lo - 1, lo]) {
      if (i >= 0 && i < arr.length && Math.abs(arr[i] - t) < bestD) { bestD = Math.abs(arr[i] - t); best = arr[i]; }
    }
    return best;
  }

  // -------------------------------------------------------------- pointer

  _bind() {
    const c = this.canvas;
    const pos = (/** @type {PointerEvent|WheelEvent|MouseEvent} */ e) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    c.addEventListener('pointerdown', (e) => {
      if (!this.song || e.button !== 0) return;
      const p = pos(e);
      c.setPointerCapture(e.pointerId);
      const loop = this.engine.loop;
      const near = (/** @type {number} */ t) => Math.abs(this.X(t) - p.x) < 7;
      if (p.x < GUTTER) this.drag = { kind: 'pitch', y: p.y, lo: this.gLo, hi: this.gHi };
      else if (loop && near(loop.a)) this.drag = { kind: 'edge', which: 'a' };
      else if (loop && near(loop.b)) this.drag = { kind: 'edge', which: 'b' };
      else if (e.altKey || e.shiftKey) this.drag = { kind: 'pan', x: p.x, t0: this.t0 };
      else this.drag = { kind: 'select', x: p.x, y: p.y, t: this.timeAt(p.x), moved: false };
    });
    c.addEventListener('pointermove', (e) => {
      const p = pos(e);
      this.hover = p;
      const d = this.drag;
      if (!d || !this.song) { this._cursor(p); return; }
      if (d.kind === 'pan') {
        this.t0 = d.t0 - (p.x - d.x) / this.pps;
        this.clampT0();
        this.h.onUserScroll();
      } else if (d.kind === 'pitch') {
        const shift = (p.y - d.y) / this.rowH;
        this.gLo = d.lo + shift;
        this.gHi = d.hi + shift;
        this.autoPitch = false;            // the listener has chosen where to look
        this._aim = null;
      } else if (d.kind === 'edge') {
        const loop = this.engine.loop;
        if (!loop) return;
        const t = this.snapTime(this.timeAt(p.x));
        this.pending = d.which === 'a' ? { a: Math.min(t, loop.b - 0.08), b: loop.b }
          : { a: loop.a, b: Math.max(t, loop.a + 0.08) };
      } else if (d.kind === 'select') {
        if (!d.moved && Math.abs(p.x - d.x) < 5) return;
        d.moved = true;
        const a = this.snapTime(d.t);
        const b = this.snapTime(this.timeAt(p.x));
        this.pending = { a: Math.min(a, b), b: Math.max(a, b) };
      }
    });
    const end = (/** @type {PointerEvent} */ e) => {
      const d = this.drag;
      this.drag = null;
      if (!d || !this.song) return;
      const p = pos(e);
      if (this.pending) {
        const { a, b } = this.pending;
        this.pending = null;
        if (b - a >= 0.08) this.h.onLoop(a, b);
        return;
      }
      if (d.kind === 'select' && !d.moved) {
        const tag = this.tags.find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
        if (tag) this.h.onOrnament(tag.o);
        else this.h.onSeek(Math.max(0, this.timeAt(p.x)));
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { this.drag = null; this.pending = null; });
    c.addEventListener('pointerleave', () => { this.hover = null; });
    c.addEventListener('dblclick', (e) => {
      const s = this.song;
      if (!s) return;
      const t = this.timeAt(pos(e).x);
      const o = s.ornaments.find((x) => t >= x.t0 && t <= x.t1);
      if (o) { this.h.onOrnament(o); return; }
      const ph = s.phrases.find((x) => t >= x[0] && t <= x[1]);
      if (ph) this.h.onLoop(ph[0], ph[1]);
    });
    c.addEventListener('wheel', (e) => {
      if (!this.song) return;
      e.preventDefault();
      const p = pos(e);
      if (e.ctrlKey || e.metaKey) {
        this.zoom(Math.exp(-e.deltaY * 0.012), Math.max(GUTTER, p.x));
      } else if (e.altKey) {
        const g = this.gridAtY(p.y);
        const f = Math.exp(e.deltaY * 0.004);
        const span = Math.max(8, Math.min(48, (this.gHi - this.gLo) * f));
        const k = (g - this.gLo) / (this.gHi - this.gLo);
        this.gLo = g - k * span;
        this.gHi = this.gLo + span;
      } else {
        const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.t0 += dx / this.pps;
        this.clampT0();
        this.h.onUserScroll();
      }
    }, { passive: false });
  }

  _cursor(p) {
    const loop = this.engine.loop;
    let cur = 'crosshair';
    if (p.x < GUTTER) cur = 'ns-resize';
    else if (loop && (Math.abs(this.X(loop.a) - p.x) < 7 || Math.abs(this.X(loop.b) - p.x) < 7)) cur = 'ew-resize';
    else if (this.tags.some((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)) cur = 'pointer';
    this.canvas.style.cursor = cur;
  }

  // ----------------------------------------------------------------- draw

  draw() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    this.w = w;
    this.hgt = h;
    const s = this.song;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);
    if (!s) return;
    const eng = this.engine;
    const pos = eng.position();
    const playing = eng.playing;
    const cur = eng.current;
    const loop = this.pending || eng.loop;
    const loopLive = this.pending ? true : eng.loopOn;

    // follow the playhead
    if (playing && this.follow && !this.drag) {
      const span = this.plotW / this.pps;
      const region = this.focus || (eng.loopOn && eng.loop ? eng.loop : null);
      if (region && (region.b - region.a) <= span * 0.92) {
        if (region.a < this.t0 + span * 0.03 || region.b > this.t0 + span * 0.97) {
          this.t0 = region.a - (span - (region.b - region.a)) / 2;
        }
      } else {
        const target = pos - span * 0.35;
        const diff = target - this.t0;
        this.t0 += Math.abs(diff) * this.pps > 400 ? diff * 0.22 : diff;
      }
      this.clampT0();
    }
    const stamp = performance.now();
    this._followPitch(pos, playing, this._last ? (stamp - this._last) / 1000 : 0);
    this._last = stamp;

    const X = this.X;
    const Y = this.Y;
    const t0 = this.t0;
    const t1 = this.t1;
    const top = RULER;
    const bottom = h - STRIP;
    const rowH = this.rowH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER, 0, w - GUTTER, h);
    ctx.clip();

    drawLanes(ctx, s, Y, GUTTER, w, this.gLo, this.gHi, rowH);

    // the swara being sung lights up its whole lane
    const ghost = cur.tag === 'response';
    const now = ghost ? null : s.swaraAt(pos);
    const nowK = now && !now.silent ? now.k : null;
    if (nowK !== null) {
      ctx.fillStyle = rgba(C.coral, now.on ? 0.2 : 0.1);
      ctx.fillRect(GUTTER, Y(nowK) - rowH / 2, w - GUTTER, rowH);
    }

    // phrase gaps: silence is slightly darker
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    let prevEnd = 0;
    for (const p of s.phrases) {
      if (p[0] > t1) break;
      if (p[0] > prevEnd && p[0] >= t0) ctx.fillRect(X(prevEnd), top, X(p[0]) - X(prevEnd), bottom - top);
      prevEnd = p[1];
    }
    if (prevEnd < t1) ctx.fillRect(X(prevEnd), top, X(Math.min(t1, s.duration)) - X(prevEnd), bottom - top);

    // beats
    const beats = s.beats;
    if (beats.length > 1) {
      const gap = (beats[beats.length - 1] - beats[0]) / (beats.length - 1) * this.pps;
      if (gap > 7) {
        let i = lowerBound(beats, t0);
        for (; i < beats.length && beats[i] <= t1; i++) {
          const x = Math.round(X(beats[i])) + 0.5;
          const acc = s.accents[i];
          if (!acc && gap < 16) continue;
          ctx.strokeStyle = acc ? 'rgba(250,249,245,0.16)' : 'rgba(250,249,245,0.06)';
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, bottom);
          ctx.stroke();
        }
      }
    }

    // ornaments
    this.tags = [];
    ctx.font = `500 10.5px ${FONT}`;
    let tagRight = -1e9;
    for (const o of s.ornaments) {
      if (o.t1 < t0) continue;
      if (o.t0 > t1) break;
      const x = X(o.t0);
      const ww = Math.max(2, X(o.t1) - x);
      const sel = this.selected === o;
      ctx.fillStyle = rgba(C.amber, sel ? 0.2 : 0.085);
      ctx.fillRect(x, top, ww, bottom - top);
      if (sel) {
        ctx.fillStyle = C.amber;
        ctx.fillRect(x, top, ww, 2);
      }
      const label = ORNAMENT_INFO[o.type].label;
      const tw = ctx.measureText(label).width + 12 + o.level * 5;
      if (x > tagRight + 4 && this.pps > 40) {
        const ty = top + 6;
        ctx.fillStyle = sel ? C.amber : rgba(C.amber, 0.16);
        roundRect(ctx, x, ty, tw, 17, 8.5);
        ctx.fill();
        ctx.fillStyle = sel ? C.bg : C.amber;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + 6, ty + 9);
        for (let d = 0; d < o.level; d++) {
          ctx.beginPath();
          ctx.arc(x + tw - 6 - (o.level - 1 - d) * 5, ty + 8.5, 1.5, 0, 6.3);
          ctx.fill();
        }
        this.tags.push({ x, y: ty, w: tw, h: 17, o });
        tagRight = x + tw;
      }
    }

    // held notes
    const pillH = Math.max(5, Math.min(22, rowH * 0.74));
    const labelSize = Math.max(11, Math.min(15, rowH * 0.62));
    let ni = lowerBoundBy(s.notes, t0 - 30, 0);
    for (; ni < s.notes.length; ni++) {
      const n = s.notes[ni];
      if (n[0] > t1) break;
      if (n[1] < t0) continue;
      const x = X(n[0]);
      const ww = Math.max(2, X(n[1]) - x);
      const y = Y(n[2]);
      const live = !ghost && pos >= n[0] && pos < n[1];
      ctx.fillStyle = live ? rgba(C.coral, 0.6)
        : s.inScale(n[2]) ? 'rgba(250,249,245,0.13)' : rgba(C.amber, 0.22);
      roundRect(ctx, x, y - pillH / 2, ww, pillH, Math.min(pillH / 2, 6));
      ctx.fill();
    }

    // guide style overlay (what the synth will play, when it is not the exact line)
    const stride = Math.max(1, Math.floor(0.6 / (this.pps * s.hop)));
    if (this.showGuide && this.guideStyle > 0) {
      strokeContour(ctx, s, X, Y, {
        from: t0, to: t1, color: rgba(C.amber, 0.75), width: 1.5,
        array: this.guideStyle === 1 ? s.steps : s.plain, stride,
      });
    }

    // the singer's line: locked to the swaras, with what was really sung traced
    // faintly behind it so slides, pulls and vibrato can still be seen
    const trace = s.exact ? 1 - s.morphProgress() : s.morphProgress();
    if ((!s.exact || s.morph) && trace > 0.02) {
      strokeContour(ctx, s, X, Y, {
        from: t0, to: t1, color: `rgba(250,249,245,${(0.2 * trace).toFixed(3)})`, width: 1.25, array: s.smooth, stride,
      });
    }
    strokeContour(ctx, s, X, Y, { from: t0, to: t1, color: C.ink, width: 2, weakAlpha: 0.32, stride });
    if (playing && cur.v && cur.tag !== 'response') {
      strokeContour(ctx, s, X, Y, { from: pos - 0.3 * Math.max(0.4, eng.rate), to: pos, color: C.coral, width: 3.2 });
    }

    // swara names, on top of the line
    if (this.pps >= 45) this._drawNames(ctx, s, X, Y, t0, t1, pos, ghost, pillH, labelSize, top, bottom);

    // your voice
    if (this.mic.length) {
      ctx.strokeStyle = C.teal;
      ctx.fillStyle = C.teal;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let last = null;
      for (const m of this.mic) {
        if (m.pos < t0 - 1 || m.pos > t1 + 1) { last = null; continue; }
        const x = X(m.pos);
        const y = Y(m.g);
        if (last && m.pos - last.pos < 0.09 && m.pos > last.pos && Math.abs(m.g - last.g) < 2.5) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        last = m;
      }
      ctx.stroke();
    }

    // ruler background (covers anything drawn above the top lane)
    ctx.fillStyle = C.bg;
    ctx.fillRect(GUTTER, 0, w - GUTTER, top);

    // loop region
    if (loop) {
      const xa = X(loop.a);
      const xb = X(loop.b);
      ctx.fillStyle = loopLive ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.18)';
      if (xa > GUTTER) ctx.fillRect(GUTTER, top, xa - GUTTER, bottom - top);
      if (xb < w) ctx.fillRect(xb, top, w - xb, bottom - top);
      ctx.fillStyle = loopLive ? C.ink : C.soft;
      ctx.fillRect(xa - 1, 0, 2, bottom);
      ctx.fillRect(xb - 1, 0, 2, bottom);
      ctx.fillStyle = loopLive ? rgba(C.coral, 0.9) : 'rgba(160,157,150,0.5)';
      ctx.fillRect(xa, 0, xb - xa, 4);
      for (const x of [xa, xb]) {
        ctx.fillStyle = loopLive ? C.ink : C.soft;
        roundRect(ctx, x - 4, 4, 8, 14, 3);
        ctx.fill();
      }
    }

    // ruler ticks
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60].find((v) => v * this.pps >= 64) || 60;
    ctx.font = `400 10px ${MONO}`;
    ctx.fillStyle = C.soft;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let t = Math.max(0, Math.ceil(t0 / step) * step); t <= Math.min(t1, s.duration); t += step) {
      const x = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = 'rgba(250,249,245,0.18)';
      ctx.beginPath();
      ctx.moveTo(x, top - 6);
      ctx.lineTo(x, top);
      ctx.stroke();
      ctx.fillText(fmtTime(t + 1e-6, step < 1), x + 4, top - 10);
    }

    // sargam strip
    ctx.fillStyle = C.gutter;
    ctx.fillRect(GUTTER, bottom, w - GUTTER, STRIP);
    ctx.strokeStyle = 'rgba(250,249,245,0.08)';
    ctx.beginPath();
    ctx.moveTo(GUTTER, bottom + 0.5);
    ctx.lineTo(w, bottom + 0.5);
    ctx.stroke();
    for (const o of s.ornaments) {
      if (o.t1 < t0) continue;
      if (o.t0 > t1) break;
      ctx.fillStyle = rgba(C.amber, this.selected === o ? 0.9 : 0.45);
      ctx.fillRect(X(o.t0), bottom + STRIP - 5, Math.max(2, X(o.t1) - X(o.t0)), 2);
    }
    this._drawStrip(ctx, s, X, t0, t1, pos, bottom);

    // playhead
    const px = X(pos);
    if (px >= GUTTER - 2 && px <= w + 2) {
      ctx.fillStyle = ghost ? C.teal : C.coral;
      ctx.fillRect(Math.round(px) - 1, 0, 2, h);
      const g = s.gridAt(pos);
      if (g > 0 && !ghost) {
        const y = Y(g);
        ctx.fillStyle = rgba(C.coral, 0.25);
        ctx.beginPath();
        ctx.arc(px, y, 10, 0, 6.3);
        ctx.fill();
        ctx.fillStyle = C.coral;
        ctx.beginPath();
        ctx.arc(px, y, 4.5, 0, 6.3);
        ctx.fill();
        ctx.strokeStyle = C.ink;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // hover read-out
    const hv = this.hover;
    if (hv && !this.drag && hv.x > GUTTER && hv.y > top && hv.y < bottom) {
      const t = this.timeAt(hv.x);
      const g = s.gridAt(t, true);
      ctx.strokeStyle = 'rgba(250,249,245,0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(hv.x) + 0.5, top);
      ctx.lineTo(Math.round(hv.x) + 0.5, bottom);
      ctx.stroke();
      const k = Math.round(g > 0 ? g : this.gridAtY(hv.y));
      const cents = g > 0 ? Math.round((g - k) * 100) : null;
      const text = `${fmtTime(Math.max(0, t), true)}   ${s.name(k)}${cents === null ? '' : `  ${cents >= 0 ? '+' : '−'}${Math.abs(cents)}¢`}`;
      ctx.font = `500 11px ${FONT}`;
      const tw = ctx.measureText(text).width + 16;
      const bx = Math.min(w - tw - 6, hv.x + 12);
      const by = Math.max(top + 28, (g > 0 ? Y(g) : hv.y) - 30);
      ctx.fillStyle = C.raised;
      roundRect(ctx, bx, by, tw, 22, 6);
      ctx.fill();
      ctx.fillStyle = C.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 8, by + 11.5);
      if (g > 0) {
        ctx.fillStyle = C.ink;
        ctx.beginPath();
        ctx.arc(hv.x, Y(g), 3, 0, 6.3);
        ctx.fill();
      }
    }
    ctx.restore();

    // gutter with swara names
    ctx.fillStyle = C.gutter;
    ctx.fillRect(0, 0, GUTTER, h);
    ctx.strokeStyle = 'rgba(250,249,245,0.08)';
    ctx.beginPath();
    ctx.moveTo(GUTTER - 0.5, 0);
    ctx.lineTo(GUTTER - 0.5, h);
    ctx.stroke();
    const fs = Math.max(9, Math.min(13, rowH * 0.78));
    ctx.font = `500 ${fs}px ${FONT}`;
    for (let k = Math.ceil(this.gLo); k <= Math.floor(this.gHi); k++) {
      const y = Y(k);
      if (y < top + 6 || y > bottom - 6) continue;
      const inScale = s.inScale(k);
      const lit = k === nowK;
      // when lanes are tight only the song's own swaras are named, so they can be read
      if (!inScale && rowH < 26 && !lit) continue;
      if (lit) {
        ctx.fillStyle = now.on ? C.coral : rgba(C.coral, 0.55);
        roundRect(ctx, 5, y - Math.min(11, rowH / 2 - 1), GUTTER - 10, Math.min(22, rowH - 2), 7);
        ctx.fill();
        ctx.font = `700 ${fs}px ${FONT}`;
      } else ctx.font = `500 ${fs}px ${FONT}`;
      ctx.fillStyle = lit ? C.bg : inScale ? C.ink : 'rgba(160,157,150,0.55)';
      drawSwara(ctx, k - s.saK, s.notation, s.saPc, GUTTER - 12, y, 'right');
    }

    // the swara wheel: which swara is being sung, and how the voice moves between them
    const plotW = w - GUTTER;
    const r = Math.max(30, Math.min(64, (bottom - top) * 0.17, (plotW * 0.35 - 24) / 2 - wheelPad(40)));
    const pad = wheelPad(r);
    drawWheel(ctx, s, ghost ? -1 : pos, GUTTER + 12 + pad + r, top + 30 + pad + r, r);
  }

  /**
   * Swara names on the plot: every note, and every touch between notes.
   * A name goes on the side the line did not come from; if that spot is taken
   * it tries the other side, and is left out only when both are.
   */
  _drawNames(ctx, s, X, Y, t0, t1, pos, ghost, pillH, size, top, bottom) {
    const marks = s.marks;
    const touches = this.pps >= 70;
    const small = Math.max(10, size - 1.5);
    /** @type {number[][]} */
    const taken = [];
    const free = (x, y, w, h) => {
      if (y - h / 2 < top + 2 || y + h / 2 > bottom - 2) return false;
      for (const b of taken) {
        if (x < b[0] + b[2] + 3 && x + w + 3 > b[0] && Math.abs(y - b[1]) < (h + b[3]) / 2 + 1) return false;
      }
      return true;
    };
    let i0 = 0;
    let hi = marks.length;
    while (i0 < hi) {
      const mid = (i0 + hi) >> 1;
      if (marks[mid][1] < t0) i0 = mid + 1; else hi = mid;
    }
    /** @type {{i:number,x:number,y:number,w:number,touch:number,live:boolean,dot:number[]|null}[]} */
    const out = [];
    // phrase openers first, then the other notes, then touches: that is the order
    // in which a name may be left out when there is no room
    for (const pass of [0, 1, 2]) {
      for (let i = i0; i < marks.length; i++) {
        const m = marks[i];
        if (m[0] > t1 + 1) break;
        const opener = s.openers.has(i);
        if ((pass === 0) !== opener && pass !== 2) continue;
        if (pass === 2 ? (!m[3] || opener) : m[3] && !opener) continue;
        if (m[3] && !touches && !opener) continue;
        ctx.font = `600 ${m[3] ? small : size}px ${FONT}`;
        const h = (m[3] ? small : size) + 3;
        const w = drawSwara(ctx, m[2] - s.saK, s.notation, s.saPc, -9999, -9999, 'left');
        const live = !ghost && pos >= m[0] && pos < m[1];
        let x;
        let above;
        let below;
        let dot = null;
        if (m[3]) {
          // a touch: named at the turning point itself
          const tm = (m[0] + m[1]) / 2;
          const g = s.gridAt(tm) || m[4];
          const peak = g >= (s.gridAt(tm - 0.05) || g) && g >= (s.gridAt(tm + 0.05) || g);
          dot = [X(tm), Y(g)];
          x = dot[0] - w / 2;
          above = dot[1] - h / 2 - 6;
          below = dot[1] + h / 2 + 6;
          if (!peak) [above, below] = [below, above];
        } else {
          // a note that began off screen keeps its name at the left edge
          x = Math.max(X(m[0]) + 1, Math.min(GUTTER + 8, X(m[1]) - w - 6));
          const y = Y(m[2]);
          const before = s.gridAt(m[0] - 0.04);
          above = y - pillH / 2 - h / 2;
          below = y + pillH / 2 + h / 2;
          if (before > m[2] + 0.5) [above, below] = [below, above];   // the line arrives from above
        }
        const y = free(x, above, w, h) ? above : free(x, below, w, h) ? below : null;
        if (y === null) {
          if (dot) out.push({ i, x: 0, y: 0, w: 0, touch: 1, live, dot });
          continue;
        }
        taken.push([x, y, w, h]);
        out.push({ i, x, y, w, touch: m[3], live, dot });
      }
    }
    for (const l of out) {
      const m = marks[l.i];
      if (l.dot) {
        ctx.fillStyle = C.bg;
        ctx.beginPath();
        ctx.arc(l.dot[0], l.dot[1], 4, 0, 6.3);
        ctx.fill();
        ctx.fillStyle = l.live ? C.coral : C.amber;
        ctx.beginPath();
        ctx.arc(l.dot[0], l.dot[1], 2.6, 0, 6.3);
        ctx.fill();
      }
      if (!l.w) continue;
      const h = (l.touch ? small : size) + 3;
      ctx.fillStyle = 'rgba(24,23,21,0.62)';
      roundRect(ctx, l.x - 3, l.y - h / 2, l.w + 6, h, 4);
      ctx.fill();
      ctx.font = `600 ${l.touch ? small : size}px ${FONT}`;
      ctx.fillStyle = l.live ? '#f3b9a2' : !s.inScale(m[2]) ? C.amber
        : l.touch ? 'rgba(250,249,245,0.78)' : 'rgba(250,249,245,0.95)';
      drawSwara(ctx, m[2] - s.saK, s.notation, s.saPc, l.x, l.y, 'left');
    }
  }

  /**
   * The melody written out under the plot. Notes are full size on the lower
   * line; touches are small and raised, the way kan swaras are written. When
   * swaras come too fast to fit under their own moment they run on to the
   * right, so a fast passage is still written out in full.
   */
  _drawStrip(ctx, s, X, t0, t1, pos, bottom) {
    const marks = s.marks;
    const baseY = bottom + 28;
    const touchY = bottom + 12;
    ctx.fillStyle = 'rgba(250,249,245,0.16)';
    for (const p of s.phrases) {
      if (p[1] < t0 || p[0] > t1) continue;
      ctx.fillRect(Math.round(X(p[0])) - 4, bottom + 8, 1, STRIP - 20);
    }
    let i = 0;
    let hi = marks.length;
    while (i < hi) {
      const mid = (i + hi) >> 1;
      if (marks[mid][1] < t0 - 2) i = mid + 1; else hi = mid;
    }
    let right = -1e9;
    let rightTouch = -1e9;
    for (; i < marks.length; i++) {
      const m = marks[i];
      if (m[0] > t1) break;
      const active = pos >= m[0] && pos < m[1];
      const touch = m[3] === 1;
      ctx.font = touch ? `500 10.5px ${FONT}` : `500 14px ${FONT}`;
      const at = X(touch ? (m[0] + m[1]) / 2 : m[0]);
      const x = Math.max(at, (touch ? rightTouch : right) + (touch ? 4 : 6));
      ctx.fillStyle = active ? C.coral : touch ? C.amber
        : s.inScale(m[2]) ? 'rgba(250,249,245,0.86)' : C.amber;
      const w = drawSwara(ctx, m[2] - s.saK, s.notation, s.saPc, x, touch ? touchY : baseY, 'left');
      if (touch) rightTouch = x + w; else right = x + w;
    }
  }
}

/** Room the wheel needs around its rim for the swara names. */
export const wheelPad = (/** @type {number} */ r) => Math.round(r * 0.2 + 30);

/**
 * The swara wheel. Twelve places on a circle with Sa at the top; the swaras of
 * the scale are joined into a shape and named at its corners. A needle follows
 * the exact pitch, so an ornament is seen swinging between corners, and the
 * corner of the swara being sung lights up. The next swara is ringed.
 * Pass a negative `pos` to draw it at rest.
 * @param {CanvasRenderingContext2D} ctx @param {import('./model.js').Song} s
 */
export function drawWheel(ctx, s, pos, cx, cy, r) {
  const TAU = Math.PI * 2;
  const now = pos < 0 ? null : s.swaraAt(pos);
  const idle = !now || now.silent;
  const g = pos < 0 ? 0 : s.gridAt(pos);
  const pad = wheelPad(r);
  const ang = (/** @type {number} */ semi) => -Math.PI / 2 + (semi / 12) * TAU;
  const pt = (/** @type {number} */ semi, /** @type {number} */ rr) => [cx + Math.cos(ang(semi)) * rr, cy + Math.sin(ang(semi)) * rr];
  const mod = (/** @type {number} */ k) => ((k % 12) + 12) % 12;
  const inScale = s.scale.inScale;
  const lit = idle || !now ? -1 : mod(now.k - s.saK);
  const next = now ? s.marks[now.i + 1] : s.marks[0];
  const soon = next && pos >= 0 && next[0] - pos < 1.5 ? mod(next[2] - s.saK) : -1;

  ctx.save();
  ctx.fillStyle = 'rgba(24,23,21,0.9)';
  ctx.beginPath();
  ctx.arc(cx, cy, r + pad, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(250,249,245,0.09)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(250,249,245,0.14)';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.stroke();

  // the scale as a shape
  ctx.beginPath();
  let started = false;
  for (let k = 0; k < 12; k++) {
    if (!inScale[k]) continue;
    const [x, y] = pt(k, r);
    if (started) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    started = true;
  }
  ctx.closePath();
  ctx.fillStyle = rgba(C.coral, 0.1);
  ctx.fill();
  ctx.strokeStyle = rgba(C.coral, 0.6);
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // where the voice has just been, along the rim
  if (g > 0) {
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2.5, r * 0.07);
    let before = g;
    for (let j = 1; j <= 30; j++) {
      const gj = s.gridAt(pos - j * 0.014);
      if (gj <= 0 || Math.abs(gj - before) > 3) break;
      const [x0, y0] = pt(before - s.saK, r);
      const [x1, y1] = pt(gj - s.saK, r);
      ctx.strokeStyle = rgba(C.coral, 0.75 * (1 - j / 31));
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      before = gj;
    }
    ctx.lineCap = 'butt';
  }

  // the corners
  for (let k = 0; k < 12; k++) {
    const [x, y] = pt(k, r);
    ctx.fillStyle = inScale[k] ? 'rgba(250,249,245,0.9)' : 'rgba(250,249,245,0.28)';
    ctx.beginPath();
    ctx.arc(x, y, inScale[k] ? Math.max(2.4, r * 0.055) : 1.5, 0, TAU);
    ctx.fill();
  }
  if (soon >= 0 && soon !== lit) {
    const [x, y] = pt(soon, r);
    ctx.strokeStyle = 'rgba(250,249,245,0.7)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(6, r * 0.13), 0, TAU);
    ctx.stroke();
  }
  if (lit >= 0 && now) {
    const [x, y] = pt(lit, r);
    ctx.fillStyle = rgba(C.coral, now.on ? 0.3 : 0.16);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(9, r * 0.2), 0, TAU);
    ctx.fill();
    ctx.fillStyle = now.on ? C.coral : rgba(C.coral, 0.6);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(4.2, r * 0.095), 0, TAU);
    ctx.fill();
  }

  // the needle: the exact pitch, wherever it is between two swaras
  const hub = r * 0.45;
  if (g > 0) {
    const [x, y] = pt(g - s.saK, r);
    const [hx, hy] = pt(g - s.saK, hub);
    ctx.strokeStyle = rgba(C.coral, 0.85);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = C.ink;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2.6, r * 0.055), 0, TAU);
    ctx.fill();
  }

  // names at the corners: the scale's own, and any other swara while it is sung
  const size = Math.max(9.5, Math.min(13, r * 0.21));
  for (let k = 0; k < 12; k++) {
    if (!inScale[k] && k !== lit) continue;
    const c = Math.cos(ang(k));
    const [x, y] = pt(k, r + 7 + size * 0.62);
    ctx.font = `${k === lit ? 700 : 500} ${size}px ${FONT}`;
    ctx.fillStyle = k === lit ? '#f3b9a2' : k === soon ? 'rgba(250,249,245,0.95)' : 'rgba(250,249,245,0.62)';
    drawSwara(ctx, k, s.notation, s.saPc, x, y, c > 0.35 ? 'left' : c < -0.35 ? 'right' : 'center');
  }

  // the middle: the swara itself, and how far through it the voice is
  ctx.fillStyle = C.bg;
  ctx.beginPath();
  ctx.arc(cx, cy, hub, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(250,249,245,0.1)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, hub, 0, TAU);
  ctx.stroke();
  if (!idle && now) {
    if (now.on) {
      ctx.strokeStyle = C.coral;
      ctx.beginPath();
      ctx.arc(cx, cy, hub, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0.02, now.frac));
      ctx.stroke();
    }
    ctx.font = `500 ${Math.round(hub * 1.02)}px ${SERIF}`;
    ctx.fillStyle = now.on ? '#f0a58b' : 'rgba(250,249,245,0.7)';
    drawSwara(ctx, now.k - s.saK, s.notation, s.saPc, cx, cy + 1, 'center');
  } else {
    ctx.fillStyle = 'rgba(160,157,150,0.5)';
    ctx.fillRect(cx - hub * 0.28, cy - 0.75, hub * 0.56, 1.5);
  }
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
export { roundRect };

/** First index with arr[i] >= v. */
function lowerBound(arr, v) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** First index with rows[i][col] >= v. */
function lowerBoundBy(rows, v, col) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][col] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------------------

export class Minimap {
  /**
   * @param {HTMLCanvasElement} canvas @param {import('./engine.js').Engine} engine
   * @param {View} view @param {{onSeek:(t:number)=>void, onUserScroll:()=>void}} handlers
   */
  constructor(canvas, engine, view, handlers) {
    this.canvas = canvas;
    this.engine = engine;
    this.view = view;
    this.h = handlers;
    /** @type {import('./model.js').Song|null} */
    this.song = null;
    this.cache = /** @type {HTMLCanvasElement|null} */ (null);
    this.cacheKey = '';
    let dragging = false;
    let moved = false;
    const at = (/** @type {PointerEvent} */ e) => {
      const r = canvas.getBoundingClientRect();
      return ((e.clientX - r.left) / r.width) * (this.song ? this.song.duration : 0);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.song) return;
      dragging = true;
      moved = false;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      moved = true;
      this.view.centerOn(at(e), 0.5);
      this.h.onUserScroll();
    });
    canvas.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      if (!moved) this.h.onSeek(at(e));
    });
  }

  setSong(song) { this.song = song; this.cacheKey = ''; }

  invalidate() { this.cacheKey = ''; }

  _render(w, h) {
    const s = /** @type {import('./model.js').Song} */ (this.song);
    const dpr = window.devicePixelRatio || 1;
    const c = document.createElement('canvas');
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const lo = s.gLo - 1;
    const hi = s.gHi + 1;
    const X = (/** @type {number} */ t) => (t / s.duration) * w;
    const Y = (/** @type {number} */ g) => 4 + (1 - (g - lo) / (hi - lo)) * (h - 10);
    // Sa line
    ctx.fillStyle = rgba(C.coral, 0.35);
    for (let k = s.saK - 12; k <= s.saK + 24; k += 12) if (k > lo && k < hi) ctx.fillRect(0, Math.round(Y(k)), w, 1);
    // contour: min and max per pixel column
    ctx.fillStyle = 'rgba(250,249,245,0.55)';
    const line = s.line;
    const per = line.length / w;
    for (let x = 0; x < w; x++) {
      let mn = 1e9;
      let mx = -1e9;
      const a = Math.floor(x * per);
      const b = Math.min(line.length, Math.floor((x + 1) * per));
      for (let i = a; i < b; i++) {
        const m = line[i];
        if (m > 0) { if (m < mn) mn = m; if (m > mx) mx = m; }
      }
      if (mx > 0) {
        const y1 = Y(mx - s.tuning);
        const y2 = Y(mn - s.tuning);
        ctx.fillRect(x, y1, 1, Math.max(1.5, y2 - y1));
      }
    }
    // ornaments along the bottom, taller = harder
    for (const o of s.ornaments) {
      ctx.fillStyle = rgba(C.amber, 0.35 + 0.13 * o.level);
      ctx.fillRect(X(o.t0), h - 1 - o.level * 1.6, Math.max(1.5, X(o.t1) - X(o.t0)), o.level * 1.6);
    }
    return c;
  }

  draw() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.fillStyle = C.gutter;
    ctx.fillRect(0, 0, w, h);
    const s = this.song;
    if (!s || w < 10) return;
    const key = `${s.id}:${w}:${h}:${s.saK}:${s.exact}`;
    if (key !== this.cacheKey) {
      this.cache = this._render(w, h);
      this.cacheKey = key;
    }
    if (this.cache) ctx.drawImage(this.cache, 0, 0, w, h);
    const X = (/** @type {number} */ t) => (t / s.duration) * w;
    const eng = this.engine;
    if (eng.loop) {
      ctx.fillStyle = rgba(C.coral, eng.loopOn ? 0.3 : 0.14);
      ctx.fillRect(X(eng.loop.a), 0, Math.max(2, X(eng.loop.b) - X(eng.loop.a)), h);
    }
    for (const b of s.bookmarks) {
      ctx.fillStyle = C.teal;
      ctx.fillRect(X(b.a), 0, Math.max(2, X(b.b) - X(b.a)), 2);
    }
    const v = this.view;
    const xa = Math.max(0, X(v.t0));
    const xb = Math.min(w, X(v.t1));
    ctx.fillStyle = 'rgba(250,249,245,0.09)';
    ctx.fillRect(xa, 0, xb - xa, h);
    ctx.strokeStyle = 'rgba(250,249,245,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(xa + 0.5, 0.5, Math.max(2, xb - xa - 1), h - 1);
    ctx.fillStyle = C.coral;
    ctx.fillRect(Math.round(X(eng.position())) - 1, 0, 2, h);
  }
}
