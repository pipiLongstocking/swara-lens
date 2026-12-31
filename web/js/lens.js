// @ts-check
// The ornament lens: a magnified view of one ornament (or any selected region),
// its swaras step by step, and the practice drills that rebuild it.

import { C, fitCanvas, strokeContour, drawLanes, roundRect } from './view.js';
import { drawSwara, swaraHtml, ORNAMENT_INFO } from './swara.js';
import { fmtTime } from './store.js';

const LADDER = [0.4, 0.55, 0.7, 0.85, 1];
const GUT = 40;

/**
 * @typedef {{a:number,b:number,points:number[][],ornament:any|null,title:string}} Region
 */

export class Lens {
  /**
   * @param {HTMLElement} root
   * @param {import('./engine.js').Engine} engine
   * @param {import('./view.js').View} view
   * @param {{prefs:any, save:()=>void, toast:(s:string)=>void, bookmark:(r:Region)=>void,
   *          closed:()=>void, needMic:()=>Promise<boolean>}} host
   */
  constructor(root, engine, view, host) {
    this.root = root;
    this.engine = engine;
    this.view = view;
    this.host = host;
    /** @type {import('./model.js').Song|null} */
    this.song = null;
    /** @type {Region|null} */
    this.region = null;
    /** @type {{kind:string, items:any[], restoreListen:string|null}|null} */
    this.drill = null;
    this.activeStep = -1;
    /** @type {{pos:number,g:number}[]} */
    this.take = [];
    this.lastScore = '';
    const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (root.querySelector(id));
    this.el = {
      badge: $('.lens-badge'), title: $('.lens-title'), sub: $('.lens-sub'),
      canvas: /** @type {HTMLCanvasElement} */ ($('canvas')), steps: $('.lens-steps'),
      notation: $('.lens-notation'), status: $('.drill-status'), stop: $('.drill-stop'),
      reps: $('.reps-val'), sing: /** @type {HTMLInputElement} */ ($('.sing-back')),
    };
    root.querySelector('.lens-close')?.addEventListener('click', () => { this.close(); host.closed(); });
    root.querySelectorAll('[data-drill]').forEach((b) => b.addEventListener('click', () => {
      this.startDrill(/** @type {HTMLElement} */ (b).dataset.drill || '');
    }));
    this.el.stop.addEventListener('click', () => this.stopDrill());
    root.querySelector('.reps-minus')?.addEventListener('click', () => this._setReps(-1));
    root.querySelector('.reps-plus')?.addEventListener('click', () => this._setReps(1));
    this.el.sing.checked = !!host.prefs.singBack;
    this.el.sing.addEventListener('change', () => { host.prefs.singBack = this.el.sing.checked; host.save(); });
    root.querySelector('.lens-copy')?.addEventListener('click', async () => {
      if (!this.region || !this.song) return;
      const text = this.song.notate(this.region.points);
      try { await navigator.clipboard.writeText(text); host.toast('Notation copied'); }
      catch { host.toast(text); }
    });
    root.querySelector('.lens-bookmark')?.addEventListener('click', () => {
      if (this.region) host.bookmark(this.region);
    });
    this._setReps(0);

    engine.addEventListener('sequence', (e) => this._onSequence(/** @type {CustomEvent} */ (e).detail));
    engine.addEventListener('mic', (e) => this._onMic(/** @type {CustomEvent} */ (e).detail));
  }

  _setReps(d) {
    const p = this.host.prefs;
    p.reps = Math.max(1, Math.min(6, (p.reps || 2) + d));
    this.el.reps.textContent = `${p.reps}×`;
    if (d) this.host.save();
  }

  /** @param {import('./model.js').Song} song */
  setSong(song) { this.song = song; this.close(); }

