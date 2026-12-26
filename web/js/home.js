// @ts-check
// The home page: a live drawing of the demo phrase, and the page's illustrations.
// Nothing here is needed to use the app; if the demo cannot be loaded the
// preview simply stays empty.

import { api, decodeAnalysis } from './store.js';
import { Song } from './model.js';
import { C, drawLanes, fitCanvas, roundRect, strokeContour } from './view.js';
import { drawSwara, harmoniumName, ORNAMENT_INFO, swaraHtml } from './swara.js';

const FONT = '"Inter", system-ui, sans-serif';
const SERIF = '"Cormorant Garamond", "Iowan Old Style", Georgia, serif';
const TAU = Math.PI * 2;
const rgba = (/** @type {string} */ hex, /** @type {number} */ a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

// ------------------------------------------------------------ live preview

class Preview {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    /** @type {Song|null} */
    this.song = null;
    this.loading = false;
    this.raf = 0;
    this.clock = 0;
    this.last = 0;
    this.lensG = 0;
    this.lensA = 1;
    this.still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  async load() {
    if (this.song || this.loading) return;
    this.loading = true;
    try {
      const [a, scales] = await Promise.all([api.analysis('demo'), api.scales()]);
      this.song = new Song(decodeAnalysis(a), {}, scales);
      $('heroSa').textContent = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][this.song.saPc];
      $('heroScale').textContent = this.song.scale.thaat;
      $('heroBpm').textContent = String(Math.round(this.song.bpm || a.tempo.bpm));
      this.draw();
    } catch {
      /* no demo: the frame stays empty */
    }
    this.loading = false;
  }

  start() {
    this.load();
    if (this.raf) return;
    this.last = 0;
    const tick = (/** @type {number} */ now) => {
      this.raf = requestAnimationFrame(tick);
      if (document.hidden) { this.last = 0; return; }
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
      this.last = now;
      if (!this.still) this.clock += dt * 0.5;       // half speed, like the app slowed down
      this.draw();
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  draw() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);
    const s = this.song;
    if (!s || w < 40) return;

    const first = s.phrases.length ? s.phrases[0][0] : 0;
    const begin = Math.max(0, first - 0.5);
    const span = s.duration - begin;
    const pos = this.still ? (s.ornaments[2] ? s.ornaments[2].t0 + 0.15 : begin + 2)
      : begin + (this.clock % span);

    const GUT = w < 430 ? 38 : 48;
    const STRIP = 30;
    const top = 8;
    const bottom = h - STRIP;
    const gLo = Math.floor(s.gLo) - 2.5;
    const gHi = Math.ceil(s.gHi) + 2.5;
    const rowH = (bottom - top) / (gHi - gLo);
    const pps = (w - GUT) / 3.4;
    const headX = GUT + (w - GUT) * 0.33;
    const t0 = pos - (headX - GUT) / pps;
    const t1 = t0 + (w - GUT) / pps;
    const X = (/** @type {number} */ t) => GUT + (t - t0) * pps;
    const Y = (/** @type {number} */ g) => top + (gHi - g) * rowH;
    const now = s.swaraAt(pos);
    const nowK = now && !now.silent ? now.k : null;
    const g = s.gridAt(pos);

    ctx.save();
    ctx.beginPath();
    ctx.rect(GUT, 0, w - GUT, h);
    ctx.clip();
    drawLanes(ctx, s, Y, GUT, w, gLo, gHi, rowH);
    if (nowK !== null && now) {
      ctx.fillStyle = rgba(C.coral, now.on ? 0.2 : 0.1);
      ctx.fillRect(GUT, Y(nowK) - rowH / 2, w - GUT, rowH);
    }
    // beats
    for (let i = 0; i < s.beats.length; i++) {
      const b = s.beats[i];
      if (b < t0 || b > t1) continue;
      ctx.fillStyle = s.accents[i] ? 'rgba(250,249,245,0.13)' : 'rgba(250,249,245,0.05)';
      ctx.fillRect(Math.round(X(b)), top, 1, bottom - top);
    }
    // ornaments
    ctx.font = `500 10.5px ${FONT}`;
    for (const o of s.ornaments) {
      if (o.t1 < t0 || o.t0 > t1) continue;
      const x = X(o.t0);
      const live = pos >= o.t0 && pos <= o.t1;
      ctx.fillStyle = rgba(C.amber, live ? 0.2 : 0.09);
      ctx.fillRect(x, top, Math.max(2, X(o.t1) - x), bottom - top);
      const label = ORNAMENT_INFO[o.type].label;
      const tw = ctx.measureText(label).width + 12 + o.level * 5;
      ctx.fillStyle = live ? C.amber : rgba(C.amber, 0.18);
      roundRect(ctx, x, top + 5, tw, 17, 8.5);
      ctx.fill();
      ctx.fillStyle = live ? C.bg : C.amber;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 6, top + 14);
      for (let d = 0; d < o.level; d++) {
        ctx.beginPath();
        ctx.arc(x + tw - 6 - (o.level - 1 - d) * 5, top + 13.5, 1.5, 0, TAU);
        ctx.fill();
      }
    }
    // held notes
    const pillH = Math.max(5, Math.min(20, rowH * 0.74));
    const size = Math.max(10, Math.min(13.5, rowH * 0.62));
    /** @type {{x:number,y:number,n:number[],live:boolean}[]} */
    const labels = [];
    let right = -1e9;
    let lastY = 0;
    for (const n of s.notes) {
      if (n[1] < t0 || n[0] > t1) continue;
      const x = X(n[0]);
      const y = Y(n[2]);
      const live = pos >= n[0] && pos < n[1];
      ctx.fillStyle = live ? rgba(C.coral, 0.6) : 'rgba(250,249,245,0.13)';
      roundRect(ctx, x, y - pillH / 2, Math.max(2, X(n[1]) - x), pillH, Math.min(pillH / 2, 6));
      ctx.fill();
      const ly = y - pillH / 2 - size * 0.5 - 1;
      if (x > right + 3 || Math.abs(ly - lastY) > size) {
        labels.push({ x: x + 1, y: ly, n, live });
        right = x + size * 1.9;
        lastY = ly;
      }
    }
    // what is still to come is dimmer than what has been sung
    strokeContour(ctx, s, X, Y, { from: t0, to: t1, color: 'rgba(250,249,245,0.5)', width: 2 });
    strokeContour(ctx, s, X, Y, { from: t0, to: pos, color: C.ink, width: 2.2 });
    strokeContour(ctx, s, X, Y, { from: pos - 0.22, to: pos, color: C.coral, width: 3.2 });
    ctx.font = `600 ${size}px ${FONT}`;
    for (const l of labels) {
      ctx.fillStyle = l.live ? '#f3b9a2' : 'rgba(250,249,245,0.88)';
      drawSwara(ctx, l.n[2] - s.saK, 'hindustani', s.saPc, l.x, l.y, 'left');
    }
    // sargam strip
    ctx.fillStyle = C.gutter;
    ctx.fillRect(GUT, bottom, w - GUT, STRIP);
    ctx.font = `500 12px ${FONT}`;
    right = -1e9;
    for (const n of s.notes) {
      if (n[1] < t0 || n[0] > t1) continue;
      const x = X(n[0]);
      if (x < right + 5) continue;
      ctx.fillStyle = pos >= n[0] && pos < n[1] ? C.coral : 'rgba(250,249,245,0.7)';
      right = x + drawSwara(ctx, n[2] - s.saK, 'hindustani', s.saPc, x, bottom + STRIP / 2 - 1, 'left');
    }
    // playhead
    ctx.fillStyle = C.coral;
    ctx.fillRect(Math.round(headX) - 1, 0, 2, h);
    if (g > 0) {
      const y = Y(g);
      ctx.fillStyle = rgba(C.coral, 0.25);
      ctx.beginPath();
      ctx.arc(headX, y, 10, 0, TAU);
      ctx.fill();
      ctx.fillStyle = C.coral;
      ctx.beginPath();
      ctx.arc(headX, y, 4.5, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (nowK !== null && now) {
        ctx.font = `700 16px ${FONT}`;
        const tw = drawSwara(ctx, nowK - s.saK, 'hindustani', s.saPc, -999, -999, 'left');
        const bw = tw + 20;
        const by = y - 42 < top + 26 ? y + 14 : y - 42;
        ctx.fillStyle = now.on ? C.coral : '#8a5a48';
        roundRect(ctx, headX - bw - 9, by, bw, 30, 9);
        ctx.fill();
        ctx.fillStyle = now.on ? '#1c1310' : 'rgba(250,249,245,0.85)';
        drawSwara(ctx, nowK - s.saK, 'hindustani', s.saPc, headX - 9 - bw / 2, by + 15, 'center');
      }
    }
    ctx.restore();

    // gutter
    ctx.fillStyle = C.gutter;
    ctx.fillRect(0, 0, GUT, h);
    const fs = Math.max(9, Math.min(12.5, rowH * 0.74));
    for (let k = Math.ceil(gLo); k <= Math.floor(gHi); k++) {
      const y = Y(k);
      if (y < top + 6 || y > bottom - 6) continue;
      const lit = k === nowK;
      if (!s.inScale(k) && !lit) continue;
      if (lit) {
        ctx.fillStyle = C.coral;
        roundRect(ctx, 4, y - Math.min(10, rowH / 2 - 1), GUT - 8, Math.min(20, rowH - 2), 6);
        ctx.fill();
      }
      ctx.font = `${lit ? 700 : 500} ${fs}px ${FONT}`;
      ctx.fillStyle = lit ? C.bg : C.ink;
      drawSwara(ctx, k - s.saK, 'hindustani', s.saPc, GUT - 10, y, 'right');
    }

    this._wheel(ctx, s, nowK, now ? now.on : false, w - 66, top + 70, 40);
    // the glass fades away while nobody is singing
    this.lensA = this.still ? 1 : this.lensA + ((g > 0 ? 1 : 0) - this.lensA) * 0.07;
    if (w >= 470 && h >= 330 && this.lensA > 0.02) this._lens(ctx, s, pos, g, headX, g > 0 ? Y(g) : 0, w - 84, bottom - 82, 64, pps, rowH);
  }

  /** The twelve swaras on a circle, the scale as a shape inside it. */
  _wheel(ctx, s, nowK, on, cx, cy, r) {
    ctx.fillStyle = 'rgba(24,23,21,0.9)';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 18, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(250,249,245,0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
    const at = (/** @type {number} */ k) => {
      const a = -Math.PI / 2 + (k / 12) * TAU;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    };
    ctx.beginPath();
    let started = false;
    for (let k = 0; k < 12; k++) {
      if (!s.scale.inScale[k]) continue;
      const [x, y] = at(k);
      if (started) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      started = true;
    }
    ctx.closePath();
    ctx.fillStyle = rgba(C.coral, 0.1);
    ctx.fill();
    ctx.strokeStyle = rgba(C.coral, 0.55);
    ctx.stroke();
    const rel = nowK === null ? -1 : (((nowK - s.saK) % 12) + 12) % 12;
    for (let k = 0; k < 12; k++) {
      const [x, y] = at(k);
      const inScale = s.scale.inScale[k];
      ctx.fillStyle = inScale ? 'rgba(250,249,245,0.85)' : 'rgba(250,249,245,0.25)';
      ctx.beginPath();
      ctx.arc(x, y, inScale ? 2.6 : 1.5, 0, TAU);
      ctx.fill();
    }
    if (rel >= 0) {
      const [x, y] = at(rel);
      ctx.strokeStyle = rgba(C.coral, on ? 0.9 : 0.45);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = rgba(C.coral, 0.28);
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, TAU);
      ctx.fill();
      ctx.fillStyle = C.coral;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = C.bg;
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, TAU);
    ctx.fill();
    ctx.font = `500 17px ${SERIF}`;
    ctx.fillStyle = rel >= 0 && nowK !== null ? '#f0a58b' : 'rgba(160,157,150,0.6)';
    if (rel >= 0 && nowK !== null) drawSwara(ctx, rel, 'hindustani', s.saPc, cx, cy + 1, 'center');
  }

  /** A magnifying glass that follows the voice: the same line, three times closer. */
  _lens(ctx, s, pos, g, headX, headY, cx, cy, r, pps, rowH) {
    if (g > 0) this.lensG = this.lensG ? this.lensG + (g - this.lensG) * 0.12 : g;
    const g0 = this.lensG || s.saK + 4;
    ctx.save();
    ctx.globalAlpha = this.lensA;
    const zx = pps * 3;
    const zy = rowH * 2.1;
    const X = (/** @type {number} */ t) => cx + (t - pos) * zx;
    const Y = (/** @type {number} */ gg) => cy - (gg - g0) * zy;
    if (g > 0) {
      // the thread from the voice to the glass
      const a = Math.atan2(headY - cy, headX - cx);
      ctx.strokeStyle = rgba(C.coral, 0.45);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(headX, headY);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.clip();
    ctx.fillStyle = '#100f0e';
    ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    const half = r / zy;
    drawLanes(ctx, s, Y, cx - r, cx + r, g0 - half, g0 + half, zy);
    const dt = r / zx;
    for (const n of s.notes) {
      if (n[1] < pos - dt || n[0] > pos + dt) continue;
      const live = pos >= n[0] && pos < n[1];
      ctx.fillStyle = live ? rgba(C.coral, 0.55) : 'rgba(250,249,245,0.13)';
      roundRect(ctx, X(n[0]), Y(n[2]) - 13, Math.max(3, X(n[1]) - X(n[0])), 26, 7);
      ctx.fill();
    }
    strokeContour(ctx, s, X, Y, { from: pos - dt, to: pos + dt, color: C.ink, width: 3.2 });
    ctx.font = `600 12px ${FONT}`;
    for (const m of s.marks) {
      const t = (m[0] + m[1]) / 2;
      if (t < pos - dt || t > pos + dt) continue;
      ctx.fillStyle = C.amber;
      ctx.beginPath();
      ctx.arc(X(t), Y(m[2]), 3.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = 'rgba(250,249,245,0.9)';
      drawSwara(ctx, m[2] - s.saK, 'hindustani', s.saPc, X(t), Y(m[2]) - 22, 'center');
    }
    ctx.fillStyle = rgba(C.coral, 0.8);
    ctx.fillRect(cx - 0.75, cy - r, 1.5, 2 * r);
    ctx.restore();
    ctx.strokeStyle = rgba(C.coral, 0.22);
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 3, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = C.coral;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
    // its handle and what it does
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.72, cy + r * 0.72);
    ctx.lineTo(cx + r * 0.72 + 13, cy + r * 0.72 + 13);
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.font = `600 10px ${FONT}`;
    const label = '3× CLOSER';
    const tw = ctx.measureText(label).width + 14;
    ctx.fillStyle = C.coral;
    roundRect(ctx, cx - tw / 2, cy - r - 9, tw, 18, 9);
    ctx.fill();
    ctx.fillStyle = '#1c1310';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy - r + 0.5);
    ctx.restore();
  }
}

