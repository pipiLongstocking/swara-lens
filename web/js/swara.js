// @ts-check
// Swara names, notation systems and scale naming.
// A swara is always handled as "semitones above Sa"; names are only applied for display.

const HINDUSTANI = [
  { text: 'Sa', short: 'S' },
  { text: 'Re', short: 'r', komal: true },
  { text: 'Re', short: 'R' },
  { text: 'Ga', short: 'g', komal: true },
  { text: 'Ga', short: 'G' },
  { text: 'Ma', short: 'm' },
  { text: 'Ma', short: 'M', tivra: true },
  { text: 'Pa', short: 'P' },
  { text: 'Dha', short: 'd', komal: true },
  { text: 'Dha', short: 'D' },
  { text: 'Ni', short: 'n', komal: true },
  { text: 'Ni', short: 'N' },
];
const CARNATIC = ['S', 'R1', 'R2', 'G2', 'G3', 'M1', 'M2', 'P', 'D1', 'D2', 'N2', 'N3'];
const WESTERN = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
// What a harmonium player calls each key
const HARMONIUM = ['Safed 1', 'Kali 1', 'Safed 2', 'Kali 2', 'Safed 3', 'Safed 4', 'Kali 3',
  'Safed 5', 'Kali 4', 'Safed 6', 'Kali 5', 'Safed 7'];

export const SYSTEMS = /** @type {const} */ (['hindustani', 'carnatic', 'western']);
export const SYSTEM_LABELS = { hindustani: 'Hindustani', carnatic: 'Carnatic', western: 'Western' };

export const mod12 = (/** @type {number} */ n) => ((Math.round(n) % 12) + 12) % 12;

/**
 * @param {number} semi semitones above Sa (any octave, integer)
 * @param {string} system
 * @param {number} saPc pitch class of Sa (0 = C), used by the Western system
 * @returns {{text: string, komal: boolean, tivra: boolean, octave: number, short: string}}
 */
export function swara(semi, system, saPc) {
  const k = Math.round(semi);
  const rel = mod12(k);
  const octave = Math.floor(k / 12);
  if (system === 'carnatic') {
    return { text: CARNATIC[rel], komal: false, tivra: false, octave, short: CARNATIC[rel] };
  }
  if (system === 'western') {
    const t = WESTERN[mod12(saPc + rel)];
    return { text: t, komal: false, tivra: false, octave, short: t };
  }
  const h = HINDUSTANI[rel];
  return { text: h.text, komal: !!h.komal, tivra: !!h.tivra, octave, short: h.short };
}

/** Plain-text swara, e.g. "Ga", "re" (komal, lower case), "Ma'" (tivra), with · for octaves. */
export function swaraText(semi, system, saPc) {
  const s = swara(semi, system, saPc);
  let t = s.text;
  if (system === 'hindustani') {
    if (s.komal) t = t.toLowerCase();
    if (s.tivra) t += '\u2032';
  }
  if (s.octave > 0) t += '\u0307'.repeat(Math.min(2, s.octave));     // dot above
  if (s.octave < 0) t += '\u0323'.repeat(Math.min(2, -s.octave));    // dot below
  return t;
}

/** HTML swara with Bhatkhande marks: komal underlined, tivra ticked, octave dots. */
export function swaraHtml(semi, system, saPc) {
  const s = swara(semi, system, saPc);
  const cls = ['sw'];
  if (s.komal) cls.push('komal');
  if (s.tivra) cls.push('tivra');
  if (s.octave > 0) cls.push('taar');
  if (s.octave < 0) cls.push('mandra');
  return `<span class="${cls.join(' ')}">${s.text}</span>`;
}

/**
 * Draw a swara on a canvas, centred vertically on y. Returns the width drawn.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x left edge (or centre / right edge, see align)
 * @param {'left'|'center'|'right'} align
 */
export function drawSwara(ctx, semi, system, saPc, x, y, align = 'left') {
  const s = swara(semi, system, saPc);
  const w = ctx.measureText(s.text).width;
  const left = align === 'left' ? x : align === 'center' ? x - w / 2 : x - w;
  // ctx.font reads like "500 13px Inter": take the pixel size, not the weight
  const size = Number((/([\d.]+)px/.exec(ctx.font) || [])[1]) || 12;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(s.text, left, y);
  const fill = /** @type {string} */ (ctx.fillStyle);
  ctx.save();
  ctx.strokeStyle = fill;
  ctx.lineWidth = Math.max(1, size / 11);
  if (s.komal) {
    ctx.beginPath();
    ctx.moveTo(left, y + size * 0.56);
    ctx.lineTo(left + w, y + size * 0.56);
    ctx.stroke();
  }
  if (s.tivra) {
    ctx.beginPath();
    ctx.moveTo(left + w / 2, y - size * 0.82);
    ctx.lineTo(left + w / 2, y - size * 0.52);
    ctx.stroke();
  }
  if (s.octave !== 0) {
    const r = Math.max(1.1, size / 9);
    const dy = s.octave > 0 ? -size * (s.tivra ? 1.0 : 0.72) : size * (s.komal ? 0.86 : 0.7);
    const n = Math.min(2, Math.abs(s.octave));
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.arc(left + w / 2 + (i - (n - 1) / 2) * r * 3, y + dy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  return w;
}

export const noteName = (/** @type {number} */ pc) => WESTERN[mod12(pc)];
export const harmoniumName = (/** @type {number} */ pc) => HARMONIUM[mod12(pc)];

/** Western note with octave, e.g. G3, from a MIDI number. */
export function noteWithOctave(midi) {
  const k = Math.round(midi);
  return `${WESTERN[mod12(k)]}${Math.floor(k / 12) - 1}`;
}

/**
 * Name the parent scale from seconds held on each absolute pitch class.
 * Mirrors swaralens/tonic.py::describe_scale.
 * @param {number[]} pcSeconds 12 values, index 0 = C
 * @param {number} saPc
 * @param {{semis:number[], thaat:string, mela:string, western:string}[]} scales
 */
export function describeScale(pcSeconds, saPc, scales) {
  const rel = Array.from({ length: 12 }, (_, i) => pcSeconds[mod12(i + saPc)] || 0);
  const total = rel.reduce((a, b) => a + b, 0) || 1;
  const share = rel.map((v) => v / total);
  const used = [];
  for (let i = 0; i < 12; i++) if (share[i] >= 0.025) used.push(i);
  let best = scales[0];
  let bestFit = -9;
  for (const sc of scales) {
    let inside = 0;
    let outside = 0;
    for (let i = 0; i < 12; i++) (sc.semis.includes(i) ? (inside += share[i]) : (outside += share[i]));
    const fit = inside - 1.5 * outside;
    if (fit > bestFit + 1e-9) { best = sc; bestFit = fit; }
  }
  return {
    ...best, used, share, fit: bestFit,
    extra: used.filter((i) => !best.semis.includes(i)),
    inScale: Array.from({ length: 12 }, (_, i) => best.semis.includes(i)),
  };
}

export const ORNAMENT_INFO = {
  meend: { label: 'Meend', hint: 'a slide from one swara to another' },
  kan: { label: 'Kan', hint: 'a quick touch of a neighbouring swara' },
  andolan: { label: 'Andolan', hint: 'a slow, gentle swing around a swara' },
  gamak: { label: 'Gamak', hint: 'a fast, heavy shake between swaras' },
  murki: { label: 'Murki', hint: 'a quick cluster of three to five swaras' },
  harkat: { label: 'Harkat', hint: 'a longer fast run of swaras' },
};