  /**
   * Open the lens on an ornament, or on any region (anchors are looked up).
   * @param {{a:number,b:number,ornament?:any}} r
   */
  open(r) {
    const s = this.song;
    if (!s) return;
    this.stopDrill();
    let points;
    let title;
    if (r.ornament) {
      points = r.ornament.anchors;
      title = `${ORNAMENT_INFO[r.ornament.type].label} at ${fmtTime(r.ornament.t0)}`;
    } else {
      points = s.anchorsBetween(r.a, r.b).map((x) => [x[0], x[1]]);
      if (points.length < 2) {
        const ga = s.gridAt(r.a + 0.01);
        const gb = s.gridAt(r.b - 0.01);
        points = ga > 0 && gb > 0 ? [[r.a, ga], [r.b, gb]] : points;
      }
      title = `Selection at ${fmtTime(r.a)}`;
    }
    this.region = { a: r.a, b: r.b, points, ornament: r.ornament || null, title };
    this.activeStep = -1;
    this.lastScore = '';
    this.root.hidden = false;
    this._renderStatic();
  }

  close() {
    this.stopDrill();
    this.region = null;
    this.root.hidden = true;
  }

  refresh() { if (this.region) this._renderStatic(); }

  _renderStatic() {
    const s = this.song;
    const r = this.region;
    if (!s || !r) return;
    const o = r.ornament;
    this.el.badge.textContent = o ? ORNAMENT_INFO[o.type].label : 'Selection';
    this.el.badge.classList.toggle('plain', !o);
    this.el.title.textContent = `${fmtTime(r.a, true)} – ${fmtTime(r.b, true)}`;
    const n = r.points.length;
    this.el.sub.textContent = o
      ? `${ORNAMENT_INFO[o.type].hint} · ${n} swaras in ${(o.t1 - o.t0).toFixed(2)} s`
      : n >= 2 ? `${n} anchor points in ${(r.b - r.a).toFixed(2)} s` : 'No clear notes here. Try a longer selection.';
    const html = (/** @type {number} */ p) => swaraHtml(Math.round(p) - s.saK, s.notation, s.saPc);
    const arrow = (/** @type {number} */ a, /** @type {number} */ b) => (b > a + 0.3 ? '↗' : b < a - 0.3 ? '↘' : '→');
    this.el.notation.innerHTML = r.points.map((p, i) => (
      (i ? `<span class="arr">${arrow(r.points[i - 1][1], p[1])}</span>` : '') + html(p[1]))).join(' ');
    this.el.steps.innerHTML = '';
    for (let i = 1; i < n; i++) {
      const b = document.createElement('button');
      b.className = 'step';
      b.innerHTML = `<span class="num">${i}</span>${html(r.points[i - 1][1])}<span class="arr">${arrow(r.points[i - 1][1], r.points[i][1])}</span>${html(r.points[i][1])}`;
      b.title = `Play step ${i} on its own`;
      b.addEventListener('click', () => this.playStep(i));
      this.el.steps.appendChild(b);
    }
    this.root.querySelectorAll('[data-drill]').forEach((b) => {
      /** @type {HTMLButtonElement} */ (b).disabled = b.getAttribute('data-drill') === 'buildup' && n < 3;
    });
    this._status('');
  }

  // ------------------------------------------------------------------ drills

  /** Where step k (1-based) starts and ends, with a little air either side. */
  _stepBounds(k) {
    const r = /** @type {Region} */ (this.region);
    const p = r.points;
    const pad = 0.05;
    return { a: Math.max(r.a, p[k - 1][0] - pad), b: Math.min(r.b, p[k][0] + pad) };
  }

  playStep(k) {
    if (!this.region) return;
    this.stopDrill();
    const { a, b } = this._stepBounds(k);
    this.activeStep = k;
    this.drill = { kind: 'step', items: [{ a, b, label: `Step ${k}`, step: k }], restoreListen: null };
    this.view.focus = { a: this.region.a, b: this.region.b };
    this.engine.playSequence(this.drill.items);
  }

