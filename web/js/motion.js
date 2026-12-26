// @ts-check
// Movement on the home page. All of it is decoration: each piece runs only while
// it is on screen, and none of it runs for a visitor who asks for reduced motion.

import { fitCanvas } from './view.js';
import { drawSwara } from './swara.js';

export const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const TAU = Math.PI * 2;
const FONT = '"Inter", system-ui, sans-serif';

/** Steps that repeat on a timer while their element is on screen. */
class Loops {
  constructor() {
    this.active = false;
    /** @type {{el:Element, ms:number, step:()=>void, timer:number, seen:boolean}[]} */
    this.items = [];
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const it = this.items.find((x) => x.el === e.target);
        if (!it) continue;
        it.seen = e.isIntersecting;
        this._sync(it);
      }
    }, { threshold: 0.2 });
  }

  /** @param {Element} el @param {number} ms @param {()=>void} step */
  add(el, ms, step) {
    this.items.push({ el, ms, step, timer: 0, seen: false });
    this.io.observe(el);
  }

  _sync(it) {
    const run = this.active && it.seen;
    if (run && !it.timer) it.timer = window.setInterval(it.step, it.ms);
    if (!run && it.timer) {
      clearInterval(it.timer);
      it.timer = 0;
    }
  }

  /** @param {boolean} active */
  set(active) {
    this.active = active;
    this.items.forEach((it) => this._sync(it));
  }
}

// ------------------------------------------------------------------ tanpura

/**
 * Four strings across the page, tuned Pa Sa Sa Sa like a tanpura. They are
 * plucked in turn, and by a pointer that crosses them; a click also sounds one.
 * Each string moves as a plucked string does: a sum of its first few modes,
 * the higher ones dying away first.
 */
