// AudioWorklet processors (run on the audio thread).
//
//   guide-synth   plays the swaras: a clean reed-like voice that follows a pitch
//                 contour, plus a metronome click. It follows the same time map
//                 as the stretched audio, so it stays locked to it at any speed.
//   mic-pitch     measures the pitch of the microphone for sing-along.
//
// The time map is a list of segments {output, input, rate, active, loopStart,
// loopEnd, v, g, gs}. At audio-clock time T the song position is
//     input + (T - output) * rate          (wrapped into the loop, if any)
// which is exactly how the Signalsmith Stretch node maps time.

/* global sampleRate, currentTime, registerProcessor, AudioWorkletProcessor */

const HARMONICS = [1, 0.5, 0.3, 0.16, 0.09, 0.05];

function positionAt(seg, T) {
  if (!seg.active) return seg.input;
  let p = seg.input + Math.max(0, T - seg.output) * seg.rate;
  const len = seg.loopEnd - seg.loopStart;
  if (len > 0 && p >= seg.loopEnd) p = seg.loopStart + ((p - seg.loopStart) % len);
  return p;
}

class GuideSynth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.segs = [{ output: -1e9, input: 0, rate: 1, active: false, loopStart: 0, loopEnd: 0, v: 1, g: 1, gs: -1 }];
    this.ptr = 0;
    this.hop = 0.005;
    this.contours = [new Float32Array(0), new Float32Array(0), new Float32Array(0)];
    this.energy = new Float32Array(0);
    this.style = 0;
    this.transpose = 0;
    this.beats = new Float64Array(0);
    this.accents = new Uint8Array(0);
    this.clickOn = false;

    this.phase = 0;
    this.env = 0;
    this.midi = 60;
    this.lastTarget = 0;
    this.lastPos = -1;
    this.beatIdx = 0;
    this.clickT = 1;        // seconds since the last click started
    this.clickHz = 1500;
    this.clickPhase = 0;

    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        this.hop = m.hop;
        this.contours = [m.exact, m.steps, m.plain];
        this.energy = m.energy;
      } else if (m.type === 'segs') {
        this.segs = m.segs;
        this.ptr = 0;
      } else if (m.type === 'style') this.style = m.value;
      else if (m.type === 'transpose') this.transpose = m.value;
      else if (m.type === 'click') this.clickOn = m.on;
      else if (m.type === 'beats') {
        this.beats = m.times;
        this.accents = m.accents;
        this.beatIdx = 0;
        this.lastPos = -1;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    const click = outputs[1] && outputs[1][0];
    const n = out.length;
    const dt = 1 / sampleRate;
    const segs = this.segs;
    const attack = 1 - Math.exp(-dt / 0.006);
    const release = 1 - Math.exp(-dt / 0.03);
    const glide = 1 - Math.exp(-dt / 0.004);
    let T = currentTime;

    for (let i = 0; i < n; i++, T += dt) {
      while (this.ptr + 1 < segs.length && segs[this.ptr + 1].output <= T) this.ptr++;
      const seg = segs[this.ptr];
      const moving = seg.active && T >= seg.output;
      const pos = positionAt(seg, T);

      // ---- guide voice
      let target = 0;
      let amp = 0;
      if (moving && seg.g) {
        const c = this.contours[seg.gs >= 0 ? seg.gs : this.style];
        const exact = (seg.gs >= 0 ? seg.gs : this.style) === 0;
        const f = pos / this.hop;
        const i0 = f | 0;
        if (i0 >= 0 && i0 + 1 < c.length) {
          const m0 = c[i0];
          const m1 = c[i0 + 1];
          if (m0 > 0) {
            target = exact && m1 > 0 ? m0 + (m1 - m0) * (f - i0) : m0;
            amp = 0.4 + 0.6 * this.energy[i0];
          }
        }
      }
      if (target > 0) {
        if (this.lastTarget <= 0) this.midi = target;                 // new phrase: no glide in
        else {
          if (Math.abs(target - this.lastTarget) > 0.5) this.env *= 0.3;   // re-strike a stepped note
          this.midi += (target - this.midi) * glide;
        }
      }
      this.lastTarget = target;
      this.env += (amp - this.env) * (amp > this.env ? attack : release);

      let y = 0;
      if (this.env > 1e-4) {
        const hz = 440 * Math.pow(2, (this.midi + this.transpose - 69) / 12);
        this.phase += hz * dt;
        if (this.phase > 1) this.phase -= 1;
        const w = 2 * Math.PI * this.phase;
        const top = 0.45 * sampleRate;
        for (let h = 0; h < HARMONICS.length; h++) {
          if ((h + 1) * hz > top) break;
          y += HARMONICS[h] * Math.sin((h + 1) * w);
        }
        y *= 0.3 * this.env;
      }
      out[i] = y;

      // ---- metronome
      if (click) {
        if (moving && this.clickOn && this.beats.length) {
          if (pos < this.lastPos || pos - this.lastPos > 0.25) {
            // jumped (seek or loop): find the next beat at or after pos
            let lo = 0;
            let hi = this.beats.length;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (this.beats[mid] < pos) lo = mid + 1; else hi = mid;
            }
            this.beatIdx = lo;
          }
          if (this.beatIdx < this.beats.length && pos >= this.beats[this.beatIdx]) {
            this.clickT = 0;
            this.clickPhase = 0;
            this.clickHz = this.accents[this.beatIdx] ? 1900 : 1250;
            this.beatIdx++;
          }
        }
        this.lastPos = moving ? pos : -1;
        let c = 0;
        if (this.clickT < 0.04) {
          this.clickPhase += this.clickHz * dt;
          c = Math.sin(2 * Math.PI * this.clickPhase) * Math.exp(-this.clickT * 110) * 0.5;
          this.clickT += dt;
        }
        click[i] = c;
      }
    }
    return true;
  }
}