  async startDrill(kind) {
    const r = this.region;
    if (!r) return;
    this.stopDrill();
    const prefs = this.host.prefs;
    const reps = prefs.reps || 2;
    let sing = !!prefs.singBack;
    if (kind === 'respond') sing = true;
    const rate = this.engine.rate;
    /** @type {any[]} */
    const items = [];
    const call = (/** @type {any} */ o) => items.push({ tag: 'call', gap: 0.3, ...o });
    const reply = (/** @type {any} */ o) => {
      if (sing) items.push({ ...o, tag: 'response', v: 0, g: 0, gap: 0.45, label: `${o.label} · your turn` });
    };
    let restoreListen = null;

    if (kind === 'buildup') {
      const p = r.points;
      for (let k = 1; k < p.length; k++) {
        const lastStep = k === p.length - 1;
        const b = lastStep ? r.b : Math.min(r.b, p[k][0] + Math.min(0.12, 0.5 * (p[k + 1][0] - p[k][0])));
        for (let i = 0; i < reps; i++) {
          const o = { a: r.a, b, rate, step: k, label: `Up to step ${k} of ${p.length - 1}` };
          call(o);
          reply(o);
        }
      }
    } else if (kind === 'ladder') {
      for (const sp of LADDER) {
        for (let i = 0; i < reps; i++) {
          const o = { a: r.a, b: r.b, rate: sp, label: `${Math.round(sp * 100)}% speed` };
          call(o);
          reply(o);
        }
      }
    } else if (kind === 'respond') {
      for (let i = 0; i < Math.max(3, reps * 2); i++) {
        const o = { a: r.a, b: r.b, rate, label: `Round ${i + 1}` };
        call(o);
        reply(o);
      }
    } else if (kind === 'compare') {
      restoreListen = this.engine.listen;
      this.engine.setListen('both');
      for (let i = 0; i < Math.max(2, reps); i++) {
        call({ a: r.a, b: r.b, rate, v: 0, g: 1, gs: 1, label: 'Plain swaras' });
        call({ a: r.a, b: r.b, rate, v: 1, g: 0, label: 'The singer' });
      }
    } else return;

    // the gap to sing back needs no microphone; only call-and-response, whose point is
    // comparing your voice with the singer's, asks for it
    if (kind === 'respond' && !this.engine.micOn) await this.host.needMic();
    if (this.region !== r) return;
    this.drill = { kind, items, restoreListen };
    this.take = [];
    this.view.focus = { a: r.a, b: r.b };
    this.root.classList.add('drilling');
    this.engine.playSequence(items);
  }

  stopDrill() {
    if (!this.drill) return;
    const d = this.drill;
    this.drill = null;
    if (d.restoreListen) this.engine.setListen(/** @type {any} */ (d.restoreListen));
    this.view.focus = null;
    this.activeStep = -1;
    this.root.classList.remove('drilling');
    if (this.engine.sequence) this.engine.pause();
    this._status(this.lastScore);
  }

  _onSequence(detail) {
    const d = this.drill;
    if (!d) return;
    if (detail.ended) {
      this._scoreTake();
      this.drill = null;
      if (d.restoreListen) this.engine.setListen(/** @type {any} */ (d.restoreListen));
      this.view.focus = null;
      this.activeStep = -1;
      this.root.classList.remove('drilling');
      if (!detail.cancelled && this.region) this.engine.seek(this.region.a);
      this._status(this.lastScore || (d.kind === 'step' ? '' : 'Drill finished.'));
      return;
    }
    const it = d.items[detail.item];
    if (!it) return;
    if (detail.tag === 'gap') { this._scoreTake(); return; }
    if (detail.tag === 'response') this.take = [];
    this.activeStep = it.step || -1;
    const n = d.items.length;
    this._status(d.kind === 'step' ? '' : `${it.label} <span class="count">${detail.item + 1}/${n}</span>`,
      detail.tag === 'response');
  }