// ----------------------------------------------------------- illustrations

const ease = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ u) => (
  a + (b - a) * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, u)))));

/** A melody that steps from level to level: [[start x, semitones above Sa], ...]. */
const stepped = (/** @type {number[][]} */ seq, ramp = 0.035) => (/** @type {number} */ x) => {
  let i = 0;
  while (i + 1 < seq.length && seq[i + 1][0] <= x) i++;
  return i === 0 ? seq[0][1] : ease(seq[i - 1][1], seq[i][1], (x - seq[i][0]) / ramp + 0.5);
};

/** The six ornaments, each as a pitch curve over 0..1 and the swaras it touches. */
const SHAPES = {
  meend: { deva: 'मींड', f: (/** @type {number} */ x) => ease(0, 4, (x - 0.28) / 0.44), touch: [[0.22, 0], [0.78, 4]], sign: ' ⌒ ' },
  kan: { deva: 'कण', f: stepped([[0, 2], [0.43, 4], [0.53, 2]], 0.09), touch: [[0.2, 2], [0.48, 4], [0.76, 2]], sign: ' ' },
  andolan: {
    deva: 'आंदोलन',
    f: (/** @type {number} */ x) => 2 + 0.85 * Math.sin((x - 0.14) / 0.72 * TAU * 2.5) * ease(0, 1, (x - 0.1) / 0.1) * ease(1, 0, (x - 0.8) / 0.1),
    touch: [[0.5, 2]], sign: ' ', wave: '∿',
  },
  gamak: {
    deva: 'गमक',
    f: (/** @type {number} */ x) => 3 + 1.25 * Math.sin((x - 0.16) / 0.68 * TAU * 5.5) * ease(0, 1, (x - 0.12) / 0.06) * ease(1, 0, (x - 0.82) / 0.06),
    touch: [[0.5, 2], [0.5, 4]], sign: ' ', wave: '∿∿',
  },
  murki: { deva: 'मुर्की', f: stepped([[0, 4], [0.3, 5], [0.4, 4], [0.5, 2], [0.6, 4], [0.7, 2]]), touch: [[0.15, 4], [0.35, 5], [0.45, 4], [0.55, 2], [0.65, 4], [0.85, 2]], sign: ' ' },
  harkat: {
    deva: 'हरकत',
    f: stepped([[0, 4], [0.16, 5], [0.24, 7], [0.32, 9], [0.4, 7], [0.48, 5], [0.56, 4], [0.64, 2], [0.72, 4], [0.8, 2]], 0.03),
    touch: [[0.08, 4], [0.2, 5], [0.28, 7], [0.36, 9], [0.44, 7], [0.52, 5], [0.6, 4], [0.68, 2], [0.76, 4], [0.9, 2]], sign: ' ',
  },
};