class Tanpura {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.raf = 0;
    this.last = 0;
    this.clock = 0;
    this.turn = 0;
    this.nextPluck = 0.6;
    this.touched = -10;
    /** semitones from Sa, seen frequency (Hz, slowed so the eye can follow), line weight */
    this.strings = [
      { semi: -5, hz: 3.0, weight: 1.5, amp: 0, at: 0.2, age: 9 },
      { semi: 0, hz: 4.0, weight: 1.1, amp: 0, at: 0.2, age: 9 },
      { semi: 0, hz: 4.0, weight: 1.1, amp: 0, at: 0.2, age: 9 },
      { semi: -12, hz: 2.0, weight: 2.1, amp: 0, at: 0.2, age: 9 },
    ];
    /** @type {{x:number,y:number}|null} */
    this.pointer = null;
    /** @type {AudioContext|null} */
    this.audio = null;
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerleave', () => { this.pointer = null; });
    canvas.addEventListener('click', (e) => this._click(e));
  }

  /** Where the strings sit, for the current size of the canvas. */
  _layout() {
    const r = this.canvas.getBoundingClientRect();
    const left = Math.max(46, r.width * 0.06);
    const right = r.width - Math.max(18, r.width * 0.06);
    const gap = (r.height - 44) / 3;
    return { w: r.width, h: r.height, left, right, y: (/** @type {number} */ i) => 22 + i * gap };
  }

  /** @param {number} i @param {number} at 0..1 along the string @param {number} amp pixels */
  pluck(i, at, amp) {
    const s = this.strings[i];
    s.at = Math.max(0.08, Math.min(0.92, at));
    s.amp = amp;
    s.age = 0;
  }

  _move(e) {
    const r = this.canvas.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    const before = this.pointer;
    this.pointer = p;
    if (!before) return;
    const L = this._layout();
    for (let i = 0; i < 4; i++) {
      const y = L.y(i);
      if ((before.y - y) * (p.y - y) < 0 && p.x > L.left && p.x < L.right) {
        const speed = Math.abs(p.y - before.y);
        this.pluck(i, (p.x - L.left) / (L.right - L.left), Math.min(17, 8 + speed * 0.5));
        this.touched = this.clock;
      }
    }
  }

  _click(e) {
    const r = this.canvas.getBoundingClientRect();
    const L = this._layout();
    const y = e.clientY - r.top;
    let best = 0;
    for (let i = 1; i < 4; i++) if (Math.abs(L.y(i) - y) < Math.abs(L.y(best) - y)) best = i;
    this.pluck(best, (e.clientX - r.left - L.left) / (L.right - L.left), 17);
    this.touched = this.clock;
    this._sound(best);
  }

  /** A soft plucked-string tone. Only ever starts from a click. */
  _sound(i) {
    try {
      const ac = this.audio || (this.audio = new AudioContext());
      const t = ac.currentTime;
      const real = new Float32Array(18);
      const imag = new Float32Array(18);
      for (let n = 1; n < 18; n++) imag[n] = (1 / n) * (0.55 + 0.45 * Math.sin(n * 1.7) ** 2);
      const osc = ac.createOscillator();
      osc.setPeriodicWave(ac.createPeriodicWave(real, imag));
      osc.frequency.value = 130.81 * 2 ** (this.strings[i].semi / 12);     // Sa on C
      const tone = ac.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.setValueAtTime(4200, t);
      tone.frequency.exponentialRampToValueAtTime(600, t + 3);
      const level = ac.createGain();
      level.gain.setValueAtTime(0, t);
      level.gain.linearRampToValueAtTime(0.13, t + 0.012);
      level.gain.exponentialRampToValueAtTime(0.0005, t + 3.4);
      osc.connect(tone).connect(level).connect(ac.destination);
      osc.start(t);
      osc.stop(t + 3.5);
    } catch {
      /* no sound: the strings still move */
    }
  }

  start() {
    if (this.raf) return;
    this.last = 0;
    const tick = (/** @type {number} */ now) => {
      this.raf = requestAnimationFrame(tick);
      const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0;
      this.last = now;
      this.clock += dt;
      // plucked in turn, the way a tanpura is played, unless a visitor is playing it
      if (this.clock > this.nextPluck && this.clock - this.touched > 3) {
        this.pluck(this.turn, 0.22, 11);
        this.turn = (this.turn + 1) % 4;
        this.nextPluck = this.clock + 1.25;
      }
      for (const s of this.strings) s.age += dt;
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
    ctx.clearRect(0, 0, w, h);
    const L = this._layout();
    const span = L.right - L.left;
    // the two bridges the strings run over
    ctx.fillStyle = 'rgba(20,20,19,0.75)';
    for (const x of [L.left, L.right]) {
      ctx.beginPath();
      ctx.roundRect(x - 2, L.y(0) - 9, 4, L.y(3) - L.y(0) + 18, 2);
      ctx.fill();
    }
    ctx.font = `500 12px ${FONT}`;
    for (let i = 0; i < 4; i++) {
      const s = this.strings[i];
      const y = L.y(i);
      const energy = s.amp * Math.exp(-s.age / 1.5);
      const shape = (/** @type {number} */ u, /** @type {number} */ phase) => {
        let d = 0;
        for (let n = 1; n <= 6; n++) {
          d += (Math.sin(n * Math.PI * s.at) / (n * n)) * Math.sin(n * Math.PI * u)
            * Math.cos(TAU * s.hz * n * s.age + phase) * Math.exp(-s.age * (0.25 + 0.3 * n));
        }
        return y + s.amp * 1.45 * d;
      };
      const line = (/** @type {number} */ phase) => {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(L.left, y);
        if (energy > 0.05) for (let k = 1; k < 90; k++) ctx.lineTo(L.left + (k / 90) * span, shape(k / 90, phase));
        ctx.lineTo(L.right, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      };
      ctx.lineWidth = s.weight;
      if (energy > 0.3) {
        // where the string was half a swing ago: the blur a moving string leaves
        ctx.strokeStyle = `rgba(204,120,92,${Math.min(0.32, energy * 0.045)})`;
        line(Math.PI);
      }
      ctx.strokeStyle = 'rgba(20,20,19,0.62)';
      line(0);
      if (energy > 0.3) {
        ctx.strokeStyle = `rgba(204,120,92,${Math.min(0.95, energy * 0.14)})`;
        line(0);
      }
      ctx.fillStyle = energy > 1 ? '#cc785c' : 'rgba(20,20,19,0.55)';
      drawSwara(ctx, s.semi, 'hindustani', 0, L.left - 12, y, 'right');
    }
  }
}

// ------------------------------------------------------------ small pieces

/** Count a number up from zero, once. */
function countUp(strong) {
  const node = strong.firstChild;
  const to = node ? parseInt(node.nodeValue || '', 10) : 0;
  if (!node || !to) return;
  const t0 = performance.now();
  const tick = (/** @type {number} */ now) => {
    const u = Math.min(1, (now - t0) / 1100);
    node.nodeValue = String(Math.round(to * (1 - (1 - u) ** 3)));
    if (u < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Wrap each word of an element in a span numbered --i, so CSS can light them in turn. */
function numberWords(el) {
  const words = (el.textContent || '').trim().split(/\s+/);
  el.innerHTML = words.map((word, i) => `<span style="--i:${i}">${word}</span>`).join(' ');
}

/**
 * Set the home page moving. Call after its illustrations are in the page.
 * Returns start/stop for when the home page is shown and hidden.
 */
export function initMotion() {
  const loops = new Loops();
  const tanpuraCanvas = /** @type {HTMLCanvasElement|null} */ (document.getElementById('tanpura'));
  const tanpura = tanpuraCanvas ? new Tanpura(tanpuraCanvas) : null;
  let active = false;
  let tanpuraSeen = false;
  const syncTanpura = () => {
    if (!tanpura) return;
    if (still) tanpura.draw();
    else if (active && tanpuraSeen) tanpura.start(); else tanpura.stop();
  };
  if (tanpuraCanvas) {
    new IntersectionObserver((entries) => {
      tanpuraSeen = entries[0].isIntersecting;
      syncTanpura();
    }).observe(tanpuraCanvas);
  }

  if (!still) {
    document.documentElement.classList.add('motion');

    // sections rise into place the first time they are scrolled to
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('seen');
        seen.unobserve(e.target);
        if (e.target.matches('.stats')) e.target.querySelectorAll('strong').forEach(countUp);
      }
    }, { threshold: 0.08, rootMargin: '0px 0px -5% 0px' });
    document.querySelectorAll('.stats, .sec-head, .steps li, .orn-card, .tools article, .buildup, .practice-text, .keys12-wide, .tanpura')
      .forEach((el) => {
        el.setAttribute('data-reveal', '');
        const sibs = el.parentElement ? Array.from(el.parentElement.children) : [];
        /** @type {HTMLElement} */ (el).style.setProperty('--i', String(el.matches('.steps li, .orn-card, .tools article') ? sibs.indexOf(el) : 0));
        seen.observe(el);
      });

    // looping pictures only move while they are in view
    const live = new IntersectionObserver((entries) => {
      for (const e of entries) e.target.classList.toggle('live', e.isIntersecting);
    }, { threshold: 0.1 });
    const sargam = document.querySelector('.hero .eyebrow .deva');
    if (sargam) numberWords(sargam);
    document.querySelectorAll('.hero, .steps, .orn-cards').forEach((el) => live.observe(el));

    // build-up: one swara more each time, then the whole ornament
    const rows = Array.from(document.querySelectorAll('#buildup .bu-row'));
    const rungs = Array.from(document.querySelectorAll('#buildup .ladder span'));
    let beat = -1;
    const box = document.getElementById('buildup');
    if (box && rows.length) {
      loops.add(box, 1150, () => {
        beat = (beat + 1) % (rows.length + 2);
        rows.forEach((r, i) => r.classList.toggle('on', i === Math.min(beat, rows.length - 1)));
        rungs.forEach((r, i) => {
          r.classList.toggle('on', i === Math.min(beat, rungs.length - 1));
          r.classList.toggle('past', i < beat);
        });
      });
    }

    // notation: the scale walks up the keys and back down
    const table = document.getElementById('notationTable');
    if (table) {
      const walk = [0, 2, 4, 5, 7, 9, 11, 9, 7, 5, 4, 2];
      let at = -1;
      loops.add(table, 430, () => {
        at = (at + 1) % walk.length;
        table.querySelectorAll('.lit').forEach((c) => c.classList.remove('lit'));
        table.querySelectorAll('.nt-row').forEach((row) => {
          const cell = row.children[walk[at] + 1];
          if (cell) cell.classList.add('lit');
        });
      });
    }
  }

  return {
    start() { active = true; loops.set(true); syncTanpura(); },
    stop() { active = false; loops.set(false); syncTanpura(); },
  };
}