  _status(html, yours = false) {
    this.el.status.innerHTML = html || '';
    this.el.status.classList.toggle('yours', yours);
    this.el.stop.hidden = !this.drill || this.drill.kind === 'step';
  }

  // --------------------------------------------------------------- sing-along

  _onMic(m) {
    const s = this.song;
    if (!s || m.midi <= 0 || m.clarity < 0.75 || !m.moving) return;
    let g = m.midi - s.tuning - s.transpose;
    const target = s.gridAt(m.pos, true);
    if (target > 0) g += 12 * Math.round((target - g) / 12);        // compare in the singer's octave
    else {
      const last = this.view.mic[this.view.mic.length - 1];
      const ref = last ? last.g : (s.gLo + s.gHi) / 2;
      g += 12 * Math.round((ref - g) / 12);
    }
    const pt = { pos: m.pos, g };
    const mic = this.view.mic;
    // a new pass over the same place replaces the old trace there
    if (mic.length && pt.pos < mic[mic.length - 1].pos - 0.05) {
      const a = pt.pos;
      const b = this.region && this.drill ? this.region.b : a + 4;
      this.view.mic = mic.filter((x) => x.pos < a - 0.02 || x.pos > b);
    }
    this.view.mic.push(pt);
    if (this.view.mic.length > 6000) this.view.mic.splice(0, 1000);
    if (m.tag === 'response') this.take.push(pt);
  }

  _scoreTake() {
    const s = this.song;
    if (!s || this.take.length < 6) { this.take = []; return; }
    const errs = [];
    for (const p of this.take) {
      const t = s.gridAt(p.pos, true);
      if (t > 0) errs.push(Math.abs(p.g - t) * 100);
    }
    this.take = [];
    if (errs.length < 6) return;
    errs.sort((a, b) => a - b);
    const within = errs.filter((e) => e <= 50).length / errs.length;
    const med = errs[errs.length >> 1];
    this.lastScore = `Last take: <strong>${Math.round(within * 100)}%</strong> on pitch · typically ${Math.round(med)}¢ off`;
  }

  // ------------------------------------------------------------------- draw

  draw() {
    const s = this.song;
    const r = this.region;
    if (!s || !r || this.root.hidden) return;
    const { ctx, w, h } = fitCanvas(this.el.canvas);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);
    const pad = Math.max(0.06, (r.b - r.a) * 0.08);
    const ta = r.a - pad;
    const tb = r.b + pad;
    // pitch range of the region
    let lo = 1e9;
    let hi = -1e9;
    for (let i = Math.max(0, Math.floor(ta / s.hop)); i < Math.min(s.line.length, Math.ceil(tb / s.hop)); i++) {
      const m = s.line[i];
      if (m > 0) { lo = Math.min(lo, m - s.tuning); hi = Math.max(hi, m - s.tuning); }
    }
    for (const p of r.points) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
    if (hi < lo) { lo = s.saK; hi = s.saK + 7; }
    lo = Math.floor(lo) - 1.2;
    hi = Math.ceil(hi) + 1.6;
    if (hi - lo < 6) { const mid = (hi + lo) / 2; lo = mid - 3; hi = mid + 3; }
    const top = 8;
    const bottom = h - 8;
    const rowH = (bottom - top) / (hi - lo);
    const X = (/** @type {number} */ t) => GUT + ((t - ta) / (tb - ta)) * (w - GUT - 6);
    const Y = (/** @type {number} */ g) => top + (hi - g) * rowH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(GUT, 0, w - GUT, h);
    ctx.clip();
    drawLanes(ctx, s, Y, GUT, w, lo, hi, rowH);
    // the active step
    if (this.activeStep > 0 && this.activeStep < r.points.length) {
      const k = this.activeStep;
      const xa = X(this.drill && this.drill.kind === 'buildup' ? r.a : r.points[k - 1][0]);
      const xb = X(r.points[k][0]);
      ctx.fillStyle = 'rgba(232,165,90,0.14)';
      ctx.fillRect(xa, top, xb - xa, bottom - top);
    }
    // outside the region is dimmed
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(GUT, 0, X(r.a) - GUT, h);
    ctx.fillRect(X(r.b), 0, w - X(r.b), h);