/** SVG path for y = f(x), x in [x0, x1], drawn into a box. */
function tracePath(f, x0, x1, box, lo, hi, n = 160) {
  let d = '';
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const px = box.x + x * box.w;
    const py = box.y + (1 - (f(x) - lo) / (hi - lo)) * box.h;
    d += `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
  }
  return d;
}

function ornamentCards() {
  const scale = [0, 2, 4, 5, 7, 9, 11];
  return Object.entries(SHAPES).map(([type, sh]) => {
    const levels = sh.touch.map((t) => t[1]);
    const lo = Math.min(...levels) - 1.6;
    const hi = Math.max(...levels) + 1.6;
    const box = { x: 30, y: 8, w: 222, h: 104 };
    const Y = (/** @type {number} */ g) => box.y + (1 - (g - lo) / (hi - lo)) * box.h;
    let lanes = '';
    for (const k of scale) {
      if (k < lo + 0.5 || k > hi - 0.5) continue;
      const used = levels.includes(k);
      lanes += `<line x1="${box.x}" x2="${box.x + box.w}" y1="${Y(k).toFixed(1)}" y2="${Y(k).toFixed(1)}" class="${used ? 'lane used' : 'lane'}"/>`;
      lanes += `<text x="${box.x - 8}" y="${(Y(k) + 3.5).toFixed(1)}" class="${used ? 'ln used' : 'ln'}">${['Sa', '', 'Re', '', 'Ga', 'Ma', '', 'Pa', '', 'Dha', '', 'Ni'][k]}</text>`;
    }
    const dots = type === 'andolan' || type === 'gamak' ? ''
      : sh.touch.map(([x, g]) => `<circle cx="${(box.x + x * box.w).toFixed(1)}" cy="${Y(g).toFixed(1)}" r="3.6" class="dot"/>`).join('');
    const names = sh.touch.map((t) => swaraHtml(t[1], 'hindustani', 0));
    const say = sh.wave ? `${names[0]} <i>${sh.wave}</i>${names[1] ? ` ${names[1]}` : ''}` : names.join(sh.sign === ' ⌒ ' ? ' <i>⌒</i> ' : ' ');
    const hint = ORNAMENT_INFO[type].hint;
    return `<article class="orn-card">
      <svg viewBox="0 0 260 120" aria-hidden="true">${lanes}<path d="${tracePath(sh.f, 0, 1, box, lo, hi)}" class="line"/>${dots}</svg>
      <h3>${ORNAMENT_INFO[type].label} <span class="deva" lang="hi">${sh.deva}</span></h3>
      <p>${hint[0].toUpperCase()}${hint.slice(1)}.</p>
      <div class="say">${say}</div>
    </article>`;
  }).join('');
}

/** Small pictures for the five steps. Deterministic, so they never change between visits. */
function stepArt(kind) {
  const rnd = (/** @type {number} */ i, /** @type {number} */ k) => 0.5 + 0.5 * Math.sin(i * 12.9898 * k + k * 4.1) * Math.sin(i * 0.37 + k);
  const bars = (y, hMax, k, cls, n = 44) => Array.from({ length: n }, (_, i) => {
    const hh = 2 + hMax * rnd(i, k) * (0.45 + 0.55 * Math.sin((i / n) * Math.PI));
    return `<rect x="${(8 + i * 4.2).toFixed(1)}" y="${(y - hh / 2).toFixed(1)}" width="2.4" height="${hh.toFixed(1)}" rx="1.2" class="${cls}"/>`;
  }).join('');
  const lanes = [22, 40, 58, 76].map((y) => `<line x1="6" x2="194" y1="${y}" y2="${y}" class="lane"/>`).join('');
  const tune = stepped([[0, 1], [0.2, 2], [0.36, 3], [0.46, 2], [0.56, 1], [0.66, 2], [0.76, 0]], 0.06);
  const wobble = (/** @type {number} */ x) => tune(x) + 0.16 * Math.sin(x * 70) + 0.07 * Math.sin(x * 190);
  const box = { x: 8, y: 22, w: 184, h: 54 };
  if (kind === 'song') return `<svg viewBox="0 0 200 96">${bars(48, 62, 1.7, 'ink')}</svg>`;
  if (kind === 'split') return `<svg viewBox="0 0 200 96">${bars(28, 34, 2.9, 'coral')}${bars(70, 30, 1.7, 'soft')}<text x="8" y="12" class="cap coral">VOICE</text><text x="8" y="94" class="cap">BAND</text></svg>`;
  if (kind === 'pitch') {
    let dots = '';
    for (let i = 0; i <= 62; i++) {
      const x = i / 62;
      dots += `<circle cx="${(box.x + x * box.w).toFixed(1)}" cy="${(box.y + (1 - wobble(x) / 3) * box.h).toFixed(1)}" r="1.5" class="coralf"/>`;
    }
    return `<svg viewBox="0 0 200 96">${lanes}${dots}</svg>`;
  }
  if (kind === 'sa') {
    const pt = (/** @type {number} */ k, /** @type {number} */ r) => {
      const a = -Math.PI / 2 + (k / 12) * TAU;
      return [100 + Math.cos(a) * r, 48 + Math.sin(a) * r];
    };
    const major = [0, 2, 4, 5, 7, 9, 11];
    const poly = major.map((k) => pt(k, 34).map((v) => v.toFixed(1)).join(',')).join(' ');
    const ticks = Array.from({ length: 12 }, (_, k) => {
      const [x, y] = pt(k, 34);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${major.includes(k) ? 2.6 : 1.4}" class="${k === 0 ? 'coralf' : major.includes(k) ? 'inkf' : 'softf'}"/>`;
    }).join('');
    return `<svg viewBox="0 0 200 96"><circle cx="100" cy="48" r="34" class="ring"/><polygon points="${poly}" class="poly"/>${ticks}<circle cx="100" cy="14" r="7" class="halo"/><text x="100" y="52" class="mid">Sa</text><text x="150" y="30" class="cap">SCALE</text><text x="150" y="42" class="capv">Bilawal</text><text x="150" y="62" class="cap">TEMPO</text><text x="150" y="74" class="capv">84</text></svg>`;
  }
  // notes: the line keeps its small movements; the pills say which swara each stretch is
  const pills = [[0, 0.2, 1], [0.2, 0.36, 2], [0.36, 0.46, 3], [0.46, 0.56, 2], [0.56, 0.66, 1], [0.66, 0.76, 2], [0.76, 1, 0]].map(([a, b, lv]) => (
    `<rect x="${(box.x + a * box.w + 1).toFixed(1)}" y="${(box.y + (1 - lv / 3) * box.h - 6).toFixed(1)}" width="${((b - a) * box.w - 2).toFixed(1)}" height="12" rx="5" class="pill"/>`)).join('');
  const gentle = (/** @type {number} */ x) => tune(x) + 0.14 * Math.sin(x * 70);
  return `<svg viewBox="0 0 200 96">${lanes}<rect x="${box.x + 0.36 * box.w}" y="14" width="${0.4 * box.w}" height="70" class="band"/>${pills}<path d="${tracePath(gentle, 0, 1, box, 0, 3)}" class="coralline"/></svg>`;
}

