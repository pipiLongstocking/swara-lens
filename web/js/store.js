// @ts-check
// Talking to the local server, decoding analysis files, and remembering preferences.

const PREFS_KEY = 'swara-lens:prefs';

export const defaultPrefs = () => ({
  notation: 'hindustani',
  listen: 'voice',
  guideStyle: 0,
  volumes: { voice: 1, guide: 0.8, backing: 0.5, click: 0.5, drone: 0.35 },
  follow: true,
  snap: true,
  reps: 2,
  singBack: true,
  sort: 'time',
  exactLine: false,
});

export function loadPrefs() {
  const d = defaultPrefs();
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return { ...d, ...saved, volumes: { ...d.volumes, ...(saved.volumes || {}) } };
  } catch {
    return d;
  }
}

export function savePrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
}

async function json(url, init) {
  const res = await fetch(url, init);
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status})`);
  return body;
}

export const api = {
  songs: () => json('api/songs'),
  /** @param {File} file @param {(f:number)=>void} [onProgress] */
  upload(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append('file', file);
      xhr.open('POST', 'api/songs');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new Error(body.error || `Upload failed (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Could not reach the Swara Lens server. Is it still running?'));
      xhr.send(form);
    });
  },
  /** Take a waiting song out of the queue, or clear a failed one. */
  removeJob: (id) => json(`api/jobs/${id}`, { method: 'DELETE' }),
  remove: (id) => json(`api/songs/${id}`, { method: 'DELETE' }),
  analysis: (id) => json(`media/${id}/analysis.json`),
  user: (id) => json(`media/${id}/user.json`).catch(() => ({})),
  saveUser: (id, data) => json(`api/songs/${id}/user`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }),
  scales: () => json('data/scales.json').then((d) => d.scales),
  /** @param {string} id @param {string} name @param {(f:number)=>void} [onProgress] */
  async audio(id, name, onProgress) {
    const res = await fetch(`media/${id}/${name}`);
    if (!res.ok || !res.body) throw new Error(`Could not load ${name}`);
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (total && onProgress) onProgress(got / total);
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out.buffer;
  },
};

function bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** MIDI*100 int16 -> Float32 MIDI numbers (0 = no voice). */
function midiArray(b64) {
  const i16 = new Int16Array(bytes(b64).buffer);
  const out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) out[i] = i16[i] / 100;
  return out;
}

/**
 * Unpack an analysis file into typed arrays ready for drawing and playback.
 * Pitches are MIDI numbers; a swara is (pitch - Sa).
 */
export function decodeAnalysis(a) {
  const energyU8 = bytes(a.pitch.energy);
  const energy = new Float32Array(energyU8.length);
  for (let i = 0; i < energy.length; i++) energy[i] = energyU8[i] / 255;
  // normalise loudness so the quiet and loud songs draw alike
  let peak = 0.01;
  for (let i = 0; i < energy.length; i++) if (energy[i] > peak) peak = energy[i];
  const floor = Math.max(0, peak - 0.6);
  for (let i = 0; i < energy.length; i++) energy[i] = Math.min(1, Math.max(0, (energy[i] - floor) / (peak - floor)));
  return {
    ...a,
    f0: midiArray(a.pitch.f0),
    smooth: a.pitch.smooth ? midiArray(a.pitch.smooth) : null,
    sticky: a.pitch.sticky ? midiArray(a.pitch.sticky) : null,
    steps: midiArray(a.pitch.steps),
    plain: midiArray(a.pitch.plain),
    energy,
    weak: bytes(a.pitch.weak),
    tuningSemis: a.tuning / 100,
  };
}

export function fmtTime(t, tenths = false) {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return tenths ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}