    if (this.view.showGuide && this.view.guideStyle > 0) {
      strokeContour(ctx, s, X, Y, {
        from: ta, to: tb, color: 'rgba(232,165,90,0.7)', width: 1.5,
        array: this.view.guideStyle === 1 ? s.steps : s.plain,
      });
    }
    if (!s.exact) {
      strokeContour(ctx, s, X, Y, { from: ta, to: tb, color: 'rgba(250,249,245,0.22)', width: 1.4, array: s.smooth });
    }
    strokeContour(ctx, s, X, Y, { from: ta, to: tb, color: C.ink, width: 2.5, weakAlpha: 0.32 });

    // your voice
    const mic = this.view.mic;
    if (mic.length) {
      ctx.strokeStyle = C.teal;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let last = null;
      for (const m of mic) {
        if (m.pos < ta || m.pos > tb) { last = null; continue; }
        if (last && m.pos - last.pos < 0.09 && m.pos > last.pos && Math.abs(m.g - last.g) < 2.5) ctx.lineTo(X(m.pos), Y(m.g));
        else ctx.moveTo(X(m.pos), Y(m.g));
        last = m;
      }
      ctx.stroke();
    }

    // anchors: numbered dots with their swara
    ctx.font = '600 11px "Inter", system-ui, sans-serif';
    r.points.forEach((p, i) => {
      const x = X(p[0]);
      const y = Y(p[1]);
      const lit = i === this.activeStep || i === this.activeStep - 1;
      ctx.fillStyle = lit ? C.amber : 'rgba(232,165,90,0.85)';
      ctx.beginPath();
      ctx.arc(x, y, lit ? 5.5 : 4, 0, 6.3);
      ctx.fill();
      ctx.strokeStyle = C.bg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // label above peaks, below troughs
      const prev = r.points[i - 1];
      const next = r.points[i + 1];
      const isPeak = (!prev || p[1] >= prev[1]) && (!next || p[1] >= next[1]);
      const ly = isPeak ? y - 15 : y + 16;
      const text = s.name(p[1]);
      const tw = ctx.measureText(text).width + 10;
      ctx.fillStyle = 'rgba(24,23,21,0.8)';
      roundRect(ctx, x - tw / 2, ly - 9, tw, 18, 5);
      ctx.fill();
      ctx.fillStyle = lit ? C.amber : C.ink;
      drawSwara(ctx, Math.round(p[1]) - s.saK, s.notation, s.saPc, x, ly, 'center');
    });

    // playhead
    const pos = this.engine.position();
    if (pos >= ta && pos <= tb) {
      const ghost = this.engine.current.tag === 'response';
      ctx.fillStyle = ghost ? C.teal : C.coral;
      ctx.fillRect(Math.round(X(pos)) - 1, 0, 2, h);
    }
    ctx.restore();

    // lane labels
    ctx.fillStyle = C.gutter;
    ctx.fillRect(0, 0, GUT, h);
    ctx.font = `500 ${Math.max(9, Math.min(12, rowH * 0.7))}px "Inter", system-ui, sans-serif`;
    for (let k = Math.ceil(lo); k <= Math.floor(hi); k++) {
      const y = Y(k);
      if (y < 8 || y > h - 8) continue;
      const inScale = s.inScale(k);
      if (!inScale && rowH < 14) continue;
      ctx.fillStyle = inScale ? C.ink : 'rgba(160,157,150,0.55)';
      drawSwara(ctx, k - s.saK, s.notation, s.saPc, GUT - 8, y, 'right');
    }
  }
}