function buildUp() {
  const sh = SHAPES.murki;
  const box = { x: 0, y: 6, w: 300, h: 60 };
  const [lo, hi] = [1.4, 5.6];
  const cuts = [0.3, 0.4, 0.5, 0.6, 1];
  const names = sh.touch.map((t) => swaraHtml(t[1], 'hindustani', 0));
  const rows = [1, 2, 3, 4, 5].map((k) => {
    const end = cuts[k - 1];
    return `<div class="bu-row${k === 5 ? ' whole' : ''}">
      <span class="bu-n">${k === 5 ? 'All' : k === 1 ? '1' : `1–${k}`}</span>
      <svg viewBox="0 0 300 72" preserveAspectRatio="none"><path d="${tracePath(sh.f, 0, 1, box, lo, hi)}" class="rest"/><path d="${tracePath(sh.f, 0, end, box, lo, hi, 120)}" class="done"/></svg>
      <span class="bu-say">${names.slice(0, k + 1).join(' ')}</span>
    </div>`;
  }).join('');
  const ladder = [40, 55, 70, 85, 100].map((p) => `<span style="--p:${p}"><i></i>${p}%</span>`).join('');
  return `<div class="bu-head"><span>Build it up</span><span>a murki, one swara more each time</span></div>${rows}
    <div class="bu-head second"><span>Speed ladder</span><span>the same loop, a little faster each time</span></div><div class="ladder">${ladder}</div>`;
}