registerProcessor('guide-synth', GuideSynth);

// ---------------------------------------------------------------------------
// Microphone pitch (McLeod pitch method on a ~45 ms window, ~90 readings/second)

class MicPitch extends AudioWorkletProcessor {
  constructor() {
    super();
    this.decim = sampleRate > 30000 ? 2 : 1;
    this.sr = sampleRate / this.decim;
    this.W = 1024;
    this.hopN = 256;
    this.ring = new Float32Array(this.W);
    this.buf = new Float32Array(this.W);
    this.w = 0;
    this.fill = 0;
    this.since = 0;
    this.acc = 0;
    this.accN = 0;
    this.minLag = Math.floor(this.sr / 1000);
    this.maxLag = Math.min(this.W / 2 - 1, Math.ceil(this.sr / 70));
    this.nsdf = new Float32Array(this.maxLag + 2);
  }

  analyse() {
    const { buf, W, minLag, maxLag, nsdf } = this;
    let energy = 0;
    for (let i = 0; i < W; i++) energy += buf[i] * buf[i];
    const rms = Math.sqrt(energy / W);
    if (rms < 0.004) return { midi: 0, clarity: 0, rms };
    for (let tau = minLag - 1; tau <= maxLag + 1; tau++) {
      let r = 0;
      let m = 0;
      for (let i = 0, e = W - tau; i < e; i++) {
        const a = buf[i];
        const b = buf[i + tau];
        r += a * b;
        m += a * a + b * b;
      }
      nsdf[tau] = m > 0 ? (2 * r) / m : 0;
    }
    // highest peak, then the first peak that reaches 88% of it (avoids octave errors)
    let top = 0;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (nsdf[tau] > nsdf[tau - 1] && nsdf[tau] >= nsdf[tau + 1] && nsdf[tau] > top) top = nsdf[tau];
    }
    if (top < 0.5) return { midi: 0, clarity: top, rms };
    for (let tau = minLag; tau <= maxLag; tau++) {
      const v = nsdf[tau];
      if (v > nsdf[tau - 1] && v >= nsdf[tau + 1] && v >= 0.88 * top) {
        const a = nsdf[tau - 1];
        const c = nsdf[tau + 1];
        const den = a - 2 * v + c;
        const shift = Math.abs(den) > 1e-9 ? (0.5 * (a - c)) / den : 0;
        const hz = this.sr / (tau + shift);
        return { midi: 69 + 12 * Math.log2(hz / 440), clarity: v, rms };
      }
    }
    return { midi: 0, clarity: top, rms };
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      if (++this.accN < this.decim) continue;
      const s = this.acc / this.decim;
      this.acc = 0;
      this.accN = 0;
      this.ring[this.w] = s;
      this.w = (this.w + 1) % this.W;
      if (this.fill < this.W) this.fill++;
      if (this.fill === this.W && ++this.since >= this.hopN) {
        this.since = 0;
        // unroll the ring so buf[0] is the oldest sample
        this.buf.set(this.ring.subarray(this.w));
        this.buf.set(this.ring.subarray(0, this.w), this.W - this.w);
        const r = this.analyse();
        // time-stamp the middle of the analysis window
        const t = currentTime + (i / sampleRate) - (this.W / 2) / this.sr;
        this.port.postMessage({ t, midi: r.midi, clarity: r.clarity, rms: r.rms });
      }
    }
    return true;
  }
}

registerProcessor('mic-pitch', MicPitch);