function notationTable() {
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const row = (/** @type {string} */ label, /** @type {(k:number)=>string} */ cell, cls = '') => (
    `<div class="nt-row ${cls}"><span class="nt-label">${label}</span>${Array.from({ length: 12 }, (_, k) => (
      `<span class="nt-cell${scale.includes(k) ? ' in' : ''}">${cell(k)}</span>`)).join('')}</div>`);
  const keys = `<div class="nt-row keys"><span class="nt-label"></span>${Array.from({ length: 12 }, (_, k) => (
    `<span class="nt-key ${harmoniumName(k).startsWith('Kali') ? 'kali' : 'safed'}${scale.includes(k) ? ' in' : ''}"></span>`)).join('')}</div>`;
  return keys
    + row('Hindustani', (k) => swaraHtml(k, 'hindustani', 0), 'big')
    + row('Carnatic', (k) => swaraHtml(k, 'carnatic', 0))
    + row('Western', (k) => swaraHtml(k, 'western', 0))
    + row('Harmonium', (k) => harmoniumName(k).replace(' ', '<br>'), 'small');
}

/** Rings, spokes and the scale's shape, large and faint behind the hero. */
function heroRings() {
  const pt = (/** @type {number} */ k, /** @type {number} */ r) => {
    const a = -Math.PI / 2 + (k / 12) * TAU;
    return `${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`;
  };
  const major = [0, 2, 4, 5, 7, 9, 11];
  const rings = [120, 190, 260, 330, 400].map((r) => `<circle r="${r}"/>`).join('');
  const spokes = Array.from({ length: 12 }, (_, k) => `<line x1="${pt(k, 120).replace(',', '" y1="')}" x2="${pt(k, 400).replace(',', '" y2="')}"/>`).join('');
  const dots = Array.from({ length: 12 }, (_, k) => `<circle cx="${pt(k, 260).replace(',', '" cy="')}" r="${major.includes(k) ? 5 : 2.5}" class="d"/>`).join('');
  const ticks = Array.from({ length: 96 }, (_, i) => {
    const a = (i / 96) * TAU;
    const r1 = i % 8 === 0 ? 384 : 392;
    return `<line x1="${(Math.cos(a) * r1).toFixed(1)}" y1="${(Math.sin(a) * r1).toFixed(1)}" x2="${(Math.cos(a) * 400).toFixed(1)}" y2="${(Math.sin(a) * 400).toFixed(1)}"/>`;
  }).join('');
  return `<svg viewBox="-410 -410 820 820"><g class="spin">${rings}${spokes}${ticks}<polygon points="${major.map((k) => pt(k, 260)).join(' ')}" class="p"/><polygon points="${[0, 4, 7].map((k) => pt(k, 190)).join(' ')}" class="p"/>${dots}</g></svg>`;
}

// ---------------------------------------------------------------- wiring

export function initHome() {
  const preview = new Preview(/** @type {HTMLCanvasElement} */ ($('heroCanvas')));
  $('heroBg').innerHTML = heroRings();
  $('ornCards').innerHTML = ornamentCards();
  $('buildup').innerHTML = buildUp();
  $('notationTable').innerHTML = notationTable();
  document.querySelectorAll('.art[data-art]').forEach((el) => {
    el.innerHTML = stepArt(/** @type {HTMLElement} */ (el).dataset.art);
  });
  document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    const el = document.getElementById(/** @type {HTMLElement} */ (b).dataset.goto || '');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $('instrument').addEventListener('click', () => { location.hash = 'song=demo'; });
  // only animate while the preview is on screen
  let onScreen = true;
  let active = false;
  const sync = () => (active && onScreen ? preview.start() : preview.stop());
  new IntersectionObserver((entries) => {
    onScreen = entries[0].isIntersecting;
    sync();
  }).observe($('heroCanvas'));
  return {
    start() { active = true; sync(); },
    stop() { active = false; sync(); },
  };
}
